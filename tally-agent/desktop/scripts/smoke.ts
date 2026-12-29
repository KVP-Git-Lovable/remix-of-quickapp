// `npm run smoke`: launches the real application in Electron against a mock
// QuickApp and a mock TallyPrime on this computer, walks through every screen,
// and reports what it saw. Nothing leaves this machine, and the application's
// real data folder is not touched (a temporary one is used).
//
// Screenshots and result.json go to desktop/smoke-output (or QTC_SMOKE_OUT).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { TOKEN } from "../../test/helpers.ts";
import { startMock } from "./mock-backend.ts";

const desktop = resolve(import.meta.dirname, "..");
const out = resolve(process.env.QTC_SMOKE_OUT ?? join(desktop, "smoke-output"));
const work = mkdtempSync(join(tmpdir(), "qtc-smoke-"));
const dataDir = join(work, "data");
const appDir = join(work, "app");
mkdirSync(out, { recursive: true });
rmSync(join(out, "result.json"), { force: true });
mkdirSync(dataDir, { recursive: true });
mkdirSync(appDir, { recursive: true });

const mock = await startMock({ port: 0, tallyPort: 0, heartbeatSeconds: 5 });
// The mock TallyPrime listens on its own port; the application is told through its normal settings file.
// The settings file also names the mock QuickApp, which takes the place of the address built into the application.
writeFileSync(join(dataDir, "config.json"), JSON.stringify({ tallyPort: mock.tallyPort, supabaseUrl: mock.url, agentName: "Accounts PC" }));

const companies = mock.tally.companies;
const actions: Record<string, (() => unknown) | undefined> = {
  "/queue": () => { mock.queueJob(); },
  "/down": () => mock.setDown(true),
  "/up": () => mock.setDown(false),
  "/revoke": () => mock.revoke(),
  "/tally-down": () => mock.setTallyDown(true),
  "/tally-up": () => mock.setTallyDown(false),
  "/no-company": () => { mock.tally.companies = []; },
  "/company": () => { mock.tally.companies = companies; },
};
const control = createServer(async (request, response) => {
  const action = actions[request.url ?? ""];
  if (action) await action();
  response.writeHead(action ? 200 : 404).end(action ? "ok" : "unknown");
});
await new Promise<void>((done) => control.listen(0, "127.0.0.1", done));
const controlUrl = `http://127.0.0.1:${(control.address() as AddressInfo).port}`;

// A throw-away application folder whose entry point starts the built application and then drives it.
const manifest = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
writeFileSync(join(appDir, "package.json"), JSON.stringify({
  name: manifest.name, productName: manifest.productName, version: manifest.version, type: "module", main: "main.mjs",
}));
const config = {
  out, dataDir, mockUrl: mock.url, controlUrl, pairingCode: mock.pairingCode, token: TOKEN,
};
writeFileSync(join(appDir, "main.mjs"), [
  `import { app } from "electron";`,
  `import { prepareApp, startDesktopApp } from ${JSON.stringify(pathToFileURL(join(desktop, "dist", "desktop", "src", "main", "bootstrap.js")).href)};`,
  `import { run } from ${JSON.stringify(pathToFileURL(join(desktop, "scripts", "smoke-main.mjs")).href)};`,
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
} catch {
  console.error("The application did not write a result");
}
try { rmSync(work, { recursive: true, force: true }); } catch { /* Windows may still hold a file for a moment */ }

console.log(`\n${total - failed} of ${total} checks passed; the application exited with code ${exitCode}. Screenshots: ${out}`);
process.exitCode = failed === 0 && exitCode === 0 ? 0 : 1;
