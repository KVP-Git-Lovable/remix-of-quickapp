// Test doubles: an in-memory QuickApp backend and an in-memory TallyPrime,
// both exposed as fetch functions. No network, no real credentials.
//
// Tally fixtures follow the response shape in Tally's documentation and the
// shape observed on a real TallyPrime (see src/tally/schema.ts). Every name
// and identifier in them is invented: no real company data belongs here.
import { resolveConfig, type AgentConfig } from "../src/config.ts";
import type { FetchLike } from "../src/http.ts";
import { createLogger, type Logger } from "../src/logger.ts";
import { parseXml, serializeXml } from "../src/tally/xml.ts";

export const AGENT_ID = "0b0f6a52-3d0c-4c57-9a3e-2f3a5f0f8c11";
export const TENANT_ID = "aaaaaaaa-0000-4000-8000-000000000001";
export const JOB_ID = "11111111-2222-4333-8444-555555555555";
export const TOKEN = `tally_agent_${"ab".repeat(32)}`;
export const PAIRING_CODE = "TALLY-AB12CD34EF56";
export const COMPANY_GUID = "c0ffee00-1111-2222-3333-444455556666";

export function testConfig(overrides: Record<string, unknown> = {}): AgentConfig {
  return resolveConfig({ supabaseUrl: "https://example.supabase.co", dataDir: "unused", ...overrides }, {});
}

export function captureLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  return { logger: createLogger({ level: "debug", sinks: [(line) => lines.push(line)] }), lines };
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

/** A fetch that never answers until the caller's timeout aborts it. */
export const hangingFetch: FetchLike = (_url, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });

/** A fetch that fails the way Node does when nothing listens on the port. */
export const refusedFetch: FetchLike = async () => {
  throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9000"), { code: "ECONNREFUSED" }) });
};

// ---------------------------------------------------------------------------
// TallyPrime
// ---------------------------------------------------------------------------
export interface FakeMaster { name: string; parent?: string; guid?: string | null; alterId?: string; /** CLOSINGBALANCE text, as Tally writes it. */ closing?: string; /** Detail elements by name, as Tally stores them: the section's XML, or a direct element's. */ details?: Record<string, string> }

export function balanceXml(element: string, items: FakeMaster[]): string {
  const type = element === "LEDGER" ? "Amount" : "Quantity";
  const objects = items.map((item) =>
    `<${element} NAME="${esc(item.name)}" RESERVEDNAME="">` +
    (item.closing === undefined ? "" : `<CLOSINGBALANCE TYPE="${type}">${esc(item.closing)}</CLOSINGBALANCE>`) +
    `</${element}>`).join("");
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>${objects}</COLLECTION></DATA></BODY></ENVELOPE>`;
}

const SECTIONS = ["LEDMAILINGDETAILS.LIST", "LEDGSTREGDETAILS.LIST"];
/** Stores details the way a real TallyPrime was seen to (schema.ts, section H): a section sent replaces the one stored, the direct address is dropped. */
export function storeLedgerDetails(ledger: FakeMaster, inner: string): void {
  const details = (ledger.details ??= {});
  let rest = inner;
  for (const tag of SECTIONS) {
    const found = [...inner.matchAll(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, "g"))].map((match) => match[0]);
    if (found.length) details[tag] = found.join("");
    for (const item of found) rest = rest.replace(item, "");
  }
  for (const tag of ["LEDGERPHONE", "LEDGERCONTACT", "EMAIL", "INCOMETAXNUMBER", "PARTYGSTIN"]) {
    const match = new RegExp(`<${tag}>.*?</${tag}>`).exec(rest);
    if (match) details[tag] = match[0];
  }
}

export function ledgerDetailsXml(items: FakeMaster[]): string {
  const objects = items.map((item) =>
    `<LEDGER NAME="${esc(item.name)}" RESERVEDNAME=""><PARENT TYPE="String">${esc(item.parent ?? "")}</PARENT>` +
    SECTIONS.map((tag) => item.details?.[tag] ?? `<${tag}>     </${tag}>`).join("") +
    Object.entries(item.details ?? {}).filter(([tag]) => !SECTIONS.includes(tag)).map(([, xml]) => xml).join("") + "</LEDGER>").join("");
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>${objects}</COLLECTION></DATA></BODY></ENVELOPE>`;
}

/** Stores what an import says about a stock item. Like a ledger's: the entries of a section that is sent replace the stored ones. */
function storeItemDetails(item: FakeMaster, xml: string): void {
  const details = (item.details ??= {});
  const sent = parseXml(xml).children.filter((node) => node.name !== "NAME" && node.name !== "PARENT");
  for (const tag of new Set(sent.map((node) => node.name))) details[tag] = sent.filter((node) => node.name === tag).map(serializeXml).join("");
}

export function itemDetailsXml(items: FakeMaster[]): string {
  const objects = items.map((item) =>
    `<STOCKITEM NAME="${esc(item.name)}" RESERVEDNAME=""><PARENT TYPE="String">${item.parent ? esc(item.parent) : "&#4; Primary"}</PARENT>` +
    (item.details?.["LANGUAGENAME.LIST"] ?? `<LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>${esc(item.name)}</NAME></NAME.LIST></LANGUAGENAME.LIST>`) +
    Object.entries(item.details ?? {}).filter(([tag]) => tag !== "LANGUAGENAME.LIST").map(([, xml]) => xml).join("") + "</STOCKITEM>").join("");
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>${objects}</COLLECTION></DATA></BODY></ENVELOPE>`;
}

/** The answer a TallyPrime was seen to give to an import request (see schema.ts, section E). */
export function importResponseXml(counts: { created?: number; altered?: number; exceptions?: number; lastVchId?: number }, lineError?: string): string {
  return [
    "<RESPONSE>",
    lineError ? ` <LINEERROR>${lineError.replace(/'/g, "&apos;")}</LINEERROR>` : "",
    ` <CREATED>${counts.created ?? 0}</CREATED>`, ` <ALTERED>${counts.altered ?? 0}</ALTERED>`, " <DELETED>0</DELETED>",
    ` <LASTVCHID>${counts.lastVchId ?? 0}</LASTVCHID>`, " <LASTMID>0</LASTMID>", " <COMBINED>0</COMBINED>", " <IGNORED>0</IGNORED>",
    " <ERRORS>0</ERRORS>", " <CANCELLED>0</CANCELLED>", ` <EXCEPTIONS>${counts.exceptions ?? 0}</EXCEPTIONS>`, "</RESPONSE>", "",
  ].filter((line) => line !== "").join("\r\n");
}

const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function collectionXml(element: string, items: FakeMaster[]): string {
  const objects = items.map((item) =>
    `<${element} NAME="${esc(item.name)}" RESERVEDNAME="">` +
    (item.parent === undefined ? "" : `<PARENT TYPE="String">${esc(item.parent)}</PARENT>`) +
    (item.guid === null ? "" : `<GUID TYPE="String">${esc(item.guid ?? `guid-${item.name}`)}</GUID>`) +
    `<ALTERID TYPE="Number"> ${item.alterId ?? "12"}</ALTERID>` +
    `<LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>${esc(item.name)}</NAME></NAME.LIST><LANGUAGEID TYPE="Number"> 1033</LANGUAGEID></LANGUAGENAME.LIST>` +
    `</${element}>`).join("");
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>${objects}</COLLECTION></DATA></BODY></ENVELOPE>`;
}

/**
 * The layout a real TallyPrime was observed to send: indented, a CMPINFO block
 * before DATA, attributes on COLLECTION, master GUIDs made of the company GUID
 * plus a suffix, and "&#4; Primary" for top-level parents. Invented values.
 */
export function observedShapeXml(element: string, items: FakeMaster[], collectionAttrs = ' ISMSTDEPTYPE="Yes" MSTDEPTYPE="8"'): string {
  const objects = items.map((item, index) => [
    `    <${element} NAME="${esc(item.name)}" RESERVEDNAME="">`,
    element === "COMPANY" ? `     <NAME TYPE="String">${esc(item.name)}</NAME>` : "",
    item.guid === null ? "" : `     <GUID TYPE="String">${esc(item.guid ?? `${COMPANY_GUID}-${(index + 1).toString(16).padStart(8, "0")}`)}</GUID>`,
    item.parent === undefined ? "" : `     <PARENT TYPE="String">${item.parent === "" ? "&#4; Primary" : esc(item.parent)}</PARENT>`,
    element === "COMPANY" ? "" : `     <ALTERID TYPE="Number"> ${item.alterId ?? "12"}</ALTERID>`,
    element === "COMPANY" ? "" : `     <LANGUAGENAME.LIST>\r\n      <NAME.LIST TYPE="String">\r\n       <NAME>${esc(item.name)}</NAME>\r\n      </NAME.LIST>\r\n      <LANGUAGEID TYPE="Number"> 1033</LANGUAGEID>\r\n     </LANGUAGENAME.LIST>`,
    `    </${element}>`,
  ].filter(Boolean).join("\r\n")).join("\r\n");
  return [
    "<ENVELOPE>", " <HEADER>", "  <VERSION>1</VERSION>", "  <STATUS>1</STATUS>", " </HEADER>", " <BODY>", "  <DESC>",
    "   <CMPINFO>", "    <COMPANY>0</COMPANY>", "    <GROUP>0</GROUP>", "    <LEDGER>0</LEDGER>", "    <UNIT>0</UNIT>", "    <VOUCHER>0</VOUCHER>", "   </CMPINFO>",
    "  </DESC>", "  <DATA>",
    items.length ? `   <COLLECTION${collectionAttrs}>\r\n${objects}\r\n   </COLLECTION>` : `   <COLLECTION${collectionAttrs}>   </COLLECTION>`,
    "  </DATA>", " </BODY>", "</ENVELOPE>", "",
  ].join("\r\n");
}

export const STATUS_0 = "<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>0</STATUS></HEADER><BODY><DATA>DESC not found </DATA></BODY></ENVELOPE>";
export const LINE_ERROR = "<RESPONSE><LINEERROR>Could not find Report &apos;QTC Units&apos;!</LINEERROR></RESPONSE>";

export class FakeTally {
  companies: FakeMaster[] = [{ name: "Acme Traders", guid: COMPANY_GUID }];
  groups: FakeMaster[] = [
    { name: "Sundry Debtors", parent: "Current Assets" },
    { name: "Current Assets", parent: "&#4; Primary" },
    { name: "Duties & Taxes", parent: "Current Liabilities" },
    { name: "GST Output", parent: "Duties & Taxes" },
    { name: "Current Liabilities", parent: "" },
    { name: "Sales Accounts", parent: "" },
  ];
  ledgers: FakeMaster[] = [
    { name: "ABC Traders", parent: "Sundry Debtors", alterId: "123" },
    { name: "Sales", parent: "Sales Accounts" },
    { name: "CGST 9%", parent: "GST Output" },
    { name: "Round Off & Misc", parent: "Duties & Taxes" },
  ];
  stockItems: FakeMaster[] = [{ name: "Widget", parent: "Finished Goods" }];
  units: FakeMaster[] = [{ name: "Nos" }];
  godowns: FakeMaster[] = [{ name: "Main Location", parent: "" }];
  /** Per collection ID: a raw body to return instead of the generated one. */
  overrides = new Map<string, string | (() => string)>();
  down = false;
  requests: Array<{ method: string; id: string | null; company: string | null; body: string }> = [];
  /** Import requests received, in order. */
  imports: string[] = [];
  stockGroups: string[] = ["Finished Goods"];
  vouchers: Array<{ type: string; remoteId: string; xml: string }> = [];
  /** Educational mode: vouchers are taken only on the 1st, 2nd and last day of a month. */
  educational = false;
  /** A TallyPrime that counts a rename as altered without doing it. */
  ignoreRenames = false;
  /** Elements of a stock item this TallyPrime counts as stored and drops. */
  dropItemDetails: string[] = [];
  /** Called for each import; return a body to answer with instead of the simulated one. */
  onImport: ((body: string) => string | null) | null = null;

  /** Simulates what TallyPrime does with an import: checks references and totals, then stores. */
  #import(body: string): string {
    const unescape = (value: string) => value.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const has = (list: FakeMaster[], name: string) => list.some((item) => item.name.toLowerCase() === name.toLowerCase());
    const first = (source: string, tag: string) => { const m = new RegExp(`<${tag}>(.*?)</${tag}>`).exec(source); return m ? unescape(m[1]) : null; };
    const fail = (message: string) => importResponseXml({ exceptions: 1 }, message);

    const master = /<(LEDGER|STOCKGROUP|STOCKITEM|UNIT) NAME="([^"]*)" ACTION="(Create|Alter)">([\s\S]*?)<\/\1>/.exec(body);
    if (master) {
      const [, kind, rawName, action, inner] = master;
      const name = unescape(rawName);
      const parent = first(inner, "PARENT");
      if (kind === "LEDGER") {
        if (parent && !has(this.groups, parent)) return fail(`Group '${parent}' does not exist!`);
        const exists = has(this.ledgers, name);
        if (!exists && action === "Alter") return fail(`Ledger '${name}' does not exist!`);
        if (!exists) this.ledgers.push({ name, parent: parent ?? "" });
        const stored = this.ledgers.find((ledger) => ledger.name.toLowerCase() === name.toLowerCase())!;
        if (exists && parent) stored.parent = parent;
        // Altering a ledger with another NAME inside renames it.
        if (exists && !this.ignoreRenames) stored.name = first(inner, "NAME") ?? stored.name;
        storeLedgerDetails(stored, inner);
        return importResponseXml(exists ? { altered: 1 } : { created: 1 });
      }
      if (kind === "UNIT") {
        const exists = has(this.units, name);
        if (!exists) this.units.push({ name });
        return importResponseXml(exists ? { altered: 1 } : { created: 1 });
      }
      if (kind === "STOCKGROUP") {
        const exists = this.stockGroups.some((group) => group.toLowerCase() === name.toLowerCase());
        if (!exists) this.stockGroups.push(name);
        return importResponseXml(exists ? { altered: 1 } : { created: 1 });
      }
      if (parent && !this.stockGroups.some((group) => group.toLowerCase() === parent.toLowerCase())) return fail(`Stock Group '${parent}' does not exist!`);
      for (const unit of [first(inner, "BASEUNITS"), first(inner, "ADDITIONALUNITS")]) {
        if (unit && !has(this.units, unit)) return fail(`Unit '${unit}' does not exist!`);
      }
      const exists = has(this.stockItems, name);
      if (!exists && action === "Alter") return fail(`Stock Item '${name}' does not exist!`);
      if (!exists) this.stockItems.push({ name, parent: parent ?? "" });
      const stored = this.stockItems.find((item) => item.name.toLowerCase() === name.toLowerCase())!;
      if (exists && parent) stored.parent = parent;
      if (exists && !this.ignoreRenames) stored.name = first(inner, "NAME") ?? stored.name;
      storeItemDetails(stored, master[0]);
      for (const tag of this.dropItemDetails) delete stored.details![tag];
      return importResponseXml(exists ? { altered: 1 } : { created: 1 });
    }

    const voucher = /<VOUCHER REMOTEID="([^"]*)" VCHTYPE="([^"]*)" ACTION="Create"[^>]*>([\s\S]*?)<\/VOUCHER>/.exec(body);
    if (voucher) {
      const [, remoteId, type, inner] = voucher;
      for (const m of inner.matchAll(/<LEDGERNAME>(.*?)<\/LEDGERNAME>/g)) {
        if (!has(this.ledgers, unescape(m[1]))) return fail(`Ledger '${unescape(m[1])}' does not exist!`);
      }
      for (const m of inner.matchAll(/<STOCKITEMNAME>(.*?)<\/STOCKITEMNAME>/g)) {
        if (!has(this.stockItems, unescape(m[1]))) return fail(`Stock Item '${unescape(m[1])}' does not exist!`);
      }
      if (this.educational) {
        // The refusal a TallyPrime in Educational mode was seen to give for a voucher dated the 14th.
        const date = first(inner, "DATE") ?? "";
        const day = Number(date.slice(6, 8));
        const last = new Date(Number(date.slice(0, 4)), Number(date.slice(4, 6)), 0).getDate();
        if (day !== 1 && day !== 2 && day !== last) {
          return fail(`Voucher date is missing for: '${type}' voucher ${first(inner, "VOUCHERNUMBER") ?? ""}. Verify the data, resolve errors (if any) and retry Split.`);
        }
      }
      // Debits are negative: the accounting lines of a voucher must add up to zero.
      let paise = 0;
      for (const m of inner.matchAll(/<(?:ALLLEDGERENTRIES|LEDGERENTRIES|ACCOUNTINGALLOCATIONS)\.LIST>[\s\S]*?<AMOUNT>(-?[0-9.]+)<\/AMOUNT>/g)) paise += Math.round(Number(m[1]) * 100);
      if (paise !== 0) return fail("Voucher totals do not match!");
      const existing = this.vouchers.findIndex((item) => item.remoteId === remoteId);
      if (existing !== -1) { this.vouchers[existing] = { type, remoteId, xml: body }; return importResponseXml({ altered: 1, lastVchId: existing + 1 }); }
      this.vouchers.push({ type, remoteId, xml: body });
      return importResponseXml({ created: 1, lastVchId: this.vouchers.length });
    }
    return "<RESPONSE>Unknown Request, cannot be processed</RESPONSE>";
  }

  fetch: FetchLike = async (_url, init) => {
    if (this.down) return refusedFetch("");
    const method = init?.method ?? "GET";
    if (method === "GET") {
      this.requests.push({ method, id: null, company: null, body: "" });
      return new Response("<RESPONSE>TallyPrime Server is Running</RESPONSE>", { status: 200 });
    }
    const body = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array);
    const id = /<ID>(.*?)<\/ID>/.exec(body)?.[1] ?? null;
    const company = /<SVCURRENTCOMPANY>(.*?)<\/SVCURRENTCOMPANY>/.exec(body)?.[1] ?? null;
    this.requests.push({ method, id, company, body });
    if (body.includes("<TALLYREQUEST>Import Data</TALLYREQUEST>")) {
      this.imports.push(body);
      return new Response(this.onImport?.(body) ?? this.#import(body), { status: 200 });
    }
    const override = id ? this.overrides.get(id) : undefined;
    if (override !== undefined) return new Response(typeof override === "function" ? override() : override, { status: 200 });
    // Group parents above are written with a raw character reference on purpose, so do not escape them again.
    const rawParents = (items: FakeMaster[]) => collectionXml("GROUP", items).replace(/&amp;#4;/g, "&#4;");
    switch (id) {
      case "QTC Open Companies": return new Response(collectionXml("COMPANY", this.companies), { status: 200 });
      case "QTC Groups": return new Response(rawParents(this.groups), { status: 200 });
      case "QTC Ledgers": return new Response(collectionXml("LEDGER", this.ledgers), { status: 200 });
      case "QTC Stock Items": return new Response(collectionXml("STOCKITEM", this.stockItems), { status: 200 });
      case "QTC Units": return new Response(collectionXml("UNIT", this.units), { status: 200 });
      case "QTC Godowns": return new Response(collectionXml("GODOWN", this.godowns), { status: 200 });
      case "QTC Ledger Balances": return new Response(balanceXml("LEDGER", this.ledgers), { status: 200 });
      case "QTC Ledger Details": return new Response(ledgerDetailsXml(this.ledgers), { status: 200 });
      case "QTC One Ledger": {
        const wanted = parseXml(body).children[1].children[0].children[1].children[0].children.find((node) => node.name === "SYSTEM")!.text;
        const name = /^\$Name = "(.*)"$/.exec(wanted)![1].toLowerCase();
        return new Response(ledgerDetailsXml(this.ledgers.filter((ledger) => ledger.name.toLowerCase() === name)), { status: 200 });
      }
      case "QTC Stock Item Details": return new Response(itemDetailsXml(this.stockItems), { status: 200 });
      case "QTC One Stock Item": {
        const wanted = parseXml(body).children[1].children[0].children[1].children[0].children.find((node) => node.name === "SYSTEM")!.text;
        const name = /^\$Name = "(.*)"$/.exec(wanted)![1].toLowerCase();
        return new Response(itemDetailsXml(this.stockItems.filter((item) => item.name.toLowerCase() === name)), { status: 200 });
      }
      case "QTC Company Dates": return new Response(collectionXml("COMPANY", this.companies).replace(/<ALTERID/g, '<BOOKSFROM TYPE="Date">20260401</BOOKSFROM><ALTERID'), { status: 200 });
      case "QTC Stock Balances": return new Response(balanceXml("STOCKITEM", this.stockItems), { status: 200 });
      default: return new Response("<RESPONSE>Unknown Request, cannot be processed</RESPONSE>", { status: 200 });
    }
  };
}

// ---------------------------------------------------------------------------
// QuickApp backend (same contract as supabase/functions/tally-agent-*)
// ---------------------------------------------------------------------------
export interface BackendCall { endpoint: string; body: any; authorization: string | null; apikey: string | null }

export class FakeBackend {
  token: string | null = null;
  issuedToken = TOKEN;
  pairingCode: string | null = PAIRING_CODE;
  boundGuid: string | null = null;
  boundName: string | null = null;
  /** Jobs waiting to be claimed. */
  queue: Array<{ id: string; record_type: string }> = [];
  claimed = new Set<string>();
  finished = new Map<string, { status: string; body: any }>();
  received = new Map<string, any[]>();
  calls: BackendCall[] = [];
  /** false: tally-agent-status is not deployed. */
  acceptsReports = true;
  /** Per endpoint: a canned response used once, before normal handling. */
  once = new Map<string, Array<() => Response | Promise<Response>>>();
  maxAttempts = 3;
  attempts = new Map<string, number>();

  failNext(endpoint: string, response: () => Response | Promise<Response>) {
    this.once.set(endpoint, [...(this.once.get(endpoint) ?? []), response]);
  }
  callsTo(endpoint: string) { return this.calls.filter((call) => call.endpoint === endpoint); }

  fetch: FetchLike = async (url, init) => {
    const endpoint = url.split("/functions/v1/")[1] ?? "";
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body ?? "{}"));
    this.calls.push({ endpoint, body, authorization: headers.get("authorization"), apikey: headers.get("apikey") });
    const canned = this.once.get(endpoint)?.shift();
    if (canned) return canned();
    if (endpoint === "tally-agent-status" && !this.acceptsReports) return json(404, { code: "NOT_FOUND", message: "Requested function was not found" });

    if (endpoint === "tally-agent-pair") {
      if (!this.pairingCode || body.pairing_code !== this.pairingCode) {
        return json(401, { error: "Pairing code is invalid or has expired", code: "invalid_pairing_code" });
      }
      this.pairingCode = null; // single use
      this.token = this.issuedToken;
      return json(200, {
        kind: "agent_paired", agent_id: AGENT_ID, tenant_id: TENANT_ID, agent_token: this.issuedToken,
        sync_config: { sync_interval_seconds: 30 }, heartbeat_interval_seconds: 30, message: "Store this token",
      });
    }

    if (!this.token || headers.get("authorization") !== `Bearer ${this.token}`) {
      return json(401, { error: "Invalid or revoked agent token", code: "invalid_agent_token" });
    }

    if (endpoint === "tally-agent-heartbeat") {
      let status = body.tally_status;
      let match = true;
      if (status === "connected") {
        if (!this.boundGuid) { this.boundGuid = body.company_guid; this.boundName = body.company_name ?? null; }
        else if (this.boundGuid.toLowerCase() !== String(body.company_guid).toLowerCase()) { status = "company_mismatch"; match = false; }
      }
      return json(200, {
        kind: "agent_heartbeat", agent_id: AGENT_ID, tenant_id: TENANT_ID, tally_status: status, company_match: match,
        bound_company: this.boundGuid ? { guid: this.boundGuid, name: this.boundName } : null,
        pending_jobs: this.queue.length, sync_config: {}, heartbeat_interval_seconds: 30, server_time: "2026-12-10T10:00:00.000Z",
      });
    }

    if (endpoint === "tally-agent-status") return json(200, { kind: "agent_status" });

    if (endpoint === "tally-agent-poll") {
      if (this.boundGuid && this.boundGuid.toLowerCase() !== String(body.company_guid).toLowerCase()) {
        return json(409, { error: "The open Tally company is not the company bound to this agent", code: "company_mismatch" });
      }
      const types: string[] = body.record_types ?? [];
      const jobs = [];
      while (jobs.length < (body.limit ?? 5)) {
        const index = this.queue.findIndex((job) => types.includes(job.record_type));
        if (index === -1) break;
        const [job] = this.queue.splice(index, 1);
        this.claimed.add(job.id);
        const attempt = (this.attempts.get(job.id) ?? 0) + 1;
        this.attempts.set(job.id, attempt);
        jobs.push({
          id: job.id, record_type: job.record_type, direction: "TALLY_TO_APP", source_product: "quickapp",
          external_id: null, payload: {}, attempt, max_attempts: this.maxAttempts, created_at: "2026-12-10T09:59:00.000Z",
        });
      }
      return json(200, { kind: "agent_jobs", agent_id: AGENT_ID, tenant_id: TENANT_ID, jobs, lease_seconds: 300, server_time: "x" });
    }

    if (endpoint === "tally-agent-ack") {
      if (!this.claimed.has(body.job_id)) {
        return json(409, { error: "Queue job is not claimed by this agent", code: "job_not_claimed" });
      }
      const records: any[] = body.pulled_records ?? [];
      const store = this.received.get(body.job_id) ?? [];
      if (body.partial) {
        store.push(...records);
        this.received.set(body.job_id, store);
        return json(200, { kind: "job_records_accepted", job_id: body.job_id, result: { cached: records.length, rejected: 0, records_received: store.length } });
      }
      this.claimed.delete(body.job_id);
      if (body.status === "failed") {
        const attempt = this.attempts.get(body.job_id) ?? 1;
        const retry = body.retryable !== false && attempt < this.maxAttempts;
        if (retry) this.queue.push({ id: body.job_id, record_type: "PULL_MASTERS" });
        this.finished.set(body.job_id, { status: retry ? "pending" : "failed", body });
        return json(200, { kind: "job_acknowledged", job_id: body.job_id, result: {
          job_status: retry ? "pending" : "failed", next_attempt_at: retry ? "2026-12-10T10:00:30.000Z" : null,
          attempts: attempt, max_attempts: this.maxAttempts, cached: 0, applied: 0, rejected: 0, removed: 0, records_received: store.length,
        } });
      }
      store.push(...records);
      this.received.set(body.job_id, store);
      this.finished.set(body.job_id, { status: "synced", body });
      return json(200, { kind: "job_acknowledged", job_id: body.job_id, result: {
        job_status: "synced", next_attempt_at: null, attempts: 1, max_attempts: this.maxAttempts,
        cached: records.length, applied: 0, rejected: 0, removed: 0, records_received: store.length, core_apply_enabled: false,
      } });
    }

    return json(404, { error: "not found", code: "not_found" });
  };
}

// ---------------------------------------------------------------------------
// QuickApp backend, classic contract: what the deployed cloud answers today.
// No heartbeat function; poll hands out whole queue rows; one ack per job.
// ---------------------------------------------------------------------------
export interface ClassicRow {
  id: string; record_type: string; direction: "APP_TO_TALLY" | "TALLY_TO_APP";
  payload?: Record<string, unknown>; external_id?: string | null; retry_count?: number;
}

export class FakeClassicBackend {
  token: string | null = null;
  issuedToken = TOKEN;
  pairingCode: string | null = PAIRING_CODE;
  queue: ClassicRow[] = [];
  claimed = new Set<string>();
  finished = new Map<string, { status: string; body: any }>();
  calls: BackendCall[] = [];
  /** false: tally-agent-status is not deployed. */
  acceptsReports = true;
  once = new Map<string, Array<() => Response | Promise<Response>>>();
  syncConfig: Record<string, unknown> = { sync_interval_seconds: 30, conflict_resolution: "LATEST_TIMESTAMP", rules: {} };

  failNext(endpoint: string, response: () => Response | Promise<Response>) {
    this.once.set(endpoint, [...(this.once.get(endpoint) ?? []), response]);
  }
  callsTo(endpoint: string) { return this.calls.filter((call) => call.endpoint === endpoint); }

  fetch: FetchLike = async (url, init) => {
    const endpoint = url.split("/functions/v1/")[1] ?? "";
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body ?? "{}"));
    this.calls.push({ endpoint, body, authorization: headers.get("authorization"), apikey: headers.get("apikey") });
    const canned = this.once.get(endpoint)?.shift();
    if (canned) return canned();
    if (endpoint === "tally-agent-status" && !this.acceptsReports) return json(404, { code: "NOT_FOUND", message: "Requested function was not found" });

    // What the Supabase gateway answers for a function that is not deployed.
    if (endpoint === "tally-agent-heartbeat") return json(404, { code: "NOT_FOUND", message: "Requested function was not found" });

    if (endpoint === "tally-agent-pair") {
      if (!this.pairingCode || body.pairing_code !== this.pairingCode) {
        return json(401, { error: "Pairing code is invalid or has already been used", code: "invalid_pairing_code" });
      }
      this.pairingCode = null;
      this.token = this.issuedToken;
      return json(200, {
        kind: "agent_paired", agent_id: AGENT_ID, tenant_id: TENANT_ID, agent_token: this.issuedToken,
        sync_config: this.syncConfig, message: "Store this token in the local agent now. It cannot be retrieved later.",
      });
    }

    if (!this.token || headers.get("authorization") !== `Bearer ${this.token}`) {
      return json(401, { error: "Invalid or revoked agent token", code: "invalid_agent_token" });
    }

    if (endpoint === "tally-agent-status") return json(200, { kind: "agent_status" });

    if (endpoint === "tally-agent-poll") {
      // The deployed function validates with a strict limit and ignores unknown keys.
      if (body.limit !== undefined && (!Number.isInteger(body.limit) || body.limit < 1 || body.limit > 100)) {
        return json(400, { error: "{\"limit\":[\"invalid\"]}", code: "validation_failed" });
      }
      const jobs = this.queue.splice(0, body.limit ?? 20).map((row) => {
        this.claimed.add(row.id);
        return {
          id: row.id, tenant_id: TENANT_ID, source_product: "quickapp", direction: row.direction, record_type: row.record_type,
          external_id: row.external_id ?? null, idempotency_key: `quickapp:test:${row.id}`, payload: row.payload ?? {},
          status: "processing", retry_count: row.retry_count ?? 0, tally_guid: null, tally_alter_id: null, last_synced_hash: null,
          tally_response: null, error_message: null, locked_at: "2026-12-10T10:00:00.000Z", locked_by: AGENT_ID,
          created_at: "2026-12-10T09:59:00.000Z", updated_at: "2026-12-10T10:00:00.000Z", synced_at: null,
        };
      });
      return json(200, {
        kind: "agent_jobs",
        agent: { id: AGENT_ID, tenant_id: TENANT_ID, company_name: body.company_name ?? null, tally_port: 9000, sync_config: this.syncConfig },
        jobs, server_time: "2026-12-10T10:00:00.000Z",
      });
    }

    if (endpoint === "tally-agent-ack") {
      if (body.status !== "synced" && body.status !== "failed") return json(400, { error: "status", code: "validation_failed" });
      if (body.status === "failed" && !body.error_message) return json(400, { error: "error_message is required for failed jobs", code: "validation_failed" });
      if ((body.pulled_records ?? []).length > 500) return json(400, { error: "pulled_records", code: "validation_failed" });
      if (!this.claimed.has(body.job_id)) return json(409, { error: "Queue job is not claimed by this agent", code: "job_not_claimed" });
      this.claimed.delete(body.job_id);
      this.finished.set(body.job_id, { status: body.status, body });
      return json(200, { kind: "job_acknowledged", job_id: body.job_id, status: body.status, pulled_records: (body.pulled_records ?? []).length });
    }

    return json(404, { code: "NOT_FOUND", message: "Requested function was not found" });
  };
}
