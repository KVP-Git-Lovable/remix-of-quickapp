// Pure helpers for the Google Ads module: Search campaign validation, the Google Ads create request,
// date ranges and read queries (GAQL). No network, no database, so everything here can be tested on its own.
//
// Google Ads API facts used here are marked either
//   [documented]  taken from Google's Search campaign guide (one atomic mutate with temporary negative IDs), or
//   [unverified]  field names written from memory of the v25 reference; Google's own "validate only" check
//                 (run before any publish) is what confirms them against the live API. Nothing is bypassed if it disagrees.

export const BIDDING_STRATEGIES = ['MAXIMIZE_CLICKS', 'MAXIMIZE_CONVERSIONS', 'MANUAL_CPC'] as const;
export const MATCH_TYPES = ['EXACT', 'PHRASE', 'BROAD'] as const;
export type BiddingStrategy = typeof BIDDING_STRATEGIES[number];
export type MatchType = typeof MATCH_TYPES[number];

export interface KeywordInput { text: string; match_type: MatchType }
export interface TargetInput { id: string; name: string }

export interface SearchPayload {
  name: string;
  daily_budget: number; // account currency
  bidding_strategy: BiddingStrategy;
  max_cpc: number | null; // account currency; ceiling for Maximize Clicks, the bid for Manual CPC
  search_partners: boolean;
  locations: TargetInput[]; // geoTargetConstants ids
  languages: TargetInput[]; // languageConstants ids
  keywords: KeywordInput[];
  negative_keywords: KeywordInput[];
  final_url: string;
  headlines: string[];
  descriptions: string[];
  path1: string;
  path2: string;
}

export interface FieldError { field: string; message: string }
export interface ValidationResult {
  valid: boolean;
  errors: FieldError[];
  warnings: string[];
  normalized: SearchPayload | null;
}

export const clean = (v: unknown): string => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
const KEYWORD_BAD_CHARS = /[!@%^()={};~`<>?\\|,]/;

/** Money in the account currency to Google's micros. Whole paise only (INR has two decimals). */
export const toMicros = (amount: number): number => Math.round(amount * 100) * 10000;
export const fromMicros = (micros: unknown): number => Number(micros ?? 0) / 1_000_000;
export const hasAtMostTwoDecimals = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

function normalizeKeywords(list: unknown, field: string, errors: FieldError[], max: number): KeywordInput[] {
  const out: KeywordInput[] = [];
  const seen = new Set<string>();
  const arr = Array.isArray(list) ? list : [];
  arr.forEach((k, i) => {
    const text = clean((k as any)?.text);
    const match = String((k as any)?.match_type ?? 'PHRASE').toUpperCase() as MatchType;
    if (!text) return; // blank lines are ignored
    if (text.length > 80) errors.push({ field: `${field}[${i}]`, message: `"${text.slice(0, 20)}…" is longer than 80 characters` });
    else if (text.split(' ').length > 10) errors.push({ field: `${field}[${i}]`, message: `"${text}" has more than 10 words` });
    else if (KEYWORD_BAD_CHARS.test(text)) errors.push({ field: `${field}[${i}]`, message: `"${text}" has a character Google does not allow in keywords` });
    if (!(MATCH_TYPES as readonly string[]).includes(match)) errors.push({ field: `${field}[${i}]`, message: `Match type must be exact, phrase or broad` });
    const key = `${text.toLowerCase()}|${match}`;
    if (seen.has(key)) return; // exact duplicates are dropped
    seen.add(key);
    out.push({ text, match_type: match });
  });
  if (out.length > max) errors.push({ field, message: `Use at most ${max} keywords` });
  return out;
}

export function normalizeTargets(list: unknown, field: string, errors: FieldError[], max: number, label: string): TargetInput[] {
  const out: TargetInput[] = [];
  const seen = new Set<string>();
  for (const t of Array.isArray(list) ? list : []) {
    const id = String((t as any)?.id ?? '').trim();
    if (!/^\d{1,12}$/.test(id)) { errors.push({ field, message: `A ${label} entry is not valid` }); continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: clean((t as any)?.name).slice(0, 120) || id });
  }
  if (out.length === 0) errors.push({ field, message: `Choose at least one ${label}` });
  if (out.length > max) errors.push({ field, message: `Choose at most ${max} ${label}s` });
  return out;
}

export function validateSearchPayload(input: any, ctx: { maxDailyBudget: number | null }): ValidationResult {
  const errors: FieldError[] = [];
  const warnings: string[] = [];
  const p = input ?? {};

  const name = clean(p.name);
  if (!name) errors.push({ field: 'name', message: 'Enter a campaign name' });
  else if (name.length > 100) errors.push({ field: 'name', message: 'Campaign name can be at most 100 characters' });

  const budget = Number(p.daily_budget);
  if (!Number.isFinite(budget) || budget <= 0) errors.push({ field: 'daily_budget', message: 'Enter a daily budget above zero' });
  else if (!hasAtMostTwoDecimals(budget)) errors.push({ field: 'daily_budget', message: 'Daily budget can have at most two decimals' });
  else if (ctx.maxDailyBudget == null) errors.push({ field: 'daily_budget', message: 'No daily budget limit is set yet. An admin must set it in Google Ads > Settings first' });
  else if (budget > ctx.maxDailyBudget) errors.push({ field: 'daily_budget', message: `Daily budget is above the allowed limit of ${ctx.maxDailyBudget}` });

  const strategy = String(p.bidding_strategy ?? '').toUpperCase() as BiddingStrategy;
  if (!(BIDDING_STRATEGIES as readonly string[]).includes(strategy)) errors.push({ field: 'bidding_strategy', message: 'Choose a bidding strategy' });
  let maxCpc: number | null = null;
  if (p.max_cpc !== null && p.max_cpc !== undefined && p.max_cpc !== '') {
    maxCpc = Number(p.max_cpc);
    if (!Number.isFinite(maxCpc) || maxCpc <= 0) errors.push({ field: 'max_cpc', message: 'Maximum cost per click must be above zero' });
    else if (!hasAtMostTwoDecimals(maxCpc)) errors.push({ field: 'max_cpc', message: 'Maximum cost per click can have at most two decimals' });
    else if (Number.isFinite(budget) && maxCpc > budget) errors.push({ field: 'max_cpc', message: 'Maximum cost per click cannot be above the daily budget' });
  }
  if (strategy === 'MANUAL_CPC' && maxCpc == null) errors.push({ field: 'max_cpc', message: 'Manual CPC needs a bid per click' });
  if (strategy === 'MAXIMIZE_CONVERSIONS') warnings.push('Maximize Conversions needs conversion tracking set up in Google Ads to work well.');

  const locations = normalizeTargets(p.locations, 'locations', errors, 50, 'location');
  const languages = normalizeTargets(p.languages, 'languages', errors, 10, 'language');

  const keywords = normalizeKeywords(p.keywords, 'keywords', errors, 100);
  if (keywords.length === 0) errors.push({ field: 'keywords', message: 'Add at least one keyword' });
  const negatives = normalizeKeywords(p.negative_keywords, 'negative_keywords', errors, 200);

  const finalUrl = clean(p.final_url);
  let urlOk = false;
  try { const u = new URL(finalUrl); urlOk = (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname.includes('.'); } catch { /* invalid */ }
  if (!finalUrl) errors.push({ field: 'final_url', message: 'Enter the landing page address' });
  else if (!urlOk || finalUrl.length > 2000) errors.push({ field: 'final_url', message: 'Enter a full web address such as https://example.com/page' });
  else if (finalUrl.startsWith('http://')) warnings.push('The landing page uses http. Google prefers https.');

  const textList = (raw: unknown, field: string, min: number, max: number, maxLen: number, noBang: boolean): string[] => {
    const list = (Array.isArray(raw) ? raw : []).map(clean).filter(Boolean);
    const seen = new Set<string>();
    const out: string[] = [];
    list.forEach((t, i) => {
      if (t.length > maxLen) errors.push({ field: `${field}[${i}]`, message: `"${t.slice(0, 25)}…" is longer than ${maxLen} characters` });
      if (noBang && t.includes('!')) errors.push({ field: `${field}[${i}]`, message: 'Headlines cannot contain an exclamation mark' });
      if (seen.has(t.toLowerCase())) errors.push({ field: `${field}[${i}]`, message: `"${t}" is repeated` });
      seen.add(t.toLowerCase());
      out.push(t);
    });
    if (out.length < min) errors.push({ field, message: `Add at least ${min}` });
    if (out.length > max) errors.push({ field, message: `Add at most ${max}` });
    return out;
  };
  const headlines = textList(p.headlines, 'headlines', 3, 15, 30, true);
  const descriptions = textList(p.descriptions, 'descriptions', 2, 4, 90, false);

  const path1 = clean(p.path1);
  const path2 = clean(p.path2);
  const pathOk = (s: string) => s === '' || /^[A-Za-z0-9_-]{1,15}$/.test(s);
  if (!pathOk(path1)) errors.push({ field: 'path1', message: 'Display path: up to 15 letters, numbers, - or _' });
  if (!pathOk(path2)) errors.push({ field: 'path2', message: 'Display path: up to 15 letters, numbers, - or _' });
  if (path2 && !path1) errors.push({ field: 'path2', message: 'Fill the first display path before the second' });

  const valid = errors.length === 0;
  return {
    valid, errors, warnings,
    normalized: valid ? {
      name, daily_budget: budget, bidding_strategy: strategy, max_cpc: maxCpc, search_partners: p.search_partners === true,
      locations, languages, keywords, negative_keywords: negatives, final_url: finalUrl, headlines, descriptions, path1, path2,
    } : null,
  };
}

/**
 * The Google Ads create request for a complete Search campaign.
 * [documented] one atomic GoogleAdsService.Mutate: budget(-1) > campaign(-2) > criteria > ad group(-3) > keywords > responsive search ad.
 * The campaign is ALWAYS created PAUSED. This function never produces an enabled campaign.
 * [unverified] exact v25 field names (bidding, geo target type, EU political advertising declaration): checked by Google's validate-only call.
 */
export function buildSearchOperations(customerId: string, p: SearchPayload, uniqueSuffix: string): unknown[] {
  const budgetRn = `customers/${customerId}/campaignBudgets/-1`;
  const campaignRn = `customers/${customerId}/campaigns/-2`;
  const adGroupRn = `customers/${customerId}/adGroups/-3`;

  let bidding: Record<string, unknown>;
  if (p.bidding_strategy === 'MAXIMIZE_CLICKS') bidding = { targetSpend: p.max_cpc != null ? { cpcBidCeilingMicros: String(toMicros(p.max_cpc)) } : {} };
  else if (p.bidding_strategy === 'MAXIMIZE_CONVERSIONS') bidding = { maximizeConversions: {} };
  else bidding = { manualCpc: { enhancedCpcEnabled: false } };

  const ops: unknown[] = [
    { campaignBudgetOperation: { create: {
      resourceName: budgetRn, name: `${p.name} - budget - ${uniqueSuffix}`.slice(0, 200),
      amountMicros: String(toMicros(p.daily_budget)), deliveryMethod: 'STANDARD', explicitlyShared: false,
    } } },
    { campaignOperation: { create: {
      resourceName: campaignRn, name: p.name, status: 'PAUSED', advertisingChannelType: 'SEARCH', campaignBudget: budgetRn,
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: p.search_partners, targetContentNetwork: false, targetPartnerSearchNetwork: false },
      geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE', negativeGeoTargetType: 'PRESENCE' },
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
      ...bidding,
    } } },
  ];
  for (const l of p.locations) ops.push({ campaignCriterionOperation: { create: { campaign: campaignRn, location: { geoTargetConstant: `geoTargetConstants/${l.id}` } } } });
  for (const l of p.languages) ops.push({ campaignCriterionOperation: { create: { campaign: campaignRn, language: { languageConstant: `languageConstants/${l.id}` } } } });
  for (const k of p.negative_keywords) ops.push({ campaignCriterionOperation: { create: { campaign: campaignRn, negative: true, keyword: { text: k.text, matchType: k.match_type } } } });
  ops.push({ adGroupOperation: { create: {
    resourceName: adGroupRn, name: `${p.name} - Ad group 1`.slice(0, 255), campaign: campaignRn, status: 'ENABLED', type: 'SEARCH_STANDARD',
    ...(p.bidding_strategy === 'MANUAL_CPC' && p.max_cpc != null ? { cpcBidMicros: String(toMicros(p.max_cpc)) } : {}),
  } } });
  for (const k of p.keywords) ops.push({ adGroupCriterionOperation: { create: { adGroup: adGroupRn, status: 'ENABLED', keyword: { text: k.text, matchType: k.match_type } } } });
  ops.push({ adGroupAdOperation: { create: {
    adGroup: adGroupRn, status: 'ENABLED',
    ad: {
      finalUrls: [p.final_url],
      responsiveSearchAd: {
        headlines: p.headlines.map(text => ({ text })), descriptions: p.descriptions.map(text => ({ text })),
        ...(p.path1 ? { path1: p.path1 } : {}), ...(p.path2 ? { path2: p.path2 } : {}),
      },
    },
  } } });
  return ops;
}

/** Pull the new campaign out of Google's mutate reply. */
export function extractCreatedCampaign(reply: any): { resourceName: string; id: string } | null {
  for (const r of Array.isArray(reply?.mutateOperationResponses) ? reply.mutateOperationResponses : []) {
    const rn = r?.campaignResult?.resourceName;
    if (typeof rn === 'string') { const m = rn.match(/campaigns\/(\d+)$/); if (m) return { resourceName: rn, id: m[1] }; }
  }
  return null;
}

// ── dates ────────────────────────────────────────────────────────────────────
export type RangePreset = 'TODAY' | 'YESTERDAY' | 'LAST_7_DAYS' | 'LAST_30_DAYS' | 'THIS_MONTH' | 'LAST_MONTH' | 'CUSTOM';
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const parseYmd = (s: string) => new Date(`${s}T00:00:00Z`);
const addDays = (s: string, n: number) => { const d = parseYmd(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };

/** Today's date as seen in the Google Ads account's own timezone. */
export function todayInZone(timeZone: string, now: Date = new Date()): string {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone === 'Asia/Calcutta' ? 'Asia/Kolkata' : timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); }
  catch { return ymd(now); }
}

export function resolveRange(input: { preset?: string; from?: string; to?: string } | undefined, timeZone: string, now: Date = new Date()):
  { ok: true; preset: RangePreset; from: string; to: string } | { ok: false; message: string } {
  const preset = String(input?.preset ?? 'LAST_30_DAYS').toUpperCase() as RangePreset;
  const today = todayInZone(timeZone, now);
  const monthStart = `${today.slice(0, 8)}01`;
  switch (preset) {
    case 'TODAY': return { ok: true, preset, from: today, to: today };
    case 'YESTERDAY': { const y = addDays(today, -1); return { ok: true, preset, from: y, to: y }; }
    case 'LAST_7_DAYS': return { ok: true, preset, from: addDays(today, -6), to: today };
    case 'LAST_30_DAYS': return { ok: true, preset, from: addDays(today, -29), to: today };
    case 'THIS_MONTH': return { ok: true, preset, from: monthStart, to: today };
    case 'LAST_MONTH': { const end = addDays(monthStart, -1); return { ok: true, preset, from: `${end.slice(0, 8)}01`, to: end }; }
    case 'CUSTOM': {
      const from = String(input?.from ?? ''); const to = String(input?.to ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || Number.isNaN(parseYmd(from).getTime()) || Number.isNaN(parseYmd(to).getTime())) return { ok: false, message: 'Choose a valid start and end date' };
      if (from > to) return { ok: false, message: 'The start date must be before the end date' };
      if (to > today) return { ok: false, message: 'The end date cannot be in the future' };
      if ((parseYmd(to).getTime() - parseYmd(from).getTime()) / 86400000 > 365) return { ok: false, message: 'Choose a range of at most one year' };
      return { ok: true, preset, from, to };
    }
    default: return { ok: false, message: 'Unknown date range' };
  }
}

// ── read queries (GAQL) ──────────────────────────────────────────────────────
export const gaqlString = (v: string) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
export const isId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,20}$/.test(v);
const METRICS = 'metrics.impressions, metrics.clicks, metrics.ctr, metrics.cost_micros, metrics.conversions, metrics.average_cpc';
const between = (r: { from: string; to: string }) => `segments.date BETWEEN '${r.from}' AND '${r.to}'`;
type R = { from: string; to: string };

export const Q = {
  customer: () => 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.status FROM customer LIMIT 1',
  totals: (r: R) => `SELECT ${METRICS} FROM customer WHERE ${between(r)}`,
  daily: (r: R) => `SELECT segments.date, ${METRICS} FROM customer WHERE ${between(r)} ORDER BY segments.date`,
  campaignList: () => `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign.bidding_strategy_type, campaign_budget.amount_micros, campaign_budget.explicitly_shared FROM campaign WHERE campaign.status != 'REMOVED' ORDER BY campaign.name`,
  campaignMetrics: (r: R) => `SELECT campaign.id, ${METRICS} FROM campaign WHERE ${between(r)} AND campaign.status != 'REMOVED'`,
  campaignOne: (id: string) => `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign.bidding_strategy_type, campaign.campaign_budget, campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.explicitly_shared FROM campaign WHERE campaign.id = ${id}`,
  campaignDaily: (id: string, r: R) => `SELECT segments.date, ${METRICS} FROM campaign WHERE campaign.id = ${id} AND ${between(r)} ORDER BY segments.date`,
  campaignMetricsOne: (id: string, r: R) => `SELECT ${METRICS} FROM campaign WHERE campaign.id = ${id} AND ${between(r)}`,
  adGroups: (r: R, campaignId?: string) => `SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.type, campaign.id, campaign.name, ${METRICS} FROM ad_group WHERE ${between(r)} AND ad_group.status != 'REMOVED'${campaignId ? ` AND campaign.id = ${campaignId}` : ''}`,
  ads: (campaignId?: string) => `SELECT ad_group_ad.ad.id, ad_group_ad.ad.type, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.status, ad_group_ad.ad_strength, ad_group_ad.policy_summary.approval_status, ad_group.id, ad_group.name, campaign.id, campaign.name FROM ad_group_ad WHERE ad_group_ad.status != 'REMOVED'${campaignId ? ` AND campaign.id = ${campaignId}` : ''}`,
  keywords: (campaignId: string) => `SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.negative, ad_group_criterion.status, ad_group.id, ad_group.name FROM ad_group_criterion WHERE ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.status != 'REMOVED' AND campaign.id = ${campaignId}`,
  campaignCriteria: (campaignId: string) => `SELECT campaign_criterion.criterion_id, campaign_criterion.type, campaign_criterion.negative, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type, campaign_criterion.location.geo_target_constant, campaign_criterion.language.language_constant FROM campaign_criterion WHERE campaign.id = ${campaignId} AND campaign_criterion.status != 'REMOVED'`,
  searchTerms: (r: R) => `SELECT search_term_view.search_term, campaign.name, ad_group.name, ${METRICS} FROM search_term_view WHERE ${between(r)} ORDER BY metrics.impressions DESC LIMIT 200`,
  languages: () => 'SELECT language_constant.id, language_constant.name, language_constant.code FROM language_constant WHERE language_constant.targetable = TRUE ORDER BY language_constant.name',
  geoNames: (resourceNames: string[]) => `SELECT geo_target_constant.resource_name, geo_target_constant.name, geo_target_constant.canonical_name FROM geo_target_constant WHERE geo_target_constant.resource_name IN (${resourceNames.map(gaqlString).join(', ')})`,
  campaignByName: (name: string) => `SELECT campaign.id, campaign.name, campaign.status FROM campaign WHERE campaign.name = ${gaqlString(name)} AND campaign.status != 'REMOVED'`,
};

// ── result mapping ───────────────────────────────────────────────────────────
const num = (v: unknown) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0; };

export interface Metrics { impressions: number; clicks: number; ctr: number; cost: number; conversions: number; average_cpc: number }
export const mapMetrics = (m: any): Metrics => ({
  impressions: num(m?.impressions), clicks: num(m?.clicks), ctr: num(m?.ctr),
  cost: fromMicros(m?.costMicros), conversions: num(m?.conversions), average_cpc: fromMicros(m?.averageCpc),
});
export const emptyMetrics = (): Metrics => ({ impressions: 0, clicks: 0, ctr: 0, cost: 0, conversions: 0, average_cpc: 0 });

export const CHANNEL_LABELS: Record<string, string> = {
  SEARCH: 'Search', VIDEO: 'YouTube', DISPLAY: 'Display', DEMAND_GEN: 'Demand Gen', SHOPPING: 'Shopping', PERFORMANCE_MAX: 'Performance Max',
  MULTI_CHANNEL: 'App', SMART: 'Smart', LOCAL: 'Local', TRAVEL: 'Travel', HOTEL: 'Hotel',
};
export const channelLabel = (t: string | undefined) => (t && CHANNEL_LABELS[t]) || (t ? t.replace(/_/g, ' ').toLowerCase() : 'Unknown');

export function mapCampaignRow(row: any) {
  return {
    id: String(row?.campaign?.id ?? ''),
    name: String(row?.campaign?.name ?? ''),
    status: String(row?.campaign?.status ?? 'UNKNOWN'),
    type: String(row?.campaign?.advertisingChannelType ?? 'UNKNOWN'),
    type_label: channelLabel(row?.campaign?.advertisingChannelType),
    bidding: String(row?.campaign?.biddingStrategyType ?? ''),
    daily_budget: row?.campaignBudget?.amountMicros != null ? fromMicros(row.campaignBudget.amountMicros) : null,
    budget_shared: row?.campaignBudget?.explicitlyShared === true,
  };
}
