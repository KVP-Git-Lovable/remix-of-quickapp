// Drives the real application inside Electron for `npm run smoke`.
// Started by smoke.ts, which also runs the mock QuickApp and mock TallyPrime.
// It clicks through every screen the way a user would, records what it saw in
// <out>/result.json and saves a screenshot of each screen.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
    // The alerts are recorded here: a walk-through must not put made-up ones into Windows' notification panel.
    const alerts = [];
    desktop = await startDesktopApp({
      dataDir: config.dataDir, shutdownTimeoutMs: 5000, alertWaitMs: 1500, notify: (alert) => alerts.push(alert),
    });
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
    const waitFor = async (what, code, timeoutMs = 25000) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        if (await js(code)) return true;
        await sleep(150);
      }
      throw new Error(`timed out waiting for: ${what}`);
    };
    const onScreen = (name) => waitFor(`screen ${name}`, `document.body.dataset.screen === ${JSON.stringify(name)}`);
    const pill = (card, label, timeoutMs) => waitFor(`${card} to show "${label}"`,
      `document.querySelector("#${card} .pill-label")?.textContent === ${JSON.stringify(label)}`, timeoutMs);
    const shot = async (name) => {
      await sleep(400);
      writeFileSync(join(config.out, `${name}.png`), (await contents.capturePage()).toPNG());
    };
    const banner = (title) => waitFor(`the alert "${title}"`,
      `!document.getElementById("alert").hidden && document.getElementById("alert-title").textContent === ${JSON.stringify(title)}`);
    const control = (action) => fetch(`${config.controlUrl}/${action}`, { method: "POST" }).then((response) => response.text());

    // Nothing below may reach a real backend: stop unless the application is pointed at the mock.
    if (desktop.service.getSnapshot().settings.supabaseUrl !== config.mockUrl) {
      throw new Error("the application is not using the mock QuickApp; nothing was sent");
    }

    // --- A. Welcome -------------------------------------------------------------
    await onScreen("welcome");
    check("welcome screen shows the application version", (await text("#screen-welcome .version")) === `Version ${app.getVersion()}`, await text("#screen-welcome .version"));
    check("the sidebar is hidden on the welcome screen", await js(`document.getElementById("sidebar").hidden`));
    check("the welcome screen does not ask for an address", await js(`document.getElementById("welcome-address-item").hidden`));
    await shot("1-welcome");

    // --- window security, observed from inside the window ------------------------
    const prefs = contents.getLastWebPreferences();
    check("contextIsolation is on", prefs.contextIsolation === true);
    check("nodeIntegration is off", prefs.nodeIntegration === false);
    check("the window is sandboxed", prefs.sandbox === true);
    check("webSecurity is on", prefs.webSecurity === true);
    check("the window has no Node.js APIs", await js(`typeof require === "undefined" && typeof process === "undefined" && typeof module === "undefined" && typeof Buffer === "undefined"`));
    const exposed = await js(`Object.keys(window.qtc).sort().join(",")`);
    check("only the documented functions are exposed to the window",
      exposed === "dismissWelcome,getSnapshot,listActivity,listLogs,onLog,onSnapshot,pair,saveSettings,startAgent,stopAgent,testTally,unpair", exposed);
    check("no console errors while starting", consoleErrors.length === 0, consoleErrors.join(" | "));
    check("the window cannot reach the network", (await js(`fetch("https://example.invalid/").then(() => "reached", () => "blocked")`)) === "blocked");
    check("inline scripts do not run", await js(`(() => { const s = document.createElement("script"); s.textContent = "window.__inline = 1"; document.head.append(s); return window.__inline === undefined; })()`));
    check("the window cannot open another window", await js(`window.open("https://example.invalid/") === null`));
    await js(`void (location.href = "https://example.invalid/")`);
    await sleep(500);
    check("the window cannot navigate away", contents.getURL().startsWith("app://ui/"), contents.getURL());
    consoleErrors.length = 0; // the probes above are expected to be reported

    // --- B. Pairing ---------------------------------------------------------------
    await click("#welcome-start");
    await onScreen("pairing");
    const asked = await js(`[...document.querySelectorAll("#pair-form input")].filter((input) => input.offsetParent !== null).map((input) => input.id).join(",")`);
    check("the pairing screen asks only for the pairing code", asked === "pair-code", asked);
    await shot("2-pairing");

    await fill("#pair-code", "not-a-code");
    await js(`document.getElementById("pair-form").requestSubmit()`);
    await waitFor("format error", `!document.getElementById("pair-message").hidden`);
    check("a badly formed pairing code is refused in the window", (await text("#pair-message")).includes("TALLY-XXXXX"), await text("#pair-message"));

    await fill("#pair-code", "TALLY-000000000000");
    await js(`document.getElementById("pair-form").requestSubmit()`);
    await waitFor("backend error", `document.getElementById("pair-message").textContent.includes("invalid or has expired")`);
    check("a wrong pairing code shows QuickApp's own answer", true);
    check("a failed pairing leaves the connector unpaired", desktop.service.getSnapshot().paired === false);
    await shot("3-pairing-error");

    await fill("#pair-code", config.pairingCode.toLowerCase().replaceAll("-", " - "));
    await js(`document.getElementById("pair-form").requestSubmit()`);
    await onScreen("dashboard");
    check("after pairing the window opens the dashboard", true);
    check("the pairing code is cleared from the window", (await js(`document.getElementById("pair-code").value`)) === "");

    // --- credential ------------------------------------------------------------------
    const credentialPath = join(config.dataDir, "credential.dat");
    const credential = existsSync(credentialPath) ? readFileSync(credentialPath, "utf8") : "";
    check("the credential file exists", credential.length > 0);
    check("the credential is encrypted with the operating system's storage", JSON.parse(credential || "{}").scheme === "electron-safe-storage");
    check("the credential file does not contain the token", !credential.includes("tally_agent_"));
    const leaks = filesUnder(config.dataDir).filter((path) => {
      const content = readFileSync(path, "latin1");
      return content.includes(config.token) || content.includes(config.pairingCode);
    });
    check("no file in the data folder contains the token or the pairing code", leaks.length === 0, leaks.join(", "));
    const visible = await js(`(async () => JSON.stringify([await window.qtc.getSnapshot(), await window.qtc.listLogs(0), await window.qtc.listActivity()]))()`);
    check("nothing the window can read contains the token or the pairing code",
      !visible.includes("tally_agent_") && !visible.includes(config.pairingCode));

    // --- C. Dashboard -------------------------------------------------------------------
    await pill("card-cloud", "Connected");
    await pill("card-tally", "Connected");
    await pill("card-agent", "Running");
    check("the dashboard shows the connected Tally company", (await text("#fact-company")) === "Acme Traders", await text("#fact-company"));
    check("the dashboard shows the agent name", (await text("#dash-sub")) === "Accounts PC", await text("#dash-sub"));
    check("pending jobs come from the heartbeat", (await text("#stat-pending")) === "0", await text("#stat-pending"));
    check("no job is reported before one has run", (await text("#stat-synced")) === "0" && (await text("#stat-last-sync")) === "Never");
    await shot("4-dashboard");

    await control("queue");
    await waitFor("the job to be synchronised", `document.getElementById("stat-synced").textContent === "1"`);
    check("a job queued in QuickApp is pulled and counted", true);
    await shot("5-dashboard-after-sync");

    // --- D. Sync activity ------------------------------------------------------------------
    await click(`.nav-item[data-nav="activity"]`);
    await onScreen("activity");
    await waitFor("one activity row", `document.querySelectorAll("#activity-rows tr").length === 1`);
    const row = await js(`[...document.querySelectorAll("#activity-rows tr td")].map((cell) => cell.textContent)`);
    check("the activity row shows type, status, records and attempts",
      row[1] === "Pull masters" && row[2] === "Successful" && Number(row[3]) > 0 && row[4] === "1 of 3", row.join(" | "));
    await shot("6-activity");

    // --- recovery after a network interruption ------------------------------------------------
    await click(`.nav-item[data-nav="home"]`);
    await onScreen("dashboard");
    await control("down");
    await pill("card-cloud", "Disconnected");
    check("an unreachable QuickApp is shown as disconnected, and the agent keeps trying",
      (await text("#card-agent .pill-label")) === "Reconnecting" && desktop.service.getSnapshot().running);
    await banner("QuickApp connection lost");
    check("the user is told that the connection was lost", alerts.length === 1 && alerts[0].reason === "quickapp_error", JSON.stringify(alerts));
    await shot("7-disconnected");
    await control("up");
    await pill("card-cloud", "Connected");
    check("the agent reconnects by itself", true);
    await banner("Tally sync restored");
    check("the user is told that the connection is back", alerts.length === 2 && alerts[1].state === "restored", JSON.stringify(alerts));
    await shot("7a-restored");
    await waitFor("the restored message to disappear", `document.getElementById("alert").hidden`);
    check("the restored message disappears by itself", true);

    // --- TallyPrime closed, then open without a company ---------------------------------------------
    await control("tally-down");
    await banner("Tally sync interrupted");
    check("closing TallyPrime is reported with its reason", (await text("#alert-message")).includes("Open TallyPrime to resume"), await text("#alert-message"));
    await click(`.nav-item[data-nav="settings"]`);
    await onScreen("settings");
    check("the alert stays visible on other screens", await js(`!document.getElementById("alert").hidden`));
    await click(`.nav-item[data-nav="home"]`);
    await onScreen("dashboard");
    await shot("7b-tally-closed");
    await control("no-company");
    await control("tally-up");
    await banner("Tally sync paused");
    check("a missing company is reported by name", (await text("#alert-message")).includes("Open Acme Traders"), await text("#alert-message"));
    await shot("7c-no-company");
    await control("company");
    await banner("Tally sync restored");
    check("each change was told once", alerts.map((alert) => alert.title).join(", ")
      === "QuickApp connection lost, Tally sync restored, Tally sync interrupted, Tally sync paused, Tally sync restored", alerts.map((alert) => alert.title).join(", "));

    // --- stop / test / start ------------------------------------------------------------------------
    await click("#dash-stop");
    await pill("card-agent", "Stopped");
    check("a stopped agent is not shown as connected", (await text("#card-cloud .pill-label")) === "Not connected");
    await click("#dash-test");
    await waitFor("the Tally test result", `document.getElementById("dash-message").textContent.includes("Acme Traders")`);
    check("Test Tally Connection reports the open company", true);
    await shot("8-stopped");
    await click("#dash-start");
    await pill("card-agent", "Running");

    // --- E. Settings -------------------------------------------------------------------------------------
    await click(`.nav-item[data-nav="settings"]`);
    await onScreen("settings");
    check("the QuickApp address is locked while paired", await js(`document.getElementById("set-url").disabled`));
    check("Start with Windows is offered only by the installed application", await js(`document.getElementById("set-login").disabled`) === !app.isPackaged);
    await js(`document.getElementById("set-autostart").checked = false`);
    await js(`document.getElementById("settings-form").requestSubmit()`);
    await waitFor("settings saved", `document.getElementById("settings-message").textContent === "Settings saved."`);
    const stored = JSON.parse(readFileSync(join(config.dataDir, "desktop.json"), "utf8"));
    check("preferences are stored", stored.autoStartAgent === false && stored.minimizeToTray === true);
    check("saving preferences does not restart the agent", desktop.service.getSnapshot().running);
    await shot("9-settings");

    // --- F. Logs --------------------------------------------------------------------------------------------
    await click(`.nav-item[data-nav="logs"]`);
    await onScreen("logs");
    const logText = await text("#log-lines");
    check("the log viewer shows what happened", logText.includes("Paired with QuickApp") && logText.includes("Job finished"));
    check("the log viewer shows no credential", !logText.includes("tally_agent_a") && !logText.includes(config.pairingCode));
    await shot("10-logs");

    // --- tray ----------------------------------------------------------------------------------------------------
    win.close();
    await sleep(400);
    check("closing the window hides it and keeps the agent running",
      !win.isDestroyed() && !win.isVisible() && desktop.service.getSnapshot().running);
    desktop.controller.trayActions.openDashboard();
    await sleep(400);
    check("Open Dashboard in the tray shows the window again", win.isVisible());

    // --- revocation ---------------------------------------------------------------------------------------------------
    await click(`.nav-item[data-nav="home"]`);
    await onScreen("dashboard");
    await control("revoke");
    await onScreen("pairing");
    check("a revoked credential stops the agent and returns to pairing",
      !desktop.service.getSnapshot().running && (await text("#pair-reason")).includes("revoked"), await text("#pair-reason"));
    check("a replaced pairing is reported at once", alerts.at(-1).title === "Connector disconnected", JSON.stringify(alerts.at(-1)));
    check("the revoked credential is removed from this computer", !existsSync(credentialPath));
    await shot("11-revoked");

    check("no console errors while using the application", consoleErrors.length === 0, consoleErrors.join(" | "));
    save(null);
  } catch (error) {
    check("the walk-through completed", false, error.message);
    save(error);
  }

  // Exit the way the tray's Exit does.
  if (desktop) await desktop.controller.requestQuit();
  else app.exit(1);
}
