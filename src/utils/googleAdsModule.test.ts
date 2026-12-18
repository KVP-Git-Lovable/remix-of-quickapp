import { describe, expect, it, beforeEach } from "vitest";
import { authenticate } from "../../supabase/functions/_shared/google-ads-auth";
import { GoogleAdsError, createGateway, readGatewayKeys } from "../../supabase/functions/_shared/google-ads-gateway";
import { handleCampaigns, handleReports, loadLoginCustomerId, type Deps } from "../../supabase/functions/_shared/google-ads-core";
import { Q, buildSearchOperations, resolveRange, toMicros, validateSearchPayload } from "../../supabase/functions/_shared/google-ads-search";

import { admin, auditActions, deps, goodPayload, makeDb, makeGateway, settingsRow, viewer } from "./googleAdsTestKit";


// ── validation ─────────────────────────────────────────────────────────────────
describe("Search campaign validation", () => {
  const ctx = { maxDailyBudget: 500 };
  it("accepts a complete campaign and cleans it", () => {
    const v = validateSearchPayload(goodPayload({ name: "  Diwali   Search ", keywords: [{ text: "Spice  Powder", match_type: "phrase" }, { text: "spice powder", match_type: "PHRASE" }] }), ctx);
    expect(v.errors).toEqual([]);
    expect(v.normalized?.name).toBe("Diwali Search");
    expect(v.normalized?.keywords).toEqual([{ text: "Spice Powder", match_type: "PHRASE" }]);
  });
  it("blocks every budget problem, including no limit set", () => {
    expect(validateSearchPayload(goodPayload({ daily_budget: 0 }), ctx).errors[0].field).toBe("daily_budget");
    expect(validateSearchPayload(goodPayload({ daily_budget: 300.555 }), ctx).errors[0].field).toBe("daily_budget");
    expect(validateSearchPayload(goodPayload({ daily_budget: 501 }), ctx).errors[0].message).toContain("above the allowed limit");
    expect(validateSearchPayload(goodPayload(), { maxDailyBudget: null }).errors[0].message).toContain("No daily budget limit");
  });
  it("checks ad text, keywords, targeting and URL", () => {
    const v = validateSearchPayload(goodPayload({
      headlines: ["Only two", "Headlines!"], descriptions: ["One"], keywords: [], locations: [], languages: [], final_url: "not a url", path1: "", path2: "x",
    }), ctx);
    const fields = v.errors.map(e => e.field);
    expect(fields).toEqual(expect.arrayContaining(["headlines", "descriptions", "keywords", "locations", "languages", "final_url", "path2"]));
    expect(v.errors.some(e => e.message.includes("exclamation"))).toBe(true);
    expect(validateSearchPayload(goodPayload({ headlines: ["a".repeat(31), "b", "c"] }), ctx).valid).toBe(false);
    expect(validateSearchPayload(goodPayload({ keywords: [{ text: "bad@keyword", match_type: "EXACT" }] }), ctx).valid).toBe(false);
  });
  it("needs a bid for manual CPC and warns for maximize conversions", () => {
    expect(validateSearchPayload(goodPayload({ bidding_strategy: "MANUAL_CPC", max_cpc: null }), ctx).errors[0].field).toBe("max_cpc");
    expect(validateSearchPayload(goodPayload({ bidding_strategy: "MAXIMIZE_CONVERSIONS", max_cpc: null }), ctx).warnings.length).toBe(1);
  });
});

describe("Google create request", () => {
  const ops: any[] = buildSearchOperations("9311382668", validateSearchPayload(goodPayload(), { maxDailyBudget: 500 }).normalized!, "abcd1234");
  it("creates one paused Search campaign and never an enabled one", () => {
    const campaign = ops.find(o => o.campaignOperation).campaignOperation.create;
    expect(campaign.status).toBe("PAUSED");
    expect(campaign.advertisingChannelType).toBe("SEARCH");
    expect(JSON.stringify(ops.filter(o => o.campaignOperation))).not.toContain("ENABLED");
  });
  it("links everything with temporary ids in one request and converts money to micros", () => {
    expect(ops[0].campaignBudgetOperation.create.resourceName).toMatch(/campaignBudgets\/-1$/);
    expect(ops[0].campaignBudgetOperation.create.amountMicros).toBe("300000000");
    expect(ops[1].campaignOperation.create.campaignBudget).toBe(ops[0].campaignBudgetOperation.create.resourceName);
    expect(ops[1].campaignOperation.create.targetSpend.cpcBidCeilingMicros).toBe("20000000");
    expect(ops.filter(o => o.adGroupCriterionOperation)).toHaveLength(2);
    expect(ops.filter(o => o.campaignCriterionOperation)).toHaveLength(3); // 1 location, 1 language, 1 negative keyword
    expect(ops[ops.length - 1].adGroupAdOperation.create.ad.responsiveSearchAd.headlines).toHaveLength(3);
    expect(toMicros(0.01)).toBe(10000);
  });
});

describe("date ranges use the account's own timezone", () => {
  const now = new Date("2026-11-27T20:00:00Z"); // already 28 Nov 01:30 in India
  it("resolves presets", () => {
    expect(resolveRange({ preset: "TODAY" }, "Asia/Calcutta", now)).toMatchObject({ from: "2026-11-28", to: "2026-11-28" });
    expect(resolveRange({ preset: "LAST_7_DAYS" }, "Asia/Calcutta", now)).toMatchObject({ from: "2026-11-22", to: "2026-11-28" });
    expect(resolveRange({ preset: "LAST_MONTH" }, "Asia/Calcutta", now)).toMatchObject({ from: "2026-10-01", to: "2026-10-31" });
  });
  it("rejects bad custom ranges", () => {
    expect(resolveRange({ preset: "CUSTOM", from: "2026-11-10", to: "2026-11-01" }, "Asia/Calcutta", now).ok).toBe(false);
    expect(resolveRange({ preset: "CUSTOM", from: "2026-11-01", to: "2027-01-01" }, "Asia/Calcutta", now).ok).toBe(false);
    expect(resolveRange({ preset: "CUSTOM", from: "x", to: "y" }, "Asia/Calcutta", now).ok).toBe(false);
  });
});

// ── gateway ───────────────────────────────────────────────────────────────────
describe("gateway", () => {
  const keys = { lovableKey: "LKEY-SECRET", adsKey: "GKEY-SECRET" };
  const res = (status: number, body: any) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  it("falls back to the unversioned path once and remembers it", async () => {
    const urls: string[] = [];
    const gw = createGateway(keys, { fetcher: async (u) => { urls.push(u); return u.includes("/v25/") ? res(404, "nope") : res(200, { resourceNames: ["customers/9311382668"] }); } });
    expect(await gw.listAccessibleCustomers()).toEqual(["9311382668"]);
    await gw.listAccessibleCustomers();
    expect(urls.map(u => u.replace("https://connector-gateway.lovable.dev/google_ads", ""))).toEqual(["/v25/customers:listAccessibleCustomers", "/customers:listAccessibleCustomers", "/customers:listAccessibleCustomers"]);
  });
  it("sends only the allowed call shapes", async () => {
    const gw = createGateway(keys, { fetcher: async () => res(200, {}) });
    await expect(gw.search("not-a-number", "SELECT 1")).rejects.toThrow(/not allowed/);
    await expect(gw.mutate("931138266", [], true)).rejects.toThrow(/not allowed/);
  });
  it("never returns the secrets, even when the gateway echoes them", async () => {
    const gw = createGateway(keys, { fetcher: async () => res(401, `bad key GKEY-SECRET / LKEY-SECRET`) });
    const err: any = await gw.listAccessibleCustomers().catch(e => e);
    expect(err).toBeInstanceOf(GoogleAdsError);
    expect(JSON.stringify(err.message) + JSON.stringify(err.details)).not.toContain("SECRET");
  });
  it("reads Google's error list and follows result pages", async () => {
    let page = 0;
    const gw = createGateway(keys, { fetcher: async (_u, init) => {
      const b = JSON.parse(String(init?.body ?? "{}"));
      if (b.query === "BAD") return res(400, { error: { message: "Request invalid", status: "INVALID_ARGUMENT", details: [{ errors: [{ errorCode: { queryError: "BAD_FIELD" }, message: "Unknown field" }] }] } });
      page++; return res(200, { results: [{ n: page }], ...(page < 3 ? { nextPageToken: `t${page}` } : {}) });
    } });
    const err: any = await gw.search("9311382668", "BAD").catch(e => e);
    expect(err.details[0]).toContain("queryError=BAD_FIELD");
    page = 0;
    expect((await gw.search("9311382668", "SELECT x")).rows).toHaveLength(3);
  });
  it("never sends a page size (Google rejects it with PAGE_SIZE_NOT_SUPPORTED)", async () => {
    const bodies: any[] = [];
    const gw = createGateway(keys, { fetcher: async (_u, init) => { bodies.push(JSON.parse(String(init?.body ?? "{}"))); return res(200, { results: [] }); } });
    await gw.search("9311382668", "SELECT x");
    expect(bodies.length).toBeGreaterThan(0);
    for (const b of bodies) expect(Object.keys(b)).not.toContain("pageSize");
  });
  it("reports missing secrets by name only", () => {
    expect(readGatewayKeys({ get: (k) => (k === "LOVABLE_API_KEY" ? "x" : undefined) })).toEqual({ keys: null, missing: ["GOOGLE_ADS_API_KEY"] });
  });
});

// ── who may call ──────────────────────────────────────────────────────────────
describe("authentication and roles", () => {
  it("rejects missing or invalid logins", async () => {
    const db = makeDb();
    expect(await authenticate(db, null)).toMatchObject({ ok: false, status: 401 });
    expect(await authenticate(db, "Bearer bad")).toMatchObject({ ok: false, status: 401 });
  });
  it("fails closed when the admin check errors", async () => {
    expect(await authenticate(makeDb({}, { adminError: true }), "Bearer u1")).toMatchObject({ ok: false, status: 500 });
  });
  it("refuses a logged-in user without the read-only permission, allows one with it, and allows admins", async () => {
    const seed = { user_profiles: [{ user_id: "viewer-1", profile_id: "p1" }, { user_id: "other", profile_id: "p2" }], profile_object_permissions: [{ id: "x", profile_id: "p1", object_name: "comm_gads_view", can_read: true }] };
    const db = makeDb(seed, { adminIds: ["admin-1"] });
    expect(await authenticate(db, "Bearer other")).toMatchObject({ ok: false, status: 403 });
    expect(await authenticate(db, "Bearer viewer-1")).toMatchObject({ ok: true, caller: { isAdmin: false, canView: true } });
    expect(await authenticate(db, "Bearer admin-1")).toMatchObject({ ok: true, caller: { isAdmin: true } });
  });
});

// ── reads ─────────────────────────────────────────────────────────────────────
describe("reports", () => {
  const seed = () => ({ google_ads_settings: [settingsRow()] });
  it("shows the account, hides the full customer ID from non-admins, and says what can be done", async () => {
    const forAdmin: any = (await handleReports(deps(makeDb(seed()), makeGateway()), { action: "account" })).body.data;
    const forViewer: any = (await handleReports(deps(makeDb(seed()), makeGateway(), viewer), { action: "account" })).body.data;
    expect(forAdmin.account.customer_id).toBe("9311382668");
    expect(forAdmin.capabilities.can_manage).toBe(true);
    expect(forViewer.account.customer_id).toBe("••••2668");
    expect(forViewer.capabilities.can_manage).toBe(false);
  });
  it("live account check reports what Google returned", async () => {
    const out: any = (await handleReports(deps(makeDb(seed()), makeGateway()), { action: "account", live: true })).body.data;
    expect(out.live).toMatchObject({ ok: true, currency_code: "INR", time_zone: "Asia/Calcutta", manager: false });
  });
  it("says clearly when the connector is not set up", async () => {
    const out = await handleReports(deps(makeDb(seed()), null, admin, { missingSecrets: ["GOOGLE_ADS_API_KEY"] }), { action: "campaigns" });
    expect(out.body).toMatchObject({ ok: false, code: "connector_not_configured", missing: ["GOOGLE_ADS_API_KEY"] });
  });
  it("says clearly when no account is selected", async () => {
    const out = await handleReports(deps(makeDb({ google_ads_settings: [settingsRow({ customer_id: null })] }), makeGateway()), { action: "campaigns" });
    expect(out.body.code).toBe("account_not_set");
  });
  it("dashboard turns Google's micros into rupees and reports an unavailable section instead of inventing numbers", async () => {
    const gw = makeGateway({ search: (_c: string, q: string) => {
      if (q.includes("FROM customer WHERE")) return q.includes("segments.date,") ? { rows: [{ segments: { date: "2026-11-26" }, metrics: { impressions: "100", clicks: "10", ctr: 0.1, costMicros: "250000000", conversions: 2 } }], truncated: false }
        : { rows: [{ metrics: { impressions: "100", clicks: "10", ctr: 0.1, costMicros: "250000000", conversions: 2, averageCpc: "25000000" } }], truncated: false };
      if (q.includes("FROM campaign WHERE campaign.status")) throw new GoogleAdsError("The caller does not have permission", { status: 403, code: "PERMISSION_DENIED" });
      return undefined;
    } });
    const out: any = (await handleReports(deps(makeDb(seed()), gw), { action: "dashboard", range: { preset: "LAST_7_DAYS" } })).body.data;
    expect(out.totals.data).toMatchObject({ impressions: 100, clicks: 10, cost: 250, conversions: 2, average_cpc: 25 });
    expect(out.daily.data).toHaveLength(1);
    expect(out.campaigns.ok).toBe(false);
    expect(out.campaigns.error).toContain("permission");
    expect(out.currency).toBe("INR");
  });
  it("campaign list keeps campaigns that have no metrics rows and marks their data unavailable", async () => {
    const gw = makeGateway({ search: (_c: string, q: string) => {
      if (q.includes("campaign.bidding_strategy_type")) return { rows: [{ campaign: { id: "1", name: "A", status: "PAUSED", advertisingChannelType: "SEARCH" }, campaignBudget: { amountMicros: "300000000" } }, { campaign: { id: "2", name: "B", status: "ENABLED", advertisingChannelType: "DEMAND_GEN" }, campaignBudget: { amountMicros: "100000000" } }], truncated: false };
      if (q.includes("SELECT campaign.id, metrics")) return { rows: [{ campaign: { id: "2" }, metrics: { impressions: "5", clicks: "1", ctr: 0.2, costMicros: "10000000" } }], truncated: false };
      return undefined;
    } });
    const out: any = (await handleReports(deps(makeDb(seed()), gw), { action: "campaigns", range: { preset: "LAST_30_DAYS" } })).body.data;
    expect(out.campaigns[0]).toMatchObject({ id: "1", type_label: "Search", daily_budget: 300, metrics: null });
    expect(out.campaigns[1]).toMatchObject({ id: "2", type_label: "Demand Gen" });
    expect(out.campaigns[1].metrics.cost).toBe(10);
    const paused: any = (await handleReports(deps(makeDb(seed()), gw), { action: "campaigns", status: "PAUSED" })).body.data;
    expect(paused.campaigns.map((c: any) => c.id)).toEqual(["1"]);
  });
  it("rejects bad ids and keeps location search for admins", async () => {
    expect((await handleReports(deps(makeDb(seed()), makeGateway()), { action: "campaign", campaign_id: "1; DROP" })).body.code).toBe("bad_request");
    const v = await handleReports(deps(makeDb(seed()), makeGateway(), viewer), { action: "geo_search", query: "Bengaluru" });
    expect(v.status).toBe(403);
    const a: any = (await handleReports(deps(makeDb(seed()), makeGateway()), { action: "geo_search", query: "Bengaluru" })).body.data;
    expect(a.locations[0]).toMatchObject({ id: "1007788", name: "Bengaluru" });
  });
  it("never lets a read call change anything", async () => {
    const gw = makeGateway();
    for (const body of [{ action: "dashboard" }, { action: "campaigns" }, { action: "ads" }, { action: "ad_groups" }, { action: "report", report: "daily" }, { action: "languages" }]) await handleReports(deps(makeDb(seed()), gw), body);
    expect(gw.calls.some((c: any) => c.kind === "mutate")).toBe(false);
  });
});

// ── writes ────────────────────────────────────────────────────────────────────
describe("writes are admin only", () => {
  it("refuses a read-only viewer for every write action and touches nothing", async () => {
    const gw = makeGateway();
    for (const action of ["settings_save", "draft_save", "draft_validate", "publish", "set_status", "update_budget", "draft_delete", "audit_list"]) {
      const out = await handleCampaigns(deps(makeDb({ google_ads_settings: [settingsRow()] }), gw, viewer), { action });
      expect(out.status).toBe(403);
    }
    expect(gw.calls).toHaveLength(0);
  });
});

describe("settings and the daily budget limit", () => {
  let db: any;
  beforeEach(() => { db = makeDb({ google_ads_settings: [settingsRow({ max_daily_budget: null })] }); });
  it("saves, changes and audits the limit; rejects nonsense", async () => {
    expect((await handleCampaigns(deps(db, makeGateway()), { action: "settings_save", max_daily_budget: 1000 })).body.ok).toBe(true);
    expect(db.tables.google_ads_settings[0].max_daily_budget).toBe(1000);
    expect((await handleCampaigns(deps(db, makeGateway()), { action: "settings_save", max_daily_budget: -5 })).body.code).toBe("bad_request");
    expect((await handleCampaigns(deps(db, makeGateway()), { action: "settings_save", max_daily_budget: 99999999999 })).body.code).toBe("bad_request");
    const entry = db.tables.google_ads_audit_log.find((r: any) => r.action === "settings_save");
    expect(entry.details.max_daily_budget).toEqual({ from: null, to: 1000 });
  });
  it("only accepts an account the connection can really reach, and reads its name and currency from Google", async () => {
    const gw = makeGateway({ accessible: ["1112223334"] });
    const out = await handleCampaigns(deps(db, gw), { action: "settings_save", customer_id: "555-666-7778" });
    expect(out.body.code).toBe("account_not_accessible");
    expect(db.tables.google_ads_settings[0].customer_id).toBe("9311382668");
    const gw2 = makeGateway({ accessible: ["5556667778"], search: () => ({ rows: [{ customer: { id: "5556667778", descriptiveName: "Another", currencyCode: "USD", timeZone: "America/New_York" } }], truncated: false }) });
    const ok = await handleCampaigns(deps(db, gw2), { action: "settings_save", customer_id: "555-666-7778", account_name: "Hacked name", currency_code: "XXX" });
    expect(ok.body.ok).toBe(true);
    expect(db.tables.google_ads_settings[0]).toMatchObject({ customer_id: "5556667778", account_name: "Another", currency_code: "USD" });
  });
  it("detects accessible accounts with their details", async () => {
    const out: any = (await handleCampaigns(deps(db, makeGateway()), { action: "detect_account" })).body.data;
    expect(out.accounts[0]).toMatchObject({ customer_id: "9311382668", currency_code: "INR" });
  });
});

describe("drafts", () => {
  let db: any;
  beforeEach(() => { db = makeDb({ google_ads_settings: [settingsRow()] }); });
  it("saves, lists, edits and deletes drafts; only the four supported types are accepted", async () => {
    const saved: any = (await handleCampaigns(deps(db, makeGateway()), { action: "draft_save", campaign_type: "SEARCH", payload: goodPayload() })).body.data;
    expect(saved.status).toBe("draft");
    const list: any = (await handleCampaigns(deps(db, makeGateway()), { action: "draft_list" })).body.data;
    expect(list.drafts[0]).toMatchObject({ name: "Diwali Search", daily_budget: 300 });
    const edited: any = (await handleCampaigns(deps(db, makeGateway()), { action: "draft_save", draft_id: saved.draft_id, campaign_type: "SEARCH", payload: goodPayload({ name: "Diwali Search 2" }) })).body.data;
    expect(edited.draft_id).toBe(saved.draft_id);
    expect(db.tables.google_ads_campaign_drafts[0].name).toBe("Diwali Search 2");
    expect((await handleCampaigns(deps(db, makeGateway()), { action: "draft_save", campaign_type: "SHOPPING", payload: goodPayload() })).body.code).toBe("type_not_available");
    expect((await handleCampaigns(deps(db, makeGateway()), { action: "draft_delete", draft_id: saved.draft_id })).body.ok).toBe(true);
    expect(db.tables.google_ads_campaign_drafts).toHaveLength(0);
  });
  it("cannot edit or delete a published draft", async () => {
    db.tables.google_ads_campaign_drafts = [{ id: "00000000-0000-4000-8000-0000000000aa", campaign_type: "SEARCH", name: "Live", payload: goodPayload(), status: "published", idempotency_key: "k", updated_at: new Date().toISOString() }];
    const id = db.tables.google_ads_campaign_drafts[0].id;
    expect((await handleCampaigns(deps(db, makeGateway()), { action: "draft_save", draft_id: id, campaign_type: "SEARCH", payload: goodPayload() })).body.code).toBe("not_editable");
    expect((await handleCampaigns(deps(db, makeGateway()), { action: "draft_delete", draft_id: id })).body.code).toBe("not_editable");
  });
});

describe("validate with Google, then publish (always paused)", () => {
  let db: any; let id: string;
  const saveDraft = async (gw: any, payload = goodPayload()) => ((await handleCampaigns(deps(db, gw), { action: "draft_save", campaign_type: "SEARCH", payload })).body.data.draft_id as string);
  beforeEach(() => { db = makeDb({ google_ads_settings: [settingsRow()] }); });

  it("validate: local problems stop before Google is called", async () => {
    const gw = makeGateway(); id = await saveDraft(gw, goodPayload({ headlines: ["one"] }));
    const out: any = (await handleCampaigns(deps(db, gw), { action: "draft_validate", draft_id: id })).body.data;
    expect(out).toMatchObject({ valid: false, stage: "local" });
    expect(gw.calls).toHaveLength(0);
  });
  it("validate: uses Google's validate-only mode, which creates nothing", async () => {
    const gw = makeGateway(); id = await saveDraft(gw);
    const out: any = (await handleCampaigns(deps(db, gw), { action: "draft_validate", draft_id: id })).body.data;
    expect(out.valid).toBe(true);
    const m = gw.calls.filter((c: any) => c.kind === "mutate");
    expect(m).toHaveLength(1);
    expect(m[0].args[2]).toBe(true);
    expect(db.tables.google_ads_campaign_drafts[0].status).toBe("validated");
  });
  it("validate: shows Google's own message when it refuses", async () => {
    const gw = makeGateway({ mutate: () => { throw new GoogleAdsError("Request contains an invalid argument", { status: 400, code: "INVALID_ARGUMENT", details: ["[campaignError=INVALID_FIELD] Unknown field containsEuPoliticalAdvertising"] }); } });
    id = await saveDraft(gw);
    const out: any = (await handleCampaigns(deps(db, gw), { action: "draft_validate", draft_id: id })).body.data;
    expect(out.valid).toBe(false);
    expect(out.stage).toBe("google");
    expect(out.errors.map((e: any) => e.message).join(" ")).toContain("Unknown field");
    expect(db.tables.google_ads_campaign_drafts[0].status).toBe("draft");
  });
  it("validate and publish: a name already used in Google Ads is refused", async () => {
    const gw = makeGateway({ nameRows: [{ campaign: { id: "55", name: "Diwali Search", status: "PAUSED" } }] }); id = await saveDraft(gw);
    expect(((await handleCampaigns(deps(db, gw), { action: "draft_validate", draft_id: id })).body.data as any).errors[0].message).toContain("already exists");
    const pub = await handleCampaigns(deps(db, gw), { action: "publish", draft_id: id, confirm: true });
    expect(pub.body.code).toBe("name_in_use");
    expect(gw.calls.some((c: any) => c.kind === "mutate" && c.args[2] === false)).toBe(false);
  });
  it("publish needs confirmation, a configured limit, and a valid draft", async () => {
    const gw = makeGateway(); id = await saveDraft(gw);
    expect((await handleCampaigns(deps(db, gw), { action: "publish", draft_id: id })).body.code).toBe("confirmation_required");
    db.tables.google_ads_settings[0].max_daily_budget = null;
    const out: any = (await handleCampaigns(deps(db, gw), { action: "publish", draft_id: id, confirm: true })).body.data;
    expect(out.published).toBe(false);
    expect(out.errors[0].message).toContain("No daily budget limit");
    db.tables.google_ads_settings[0].max_daily_budget = 100; // limit lowered below the draft's budget
    expect(((await handleCampaigns(deps(db, gw), { action: "publish", draft_id: id, confirm: true })).body.data as any).published).toBe(false);
    expect(gw.calls.filter((c: any) => c.kind === "mutate")).toHaveLength(0);
  });
  it("publish creates the campaign PAUSED, records it, and audits it", async () => {
    const gw = makeGateway(); id = await saveDraft(gw);
    const out: any = (await handleCampaigns(deps(db, gw), { action: "publish", draft_id: id, confirm: true })).body.data;
    expect(out).toMatchObject({ published: true, campaign_id: "777000111", status: "PAUSED" });
    const mutate = gw.calls.find((c: any) => c.kind === "mutate");
    expect(mutate.args[2]).toBe(false);
    expect(mutate.args[1].find((o: any) => o.campaignOperation).campaignOperation.create.status).toBe("PAUSED");
    expect(db.tables.google_ads_campaign_drafts[0]).toMatchObject({ status: "published", google_campaign_id: "777000111", published_by: "admin-1" });
    expect(auditActions(db)).toContain("publish:success");
  });
  it("two simultaneous publishes create only one campaign", async () => {
    const gw = makeGateway(); id = await saveDraft(gw);
    const [a, b] = await Promise.all([
      handleCampaigns(deps(db, gw), { action: "publish", draft_id: id, confirm: true }),
      handleCampaigns(deps(db, gw), { action: "publish", draft_id: id, confirm: true }),
    ]);
    const results = [a.body, b.body];
    expect(results.filter(r => r.ok && r.data.published).length).toBe(1);
    expect(results.filter(r => !r.ok && r.code === "already_in_progress").length).toBe(1);
    expect(gw.calls.filter((c: any) => c.kind === "mutate" && c.args[2] === false)).toHaveLength(1);
    const again = await handleCampaigns(deps(db, gw), { action: "publish", draft_id: id, confirm: true });
    expect(again.body.code).toBe("already_published");
  });
  it("a failed publish is recorded, can be retried, and never leaves the draft locked", async () => {
    let fail = true;
    const gw = makeGateway({ mutate: (_c: string, _o: any, v: boolean) => { if (!v && fail) throw new GoogleAdsError("Billing is not set up", { status: 400, code: "FAILED_PRECONDITION", details: ["[billingError=X] no billing"] }); return undefined; } });
    id = await saveDraft(gw);
    const out = await handleCampaigns(deps(db, gw), { action: "publish", draft_id: id, confirm: true });
    expect(out.body).toMatchObject({ ok: false, code: "publish_failed" });
    expect(db.tables.google_ads_campaign_drafts[0].status).toBe("failed");
    expect(auditActions(db)).toContain("publish:error");
    fail = false;
    expect(((await handleCampaigns(deps(db, gw), { action: "publish", draft_id: id, confirm: true })).body.data as any).published).toBe(true);
  });
  it("can link an existing Google campaign with the same name after a lost reply", async () => {
    const gw = makeGateway({ search: (_c: string, q: string) => (q.includes("campaign.id = 888") ? { rows: [{ campaign: { id: "888", name: "Diwali Search", status: "PAUSED" } }], truncated: false } : undefined) });
    id = await saveDraft(gw);
    expect((await handleCampaigns(deps(db, gw), { action: "link_existing", draft_id: id, campaign_id: "999" })).body.code).toBe("not_found");
    expect((await handleCampaigns(deps(db, gw), { action: "link_existing", draft_id: id, campaign_id: "888" })).body.ok).toBe(true);
    expect(db.tables.google_ads_campaign_drafts[0]).toMatchObject({ status: "published", google_campaign_id: "888" });
  });
});

describe("pause, enable and budget changes", () => {
  const campaignRow = (over: any = {}) => ({ campaign: { id: "777", name: "Diwali Search", status: "PAUSED", campaignBudget: "customers/9311382668/campaignBudgets/42", ...over.campaign }, campaignBudget: { resourceName: "customers/9311382668/campaignBudgets/42", amountMicros: "300000000", explicitlyShared: false, ...over.budget } });
  const gwWith = (over: any = {}) => makeGateway({ search: (_c: string, q: string) => (q.includes("campaign.id = 777") ? { rows: [campaignRow(over)], truncated: false } : undefined) });
  let db: any;
  beforeEach(() => { db = makeDb({ google_ads_settings: [settingsRow()] }); });

  it("enabling needs the exact campaign name typed as confirmation", async () => {
    const gw = gwWith();
    expect((await handleCampaigns(deps(db, gw), { action: "set_status", campaign_id: "777", status: "ENABLED" })).body.code).toBe("confirmation_required");
    expect((await handleCampaigns(deps(db, gw), { action: "set_status", campaign_id: "777", status: "ENABLED", confirm_enable: true, confirm_name: "diwali search" })).body.code).toBe("confirmation_required");
    expect(gw.calls.some((c: any) => c.kind === "mutate")).toBe(false);
    expect(auditActions(db)).toContain("enable:blocked");
  });
  it("enabling is blocked without a limit, and above the limit", async () => {
    const gw = gwWith();
    const body = { action: "set_status", campaign_id: "777", status: "ENABLED", confirm_enable: true, confirm_name: "Diwali Search" };
    db.tables.google_ads_settings[0].max_daily_budget = null;
    expect((await handleCampaigns(deps(db, gw), body)).body.code).toBe("budget_limit_not_set");
    db.tables.google_ads_settings[0].max_daily_budget = 200;
    expect((await handleCampaigns(deps(db, gw), body)).body.code).toBe("budget_above_limit");
    expect(gw.calls.some((c: any) => c.kind === "mutate")).toBe(false);
  });
  it("enabling works only with confirmation, within the limit; pausing needs no typed confirmation", async () => {
    const gw = gwWith();
    const out = await handleCampaigns(deps(db, gw), { action: "set_status", campaign_id: "777", status: "ENABLED", confirm_enable: true, confirm_name: "Diwali Search" });
    expect(out.body.data).toMatchObject({ changed: true, status: "ENABLED" });
    expect(gw.calls.find((c: any) => c.kind === "mutate").args[1][0].campaignOperation.update).toMatchObject({ resourceName: "customers/9311382668/campaigns/777", status: "ENABLED" });
    const gw2 = gwWith({ campaign: { status: "ENABLED" } });
    expect((await handleCampaigns(deps(db, gw2), { action: "set_status", campaign_id: "777", status: "PAUSED" })).body.data).toMatchObject({ changed: true, status: "PAUSED" });
    expect(auditActions(db)).toEqual(expect.arrayContaining(["enable:success", "pause:success"]));
  });
  it("a removed campaign and bad ids are refused", async () => {
    expect((await handleCampaigns(deps(db, gwWith({ campaign: { status: "REMOVED" } })), { action: "set_status", campaign_id: "777", status: "ENABLED", confirm_enable: true, confirm_name: "Diwali Search" })).body.code).toBe("bad_request");
    expect((await handleCampaigns(deps(db, gwWith()), { action: "set_status", campaign_id: "7 OR 1=1", status: "PAUSED" })).body.code).toBe("bad_request");
  });
  it("budget changes are checked on the server against the limit and never touch shared budgets", async () => {
    const gw = gwWith();
    expect((await handleCampaigns(deps(db, gw), { action: "update_budget", campaign_id: "777", daily_budget: 600 })).body.code).toBe("budget_above_limit");
    expect((await handleCampaigns(deps(db, gw), { action: "update_budget", campaign_id: "777", daily_budget: 0 })).body.code).toBe("bad_request");
    expect((await handleCampaigns(deps(db, gwWith({ budget: { explicitlyShared: true } })), { action: "update_budget", campaign_id: "777", daily_budget: 100 })).body.code).toBe("shared_budget");
    const ok = await handleCampaigns(deps(db, gw), { action: "update_budget", campaign_id: "777", daily_budget: 250.5 });
    expect(ok.body.data).toMatchObject({ daily_budget: 250.5, previous: 300 });
    const mutate = gw.calls.find((c: any) => c.kind === "mutate");
    expect(mutate.args[1][0].campaignBudgetOperation.update.amountMicros).toBe("250500000");
    expect(db.tables.google_ads_audit_log.find((r: any) => r.action === "update_budget" && r.result === "success").details).toMatchObject({ from: 300, to: 250.5 });
  });
  it("slows down rapid-fire changes", async () => {
    const now = new Date("2026-11-27T10:00:00Z");
    db.tables.google_ads_audit_log = Array.from({ length: 30 }, (_, i) => ({ id: String(i), user_id: "admin-1", action: "x", result: "success", created_at: new Date(now.getTime() - 5000).toISOString() }));
    expect((await handleCampaigns(deps(db, gwWith()), { action: "set_status", campaign_id: "777", status: "PAUSED" })).status).toBe(429);
  });
  it("the audit log can be read by admins", async () => {
    await handleCampaigns(deps(db, gwWith()), { action: "update_budget", campaign_id: "777", daily_budget: 100 });
    const out: any = (await handleCampaigns(deps(db, gwWith()), { action: "audit_list" })).body.data;
    expect(out.entries.length).toBeGreaterThan(0);
  });
});

describe("read queries", () => {
  it("escapes names and only takes numeric ids", () => {
    expect(Q.campaignByName("Bob's \\ campaign")).toContain("'Bob\\'s \\\\ campaign'");
  });
});

describe("manager account (login-customer-id)", () => {
  it("is read from the settings, only when it is a valid 10 digit id", async () => {
    expect(await loadLoginCustomerId(makeDb({ google_ads_settings: [settingsRow({ login_customer_id: "1234567890" })] }))).toBe("1234567890");
    expect(await loadLoginCustomerId(makeDb({ google_ads_settings: [settingsRow()] }))).toBeNull();
    expect(await loadLoginCustomerId(makeDb({ google_ads_settings: [settingsRow({ login_customer_id: "abc" })] }))).toBeNull();
    expect(await loadLoginCustomerId(makeDb())).toBeNull();
  });
  it("is sent to Google as the login-customer-id header", async () => {
    const seen: Record<string, string>[] = [];
    const gw = createGateway({ lovableKey: "L", adsKey: "A" }, { loginCustomerId: "1234567890", fetcher: async (_u, init) => { seen.push(init?.headers as any); return new Response(JSON.stringify({ results: [] }), { status: 200 }); } });
    await gw.search("9311382668", "SELECT x");
    expect(seen[0]["login-customer-id"]).toBe("1234567890");
  });
  it("can be saved only if the Google login can really reach that account, and the change is audited", async () => {
    const db = makeDb({ google_ads_settings: [settingsRow()] });
    const gw = makeGateway({ accessible: ["9311382668", "1234567890"] });
    const bad = await handleCampaigns(deps(db, makeGateway({ accessible: ["9311382668"] })), { action: "settings_save", login_customer_id: "1234567890" });
    expect(bad.body.code).toBe("account_not_accessible");
    expect(db.tables.google_ads_settings[0].login_customer_id).toBeNull();
    expect((await handleCampaigns(deps(db, gw), { action: "settings_save", login_customer_id: "12345" })).body.ok).toBe(false);
    const good = await handleCampaigns(deps(db, gw), { action: "settings_save", login_customer_id: "123-456-7890" });
    expect(good.body.ok).toBe(true);
    expect(db.tables.google_ads_settings[0].login_customer_id).toBe("1234567890");
    expect(db.tables.google_ads_audit_log.find((e: any) => e.result === "success").details.login_customer_id).toEqual({ from: null, to: "1234567890" });
    const cleared = await handleCampaigns(deps(db, gw), { action: "settings_save", login_customer_id: null });
    expect(cleared.body.ok).toBe(true); expect(db.tables.google_ads_settings[0].login_customer_id).toBeNull();
  });
  it("is shown to admins only", async () => {
    const db = makeDb({ google_ads_settings: [settingsRow({ login_customer_id: "1234567890" })] });
    expect((await handleReports(deps(db, makeGateway()), { action: "account" })).body.data.account.login_customer_id).toBe("1234567890");
    expect((await handleReports(deps(db, makeGateway(), viewer), { action: "account" })).body.data.account.login_customer_id).toBeUndefined();
  });
});
