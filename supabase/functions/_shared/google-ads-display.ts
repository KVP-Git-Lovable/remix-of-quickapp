// Display campaigns (responsive picture ads across websites and apps): validation and the Google Ads create request.
// Pure functions only. Pictures use the same private storage and the same checks as Demand Gen.
//
// [documented] (Google's responsive display ad limits): headlines up to 5 (30 characters), one long headline (90), descriptions up to 5 (90),
//              business name (25), landscape pictures 1.91:1 (min 600x314), square pictures 1:1 (min 300x300), square logos 1:1 (min 128x128).
// [unverified] exact REST field names (responsiveDisplayAd, squareLogoImages, ad group type, callToActionText). Google's own
//              "validate only" check, run before any publish, confirms them. Nothing is bypassed if it disagrees.
import {
  CALLS_TO_ACTION, IMAGE_PATH, checkImageForRole, type ImageRef, type ImageRole,
} from './google-ads-demandgen.ts';
import { clean, hasAtMostTwoDecimals, normalizeTargets, toMicros, type FieldError, type TargetInput } from './google-ads-search.ts';

export const DISPLAY_BIDDING = ['MAXIMIZE_CLICKS', 'MAXIMIZE_CONVERSIONS'] as const;
export type DisplayBidding = typeof DISPLAY_BIDDING[number];

export interface DisplayPayload {
  name: string;
  daily_budget: number;
  bidding_strategy: DisplayBidding;
  max_cpc: number | null;
  locations: TargetInput[];
  languages: TargetInput[];
  final_url: string;
  business_name: string;
  headlines: string[];
  long_headline: string;
  descriptions: string[];
  call_to_action: string;
  images: ImageRef[];
}
export interface DisplayValidation { valid: boolean; errors: FieldError[]; warnings: string[]; normalized: DisplayPayload | null }

export function validateDisplayPayload(input: any, ctx: { maxDailyBudget: number | null }): DisplayValidation {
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

  const strategy = String(p.bidding_strategy ?? '').toUpperCase() as DisplayBidding;
  if (!(DISPLAY_BIDDING as readonly string[]).includes(strategy)) errors.push({ field: 'bidding_strategy', message: 'Choose a bidding strategy' });
  let maxCpc: number | null = null;
  if (strategy === 'MAXIMIZE_CLICKS' && p.max_cpc !== null && p.max_cpc !== undefined && p.max_cpc !== '') {
    maxCpc = Number(p.max_cpc);
    if (!Number.isFinite(maxCpc) || maxCpc <= 0) errors.push({ field: 'max_cpc', message: 'Highest cost per click must be above zero' });
    else if (!hasAtMostTwoDecimals(maxCpc)) errors.push({ field: 'max_cpc', message: 'Highest cost per click can have at most two decimals' });
    else if (Number.isFinite(budget) && maxCpc > budget) errors.push({ field: 'max_cpc', message: 'Highest cost per click cannot be above the daily budget' });
  }
  if (strategy === 'MAXIMIZE_CONVERSIONS') warnings.push('Maximize Conversions needs conversion tracking set up in Google Ads to work well.');

  const locations = normalizeTargets(p.locations, 'locations', errors, 50, 'location');
  const languages = normalizeTargets(p.languages, 'languages', errors, 10, 'language');

  const finalUrl = clean(p.final_url);
  let urlOk = false;
  try { const u = new URL(finalUrl); urlOk = (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname.includes('.'); } catch { /* invalid */ }
  if (!finalUrl) errors.push({ field: 'final_url', message: 'Enter the landing page address' });
  else if (!urlOk || finalUrl.length > 2000) errors.push({ field: 'final_url', message: 'Enter a full web address such as https://example.com/page' });
  else if (finalUrl.startsWith('http://')) warnings.push('The landing page uses http. Google prefers https.');

  const business = clean(p.business_name);
  if (!business) errors.push({ field: 'business_name', message: 'Enter the business name shown on the ad' });
  else if (business.length > 25) errors.push({ field: 'business_name', message: 'Business name can be at most 25 characters' });

  const textList = (raw: unknown, field: string, max: number, maxLen: number): string[] => {
    const list = (Array.isArray(raw) ? raw : []).map(clean).filter(Boolean);
    const seen = new Set<string>();
    list.forEach((t, i) => {
      if (t.length > maxLen) errors.push({ field: `${field}[${i}]`, message: `"${t.slice(0, 25)}…" is longer than ${maxLen} characters` });
      if (seen.has(t.toLowerCase())) errors.push({ field: `${field}[${i}]`, message: `"${t}" is repeated` });
      seen.add(t.toLowerCase());
    });
    if (list.length < 1) errors.push({ field, message: 'Add at least 1' });
    if (list.length > max) errors.push({ field, message: `Add at most ${max}` });
    return list;
  };
  const headlines = textList(p.headlines, 'headlines', 5, 30);
  const descriptions = textList(p.descriptions, 'descriptions', 5, 90);
  const longHeadline = clean(p.long_headline);
  if (!longHeadline) errors.push({ field: 'long_headline', message: 'Enter the long headline' });
  else if (longHeadline.length > 90) errors.push({ field: 'long_headline', message: 'The long headline can be at most 90 characters' });

  const cta = clean(p.call_to_action);
  if (!(CALLS_TO_ACTION as readonly string[]).includes(cta)) errors.push({ field: 'call_to_action', message: 'Choose a button from the list, or leave it automatic' });

  const images: ImageRef[] = [];
  const seenPaths = new Set<string>();
  (Array.isArray(p.images) ? p.images : []).forEach((im: any, i: number) => {
    const path = String(im?.path ?? ''); const role = String(im?.role ?? '') as ImageRole;
    if (!IMAGE_PATH.test(path)) { errors.push({ field: `images[${i}]`, message: 'An image reference is not valid. Remove it and upload it again' }); return; }
    if (seenPaths.has(path)) return;
    seenPaths.add(path);
    if (role !== 'landscape' && role !== 'square' && role !== 'logo') { errors.push({ field: `images[${i}]`, message: `"${clean(im?.name) || 'An image'}" must be a landscape picture, a square picture or a logo` }); return; }
    const width = Number(im?.width); const height = Number(im?.height); const bytes = Number(im?.bytes);
    const problem = checkImageForRole(width, height, bytes, role);
    if (problem) errors.push({ field: `images[${i}]`, message: `"${clean(im?.name) || 'An image'}": ${problem}` });
    images.push({ path, role, name: clean(im?.name).slice(0, 100) || 'image', width, height, bytes, mime: String(im?.mime ?? '') });
  });
  const count = (r: ImageRole) => images.filter(i => i.role === r).length;
  if (count('landscape') < 1) errors.push({ field: 'images', message: 'Add at least one landscape picture (1.91:1)' });
  if (count('square') < 1) errors.push({ field: 'images', message: 'Add at least one square picture (1:1)' });
  if (count('landscape') > 15) errors.push({ field: 'images', message: 'Use at most 15 landscape pictures' });
  if (count('square') > 15) errors.push({ field: 'images', message: 'Use at most 15 square pictures' });
  if (count('logo') > 5) errors.push({ field: 'images', message: 'Use at most 5 logos' });
  if (count('logo') === 0) warnings.push('A square logo is recommended so the ad shows your brand.');

  const valid = errors.length === 0;
  return {
    valid, errors, warnings,
    normalized: valid ? {
      name, daily_budget: budget, bidding_strategy: strategy, max_cpc: maxCpc, locations, languages, final_url: finalUrl, business_name: business,
      headlines, long_headline: longHeadline, descriptions, call_to_action: cta, images,
    } : null,
  };
}

/**
 * One atomic GoogleAdsService.Mutate: pictures (assets) > budget(-1) > campaign(-2) > criteria > ad group(-3) > responsive display ad.
 * The campaign is ALWAYS created PAUSED. This function never produces an enabled campaign.
 */
export function buildDisplayOperations(customerId: string, p: DisplayPayload, uniqueSuffix: string, imageData: Record<string, string>): unknown[] {
  const budgetRn = `customers/${customerId}/campaignBudgets/-1`;
  const campaignRn = `customers/${customerId}/campaigns/-2`;
  const adGroupRn = `customers/${customerId}/adGroups/-3`;
  const assetRn = (i: number) => `customers/${customerId}/assets/-${10 + i}`;

  const ops: unknown[] = [];
  p.images.forEach((im, i) => {
    const data = imageData[im.path];
    if (!data) throw new Error(`Image data missing for ${im.path}`);
    ops.push({ assetOperation: { create: { resourceName: assetRn(i), name: `${p.name} - ${im.role} ${i + 1} - ${uniqueSuffix}`.slice(0, 120), type: 'IMAGE', imageAsset: { data } } } });
  });

  const bidding: Record<string, unknown> = p.bidding_strategy === 'MAXIMIZE_CLICKS'
    ? { targetSpend: p.max_cpc != null ? { cpcBidCeilingMicros: String(toMicros(p.max_cpc)) } : {} }
    : { maximizeConversions: {} };

  ops.push(
    { campaignBudgetOperation: { create: {
      resourceName: budgetRn, name: `${p.name} - budget - ${uniqueSuffix}`.slice(0, 200),
      amountMicros: String(toMicros(p.daily_budget)), deliveryMethod: 'STANDARD', explicitlyShared: false,
    } } },
    { campaignOperation: { create: {
      resourceName: campaignRn, name: p.name, status: 'PAUSED', advertisingChannelType: 'DISPLAY', campaignBudget: budgetRn,
      geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE', negativeGeoTargetType: 'PRESENCE' },
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
      ...bidding,
    } } },
  );
  for (const l of p.locations) ops.push({ campaignCriterionOperation: { create: { campaign: campaignRn, location: { geoTargetConstant: `geoTargetConstants/${l.id}` } } } });
  for (const l of p.languages) ops.push({ campaignCriterionOperation: { create: { campaign: campaignRn, language: { languageConstant: `languageConstants/${l.id}` } } } });
  ops.push({ adGroupOperation: { create: { resourceName: adGroupRn, name: `${p.name} - Ad group 1`.slice(0, 255), campaign: campaignRn, status: 'ENABLED', type: 'DISPLAY_STANDARD' } } });

  const refs = (role: ImageRole) => p.images.map((im, i) => ({ im, i })).filter(x => x.im.role === role).map(x => ({ asset: assetRn(x.i) }));
  const logos = refs('logo');
  ops.push({ adGroupAdOperation: { create: {
    adGroup: adGroupRn, status: 'ENABLED',
    ad: {
      finalUrls: [p.final_url],
      responsiveDisplayAd: {
        businessName: p.business_name,
        headlines: p.headlines.map(text => ({ text })), longHeadline: { text: p.long_headline }, descriptions: p.descriptions.map(text => ({ text })),
        marketingImages: refs('landscape'), squareMarketingImages: refs('square'),
        ...(logos.length ? { squareLogoImages: logos } : {}),
        ...(p.call_to_action ? { callToActionText: p.call_to_action } : {}),
      },
    },
  } } });
  return ops;
}
