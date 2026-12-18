// YouTube video ads (video action campaign with a responsive video ad): validation and the Google Ads create request.
// Pure functions only. The video must ALREADY be on YouTube: QuickApp stores a link, never a video file.
//
// [unverified] This is the least certain of the four campaign types. Written from memory of the API: a VIDEO campaign (sub type VIDEO_ACTION),
//              an ad group of type VIDEO_RESPONSIVE, a YouTube video asset, and a videoResponsiveAd. Google may also require the video's YouTube
//              channel to be linked to the Google Ads account. Google's own "validate only" check, run before any publish, says exactly what
//              is wrong. Nothing is bypassed if it disagrees.
import { clean, hasAtMostTwoDecimals, normalizeTargets, toMicros, type FieldError, type TargetInput } from './google-ads-search.ts';

export const YT_BIDDING = ['MAXIMIZE_CONVERSIONS'] as const;
export type YtBidding = typeof YT_BIDDING[number];

export interface YouTubePayload {
  name: string;
  daily_budget: number;
  bidding_strategy: YtBidding;
  locations: TargetInput[];
  languages: TargetInput[];
  final_url: string;
  video_url: string;
  video_id: string;
  headline: string;
  long_headline: string;
  description: string;
}
export interface YtValidation { valid: boolean; errors: FieldError[]; warnings: string[]; normalized: YouTubePayload | null }

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be']);

/** The 11-character video id from a normal YouTube link (watch, youtu.be, shorts, embed, live), or a bare id. null if it is not one. */
export function parseYouTubeVideoId(input: unknown): string | null {
  const text = clean(input);
  if (!text) return null;
  if (VIDEO_ID.test(text)) return text;
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
  if (!HOSTS.has(url.hostname.toLowerCase())) return null;
  let id: string | null = null;
  if (url.hostname.toLowerCase().endsWith('youtu.be')) id = url.pathname.split('/').filter(Boolean)[0] ?? null;
  else if (url.pathname === '/watch') id = url.searchParams.get('v');
  else { const m = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/); id = m ? m[1] : null; }
  return id && VIDEO_ID.test(id) ? id : null;
}

export function validateYouTubePayload(input: any, ctx: { maxDailyBudget: number | null }): YtValidation {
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

  const strategy = String(p.bidding_strategy ?? 'MAXIMIZE_CONVERSIONS').toUpperCase() as YtBidding;
  if (!(YT_BIDDING as readonly string[]).includes(strategy)) errors.push({ field: 'bidding_strategy', message: 'Choose a bidding strategy' });
  warnings.push('Maximize Conversions needs conversion tracking set up in Google Ads to work well.');

  const locations = normalizeTargets(p.locations, 'locations', errors, 50, 'location');
  const languages = normalizeTargets(p.languages, 'languages', errors, 10, 'language');

  const finalUrl = clean(p.final_url);
  let urlOk = false;
  try { const u = new URL(finalUrl); urlOk = (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname.includes('.'); } catch { /* invalid */ }
  if (!finalUrl) errors.push({ field: 'final_url', message: 'Enter the landing page address' });
  else if (!urlOk || finalUrl.length > 2000) errors.push({ field: 'final_url', message: 'Enter a full web address such as https://example.com/page' });
  else if (finalUrl.startsWith('http://')) warnings.push('The landing page uses http. Google prefers https.');

  const videoUrl = clean(p.video_url);
  const videoId = parseYouTubeVideoId(videoUrl);
  if (!videoUrl) errors.push({ field: 'video_url', message: 'Paste the link to a video that is already on YouTube' });
  else if (!videoId) errors.push({ field: 'video_url', message: 'That is not a YouTube video link. Use a link like https://www.youtube.com/watch?v=... or https://youtu.be/...' });

  const one = (raw: unknown, field: string, label: string, max: number): string => {
    const t = clean(raw);
    if (!t) errors.push({ field, message: `Enter the ${label}` });
    else if (t.length > max) errors.push({ field, message: `The ${label} can be at most ${max} characters` });
    return t;
  };
  const headline = one(p.headline, 'headline', 'headline', 30);
  const longHeadline = one(p.long_headline, 'long_headline', 'long headline', 90);
  const description = one(p.description, 'description', 'description', 90);

  const valid = errors.length === 0;
  return {
    valid, errors, warnings,
    normalized: valid && videoId ? {
      name, daily_budget: budget, bidding_strategy: strategy, locations, languages, final_url: finalUrl, video_url: videoUrl, video_id: videoId,
      headline, long_headline: longHeadline, description,
    } : null,
  };
}

/**
 * One atomic GoogleAdsService.Mutate: YouTube video asset(-10) > budget(-1) > campaign(-2) > criteria > ad group(-3) > responsive video ad.
 * The campaign is ALWAYS created PAUSED. This function never produces an enabled campaign.
 */
export function buildYouTubeOperations(customerId: string, p: YouTubePayload, uniqueSuffix: string): unknown[] {
  const budgetRn = `customers/${customerId}/campaignBudgets/-1`;
  const campaignRn = `customers/${customerId}/campaigns/-2`;
  const adGroupRn = `customers/${customerId}/adGroups/-3`;
  const videoRn = `customers/${customerId}/assets/-10`;

  const ops: unknown[] = [
    { assetOperation: { create: { resourceName: videoRn, name: `${p.name} - video - ${uniqueSuffix}`.slice(0, 120), type: 'YOUTUBE_VIDEO', youtubeVideoAsset: { youtubeVideoId: p.video_id } } } },
    { campaignBudgetOperation: { create: {
      resourceName: budgetRn, name: `${p.name} - budget - ${uniqueSuffix}`.slice(0, 200),
      amountMicros: String(toMicros(p.daily_budget)), deliveryMethod: 'STANDARD', explicitlyShared: false,
    } } },
    { campaignOperation: { create: {
      resourceName: campaignRn, name: p.name, status: 'PAUSED', advertisingChannelType: 'VIDEO', advertisingChannelSubType: 'VIDEO_ACTION', campaignBudget: budgetRn,
      geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE', negativeGeoTargetType: 'PRESENCE' },
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
      maximizeConversions: {},
    } } },
  ];
  for (const l of p.locations) ops.push({ campaignCriterionOperation: { create: { campaign: campaignRn, location: { geoTargetConstant: `geoTargetConstants/${l.id}` } } } });
  for (const l of p.languages) ops.push({ campaignCriterionOperation: { create: { campaign: campaignRn, language: { languageConstant: `languageConstants/${l.id}` } } } });
  ops.push({ adGroupOperation: { create: { resourceName: adGroupRn, name: `${p.name} - Ad group 1`.slice(0, 255), campaign: campaignRn, status: 'ENABLED', type: 'VIDEO_RESPONSIVE' } } });
  ops.push({ adGroupAdOperation: { create: {
    adGroup: adGroupRn, status: 'ENABLED',
    ad: {
      finalUrls: [p.final_url],
      videoResponsiveAd: {
        headlines: [{ text: p.headline }], longHeadlines: [{ text: p.long_headline }], descriptions: [{ text: p.description }],
        videos: [{ asset: videoRn }],
      },
    },
  } } });
  return ops;
}
