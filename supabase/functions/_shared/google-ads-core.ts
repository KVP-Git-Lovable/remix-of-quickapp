// Request handlers for the two Google Ads functions. They receive their dependencies (database, gateway, caller)
// so they can be tested without Deno, a network or a real Google account.
//
// google-ads-reports   : read-only (admins, and profiles that were given comm_gads_view)
// google-ads-campaigns : everything that changes anything (system admins only)
//
// Expected, explainable problems (connector not set up, Google refused something, validation) come back as
//   { ok: false, code, message, ... } with HTTP 200 so the screen can say exactly what is wrong.
// Wrong login or wrong role comes back as 401 / 403.
import { GoogleAdsError, type Gateway } from './google-ads-gateway.ts';
import type { Caller } from './google-ads-auth.ts';
import {
  Q, buildSearchOperations, channelLabel, emptyMetrics, extractCreatedCampaign, fromMicros, isId, mapCampaignRow, mapMetrics,
  resolveRange, toMicros, validateSearchPayload, type Metrics,
} from './google-ads-search.ts';
import {
  DG_BUCKET, GAQL_USER_INTERESTS, IMAGE_PATH, MAX_IMAGE_BYTES, buildAdReplacementOperations, buildDemandGenOperations, checkImageForRole, fromBase64,
  gaqlDemandGenAds, gaqlImageAssets, mapCurrentAd, readImageInfo, suggestRole, toBase64, validateAdContent, validateDemandGenPayload,
  type ImageRef,
} from './google-ads-demandgen.ts';
import type { FieldError } from './google-ads-search.ts';
import { buildDisplayOperations, validateDisplayPayload } from './google-ads-display.ts';
import { buildYouTubeOperations, validateYouTubePayload } from './google-ads-youtube.ts';

/** Campaign types that can be saved, checked with Google and created (always paused). */
const CAMPAIGN_TYPES = ['SEARCH', 'DEMAND_GEN', 'DISPLAY', 'YOUTUBE'];

export interface Deps {
  db: any;
  gateway: Gateway | null;
  missingSecrets: string[];
  caller: Caller;
  now?: () => Date;
}
export interface Out { status: number; body: any }

const ok = (data: unknown): Out => ({ status: 200, body: { ok: true, data } });
const fail = (code: string, message: string, extra: Record<string, unknown> = {}, status = 200): Out => ({ status, body: { ok: false, code, message, ...extra } });
const T_SETTINGS = 'google_ads_settings';
const T_DRAFTS = 'google_ads_campaign_drafts';
const T_AUDIT = 'google_ads_audit_log';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BUDGET_CAP = 10_000_000;

interface Settings {
  customer_id: string | null; login_customer_id: string | null; account_name: string | null; currency_code: string | null;
  time_zone: string | null; max_daily_budget: number | null; last_verified_at: string | null;
}

async function loadSettings(db: any): Promise<Settings | null> {
  const { data, error } = await db.from(T_SETTINGS).select('*').limit(1).maybeSingle();
  if (error) throw new Error('Could not read the Google Ads settings');
  if (!data) return null;
  return { ...data, max_daily_budget: data.max_daily_budget == null ? null : Number(data.max_daily_budget) };
}

/** The manager (MCC) account id that Google needs when the selected account sits under a manager account. null = none set. */
export async function loadLoginCustomerId(db: any): Promise<string | null> {
  try {
    const { data } = await db.from(T_SETTINGS).select('login_customer_id').limit(1).maybeSingle();
    const v = data?.login_customer_id;
    return typeof v === 'string' && /^\d{10}$/.test(v) ? v : null;
  } catch { return null; }
}

interface Ready { gateway: Gateway; customerId: string; settings: Settings }

/** The one place that decides whether Google can be called at all, and for which account.
 *  Returns what is needed to call Google, or the reply to send back instead (recognised by its "body" field). */
function ready(d: Deps, settings: Settings | null): Ready | Out {
  if (!d.gateway) return fail('connector_not_configured', `The Google Ads connection is not set up for this project. Missing: ${d.missingSecrets.join(', ')}.`, { missing: d.missingSecrets });
  if (!settings?.customer_id) return fail('account_not_set', 'No Google Ads account is selected yet. An admin can choose it in Google Ads > Settings.');
  return { gateway: d.gateway, customerId: settings.customer_id, settings };
}

const googleFail = (e: unknown): Out => {
  if (e instanceof GoogleAdsError) {
    const hint = e.status === 401 || e.status === 403 ? 'The Google Ads connector refused the request. Check the connection and its permissions in Lovable.' : undefined;
    return fail('google_error', e.message, { google_status: e.status, google_code: e.code, details: e.details, hint });
  }
  throw e;
};

async function audit(d: Deps, entry: { action: string; result: 'success' | 'blocked' | 'error'; draftId?: string | null; campaignId?: string | null; customerId?: string | null; details?: Record<string, unknown>; error?: string | null }) {
  const { error } = await d.db.from(T_AUDIT).insert({
    user_id: d.caller.userId, action: entry.action, result: entry.result, draft_id: entry.draftId ?? null,
    google_campaign_id: entry.campaignId ?? null, customer_id: entry.customerId ?? null, details: entry.details ?? {}, error: entry.error ? String(entry.error).slice(0, 1000) : null,
  });
  if (error) console.error('google-ads audit write failed:', error.message);
}

const isoNow = (d: Deps) => (d.now ? d.now() : new Date());
const first = (rows: any[]) => (rows.length ? rows[0] : null);

// ═══════════════════════════════════════════════════════════════════════════
// READS
// ═══════════════════════════════════════════════════════════════════════════
export async function handleReports(d: Deps, body: any): Promise<Out> {
  const action = String(body?.action ?? '');
  const settings = await loadSettings(d.db);

  if (action === 'account') {
    const base: any = {
      capabilities: { can_manage: d.caller.isAdmin },
      configured: !!settings?.customer_id,
      connector: { secrets_present: d.missingSecrets.length === 0, missing: d.missingSecrets },
      account: settings?.customer_id ? {
        name: settings.account_name, currency_code: settings.currency_code, time_zone: settings.time_zone,
        customer_id: d.caller.isAdmin ? settings.customer_id : `••••${settings.customer_id.slice(-4)}`,
        last_verified_at: settings.last_verified_at,
        ...(d.caller.isAdmin ? { login_customer_id: settings.login_customer_id } : {}),
      } : null,
      daily_budget_limit: settings?.max_daily_budget ?? null,
    };
    if (body?.live === true) {
      const r = ready(d, settings);
      if ('body' in r) return ok({ ...base, live: { ok: false, code: r.body.code, message: r.body.message } });
      try {
        const { rows } = await r.gateway.search(r.customerId, Q.customer());
        const c = first(rows)?.customer;
        base.live = c ? { ok: true, name: c.descriptiveName ?? null, currency_code: c.currencyCode ?? null, time_zone: c.timeZone ?? null, manager: c.manager === true, status: c.status ?? null }
          : { ok: false, code: 'no_data', message: 'Google returned no account details for the selected account.' };
      } catch (e) {
        const g = googleFail(e);
        base.live = { ok: false, code: g.body.code, message: g.body.message, details: g.body.details, hint: g.body.hint };
      }
    }
    return ok(base);
  }

  const r = ready(d, settings);
  if ('body' in r) return r;
  const tz = r.settings.time_zone || 'Asia/Calcutta';
  const currency = r.settings.currency_code || null;
  const rangeOf = () => resolveRange(body?.range, tz, isoNow(d));

  try {
    switch (action) {
      case 'dashboard': {
        const range = rangeOf();
        if ('message' in range) return fail('bad_range', range.message);
        const section = async <T>(fn: () => Promise<T>) => { try { return { ok: true, data: await fn() }; } catch (e) { const g = googleFail(e); return { ok: false, error: g.body.message, details: g.body.details }; } };
        const [totals, daily, campaigns] = await Promise.all([
          section(async () => { const { rows } = await r.gateway.search(r.customerId, Q.totals(range)); return rows.length ? mapMetrics(first(rows).metrics) : emptyMetrics(); }),
          section(async () => { const { rows } = await r.gateway.search(r.customerId, Q.daily(range)); return rows.map(x => ({ date: x.segments?.date, ...mapMetrics(x.metrics) })); }),
          section(() => listCampaigns(r.gateway, r.customerId, range)),
        ]);
        const list: any[] = campaigns.ok ? (campaigns as any).data : [];
        const counts = { total: list.length, enabled: list.filter(c => c.status === 'ENABLED').length, paused: list.filter(c => c.status === 'PAUSED').length };
        const top = [...list].filter(c => c.metrics).sort((a, b) => b.metrics.cost - a.metrics.cost).slice(0, 5);
        return ok({ range, currency, totals, daily, campaigns: campaigns.ok ? { ok: true, data: { counts, top } } : campaigns });
      }
      case 'campaigns': {
        const range = rangeOf();
        if ('message' in range) return fail('bad_range', range.message);
        const status = String(body?.status ?? 'ALL').toUpperCase();
        let list = await listCampaigns(r.gateway, r.customerId, range);
        if (status === 'ENABLED' || status === 'PAUSED') list = list.filter(c => c.status === status);
        return ok({ range, currency, campaigns: list });
      }
      case 'campaign': {
        const id = String(body?.campaign_id ?? '');
        if (!isId(id)) return fail('bad_request', 'Campaign id is not valid');
        const range = rangeOf();
        if ('message' in range) return fail('bad_range', range.message);
        const one = await r.gateway.search(r.customerId, Q.campaignOne(id));
        const row = first(one.rows);
        if (!row) return fail('not_found', 'That campaign was not found in the Google Ads account.');
        const part = async <T>(fn: () => Promise<T>) => { try { return { ok: true, data: await fn() }; } catch (e) { const g = googleFail(e); return { ok: false, error: g.body.message }; } };
        const [metrics, daily, adGroups, ads, keywords, criteria] = await Promise.all([
          part(async () => { const { rows } = await r.gateway.search(r.customerId, Q.campaignMetricsOne(id, range)); return rows.length ? mapMetrics(first(rows).metrics) : emptyMetrics(); }),
          part(async () => (await r.gateway.search(r.customerId, Q.campaignDaily(id, range))).rows.map(x => ({ date: x.segments?.date, ...mapMetrics(x.metrics) }))),
          part(async () => mapAdGroups((await r.gateway.search(r.customerId, Q.adGroups(range, id))).rows)),
          part(async () => mapAds((await r.gateway.search(r.customerId, Q.ads(id))).rows)),
          part(async () => (await r.gateway.search(r.customerId, Q.keywords(id))).rows.map(x => ({
            text: x.adGroupCriterion?.keyword?.text, match_type: x.adGroupCriterion?.keyword?.matchType, negative: x.adGroupCriterion?.negative === true,
            status: x.adGroupCriterion?.status, ad_group: x.adGroup?.name,
          }))),
          part(async () => mapCriteria(r.gateway, r.customerId, (await r.gateway.search(r.customerId, Q.campaignCriteria(id))).rows)),
        ]);
        return ok({ range, currency, campaign: mapCampaignRow(row), metrics, daily, ad_groups: adGroups, ads, keywords, targeting: criteria });
      }
      case 'ad_groups': {
        const range = rangeOf();
        if ('message' in range) return fail('bad_range', range.message);
        const campaignId = body?.campaign_id ? String(body.campaign_id) : undefined;
        if (campaignId && !isId(campaignId)) return fail('bad_request', 'Campaign id is not valid');
        const { rows, truncated } = await r.gateway.search(r.customerId, Q.adGroups(range, campaignId));
        return ok({ range, currency, ad_groups: mapAdGroups(rows), truncated });
      }
      case 'ads': {
        const campaignId = body?.campaign_id ? String(body.campaign_id) : undefined;
        if (campaignId && !isId(campaignId)) return fail('bad_request', 'Campaign id is not valid');
        const { rows, truncated } = await r.gateway.search(r.customerId, Q.ads(campaignId));
        return ok({ ads: mapAds(rows), truncated });
      }
      case 'report': {
        const range = rangeOf();
        if ('message' in range) return fail('bad_range', range.message);
        const kind = String(body?.report ?? 'campaign');
        if (kind === 'campaign') return ok({ range, currency, kind, rows: await listCampaigns(r.gateway, r.customerId, range) });
        if (kind === 'daily') {
          const { rows } = await r.gateway.search(r.customerId, Q.daily(range));
          return ok({ range, currency, kind, rows: rows.map(x => ({ date: x.segments?.date, ...mapMetrics(x.metrics) })) });
        }
        if (kind === 'search_terms') {
          const { rows } = await r.gateway.search(r.customerId, Q.searchTerms(range));
          return ok({ range, currency, kind, rows: rows.map(x => ({ term: x.searchTermView?.searchTerm, campaign: x.campaign?.name, ad_group: x.adGroup?.name, ...mapMetrics(x.metrics) })) });
        }
        return fail('bad_request', 'Unknown report');
      }
      case 'languages': {
        if (!d.caller.isAdmin) return fail('forbidden', 'Only an administrator can use this', {}, 403);
        const { rows } = await r.gateway.search(r.customerId, Q.languages());
        return ok({ languages: rows.map(x => ({ id: String(x.languageConstant?.id ?? ''), name: x.languageConstant?.name, code: x.languageConstant?.code })).filter(l => l.id) });
      }
      case 'geo_search': {
        if (!d.caller.isAdmin) return fail('forbidden', 'Only an administrator can use this', {}, 403);
        const q = String(body?.query ?? '').trim();
        if (q.length < 2 || q.length > 80) return fail('bad_request', 'Type at least two letters of a place name');
        const reply = await r.gateway.suggestGeoTargets(q, 'IN');
        const list = (Array.isArray(reply?.geoTargetConstantSuggestions) ? reply.geoTargetConstantSuggestions : []).map((s: any) => ({
          id: String(s?.geoTargetConstant?.id ?? ''), name: s?.geoTargetConstant?.name, canonical_name: s?.geoTargetConstant?.canonicalName,
          target_type: s?.geoTargetConstant?.targetType, reach: s?.reach != null ? Number(s.reach) : null,
        })).filter((s: any) => s.id).slice(0, 15);
        return ok({ locations: list });
      }
      default:
        return fail('unknown_action', 'Unknown action', {}, 400);
    }
  } catch (e) {
    return googleFail(e);
  }
}

async function listCampaigns(gateway: Gateway, customerId: string, range: { from: string; to: string }) {
  const [list, metrics] = await Promise.all([
    gateway.search(customerId, Q.campaignList()),
    gateway.search(customerId, Q.campaignMetrics(range)).catch((e) => { throw e; }),
  ]);
  const byId = new Map<string, Metrics>();
  for (const row of metrics.rows) byId.set(String(row.campaign?.id), mapMetrics(row.metrics));
  return list.rows.map(row => { const c = mapCampaignRow(row); return { ...c, metrics: byId.get(c.id) ?? null }; });
}

const mapAdGroups = (rows: any[]) => rows.map(x => ({
  id: String(x.adGroup?.id ?? ''), name: x.adGroup?.name, status: x.adGroup?.status, type: x.adGroup?.type,
  campaign_id: String(x.campaign?.id ?? ''), campaign_name: x.campaign?.name, metrics: x.metrics ? mapMetrics(x.metrics) : null,
}));

const mapAds = (rows: any[]) => rows.map(x => ({
  id: String(x.adGroupAd?.ad?.id ?? ''), type: x.adGroupAd?.ad?.type, status: x.adGroupAd?.status,
  strength: x.adGroupAd?.adStrength ?? null, approval: x.adGroupAd?.policySummary?.approvalStatus ?? null,
  final_urls: x.adGroupAd?.ad?.finalUrls ?? [],
  headlines: (x.adGroupAd?.ad?.responsiveSearchAd?.headlines ?? []).map((h: any) => h.text),
  descriptions: (x.adGroupAd?.ad?.responsiveSearchAd?.descriptions ?? []).map((h: any) => h.text),
  ad_group: x.adGroup?.name, campaign_id: String(x.campaign?.id ?? ''), campaign_name: x.campaign?.name,
}));

async function mapCriteria(gateway: Gateway, customerId: string, rows: any[]) {
  const geo = rows.map(r => r.campaignCriterion?.location?.geoTargetConstant).filter(Boolean) as string[];
  const names = new Map<string, string>();
  if (geo.length) {
    try {
      const out = await gateway.search(customerId, Q.geoNames(geo));
      for (const x of out.rows) names.set(x.geoTargetConstant?.resourceName, x.geoTargetConstant?.canonicalName || x.geoTargetConstant?.name);
    } catch { /* names are a nicety; ids are still shown */ }
  }
  return {
    locations: geo.map(rn => ({ resource: rn, name: names.get(rn) ?? null })),
    languages: rows.map(r => r.campaignCriterion?.language?.languageConstant).filter(Boolean),
    negative_keywords: rows.filter(r => r.campaignCriterion?.negative && r.campaignCriterion?.keyword).map(r => ({ text: r.campaignCriterion.keyword.text, match_type: r.campaignCriterion.keyword.matchType })),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// WRITES (system admins only)
// ═══════════════════════════════════════════════════════════════════════════
export async function handleCampaigns(d: Deps, body: any): Promise<Out> {
  if (!d.caller.isAdmin) return fail('forbidden', 'Only a system administrator can do this', {}, 403);
  const action = String(body?.action ?? '');

  // Light brake on writes: at most 30 audited actions per user per minute.
  const writes = !['settings_get', 'draft_list', 'draft_get', 'audit_list', 'detect_account', 'creative_url', 'interests_list', 'ad_get'].includes(action);
  if (writes) {
    const since = new Date(isoNow(d).getTime() - 60_000).toISOString();
    const { data: recent } = await d.db.from(T_AUDIT).select('id').eq('user_id', d.caller.userId).gte('created_at', since).limit(31);
    if ((recent || []).length >= 30) return fail('rate_limited', 'Too many changes in a minute. Please wait and try again.', {}, 429);
  }

  const settings = await loadSettings(d.db);
  try {
    switch (action) {
      case 'settings_get': return ok({ settings: settings ? { ...settings, login_customer_id: undefined } : null, connector: { secrets_present: d.missingSecrets.length === 0, missing: d.missingSecrets } });
      case 'detect_account': return await detectAccount(d);
      case 'settings_save': return await settingsSave(d, settings, body);
      case 'draft_list': return await draftList(d);
      case 'draft_get': return await draftGet(d, body);
      case 'draft_save': return await draftSave(d, settings, body);
      case 'draft_delete': return await draftDelete(d, body);
      case 'draft_validate': return await draftValidate(d, settings, body);
      case 'creative_upload': return await creativeUpload(d, settings, body);
      case 'creative_url': return await creativeUrl(d, body);
      case 'interests_list': return await interestsList(d, settings);
      case 'ad_get': return await adGet(d, settings, body);
      case 'ad_replace': return await adReplace(d, settings, body);
      case 'publish': return await publish(d, settings, body);
      case 'link_existing': return await linkExisting(d, settings, body);
      case 'set_status': return await setStatus(d, settings, body);
      case 'update_budget': return await updateBudget(d, settings, body);
      case 'audit_list': {
        const { data, error } = await d.db.from(T_AUDIT).select('*').order('created_at', { ascending: false }).limit(100);
        if (error) return fail('db_error', 'Could not read the audit log');
        return ok({ entries: data || [] });
      }
      default: return fail('unknown_action', 'Unknown action', {}, 400);
    }
  } catch (e) {
    return googleFail(e);
  }
}

async function readAccount(gateway: Gateway, customerId: string) {
  const { rows } = await gateway.search(customerId, Q.customer());
  const c = first(rows)?.customer;
  if (!c) throw new GoogleAdsError('Google returned no details for this account', { status: 404, code: 'no_data' });
  return { id: String(c.id ?? customerId), name: c.descriptiveName ?? null, currency_code: c.currencyCode ?? null, time_zone: c.timeZone ?? null, manager: c.manager === true, status: c.status ?? null };
}

async function detectAccount(d: Deps): Promise<Out> {
  if (!d.gateway) return fail('connector_not_configured', `The Google Ads connection is not set up for this project. Missing: ${d.missingSecrets.join(', ')}.`, { missing: d.missingSecrets });
  const ids = await d.gateway.listAccessibleCustomers();
  const accounts: any[] = [];
  for (const id of ids.slice(0, 5)) {
    try { accounts.push({ customer_id: id, ...(await readAccount(d.gateway, id)) }); }
    catch (e) { accounts.push({ customer_id: id, error: e instanceof GoogleAdsError ? e.message : 'Could not read this account' }); }
  }
  return ok({ accessible: ids.length, accounts });
}

async function settingsSave(d: Deps, current: Settings | null, body: any): Promise<Out> {
  const patch: Record<string, unknown> = { updated_by: d.caller.userId };
  const details: Record<string, unknown> = {};

  if (body?.max_daily_budget !== undefined) {
    const v = body.max_daily_budget === null || body.max_daily_budget === '' ? null : Number(body.max_daily_budget);
    if (v !== null && (!Number.isFinite(v) || v <= 0 || v > MAX_BUDGET_CAP || Math.abs(v * 100 - Math.round(v * 100)) > 1e-6)) return fail('bad_request', `The daily budget limit must be between 0.01 and ${MAX_BUDGET_CAP}, with at most two decimals`);
    patch.max_daily_budget = v;
    details.max_daily_budget = { from: current?.max_daily_budget ?? null, to: v };
  }

  if (body?.customer_id !== undefined) {
    const id = String(body.customer_id).replace(/[-\s]/g, '');
    if (!/^\d{10}$/.test(id)) return fail('bad_request', 'The customer ID must be 10 digits');
    if (id !== current?.customer_id) {
      if (!d.gateway) return fail('connector_not_configured', `The Google Ads connection is not set up for this project. Missing: ${d.missingSecrets.join(', ')}.`, { missing: d.missingSecrets });
      const accessible = await d.gateway.listAccessibleCustomers();
      if (!accessible.includes(id)) {
        await audit(d, { action: 'settings_save', result: 'blocked', customerId: id, error: 'account not accessible through the connection' });
        return fail('account_not_accessible', 'That Google Ads account is not reachable through the connected Google login.');
      }
      const info = await readAccount(d.gateway, id); // name, currency and timezone come from Google, not from the browser
      Object.assign(patch, { customer_id: id, account_name: info.name, currency_code: info.currency_code, time_zone: info.time_zone, last_verified_at: isoNow(d).toISOString() });
      details.customer_id = { from: current?.customer_id ?? null, to: id };
    }
  }
  if (body?.login_customer_id !== undefined) {
    const raw = body.login_customer_id === null ? '' : String(body.login_customer_id).replace(/[-\s]/g, '');
    const id = raw === '' ? null : raw;
    if (id !== null && !/^\d{10}$/.test(id)) return fail('bad_request', 'The manager account ID must be 10 digits');
    if (id !== (current?.login_customer_id ?? null)) {
      if (id !== null) {
        if (!d.gateway) return fail('connector_not_configured', `The Google Ads connection is not set up for this project. Missing: ${d.missingSecrets.join(', ')}.`, { missing: d.missingSecrets });
        const accessible = await d.gateway.listAccessibleCustomers();
        if (!accessible.includes(id)) {
          await audit(d, { action: 'settings_save', result: 'blocked', customerId: id, error: 'manager account not accessible through the connection' });
          return fail('account_not_accessible', 'That manager account is not reachable through the connected Google login. Use "Find accounts the connection can use" to see which ones are.');
        }
      }
      patch.login_customer_id = id;
      details.login_customer_id = { from: current?.login_customer_id ?? null, to: id };
    }
  }
  if (Object.keys(details).length === 0) return fail('bad_request', 'Nothing to save');

  // One row for each organization: change it, or add it when there is none yet.
  const { error } = current
    ? await d.db.from(T_SETTINGS).update(patch).eq('id', true)
    : await d.db.from(T_SETTINGS).insert({ id: true, ...patch });
  if (error) { await audit(d, { action: 'settings_save', result: 'error', details, error: error.message }); return fail('db_error', 'Could not save the settings'); }
  await audit(d, { action: 'settings_save', result: 'success', customerId: (patch.customer_id as string) ?? current?.customer_id ?? null, details });
  const saved = await loadSettings(d.db);
  return ok({ settings: saved ? { ...saved, login_customer_id: undefined } : null });
}

// ── drafts ───────────────────────────────────────────────────────────────────
const EDITABLE = ['draft', 'validated', 'failed'];

async function draftList(d: Deps): Promise<Out> {
  const { data, error } = await d.db.from(T_DRAFTS).select('id, campaign_type, name, status, google_campaign_id, last_error, payload, updated_at, created_at').order('updated_at', { ascending: false }).limit(100);
  if (error) return fail('db_error', 'Could not read the drafts');
  return ok({ drafts: (data || []).map((x: any) => ({ id: x.id, campaign_type: x.campaign_type, name: x.name, status: x.status, google_campaign_id: x.google_campaign_id, last_error: x.last_error, daily_budget: x.payload?.daily_budget ?? null, updated_at: x.updated_at, created_at: x.created_at })) });
}

async function loadDraft(d: Deps, id: unknown) {
  if (typeof id !== 'string' || !UUID.test(id)) return { out: fail('bad_request', 'Draft id is not valid') } as const;
  const { data, error } = await d.db.from(T_DRAFTS).select('*').eq('id', id).maybeSingle();
  if (error) return { out: fail('db_error', 'Could not read the draft') } as const;
  if (!data) return { out: fail('not_found', 'That draft was not found', {}, 404) } as const;
  return { draft: data } as const;
}

async function draftGet(d: Deps, body: any): Promise<Out> {
  const r = await loadDraft(d, body?.draft_id);
  return 'out' in r ? r.out : ok({ draft: r.draft });
}

async function draftSave(d: Deps, settings: Settings | null, body: any): Promise<Out> {
  const type = String(body?.campaign_type ?? 'SEARCH');
  if (!CAMPAIGN_TYPES.includes(type)) return fail('type_not_available', 'This campaign type cannot be created.');
  const payload = body?.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return fail('bad_request', 'Nothing to save');
  if (JSON.stringify(payload).length > 100_000) return fail('bad_request', 'The draft is too large');
  const name = String((payload as any).name ?? '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 100) return fail('bad_request', 'Enter a campaign name (up to 100 characters) before saving a draft');

  if (body?.draft_id) {
    const r = await loadDraft(d, body.draft_id);
    if ('out' in r) return r.out;
    if (!EDITABLE.includes(r.draft.status)) return fail('not_editable', 'This draft is being published or was already published, so it cannot be changed.', {}, 409);
    if (r.draft.campaign_type !== type) return fail('bad_request', 'A draft cannot change its campaign type.');
    const { data, error } = await d.db.from(T_DRAFTS).update({ name, payload, status: 'draft', validated_at: null, last_error: null, updated_by: d.caller.userId }).eq('id', r.draft.id).in('status', EDITABLE).select('id, status, updated_at').maybeSingle();
    if (error || !data) return fail('not_editable', 'This draft changed while you were editing. Reload it and try again.', {}, 409);
    await audit(d, { action: 'draft_save', result: 'success', draftId: data.id, customerId: settings?.customer_id, details: { name, daily_budget: (payload as any).daily_budget ?? null } });
    return ok({ draft_id: data.id, status: data.status, updated_at: data.updated_at });
  }
  const { data, error } = await d.db.from(T_DRAFTS).insert({ campaign_type: type, name, payload, status: 'draft', created_by: d.caller.userId, updated_by: d.caller.userId }).select('id, status, updated_at').single();
  if (error) { await audit(d, { action: 'draft_save', result: 'error', error: error.message }); return fail('db_error', 'Could not save the draft'); }
  await audit(d, { action: 'draft_save', result: 'success', draftId: data.id, customerId: settings?.customer_id, details: { name, daily_budget: (payload as any).daily_budget ?? null, created: true } });
  return ok({ draft_id: data.id, status: data.status, updated_at: data.updated_at });
}

async function draftDelete(d: Deps, body: any): Promise<Out> {
  const r = await loadDraft(d, body?.draft_id);
  if ('out' in r) return r.out;
  if (!EDITABLE.includes(r.draft.status)) return fail('not_editable', 'A draft that is being published or was published cannot be deleted.', {}, 409);
  const { error } = await d.db.from(T_DRAFTS).delete().eq('id', r.draft.id).in('status', EDITABLE);
  if (error) return fail('db_error', 'Could not delete the draft');
  await audit(d, { action: 'draft_delete', result: 'success', draftId: r.draft.id, details: { name: r.draft.name } });
  return ok({ deleted: true });
}

// ── one campaign, whatever its type: checked locally, then turned into the Google request ──
interface Invalid { errors: FieldError[]; warnings: string[] }
interface Valid { warnings: string[]; name: string; summary: Record<string, unknown>; operations: (suffix: string) => unknown[] }

/** Reads each uploaded image back from private storage and checks its REAL type and size (the browser's claims are not trusted). */
async function loadImages(d: Deps, refs: ImageRef[]): Promise<{ errors: FieldError[]; data: Record<string, string> }> {
  const errors: FieldError[] = []; const data: Record<string, string> = {};
  for (const [i, ref] of refs.entries()) {
    const label = `"${ref.name}"`;
    const { data: blob, error } = await d.db.storage.from(DG_BUCKET).download(ref.path);
    if (error || !blob) { errors.push({ field: `images[${i}]`, message: `${label} could not be found. Remove it and upload it again` }); continue; }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const info = readImageInfo(bytes);
    if (!info) { errors.push({ field: `images[${i}]`, message: `${label} is not a valid PNG, JPEG or GIF picture` }); continue; }
    const problem = checkImageForRole(info.width, info.height, bytes.length, ref.role);
    if (problem) { errors.push({ field: `images[${i}]`, message: `${label}: ${problem}` }); continue; }
    data[ref.path] = toBase64(bytes);
  }
  return { errors, data };
}

async function prepareCampaign(d: Deps, draft: any, maxDailyBudget: number | null): Promise<Invalid | Valid> {
  if (draft.campaign_type === 'DEMAND_GEN') {
    const v = validateDemandGenPayload(draft.payload, { maxDailyBudget });
    if (!v.valid || !v.normalized) return { errors: v.errors, warnings: v.warnings };
    const n = v.normalized;
    const images = await loadImages(d, n.images);
    if (images.errors.length) return { errors: images.errors, warnings: v.warnings };
    return {
      warnings: v.warnings, name: n.name,
      summary: { name: n.name, type: 'DEMAND_GEN', daily_budget: n.daily_budget, bidding_strategy: n.bidding_strategy, images: n.images.length, locations: n.locations.length },
      operations: (suffix) => buildDemandGenOperations(draft.__customerId as string, n, suffix, images.data),
    };
  }
  if (draft.campaign_type === 'DISPLAY') {
    const v = validateDisplayPayload(draft.payload, { maxDailyBudget });
    if (!v.valid || !v.normalized) return { errors: v.errors, warnings: v.warnings };
    const n = v.normalized;
    const images = await loadImages(d, n.images);
    if (images.errors.length) return { errors: images.errors, warnings: v.warnings };
    return {
      warnings: v.warnings, name: n.name,
      summary: { name: n.name, type: 'DISPLAY', daily_budget: n.daily_budget, bidding_strategy: n.bidding_strategy, images: n.images.length, locations: n.locations.length },
      operations: (suffix) => buildDisplayOperations(draft.__customerId as string, n, suffix, images.data),
    };
  }
  if (draft.campaign_type === 'YOUTUBE') {
    const v = validateYouTubePayload(draft.payload, { maxDailyBudget });
    if (!v.valid || !v.normalized) return { errors: v.errors, warnings: v.warnings };
    const n = v.normalized;
    return {
      warnings: v.warnings, name: n.name,
      summary: { name: n.name, type: 'YOUTUBE', daily_budget: n.daily_budget, bidding_strategy: n.bidding_strategy, video_id: n.video_id, locations: n.locations.length },
      operations: (suffix) => buildYouTubeOperations(draft.__customerId as string, n, suffix),
    };
  }
  const v = validateSearchPayload(draft.payload, { maxDailyBudget });
  if (!v.valid || !v.normalized) return { errors: v.errors, warnings: v.warnings };
  const n = v.normalized;
  return {
    warnings: v.warnings, name: n.name,
    summary: { name: n.name, daily_budget: n.daily_budget, bidding_strategy: n.bidding_strategy, keywords: n.keywords.length, locations: n.locations.length },
    operations: (suffix) => buildSearchOperations(draft.__customerId as string, n, suffix),
  };
}

async function nameInUse(gateway: Gateway, customerId: string, name: string) {
  const { rows } = await gateway.search(customerId, Q.campaignByName(name));
  return first(rows)?.campaign ?? null;
}

async function draftValidate(d: Deps, settings: Settings | null, body: any): Promise<Out> {
  const r = await loadDraft(d, body?.draft_id);
  if ('out' in r) return r.out;
  const draft = r.draft;
  if (!CAMPAIGN_TYPES.includes(draft.campaign_type)) return fail('type_not_available', 'This campaign type cannot be validated yet.');
  if (!EDITABLE.includes(draft.status)) return fail('not_editable', 'This draft is being published or was already published.', {}, 409);

  const local = await prepareCampaign(d, { ...draft, __customerId: settings?.customer_id ?? '' }, settings?.max_daily_budget ?? null);
  if ('errors' in local) {
    await d.db.from(T_DRAFTS).update({ status: 'draft', last_error: `${local.errors.length} problem(s) to fix`, updated_by: d.caller.userId }).eq('id', draft.id);
    await audit(d, { action: 'draft_validate', result: 'blocked', draftId: draft.id, customerId: settings?.customer_id, details: { errors: local.errors.length } });
    return ok({ valid: false, stage: 'local', errors: local.errors, warnings: local.warnings });
  }
  const g = ready(d, settings);
  if ('body' in g) return g;
  try {
    const clash = await nameInUse(g.gateway, g.customerId, local.name);
    if (clash) {
      const errors = [{ field: 'name', message: `A campaign named "${local.name}" already exists in Google Ads (ID ${clash.id}). Choose another name.` }];
      await d.db.from(T_DRAFTS).update({ status: 'draft', last_error: errors[0].message, updated_by: d.caller.userId }).eq('id', draft.id);
      await audit(d, { action: 'draft_validate', result: 'blocked', draftId: draft.id, customerId: g.customerId, details: { reason: 'name_in_use' } });
      return ok({ valid: false, stage: 'google', errors, warnings: local.warnings });
    }
    await g.gateway.mutate(g.customerId, local.operations(draft.idempotency_key.slice(0, 8)), true); // validate only: Google creates nothing
  } catch (e) {
    if (e instanceof GoogleAdsError) {
      const msg = [e.message, ...e.details].filter(Boolean).join(' | ').slice(0, 900);
      await d.db.from(T_DRAFTS).update({ status: 'draft', last_error: msg, updated_by: d.caller.userId }).eq('id', draft.id);
      await audit(d, { action: 'draft_validate', result: 'error', draftId: draft.id, customerId: g.customerId, error: msg });
      return ok({ valid: false, stage: 'google', errors: [{ field: 'google', message: e.message }, ...e.details.map(m => ({ field: 'google', message: m }))], warnings: local.warnings, google_status: e.status });
    }
    throw e;
  }
  await d.db.from(T_DRAFTS).update({ status: 'validated', validated_at: isoNow(d).toISOString(), last_error: null, updated_by: d.caller.userId }).eq('id', draft.id);
  await audit(d, { action: 'draft_validate', result: 'success', draftId: draft.id, customerId: g.customerId, details: { name: local.name } });
  return ok({ valid: true, stage: 'google', errors: [], warnings: local.warnings });
}

async function publish(d: Deps, settings: Settings | null, body: any): Promise<Out> {
  if (body?.confirm !== true) return fail('confirmation_required', 'Confirm that you want to create this campaign in Google Ads (it will be created paused).');
  const g = ready(d, settings);
  if ('body' in g) return g;
  const r = await loadDraft(d, body?.draft_id);
  if ('out' in r) return r.out;
  const draft = r.draft;
  if (!CAMPAIGN_TYPES.includes(draft.campaign_type)) return fail('type_not_available', 'This campaign type cannot be published yet.');
  if (draft.status === 'published') return fail('already_published', 'This draft was already published.', { google_campaign_id: draft.google_campaign_id }, 409);

  const v = await prepareCampaign(d, { ...draft, __customerId: g.customerId }, g.settings.max_daily_budget);
  if ('errors' in v) {
    await audit(d, { action: 'publish', result: 'blocked', draftId: draft.id, customerId: g.customerId, details: { errors: v.errors } });
    return ok({ published: false, stage: 'local', errors: v.errors, warnings: v.warnings });
  }

  // Only one request can win this claim. A second click or a second admin gets "already in progress".
  const { data: claimed, error: claimError } = await d.db.rpc('google_ads_claim_draft_for_publish', { p_id: draft.id, p_user: d.caller.userId });
  const row = Array.isArray(claimed) ? claimed[0] : claimed;
  if (claimError || !row) {
    await audit(d, { action: 'publish', result: 'blocked', draftId: draft.id, customerId: g.customerId, details: { reason: 'already_in_progress' } });
    return fail('already_in_progress', 'This draft is already being published, or it was published a moment ago.', {}, 409);
  }

  const summary = v.summary;
  const markFailed = async (message: string) => {
    await d.db.from(T_DRAFTS).update({ status: 'failed', last_error: message.slice(0, 900), updated_by: d.caller.userId }).eq('id', draft.id);
    await audit(d, { action: 'publish', result: 'error', draftId: draft.id, customerId: g.customerId, details: summary, error: message });
  };
  try {
    const account = await readAccount(g.gateway, g.customerId); // the account is checked again right before anything is created
    if (account.id !== g.customerId) throw new GoogleAdsError('The Google Ads account did not match the selected account', { status: 409, code: 'account_mismatch' });
    const clash = await nameInUse(g.gateway, g.customerId, v.name);
    if (clash) {
      const message = `A campaign named "${v.name}" already exists in Google Ads (ID ${clash.id}). If it is the one from an earlier attempt of this draft, use "Link existing campaign".`;
      await markFailed(message);
      return fail('name_in_use', message, { existing_campaign_id: String(clash.id) });
    }
    const reply = await g.gateway.mutate(g.customerId, v.operations(draft.idempotency_key.slice(0, 8)), false);
    const created = extractCreatedCampaign(reply);
    if (!created) throw new GoogleAdsError('Google accepted the request but did not return the new campaign', { status: 502, code: 'no_campaign_in_reply' });
    await d.db.from(T_DRAFTS).update({
      status: 'published', google_campaign_id: created.id, google_campaign_resource_name: created.resourceName, last_error: null,
      published_at: isoNow(d).toISOString(), published_by: d.caller.userId, updated_by: d.caller.userId,
    }).eq('id', draft.id);
    await audit(d, { action: 'publish', result: 'success', draftId: draft.id, campaignId: created.id, customerId: g.customerId, details: { ...summary, created_status: 'PAUSED' } });
    return ok({ published: true, campaign_id: created.id, status: 'PAUSED', message: 'The campaign was created in Google Ads and is PAUSED. Nothing is running or spending until you enable it.' });
  } catch (e) {
    const message = e instanceof GoogleAdsError ? [e.message, ...e.details].filter(Boolean).join(' | ') : 'Unexpected error while publishing';
    await markFailed(message);
    if (e instanceof GoogleAdsError) return fail('publish_failed', e.message, { details: e.details, google_status: e.status, google_code: e.code });
    throw e;
  }
}

// ── Demand Gen pictures (private storage, nothing is public) ────────────────
async function creativeUpload(d: Deps, settings: Settings | null, body: any): Promise<Out> {
  const name = String(body?.file_name ?? 'image').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 100) || 'image';
  const b64 = String(body?.data_base64 ?? '');
  if (!b64 || b64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 8) return fail('bad_request', `Each picture must be smaller than ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB`);
  let bytes: Uint8Array;
  try { bytes = fromBase64(b64); } catch { return fail('bad_request', 'The picture could not be read'); }
  if (bytes.length > MAX_IMAGE_BYTES) return fail('bad_request', `Each picture must be smaller than ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB`);
  const info = readImageInfo(bytes);
  if (!info) return fail('bad_request', 'Only PNG, JPEG or GIF pictures can be used');
  const path = `creatives/${crypto.randomUUID()}.${info.ext}`;
  const { error } = await d.db.storage.from(DG_BUCKET).upload(path, bytes, { contentType: info.mime, upsert: false });
  if (error) {
    await audit(d, { action: 'creative_upload', result: 'error', customerId: settings?.customer_id, details: { name }, error: error.message });
    return fail('storage_error', 'The picture could not be stored. The Google Ads picture storage may not be set up yet.');
  }
  await audit(d, { action: 'creative_upload', result: 'success', customerId: settings?.customer_id, details: { name, bytes: bytes.length, width: info.width, height: info.height } });
  return ok({ path, name, mime: info.mime, width: info.width, height: info.height, bytes: bytes.length, suggested_role: suggestRole(info.width, info.height) });
}

async function creativeUrl(d: Deps, body: any): Promise<Out> {
  const path = String(body?.path ?? '');
  if (!IMAGE_PATH.test(path)) return fail('bad_request', 'Picture reference is not valid');
  const { data, error } = await d.db.storage.from(DG_BUCKET).createSignedUrl(path, 300);
  if (error || !data?.signedUrl) return fail('not_found', 'The picture could not be found');
  return ok({ url: data.signedUrl });
}

// Interest categories for Demand Gen audiences (read-only list from Google)
async function interestsList(d: Deps, settings: Settings | null): Promise<Out> {
  const g = ready(d, settings);
  if ('body' in g) return g;
  const { rows } = await g.gateway.search(g.customerId, GAQL_USER_INTERESTS);
  const interests = rows.map(x => ({ id: String(x.userInterest?.userInterestId ?? ''), name: String(x.userInterest?.name ?? ''), type: String(x.userInterest?.taxonomyType ?? '') }))
    .filter(x => x.id && x.name).sort((a, b) => a.name.localeCompare(b.name));
  return ok({ interests });
}

// Changing the pictures and text of a Demand Gen campaign that already exists: a new ad replaces the old one, which is only paused.
async function demandGenCampaign(g: Ready, id: string) {
  const row = first((await g.gateway.search(g.customerId, Q.campaignOne(id))).rows);
  if (!row) return { out: fail('not_found', 'That campaign was not found in the Google Ads account.') } as const;
  if (row.campaign?.advertisingChannelType !== 'DEMAND_GEN') return { out: fail('not_supported', 'Only Demand Gen campaigns can be edited this way.') } as const;
  if (row.campaign?.status === 'REMOVED') return { out: fail('bad_request', 'A removed campaign cannot be changed.') } as const;
  const cur = mapCurrentAd((await g.gateway.search(g.customerId, gaqlDemandGenAds(id))).rows);
  if ('problem' in cur) return { out: fail('not_editable', cur.problem) } as const;
  return { campaign: { id, name: String(row.campaign?.name ?? ''), status: String(row.campaign?.status ?? '') }, ad: cur.ad } as const;
}

async function adGet(d: Deps, settings: Settings | null, body: any): Promise<Out> {
  const g = ready(d, settings);
  if ('body' in g) return g;
  const id = String(body?.campaign_id ?? '');
  if (!isId(id)) return fail('bad_request', 'Campaign id is not valid');
  const r = await demandGenCampaign(g, id);
  if ('out' in r) return r.out;
  const details = new Map<string, { url: string | null; width: number | null; height: number | null }>();
  if (r.ad.assets.length) {
    try {
      const out = await g.gateway.search(g.customerId, gaqlImageAssets(r.ad.assets.map(a => a.asset)));
      for (const x of out.rows) {
        const f = x.asset?.imageAsset?.fullSize;
        details.set(String(x.asset?.resourceName), { url: f?.url ?? null, width: f?.widthPixels != null ? Number(f.widthPixels) : null, height: f?.heightPixels != null ? Number(f.heightPixels) : null });
      }
    } catch { /* previews are a nicety; the pictures can still be kept or replaced */ }
  }
  return ok({ campaign: r.campaign, ad: { ...r.ad, assets: r.ad.assets.map(a => ({ ...a, ...(details.get(a.asset) ?? { url: null, width: null, height: null }) })) } });
}

async function adReplace(d: Deps, settings: Settings | null, body: any): Promise<Out> {
  const g = ready(d, settings);
  if ('body' in g) return g;
  const id = String(body?.campaign_id ?? '');
  if (!isId(id)) return fail('bad_request', 'Campaign id is not valid');
  const checkOnly = body?.validate_only === true;
  const action = checkOnly ? 'ad_replace_check' : 'ad_replace';
  const r = await demandGenCampaign(g, id);
  if ('out' in r) return r.out;

  const v = validateAdContent(body?.content, { customerId: g.customerId, currentAssets: new Set(r.ad.assets.map(a => a.asset)) });
  if (!v.valid || !v.normalized) {
    await audit(d, { action, result: 'blocked', campaignId: id, customerId: g.customerId, details: { errors: v.errors.length } });
    return ok({ valid: false, replaced: false, stage: 'local', errors: v.errors, warnings: v.warnings });
  }
  if (!checkOnly && String(body?.confirm_name ?? '').trim() !== r.campaign.name) {
    await audit(d, { action, result: 'blocked', campaignId: id, customerId: g.customerId, details: { reason: 'confirmation_missing' } });
    return fail('confirmation_required', 'To replace the ad content, type the campaign name exactly.');
  }
  const images = await loadImages(d, v.normalized.images);
  if (images.errors.length) {
    await audit(d, { action, result: 'blocked', campaignId: id, customerId: g.customerId, details: { errors: images.errors.length } });
    return ok({ valid: false, replaced: false, stage: 'local', errors: images.errors, warnings: v.warnings });
  }
  const suffix = crypto.randomUUID().slice(0, 8);
  const ops = buildAdReplacementOperations(g.customerId, r.ad.ad_group, r.ad.ad_group_ad, v.normalized, suffix, images.data, r.campaign.name);
  const before = { final_url: r.ad.final_url, business_name: r.ad.business_name, headlines: r.ad.headlines, descriptions: r.ad.descriptions, call_to_action: r.ad.call_to_action, pictures: r.ad.assets.length };
  const after = { final_url: v.normalized.final_url, business_name: v.normalized.business_name, headlines: v.normalized.headlines, descriptions: v.normalized.descriptions, call_to_action: v.normalized.call_to_action, pictures: v.normalized.kept.length + v.normalized.images.length };
  try {
    const reply = await g.gateway.mutate(g.customerId, ops, checkOnly); // validate only: Google changes nothing
    if (checkOnly) {
      await audit(d, { action, result: 'success', campaignId: id, customerId: g.customerId, details: { name: r.campaign.name } });
      return ok({ valid: true, replaced: false, stage: 'google', errors: [], warnings: v.warnings });
    }
    const newAd = (Array.isArray(reply?.mutateOperationResponses) ? reply.mutateOperationResponses : []).map((x: any) => x?.adGroupAdResult?.resourceName).find((x: unknown) => typeof x === 'string') ?? null;
    await audit(d, { action, result: 'success', campaignId: id, customerId: g.customerId, details: { name: r.campaign.name, old_ad_id: r.ad.ad_id, new_ad: newAd, old_ad: 'paused, not removed', before, after } });
    return ok({ valid: true, replaced: true, new_ad: newAd, old_ad_paused: true, campaign_status: r.campaign.status, message: 'A new ad with the new content was created and the old ad was paused. The old ad was not deleted.' });
  } catch (e) {
    if (e instanceof GoogleAdsError) {
      const msg = [e.message, ...e.details].filter(Boolean).join(' | ').slice(0, 900);
      await audit(d, { action, result: 'error', campaignId: id, customerId: g.customerId, details: { name: r.campaign.name }, error: msg });
      if (checkOnly) return ok({ valid: false, replaced: false, stage: 'google', errors: [{ field: 'google', message: e.message }, ...e.details.map(m => ({ field: 'google', message: m }))], warnings: v.warnings });
      return fail('replace_failed', e.message, { details: e.details, google_status: e.status, google_code: e.code, note: 'Nothing was changed.' });
    }
    throw e;
  }
}

async function linkExisting(d: Deps, settings: Settings | null, body: any): Promise<Out> {
  const g = ready(d, settings);
  if ('body' in g) return g;
  const r = await loadDraft(d, body?.draft_id);
  if ('out' in r) return r.out;
  const draft = r.draft;
  const id = String(body?.campaign_id ?? '');
  if (!isId(id)) return fail('bad_request', 'Campaign id is not valid');
  if (draft.status === 'published') return fail('already_published', 'This draft was already published.', {}, 409);
  const one = await g.gateway.search(g.customerId, Q.campaignOne(id));
  const row = first(one.rows);
  if (!row || row.campaign?.name !== draft.name) return fail('not_found', 'No campaign with this ID and this draft\'s name exists in the Google Ads account.');
  const { data, error } = await d.db.from(T_DRAFTS).update({ status: 'published', google_campaign_id: id, google_campaign_resource_name: `customers/${g.customerId}/campaigns/${id}`, last_error: null, published_at: isoNow(d).toISOString(), published_by: d.caller.userId, updated_by: d.caller.userId })
    .eq('id', draft.id).in('status', EDITABLE).select('id').maybeSingle();
  if (error || !data) return fail('not_editable', 'This draft changed in the meantime. Reload and try again.', {}, 409);
  await audit(d, { action: 'link_existing', result: 'success', draftId: draft.id, campaignId: id, customerId: g.customerId, details: { name: draft.name } });
  return ok({ linked: true, campaign_id: id });
}

// ── status and budget of existing campaigns ──────────────────────────────────
async function setStatus(d: Deps, settings: Settings | null, body: any): Promise<Out> {
  const g = ready(d, settings);
  if ('body' in g) return g;
  const id = String(body?.campaign_id ?? '');
  const target = String(body?.status ?? '').toUpperCase();
  if (!isId(id)) return fail('bad_request', 'Campaign id is not valid');
  if (target !== 'PAUSED' && target !== 'ENABLED') return fail('bad_request', 'Status must be paused or enabled');

  const one = await g.gateway.search(g.customerId, Q.campaignOne(id));
  const row = first(one.rows);
  if (!row) return fail('not_found', 'That campaign was not found in the Google Ads account.');
  const name = String(row.campaign?.name ?? '');
  const current = String(row.campaign?.status ?? '');
  if (current === 'REMOVED') return fail('bad_request', 'A removed campaign cannot be changed.');
  if (current === target) return ok({ changed: false, status: current });

  if (target === 'ENABLED') {
    // Enabling is the only action that can start spending, so it has its own explicit confirmation and budget check.
    if (body?.confirm_enable !== true || String(body?.confirm_name ?? '').trim() !== name) {
      await audit(d, { action: 'enable', result: 'blocked', campaignId: id, customerId: g.customerId, details: { reason: 'confirmation_missing' } });
      return fail('confirmation_required', 'To enable a campaign, type its exact name to confirm.');
    }
    const cap = g.settings.max_daily_budget;
    const budget = fromMicros(row.campaignBudget?.amountMicros);
    if (cap == null) { await audit(d, { action: 'enable', result: 'blocked', campaignId: id, customerId: g.customerId, details: { reason: 'no_budget_limit' } }); return fail('budget_limit_not_set', 'Set the daily budget limit in Google Ads > Settings before enabling a campaign.'); }
    if (!(budget > 0) || budget > cap) {
      await audit(d, { action: 'enable', result: 'blocked', campaignId: id, customerId: g.customerId, details: { reason: 'budget_above_limit', budget, cap } });
      return fail('budget_above_limit', `The campaign's daily budget (${budget}) is above the allowed limit (${cap}). Lower the budget first.`);
    }
  }
  const resourceName = `customers/${g.customerId}/campaigns/${id}`;
  try {
    await g.gateway.mutate(g.customerId, [{ campaignOperation: { update: { resourceName, status: target }, updateMask: 'status' } }], false);
  } catch (e) {
    await audit(d, { action: target === 'ENABLED' ? 'enable' : 'pause', result: 'error', campaignId: id, customerId: g.customerId, error: e instanceof Error ? e.message : 'error' });
    throw e;
  }
  await audit(d, { action: target === 'ENABLED' ? 'enable' : 'pause', result: 'success', campaignId: id, customerId: g.customerId, details: { name, from: current, to: target } });
  return ok({ changed: true, status: target });
}

async function updateBudget(d: Deps, settings: Settings | null, body: any): Promise<Out> {
  const g = ready(d, settings);
  if ('body' in g) return g;
  const id = String(body?.campaign_id ?? '');
  const amount = Number(body?.daily_budget);
  if (!isId(id)) return fail('bad_request', 'Campaign id is not valid');
  if (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) return fail('bad_request', 'Enter a daily budget above zero with at most two decimals');
  const cap = g.settings.max_daily_budget;
  if (cap == null) { await audit(d, { action: 'update_budget', result: 'blocked', campaignId: id, customerId: g.customerId, details: { reason: 'no_budget_limit' } }); return fail('budget_limit_not_set', 'Set the daily budget limit in Google Ads > Settings first.'); }
  if (amount > cap) { await audit(d, { action: 'update_budget', result: 'blocked', campaignId: id, customerId: g.customerId, details: { reason: 'above_limit', amount, cap } }); return fail('budget_above_limit', `The daily budget is above the allowed limit of ${cap}.`); }

  const one = await g.gateway.search(g.customerId, Q.campaignOne(id));
  const row = first(one.rows);
  if (!row) return fail('not_found', 'That campaign was not found in the Google Ads account.');
  if (row.campaignBudget?.explicitlyShared === true) return fail('shared_budget', 'This campaign uses a shared budget. Changing it would change other campaigns too, so it is not allowed here.');
  const budgetRn = String(row.campaign?.campaignBudget ?? row.campaignBudget?.resourceName ?? '');
  if (!budgetRn.startsWith(`customers/${g.customerId}/campaignBudgets/`)) return fail('bad_reply', 'Google did not return a valid budget for this campaign.');
  const before = fromMicros(row.campaignBudget?.amountMicros);
  await g.gateway.mutate(g.customerId, [{ campaignBudgetOperation: { update: { resourceName: budgetRn, amountMicros: String(toMicros(amount)) }, updateMask: 'amount_micros' } }], false);
  await audit(d, { action: 'update_budget', result: 'success', campaignId: id, customerId: g.customerId, details: { name: row.campaign?.name, from: before, to: amount } });
  return ok({ daily_budget: amount, previous: before });
}

export { channelLabel };
