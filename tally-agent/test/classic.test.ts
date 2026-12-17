// The classic QuickApp contract (the cloud that is deployed today): no
// heartbeat function, polling claims whole queue rows, one acknowledgement per
// job, and jobs in both directions. Simulated cloud and simulated TallyPrime;
// every name and amount is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { TallyAgent } from "../src/agent.ts";
import { MemoryStateStore } from "../src/state.ts";
import { readImportResponse, salesVoucherXml, tallyDate } from "../src/tally/import.ts";
import { parseLedgerBalance, parseQuantity } from "../src/tally/masters.ts";
import { MemoryTokenStore } from "../src/tokenStore.ts";
import {
  captureLogger, COMPANY_GUID, FakeClassicBackend, FakeTally, hangingFetch, importResponseXml, json, PAIRING_CODE, testConfig, TOKEN,
  type ClassicRow,
} from "./helpers.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// The tests below exercise everything the connector can do; the default scope ("core") has its own tests at the end.
async function paired(config: Record<string, unknown> = { syncScope: "full" }) {
  const backend = new FakeClassicBackend();
  const tally = new FakeTally();
  tally.ledgers.push({ name: "Cash", parent: "Current Assets" }, { name: "Discount", parent: "Sales Accounts" }, { name: "Round Off", parent: "Sales Accounts" });
  tally.units.push({ name: "kg" });
  const tokenStore = new MemoryTokenStore();
  const stateStore = new MemoryStateStore();
  const { logger, lines } = captureLogger();
  let clock = new Date("2026-12-10T10:00:00.000Z").getTime();
  const agent = new TallyAgent({
    config: testConfig(config), tokenStore, stateStore, logger, fetch: backend.fetch, tallyFetch: (url, init) => tally.fetch(url, init),
    sleep: async () => {}, now: () => new Date(clock),
  });
  await agent.pair(PAIRING_CODE);
  return { backend, tally, tokenStore, stateStore, lines, agent, advance: (ms: number) => { clock += ms; } };
}

const push = (n: number, record_type: string, payload: Record<string, unknown>): ClassicRow =>
  ({ id: id(n), record_type, direction: "APP_TO_TALLY", payload, external_id: id(900 + n) });

const SALE = {
  date: "2026-12-09", voucher_number: "INV-0001", narration: "Order 1", party_ledger_name: "ABC Traders",
  sales_ledger_name: "Sales", discount_ledger_name: "Discount", round_off_ledger_name: "Round Off",
  discount_amount: 0, total_amount: 250, taxes: [],
  items: [{ stock_item_name: "Widget", quantity: 2, rate: 100, amount: 200, unit: "Nos" }, { stock_item_name: "Widget", quantity: 1, rate: 50, amount: 50, unit: "Nos" }],
  party_details: { name: "ABC Traders", parent_group: "Sundry Debtors", address: "1 Road", phone: "100", state: "Karnataka" },
};

test("a cloud without a heartbeat function is recognised, remembered, and polled instead", async () => {
  const { agent, backend, stateStore } = await paired();
  const result = await agent.cycle();

  assert.equal(result.heartbeat, null);
  assert.equal(backend.callsTo("tally-agent-heartbeat").length, 1, "tried once");
  const poll = backend.callsTo("tally-agent-poll")[0];
  assert.deepEqual(poll.body, { limit: 10, company_name: "Acme Traders" }, "the classic poll carries no company GUID and no record types");
  assert.equal(poll.authorization, `Bearer ${TOKEN}`);

  const status = agent.getStatus();
  assert.equal(status.backend, "online");
  assert.equal(status.tally, "connected");
  assert.equal(status.lastError, null);
  assert.equal(status.lastHeartbeatAt, "2026-12-10T10:00:00.000Z", "a poll is the heartbeat");
  assert.deepEqual(status.boundCompany, { guid: COMPANY_GUID, name: "Acme Traders" });
  const state = await stateStore.load();
  assert.equal(state!.contract, "classic");
  assert.deepEqual(state!.boundCompany, { guid: COMPANY_GUID, name: "Acme Traders" });

  await agent.cycle();
  assert.equal(backend.callsTo("tally-agent-heartbeat").length, 1, "the missing function is not asked for again");
  assert.equal(backend.callsTo("tally-agent-poll").length, 2);
});

test("QuickApp is not polled while TallyPrime is closed: a poll would claim jobs that cannot be done", async () => {
  const { agent, backend, tally } = await paired();
  await agent.cycle();
  backend.queue.push({ id: id(1), record_type: "RUN_SYNC", direction: "TALLY_TO_APP" });
  tally.down = true;
  const result = await agent.cycle();
  assert.equal(result.jobs.length, 0);
  assert.equal(backend.callsTo("tally-agent-poll").length, 1);
  assert.equal(backend.queue.length, 1, "the job is still waiting");
  assert.equal(agent.getStatus().tally, "disconnected");
});

test("another company open in TallyPrime: nothing is polled and nothing is written", async () => {
  const { agent, backend, tally } = await paired();
  await agent.cycle();
  tally.companies = [{ name: "Other Co", guid: "ffffffff-1111-2222-3333-444455556666" }];
  backend.queue.push(push(1, "LEDGER", { name: "New Shop", parent_group: "Sundry Debtors" }));
  const result = await agent.cycle();
  assert.equal(result.jobs.length, 0);
  assert.equal(agent.getStatus().tally, "company_mismatch");
  assert.equal(backend.callsTo("tally-agent-poll").length, 1);
  assert.equal(tally.imports.length, 0);
});

test("RUN_SYNC delivers masters with closing balances (what a customer owes is positive)", async () => {
  const { agent, backend, tally } = await paired();
  tally.ledgers[0].closing = "-1500.50";                                    // ABC Traders: a debit balance
  tally.ledgers.push({ name: "Advance Shop", parent: "Sundry Debtors", closing: "200.00" }); // a credit balance
  tally.ledgers.push({ name: "Quiet Shop", parent: "Sundry Debtors", closing: "" });
  tally.stockItems[0].closing = " 12 Nos";
  backend.queue.push({ id: id(1), record_type: "RUN_SYNC", direction: "TALLY_TO_APP", payload: { auto: true } });

  const result = await agent.cycle();
  assert.equal(result.jobs[0].outcome.status, "synced");
  const ack = backend.finished.get(id(1))!.body;
  assert.equal(ack.status, "synced");
  const byName = new Map<string, any>(ack.pulled_records.map((record: any) => [record.name, record]));
  const blank = { address: null, phone: null, state: null, pincode: null, country: null, contact_name: null, email: null, gstin: null, gst_registration_type: null, pan: null };
  assert.deepEqual(byName.get("ABC Traders").metadata, { primary_group: "Current Assets", customer_group: true, ...blank, closing_balance: 1500.5, outstanding_amount: 1500.5 });
  assert.deepEqual(byName.get("Advance Shop").metadata, { primary_group: "Current Assets", customer_group: true, ...blank, closing_balance: -200, outstanding_amount: 0 });
  assert.equal(byName.get("Quiet Shop").metadata.outstanding_amount, 0);
  assert.equal(byName.get("Sales").metadata.closing_balance, undefined, "no balance is invented where Tally sent none");
  assert.equal(byName.get("Widget").metadata.closing_stock, 12);
  assert.equal(byName.get("CGST 9%").master_type, "TAX_LEDGER");
  assert.equal(ack.tally_response.company_name, "Acme Traders");
  assert.equal(ack.tally_response.total_discovered, ack.pulled_records.length);
  assert.equal(ack.tally_response.truncated, false);
  assert.equal(ack.tally_alter_id, "123");
  assert.equal(ack.company_guid, undefined);
});

test("a TallyPrime that rejects the balance request still delivers the masters, with a warning", async () => {
  const { agent, backend, tally } = await paired();
  tally.overrides.set("QTC Ledger Balances", "<RESPONSE><LINEERROR>Could not find Report</LINEERROR></RESPONSE>");
  backend.queue.push({ id: id(1), record_type: "PULL_OUTSTANDING", direction: "TALLY_TO_APP" });
  const result = await agent.cycle();
  const outcome = result.jobs[0].outcome;
  assert.equal(outcome.status, "synced");
  assert.match(String(outcome.status === "synced" && outcome.note), /balances could not be retrieved/);
  const ack = backend.finished.get(id(1))!.body;
  assert.ok(ack.pulled_records.length > 0);
  assert.equal(ack.pulled_records.some((record: any) => "closing_balance" in record.metadata), false);
});

test("more than 500 masters are delivered over several syncs, 500 at a time", async () => {
  const { agent, backend, tally } = await paired();
  for (let n = 0; n < 700; n += 1) tally.ledgers.push({ name: `Shop ${n}`, parent: "Sundry Debtors" });
  const total = tally.ledgers.length + tally.stockItems.length + tally.units.length + tally.godowns.length;
  backend.queue.push({ id: id(1), record_type: "RUN_SYNC", direction: "TALLY_TO_APP" });
  await agent.cycle();
  backend.queue.push({ id: id(2), record_type: "RUN_SYNC", direction: "TALLY_TO_APP" });
  await agent.cycle();

  const first = backend.finished.get(id(1))!.body;
  const second = backend.finished.get(id(2))!.body;
  assert.equal(first.pulled_records.length, 500);
  assert.equal(first.tally_response.truncated, true);
  assert.equal(second.pulled_records.length, total - 500);
  const names = new Set([...first.pulled_records, ...second.pulled_records].map((record: any) => `${record.master_type}:${record.name}`));
  assert.equal(names.size, total, "every master was delivered exactly once");
});

test("LEDGER: created in TallyPrime and acknowledged with TallyPrime's own counters", async () => {
  const { agent, backend, tally } = await paired();
  backend.queue.push(push(1, "LEDGER", { name: "New & Shop", parent_group: "Sundry Debtors", address: "12 Main Road, Town", phone: "999", state: "Karnataka", gstin: "29ABCDE1234F1Z5", action: "create" }));
  const result = await agent.cycle();
  assert.equal(result.jobs[0].outcome.status, "synced");
  const xml = tally.imports[0];
  assert.match(xml, /<TALLYREQUEST>Import Data<\/TALLYREQUEST>/);
  assert.match(xml, /<REPORTNAME>All Masters<\/REPORTNAME>/);
  assert.match(xml, /<SVCURRENTCOMPANY>Acme Traders<\/SVCURRENTCOMPANY>/);
  assert.match(xml, /<LEDGER NAME="New &amp; Shop" ACTION="Create"><NAME>New &amp; Shop<\/NAME><PARENT>Sundry Debtors<\/PARENT>/);
  assert.match(xml, /<LEDMAILINGDETAILS.LIST><APPLICABLEFROM>20260401<\/APPLICABLEFROM><ADDRESS.LIST TYPE="String"><ADDRESS>12 Main Road, Town<\/ADDRESS><\/ADDRESS.LIST>/);
  assert.match(xml, /<STATE>Karnataka<\/STATE><COUNTRY>India<\/COUNTRY><\/LEDMAILINGDETAILS.LIST>/);
  assert.match(xml, /<GSTREGISTRATIONTYPE>Regular<\/GSTREGISTRATIONTYPE><GSTIN>29ABCDE1234F1Z5<\/GSTIN><\/LEDGSTREGDETAILS.LIST>/);
  const ack = backend.finished.get(id(1))!.body;
  assert.equal(ack.status, "synced");
  assert.equal(ack.tally_response.created, 1);
  assert.equal(ack.tally_response.ok, true);
  assert.equal(ack.tally_response.company_name, "Acme Traders");
  assert.deepEqual(ack.pulled_records, []);
});

test("LEDGER: TallyPrime's refusal becomes a failed job with TallyPrime's reason", async () => {
  const { agent, backend } = await paired();
  backend.queue.push(push(1, "LEDGER", { name: "Shop", parent_group: "No Such Group" }));
  const result = await agent.cycle();
  assert.deepEqual(result.jobs[0].outcome, { status: "failed", error: "Group 'No Such Group' does not exist!", willRetry: false });
  const ack = backend.finished.get(id(1))!.body;
  assert.equal(ack.status, "failed");
  assert.equal(ack.error_message, "Group 'No Such Group' does not exist!");
  assert.equal(ack.tally_response.exceptions, 1);
});

test("an answer without import counters is never taken for success", async () => {
  const { agent, backend, tally } = await paired();
  tally.onImport = () => "<RESPONSE>Unknown Request, cannot be processed</RESPONSE>";
  backend.queue.push(push(1, "LEDGER", { name: "Shop", parent_group: "Sundry Debtors" }));
  const result = await agent.cycle();
  assert.equal(result.jobs[0].outcome.status, "failed");
  assert.match(backend.finished.get(id(1))!.body.error_message, /did not process the request/);
});

test("STOCK_ITEM: a missing stock group or unit named by the job is created; 'Primary' means top level", async () => {
  const { agent, backend, tally } = await paired();
  backend.queue.push(
    push(1, "STOCK_ITEM", { name: "Cola 1L", parent_group: "Beverage", unit: "kg", hsn_code: "2202", gst_rate: 18, sku: "C1" }),
    push(2, "STOCK_ITEM", { name: "Loose Item", parent_group: "Primary", unit: "kg" }),
    push(3, "STOCK_ITEM", { name: "Odd Item", parent_group: "Beverage", unit: "Bottles" }),
  );
  const result = await agent.cycle();
  assert.deepEqual(result.jobs.map((job) => job.outcome.status), ["synced", "synced", "synced"]);
  assert.ok(tally.stockGroups.includes("Beverage"));
  assert.match(tally.imports[1], /<STOCKGROUP NAME="Beverage" ACTION="Create">/);
  const first = backend.finished.get(id(1))!.body;
  assert.equal(first.tally_response.created_stock_group, "Beverage");
  assert.deepEqual(first.tally_response.fields_not_sent, []);
  assert.deepEqual(first.tally_response.details_stored, ["unit", "sku", "hsn_code", "gst_rate"]);
  assert.equal(/<PARENT>/.test(tally.imports[3]), false, "no PARENT is sent for a top-level item");
  assert.ok(tally.units.some((unit) => unit.name === "Bottles"), "the unit the job names is created before the item");
  assert.equal(backend.finished.get(id(3))!.body.tally_response.created_unit, "Bottles");
  assert.ok(tally.stockItems.some((item) => item.name === "Odd Item"));
});

test("SALES_VOUCHER: an invoice with lines is posted balanced and acknowledged", async () => {
  const { agent, backend, tally } = await paired();
  backend.queue.push(push(1, "SALES_VOUCHER", SALE));
  const result = await agent.cycle();
  assert.equal(result.jobs[0].outcome.status, "synced");
  const xml = tally.imports[0];
  assert.match(xml, /<REPORTNAME>Vouchers<\/REPORTNAME>/);
  assert.match(xml, new RegExp(`<VOUCHER REMOTEID="quickapp-${id(901)}" VCHTYPE="Sales" ACTION="Create" OBJVIEW="Invoice Voucher View">`));
  assert.match(xml, /<DATE>20261209<\/DATE>/);
  assert.match(xml, /<LEDGERNAME>ABC Traders<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes<\/ISPARTYLEDGER><AMOUNT>-250.00<\/AMOUNT>/);
  assert.match(xml, /<STOCKITEMNAME>Widget<\/STOCKITEMNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><RATE>100.00\/Nos<\/RATE><AMOUNT>200.00<\/AMOUNT><ACTUALQTY> 2 Nos<\/ACTUALQTY>/);
  const ack = backend.finished.get(id(1))!.body;
  assert.equal(ack.tally_response.created, 1);
  assert.equal(ack.tally_guid, "1", "TallyPrime's voucher id, as the earlier connector reported it");
  assert.equal(tally.vouchers.length, 1);
});

test("SALES_VOUCHER: discount, rounding and a missing party ledger", async () => {
  const { agent, backend, tally } = await paired();
  backend.queue.push(push(1, "SALES_VOUCHER", {
    ...SALE, party_ledger_name: "Brand New Shop", party_details: { ...SALE.party_details, name: "Brand New Shop" },
    discount_amount: 10.4, total_amount: 240,   // 250 - 10.40 = 239.60, rounded up by 0.40
  }));
  const result = await agent.cycle();
  const outcome = result.jobs[0].outcome;
  assert.equal(outcome.status, "synced");
  assert.equal(outcome.status === "synced" && outcome.note, 'Ledger "Brand New Shop" was created');
  assert.equal(tally.imports.length, 3, "voucher refused, ledger created, voucher sent again");
  assert.match(tally.imports[1], /<LEDGER NAME="Brand New Shop" ACTION="Create">/);
  const xml = tally.imports[2];
  assert.match(xml, /<LEDGERNAME>Discount<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><AMOUNT>-10.40<\/AMOUNT>/);
  assert.match(xml, /<LEDGERNAME>Round Off<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><AMOUNT>0.40<\/AMOUNT>/);
  assert.equal(backend.finished.get(id(1))!.body.tally_response.created_party_ledger, "Brand New Shop");
});

test("SALES_VOUCHER: an invoice that does not add up is refused before anything reaches TallyPrime", async () => {
  const { agent, backend, tally } = await paired();
  backend.queue.push(
    push(1, "SALES_VOUCHER", { ...SALE, total_amount: 300 }),
    push(2, "SALES_VOUCHER", { ...SALE, taxes: [{ name: "GST", value: 5 }] }),
    push(3, "SALES_VOUCHER", { ...SALE, items: [], total_amount: 99.5 }),
  );
  const result = await agent.cycle();
  assert.deepEqual(result.jobs.map((job) => job.outcome.status), ["failed", "failed", "synced"]);
  assert.match(backend.finished.get(id(1))!.body.error_message, /does not add up.*50\.00/);
  assert.match(backend.finished.get(id(2))!.body.error_message, /tax line/);
  assert.equal(tally.imports.length, 1, "only the valid voucher was sent");
  assert.match(tally.imports[0], /OBJVIEW="Accounting Voucher View"/);
  assert.match(tally.imports[0], /<ALLLEDGERENTRIES.LIST><LEDGERNAME>Sales<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><AMOUNT>99.50<\/AMOUNT>/);
});

test("RECEIPT_VOUCHER: posted; a missing ledger is reported, not created", async () => {
  const { agent, backend, tally } = await paired();
  const receipt = { date: "2026-12-09T12:43:21.65+00:00", voucher_number: "RCPT-1", narration: "Cash", party_ledger_name: "ABC Traders", cash_bank_ledger_name: "Cash", amount: 120.5 };
  backend.queue.push(push(1, "RECEIPT_VOUCHER", receipt), push(2, "RECEIPT_VOUCHER", { ...receipt, party_ledger_name: "Nobody" }));
  const result = await agent.cycle();
  assert.deepEqual(result.jobs.map((job) => job.outcome.status), ["synced", "failed"]);
  const xml = tally.imports[0];
  assert.match(xml, /VCHTYPE="Receipt"/);
  assert.match(xml, /<LEDGERNAME>ABC Traders<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes<\/ISPARTYLEDGER><AMOUNT>120.50<\/AMOUNT>/);
  assert.match(xml, /<LEDGERNAME>Cash<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><AMOUNT>-120.50<\/AMOUNT>/);
  assert.equal(backend.finished.get(id(2))!.body.error_message, "Ledger 'Nobody' does not exist!");
  assert.equal(tally.ledgers.some((ledger) => ledger.name === "Nobody"), false);
});

test("sync rules switched off in QuickApp are respected", async () => {
  const { agent, backend, tally } = await paired();
  backend.syncConfig = { sync_interval_seconds: 5, rules: { invoices_app_to_tally: false, receipts_app_to_tally: false, retailers_app_to_tally: false } };
  await agent.cycle(); // picks up the settings
  backend.queue.push(push(1, "SALES_VOUCHER", SALE), push(2, "LEDGER", { name: "Shop", parent_group: "Sundry Debtors" }));
  const result = await agent.cycle();
  assert.deepEqual(result.jobs.map((job) => job.outcome.status), ["failed", "failed"]);
  assert.match(backend.finished.get(id(1))!.body.error_message, /switched off/);
  assert.equal(tally.imports.length, 0);
});

test("TallyPrime closing after a job was claimed: the job is left alone, not failed", async () => {
  const { agent, backend, tally } = await paired();
  await agent.cycle();
  backend.queue.push(push(1, "LEDGER", { name: "Shop", parent_group: "Sundry Debtors" }));
  // The company check of the cycle succeeds; the import is refused the way a closed TallyPrime refuses it.
  tally.onImport = () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9000"), { code: "ECONNREFUSED" }) }); };
  const result = await agent.cycle();
  assert.deepEqual(result.jobs[0].outcome, { status: "failed", error: "TallyPrime could not be reached. QuickApp will send the job again.", willRetry: true });
  assert.equal(backend.callsTo("tally-agent-ack").length, 0, "nothing was acknowledged");
  assert.ok(backend.claimed.has(id(1)), "the job stays claimed until its lease ends");
});

test("a voucher whose answer was lost is failed with a warning and never re-sent", async () => {
  const { agent, backend, tally } = await paired({ tallyExportTimeoutMs: 1000 });
  backend.queue.push(push(1, "RECEIPT_VOUCHER", { date: "2026-12-09", voucher_number: "RCPT-1", party_ledger_name: "ABC Traders", cash_bank_ledger_name: "Cash", amount: 10 }));
  // TallyPrime receives the voucher but its answer never arrives.
  const answer = tally.fetch;
  tally.fetch = async (url, init) => {
    const body = init?.method === "GET" ? "" : new TextDecoder().decode(init?.body as Uint8Array);
    if (!body.includes("Import Data")) return answer(url, init);
    tally.imports.push(body);
    return hangingFetch(url, init);
  };
  const result = await agent.cycle();
  assert.equal(result.jobs[0].outcome.status, "failed");
  assert.match(backend.finished.get(id(1))!.body.error_message, /may or may not have been saved/);
  assert.equal(tally.imports.length, 1);
});

test("unknown job types are failed with a clear reason; a refused credential unpairs", async () => {
  const { agent, backend, tokenStore } = await paired();
  backend.queue.push({ id: id(1), record_type: "PURCHASE_VOUCHER", direction: "APP_TO_TALLY", payload: {} });
  const result = await agent.cycle();
  assert.match(backend.finished.get(id(1))!.body.error_message, /cannot process PURCHASE_VOUCHER/);
  assert.equal(result.jobs[0].outcome.status, "failed");

  backend.token = "replaced";
  await agent.cycle();
  assert.equal(agent.getStatus().backend, "revoked");
  assert.equal(await tokenStore.load(), null);
});

test("a batch that runs past its lease leaves the remaining jobs for the next round", async () => {
  const { agent, backend, tally, advance } = await paired();
  backend.queue.push(push(1, "LEDGER", { name: "Shop 1", parent_group: "Sundry Debtors" }), push(2, "LEDGER", { name: "Shop 2", parent_group: "Sundry Debtors" }));
  const original = tally.onImport;
  tally.onImport = () => { advance(4 * 60_000); return original?.("") ?? null; };
  const result = await agent.cycle();
  assert.equal(result.jobs.length, 1);
  assert.equal(backend.finished.has(id(2)), false);
  assert.ok(backend.claimed.has(id(2)));
});

test("a cloud upgraded to the current contract is noticed", async () => {
  const { agent, backend, stateStore } = await paired();
  await agent.cycle();
  backend.failNext("tally-agent-poll", () => json(400, { error: "company_guid is required", code: "validation_failed" }));
  await assert.rejects(agent.cycle());
  assert.equal((await stateStore.load())!.contract, "current");
});

// ---------------------------------------------------------------------------
// An unstable internet connection
// ---------------------------------------------------------------------------
const lost = async (): Promise<Response> => { throw new TypeError("fetch failed"); };
const RECEIPT = { date: "2026-12-09", voucher_number: "RCPT-1", party_ledger_name: "ABC Traders", cash_bank_ledger_name: "Cash", amount: 10 };

test("a voucher whose confirmation is lost is confirmed again before the next poll, and never sent to TallyPrime twice", async () => {
  const { agent, backend, tally } = await paired();
  tally.ledgers.push({ name: "ABC Traders", parent: "Sundry Debtors" });
  backend.queue.push(push(1, "RECEIPT_VOUCHER", RECEIPT));
  backend.failNext("tally-agent-ack", lost);

  const first = await agent.cycle();
  assert.equal(first.jobs[0].outcome.status, "synced", JSON.stringify(first.jobs[0].outcome));
  assert.match((first.jobs[0].outcome as any).note, /did not confirm this yet/);
  assert.equal(backend.finished.has(id(1)), false);
  const vouchers = tally.vouchers.length;

  backend.calls.length = 0;
  await agent.cycle();
  assert.deepEqual(backend.calls.map((call) => call.endpoint).filter(Boolean), ["tally-agent-ack", "tally-agent-poll"], "the result goes first");
  assert.equal(backend.finished.get(id(1))!.status, "synced");
  assert.equal(tally.vouchers.length, vouchers);

  backend.calls.length = 0;
  await agent.cycle();
  assert.equal(backend.callsTo("tally-agent-ack").length, 0, "sent again once only");
});

test("a kept result holds back the poll for as long as it cannot be delivered", async () => {
  const { agent, backend } = await paired();
  backend.queue.push(push(1, "LEDGER", { name: "New Shop", parent_group: "Sundry Debtors" }));
  backend.failNext("tally-agent-ack", lost);
  await agent.cycle();
  backend.failNext("tally-agent-ack", lost);
  const polls = backend.callsTo("tally-agent-poll").length;
  await assert.rejects(agent.cycle(), (error: any) => error.code === "network_unreachable");
  assert.equal(backend.callsTo("tally-agent-poll").length, polls);
  await agent.cycle();
  assert.equal(backend.finished.get(id(1))!.status, "synced");
  assert.equal(backend.callsTo("tally-agent-poll").length, polls + 1);
});

test("a confirmation that did arrive, while only its answer was lost, is settled quietly", async () => {
  const { agent, backend, lines } = await paired();
  backend.queue.push(push(1, "LEDGER", { name: "New Shop", parent_group: "Sundry Debtors" }));
  backend.failNext("tally-agent-ack", async () => {
    backend.claimed.delete(id(1));
    backend.finished.set(id(1), { status: "synced", body: {} });
    throw new TypeError("fetch failed");
  });
  await agent.cycle();
  await agent.cycle();
  await agent.cycle();
  assert.equal(backend.callsTo("tally-agent-ack").length, 2);
  assert.ok(lines.some((line) => String(JSON.stringify(line)).includes("already had the result")));
});

test("a pull that could not be reported for minutes is left out: QuickApp asks for fresh data", async () => {
  const { agent, backend, advance } = await paired();
  backend.queue.push({ id: id(1), record_type: "RUN_SYNC", direction: "TALLY_TO_APP" });
  backend.failNext("tally-agent-ack", lost);
  await agent.cycle();
  advance(5 * 60_000);
  await agent.cycle();
  assert.equal(backend.callsTo("tally-agent-ack").length, 1);
});

test("a kept result is delivered even while TallyPrime is closed, and forgotten when the agent is disconnected", async () => {
  const closed = await paired();
  closed.backend.queue.push(push(1, "LEDGER", { name: "New Shop", parent_group: "Sundry Debtors" }));
  closed.backend.failNext("tally-agent-ack", lost);
  await closed.agent.cycle();
  closed.tally.companies = [];
  await closed.agent.cycle();
  assert.equal(closed.backend.finished.get(id(1))!.status, "synced");

  const gone = await paired();
  gone.backend.queue.push(push(1, "LEDGER", { name: "New Shop", parent_group: "Sundry Debtors" }));
  gone.backend.failNext("tally-agent-ack", lost);
  await gone.agent.cycle();
  await gone.agent.unpair();
  gone.backend.pairingCode = PAIRING_CODE;
  await gone.agent.pair(PAIRING_CODE);
  await gone.agent.cycle();
  assert.equal(gone.backend.callsTo("tally-agent-ack").length, 1);
});

test("no jobs are fetched while QuickApp gives no sign of life, and a short stall is ridden out", async () => {
  const { agent, backend } = await paired();
  await agent.cycle();
  const polls = backend.callsTo("tally-agent-poll").length;
  backend.failNext("", lost); backend.failNext("", lost);
  await agent.cycle();
  assert.equal(backend.callsTo("tally-agent-poll").length, polls + 1, "the third try got through");
  assert.equal(agent.getStatus().backend, "online");
  for (let i = 0; i < 3; i += 1) backend.failNext("", lost);
  await assert.rejects(agent.cycle(), (error: any) => error.code === "network_unreachable");
  assert.equal(backend.callsTo("tally-agent-poll").length, polls + 1);
  assert.equal(agent.getStatus().backend, "offline");
  assert.ok(backend.callsTo("").every((call) => call.authorization === null), "the sign-of-life request carries no credential");
});

test("import answers: TallyPrime's counters decide, in the shape TallyPrime was seen to send", () => {
  const created = readImportResponse(importResponseXml({ created: 1, lastVchId: 50 }));
  assert.equal(created.ok, true);
  assert.equal(created.lastVchId, "50");
  const altered = readImportResponse(importResponseXml({ altered: 1 }));
  assert.equal(altered.ok, true);
  const refused = readImportResponse(importResponseXml({ exceptions: 1 }, "Ledger 'X' does not exist!"));
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.lineErrors, ["Ledger 'X' does not exist!"]);
  assert.equal(readImportResponse(importResponseXml({})).ok, false, "nothing stored is not a success");
  assert.throws(() => readImportResponse(""), /empty response/);
  assert.throws(() => readImportResponse("<ENVELOPE><BODY></BODY></ENVELOPE>"), /no import result/);
});

test("balances and dates are read conservatively", () => {
  assert.equal(parseLedgerBalance("-1,500.50"), 1500.5);
  assert.equal(parseLedgerBalance("200.00"), -200);
  assert.equal(parseLedgerBalance("300.00 Dr"), 300);
  assert.equal(parseLedgerBalance("300.00 Cr"), -300);
  assert.equal(parseLedgerBalance(""), 0);
  assert.equal(parseLedgerBalance("n/a"), null);
  assert.equal(parseLedgerBalance(null), null);
  assert.equal(parseQuantity(" 10 Nos"), 10);
  assert.equal(parseQuantity("-2.5 kg"), -2.5);
  assert.equal(parseQuantity("Nos"), null);
  assert.equal(tallyDate("2026-04-01"), "20260401");
  assert.throws(() => tallyDate("soon"), /date/);
  assert.match(salesVoucherXml({
    remoteId: "quickapp-x", date: "2026-04-01", voucherNumber: "1", narration: null, party: "A", salesLedger: "Sales",
    total: 10, items: [], otherLines: [], salesAmount: 10,
  }), /<AMOUNT>-10.00<\/AMOUNT>.*<AMOUNT>10.00<\/AMOUNT>/);
});
