// The default sync scope ("core"): parties, products, orders without item
// lines and without a discount, and receipts. Also what the connector does
// when a TallyPrime in Educational mode refuses a voucher's date.
// Simulated cloud and simulated TallyPrime; every name and amount is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { TallyAgent } from "../src/agent.ts";
import { MemoryBacklogStore } from "../src/backlog.ts";
import { resolveConfig } from "../src/config.ts";
import { OUT_OF_SCOPE } from "../src/jobs/classic.ts";
import { MemoryStateStore } from "../src/state.ts";
import { displayDate, educationalDates, unitXml } from "../src/tally/import.ts";
import { MemoryTokenStore } from "../src/tokenStore.ts";
import { captureLogger, FakeClassicBackend, FakeTally, PAIRING_CODE, TENANT_ID, testConfig, type ClassicRow } from "./helpers.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function paired(options: { config?: Record<string, unknown>; backlog?: unknown[] } = {}) {
  const backend = new FakeClassicBackend();
  const tally = new FakeTally();
  tally.ledgers.push({ name: "Cash", parent: "Current Assets" });
  const backlog = new MemoryBacklogStore(options.backlog
    ? { version: 1, tenant_id: TENANT_ID, exported_at: "2026-12-11T00:00:00Z", records: options.backlog } : null);
  const { logger, lines } = captureLogger();
  const agent = new TallyAgent({
    config: testConfig(options.config ?? {}), tokenStore: new MemoryTokenStore(), stateStore: new MemoryStateStore(), logger, backlog,
    fetch: backend.fetch, tallyFetch: (url, init) => tally.fetch(url, init), sleep: async () => {},
    now: () => new Date("2026-12-11T10:00:00.000Z"),
  });
  await agent.pair(PAIRING_CODE);
  return { backend, tally, backlog, lines, agent };
}

const push = (n: number, record_type: string, payload: Record<string, unknown>): ClassicRow =>
  ({ id: id(n), record_type, direction: "APP_TO_TALLY", payload, external_id: id(900 + n) });

const ORDER = {
  date: "2026-07-01", voucher_number: "ORD-1", narration: "Order 1", party_ledger_name: "ABC Traders",
  sales_ledger_name: "Sales", discount_ledger_name: "Discount", round_off_ledger_name: "Round Off",
  discount_amount: 0, total_amount: 480, taxes: [], items: [],
  party_details: { name: "ABC Traders", parent_group: "Sundry Debtors" },
};
const RECEIPT = { date: "2026-07-01", voucher_number: "RCPT-1", narration: "Cash", party_ledger_name: "ABC Traders", cash_bank_ledger_name: "Cash", amount: 120 };

test("the scope is core unless the settings say full; anything else is refused", () => {
  assert.equal(testConfig().syncScope, "core");
  assert.equal(testConfig({ syncScope: "full" }).syncScope, "full");
  assert.equal(resolveConfig({ supabaseUrl: "https://example.supabase.co" }, { QTC_SYNC_SCOPE: "full" }).syncScope, "full");
  assert.throws(() => testConfig({ syncScope: "everything" }), /syncScope must be core or full/);
});

test("a product is sent as a stock item, with its unit created once; a vendor's ledger goes under Sundry Creditors", async () => {
  const { agent, backend, tally } = await paired();
  tally.groups.push({ name: "Sundry Creditors", parent: "Current Liabilities" });
  backend.queue.push(
    push(1, "STOCK_ITEM", { name: "Tea 1kg", parent_group: "Primary", unit: "kg", hsn_code: "0902" }),
    push(2, "STOCK_ITEM", { name: "Tea 5kg", parent_group: "Primary", unit: "KG" }),
    push(3, "LEDGER", { name: "Box Maker", parent_group: "Sundry Creditors", phone: "98765 43210", party_kind: "vendor" }),
  );
  const result = await agent.cycle();

  assert.deepEqual(result.jobs.map((job) => job.outcome.status), ["synced", "synced", "synced"]);
  assert.equal(tally.imports.filter((body) => body.includes(unitXml("kg"))).length, 1);
  assert.deepEqual(tally.stockItems.map((item) => item.name), ["Widget", "Tea 1kg", "Tea 5kg"]);
  assert.equal(tally.ledgers.find((ledger) => ledger.name === "Box Maker")?.parent, "Sundry Creditors");
  assert.equal(backend.finished.get(id(1))!.body.tally_response.stock_item_sent, true);
});

test("orders with item lines or a discount are not sent; QuickApp is told why and TallyPrime sees nothing", async () => {
  const { agent, backend, tally } = await paired();
  backend.queue.push(
    push(1, "SALES_VOUCHER", { ...ORDER, total_amount: 200, items: [{ stock_item_name: "Widget", quantity: 2, rate: 100, amount: 200, unit: "Nos" }] }),
    push(2, "SALES_VOUCHER", { ...ORDER, discount_amount: 20 }),
    push(3, "LEDGER", { name: "Transport Charges", parent_group: "Indirect Expenses" }),
  );
  const result = await agent.cycle();

  assert.deepEqual(result.jobs.map((job) => job.outcome.status), ["failed", "failed", "failed"]);
  assert.equal(tally.imports.length, 0);
  assert.equal(backend.finished.get(id(1))!.body.error_message, `${OUT_OF_SCOPE}orders with item lines are not sent`);
  assert.equal(backend.finished.get(id(2))!.body.error_message, `${OUT_OF_SCOPE}orders with a discount are not sent`);
  assert.equal(backend.finished.get(id(3))!.body.error_message, `${OUT_OF_SCOPE}only ledgers under Sundry Debtors and Sundry Creditors are sent`);
  assert.equal(backend.finished.get(id(1))!.body.tally_response.out_of_scope, true);
});

test("a plain order is posted as an accounting voucher; a sales ledger TallyPrime lacks is created under Sales Accounts", async () => {
  const { agent, backend, tally } = await paired();
  tally.ledgers = tally.ledgers.filter((ledger) => ledger.name !== "Sales" && ledger.name !== "ABC Traders");
  backend.queue.push(push(1, "SALES_VOUCHER", ORDER), push(2, "SALES_VOUCHER", { ...ORDER, voucher_number: "ORD-2", date: "2026-07-02" }));
  const result = await agent.cycle();

  assert.deepEqual(result.jobs.map((job) => job.outcome.status), ["synced", "synced"]);
  assert.equal(tally.ledgers.find((ledger) => ledger.name === "Sales")?.parent, "Sales Accounts");
  assert.equal(tally.ledgers.find((ledger) => ledger.name === "ABC Traders")?.parent, "Sundry Debtors");
  assert.equal(tally.vouchers.length, 2);
  const xml = tally.vouchers[0].xml;
  assert.match(xml, /OBJVIEW="Accounting Voucher View"/);
  assert.match(xml, /<LEDGERNAME>ABC Traders<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes<\/ISPARTYLEDGER><AMOUNT>-480.00<\/AMOUNT>/);
  assert.match(xml, /<LEDGERNAME>Sales<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><AMOUNT>480.00<\/AMOUNT>/);
  assert.match(xml, /<DATE>20260701<\/DATE>/, "an accepted date is sent as it is");

  const response = backend.finished.get(id(1))!.body.tally_response;
  assert.equal(response.created_sales_ledger, "Sales");
  assert.equal(response.created_party_ledger, "ABC Traders");
  assert.equal(response.date_sent, undefined);
  assert.equal(backend.finished.get(id(2))!.body.tally_response.created_sales_ledger, null, "created once");
});

test("a receipt is sent only for a retailer that is in TallyPrime; the party is never created", async () => {
  const { agent, backend, tally } = await paired();
  backend.queue.push(push(1, "RECEIPT_VOUCHER", RECEIPT), push(2, "RECEIPT_VOUCHER", { ...RECEIPT, voucher_number: "RCPT-2", party_ledger_name: "Unknown Shop" }));
  const result = await agent.cycle();
  assert.deepEqual(result.jobs.map((job) => job.outcome.status), ["synced", "failed"]);
  assert.equal(backend.finished.get(id(2))!.body.error_message, "Ledger 'Unknown Shop' does not exist!");
  assert.equal(tally.ledgers.some((ledger) => ledger.name === "Unknown Shop"), false);
});

test("Educational mode: a refused date is replaced by the nearest accepted one, and the voucher keeps its own date in the narration", async () => {
  const { agent, backend, tally } = await paired();
  tally.educational = true;
  backend.queue.push(
    push(1, "SALES_VOUCHER", { ...ORDER, date: "2026-07-14" }),
    push(2, "RECEIPT_VOUCHER", { ...RECEIPT, date: "2026-07-20T09:56:27.676878+00:00", narration: null }),
    push(3, "RECEIPT_VOUCHER", { ...RECEIPT, voucher_number: "RCPT-3", date: "2026-07-31" }),
  );
  const result = await agent.cycle();
  assert.deepEqual(result.jobs.map((job) => job.outcome.status), ["synced", "synced", "synced"]);

  const [sale, late, onTime] = tally.vouchers.map((voucher) => voucher.xml);
  assert.match(sale, /<DATE>20260702<\/DATE><EFFECTIVEDATE>20260702<\/EFFECTIVEDATE>/);
  assert.match(sale, /<NARRATION>Order 1 \| Original date: 14-Jul-2026<\/NARRATION>/);
  assert.match(late, /<DATE>20260731<\/DATE>/, "the 20th is nearer to the last day");
  assert.match(late, /<NARRATION>Original date: 20-Jul-2026<\/NARRATION>/);
  assert.match(onTime, /<DATE>20260731<\/DATE>/);
  assert.equal(/Original date/.test(onTime), false, "a date TallyPrime takes is not touched");

  const response = backend.finished.get(id(1))!.body.tally_response;
  assert.equal(response.original_date, "2026-07-14");
  assert.equal(response.date_sent, "2026-07-02");
  assert.match(result.jobs[0].outcome.status === "synced" ? result.jobs[0].outcome.note ?? "" : "", /Dated 02-Jul-2026 in TallyPrime \(Educational mode\); its own date is 14-Jul-2026/);
  assert.equal(tally.imports.length, 5, "each refused voucher is sent exactly once more");
});

test("a licensed TallyPrime gets every voucher on its own date", async () => {
  const { agent, backend, tally } = await paired();
  backend.queue.push(push(1, "RECEIPT_VOUCHER", { ...RECEIPT, date: "2026-07-14" }));
  await agent.cycle();
  assert.match(tally.vouchers[0].xml, /<DATE>20260714<\/DATE>/);
  assert.equal(/Original date/.test(tally.vouchers[0].xml), false);
  assert.equal(tally.imports.length, 1);
});

test("the dates tried for a refused voucher: nearest of the 2nd and the last day; none for the 1st and 2nd", () => {
  assert.deepEqual(educationalDates("2026-07-14"), ["2026-07-02", "2026-07-31"]);
  assert.deepEqual(educationalDates("2026-07-17"), ["2026-07-31", "2026-07-02"]);
  assert.deepEqual(educationalDates("2026-02-20"), ["2026-02-28", "2026-02-02"]);
  assert.deepEqual(educationalDates("2026-06-30"), ["2026-06-02"], "a refused last day falls back to the 2nd");
  assert.deepEqual(educationalDates("2026-07-01"), []);
  assert.deepEqual(educationalDates("2026-07-02"), []);
  assert.equal(displayDate("2026-07-04"), "04-Jul-2026");
});

test("a voucher TallyPrime refuses on every date is reported with TallyPrime's reason", async () => {
  const { agent, backend, tally } = await paired();
  tally.onImport = (body) => body.includes("<VOUCHER ")
    ? "<RESPONSE><CREATED>0</CREATED><ERRORS>0</ERRORS><EXCEPTIONS>1</EXCEPTIONS><LINEERROR>Voucher date is missing for: 'Receipt' voucher RCPT-1.</LINEERROR></RESPONSE>" : null;
  backend.queue.push(push(1, "RECEIPT_VOUCHER", { ...RECEIPT, date: "2026-07-14" }), push(2, "RECEIPT_VOUCHER", { ...RECEIPT, date: "2026-07-01" }));
  const result = await agent.cycle();
  assert.deepEqual(result.jobs.map((job) => job.outcome.status), ["failed", "failed"]);
  assert.match(backend.finished.get(id(1))!.body.error_message, /Voucher date is missing/);
  assert.equal(tally.imports.length, 4, "own date, the 2nd and the last day for the 14th; one attempt for the 1st");
  assert.equal(tally.vouchers.length, 0);
});

test("from TallyPrime: ledgers with what the retailer owes, units, and stock items without a quantity; godowns stay behind", async () => {
  const { agent, backend, tally } = await paired();
  tally.ledgers[0].closing = "-1500.50";
  tally.stockItems[0].closing = " 12 Nos";
  backend.queue.push({ id: id(1), record_type: "RUN_SYNC", direction: "TALLY_TO_APP", payload: { auto: true } });
  const result = await agent.cycle();

  assert.equal(result.jobs[0].outcome.status, "synced");
  const ack = backend.finished.get(id(1))!.body;
  const types = new Set<string>(ack.pulled_records.map((record: any) => record.master_type));
  assert.deepEqual([...types].sort(), ["LEDGER", "STOCK_ITEM", "TAX_LEDGER", "UNIT"]);
  const item = ack.pulled_records.find((record: any) => record.master_type === "STOCK_ITEM");
  assert.equal("closing_stock" in item.metadata || "quantity" in item.metadata, false, "the cloud would write a quantity over QuickApp's stock");
  assert.deepEqual(item.metadata.aliases, []);
  assert.equal(item.metadata.hsn_code, null, "a blank is named");
  const retailer = ack.pulled_records.find((record: any) => record.name === "ABC Traders");
  assert.equal(retailer.metadata.outstanding_amount, 1500.5);
  assert.equal(ack.tally_response.scope, "core");
});

test("earlier records outside the scope are skipped without touching TallyPrime, and counted apart from refusals", async () => {
  const sale = (n: number, extra: Record<string, unknown>) => ({ record_type: "SALES_VOUCHER", external_id: id(n), payload: { ...ORDER, voucher_number: `ORD-${n}`, ...extra } });
  const { agent, tally, backlog, lines } = await paired({ backlog: [
    { record_type: "STOCK_ITEM", external_id: id(1), payload: { name: "Tea 1kg", unit: "kg", parent_group: "Primary", action: "create" } },
    sale(2, {}),
    sale(3, { items: [{ stock_item_name: "Tea 1kg", quantity: 1, rate: 480, amount: 480, unit: "kg" }] }),
    sale(4, { discount_amount: 5 }),
    { record_type: "RECEIPT_VOUCHER", external_id: id(5), payload: RECEIPT },
  ] });
  for (let round = 0; round < 4; round += 1) await agent.cycle();

  assert.deepEqual(Object.fromEntries(Object.entries(backlog.progress).map(([key, entry]) => [key.split(":")[0] + key.slice(-1), entry.status])), {
    STOCK_ITEM1: "stored", SALES_VOUCHER2: "stored", SALES_VOUCHER3: "skipped", SALES_VOUCHER4: "skipped", RECEIPT_VOUCHER5: "stored",
  });
  assert.ok(tally.units.some((unit) => unit.name === "kg"));
  assert.ok(tally.stockItems.some((item) => item.name === "Tea 1kg"));
  assert.deepEqual(tally.vouchers.map((voucher) => voucher.type), ["Sales", "Receipt"]);
  const summary = lines.find((line) => line.includes("nothing left to send")) ?? "";
  assert.match(summary, /"stored":3,"refused":0,"uncertain":0,"outside_scope":2/);
});
