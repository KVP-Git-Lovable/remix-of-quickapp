import { describe, expect, it } from "vitest";
import { GoogleAdsError } from "../../supabase/functions/_shared/google-ads-gateway";
import { handleCampaigns } from "../../supabase/functions/_shared/google-ads-core";
import { buildDisplayOperations, validateDisplayPayload } from "../../supabase/functions/_shared/google-ads-display";
import { buildYouTubeOperations, parseYouTubeVideoId, validateYouTubePayload } from "../../supabase/functions/_shared/google-ads-youtube";
import { auditActions, b64, deps, makeDb, makeGateway, pngBytes, settingsRow, viewer } from "./googleAdsTestKit";

const P = (n: string) => `creatives/00000000-0000-4000-8000-0000000000${n}.png`;
const img = (n: string, role: string, w: number, h: number) => ({ path: P(n), name: `${role}.png`, role, width: w, height: h, bytes: 1000, mime: "image/png" });
const ctx = { maxDailyBudget: 500 };
const place = { locations: [{ id: "1007788", name: "Bengaluru" }], languages: [{ id: "1000", name: "English" }] };

const goodDisplay = (over: any = {}) => ({
  name: "Diwali Display", daily_budget: 300, bidding_strategy: "MAXIMIZE_CLICKS", max_cpc: 15, ...place,
  final_url: "https://example.com/spices", business_name: "Spice Co", headlines: ["Fresh spices", "Direct from farms"], long_headline: "Fresh spices delivered straight from the farm to your kitchen",
  descriptions: ["Pure spices delivered fresh."], call_to_action: "Shop now",
  images: [img("01", "landscape", 1200, 628), img("02", "square", 600, 600), img("03", "logo", 300, 300)], ...over,
});
const goodYt = (over: any = {}) => ({
  name: "Diwali Video", daily_budget: 300, bidding_strategy: "MAXIMIZE_CONVERSIONS", ...place, final_url: "https://example.com/spices",
  video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", headline: "Fresh spices", long_headline: "Fresh spices delivered straight to your kitchen", description: "Pure spices delivered fresh.", ...over,
});

describe("YouTube links", () => {
  it("finds the video in every normal kind of link, and in a bare id", () => {
    for (const link of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s", "youtube.com/watch?v=dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ?si=abc", "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "https://www.youtube.com/embed/dQw4w9WgXcQ", "https://m.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/live/dQw4w9WgXcQ", "dQw4w9WgXcQ"]) expect(parseYouTubeVideoId(link)).toBe("dQw4w9WgXcQ");
  });
  it("refuses anything that is not a YouTube video", () => {
    for (const link of ["", "https://example.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/watch?v=short", "https://www.youtube.com/@somechannel", "https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ", "javascript:alert(1)", "https://youtu.be/"]) expect(parseYouTubeVideoId(link)).toBeNull();
  });
});

describe("Display validation and request", () => {
  it("accepts a complete campaign", () => { expect(validateDisplayPayload(goodDisplay(), ctx).errors).toEqual([]); });
  it("blocks budget problems, including no limit", () => {
    expect(validateDisplayPayload(goodDisplay({ daily_budget: 501 }), ctx).errors[0].message).toContain("above the allowed limit");
    expect(validateDisplayPayload(goodDisplay(), { maxDailyBudget: null }).errors[0].message).toContain("No daily budget limit");
  });
  it("applies Google's Display text limits (30 for headlines, 90 for the long headline)", () => {
    expect(validateDisplayPayload(goodDisplay({ headlines: ["a".repeat(31)] }), ctx).valid).toBe(false);
    expect(validateDisplayPayload(goodDisplay({ headlines: ["1", "2", "3", "4", "5", "6"] }), ctx).valid).toBe(false);
    expect(validateDisplayPayload(goodDisplay({ long_headline: "" }), ctx).errors[0].field).toBe("long_headline");
    expect(validateDisplayPayload(goodDisplay({ long_headline: "x".repeat(91) }), ctx).valid).toBe(false);
    expect(validateDisplayPayload(goodDisplay({ business_name: "x".repeat(26) }), ctx).valid).toBe(false);
  });
  it("needs both a landscape and a square picture, and checks their shape", () => {
    expect(validateDisplayPayload(goodDisplay({ images: [img("02", "square", 600, 600)] }), ctx).errors.some(e => e.message.includes("landscape"))).toBe(true);
    expect(validateDisplayPayload(goodDisplay({ images: [img("01", "landscape", 1200, 628)] }), ctx).errors.some(e => e.message.includes("square"))).toBe(true);
    expect(validateDisplayPayload(goodDisplay({ images: [img("01", "landscape", 1000, 1000), img("02", "square", 600, 600)] }), ctx).errors.some(e => e.message.includes("shape"))).toBe(true);
    expect(validateDisplayPayload(goodDisplay({ images: [img("01", "portrait", 480, 600), img("02", "square", 600, 600)] }), ctx).valid).toBe(false);
    expect(validateDisplayPayload(goodDisplay({ images: goodDisplay().images.slice(0, 2) }), ctx).warnings.some(w => w.includes("logo"))).toBe(true);
  });
  it("builds a PAUSED Display campaign with pictures first and the right pictures in the ad", () => {
    const n = validateDisplayPayload(goodDisplay(), ctx).normalized!;
    const ops: any[] = buildDisplayOperations("9311382668", n, "abcd1234", { [P("01")]: "AAA", [P("02")]: "BBB", [P("03")]: "CCC" });
    expect(Object.keys(ops[0])[0]).toBe("assetOperation");
    const c = ops.find(o => o.campaignOperation).campaignOperation.create;
    expect(c.status).toBe("PAUSED"); expect(c.advertisingChannelType).toBe("DISPLAY"); expect(c.targetSpend.cpcBidCeilingMicros).toBe("15000000");
    const ad = ops.find(o => o.adGroupAdOperation).adGroupAdOperation.create.ad.responsiveDisplayAd;
    expect(ad.marketingImages).toEqual([{ asset: "customers/9311382668/assets/-10" }]);
    expect(ad.squareMarketingImages).toEqual([{ asset: "customers/9311382668/assets/-11" }]);
    expect(ad.squareLogoImages).toEqual([{ asset: "customers/9311382668/assets/-12" }]);
    expect(ad.longHeadline).toEqual({ text: n.long_headline });
    expect(ops.find(o => o.adGroupOperation).adGroupOperation.create.type).toBe("DISPLAY_STANDARD");
    expect(() => buildDisplayOperations("9311382668", n, "x", {})).toThrow();
  });
});

describe("YouTube validation and request", () => {
  it("accepts a complete campaign and keeps the video id", () => {
    const v = validateYouTubePayload(goodYt(), ctx);
    expect(v.errors).toEqual([]); expect(v.normalized?.video_id).toBe("dQw4w9WgXcQ");
  });
  it("needs a real YouTube link, the text, the landing page and a budget within the limit", () => {
    expect(validateYouTubePayload(goodYt({ video_url: "" }), ctx).errors[0].field).toBe("video_url");
    expect(validateYouTubePayload(goodYt({ video_url: "https://vimeo.com/123" }), ctx).errors[0].message).toContain("not a YouTube video link");
    expect(validateYouTubePayload(goodYt({ headline: "", long_headline: "", description: "" }), ctx).errors.length).toBeGreaterThanOrEqual(3);
    expect(validateYouTubePayload(goodYt({ daily_budget: 501 }), ctx).valid).toBe(false);
    expect(validateYouTubePayload(goodYt(), { maxDailyBudget: null }).valid).toBe(false);
  });
  it("builds a PAUSED video campaign that points at the video, never at a file", () => {
    const n = validateYouTubePayload(goodYt(), ctx).normalized!;
    const ops: any[] = buildYouTubeOperations("9311382668", n, "abcd1234");
    expect(ops[0].assetOperation.create.youtubeVideoAsset).toEqual({ youtubeVideoId: "dQw4w9WgXcQ" });
    const c = ops.find(o => o.campaignOperation).campaignOperation.create;
    expect(c).toMatchObject({ status: "PAUSED", advertisingChannelType: "VIDEO" });
    expect(ops.find(o => o.adGroupAdOperation).adGroupAdOperation.create.ad.videoResponsiveAd.videos).toEqual([{ asset: "customers/9311382668/assets/-10" }]);
    expect(JSON.stringify(ops)).not.toContain("imageAsset");
  });
});

describe("Display and YouTube on the server", () => {
  const setup = () => {
    const db = makeDb({ google_ads_settings: [settingsRow()] }); const gw = makeGateway();
    const d = (c?: any) => deps(db, gw, c);
    const upload = async (bytes: Uint8Array) => (await handleCampaigns(d(), { action: "creative_upload", file_name: "p.png", data_base64: b64(bytes) })).body.data;
    return { db, gw, d, upload };
  };
  const displayDraft = async (s: ReturnType<typeof setup>, over: any = {}) => {
    const [l, q, o] = [await s.upload(pngBytes(1200, 628)), await s.upload(pngBytes(600, 600)), await s.upload(pngBytes(300, 300))];
    const ref = (u: any, role: string) => ({ path: u.path, name: u.name, role, width: u.width, height: u.height, bytes: u.bytes, mime: u.mime });
    const saved = await handleCampaigns(s.d(), { action: "draft_save", campaign_type: "DISPLAY", payload: goodDisplay({ images: [ref(l, "landscape"), ref(q, "square"), ref(o, "logo")], ...over }) });
    return saved.body.data.draft_id as string;
  };

  it("saves, checks and publishes a Display campaign paused", async () => {
    const s = setup(); const id = await displayDraft(s);
    expect((await handleCampaigns(s.d(), { action: "draft_validate", draft_id: id })).body.data).toMatchObject({ valid: true, stage: "google" });
    expect((await handleCampaigns(s.d(), { action: "publish", draft_id: id })).body.code).toBe("confirmation_required");
    const r = await handleCampaigns(s.d(), { action: "publish", draft_id: id, confirm: true });
    expect(r.body.data).toMatchObject({ published: true, status: "PAUSED" });
    const live = s.gw.calls.filter((c: any) => c.kind === "mutate" && c.args[2] === false);
    expect(live).toHaveLength(1);
    expect(live[0].args[1].find((o: any) => o.campaignOperation).campaignOperation.create.status).toBe("PAUSED");
    expect(s.db.tables.google_ads_campaign_drafts[0].campaign_type).toBe("DISPLAY");
    expect(auditActions(s.db)).toContain("publish:success");
  });
  it("re-reads the Display pictures on the server and refuses a lost or wrongly shaped one", async () => {
    const s = setup(); const id = await displayDraft(s);
    s.db.storage.files.delete([...s.db.storage.files.keys()][0]);
    const r = await handleCampaigns(s.d(), { action: "draft_validate", draft_id: id });
    expect(r.body.data.valid).toBe(false); expect(r.body.data.errors[0].message).toContain("could not be found");
    expect(s.gw.calls.some((c: any) => c.kind === "mutate")).toBe(false);
  });
  it("cannot publish Display without a budget limit", async () => {
    const db = makeDb({ google_ads_settings: [settingsRow({ max_daily_budget: null })] }); const gw = makeGateway();
    const s = { db, gw, d: () => deps(db, gw), upload: async (b: Uint8Array) => (await handleCampaigns(deps(db, gw), { action: "creative_upload", file_name: "p.png", data_base64: b64(b) })).body.data };
    const id = await displayDraft(s as any);
    expect((await handleCampaigns(s.d(), { action: "publish", draft_id: id, confirm: true })).body.data.published).toBe(false);
    expect(gw.calls.some((c: any) => c.kind === "mutate")).toBe(false);
  });
  it("saves, checks and publishes a YouTube campaign paused", async () => {
    const s = setup();
    const id = (await handleCampaigns(s.d(), { action: "draft_save", campaign_type: "YOUTUBE", payload: goodYt() })).body.data.draft_id;
    expect((await handleCampaigns(s.d(), { action: "draft_validate", draft_id: id })).body.data.valid).toBe(true);
    const r = await handleCampaigns(s.d(), { action: "publish", draft_id: id, confirm: true });
    expect(r.body.data).toMatchObject({ published: true, status: "PAUSED" });
    const ops = s.gw.calls.filter((c: any) => c.kind === "mutate" && c.args[2] === false)[0].args[1];
    expect(ops[0].assetOperation.create.youtubeVideoAsset.youtubeVideoId).toBe("dQw4w9WgXcQ");
    expect(s.db.tables.google_ads_campaign_drafts[0].status).toBe("published");
  });
  it("stops a YouTube draft with a bad link before Google is asked", async () => {
    const s = setup();
    const id = (await handleCampaigns(s.d(), { action: "draft_save", campaign_type: "YOUTUBE", payload: goodYt({ video_url: "https://vimeo.com/1" }) })).body.data.draft_id;
    const r = await handleCampaigns(s.d(), { action: "draft_validate", draft_id: id });
    expect(r.body.data).toMatchObject({ valid: false, stage: "local" });
    expect(s.gw.calls.some((c: any) => c.kind === "mutate")).toBe(false);
  });
  it("shows Google's refusal for a YouTube campaign (for example a channel that is not linked) and marks the draft failed", async () => {
    const s = setup(); s.gw.mutate = async () => { throw new GoogleAdsError("The video's channel is not linked to this account", { status: 400, code: "YT" }); };
    const id = (await handleCampaigns(s.d(), { action: "draft_save", campaign_type: "YOUTUBE", payload: goodYt() })).body.data.draft_id;
    const r = await handleCampaigns(s.d(), { action: "draft_validate", draft_id: id });
    expect(r.body.data.valid).toBe(false); expect(r.body.data.errors[0].message).toContain("not linked");
    const p = await handleCampaigns(s.d(), { action: "publish", draft_id: id, confirm: true });
    expect(p.body.ok).toBe(false); expect(s.db.tables.google_ads_campaign_drafts[0].status).toBe("failed");
  });
  it("keeps a draft's type, and only admins can use these types", async () => {
    const s = setup();
    const id = (await handleCampaigns(s.d(), { action: "draft_save", campaign_type: "YOUTUBE", payload: goodYt() })).body.data.draft_id;
    expect((await handleCampaigns(s.d(), { action: "draft_save", draft_id: id, campaign_type: "DISPLAY", payload: goodDisplay() })).body.ok).toBe(false);
    expect((await handleCampaigns(deps(s.db, s.gw, viewer), { action: "draft_save", campaign_type: "DISPLAY", payload: goodDisplay() })).status).toBe(403);
    expect((await handleCampaigns(s.d(), { action: "draft_save", campaign_type: "SHOPPING", payload: goodDisplay() })).body.code).toBe("type_not_available");
  });
});
