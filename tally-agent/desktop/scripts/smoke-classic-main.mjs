// Drives the real application inside Electron for `npm run smoke:classic`.
// Started by smoke-classic.ts, which runs the mock classic QuickApp cloud and
// the mock TallyPrime.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else out.push(path);
  }
  return out;
}

export async function run({ app, prepareApp, startDesktopApp, config }) {
  const checks = [];
  const consoleErrors = [];
  const check = (name, ok, detail = "") => {
    checks.push({ name, ok: !!ok, detail: String(detail ?? "") });
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `  (${detail})`}`);
  };
  const save = (error) => writeFileSync(join(config.out, "result.json"),
    JSON.stringify({ checks, consoleErrors, error: error ? String(error.stack ?? error) : null }, null, 2));

  let desktop;
  try {
    check("only one copy of the application runs", prepareApp());
    desktop = await startDesktopApp({ dataDir: config.dataDir, shutdownTimeoutMs: 5000 });
    const win = desktop.window();
    const contents = win.webContents;
    contents.on("console-message", (event) => {
      if (event.level === "error" || event.level === "warning") consoleErrors.push(`${event.level}: ${event.message}`);
    });
    if (contents.isLoading()) await new Promise((resolve) => contents.once("did-finish-load", resolve));

    const js = (code) => contents.executeJavaScript(code, true);
    const text = (selector) => js(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
    const click = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const fill = (selector, value) => js(`document.querySelector(${JSON.stringify(selector)}).value = ${JSON.stringify(value)}`);
    const waitFor = async (what, code, timeoutMs = 30000) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        if (await js(code)) return true;
        await sleep(150);
      }
      throw new Error(`timed out waiting for: ${what}`);
    };
    const onScreen = (name) => waitFor(`screen ${name}`, `document.body.dataset.screen === ${JSON.stringify(name)}`);
    const pill = (card, label) => waitFor(`${card} to show "${label}"`,
      `document.querySelector("#${card} .pill-label")?.textContent === ${JSON.stringify(label)}`);
    const shot = async (name) => {
      await sleep(400);
      writeFileSync(join(config.out, `${name}.png`), (await contents.capturePage()).toPNG());
    };
    const control = (action) => fetch(`${config.controlUrl}/${action}`, { method: "POST" }).then((response) => response.text());
    const state = async () => JSON.parse(await control("state"));

    if (desktop.service.getSnapshot().settings.supabaseUrl !== config.mockUrl) {
      throw new Error("the application is not using the mock QuickApp; nothing was sent");
    }

    // --- pair with nothing but the pairing code ----------------------------------------
    await onScreen("welcome");
    await click("#welcome-start");
    await onScreen("pairing");
    await fill("#pair-code", config.pairingCode);
    await js(`document.getElementById("pair-form").requestSubmit()`);
    await onScreen("dashboard");
    check("pairing with the classic cloud needs only the pairing code", desktop.service.getSnapshot().paired === true);

    // --- the cloud has no heartbeat function: the application must still connect ---------
    await pill("card-cloud", "Connected");
    await pill("card-tally", "Connected");
    await pill("card-agent", "Running");
    const first = await state();
    check("the missing heartbeat function is tried once, then polling is used", first.heartbeats === 1 && first.polls >= 1, `${first.heartbeats} / ${first.polls}`);
    check("no HTTP 404 is shown", !(await text("#card-cloud")).includes("404"), await text("#card-cloud"));
    check("the dashboard shows the Tally company", (await text("#fact-company")) === "Acme Traders", await text("#fact-company"));
    check("pending jobs are not invented", (await text("#stat-pending")) === "—" && (await text("#stat-pending-note")) === "Not reported by this QuickApp",
      `${await text("#stat-pending")} / ${await text("#stat-pending-note")}`);
    await shot("1-connected");

    // --- Tally -> QuickApp ---------------------------------------------------------------
    await control("pull");
    await waitFor("the pull to be synchronised", `document.getElementById("stat-synced").textContent === "1"`);
    const pulled = (await state()).finished.pull;
    const records = pulled?.body.pulled_records ?? [];
    const debtor = records.find((record) => record.name === "ABC Traders");
    const widget = records.find((record) => record.name === "Widget");
    check("a sync job delivers the masters", pulled?.status === "synced" && records.length > 0, records.length);
    check("ledgers carry their outstanding balance", debtor?.metadata.outstanding_amount === 1500.5, JSON.stringify(debtor?.metadata));
    check("stock items carry their closing stock", widget?.metadata.closing_stock === 12, JSON.stringify(widget?.metadata));

    // --- QuickApp -> Tally ---------------------------------------------------------------
    await control("push");
    await waitFor("the pushes to finish", `document.getElementById("stat-synced").textContent === "5" && document.getElementById("stat-failed").textContent === "1"`);
    const after = await state();
    check("a ledger is created in TallyPrime", after.finished.ledger?.status === "synced" && after.ledgers.includes("Corner Shop"));
    check("a stock item is created in TallyPrime", after.finished.item?.status === "synced" && after.stockItems.includes("Gadget"));
    check("an invoice and a receipt are posted in TallyPrime",
      after.finished.sale?.status === "synced" && after.finished.receipt?.status === "synced" && after.vouchers.join(",") === "Sales,Receipt", after.vouchers.join(","));
    check("TallyPrime's refusal is reported to QuickApp as a failure with its reason",
      after.finished.bad?.status === "failed" && after.finished.bad.body.error_message === "Ledger 'Nobody Known' does not exist!", after.finished.bad?.body.error_message);
    check("no heartbeat is attempted again", after.heartbeats === 1, after.heartbeats);
    await shot("2-after-sync");

    await click(`.nav-item[data-nav="activity"]`);
    await onScreen("activity");
    await waitFor("six activity rows", `document.querySelectorAll("#activity-rows tr").length === 6`);
    const rows = await js(`[...document.querySelectorAll("#activity-rows tr")].map((row) => [...row.cells].map((cell) => cell.textContent).join(" | "))`);
    check("the sync history names each job and its result",
      rows.some((row) => row.includes("Sales invoice to Tally") && row.includes("Successful")) &&
      rows.some((row) => row.includes("Receipt to Tally") && row.includes("Failed") && row.includes("Nobody Known")) &&
      rows.some((row) => row.includes("Sync from Tally") && row.includes("Successful")), rows.join("  //  "));
    await shot("3-activity");

    // --- nothing secret on disk or in the window -------------------------------------------
    const leaks = filesUnder(config.dataDir).filter((path) => {
      const content = readFileSync(path, "latin1");
      return content.includes(config.token) || content.includes(config.pairingCode);
    });
    check("no file in the data folder contains the token or the pairing code", leaks.length === 0, leaks.join(", "));
    const visible = await js(`(async () => JSON.stringify([await window.qtc.getSnapshot(), await window.qtc.listLogs(0), await window.qtc.listActivity()]))()`);
    check("nothing the window can read contains the token or the pairing code",
      !visible.includes("tally_agent_") && !visible.includes(config.pairingCode));
    check("no console errors while using the application", consoleErrors.length === 0, consoleErrors.join(" | "));
    save(null);
  } catch (error) {
    check("the walk-through completed", false, error.message);
    save(error);
  }

  if (desktop) await desktop.controller.requestQuit();
  else app.exit(1);
}
