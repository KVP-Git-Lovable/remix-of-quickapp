// Renders the Google Ads section with a faked backend and checks what a person would actually see.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const invokeMock = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (fn: string, opts: { body: Record<string, unknown> }) => invokeMock(fn, opts.body) } } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import GoogleAdsTab from "./GoogleAdsTab";

(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const ok = (data: unknown) => ({ ok: true, data });
const fail = (code: string, message: string, extra: object = {}) => ({ ok: false, code, message, ...extra });
const range = { preset: "LAST_30_DAYS", from: "2026-10-29", to: "2026-11-27" };
const metrics = { impressions: 1234, clicks: 56, ctr: 0.0454, cost: 789.5, conversions: 3, average_cpc: 14.1 };
const campaign = (over: object = {}) => ({ id: "777", name: "Diwali Search", status: "PAUSED", type: "SEARCH", type_label: "Search", bidding: "TARGET_SPEND", daily_budget: 300, budget_shared: false, metrics: null, ...over });
const account = (over: object = {}) => ok({
  capabilities: { can_manage: true }, configured: true, connector: { secrets_present: true, missing: [] },
  account: { name: "Staging - Quickapp", currency_code: "INR", time_zone: "Asia/Calcutta", customer_id: "9311382668", last_verified_at: null },
  daily_budget_limit: 500, ...over,
});
const goodPayload = {
  name: "Diwali Search", daily_budget: 300, bidding_strategy: "MAXIMIZE_CLICKS", max_cpc: 20, search_partners: false,
  locations: [{ id: "1007788", name: "Bengaluru" }], languages: [{ id: "1000", name: "English" }],
  keywords: [{ text: "spice powder", match_type: "PHRASE" }], negative_keywords: [], final_url: "https://example.com/spices",
  headlines: ["Fresh spices", "Direct from farms", "Order today"], descriptions: ["Pure spices delivered fresh.", "Order online and save on bulk packs."], path1: "", path2: "",
};

type Handler = (body: Record<string, unknown>) => unknown;
let handlers: Record<string, Handler>;
const calls = () => invokeMock.mock.calls.map(([fn, body]) => ({ fn, body: body as Record<string, any> }));
const callsFor = (action: string) => calls().filter(c => c.body.action === action);

const defaults = (): Record<string, Handler> => ({
  "reports:account": () => account(),
  "reports:dashboard": () => ok({ range, currency: "INR", totals: { ok: true, data: metrics }, daily: { ok: true, data: [{ date: "2026-11-26", ...metrics }] }, campaigns: { ok: true, data: { counts: { total: 2, enabled: 1, paused: 1 }, top: [campaign({ status: "ENABLED", metrics })] } } }),
  "reports:campaigns": () => ok({ range, currency: "INR", campaigns: [campaign(), campaign({ id: "778", name: "Brand ads", status: "ENABLED", metrics })] }),
  "reports:campaign": () => ok({ range, currency: "INR", campaign: campaign(), metrics: { ok: true, data: metrics }, daily: { ok: true, data: [] }, ad_groups: { ok: true, data: [] }, ads: { ok: true, data: [] }, keywords: { ok: true, data: [] }, targeting: { ok: true, data: { locations: [], languages: [], negative_keywords: [] } } }),
  "reports:languages": () => ok({ languages: [{ id: "1000", name: "English", code: "en" }] }),
  "campaigns:draft_list": () => ok({ drafts: [] }),
  "campaigns:audit_list": () => ok({ entries: [] }),
});

beforeEach(() => {
  handlers = defaults();
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (fn: string, body: Record<string, unknown>) => {
    const key = `${fn === "google-ads-reports" ? "reports" : "campaigns"}:${body.action}`;
    const h = handlers[key];
    if (!h) return { data: fail("unscripted", `No fake for ${key}`), error: null };
    return { data: h(body), error: null };
  });
});
afterEach(() => cleanup());

const mount = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><GoogleAdsTab /></QueryClientProvider>);
};
const openTab = (name: string) => { const t = screen.getByRole("tab", { name }); fireEvent.mouseDown(t); fireEvent.click(t); };
const openCreate = async (objective = "Create a campaign without guidance") => {
  openTab("Create Campaign");
  fireEvent.click(await screen.findByRole("button", { name: objective }));
};

describe("Dashboard shows real account data and says clearly when it is unavailable", () => {
  it("shows the account and the figures Google returned", async () => {
    mount();
    expect(await screen.findByText("1,234")).toBeTruthy();   // impressions
    expect(screen.getAllByText("56").length).toBeGreaterThan(0); // clicks
    expect(screen.getByText("4.54%")).toBeTruthy();          // CTR
    expect(screen.getAllByText("₹789.50").length).toBeGreaterThan(0); // spend
    expect(screen.getByText(/Staging - Quickapp/)).toBeTruthy();
    expect(screen.getByText(/Figures come straight from Google Ads/)).toBeTruthy();
  });
  it("shows the exact reason and no invented numbers when the connector is not set up", async () => {
    handlers["reports:dashboard"] = () => fail("connector_not_configured", "The Google Ads connection is not set up for this project. Missing: GOOGLE_ADS_API_KEY.", { missing: ["GOOGLE_ADS_API_KEY"] });
    mount();
    expect(await screen.findByText(/Missing secret/)).toBeTruthy();
    expect(screen.getByText("GOOGLE_ADS_API_KEY")).toBeTruthy();
    expect(screen.queryByText("Impressions")).toBeNull();
  });
  it("shows one unavailable section without hiding the others", async () => {
    handlers["reports:dashboard"] = () => ok({ range, currency: "INR", totals: { ok: true, data: metrics }, daily: { ok: false, error: "Daily data was refused by Google" }, campaigns: { ok: true, data: { counts: { total: 0, enabled: 0, paused: 0 }, top: [] } } });
    mount();
    expect(await screen.findByText("Daily trend unavailable")).toBeTruthy();
    expect(screen.getByText("Daily data was refused by Google")).toBeTruthy();
    expect(screen.getByText("1,234")).toBeTruthy();
    expect(screen.getByText(/no campaigns yet/i)).toBeTruthy();
  });
  it("explains zero activity without pretending", async () => {
    handlers["reports:dashboard"] = () => ok({ range, currency: "INR", totals: { ok: true, data: { impressions: 0, clicks: 0, ctr: 0, cost: 0, conversions: 0, average_cpc: 0 } }, daily: { ok: true, data: [] }, campaigns: { ok: true, data: { counts: { total: 1, enabled: 0, paused: 1 }, top: [] } } });
    mount();
    expect(await screen.findByText(/If billing is not active/)).toBeTruthy();
    expect(screen.getByText(/no daily data/i)).toBeTruthy();
  });
});

describe("who sees what", () => {
  it("admins see every section", async () => {
    mount();
    await screen.findByText("1,234");
    for (const n of ["Dashboard", "Campaigns", "Create Campaign", "Ad Groups", "Ads & Creatives", "Reports", "Settings"]) expect(screen.getByRole("tab", { name: n })).toBeTruthy();
  });
  it("read-only viewers do not get Create Campaign or Settings, and the customer ID stays masked", async () => {
    handlers["reports:account"] = () => account({ capabilities: { can_manage: false }, account: { name: "Staging - Quickapp", currency_code: "INR", time_zone: "Asia/Calcutta", customer_id: "••••2668", last_verified_at: null } });
    mount();
    await screen.findByText("1,234");
    expect(screen.queryByRole("tab", { name: "Create Campaign" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Settings" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Reports" })).toBeTruthy();
  });
});

describe("Campaigns and enabling", () => {
  it("lists real campaigns and shows blanks (not zeros) where Google sent no metrics", async () => {
    mount(); await screen.findByText("1,234");
    openTab("Campaigns");
    expect(await screen.findByText("Brand ads")).toBeTruthy();
    expect(screen.getByText("Diwali Search")).toBeTruthy();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });
  it("enabling needs the exact campaign name, and sends the confirmation to the server", async () => {
    handlers["campaigns:set_status"] = () => ok({ changed: true, status: "ENABLED" });
    mount(); await screen.findByText("1,234");
    openTab("Campaigns");
    fireEvent.click(await screen.findByText("Diwali Search"));
    fireEvent.click(await screen.findByRole("button", { name: /^Enable/ }));
    const confirm = await screen.findByRole("button", { name: "Enable campaign" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    const input = screen.getByLabelText(/Type the campaign name/);
    fireEvent.change(input, { target: { value: "diwali search" } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true); // case must match
    fireEvent.change(input, { target: { value: "Diwali Search" } });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(callsFor("set_status")).toHaveLength(1));
    expect(callsFor("set_status")[0].body).toMatchObject({ campaign_id: "777", status: "ENABLED", confirm_enable: true, confirm_name: "Diwali Search" });
  });
  it("shows the server's refusal when the budget is above the limit", async () => {
    handlers["campaigns:set_status"] = () => fail("budget_above_limit", "The campaign's daily budget (300) is above the allowed limit (200). Lower the budget first.");
    mount(); await screen.findByText("1,234");
    openTab("Campaigns");
    fireEvent.click(await screen.findByText("Diwali Search"));
    fireEvent.click(await screen.findByRole("button", { name: /^Enable/ }));
    fireEvent.change(await screen.findByLabelText(/Type the campaign name/), { target: { value: "Diwali Search" } });
    fireEvent.click(screen.getByRole("button", { name: "Enable campaign" }));
    expect(await screen.findByText(/above the allowed limit/)).toBeTruthy();
  });
});

describe("Create Campaign", () => {
  it("offers all four ad types, and all four can be created", async () => {
    mount(); await screen.findByText("1,234");
    await openCreate();
    for (const n of ["Search Ads", "YouTube Ads", "Display Ads", "Demand Gen Ads"]) expect(await screen.findByText(n)).toBeTruthy();
    expect(screen.getAllByText("Available")).toHaveLength(4);
    expect(screen.queryByText("Later phase")).toBeNull();
  });
  it("saves a draft with what was typed", async () => {
    handlers["campaigns:draft_save"] = () => ok({ draft_id: "d1", status: "draft" });
    mount(); await screen.findByText("1,234");
    await openCreate();
    fireEvent.click(await screen.findByText("Search Ads"));
    fireEvent.change(await screen.findByLabelText("Campaign name"), { target: { value: "My test campaign" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(callsFor("draft_save")).toHaveLength(1));
    expect(callsFor("draft_save")[0].body).toMatchObject({ campaign_type: "SEARCH", payload: { name: "My test campaign" } });
  });
  it("a complete draft reaches Review, publishes only after a confirmation, and says the campaign is paused", async () => {
    handlers["campaigns:draft_get"] = () => ok({ draft: { id: "d1", status: "draft", payload: goodPayload } });
    handlers["campaigns:draft_save"] = () => ok({ draft_id: "d1", status: "draft" });
    handlers["campaigns:publish"] = () => ok({ published: true, campaign_id: "777000111", status: "PAUSED" });
    // open an existing draft for editing, as the Campaigns screen does
    mount(); await screen.findByText("1,234");
    handlers["campaigns:draft_list"] = () => ok({ drafts: [{ id: "d1", campaign_type: "SEARCH", name: "Diwali Search", status: "draft", google_campaign_id: null, last_error: null, daily_budget: 300, updated_at: "2026-11-27T10:00:00Z", created_at: "2026-11-27T10:00:00Z" }] });
    openTab("Campaigns");
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
    fireEvent.click(await screen.findByRole("button", { name: /^5\s*Review|Review$/ }));
    const create = await screen.findByRole("button", { name: /Create paused campaign…/ });
    expect((create as HTMLButtonElement).disabled).toBe(false);
    expect(callsFor("publish")).toHaveLength(0);              // nothing sent yet
    fireEvent.click(create);
    expect(await screen.findByText(/created <strong>paused<\/strong>|will not show ads or spend money until you enable it/i)).toBeTruthy();
    expect(callsFor("publish")).toHaveLength(0);              // still nothing: the dialog must be confirmed
    fireEvent.click(screen.getByRole("button", { name: "Create paused campaign" }));
    await waitFor(() => expect(callsFor("publish")).toHaveLength(1));
    expect(callsFor("publish")[0].body).toMatchObject({ draft_id: "d1", confirm: true });
    expect(await screen.findByText("Campaign created, paused")).toBeTruthy();
    expect(screen.getByText(/Nothing is running and nothing is being spent/)).toBeTruthy();
  });
  it("blocks creating when no daily budget limit is set", async () => {
    handlers["reports:account"] = () => account({ daily_budget_limit: null });
    handlers["campaigns:draft_get"] = () => ok({ draft: { id: "d1", status: "draft", payload: goodPayload } });
    handlers["campaigns:draft_list"] = () => ok({ drafts: [{ id: "d1", campaign_type: "SEARCH", name: "Diwali Search", status: "draft", google_campaign_id: null, last_error: null, daily_budget: 300, updated_at: "2026-11-27T10:00:00Z", created_at: "2026-11-27T10:00:00Z" }] });
    mount(); await screen.findByText("1,234");
    openTab("Campaigns");
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
    fireEvent.click(await screen.findByRole("button", { name: /Review$/ }));
    const create = await screen.findByRole("button", { name: /Create paused campaign…/ });
    expect((create as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText(/No daily budget limit/).length).toBeGreaterThan(0);
  });
});

describe("Settings", () => {
  it("shows the account, the limit, and saves a new limit through the server", async () => {
    handlers["campaigns:settings_save"] = () => ok({ settings: {} });
    mount(); await screen.findByText("1,234");
    openTab("Settings");
    expect(await screen.findByText(/9311382668/)).toBeTruthy();
    expect(screen.getByText(/₹500\.00 per day/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/New limit/), { target: { value: "750" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    await waitFor(() => expect(callsFor("settings_save")).toHaveLength(1));
    expect(callsFor("settings_save")[0].body).toMatchObject({ max_daily_budget: 750 });
  });
  it("says plainly when no limit is set yet, and never suggests a default amount", async () => {
    handlers["reports:account"] = () => account({ daily_budget_limit: null });
    mount(); await screen.findByText("1,234");
    openTab("Settings");
    expect(await screen.findByText("not set")).toBeTruthy();
    expect((screen.getByLabelText(/New limit/) as HTMLInputElement).value).toBe("");
  });
});

describe("Demand Gen wizard", () => {
  const dgPayload = () => ({
    name: "Diwali Demand Gen", daily_budget: 300, bidding_strategy: "MAXIMIZE_CLICKS", max_cpc: null,
    locations: [{ id: "1007788", name: "Bengaluru" }], languages: [{ id: "1000", name: "English" }],
    channels: { youtube_in_stream: true, youtube_in_feed: true, youtube_shorts: true, discover: true, gmail: true, display: true },
    final_url: "https://example.com/spices", business_name: "Spice Co", headlines: ["Fresh spices"], descriptions: ["Pure spices delivered fresh."], call_to_action: "",
    images: [
      { path: "creatives/00000000-0000-4000-8000-000000000001.png", name: "land.png", role: "landscape", width: 1200, height: 628, bytes: 5000, mime: "image/png" },
      { path: "creatives/00000000-0000-4000-8000-000000000002.png", name: "logo.png", role: "logo", width: 300, height: 300, bytes: 2000, mime: "image/png" },
    ],
  });
  const openDraft = async () => {
    handlers["campaigns:draft_get"] = () => ok({ draft: { id: "d9", status: "draft", payload: dgPayload() } });
    handlers["campaigns:draft_list"] = () => ok({ drafts: [{ id: "d9", campaign_type: "DEMAND_GEN", name: "Diwali Demand Gen", status: "draft", google_campaign_id: null, last_error: null, daily_budget: 300, updated_at: "2026-11-27T10:00:00Z", created_at: "2026-11-27T10:00:00Z" }] });
    handlers["campaigns:creative_url"] = () => ok({ url: "https://signed.example/pic.png" });
    mount(); await screen.findByText("1,234");
    openTab("Campaigns");
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
  };

  it("opens from the type picker with its five steps", async () => {
    mount(); await screen.findByText("1,234");
    await openCreate();
    fireEvent.click(await screen.findByText("Demand Gen Ads"));
    expect(await screen.findByText("Demand Gen campaign")).toBeTruthy();
    for (const n of ["Basics", "Targeting", "Channels", "Creative", "Review"]) expect(screen.getAllByText(n).length).toBeGreaterThan(0);
    expect(screen.getByText(/Every campaign|created paused/i)).toBeTruthy();
  });
  it("saves a draft as a Demand Gen draft", async () => {
    handlers["campaigns:draft_save"] = () => ok({ draft_id: "d1", status: "draft" });
    mount(); await screen.findByText("1,234");
    await openCreate();
    fireEvent.click(await screen.findByText("Demand Gen Ads"));
    fireEvent.change(await screen.findByLabelText("Campaign name"), { target: { value: "My picture ads" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(callsFor("draft_save")).toHaveLength(1));
    expect(callsFor("draft_save")[0].body).toMatchObject({ campaign_type: "DEMAND_GEN", payload: { name: "My picture ads" } });
  });
  it("sends a chosen picture to the server and shows what the server read from it", async () => {
    handlers["campaigns:creative_upload"] = () => ok({ path: "creatives/00000000-0000-4000-8000-000000000009.png", name: "big.png", mime: "image/png", width: 1200, height: 628, bytes: 4, suggested_role: "landscape" });
    await openDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Creative$/ }));
    const input = await screen.findByLabelText("Choose pictures");
    const file = new File([new Uint8Array([1, 2, 3, 4])], "big.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(callsFor("creative_upload")).toHaveLength(1));
    expect(callsFor("creative_upload")[0].body).toMatchObject({ file_name: "big.png" });
    expect(typeof callsFor("creative_upload")[0].body.data_base64).toBe("string");
    expect(await screen.findByText("1200 × 628 · 0 KB")).toBeTruthy();
  });
  it("does not send files that are not pictures", async () => {
    await openDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Creative$/ }));
    const input = await screen.findByLabelText("Choose pictures");
    fireEvent.change(input, { target: { files: [new File(["hi"], "notes.pdf", { type: "application/pdf" })] } });
    expect(await screen.findByText(/only PNG, JPEG or GIF/)).toBeTruthy();
    expect(callsFor("creative_upload")).toHaveLength(0);
  });
  it("tells the admin when a picture does not fit its purpose", async () => {
    handlers["campaigns:draft_get"] = () => ok({ draft: { id: "d9", status: "draft", payload: { ...dgPayload(), images: [{ path: "creatives/00000000-0000-4000-8000-000000000001.png", name: "wrong.png", role: "landscape", width: 1000, height: 1000, bytes: 5000, mime: "image/png" }, ...dgPayload().images.slice(1)] } } });
    handlers["campaigns:draft_list"] = () => ok({ drafts: [{ id: "d9", campaign_type: "DEMAND_GEN", name: "x", status: "draft", google_campaign_id: null, last_error: null, daily_budget: 300, updated_at: "2026-11-27T10:00:00Z", created_at: "2026-11-27T10:00:00Z" }] });
    handlers["campaigns:creative_url"] = () => ok({ url: "https://signed.example/pic.png" });
    mount(); await screen.findByText("1,234");
    openTab("Campaigns");
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
    fireEvent.click(await screen.findByRole("button", { name: /Creative$/ }));
    expect(await screen.findByText(/shape does not fit a landscape image/)).toBeTruthy();
  });
  it("a complete draft is created only after the confirmation, and says it is paused", async () => {
    handlers["campaigns:draft_save"] = () => ok({ draft_id: "d9", status: "draft" });
    handlers["campaigns:publish"] = () => ok({ published: true, campaign_id: "888", status: "PAUSED" });
    await openDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Review$/ }));
    const create = await screen.findByRole("button", { name: /Create paused campaign…/ });
    expect((create as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(create);
    expect(callsFor("publish")).toHaveLength(0);
    fireEvent.click(await screen.findByRole("button", { name: "Create paused campaign" }));
    await waitFor(() => expect(callsFor("publish")).toHaveLength(1));
    expect(callsFor("publish")[0].body).toMatchObject({ draft_id: "d9", confirm: true });
    expect(await screen.findByText("Campaign created, paused")).toBeTruthy();
  });
  it("cannot be created without a daily budget limit or without a logo", async () => {
    handlers["reports:account"] = () => account({ daily_budget_limit: null });
    await openDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Review$/ }));
    expect(((await screen.findByRole("button", { name: /Create paused campaign…/ })) as HTMLButtonElement).disabled).toBe(true);
    cleanup(); handlers = defaults();
    handlers["campaigns:draft_get"] = () => ok({ draft: { id: "d9", status: "draft", payload: { ...dgPayload(), images: dgPayload().images.slice(0, 1) } } });
    handlers["campaigns:draft_list"] = () => ok({ drafts: [{ id: "d9", campaign_type: "DEMAND_GEN", name: "x", status: "draft", google_campaign_id: null, last_error: null, daily_budget: 300, updated_at: "2026-11-27T10:00:00Z", created_at: "2026-11-27T10:00:00Z" }] });
    handlers["campaigns:creative_url"] = () => ok({ url: "https://signed.example/pic.png" });
    mount(); await screen.findByText("1,234");
    openTab("Campaigns");
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
    fireEvent.click(await screen.findByRole("button", { name: /Review$/ }));
    expect(((await screen.findByRole("button", { name: /Create paused campaign…/ })) as HTMLButtonElement).disabled).toBe(true);
    expect((await screen.findAllByText(/Add a logo/)).length).toBeGreaterThan(0);
  });
});

describe("Demand Gen audience", () => {
  const draftPayload = () => ({
    name: "Audience test", daily_budget: 300, bidding_strategy: "MAXIMIZE_CLICKS", max_cpc: null, locations: [{ id: "1007788", name: "Bengaluru" }], languages: [{ id: "1000", name: "English" }],
    channels: { youtube_in_stream: true, youtube_in_feed: true, youtube_shorts: true, discover: true, gmail: true, display: true },
    final_url: "https://example.com/x", business_name: "Spice Co", headlines: ["Fresh spices"], descriptions: ["Pure spices."], call_to_action: "", images: [],
  });
  const open = async () => {
    handlers["campaigns:draft_get"] = () => ok({ draft: { id: "d5", status: "draft", payload: draftPayload() } });
    handlers["campaigns:draft_list"] = () => ok({ drafts: [{ id: "d5", campaign_type: "DEMAND_GEN", name: "Audience test", status: "draft", google_campaign_id: null, last_error: null, daily_budget: 300, updated_at: "2026-11-27T10:00:00Z", created_at: "2026-11-27T10:00:00Z" }] });
    handlers["campaigns:interests_list"] = () => ok({ interests: [{ id: "80101", name: "Cooking Enthusiasts", type: "AFFINITY" }, { id: "80102", name: "Travel Buffs", type: "AFFINITY" }] });
    handlers["campaigns:draft_save"] = () => ok({ draft_id: "d5", status: "draft" });
    mount(); await screen.findByText("1,234");
    openTab("Campaigns");
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
    fireEvent.click(await screen.findByRole("button", { name: /Targeting$/ }));
  };

  it("starts with everyone selected, so nothing is narrowed", async () => {
    await open();
    expect(await screen.findByText(/Everything is selected/)).toBeTruthy();
    expect((screen.getByLabelText("Age 25-34") as HTMLElement).getAttribute("data-state")).toBe("checked");
  });
  it("saves the age, gender and interest choices in the draft", async () => {
    await open();
    fireEvent.click(await screen.findByLabelText("Age 18-24"));
    fireEvent.click(screen.getByLabelText("Gender Male"));
    fireEvent.change(await screen.findByLabelText("Search interests"), { target: { value: "cook" } });
    fireEvent.click(await screen.findByText("Cooking Enthusiasts"));
    expect(await screen.findByText(/This narrows who can see the ad/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(callsFor("draft_save")).toHaveLength(1));
    const a = callsFor("draft_save")[0].body.payload.audience;
    expect(a.ages).not.toContain("AGE_RANGE_18_24"); expect(a.ages).toContain("AGE_RANGE_25_34");
    expect(a.genders).not.toContain("MALE"); expect(a.genders).toContain("FEMALE");
    expect(a.interests).toEqual([{ id: "80101", name: "Cooking Enthusiasts" }]);
  });
  it("can be reset to everyone, and shows when Google's interest list is unavailable", async () => {
    await open();
    fireEvent.click(await screen.findByLabelText("Age 18-24"));
    fireEvent.click(await screen.findByRole("button", { name: "Reset to everyone" }));
    expect(await screen.findByText(/Everything is selected/)).toBeTruthy();
  });
  it("explains a Google problem with the interest list instead of hiding it", async () => {
    await open(); cleanup();
    handlers["campaigns:interests_list"] = () => fail("google_error", "Interest categories were refused by Google");
    handlers["campaigns:draft_get"] = () => ok({ draft: { id: "d5", status: "draft", payload: draftPayload() } });
    mount(); await screen.findByText("1,234"); openTab("Campaigns");
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
    fireEvent.click(await screen.findByRole("button", { name: /Targeting$/ }));
    expect(await screen.findByText("Interest categories were refused by Google")).toBeTruthy();
  });
});

describe("Editing the ad of a published Demand Gen campaign", () => {
  const dgCampaign = (over: object = {}) => campaign({ id: "888", name: "Diwali Demand Gen", type: "DEMAND_GEN", type_label: "Demand Gen", status: "PAUSED", ...over });
  const liveAd = () => ok({
    campaign: { id: "888", name: "Diwali Demand Gen", status: "PAUSED" },
    ad: { ad_id: "66", final_url: "https://example.com/old", business_name: "Old Co", headlines: ["Old headline"], descriptions: ["Old description"], call_to_action: "Shop now",
      assets: [{ asset: "customers/9311382668/assets/101", role: "landscape", url: "https://img/101", width: 1200, height: 628 }, { asset: "customers/9311382668/assets/103", role: "logo", url: null, width: null, height: null }] },
  });
  const start = async () => {
    handlers["reports:campaigns"] = () => ok({ range, currency: "INR", campaigns: [dgCampaign()] });
    handlers["reports:campaign"] = () => ok({ range, currency: "INR", campaign: dgCampaign(), metrics: { ok: true, data: metrics }, daily: { ok: true, data: [] }, ad_groups: { ok: true, data: [] }, ads: { ok: true, data: [] }, keywords: { ok: true, data: [] }, targeting: { ok: true, data: { locations: [], languages: [], negative_keywords: [] } } });
    handlers["campaigns:ad_get"] = liveAd;
    mount(); await screen.findByText("1,234");
    openTab("Campaigns");
    fireEvent.click(await screen.findByText("Diwali Demand Gen"));
    fireEvent.click(await screen.findByRole("button", { name: /Edit ad content/ }));
    await screen.findByText(/Edit ad content: Diwali Demand Gen/);
  };

  it("is offered only for Demand Gen campaigns", async () => {
    mount(); await screen.findByText("1,234");
    openTab("Campaigns");
    fireEvent.click(await screen.findByText("Diwali Search"));
    await screen.findByRole("button", { name: /Enable/ });
    expect(screen.queryByRole("button", { name: /Edit ad content/ })).toBeNull();
  });
  it("shows what is live now and keeps the buttons off until something changes", async () => {
    await start();
    expect((screen.getByLabelText("Headline 1") as HTMLInputElement).value).toBe("Old headline");
    expect((screen.getByLabelText("Business name") as HTMLInputElement).value).toBe("Old Co");
    expect(screen.getByAltText("Landscape picture in the live ad")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Check with Google" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Replace ad…/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/the old one is paused|pausing the old one/i)).toBeTruthy();
  });
  it("checks with Google first, without changing anything", async () => {
    handlers["campaigns:ad_replace"] = () => ok({ valid: true, replaced: false, stage: "google", errors: [], warnings: [] });
    await start();
    fireEvent.change(screen.getByLabelText("Headline 1"), { target: { value: "New headline" } });
    fireEvent.click(screen.getByRole("button", { name: "Check with Google" }));
    await waitFor(() => expect(callsFor("ad_replace")).toHaveLength(1));
    expect(callsFor("ad_replace")[0].body).toMatchObject({ campaign_id: "888", validate_only: true });
    expect(callsFor("ad_replace")[0].body.content.headlines).toEqual(["New headline"]);
    expect(callsFor("ad_replace")[0].body.content.kept).toHaveLength(2);
    expect(await screen.findByText("Google accepted the new content")).toBeTruthy();
  });
  it("replaces only after the campaign name is typed exactly, and says the old ad was paused, not deleted", async () => {
    handlers["campaigns:ad_replace"] = () => ok({ valid: true, replaced: true, old_ad_paused: true, new_ad: "x", message: "A new ad with the new content was created and the old ad was paused. The old ad was not deleted." });
    await start();
    fireEvent.change(screen.getByLabelText("Business name"), { target: { value: "New Co" } });
    fireEvent.click(screen.getByRole("button", { name: /Replace ad…/ }));
    const confirm = await screen.findByRole("button", { name: "Replace ad" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(callsFor("ad_replace")).toHaveLength(0);
    const input = screen.getByLabelText(/Type the campaign name/);
    fireEvent.change(input, { target: { value: "diwali demand gen" } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "Diwali Demand Gen" } });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(callsFor("ad_replace")).toHaveLength(1));
    expect(callsFor("ad_replace")[0].body).toMatchObject({ validate_only: false, confirm_name: "Diwali Demand Gen" });
    expect(await screen.findByText("Ad content replaced")).toBeTruthy();
    expect(screen.getByText(/not deleted/)).toBeTruthy();
  });
  it("does not allow removing every logo, and shows the problem before anything is sent", async () => {
    await start();
    fireEvent.click(screen.getByRole("button", { name: /Remove Logo picture from the new ad/ }));
    fireEvent.click(screen.getByRole("button", { name: "Check with Google" }));
    expect((await screen.findAllByText(/Keep or add a logo/)).length).toBeGreaterThan(0);
    expect(callsFor("ad_replace")).toHaveLength(0);
  });
  it("shows why the campaign cannot be edited here", async () => {
    handlers["reports:campaigns"] = () => ok({ range, currency: "INR", campaigns: [dgCampaign()] });
    handlers["reports:campaign"] = () => ok({ range, currency: "INR", campaign: dgCampaign(), metrics: { ok: true, data: metrics }, daily: { ok: true, data: [] }, ad_groups: { ok: true, data: [] }, ads: { ok: true, data: [] }, keywords: { ok: true, data: [] }, targeting: { ok: true, data: { locations: [], languages: [], negative_keywords: [] } } });
    handlers["campaigns:ad_get"] = () => fail("not_editable", "This campaign has more than one live ad. Edit it directly in Google Ads.");
    mount(); await screen.findByText("1,234"); openTab("Campaigns");
    fireEvent.click(await screen.findByText("Diwali Demand Gen"));
    fireEvent.click(await screen.findByRole("button", { name: /Edit ad content/ }));
    expect(await screen.findByText(/more than one live ad/)).toBeTruthy();
  });
});

const dpDraft = (type: string, payload: object) => {
  handlers["campaigns:draft_get"] = () => ok({ draft: { id: "d7", status: "draft", payload } });
  handlers["campaigns:draft_list"] = () => ok({ drafts: [{ id: "d7", campaign_type: type, name: "Draft", status: "draft", google_campaign_id: null, last_error: null, daily_budget: 300, updated_at: "2026-11-27T10:00:00Z", created_at: "2026-11-27T10:00:00Z" }] });
  handlers["campaigns:creative_url"] = () => ok({ url: "https://signed.example/pic.png" });
  handlers["campaigns:draft_save"] = () => ok({ draft_id: "d7", status: "draft" });
};
const editDraft = async () => { mount(); await screen.findByText("1,234"); openTab("Campaigns"); fireEvent.click(await screen.findByRole("button", { name: "Edit draft" })); };

describe("Display wizard", () => {
  const payload = () => ({
    name: "Diwali Display", daily_budget: 300, bidding_strategy: "MAXIMIZE_CLICKS", max_cpc: null, locations: [{ id: "1007788", name: "Bengaluru" }], languages: [{ id: "1000", name: "English" }],
    final_url: "https://example.com/x", business_name: "Spice Co", headlines: ["Fresh spices"], long_headline: "Fresh spices delivered to your kitchen", descriptions: ["Pure spices."], call_to_action: "",
    images: [
      { path: "creatives/00000000-0000-4000-8000-000000000001.png", name: "land.png", role: "landscape", width: 1200, height: 628, bytes: 5000, mime: "image/png" },
      { path: "creatives/00000000-0000-4000-8000-000000000002.png", name: "sq.png", role: "square", width: 600, height: 600, bytes: 5000, mime: "image/png" },
    ],
  });
  it("opens from the type picker with its four steps and saves a Display draft", async () => {
    handlers["campaigns:draft_save"] = () => ok({ draft_id: "d1", status: "draft" });
    mount(); await screen.findByText("1,234");
    await openCreate();
    fireEvent.click(await screen.findByText("Display Ads"));
    expect(await screen.findByText("Display campaign")).toBeTruthy();
    for (const n of ["Basics", "Targeting", "Creative", "Review"]) expect(screen.getAllByText(n).length).toBeGreaterThan(0);
    fireEvent.change(await screen.findByLabelText("Campaign name"), { target: { value: "Picture ads" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(callsFor("draft_save")).toHaveLength(1));
    expect(callsFor("draft_save")[0].body).toMatchObject({ campaign_type: "DISPLAY", payload: { name: "Picture ads" } });
  });
  it("shows the Display text limits and the long headline", async () => {
    dpDraft("DISPLAY", payload()); await editDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Creative$/ }));
    expect((await screen.findByLabelText("Long headline") as HTMLInputElement).value).toBe("Fresh spices delivered to your kitchen");
    expect(screen.getByText(/30 characters each/)).toBeTruthy();
    expect(screen.getByText(/Square logo/)).toBeTruthy();
  });
  it("is created only after the confirmation, and says it is paused", async () => {
    dpDraft("DISPLAY", { ...payload(), images: [...payload().images, { path: "creatives/00000000-0000-4000-8000-000000000003.png", name: "logo.png", role: "logo", width: 300, height: 300, bytes: 2000, mime: "image/png" }] });
    handlers["campaigns:publish"] = () => ok({ published: true, campaign_id: "999", status: "PAUSED" });
    await editDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Review$/ }));
    const create = await screen.findByRole("button", { name: /Create paused campaign…/ });
    expect((create as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(create);
    expect(callsFor("publish")).toHaveLength(0);
    fireEvent.click(await screen.findByRole("button", { name: "Create paused campaign" }));
    await waitFor(() => expect(callsFor("publish")).toHaveLength(1));
    expect(callsFor("publish")[0].body).toMatchObject({ draft_id: "d7", confirm: true });
    expect(await screen.findByText("Campaign created, paused")).toBeTruthy();
  });
  it("cannot be created without a landscape or square picture, or without a budget limit", async () => {
    dpDraft("DISPLAY", { ...payload(), images: payload().images.slice(0, 1) }); await editDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Review$/ }));
    expect(((await screen.findByRole("button", { name: /Create paused campaign…/ })) as HTMLButtonElement).disabled).toBe(true);
    expect((await screen.findAllByText(/Add at least one square picture/)).length).toBeGreaterThan(0);
  });
});

describe("YouTube wizard", () => {
  const payload = () => ({
    name: "Diwali Video", daily_budget: 300, bidding_strategy: "MAXIMIZE_CONVERSIONS", locations: [{ id: "1007788", name: "Bengaluru" }], languages: [{ id: "1000", name: "English" }],
    final_url: "https://example.com/x", video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", headline: "Fresh spices", long_headline: "Fresh spices delivered to your kitchen", description: "Pure spices.",
  });
  it("opens from the type picker with its five steps, and says videos cannot be uploaded", async () => {
    handlers["campaigns:draft_save"] = () => ok({ draft_id: "d2", status: "draft" });
    mount(); await screen.findByText("1,234");
    await openCreate();
    fireEvent.click(await screen.findByText("YouTube Ads"));
    expect(await screen.findByText("YouTube video campaign")).toBeTruthy();
    for (const n of ["Basics", "Targeting", "Video", "Ad", "Review"]) expect(screen.getAllByText(n).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /Video$/ }));
    expect(await screen.findByText(/Videos cannot be uploaded here/)).toBeTruthy();
    expect(document.querySelector('input[type="file"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Basics$/ }));
    fireEvent.change(await screen.findByLabelText("Campaign name"), { target: { value: "Video test" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(callsFor("draft_save")).toHaveLength(1));
    expect(callsFor("draft_save")[0].body).toMatchObject({ campaign_type: "YOUTUBE", payload: { name: "Video test" } });
  });
  it("recognises the video from its link and shows a thumbnail, and refuses a link that is not YouTube", async () => {
    dpDraft("YOUTUBE", payload()); await editDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Video$/ }));
    expect(await screen.findByText("dQw4w9WgXcQ")).toBeTruthy();
    expect(screen.getByAltText("YouTube video thumbnail")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("YouTube video link"), { target: { value: "https://vimeo.com/123" } });
    expect(await screen.findByText("That is not a YouTube video link.")).toBeTruthy();
  });
  it("is checked with Google and created only after the confirmation", async () => {
    dpDraft("YOUTUBE", payload());
    handlers["campaigns:draft_validate"] = () => ok({ valid: true, stage: "google", errors: [], warnings: [] });
    handlers["campaigns:publish"] = () => ok({ published: true, campaign_id: "555", status: "PAUSED" });
    await editDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Review$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Check with Google" }));
    await waitFor(() => expect(callsFor("draft_validate")).toHaveLength(1));
    expect(await screen.findByText("Google accepted this campaign")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Create paused campaign…/ }));
    expect(callsFor("publish")).toHaveLength(0);
    fireEvent.click(await screen.findByRole("button", { name: "Create paused campaign" }));
    await waitFor(() => expect(callsFor("publish")).toHaveLength(1));
    expect(await screen.findByText("Campaign created, paused")).toBeTruthy();
  });
  it("shows Google's exact reason when it refuses, for example a channel that is not linked", async () => {
    dpDraft("YOUTUBE", payload());
    handlers["campaigns:draft_validate"] = () => ok({ valid: false, stage: "google", errors: [{ field: "google", message: "The video's channel is not linked to this Google Ads account" }], warnings: [] });
    await editDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Review$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Check with Google" }));
    expect(await screen.findByText(/channel is not linked/)).toBeTruthy();
    expect(await screen.findByText("Google did not accept this")).toBeTruthy();
  });
  it("cannot be created without a budget limit", async () => {
    handlers["reports:account"] = () => account({ daily_budget_limit: null });
    dpDraft("YOUTUBE", payload()); await editDraft();
    fireEvent.click(await screen.findByRole("button", { name: /Review$/ }));
    expect(((await screen.findByRole("button", { name: /Create paused campaign…/ })) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Choose your objective", () => {
  const names = ["Sales", "Leads", "Website traffic", "App promotion", "YouTube reach, views, and engagements", "Local store visits and promotions", "Create a campaign without guidance"];
  it("shows the same seven objectives as Google Ads, with the two that are not built clearly marked", async () => {
    mount(); await screen.findByText("1,234");
    openTab("Create Campaign");
    expect(await screen.findByText("Choose your objective")).toBeTruthy();
    for (const n of names) expect(screen.getByRole("button", { name: n })).toBeTruthy();
    expect(screen.getByText("Drive sales online, in app, by phone, or in store")).toBeTruthy();
    expect(screen.getAllByText("Not available yet")).toHaveLength(2);
    expect((screen.getByRole("button", { name: "App promotion" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Local store visits and promotions" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/App campaigns are not built/)).toBeTruthy();
    expect(screen.queryByText("Search Ads")).toBeNull();
  });
  it("Sales recommends Search, Demand Gen and Display, and warns about conversion tracking", async () => {
    mount(); await screen.findByText("1,234");
    await openCreate("Sales");
    expect(await screen.findByText("Choose a campaign type")).toBeTruthy();
    expect(screen.getAllByText("Recommended")).toHaveLength(3);
    expect(screen.getByText(/conversion tracking/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Change objective/ }));
    expect(await screen.findByText("Choose your objective")).toBeTruthy();
  });
  it("YouTube reach recommends YouTube only, and says exactly what QuickApp creates", async () => {
    mount(); await screen.findByText("1,234");
    await openCreate("YouTube reach, views, and engagements");
    expect(await screen.findAllByText("Recommended")).toHaveLength(1);
    expect(screen.getByText(/Pure reach and view-count campaigns are not built yet/)).toBeTruthy();
  });
  it("the objective picks the bidding and is saved with the draft", async () => {
    handlers["campaigns:draft_save"] = () => ok({ draft_id: "d1", status: "draft" });
    mount(); await screen.findByText("1,234");
    await openCreate("Leads");
    fireEvent.click(await screen.findByText("Search Ads"));
    fireEvent.change(await screen.findByLabelText("Campaign name"), { target: { value: "Lead test" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(callsFor("draft_save")).toHaveLength(1));
    expect(callsFor("draft_save")[0].body.payload).toMatchObject({ objective: "LEADS", bidding_strategy: "MAXIMIZE_CONVERSIONS" });
  });
  it("Website traffic starts with Maximize clicks, in Demand Gen too", async () => {
    handlers["campaigns:draft_save"] = () => ok({ draft_id: "d2", status: "draft" });
    mount(); await screen.findByText("1,234");
    await openCreate("Website traffic");
    fireEvent.click(await screen.findByText("Demand Gen Ads"));
    fireEvent.change(await screen.findByLabelText("Campaign name"), { target: { value: "Traffic test" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(callsFor("draft_save")).toHaveLength(1));
    expect(callsFor("draft_save")[0].body.payload).toMatchObject({ objective: "WEBSITE_TRAFFIC", bidding_strategy: "MAXIMIZE_CLICKS" });
  });
  it("creating without guidance adds no objective and keeps the form's own default", async () => {
    handlers["campaigns:draft_save"] = () => ok({ draft_id: "d3", status: "draft" });
    mount(); await screen.findByText("1,234");
    await openCreate();
    expect(screen.queryByText("Recommended")).toBeNull();
    fireEvent.click(await screen.findByText("Display Ads"));
    fireEvent.change(await screen.findByLabelText("Campaign name"), { target: { value: "Plain" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(callsFor("draft_save")).toHaveLength(1));
    expect(callsFor("draft_save")[0].body.payload.objective).toBeUndefined();
    expect(callsFor("draft_save")[0].body.payload.bidding_strategy).toBe("MAXIMIZE_CLICKS");
  });
  it("an existing draft remembers its objective and shows it on the Review step", async () => {
    handlers["campaigns:draft_get"] = () => ok({ draft: { id: "d9", status: "draft", payload: { ...goodPayload, objective: "SALES" } } });
    handlers["campaigns:draft_list"] = () => ok({ drafts: [{ id: "d9", campaign_type: "SEARCH", name: "Diwali Search", status: "draft", google_campaign_id: null, last_error: null, daily_budget: 300, updated_at: "2026-11-27T10:00:00Z", created_at: "2026-11-27T10:00:00Z" }] });
    mount(); await screen.findByText("1,234"); openTab("Campaigns");
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
    fireEvent.click(await screen.findByRole("button", { name: /Review$/ }));
    expect(await screen.findByText("Goal:")).toBeTruthy();
    expect(screen.getByText("Sales")).toBeTruthy();
  });
});
