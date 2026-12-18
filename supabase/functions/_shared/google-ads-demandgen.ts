// Demand Gen campaigns (image ads): validation, image checks and the Google Ads create request.
// Pure functions only: no network, no database, no storage. Everything here can be tested on its own.
//
// Facts used here are marked
//   [documented]  taken from Google's DemandGenMultiAssetAdInfo reference (v25): business name is required (max 25 characters),
//                 at least one landscape (1.91:1, min 600x314) or square (1:1) image, logos 1:1 (min 128x128, 1 to 5),
//                 marketing + square + portrait images together at most 20, headlines up to 5 (40 chars), descriptions up to 5 (90 chars).
//   [unverified]  field names written from memory of the API (channel controls, call to action text, asset request shape).
//                 Google's own "validate only" check, run before any publish, is what confirms them. Nothing is bypassed if it disagrees.
import {
  clean, hasAtMostTwoDecimals, normalizeTargets, toMicros, type FieldError, type TargetInput,
} from './google-ads-search.ts';

export const DG_BUCKET = 'google-ads-creatives';
export const DG_BIDDING = ['MAXIMIZE_CLICKS', 'MAXIMIZE_CONVERSIONS'] as const;
export type DgBidding = typeof DG_BIDDING[number];

export const IMAGE_ROLES = ['landscape', 'square', 'portrait', 'logo'] as const;
export type ImageRole = typeof IMAGE_ROLES[number];

export const CHANNELS = ['youtube_in_stream', 'youtube_in_feed', 'youtube_shorts', 'discover', 'gmail', 'display'] as const;
export type Channel = typeof CHANNELS[number];
export const CHANNEL_LABELS: Record<Channel, string> = {
  youtube_in_stream: 'YouTube in-stream', youtube_in_feed: 'YouTube in-feed', youtube_shorts: 'YouTube Shorts',
  discover: 'Discover', gmail: 'Gmail', display: 'Display network',
};

/** Choices for the button on the ad. Empty = let Google choose automatically. [unverified] exact accepted strings */
export const CALLS_TO_ACTION = ['', 'Learn more', 'Shop now', 'Sign up', 'Book now', 'Contact us', 'Get quote', 'Apply now', 'Order now', 'Download', 'Subscribe'] as const;

export const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // our own cap per uploaded image
export const IMAGE_PATH = /^creatives\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif)$/;

/** Who sees the ad besides place and language. Everything selected (the default) means "no restriction", and sends nothing to Google.
 *  Anything left unselected is EXCLUDED with a negative ad group criterion (the shape in Google's demographic targeting sample).
 *  [unverified] that Demand Gen accepts every value here: Google's validate-only check says so before anything is created. */
export const AGE_RANGES = [
  ['AGE_RANGE_18_24', '18-24'], ['AGE_RANGE_25_34', '25-34'], ['AGE_RANGE_35_44', '35-44'], ['AGE_RANGE_45_54', '45-54'],
  ['AGE_RANGE_55_64', '55-64'], ['AGE_RANGE_65_UP', '65 and over'], ['AGE_RANGE_UNDETERMINED', 'Age unknown'],
] as const;
export const GENDERS = [['MALE', 'Male'], ['FEMALE', 'Female'], ['UNDETERMINED', 'Gender unknown']] as const;
export interface AudiencePayload { ages: string[]; genders: string[]; interests: TargetInput[] }
export const allAudience = (): AudiencePayload => ({ ages: AGE_RANGES.map(a => a[0]), genders: GENDERS.map(g => g[0]), interests: [] });

/** Google's list of interest categories (affinity and in-market), read with an ordinary search. */
export const GAQL_USER_INTERESTS = "SELECT user_interest.user_interest_id, user_interest.name, user_interest.taxonomy_type FROM user_interest WHERE user_interest.taxonomy_type IN ('AFFINITY', 'IN_MARKET')";

export interface ImageRef { path: string; name: string; role: ImageRole; width: number; height: number; bytes: number; mime: string }
export interface DemandGenPayload {
  name: string;
  daily_budget: number;
  bidding_strategy: DgBidding;
  max_cpc: number | null;
  locations: TargetInput[];
  languages: TargetInput[];
  channels: Record<Channel, boolean>;
  final_url: string;
  business_name: string;
  headlines: string[];
  descriptions: string[];
  call_to_action: string;
  images: ImageRef[];
  audience: AudiencePayload;
}
export interface DgValidation { valid: boolean; errors: FieldError[]; warnings: string[]; normalized: DemandGenPayload | null }

// ── reading an image's real size ─────────────────────────────────────────────
export interface ImageInfo { mime: 'image/png' | 'image/jpeg' | 'image/gif'; ext: 'png' | 'jpg' | 'gif'; width: number; height: number }

/** Reads the type and size from the file itself (never from what the browser claims). */
export function readImageInfo(b: Uint8Array): ImageInfo | null {
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const w = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
    const h = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
    return w > 0 && h > 0 ? { mime: 'image/png', ext: 'png', width: w, height: h } : null;
  }
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    const w = b[6] | (b[7] << 8); const h = b[8] | (b[9] << 8);
    return w > 0 && h > 0 ? { mime: 'image/gif', ext: 'gif', width: w, height: h } : null;
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; }
      const len = (b[i + 2] << 8) | b[i + 3];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = (b[i + 5] << 8) | b[i + 6]; const w = (b[i + 7] << 8) | b[i + 8];
        return w > 0 && h > 0 ? { mime: 'image/jpeg', ext: 'jpg', width: w, height: h } : null;
      }
      if (len < 2) return null;
      i += 2 + len;
    }
  }
  return null;
}

const RULES: Record<ImageRole, { ratio: number; minW: number; minH: number; label: string }> = {
  landscape: { ratio: 1.91, minW: 600, minH: 314, label: 'Landscape image (1.91:1, at least 600 x 314)' },
  square: { ratio: 1, minW: 300, minH: 300, label: 'Square image (1:1, at least 300 x 300)' },
  portrait: { ratio: 0.8, minW: 480, minH: 600, label: 'Portrait image (4:5, at least 480 x 600)' },
  logo: { ratio: 1, minW: 128, minH: 128, label: 'Logo (1:1, at least 128 x 128)' },
};
export const roleLabel = (r: ImageRole) => RULES[r].label;

/** null = fine, otherwise a sentence that says what is wrong. Ratio tolerance is 1% as Google documents. */
export function checkImageForRole(width: number, height: number, bytes: number, role: ImageRole): string | null {
  const r = RULES[role];
  if (!r) return 'Choose what this image is for';
  if (bytes > MAX_IMAGE_BYTES) return `The file is larger than ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB`;
  if (width < r.minW || height < r.minH) return `Too small for a ${role} image: it is ${width} x ${height}, the minimum is ${r.minW} x ${r.minH}`;
  const actual = width / height;
  if (Math.abs(actual / r.ratio - 1) > 0.01) return `The shape does not fit a ${role} image: it is ${width} x ${height} (${actual.toFixed(2)}:1), it must be ${r.ratio === 1 ? '1:1' : r.ratio === 0.8 ? '4:5' : '1.91:1'}`;
  return null;
}

/** Which role an image's shape fits, if any. Only a hint for the screen. */
export function suggestRole(width: number, height: number): ImageRole | null {
  for (const role of ['landscape', 'square', 'portrait'] as ImageRole[]) {
    if (checkImageForRole(width, height, 0, role) === null) return role;
  }
  return null;
}

// ── base64 helpers (work the same in Deno and in tests) ──────────────────────
export function fromBase64(s: string): Uint8Array {
  const bin = atob(s); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

// ── validation ───────────────────────────────────────────────────────────────
export const emptyChannels = (): Record<Channel, boolean> => ({ youtube_in_stream: true, youtube_in_feed: true, youtube_shorts: true, discover: true, gmail: true, display: true });

export function validateDemandGenPayload(input: any, ctx: { maxDailyBudget: number | null }): DgValidation {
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

  const strategy = String(p.bidding_strategy ?? '').toUpperCase() as DgBidding;
  if (!(DG_BIDDING as readonly string[]).includes(strategy)) errors.push({ field: 'bidding_strategy', message: 'Choose a bidding strategy' });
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

  const channels = emptyChannels();
  for (const c of CHANNELS) channels[c] = p.channels?.[c] === undefined ? true : p.channels[c] === true;
  if (!CHANNELS.some(c => channels[c])) errors.push({ field: 'channels', message: 'Choose at least one place where the ad can appear' });

  const finalUrl = clean(p.final_url);
  let urlOk = false;
  try { const u = new URL(finalUrl); urlOk = (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname.includes('.'); } catch { /* invalid */ }
  if (!finalUrl) errors.push({ field: 'final_url', message: 'Enter the landing page address' });
  else if (!urlOk || finalUrl.length > 2000) errors.push({ field: 'final_url', message: 'Enter a full web address such as https://example.com/page' });
  else if (finalUrl.startsWith('http://')) warnings.push('The landing page uses http. Google prefers https.');

  const business = clean(p.business_name);
  if (!business) errors.push({ field: 'business_name', message: 'Enter the business name shown on the ad' });
  else if (business.length > 25) errors.push({ field: 'business_name', message: 'Business name can be at most 25 characters' });

  const textList = (raw: unknown, field: string, min: number, max: number, maxLen: number): string[] => {
    const list = (Array.isArray(raw) ? raw : []).map(clean).filter(Boolean);
    const seen = new Set<string>();
    list.forEach((t, i) => {
      if (t.length > maxLen) errors.push({ field: `${field}[${i}]`, message: `"${t.slice(0, 25)}…" is longer than ${maxLen} characters` });
      if (seen.has(t.toLowerCase())) errors.push({ field: `${field}[${i}]`, message: `"${t}" is repeated` });
      seen.add(t.toLowerCase());
    });
    if (list.length < min) errors.push({ field, message: `Add at least ${min}` });
    if (list.length > max) errors.push({ field, message: `Add at most ${max}` });
    return list;
  };
  const headlines = textList(p.headlines, 'headlines', 1, 5, 40);
  const descriptions = textList(p.descriptions, 'descriptions', 1, 5, 90);

  const cta = clean(p.call_to_action);
  if (!(CALLS_TO_ACTION as readonly string[]).includes(cta)) errors.push({ field: 'call_to_action', message: 'Choose a button from the list, or leave it automatic' });

  const audience = allAudience();
  if (p.audience && typeof p.audience === 'object') {
    const pick = (raw: unknown, allowed: readonly (readonly [string, string])[], field: string, label: string): string[] => {
      if (raw === undefined) return allowed.map(a => a[0]);
      const list = Array.isArray(raw) ? raw.map(String) : [];
      const known = new Set(allowed.map(a => a[0]));
      if (list.some(v => !known.has(v))) errors.push({ field, message: `A ${label} choice is not valid` });
      const out = allowed.map(a => a[0]).filter(v => list.includes(v));
      if (out.length === 0) errors.push({ field, message: `Choose at least one ${label} (otherwise nobody could see the ad)` });
      return out;
    };
    audience.ages = pick(p.audience.ages, AGE_RANGES, 'audience.ages', 'age group');
    audience.genders = pick(p.audience.genders, GENDERS, 'audience.genders', 'gender option');
    const seenInterest = new Set<string>();
    for (const t of Array.isArray(p.audience.interests) ? p.audience.interests : []) {
      const id = String(t?.id ?? '').trim();
      if (!/^\d{1,12}$/.test(id)) { errors.push({ field: 'audience.interests', message: 'An interest entry is not valid' }); continue; }
      if (seenInterest.has(id)) continue;
      seenInterest.add(id);
      audience.interests.push({ id, name: clean(t?.name).slice(0, 120) || id });
    }
    if (audience.interests.length > 20) errors.push({ field: 'audience.interests', message: 'Choose at most 20 interests' });
  }

  const images: ImageRef[] = [];
  const seenPaths = new Set<string>();
  (Array.isArray(p.images) ? p.images : []).forEach((im: any, i: number) => {
    const path = String(im?.path ?? '');
    const role = String(im?.role ?? '') as ImageRole;
    if (!IMAGE_PATH.test(path)) { errors.push({ field: `images[${i}]`, message: 'An image reference is not valid. Remove it and upload it again' }); return; }
    if (seenPaths.has(path)) return;
    seenPaths.add(path);
    if (!(IMAGE_ROLES as readonly string[]).includes(role)) { errors.push({ field: `images[${i}]`, message: `"${clean(im?.name) || 'An image'}" needs a purpose (landscape, square, portrait or logo)` }); return; }
    const width = Number(im?.width); const height = Number(im?.height); const bytes = Number(im?.bytes);
    const problem = checkImageForRole(width, height, bytes, role);
    if (problem) errors.push({ field: `images[${i}]`, message: `"${clean(im?.name) || 'An image'}": ${problem}` });
    images.push({ path, role, name: clean(im?.name).slice(0, 100) || 'image', width, height, bytes, mime: String(im?.mime ?? '') });
  });
  const count = (r: ImageRole) => images.filter(i => i.role === r).length;
  if (count('landscape') + count('square') === 0) errors.push({ field: 'images', message: 'Add at least one landscape or square image' });
  if (count('logo') < 1) errors.push({ field: 'images', message: 'Add a logo (square, at least 128 x 128)' });
  if (count('logo') > 5) errors.push({ field: 'images', message: 'Use at most 5 logos' });
  if (count('landscape') + count('square') + count('portrait') > 20) errors.push({ field: 'images', message: 'Use at most 20 landscape, square and portrait images in total' });
  if (count('landscape') + count('square') > 0 && (count('landscape') === 0 || count('square') === 0)) warnings.push('Google shows ads best with both a landscape and a square image.');

  const valid = errors.length === 0;
  return {
    valid, errors, warnings,
    normalized: valid ? {
      name, daily_budget: budget, bidding_strategy: strategy, max_cpc: maxCpc, locations, languages, channels, final_url: finalUrl,
      business_name: business, headlines, descriptions, call_to_action: cta, images, audience,
    } : null,
  };
}

// ── the Google Ads create request ────────────────────────────────────────────
/**
 * One atomic GoogleAdsService.Mutate: image assets(-10..) > budget(-1) > campaign(-2) > criteria > ad group(-3) > ad.
 * The campaign is ALWAYS created PAUSED. This function never produces an enabled campaign.
 * `imageData` maps each image path to its base64 content (read from private storage on the server).
 * [unverified] exact v25 field names for assets, channel controls and the multi-asset ad: checked by Google's validate-only call.
 */
export function buildDemandGenOperations(customerId: string, p: DemandGenPayload, uniqueSuffix: string, imageData: Record<string, string>): unknown[] {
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
      resourceName: campaignRn, name: p.name, status: 'PAUSED', advertisingChannelType: 'DEMAND_GEN', campaignBudget: budgetRn,
      geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE', negativeGeoTargetType: 'PRESENCE' },
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
      ...bidding,
    } } },
  );
  for (const l of p.locations) ops.push({ campaignCriterionOperation: { create: { campaign: campaignRn, location: { geoTargetConstant: `geoTargetConstants/${l.id}` } } } });
  for (const l of p.languages) ops.push({ campaignCriterionOperation: { create: { campaign: campaignRn, language: { languageConstant: `languageConstants/${l.id}` } } } });

  const allChannels = CHANNELS.every(c => p.channels[c]);
  ops.push({ adGroupOperation: { create: {
    resourceName: adGroupRn, name: `${p.name} - Ad group 1`.slice(0, 255), campaign: campaignRn, status: 'ENABLED',
    // Default is every channel, so the setting is only sent when the admin turned some off.
    ...(allChannels ? {} : { demandGenAdGroupSettings: { channelControls: { selectedChannels: {
      youtubeInStream: p.channels.youtube_in_stream, youtubeInFeed: p.channels.youtube_in_feed, youtubeShorts: p.channels.youtube_shorts,
      discover: p.channels.discover, gmail: p.channels.gmail, display: p.channels.display,
    } } } }),
  } } });

  // Audience: only what was narrowed down is sent. Unselected age groups / genders are excluded; chosen interests are targeted.
  for (const [value] of AGE_RANGES) if (!p.audience.ages.includes(value)) ops.push({ adGroupCriterionOperation: { create: { adGroup: adGroupRn, negative: true, ageRange: { type: value } } } });
  for (const [value] of GENDERS) if (!p.audience.genders.includes(value)) ops.push({ adGroupCriterionOperation: { create: { adGroup: adGroupRn, negative: true, gender: { type: value } } } });
  for (const t of p.audience.interests) ops.push({ adGroupCriterionOperation: { create: { adGroup: adGroupRn, userInterest: { userInterestCategory: `customers/${customerId}/userInterests/${t.id}` } } } });

  const refs = (role: ImageRole) => p.images.map((im, i) => ({ im, i })).filter(x => x.im.role === role).map(x => ({ asset: assetRn(x.i) }));
  const landscape = refs('landscape'); const square = refs('square'); const portrait = refs('portrait'); const logos = refs('logo');
  ops.push({ adGroupAdOperation: { create: {
    adGroup: adGroupRn, status: 'ENABLED',
    ad: {
      finalUrls: [p.final_url],
      demandGenMultiAssetAd: {
        businessName: p.business_name,
        headlines: p.headlines.map(text => ({ text })), descriptions: p.descriptions.map(text => ({ text })),
        ...(landscape.length ? { marketingImages: landscape } : {}), ...(square.length ? { squareMarketingImages: square } : {}),
        ...(portrait.length ? { portraitMarketingImages: portrait } : {}), logoImages: logos,
        ...(p.call_to_action ? { callToActionText: p.call_to_action } : {}),
      },
    },
  } } });
  return ops;
}

// ── changing the pictures and text of a campaign that already exists ─────────
// A published ad is replaced, not edited in place: a NEW ad is created in the same ad group and the OLD ad is PAUSED (never removed),
// in one atomic request. If anything fails, nothing changes. The old ad stays in Google Ads and can be switched back on there.
// [unverified] whether Google lets a Demand Gen ad be edited in place: the replace route works either way.

export const gaqlDemandGenAds = (campaignId: string) =>
  `SELECT ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.ad.id, ad_group_ad.ad.final_urls, ` +
  `ad_group_ad.ad.demand_gen_multi_asset_ad.business_name, ad_group_ad.ad.demand_gen_multi_asset_ad.headlines, ad_group_ad.ad.demand_gen_multi_asset_ad.descriptions, ` +
  `ad_group_ad.ad.demand_gen_multi_asset_ad.call_to_action_text, ad_group_ad.ad.demand_gen_multi_asset_ad.marketing_images, ad_group_ad.ad.demand_gen_multi_asset_ad.square_marketing_images, ` +
  `ad_group_ad.ad.demand_gen_multi_asset_ad.portrait_marketing_images, ad_group_ad.ad.demand_gen_multi_asset_ad.logo_images, ad_group.resource_name, campaign.id ` +
  `FROM ad_group_ad WHERE campaign.id = ${campaignId} AND ad_group_ad.status = 'ENABLED' AND ad_group_ad.ad.type = 'DEMAND_GEN_MULTI_ASSET_AD'`;

export const gaqlImageAssets = (resourceNames: string[]) =>
  `SELECT asset.resource_name, asset.name, asset.image_asset.full_size.url, asset.image_asset.full_size.width_pixels, asset.image_asset.full_size.height_pixels ` +
  `FROM asset WHERE asset.resource_name IN (${resourceNames.map(r => `'${r.replace(/[^A-Za-z0-9/_-]/g, '')}'`).join(', ')})`;

export interface CurrentAd {
  ad_group_ad: string; ad_group: string; ad_id: string;
  final_url: string; business_name: string; headlines: string[]; descriptions: string[]; call_to_action: string;
  assets: { asset: string; role: ImageRole }[];
}

/** Reads the one live ad out of a Google reply. Returns an error sentence when there is not exactly one. */
export function mapCurrentAd(rows: any[]): { ad: CurrentAd } | { problem: string } {
  if (rows.length === 0) return { problem: 'No live Demand Gen ad was found in this campaign.' };
  if (rows.length > 1) return { problem: 'This campaign has more than one live ad. Edit it directly in Google Ads.' };
  const r = rows[0]; const m = r.adGroupAd?.ad?.demandGenMultiAssetAd ?? {};
  const names = (list: any) => (Array.isArray(list) ? list : []).map((x: any) => String(x?.asset ?? '')).filter(Boolean);
  const assets: CurrentAd['assets'] = [
    ...names(m.marketingImages).map((asset: string) => ({ asset, role: 'landscape' as ImageRole })),
    ...names(m.squareMarketingImages).map((asset: string) => ({ asset, role: 'square' as ImageRole })),
    ...names(m.portraitMarketingImages).map((asset: string) => ({ asset, role: 'portrait' as ImageRole })),
    ...names(m.logoImages).map((asset: string) => ({ asset, role: 'logo' as ImageRole })),
  ];
  const text = (list: any) => (Array.isArray(list) ? list : []).map((x: any) => String(x?.text ?? '')).filter(Boolean);
  return { ad: {
    ad_group_ad: String(r.adGroupAd?.resourceName ?? ''), ad_group: String(r.adGroup?.resourceName ?? ''), ad_id: String(r.adGroupAd?.ad?.id ?? ''),
    final_url: String(r.adGroupAd?.ad?.finalUrls?.[0] ?? ''), business_name: String(m.businessName ?? ''),
    headlines: text(m.headlines), descriptions: text(m.descriptions), call_to_action: String(m.callToActionText ?? ''), assets,
  } };
}

export interface KeptAsset { asset: string; role: ImageRole }
export interface AdContent {
  final_url: string; business_name: string; headlines: string[]; descriptions: string[]; call_to_action: string;
  kept: KeptAsset[]; images: ImageRef[];
}
export interface AdContentValidation { valid: boolean; errors: FieldError[]; warnings: string[]; normalized: AdContent | null }

/** `ctx.currentAssets`: the picture assets the live ad really has (the server passes them; kept pictures must be among them). */
export function validateAdContent(input: any, ctx: { customerId: string; currentAssets: Set<string> | null }): AdContentValidation {
  const errors: FieldError[] = []; const warnings: string[] = [];
  const p = input ?? {};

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
  const headlines = textList(p.headlines, 'headlines', 5, 40);
  const descriptions = textList(p.descriptions, 'descriptions', 5, 90);
  const cta = clean(p.call_to_action);
  if (!(CALLS_TO_ACTION as readonly string[]).includes(cta)) errors.push({ field: 'call_to_action', message: 'Choose a button from the list, or leave it automatic' });

  const kept: KeptAsset[] = [];
  const keptSeen = new Set<string>();
  const assetPattern = new RegExp(`^customers/${ctx.customerId}/assets/\\d{1,20}$`);
  (Array.isArray(p.kept) ? p.kept : []).forEach((k: any, i: number) => {
    const asset = String(k?.asset ?? ''); const role = String(k?.role ?? '') as ImageRole;
    if (!assetPattern.test(asset) || !(IMAGE_ROLES as readonly string[]).includes(role)) { errors.push({ field: `kept[${i}]`, message: 'A picture reference is not valid' }); return; }
    if (ctx.currentAssets && !ctx.currentAssets.has(asset)) { errors.push({ field: `kept[${i}]`, message: 'A kept picture does not belong to the live ad. Reload and try again' }); return; }
    if (keptSeen.has(asset)) return;
    keptSeen.add(asset); kept.push({ asset, role });
  });

  const images: ImageRef[] = [];
  const seenPaths = new Set<string>();
  (Array.isArray(p.images) ? p.images : []).forEach((im: any, i: number) => {
    const path = String(im?.path ?? ''); const role = String(im?.role ?? '') as ImageRole;
    if (!IMAGE_PATH.test(path)) { errors.push({ field: `images[${i}]`, message: 'An image reference is not valid. Remove it and upload it again' }); return; }
    if (seenPaths.has(path)) return;
    seenPaths.add(path);
    if (!(IMAGE_ROLES as readonly string[]).includes(role)) { errors.push({ field: `images[${i}]`, message: `"${clean(im?.name) || 'An image'}" needs a purpose (landscape, square, portrait or logo)` }); return; }
    const width = Number(im?.width); const height = Number(im?.height); const bytes = Number(im?.bytes);
    const problem = checkImageForRole(width, height, bytes, role);
    if (problem) errors.push({ field: `images[${i}]`, message: `"${clean(im?.name) || 'An image'}": ${problem}` });
    images.push({ path, role, name: clean(im?.name).slice(0, 100) || 'image', width, height, bytes, mime: String(im?.mime ?? '') });
  });
  const count = (r: ImageRole) => kept.filter(k => k.role === r).length + images.filter(i => i.role === r).length;
  if (count('landscape') + count('square') === 0) errors.push({ field: 'images', message: 'Keep or add at least one landscape or square picture' });
  if (count('logo') < 1) errors.push({ field: 'images', message: 'Keep or add a logo' });
  if (count('logo') > 5) errors.push({ field: 'images', message: 'Use at most 5 logos' });
  if (count('landscape') + count('square') + count('portrait') > 20) errors.push({ field: 'images', message: 'Use at most 20 landscape, square and portrait pictures in total' });

  const valid = errors.length === 0;
  return { valid, errors, warnings, normalized: valid ? { final_url: finalUrl, business_name: business, headlines, descriptions, call_to_action: cta, kept, images } : null };
}

/**
 * One atomic request: new pictures (assets) > the NEW ad in the same ad group > the OLD ad paused.
 * The old ad is never removed. Nothing is touched outside this ad.
 */
export function buildAdReplacementOperations(customerId: string, adGroup: string, oldAdGroupAd: string, c: AdContent, uniqueSuffix: string, imageData: Record<string, string>, label: string): unknown[] {
  const assetRn = (i: number) => `customers/${customerId}/assets/-${10 + i}`;
  const ops: unknown[] = [];
  c.images.forEach((im, i) => {
    const data = imageData[im.path];
    if (!data) throw new Error(`Image data missing for ${im.path}`);
    ops.push({ assetOperation: { create: { resourceName: assetRn(i), name: `${label} - ${im.role} ${i + 1} - ${uniqueSuffix}`.slice(0, 120), type: 'IMAGE', imageAsset: { data } } } });
  });
  const refs = (role: ImageRole) => [
    ...c.kept.filter(k => k.role === role).map(k => ({ asset: k.asset })),
    ...c.images.map((im, i) => ({ im, i })).filter(x => x.im.role === role).map(x => ({ asset: assetRn(x.i) })),
  ];
  const landscape = refs('landscape'); const square = refs('square'); const portrait = refs('portrait'); const logos = refs('logo');
  ops.push({ adGroupAdOperation: { create: {
    adGroup, status: 'ENABLED',
    ad: {
      finalUrls: [c.final_url],
      demandGenMultiAssetAd: {
        businessName: c.business_name,
        headlines: c.headlines.map(text => ({ text })), descriptions: c.descriptions.map(text => ({ text })),
        ...(landscape.length ? { marketingImages: landscape } : {}), ...(square.length ? { squareMarketingImages: square } : {}),
        ...(portrait.length ? { portraitMarketingImages: portrait } : {}), logoImages: logos,
        ...(c.call_to_action ? { callToActionText: c.call_to_action } : {}),
      },
    },
  } } });
  ops.push({ adGroupAdOperation: { update: { resourceName: oldAdGroupAd, status: 'PAUSED' }, updateMask: 'status' } });
  return ops;
}
