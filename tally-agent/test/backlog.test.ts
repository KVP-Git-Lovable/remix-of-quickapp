// Earlier records (src/backlog.ts): an export of QuickApp queue rows that the
// cloud will not hand out again is sent to TallyPrime by the agent, and the
// cloud is told nothing. Simulated cloud and simulated TallyPrime; every name
// and amount is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TallyAgent } from "../src/agent.ts";
import { FileBacklogStore, MemoryBacklogStore, parseBacklog } from "../src/backlog.ts";
import { MemoryStateStore } from "../src/state.ts";
import { MemoryTokenStore } from "../src/tokenStore.ts";
import { captureLogger, FakeClassicBackend, FakeTally, hangingFetch, PAIRING_CODE, TENANT_ID, testConfig } from "./helpers.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OTHER_TENANT = "bbbbbbbb-0000-4000-8000-000000000002";

const LEDGER = (n: number, name: string, extra: Record<string, unknown> = {}) =>
  ({ record_type: "LEDGER", external_id: id(n), payload: { name, parent_group: "Sundry Debtors", address: "1 Road", phone: "100", ...extra } });
const ITEM = (n: number, name: string, extra: Record<string, unknown> = {}) =>
  ({ record_type: "STOCK_ITEM", external_id: id(n), payload: { name, unit: "kg", parent_group: "Primary", hsn_code: "0901", ...extra } });
const SALE = (n: number, party: string, extra: Record<string, unknown> = {}) => ({
  record_type: "SALES_VOUCHER", external_id: id(n),
  payload: {
    date: "2026-12-09", voucher_number: `INV-${n}`, narration: "Order", party_ledger_name: party,
    sales_ledger_name: "Sales", discount_ledger_name: "Discount", round_off_ledger_name: "Round Off",
    discount_amount: 0, total_amount: 300, taxes: [],
    items: [{ stock_item_name: "Tea 1kg", quantity: 3, rate: 100, amount: 300, unit: "kg" }],
    party_details: { name: party, parent_group: "Sundry Debtors" }, ...extra,
  },
});
const RECEIPT = (n: number, party: string) => ({
  record_type: "RECEIPT_VOUCHER", external_id: id(n),
  payload: { date: "2026-12-10", voucher_number: `RCT-${n}`, narration: "Payment", party_ledger_name: party, cash_bank_ledger_name: "Cash", amount: 120 },
});
const file = (records: unknown[], tenant = TENANT_ID) => ({ version: 1, tenant_id: tenant, exported_at: "2026-12-11T00:00:00Z", records });

async function setup(records: unknown[] | null, options: { tenant?: string; config?: Record<string, unknown> } = {}) {
  const backend = new FakeClassicBackend();
  const tally = new FakeTally();
  tally.ledgers.push({ name: "Cash", parent: "Current Assets" });
  tally.units.push({ name: "kg" });
  const backlog = new MemoryBacklogStore(records === null ? null : file(records, options.tenant));
  const stateStore = new MemoryStateStore();
  const tokenStore = new MemoryTokenStore();
  const { logger, lines } = captureLogger();
  const make = () => new TallyAgent({
    // Everything the connector can do, unless a test asks for the default scope.
    config: testConfig({ syncScope: "full", ...options.config }), tokenStore, stateStore, logger, backlog,
    fetch: backend.fetch, tallyFetch: (url, init) => tally.fetch(url, init), sleep: async () => {},
    now: () => new Date("2026-12-11T10:00:00.000Z"),
  });
  const agent = make();
  await agent.pair(PAIRING_CODE);
  return { backend, tally, backlog, lines, agent, make };
}

/** Runs cycles until one sends no earlier record. */
async function drain(agent: TallyAgent, limit = 20) {
  const outcomes: Array<{ id: string; recordType: string; status: string }> = [];
  for (let i = 0; i < limit; i += 1) {
    const result = await agent.cycle();
    const earlier = result.jobs.filter((job) => job.id.startsWith("earlier:"));
    if (!earlier.length) break;
    outcomes.push(...earlier.map((job) => ({ id: job.id, recordType: job.recordType, status: job.outcome.status })));
  }
  return outcomes;
}

test("earlier records reach TallyPrime in dependency order, and QuickApp is told nothing", async () => {
  const { agent, backend, tally, backlog } = await setup([
    RECEIPT(1, "North Stores"), SALE(2, "North Stores"), ITEM(3, "Tea 1kg"), LEDGER(4, "North Stores"),
  ]);
  const outcomes = await drain(agent);

  assert.deepEqual(outcomes.map((o) => o.recordType), ["LEDGER", "STOCK_ITEM", "SALES_VOUCHER", "RECEIPT_VOUCHER"]);
  assert.ok(outcomes.every((o) => o.status === "synced"));
  assert.ok(tally.ledgers.some((ledger) => ledger.name === "North Stores"));
  assert.ok(tally.stockItems.some((item) => item.name === "Tea 1kg"));
  assert.deepEqual(tally.vouchers.map((v) => [v.type, v.remoteId]), [["Sales", `quickapp-${id(2)}`], ["Receipt", `quickapp-${id(1)}`]]);
  assert.equal(backend.callsTo("tally-agent-ack").length, 0, "nothing is acknowledged: the cloud's queue stays as it is");
  assert.deepEqual(Object.values(backlog.progress).map((entry) => entry.status), ["stored", "stored", "stored", "stored"]);

  const imports = tally.imports.length;
  await agent.cycle();
  await agent.cycle();
  assert.equal(tally.imports.length, imports, "a stored record is never sent again");
});

test("an earlier record that says 'alter' is created when the company never had it", async () => {
  const { agent, tally, backlog } = await setup([LEDGER(1, "Hill Traders", { action: "alter" })]);
  await drain(agent);
  assert.ok(tally.ledgers.some((ledger) => ledger.name === "Hill Traders"));
  assert.equal(backlog.progress[`LEDGER:${id(1)}`].status, "stored");
});

test("a record TallyPrime refuses is kept as refused with TallyPrime's reason, and tried again only after a restart", async () => {
  const { agent, tally, backlog, make } = await setup([RECEIPT(1, "Lake Mart"), LEDGER(2, "North Stores")]);
  const outcomes = await drain(agent);
  assert.deepEqual(outcomes.map((o) => o.status), ["synced", "failed"]);
  const entry = backlog.progress[`RECEIPT_VOUCHER:${id(1)}`];
  assert.equal(entry.status, "failed");
  assert.match(entry.message ?? "", /Ledger 'Lake Mart' does not exist/);

  const imports = tally.imports.length;
  await agent.cycle();
  assert.equal(tally.imports.length, imports, "not tried again while the agent keeps running");

  // The ledger is created in TallyPrime and the connector is started again.
  tally.ledgers.push({ name: "Lake Mart", parent: "Sundry Debtors" });
  const restarted = make();
  await restarted.init();
  const again = await drain(restarted);
  assert.deepEqual(again.map((o) => [o.recordType, o.status]), [["RECEIPT_VOUCHER", "synced"]]);
  assert.equal(backlog.progress[`RECEIPT_VOUCHER:${id(1)}`].status, "stored");
});

test("nothing is sent or recorded while TallyPrime cannot be reached", async () => {
  const { agent, tally, backlog } = await setup([LEDGER(1, "North Stores")]);
  await agent.cycle();
  assert.equal(backlog.progress[`LEDGER:${id(1)}`].status, "stored");

  const second = await setup([LEDGER(1, "North Stores")]);
  second.tally.down = true;
  await second.agent.cycle();
  assert.deepEqual(second.backlog.progress, {});
  second.tally.down = false;
  await second.agent.cycle();
  assert.equal(second.backlog.progress[`LEDGER:${id(1)}`].status, "stored");
  assert.ok(tally.imports.length > 0);
});

test("a voucher whose answer was lost is marked uncertain and never sent again", async () => {
  const { agent, tally, backlog, make } = await setup([RECEIPT(1, "ABC Traders")], { config: { tallyExportTimeoutMs: 1000 } });
  const real = tally.fetch;
  tally.fetch = (url, init) => {
    const body = init?.method === "GET" ? "" : typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array);
    return body.includes("Import Data") ? hangingFetch(url, init) : real(url, init);
  };
  await agent.cycle();
  const entry = backlog.progress[`RECEIPT_VOUCHER:${id(1)}`];
  assert.equal(entry.status, "uncertain");
  assert.match(entry.message ?? "", /may or may not have been saved/);

  tally.fetch = real;
  const restarted = make();
  await restarted.init();
  await restarted.cycle();
  assert.equal(tally.vouchers.length, 0, "not re-sent, even after a restart");
});

test("a file exported for another QuickApp company is refused", async () => {
  const { agent, tally, lines, backlog } = await setup([LEDGER(1, "North Stores")], { tenant: OTHER_TENANT });
  await agent.cycle();
  await agent.cycle();
  assert.equal(tally.imports.length, 0);
  assert.deepEqual(backlog.progress, {});
  assert.equal(lines.filter((line) => line.includes("earlier-records file cannot be used")).length, 1, "reported once");
});

test("without a file the agent behaves exactly as before", async () => {
  const { agent, tally } = await setup(null);
  const result = await agent.cycle();
  assert.deepEqual(result.jobs, []);
  assert.equal(tally.imports.length, 0);
});

test("parseBacklog: the last row of a record wins, order is masters first, unknown content is refused", () => {
  const text = JSON.stringify(file([
    RECEIPT(1, "A"), LEDGER(2, "Old name"), ITEM(3, "Tea"), LEDGER(2, "New name"), SALE(4, "A"),
  ]));
  const records = parseBacklog(text, TENANT_ID.toUpperCase());
  assert.deepEqual(records.map((r) => r.recordType), ["LEDGER", "STOCK_ITEM", "SALES_VOUCHER", "RECEIPT_VOUCHER"]);
  assert.equal(records[0].payload.name, "New name");
  assert.equal(records[0].key, `LEDGER:${id(2)}`);

  assert.throws(() => parseBacklog("not json", TENANT_ID), /not valid JSON/);
  assert.throws(() => parseBacklog(JSON.stringify({ version: 2, tenant_id: TENANT_ID, records: [] }), TENANT_ID), /unknown format/);
  assert.throws(() => parseBacklog(text, OTHER_TENANT), /another QuickApp company/);
  assert.throws(() => parseBacklog(JSON.stringify(file([{ record_type: "PAYMENT", external_id: "x", payload: {} }])), TENANT_ID), /cannot read/);
  assert.throws(() => parseBacklog(JSON.stringify(file([{ record_type: "LEDGER", external_id: "x", payload: [] }])), TENANT_ID), /cannot read/);
});

test("FileBacklogStore keeps progress beside the export and survives a restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qtc-backlog-"));
  try {
    const path = join(dir, "earlier-records.json");
    const first = new FileBacklogStore(path);
    assert.equal(await first.load(TENANT_ID), null, "no file, nothing to do");

    await writeFile(path, JSON.stringify(file([LEDGER(1, "North Stores"), LEDGER(2, "South Stores")])), "utf8");
    const snapshot = await first.load(TENANT_ID);
    assert.equal(snapshot!.records.length, 2);
    assert.deepEqual(snapshot!.progress, {});
    await first.mark(`LEDGER:${id(1)}`, { status: "stored", message: null, at: "2026-12-11T10:00:00.000Z" });

    const saved = JSON.parse(await readFile(join(dir, "earlier-records.progress.json"), "utf8"));
    assert.equal(saved.entries[`LEDGER:${id(1)}`].status, "stored");

    const second = new FileBacklogStore(path);
    assert.equal((await second.load(TENANT_ID))!.progress[`LEDGER:${id(1)}`].status, "stored");

    await writeFile(join(dir, "earlier-records.progress.json"), "{ broken", "utf8");
    await assert.rejects(new FileBacklogStore(path).load(TENANT_ID), /progress file cannot be read/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
