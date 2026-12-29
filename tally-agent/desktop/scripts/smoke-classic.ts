// `npm run smoke:classic`: the real application in Electron against a mock of
// the CLASSIC QuickApp cloud (no heartbeat function; jobs in both directions)
// and a mock TallyPrime, all on this computer. It checks that the application
// connects, pulls balances and writes a ledger, a stock item, an invoice and a
// receipt. Nothing leaves this machine; a temporary data folder is used.
//
// Screenshots and result.json go to desktop/smoke-output/classic.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FakeClassicBackend, TOKEN } from "../../test/helpers.ts";
import { startMock } from "./mock-backend.ts";

const desktop = resolve(import.meta.dirname, "..");
const out = resolve(process.env.QTC_SMOKE_OUT ?? join(desktop, "smoke-output", "classic"));
const work = mkdtempSync(join(tmpdir(), "qtc-smoke-classic-"));
const dataDir = join(work, "data");
const appDir = join(work, "app");
mkdirSync(out, { recursive: true });
rmSync(join(out, "result.json"), { force: true });
mkdirSync(dataDir, { recursive: true });
mkdirSync(appDir, { recursive: true });

const mock = await startMock({ port: 0, tallyPort: 0, heartbeatSeconds: 5, classic: true });
const backend = mock.backend as FakeClassicBackend;
// Invented books for the pretend TallyPrime.
mock.tally.ledgers[0].closing = "-1500.50";
mock.tally.ledgers.push({ name: "Cash", parent: "Current Assets" }, { name: "Round Off", parent: "Sales Accounts" }, { name: "Discount", parent: "Sales Accounts" });
mock.tally.stockItems[0].closing = " 12 Nos";
writeFileSync(join(dataDir, "config.json"), JSON.stringify({ tallyPort: mock.tallyPort, supabaseUrl: mock.url, agentName: "Accounts PC", syncScope: "full" })); // the walk-through covers everything the connector can do

const ids: Record<string, string> = {};
const actions: Record<string, (() => void) | undefined> = {
  "/pull": () => { ids.pull = mock.queueClassic({ record_type: "RUN_SYNC", direction: "TALLY_TO_APP", payload: { auto: true } }); },
  "/push": () => {
    ids.ledger = mock.queueClassic({ record_type: "LEDGER", direction: "APP_TO_TALLY", payload: { action: "create", name: "Corner Shop", parent_group: "Sundry Debtors", address: "1 Road", phone: "100" } });
    ids.item = mock.queueClassic({ record_type: "STOCK_ITEM", direction: "APP_TO_TALLY", payload: { action: "create", name: "Gadget", parent_group: "Primary", unit: "Nos", hsn_code: "1234", gst_rate: 18, sku: "G1" } });
    ids.sale = mock.queueClassic({ record_type: "SALES_VOUCHER", direction: "APP_TO_TALLY", payload: {
      date: "2026-12-09", voucher_number: "INV-1", party_ledger_name: "Corner Shop", sales_ledger_name: "Sales", discount_amount: 0,
      discount_ledger_name: "Discount", round_off_ledger_name: "Round Off", total_amount: 200, narration: "Order 1", taxes: [],
      items: [{ stock_item_name: "Gadget", quantity: 2, rate: 100, amount: 200, unit: "Nos" }],
      party_details: { name: "Corner Shop", parent_group: "Sundry Debtors" },
    } });
    ids.receipt = mock.queueClassic({ record_type: "RECEIPT_VOUCHER", direction: "APP_TO_TALLY", payload: {
      date: "2026-12-09T10:00:00+05:30", voucher_number: "RCPT-1", party_ledger_name: "Corner Shop", cash_bank_ledger_name: "Cash", amount: 200, narration: "Cash",
    } });
    ids.bad = mock.queueClassic({ record_type: "RECEIPT_VOUCHER", direction: "APP_TO_TALLY", payload: {
      date: "2026-12-09", voucher_number: "RCPT-2", party_ledger_name: "Nobody Known", cash_bank_ledger_name: "Cash", amount: 5,
    } });
  },
};
const control = createServer((request, response) => {
  const url = request.url ?? "";
  if (url === "/state") {
    // What the mock cloud and the mock TallyPrime ended up with, for the checks.
    const finished = Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, backend.finished.get(id) ?? null]));
    response.writeHead(200, { "Content-Type": "application/json" });
    return void response.end(JSON.stringify({
      finished, heartbeats: backend.callsTo("tally-agent-heartbeat").length, polls: backend.callsTo("tally-agent-poll").length,
      ledgers: mock.tally.ledgers.map((ledger) => ledger.name), stockItems: mock.tally.stockItems.map((item) => item.name),
      vouchers: mock.tally.vouchers.map((voucher) => voucher.type),
    }));
  }
  const action = actions[url];
  if (action) action();
  response.writeHead(action ? 200 : 404).end(action ? "ok" : "unknown");
});
await new Promise<void>((done) => control.listen(0, "127.0.0.1", done));
const controlUrl = `http://127.0.0.1:${(control.address() as AddressInfo).port}`;

const manifest = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
writeFileSync(join(appDir, "package.json"), JSON.stringify({
  name: manifest.name, productName: manifest.productName, version: manifest.version, type: "module", main: "main.mjs",
}));
const config = { out, dataDir, mockUrl: mock.url, controlUrl, pairingCode: mock.pairingCode, token: TOKEN };
writeFileSync(join(appDir, "main.mjs"), [
  `import { app } from "electron";`,
  `import { prepareApp, startDesktopApp } from ${JSON.stringify(pathToFileURL(join(desktop, "dist", "desktop", "src", "main", "bootstrap.js")).href)};`,
  `import { run } from ${JSON.stringify(pathToFileURL(join(desktop, "scripts", "smoke-classic-main.mjs")).href)};`,
  `app.setPath("userData", ${JSON.stringify(join(work, "electron"))});`,
  `run({ app, prepareApp, startDesktopApp, config: ${JSON.stringify(config)} });`,
].join("\n"));

const electronPath = createRequire(import.meta.url)("electron") as string;
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electronPath, [appDir], { env, stdio: "inherit" });
const timer = setTimeout(() => { console.error("The walk-through did not finish in time"); child.kill(); }, 180_000);

const exitCode: number | null = await new Promise((done) => child.once("exit", (code) => done(code)));
clearTimeout(timer);
await mock.close();
control.close();
control.closeAllConnections();

let failed = 1;
let total = 0;
try {
  const result = JSON.parse(readFileSync(join(out, "result.json"), "utf8"));
  total = result.checks.length;
  failed = result.checks.filter((item: { ok: boolean }) => !item.ok).length;
  if (result.error) console.error(result.error);
  // Known only after the application has exited: the last thing it told QuickApp.
  const reports = backend.callsTo("tally-agent-status").map((call) => `${call.body.state} ${call.body.reason ?? ""}`.trim());
  const reported = reports.includes("ok") && reports.at(-1) === "closed connector_closed";
  total += 1;
  if (!reported) failed += 1;
  console.log(`${reported ? "ok  " : "FAIL"} QuickApp was told that the connection works, and at the end that the connector was closed`);
} catch {
  console.error("The application did not write a result");
}
try { rmSync(work, { recursive: true, force: true }); } catch { /* Windows may still hold a file for a moment */ }

console.log(`\n${total - failed} of ${total} checks passed; the application exited with code ${exitCode}. Screenshots: ${out}`);
process.exitCode = failed === 0 && exitCode === 0 ? 0 : 1;
