import type { Deps } from "../../supabase/functions/_shared/google-ads-core";

// ── test doubles ───────────────────────────────────────────────────────────────
export function makeDb(seed: Record<string, any[]> = {}, opts: { adminIds?: string[]; adminError?: boolean } = {}) {
  const tables: Record<string, any[]> = JSON.parse(JSON.stringify(seed));
  let n = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const rpcCalls: string[] = [];
  const db: any = {
    tables, rpcCalls, storage: makeStorage(),
    auth: { getUser: async (t: string) => (t === "bad" ? { data: { user: null }, error: { message: "bad" } } : { data: { user: { id: t } }, error: null }) },
    rpc: async (name: string, args: any) => {
      rpcCalls.push(name);
      if (name === "is_system_admin") return opts.adminError ? { data: null, error: { message: "db" } } : { data: (opts.adminIds ?? []).includes(args._user_id), error: null };
      if (name === "google_ads_claim_draft_for_publish") {
        const row = (tables.google_ads_campaign_drafts ||= []).find(r => r.id === args.p_id);
        const old = row && row.status === "publishing" && Date.now() - new Date(row.updated_at).getTime() > 5 * 60_000;
        if (!row || !(["draft", "validated", "failed"].includes(row.status) || old)) return { data: [], error: null };
        row.status = "publishing"; row.updated_by = args.p_user; row.updated_at = new Date().toISOString();
        return { data: [{ ...row }], error: null };
      }
      return { data: null, error: { message: "unknown rpc" } };
    },
    from(name: string) {
      const t = (tables[name] ||= []);
      const q: any = { mode: "select", filters: [] as ((r: any) => boolean)[], limit: null, order: null, payload: null, opt: null };
      const run = async (kind: "many" | "maybe" | "single") => {
        let rows = t.filter(r => q.filters.every((f: any) => f(r)));
        if (q.mode === "insert") {
          const items = (Array.isArray(q.payload) ? q.payload : [q.payload]).map((p: any) => ({
            id: uuid(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
            ...(name === "google_ads_campaign_drafts" ? { status: "draft", idempotency_key: uuid() } : {}), ...p,
          }));
          t.push(...items); rows = items;
        } else if (q.mode === "update") {
          rows.forEach(r => Object.assign(r, q.payload, { updated_at: new Date().toISOString() }));
        } else if (q.mode === "upsert") {
          const key = q.opt?.onConflict ?? "id";
          const ex = t.find(r => r[key] === q.payload[key]);
          if (ex) Object.assign(ex, q.payload); else t.push({ ...q.payload });
          rows = [ex ?? q.payload];
        } else if (q.mode === "delete") {
          rows.forEach(r => t.splice(t.indexOf(r), 1));
        }
        if (q.order) rows = [...rows].sort((a, b) => (String(a[q.order[0]]) < String(b[q.order[0]]) ? -1 : 1) * (q.order[1] ? 1 : -1));
        if (q.limit != null) rows = rows.slice(0, q.limit);
        const copy = rows.map(r => ({ ...r }));
        if (kind === "many") return { data: copy, error: null };
        return { data: copy[0] ?? null, error: null };
      };
      const api: any = {
        select: () => api, insert: (p: any) => { q.mode = "insert"; q.payload = p; return api; }, update: (p: any) => { q.mode = "update"; q.payload = p; return api; },
        upsert: (p: any, o: any) => { q.mode = "upsert"; q.payload = p; q.opt = o; return api; }, delete: () => { q.mode = "delete"; return api; },
        eq: (c: string, v: any) => { q.filters.push((r: any) => r[c] === v); return api; }, in: (c: string, v: any[]) => { q.filters.push((r: any) => v.includes(r[c])); return api; },
        gte: (c: string, v: any) => { q.filters.push((r: any) => String(r[c]) >= String(v)); return api; },
        order: (c: string, o?: any) => { q.order = [c, o?.ascending !== false]; return api; }, limit: (x: number) => { q.limit = x; return api; },
        maybeSingle: () => run("maybe"), single: () => run("single"), then: (a: any, b: any) => run("many").then(a, b),
      };
      return api;
    },
  };
  return db;
}

export interface FakeGateway { calls: { kind: string; args: any[] }[]; [k: string]: any }
export function makeGateway(over: Partial<Record<string, any>> = {}): FakeGateway {
  const calls: FakeGateway["calls"] = [];
  const customer = { results: [{ customer: { id: "9311382668", descriptiveName: "Staging - Quickapp", currencyCode: "INR", timeZone: "Asia/Calcutta", manager: false, status: "ENABLED" } }] };
  const gw: any = {
    calls,
    listAccessibleCustomers: async () => { calls.push({ kind: "list", args: [] }); return over.accessible ?? ["9311382668"]; },
    search: async (cid: string, query: string) => {
      calls.push({ kind: "search", args: [cid, query] });
      if (over.search) { const r = over.search(cid, query); if (r !== undefined) return r; }
      if (query.includes("FROM customer LIMIT 1")) return { rows: customer.results, truncated: false };
      if (query.includes("FROM campaign WHERE campaign.name =")) return { rows: over.nameRows ?? [], truncated: false };
      return { rows: [], truncated: false };
    },
    mutate: async (cid: string, ops: any[], validateOnly: boolean) => {
      calls.push({ kind: "mutate", args: [cid, ops, validateOnly] });
      if (over.mutate) { const r = over.mutate(cid, ops, validateOnly); if (r !== undefined) return r; }
      return validateOnly ? {} : { mutateOperationResponses: [{ campaignBudgetResult: { resourceName: `customers/${cid}/campaignBudgets/1` } }, { campaignResult: { resourceName: `customers/${cid}/campaigns/777000111` } }] };
    },
    suggestGeoTargets: async () => ({ geoTargetConstantSuggestions: [{ geoTargetConstant: { id: "1007788", name: "Bengaluru", canonicalName: "Bengaluru,Karnataka,India", targetType: "City" }, reach: "1000000" }] }),
  };
  return gw;
}

export const settingsRow = (over: any = {}) => ({ id: true, customer_id: "9311382668", account_name: "Staging - Quickapp", currency_code: "INR", time_zone: "Asia/Calcutta", max_daily_budget: 500, login_customer_id: null, last_verified_at: null, ...over });
export const goodPayload = (over: any = {}) => ({
  name: "Diwali Search", daily_budget: 300, bidding_strategy: "MAXIMIZE_CLICKS", max_cpc: 20, search_partners: false,
  locations: [{ id: "1007788", name: "Bengaluru" }], languages: [{ id: "1000", name: "English" }],
  keywords: [{ text: "spice powder", match_type: "PHRASE" }, { text: "buy masala", match_type: "EXACT" }], negative_keywords: [{ text: "free", match_type: "BROAD" }],
  final_url: "https://example.com/spices", headlines: ["Fresh spices", "Direct from farms", "Order today"], descriptions: ["Pure spices delivered fresh.", "Order online and save on bulk packs."], path1: "spices", path2: "", ...over,
});

export const admin: any = { userId: "admin-1", isAdmin: true, canView: true };
export const viewer: any = { userId: "viewer-1", isAdmin: false, canView: true };
export const deps = (db: any, gateway: any, caller = admin, extra: Partial<Deps> = {}): Deps => ({ db, gateway, missingSecrets: [], caller, now: () => new Date("2026-11-27T10:00:00Z"), ...extra });
export const auditActions = (db: any) => db.tables.google_ads_audit_log.map((r: any) => `${r.action}:${r.result}`);

export function makeStorage() {
  const files = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const store: any = {
    files, failUpload: false,
    from: (bucket: string) => ({
      upload: async (path: string, bytes: Uint8Array, opts: any) => {
        if (store.failUpload) return { data: null, error: { message: "bucket not found" } };
        files.set(`${bucket}/${path}`, { bytes, contentType: opts?.contentType }); return { data: { path }, error: null };
      },
      download: async (path: string) => {
        const f = files.get(`${bucket}/${path}`);
        return f ? { data: { arrayBuffer: async () => f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength) }, error: null } : { data: null, error: { message: "not found" } };
      },
      createSignedUrl: async (path: string) => (files.has(`${bucket}/${path}`) ? { data: { signedUrl: `https://signed.example/${path}` }, error: null } : { data: null, error: { message: "not found" } }),
    }),
  };
  return store;
}

/** Smallest valid-looking PNG / JPEG / GIF headers with the given size (enough for the size reader). */
export const pngBytes = (w: number, h: number, pad = 0) => {
  const b = new Uint8Array(33 + pad);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w); new DataView(b.buffer).setUint32(20, h);
  return b;
};
export const jpegBytes = (w: number, h: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
export const gifBytes = (w: number, h: number) => new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, w & 255, w >> 8, h & 255, h >> 8, 0, 0, 0]);
export const b64 = (b: Uint8Array) => { let s = ""; b.forEach(x => (s += String.fromCharCode(x))); return btoa(s); };

