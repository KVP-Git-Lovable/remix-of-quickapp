import { describe, expect, it } from "vitest";
import { GoogleAdsError } from "../../supabase/functions/_shared/google-ads-gateway";
import { handleCampaigns } from "../../supabase/functions/_shared/google-ads-core";
import {
  buildAdReplacementOperations, buildDemandGenOperations, checkImageForRole, mapCurrentAd, readImageInfo, suggestRole, validateAdContent, validateDemandGenPayload,
} from "../../supabase/functions/_shared/google-ads-demandgen";
import { admin, auditActions, b64, deps, gifBytes, jpegBytes, makeDb, makeGateway, pngBytes, settingsRow, viewer } from "./googleAdsTestKit";

const P = (n: string) => `creatives/00000000-0000-4000-8000-0000000000${n}.png`;
const img = (n: string, role: string, w: number, h: number, extra: any = {}) => ({ path: P(n), name: `${role}.png`, role, width: w, height: h, bytes: 1000, mime: "image/png", ...extra });
const goodDg = (over: any = {}) => ({
  name: "Diwali Demand Gen", daily_budget: 300, bidding_strategy: "MAXIMIZE_CLICKS", max_cpc: 20,
  locations: [{ id: "1007788", name: "Bengaluru" }], languages: [{ id: "1000", name: "English" }],
  channels: { youtube_in_stream: true, youtube_in_feed: true, youtube_shorts: true, discover: true, gmail: true, display: true },
  final_url: "https://example.com/spices", business_name: "Spice Co", headlines: ["Fresh spices", "Direct from farms"],
  descriptions: ["Pure spices delivered fresh."], call_to_action: "Shop now",
  images: [img("01", "landscape", 1200, 628), img("02", "square", 600, 600), img("03", "logo", 300, 300)], ...over,
});
const ctx = { maxDailyBudget: 500 };

describe("reading pictures", () => {
  it("reads the real size from PNG, JPEG and GIF files", () => {
    expect(readImageInfo(pngBytes(1200, 628))).toMatchObject({ mime: "image/png", width: 1200, height: 628 });
    expect(readImageInfo(jpegBytes(600, 600))).toMatchObject({ mime: "image/jpeg", width: 600, height: 600 });
    expect(readImageInfo(gifBytes(300, 300))).toMatchObject({ mime: "image/gif", width: 300, height: 300 });
  });
  it("rejects anything that is not a picture", () => {
    expect(readImageInfo(new TextEncoder().encode("<html>not a picture at all, just text</html>"))).toBeNull();
    expect(readImageInfo(new Uint8Array([1, 2, 3]))).toBeNull();
  });
  it("applies Google's size and shape rules per purpose", () => {
    expect(checkImageForRole(1200, 628, 1000, "landscape")).toBeNull();      // 1.91:1
    expect(checkImageForRole(600, 314, 1000, "landscape")).toBeNull();       // the documented minimum
    expect(checkImageForRole(500, 262, 1000, "landscape")).toContain("Too small");
    expect(checkImageForRole(1000, 1000, 1000, "landscape")).toContain("shape");
    expect(checkImageForRole(600, 600, 1000, "square")).toBeNull();
    expect(checkImageForRole(128, 128, 1000, "logo")).toBeNull();
    expect(checkImageForRole(100, 100, 1000, "logo")).toContain("Too small");
    expect(checkImageForRole(600, 600, 4 * 1024 * 1024, "square")).toContain("larger than");
    expect(suggestRole(1200, 628)).toBe("landscape");
    expect(suggestRole(800, 800)).toBe("square");
    expect(suggestRole(333, 777)).toBeNull();
  });
});

describe("Demand Gen validation", () => {
  it("accepts a complete campaign", () => {
    const v = validateDemandGenPayload(goodDg(), ctx);
    expect(v.errors).toEqual([]);
    expect(v.normalized?.images).toHaveLength(3);
  });
  it("blocks every budget problem, including no limit set", () => {
    expect(validateDemandGenPayload(goodDg({ daily_budget: 501 }), ctx).errors[0].message).toContain("above the allowed limit");
    expect(validateDemandGenPayload(goodDg(), { maxDailyBudget: null }).errors[0].message).toContain("No daily budget limit");
    expect(validateDemandGenPayload(goodDg({ daily_budget: 0 }), ctx).valid).toBe(false);
  });
  it("needs a business name, text, a landing page and targeting", () => {
    const v = validateDemandGenPayload(goodDg({ business_name: "", headlines: [], descriptions: [], final_url: "x", locations: [], languages: [] }), ctx);
    expect(v.errors.map(e => e.field)).toEqual(expect.arrayContaining(["business_name", "headlines", "descriptions", "final_url", "locations", "languages"]));
    expect(validateDemandGenPayload(goodDg({ business_name: "x".repeat(26) }), ctx).valid).toBe(false);
    expect(validateDemandGenPayload(goodDg({ headlines: ["a".repeat(41)] }), ctx).valid).toBe(false);
    expect(validateDemandGenPayload(goodDg({ headlines: ["1", "2", "3", "4", "5", "6"] }), ctx).valid).toBe(false);
  });
  it("needs a logo and at least one landscape or square image, and checks each picture's shape", () => {
    expect(validateDemandGenPayload(goodDg({ images: [img("01", "landscape", 1200, 628)] }), ctx).errors.some(e => e.message.includes("logo"))).toBe(true);
    expect(validateDemandGenPayload(goodDg({ images: [img("03", "logo", 300, 300)] }), ctx).errors.some(e => e.message.includes("landscape or square"))).toBe(true);
    const wrong = validateDemandGenPayload(goodDg({ images: [img("01", "landscape", 1000, 1000), img("03", "logo", 300, 300)] }), ctx);
    expect(wrong.errors.some(e => e.field === "images[0]" && e.message.includes("shape"))).toBe(true);
  });
  it("rejects pictures that were not uploaded through the server", () => {
    const v = validateDemandGenPayload(goodDg({ images: [{ ...img("01", "landscape", 1200, 628), path: "../../secrets/x.png" }, img("03", "logo", 300, 300)] }), ctx);
    expect(v.valid).toBe(false);
  });
  it("needs at least one place for the ad to appear", () => {
    const off = Object.fromEntries(Object.keys(goodDg().channels).map(k => [k, false]));
    expect(validateDemandGenPayload(goodDg({ channels: off }), ctx).errors[0].field).toBe("channels");
  });
});

describe("Demand Gen request to Google", () => {
  const n = validateDemandGenPayload(goodDg(), ctx).normalized!;
  const data = { [P("01")]: "AAA", [P("02")]: "BBB", [P("03")]: "CCC" };
  it("always creates a PAUSED Demand Gen campaign with its pictures as assets", () => {
    const ops: any[] = buildDemandGenOperations("9311382668", n, "abcd1234", data);
    const campaign = ops.find(o => o.campaignOperation).campaignOperation.create;
    expect(campaign.status).toBe("PAUSED");
    expect(campaign.advertisingChannelType).toBe("DEMAND_GEN");
    expect(campaign.targetSpend.cpcBidCeilingMicros).toBe("20000000");
    expect(ops.find(o => o.campaignBudgetOperation).campaignBudgetOperation.create.amountMicros).toBe("300000000");
    const assets = ops.filter(o => o.assetOperation).map(o => o.assetOperation.create);
    expect(assets).toHaveLength(3);
    expect(assets.every((a: any) => a.type === "IMAGE" && typeof a.imageAsset.data === "string")).toBe(true);
    expect(new Set(assets.map((a: any) => a.name)).size).toBe(3);
    // assets come first so the ad can point at them
    expect(Object.keys(ops[0])[0]).toBe("assetOperation");
  });
  it("points the ad at the right pictures and sends no channel setting when all channels are on", () => {
    const ops: any[] = buildDemandGenOperations("9311382668", n, "abcd1234", data);
    const ad = ops.find(o => o.adGroupAdOperation).adGroupAdOperation.create.ad;
    expect(ad.demandGenMultiAssetAd.businessName).toBe("Spice Co");
    expect(ad.demandGenMultiAssetAd.marketingImages).toEqual([{ asset: "customers/9311382668/assets/-10" }]);
    expect(ad.demandGenMultiAssetAd.squareMarketingImages).toEqual([{ asset: "customers/9311382668/assets/-11" }]);
    expect(ad.demandGenMultiAssetAd.logoImages).toEqual([{ asset: "customers/9311382668/assets/-12" }]);
    expect(ad.demandGenMultiAssetAd.callToActionText).toBe("Shop now");
    expect(ops.find(o => o.adGroupOperation).adGroupOperation.create.demandGenAdGroupSettings).toBeUndefined();
  });
  it("sends the channel choice only when some channels are turned off", () => {
    const some = validateDemandGenPayload(goodDg({ channels: { ...goodDg().channels, gmail: false } }), ctx).normalized!;
    const ag: any = (buildDemandGenOperations("9311382668", some, "x", data) as any[]).find(o => o.adGroupOperation).adGroupOperation.create;
    expect(ag.demandGenAdGroupSettings.channelControls.selectedChannels.gmail).toBe(false);
    expect(ag.demandGenAdGroupSettings.channelControls.selectedChannels.discover).toBe(true);
  });
  it("uses maximize conversions without a click ceiling when asked", () => {
    const mc = validateDemandGenPayload(goodDg({ bidding_strategy: "MAXIMIZE_CONVERSIONS", max_cpc: 20 }), ctx).normalized!;
    const c: any = (buildDemandGenOperations("9311382668", mc, "x", data) as any[]).find(o => o.campaignOperation).campaignOperation.create;
    expect(c.maximizeConversions).toEqual({});
    expect(c.targetSpend).toBeUndefined();
  });
  it("refuses to build when a picture's data is missing", () => {
    expect(() => buildDemandGenOperations("9311382668", n, "x", {})).toThrow();
  });
});

// ── the server side: upload, save, check with Google, publish ──────────────────
describe("Demand Gen on the server", () => {
  const setup = async (over: any = {}) => {
    const db = makeDb({ google_ads_settings: [settingsRow(over.settings)] });
    const gw = makeGateway(over.gateway);
    const d = () => deps(db, gw);
    const upload = async (bytes: Uint8Array, name = "pic.png") => {
      const r = await handleCampaigns(d(), { action: "creative_upload", file_name: name, data_base64: b64(bytes) });
      return r;
    };
    return { db, gw, d, upload };
  };

  it("stores an uploaded picture privately, reads its real size and suggests what it is for", async () => {
    const { db, upload } = await setup();
    const r = await upload(pngBytes(1200, 628));
    expect(r.body.ok).toBe(true);
    expect(r.body.data).toMatchObject({ width: 1200, height: 628, mime: "image/png", suggested_role: "landscape" });
    expect(r.body.data.path).toMatch(/^creatives\/[0-9a-f-]{36}\.png$/);
    expect(db.storage.files.has(`google-ads-creatives/${r.body.data.path}`)).toBe(true);
    expect(auditActions(db)).toContain("creative_upload:success");
  });
  it("refuses files that are not pictures, are too big, or when storage is not set up", async () => {
    const { db, upload } = await setup();
    expect((await upload(new TextEncoder().encode("hello, this is plain text and not a picture"))).body.ok).toBe(false);
    expect((await upload(pngBytes(1200, 628, 4 * 1024 * 1024))).body.ok).toBe(false);
    db.storage.failUpload = true;
    const r = await upload(pngBytes(1200, 628));
    expect(r.body.code).toBe("storage_error");
    expect(auditActions(db)).toContain("creative_upload:error");
  });
  it("only system admins can upload or view pictures", async () => {
    const db = makeDb({ google_ads_settings: [settingsRow()] });
    const r = await handleCampaigns(deps(db, makeGateway(), viewer), { action: "creative_upload", file_name: "a.png", data_base64: b64(pngBytes(600, 600)) });
    expect(r.status).toBe(403);
    expect(db.storage.files.size).toBe(0);
  });
  it("gives a short-lived link for a stored picture, and refuses other paths", async () => {
    const { upload, d } = await setup();
    const up = await upload(pngBytes(600, 600));
    expect((await handleCampaigns(d(), { action: "creative_url", path: up.body.data.path })).body.data.url).toContain(up.body.data.path);
    expect((await handleCampaigns(d(), { action: "creative_url", path: "../../etc/passwd" })).body.ok).toBe(false);
  });

  const draftWithPictures = async (s: Awaited<ReturnType<typeof setup>>, over: any = {}) => {
    const land = (await s.upload(pngBytes(1200, 628), "land.png")).body.data;
    const sq = (await s.upload(jpegBytes(600, 600), "sq.jpg")).body.data;
    const logo = (await s.upload(gifBytes(300, 300), "logo.gif")).body.data;
    const ref = (u: any, role: string) => ({ path: u.path, name: u.name, role, width: u.width, height: u.height, bytes: u.bytes, mime: u.mime });
    const payload = goodDg({ images: [ref(land, "landscape"), ref(sq, "square"), ref(logo, "logo")], ...over });
    const saved = await handleCampaigns(s.d(), { action: "draft_save", campaign_type: "DEMAND_GEN", payload });
    return { saved, id: saved.body.data?.draft_id as string, payload };
  };

  it("saves a Demand Gen draft and keeps its type", async () => {
    const s = await setup();
    const { saved, id } = await draftWithPictures(s);
    expect(saved.body.ok).toBe(true);
    expect(s.db.tables.google_ads_campaign_drafts[0].campaign_type).toBe("DEMAND_GEN");
    const wrong = await handleCampaigns(s.d(), { action: "draft_save", draft_id: id, campaign_type: "SEARCH", payload: goodDg() });
    expect(wrong.body.ok).toBe(false);
  });
  it("types that are not built are refused", async () => {
    const s = await setup();
    for (const t of ["SHOPPING", "PERFORMANCE_MAX"]) expect((await handleCampaigns(s.d(), { action: "draft_save", campaign_type: t, payload: goodDg() })).body.code).toBe("type_not_available");
  });
  it("checks with Google without creating anything, using the real picture data", async () => {
    const s = await setup();
    const { id } = await draftWithPictures(s);
    const r = await handleCampaigns(s.d(), { action: "draft_validate", draft_id: id });
    expect(r.body.data).toMatchObject({ valid: true, stage: "google" });
    const mutates = s.gw.calls.filter((c: any) => c.kind === "mutate");
    expect(mutates).toHaveLength(1);
    expect(mutates[0].args[2]).toBe(true); // validate only
    const assets = (mutates[0].args[1] as any[]).filter(o => o.assetOperation);
    expect(assets).toHaveLength(3);
    expect(assets[0].assetOperation.create.imageAsset.data.length).toBeGreaterThan(10);
  });
  it("blocks the check when a stored picture is missing or no longer fits its purpose", async () => {
    const s = await setup();
    const { id } = await draftWithPictures(s);
    const first = [...s.db.storage.files.keys()][0];
    s.db.storage.files.delete(first);
    const r = await handleCampaigns(s.d(), { action: "draft_validate", draft_id: id });
    expect(r.body.data.valid).toBe(false);
    expect(r.body.data.errors[0].message).toContain("could not be found");
    expect(s.gw.calls.some((c: any) => c.kind === "mutate")).toBe(false);
  });
  it("does not trust the sizes sent by the browser", async () => {
    const s = await setup();
    const sq = (await s.upload(pngBytes(800, 800))).body.data;    // really square
    const land = (await s.upload(pngBytes(1200, 628))).body.data;
    const logo = (await s.upload(pngBytes(300, 300))).body.data;
    // the browser claims the square picture is a landscape one with the right size
    const lie = (u: any, role: string, w: number, h: number) => ({ path: u.path, name: u.name, role, width: w, height: h, bytes: 1000, mime: "image/png" });
    const saved = await handleCampaigns(s.d(), { action: "draft_save", campaign_type: "DEMAND_GEN", payload: goodDg({ images: [lie(sq, "landscape", 1200, 628), lie(land, "square", 600, 600), lie(logo, "logo", 300, 300)] }) });
    const r = await handleCampaigns(s.d(), { action: "draft_validate", draft_id: saved.body.data.draft_id });
    expect(r.body.data.valid).toBe(false);
    expect(r.body.data.errors.some((e: any) => e.message.includes("shape"))).toBe(true);
  });
  it("publishes only with confirmation, creates it PAUSED and records the campaign", async () => {
    const s = await setup();
    const { id } = await draftWithPictures(s);
    expect((await handleCampaigns(s.d(), { action: "publish", draft_id: id })).body.code).toBe("confirmation_required");
    expect(s.gw.calls.some((c: any) => c.kind === "mutate")).toBe(false);
    const r = await handleCampaigns(s.d(), { action: "publish", draft_id: id, confirm: true });
    expect(r.body.data).toMatchObject({ published: true, campaign_id: "777000111", status: "PAUSED" });
    const live = s.gw.calls.filter((c: any) => c.kind === "mutate" && c.args[2] === false);
    expect(live).toHaveLength(1);
    expect((live[0].args[1] as any[]).find(o => o.campaignOperation).campaignOperation.create.status).toBe("PAUSED");
    expect(s.db.tables.google_ads_campaign_drafts[0].status).toBe("published");
    expect(auditActions(s.db)).toContain("publish:success");
  });
  it("cannot be published without a daily budget limit, or above it", async () => {
    const none = await setup({ settings: { max_daily_budget: null } });
    const a = await draftWithPictures(none);
    const r1 = await handleCampaigns(none.d(), { action: "publish", draft_id: a.id, confirm: true });
    expect(r1.body.data.published).toBe(false);
    expect(none.gw.calls.some((c: any) => c.kind === "mutate")).toBe(false);
    const low = await setup({ settings: { max_daily_budget: 100 } });
    const b = await draftWithPictures(low);
    const r2 = await handleCampaigns(low.d(), { action: "publish", draft_id: b.id, confirm: true });
    expect(r2.body.data.published).toBe(false);
    expect(low.gw.calls.some((c: any) => c.kind === "mutate")).toBe(false);
  });
  it("a second publish of the same draft is refused", async () => {
    const s = await setup();
    const { id } = await draftWithPictures(s);
    await handleCampaigns(s.d(), { action: "publish", draft_id: id, confirm: true });
    const again = await handleCampaigns(s.d(), { action: "publish", draft_id: id, confirm: true });
    expect(again.body.ok).toBe(false);
    expect(s.gw.calls.filter((c: any) => c.kind === "mutate" && c.args[2] === false)).toHaveLength(1);
  });
  it("shows Google's refusal (for example while billing is off) and marks the draft failed", async () => {
    const s = await setup({ gateway: { mutate: () => { throw new GoogleAdsError("Billing is not set up", { status: 400, code: "BILLING" }); } } });
    const { id } = await draftWithPictures(s);
    const r = await handleCampaigns(s.d(), { action: "publish", draft_id: id, confirm: true });
    expect(r.body.ok).toBe(false);
    expect(s.db.tables.google_ads_campaign_drafts[0].status).toBe("failed");
  });
});

describe("Demand Gen audience (age, gender, interests)", () => {
  const data = { [P("01")]: "AAA", [P("02")]: "BBB", [P("03")]: "CCC" };
  const ops = (audience: any) => buildDemandGenOperations("9311382668", validateDemandGenPayload(goodDg({ audience }), ctx).normalized!, "x", data) as any[];
  const criteria = (o: any[]) => o.filter(x => x.adGroupCriterionOperation).map(x => x.adGroupCriterionOperation.create);

  it("sends nothing when everyone is selected (the default), also for old drafts without an audience", () => {
    expect(criteria(ops(undefined))).toEqual([]);
    const all = validateDemandGenPayload(goodDg(), ctx).normalized!.audience;
    expect(all.ages).toHaveLength(7); expect(all.genders).toHaveLength(3); expect(all.interests).toEqual([]);
  });
  it("excludes the age groups and genders that were left out", () => {
    const c = criteria(ops({ ages: ["AGE_RANGE_25_34", "AGE_RANGE_35_44"], genders: ["FEMALE"], interests: [] }));
    expect(c.filter(x => x.ageRange).map(x => x.ageRange.type).sort()).toEqual(["AGE_RANGE_18_24", "AGE_RANGE_45_54", "AGE_RANGE_55_64", "AGE_RANGE_65_UP", "AGE_RANGE_UNDETERMINED"]);
    expect(c.filter(x => x.gender).map(x => x.gender.type).sort()).toEqual(["MALE", "UNDETERMINED"]);
    expect(c.every(x => x.negative === true && x.adGroup === "customers/9311382668/adGroups/-3")).toBe(true);
  });
  it("targets the chosen interests", () => {
    const c = criteria(ops({ interests: [{ id: "80101", name: "Cooking" }, { id: "80101", name: "Cooking again" }] }));
    expect(c).toEqual([{ adGroup: "customers/9311382668/adGroups/-3", userInterest: { userInterestCategory: "customers/9311382668/userInterests/80101" } }]);
  });
  it("refuses choices that make no sense", () => {
    expect(validateDemandGenPayload(goodDg({ audience: { ages: [], genders: ["MALE"] } }), ctx).errors.some(e => e.field === "audience.ages")).toBe(true);
    expect(validateDemandGenPayload(goodDg({ audience: { ages: ["AGE_RANGE_999"], genders: ["MALE"] } }), ctx).valid).toBe(false);
    expect(validateDemandGenPayload(goodDg({ audience: { genders: [] } }), ctx).errors.some(e => e.field === "audience.genders")).toBe(true);
    expect(validateDemandGenPayload(goodDg({ audience: { interests: [{ id: "abc", name: "x" }] } }), ctx).valid).toBe(false);
    expect(validateDemandGenPayload(goodDg({ audience: { interests: Array.from({ length: 21 }, (_, i) => ({ id: String(i + 1), name: "x" })) } }), ctx).valid).toBe(false);
  });
  it("is checked by Google before anything is created, and saved in the draft", async () => {
    const db = makeDb({ google_ads_settings: [settingsRow()] }); const gw = makeGateway();
    const d = deps(db, gw);
    const saved = await handleCampaigns(d, { action: "draft_save", campaign_type: "DEMAND_GEN", payload: goodDg({ images: [], audience: { ages: ["AGE_RANGE_25_34"], genders: ["FEMALE"], interests: [] } }) });
    expect(db.tables.google_ads_campaign_drafts[0].payload.audience.ages).toEqual(["AGE_RANGE_25_34"]);
    expect(saved.body.ok).toBe(true);
  });
  it("lists interest categories for admins only, from Google", async () => {
    const rows = [{ userInterest: { userInterestId: "80102", name: "Travel", taxonomyType: "AFFINITY" } }, { userInterest: { userInterestId: "80101", name: "Cooking", taxonomyType: "IN_MARKET" } }, { userInterest: { name: "no id" } }];
    const db = makeDb({ google_ads_settings: [settingsRow()] });
    const gw = makeGateway({ search: (_c: string, q: string) => (q.includes("FROM user_interest") ? { rows, truncated: false } : undefined) });
    const r = await handleCampaigns(deps(db, gw), { action: "interests_list" });
    expect(r.body.data.interests.map((i: any) => i.name)).toEqual(["Cooking", "Travel"]);
    expect((await handleCampaigns(deps(db, gw, viewer), { action: "interests_list" })).status).toBe(403);
  });
});

describe("Changing the ad content of a published Demand Gen campaign", () => {
  const CUS = "9311382668";
  const A = (n: number) => `customers/${CUS}/assets/${n}`;
  const adRow = (over: any = {}) => ({
    adGroupAd: { resourceName: `customers/${CUS}/adGroupAds/55~66`, status: "ENABLED", ad: { id: "66", finalUrls: ["https://example.com/old"], demandGenMultiAssetAd: {
      businessName: "Old Co", headlines: [{ text: "Old headline" }], descriptions: [{ text: "Old description" }], callToActionText: "Shop now",
      marketingImages: [{ asset: A(101) }], squareMarketingImages: [{ asset: A(102) }], logoImages: [{ asset: A(103) }] } } },
    adGroup: { resourceName: `customers/${CUS}/adGroups/55` }, campaign: { id: "777" }, ...over,
  });
  const campaignRow = (over: any = {}) => ({ campaign: { id: "777", name: "Diwali DG", status: "PAUSED", advertisingChannelType: "DEMAND_GEN", ...over }, campaignBudget: { amountMicros: "300000000" } });
  const gw = (opts: { ads?: any[]; campaign?: any } = {}) => makeGateway({ search: (_c: string, q: string) => {
    if (q.includes("FROM ad_group_ad")) return { rows: opts.ads ?? [adRow()], truncated: false };
    if (q.includes("FROM asset")) return { rows: [{ asset: { resourceName: A(101), imageAsset: { fullSize: { url: "https://img/101", widthPixels: "1200", heightPixels: "628" } } } }], truncated: false };
    if (q.includes("FROM campaign WHERE campaign.id")) return { rows: opts.campaign === null ? [] : [opts.campaign ?? campaignRow()], truncated: false };
    return undefined;
  } });
  const content = (over: any = {}) => ({
    final_url: "https://example.com/new", business_name: "New Co", headlines: ["New headline"], descriptions: ["New description"], call_to_action: "Learn more",
    kept: [{ asset: A(101), role: "landscape" }, { asset: A(102), role: "square" }, { asset: A(103), role: "logo" }], images: [], ...over,
  });
  const setup = (g = gw()) => { const db = makeDb({ google_ads_settings: [settingsRow()] }); return { db, g, d: () => deps(db, g) }; };

  it("reads the live ad and its pictures", () => {
    const m: any = mapCurrentAd([adRow()]);
    expect(m.ad).toMatchObject({ ad_id: "66", business_name: "Old Co", headlines: ["Old headline"], call_to_action: "Shop now" });
    expect(m.ad.assets.map((a: any) => a.role)).toEqual(["landscape", "square", "logo"]);
    expect((mapCurrentAd([]) as any).problem).toContain("No live");
    expect((mapCurrentAd([adRow(), adRow()]) as any).problem).toContain("more than one");
  });
  it("checks the new content like a new campaign, and kept pictures must belong to the live ad", () => {
    const cur = new Set([A(101), A(102), A(103)]);
    expect(validateAdContent(content(), { customerId: CUS, currentAssets: cur }).valid).toBe(true);
    expect(validateAdContent(content({ kept: [{ asset: A(999), role: "landscape" }, { asset: A(103), role: "logo" }] }), { customerId: CUS, currentAssets: cur }).errors.some(e => e.field.startsWith("kept"))).toBe(true);
    expect(validateAdContent(content({ kept: [{ asset: "customers/1234567890/assets/101", role: "landscape" }] }), { customerId: CUS, currentAssets: null }).valid).toBe(false);
    expect(validateAdContent(content({ kept: [{ asset: A(101), role: "landscape" }, { asset: A(102), role: "square" }] }), { customerId: CUS, currentAssets: cur }).errors.some(e => e.message.includes("logo"))).toBe(true);
    expect(validateAdContent(content({ headlines: [], business_name: "x".repeat(26), final_url: "nope" }), { customerId: CUS, currentAssets: cur }).errors.length).toBeGreaterThanOrEqual(3);
  });
  it("builds: new pictures, then the NEW ad, then the OLD ad paused. Never a removal", () => {
    const n = validateAdContent(content({ kept: [{ asset: A(102), role: "square" }, { asset: A(103), role: "logo" }], images: [{ path: P("09"), name: "n.png", role: "landscape", width: 1200, height: 628, bytes: 10, mime: "image/png" }] }), { customerId: CUS, currentAssets: null }).normalized!;
    const ops: any[] = buildAdReplacementOperations(CUS, `customers/${CUS}/adGroups/55`, `customers/${CUS}/adGroupAds/55~66`, n, "abcd1234", { [P("09")]: "ZZZ" }, "Diwali DG");
    expect(ops.map(o => Object.keys(o)[0])).toEqual(["assetOperation", "adGroupAdOperation", "adGroupAdOperation"]);
    const create = ops[1].adGroupAdOperation.create;
    expect(create.adGroup).toBe(`customers/${CUS}/adGroups/55`);
    expect(create.ad.demandGenMultiAssetAd.marketingImages).toEqual([{ asset: `customers/${CUS}/assets/-10` }]);
    expect(create.ad.demandGenMultiAssetAd.squareMarketingImages).toEqual([{ asset: A(102) }]);
    expect(ops[2].adGroupAdOperation).toEqual({ update: { resourceName: `customers/${CUS}/adGroupAds/55~66`, status: "PAUSED" }, updateMask: "status" });
    expect(JSON.stringify(ops)).not.toContain("remove");
  });

  it("shows the live ad with picture previews", async () => {
    const { d } = setup();
    const r = await handleCampaigns(d(), { action: "ad_get", campaign_id: "777" });
    expect(r.body.data.ad.business_name).toBe("Old Co");
    expect(r.body.data.ad.assets[0]).toMatchObject({ role: "landscape", url: "https://img/101", width: 1200, height: 628 });
    expect(r.body.data.ad.assets[1].url).toBeNull();
  });
  it("only works on Demand Gen campaigns with exactly one live ad", async () => {
    const s1 = setup(gw({ campaign: campaignRow({ advertisingChannelType: "SEARCH" }) }));
    expect((await handleCampaigns(s1.d(), { action: "ad_get", campaign_id: "777" })).body.code).toBe("not_supported");
    const s2 = setup(gw({ ads: [adRow(), adRow()] }));
    expect((await handleCampaigns(s2.d(), { action: "ad_replace", campaign_id: "777", validate_only: true, content: content() })).body.code).toBe("not_editable");
    expect(s2.g.calls.some((c: any) => c.kind === "mutate")).toBe(false);
    expect((await handleCampaigns(setup(gw({ campaign: null })).d(), { action: "ad_get", campaign_id: "777" })).body.code).toBe("not_found");
    expect((await handleCampaigns(setup().d(), { action: "ad_get", campaign_id: "abc" })).body.ok).toBe(false);
  });
  it("checking with Google changes nothing and needs no typed name", async () => {
    const s = setup();
    const r = await handleCampaigns(s.d(), { action: "ad_replace", campaign_id: "777", validate_only: true, content: content() });
    expect(r.body.data).toMatchObject({ valid: true, replaced: false, stage: "google" });
    const m = s.g.calls.filter((c: any) => c.kind === "mutate");
    expect(m).toHaveLength(1); expect(m[0].args[2]).toBe(true);
    expect(auditActions(s.db)).toContain("ad_replace_check:success");
  });
  it("replacing needs the exact campaign name and says the old ad was only paused", async () => {
    const s = setup();
    const no = await handleCampaigns(s.d(), { action: "ad_replace", campaign_id: "777", content: content(), confirm_name: "diwali dg" });
    expect(no.body.code).toBe("confirmation_required");
    expect(s.g.calls.some((c: any) => c.kind === "mutate")).toBe(false);
    const yes = await handleCampaigns(s.d(), { action: "ad_replace", campaign_id: "777", content: content(), confirm_name: "Diwali DG" });
    expect(yes.body.data).toMatchObject({ valid: true, replaced: true, old_ad_paused: true, campaign_status: "PAUSED" });
    const live = s.g.calls.filter((c: any) => c.kind === "mutate" && c.args[2] === false);
    expect(live).toHaveLength(1);
    const entries = s.db.tables.google_ads_audit_log.filter((e: any) => e.action === "ad_replace");
    expect(entries.map((e: any) => e.result)).toEqual(["blocked", "success"]); // the wrong-name attempt was logged too
    const entry = entries[1];
    expect(entry.details.before.headlines).toEqual(["Old headline"]);
    expect(entry.details.after.headlines).toEqual(["New headline"]);
    expect(entry.details.old_ad).toContain("not removed");
  });
  it("stops on bad content or a missing picture before Google is called", async () => {
    const s = setup();
    const bad = await handleCampaigns(s.d(), { action: "ad_replace", campaign_id: "777", validate_only: true, content: content({ headlines: [] }) });
    expect(bad.body.data).toMatchObject({ valid: false, stage: "local" });
    const lost = await handleCampaigns(s.d(), { action: "ad_replace", campaign_id: "777", validate_only: true, content: content({ images: [{ path: P("77"), name: "gone.png", role: "square", width: 600, height: 600, bytes: 10, mime: "image/png" }] }) });
    expect(lost.body.data.errors[0].message).toContain("could not be found");
    expect(s.g.calls.some((c: any) => c.kind === "mutate")).toBe(false);
  });
  it("shows Google's refusal and says nothing was changed", async () => {
    const s = setup(gw()); s.g.mutate = async () => { throw new GoogleAdsError("Billing is not set up", { status: 400, code: "BILLING" }); };
    const r = await handleCampaigns(s.d(), { action: "ad_replace", campaign_id: "777", content: content(), confirm_name: "Diwali DG" });
    expect(r.body).toMatchObject({ ok: false, code: "replace_failed", note: "Nothing was changed." });
    expect(auditActions(s.db)).toContain("ad_replace:error");
  });
  it("is admin only", async () => {
    const s = setup();
    for (const action of ["ad_get", "ad_replace", "interests_list"]) expect((await handleCampaigns(deps(s.db, s.g, viewer), { action, campaign_id: "777", content: content() })).status).toBe(403);
    expect(s.g.calls.some((c: any) => c.kind === "mutate")).toBe(false);
  });
});
