// Agent lifecycle, pairing flow, dashboard status updates, window/tray
// behaviour and application shutdown, as the desktop application drives them.
import test from "node:test";
import assert from "node:assert/strict";
import { MemoryTokenStore, type TokenStore } from "../../src/tokenStore.ts";
import { JOB_ID, PAIRING_CODE, refusedFetch, TOKEN } from "../../test/helpers.ts";
import { HIDDEN_ARG } from "../src/main/autostart.ts";
import { TrayController, type TrayLike, type TrayMenuItem } from "../src/main/tray.ts";
import { agentStatus, cloudStatus, tallyStatus } from "../src/shared/view.ts";
import { setupDesktop, until } from "./helpers.ts";

const PAIR = { pairingCode: PAIRING_CODE, agentName: "Accounts PC", supabaseUrl: "https://example.supabase.co" };

async function pairedDesktop(options: Parameters<typeof setupDesktop>[0] = {}) {
  const context = setupDesktop(options);
  await context.controller.init();
  assert.deepEqual(await context.controller.pair(PAIR), { ok: true });
  await until(() => context.clock.sleeps.length === 1, "the first cycle after pairing");
  return context;
}

// ---- pairing flow ---------------------------------------------------------------
test("pairing: the credential is stored, the agent starts, and nothing returned or sent contains the credential", async () => {
  const { controller, tokenStore, window, service, preferences, logs } = await pairedDesktop();
  assert.equal(await tokenStore.load(), TOKEN);
  assert.equal(service.getSnapshot().running, true, "the agent starts by itself after pairing");
  assert.equal(preferences.get().welcomeDismissed, true);

  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.service.paired, true);
  assert.equal(snapshot.service.settings.agentName, "Accounts PC");
  const everything = JSON.stringify([snapshot, window.sent, controller.listLogs(0), controller.listActivity(), logs.entries()]);
  assert.equal(everything.includes(TOKEN), false);
  assert.equal(everything.includes("tally_agent_"), false);
  assert.equal(everything.includes(PAIRING_CODE), false);
});

test("pairing: an installed application needs nothing but the pairing code", async () => {
  const { controller, backend, service, stored, tokenStore, clock } = setupDesktop({ builtInAddress: "https://example.supabase.co" });
  await controller.init();
  const before = controller.getSnapshot();
  assert.equal(before.app.addressBuiltIn, true);
  assert.equal(before.service.configured, true, "the application is ready to pair as installed");
  assert.equal(before.service.settings.supabaseUrl, "https://example.supabase.co");

  assert.deepEqual(await controller.pair({ pairingCode: PAIRING_CODE, agentName: before.service.settings.agentName, supabaseUrl: "" }), { ok: true });
  await until(() => clock.sleeps.length === 1, "the first cycle after pairing");
  assert.equal(await tokenStore.load(), TOKEN);
  assert.equal(backend.callsTo("tally-agent-pair").length, 1);
  assert.equal(service.getSnapshot().running, true);
  assert.equal(stored.read().supabaseUrl, undefined, "the built-in address is not copied into the settings file");
  await controller.stopAgent();
});

test("pairing: the window cannot point an installed application at another address", async () => {
  const { controller, backend, service } = setupDesktop({ builtInAddress: "https://example.supabase.co" });
  await controller.init();
  const elsewhere = "https://elsewhere.example.com";

  const paired = await controller.pair({ ...PAIR, supabaseUrl: elsewhere });
  assert.equal(paired.ok === false && paired.code, "address_built_in");
  assert.equal(backend.calls.length, 0, "the pairing code is not sent anywhere");

  const saved = await controller.saveSettings({ supabaseUrl: elsewhere });
  assert.equal(saved.ok === false && saved.code, "address_built_in");
  const cleared = await controller.saveSettings({ supabaseUrl: "" });
  assert.equal(cleared.ok === false && cleared.code, "address_built_in");
  assert.equal(service.getSnapshot().settings.supabaseUrl, "https://example.supabase.co");

  // Naming the address it already has is not a change.
  assert.deepEqual(await controller.saveSettings({ supabaseUrl: "https://example.supabase.co", tallyPort: 9100 }), { ok: true });
  assert.equal(service.getSnapshot().settings.tallyPort, 9100);
});

test("pairing: without any address the request is refused before the code is sent", async () => {
  const { controller, backend } = setupDesktop({ config: {} });
  await controller.init();
  assert.equal(controller.getSnapshot().app.addressBuiltIn, false);
  const result = await controller.pair({ ...PAIR, supabaseUrl: "" });
  assert.equal(result.ok === false && result.code, "not_configured");
  assert.equal(backend.calls.length, 0);
});

test("pairing fails closed when the operating system cannot encrypt the credential", async () => {
  const { controller, backend, tokenStore } = setupDesktop({ secureStorage: false });
  await controller.init();
  assert.equal(controller.getSnapshot().secureStorage, false);
  const result = await controller.pair(PAIR);
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.code, "token_store_unavailable");
  assert.equal(backend.callsTo("tally-agent-pair").length, 0, "the pairing code is not spent");
  assert.equal(await tokenStore.load(), null);
  assert.equal(controller.getSnapshot().service.paired, false);
});

test("pairing fails closed when checking for encryption itself fails", async () => {
  const { controller, backend } = setupDesktop({ secureStorage: () => { throw new Error("no keychain"); } });
  await controller.init();
  const result = await controller.pair(PAIR);
  assert.equal(result.ok === false && result.code, "token_store_unavailable");
  assert.equal(backend.calls.length, 0);
});

test("pairing: QuickApp's refusal is passed on and the connector stays unpaired", async () => {
  const { controller, service } = setupDesktop();
  await controller.init();
  const result = await controller.pair({ ...PAIR, pairingCode: "TALLY-000000000000" });
  assert.deepEqual(result, { ok: false, code: "invalid_pairing_code", message: "Pairing code is invalid or has expired" });
  assert.equal(service.getSnapshot().paired, false);
  assert.equal(service.getSnapshot().running, false);
});

test("pairing: an unreachable QuickApp is reported, not hidden", async () => {
  const { controller, backend } = setupDesktop();
  await controller.init();
  backend.failNext("tally-agent-pair", () => refusedFetch(""));
  const result = await controller.pair(PAIR);
  assert.deepEqual(result, { ok: false, code: "network_unreachable", message: "QuickApp could not be reached" });
});

// ---- agent lifecycle ---------------------------------------------------------------
test("lifecycle: a paired connector starts its agent when the application opens, if the user wants that", async () => {
  const first = await pairedDesktop();
  await first.controller.stopAgent();

  // The same stores, a new application start.
  for (const [autoStartAgent, expected] of [[true, true], [false, false]] as const) {
    const next = setupDesktop({ tokenStore: first.tokenStore, preferences: { autoStartAgent } });
    await next.stateStore.save((await first.stateStore.load())!);
    next.backend.token = TOKEN;
    await next.controller.init();
    assert.equal(next.service.getSnapshot().paired, true);
    assert.equal(next.service.getSnapshot().running, expected);
    if (!expected) assert.equal(next.service.getSnapshot().tallyCheck?.status ?? "pending", "pending", "a Tally check was started instead");
    await next.controller.stopAgent();
  }
});

test("lifecycle: start and stop are reported truthfully and are safe to repeat", async () => {
  const { controller, service, backend, clock } = await pairedDesktop();
  assert.deepEqual(await controller.startAgent(), { ok: true }, "starting a running agent is not an error");
  assert.equal(backend.callsTo("tally-agent-heartbeat").length, 1, "and does not start a second loop");

  assert.deepEqual(await controller.stopAgent(), { ok: true });
  assert.equal(service.getSnapshot().running, false);
  assert.deepEqual(await controller.stopAgent(), { ok: true });

  assert.deepEqual(await controller.startAgent(), { ok: true });
  await until(() => clock.sleeps.length === 2, "a cycle after restarting");
  assert.equal(service.getSnapshot().running, true);
  await controller.stopAgent();
});

test("lifecycle: starting without pairing or without an address is refused with the reason", async () => {
  const unpaired = setupDesktop();
  await unpaired.controller.init();
  const first = await unpaired.controller.startAgent();
  assert.equal(first.ok === false && first.code, "not_paired");

  const unconfigured = setupDesktop({ config: {} });
  await unconfigured.controller.init();
  const second = await unconfigured.controller.startAgent();
  assert.equal(second.ok === false && second.code, "not_configured");
  assert.equal(cloudStatus(unconfigured.controller.getSnapshot()).label, "Not configured");
});

test("lifecycle: disconnecting stops the agent and removes the credential", async () => {
  const { controller, service, tokenStore, backend, clock } = await pairedDesktop();
  assert.deepEqual(await controller.unpair(), { ok: true });
  assert.equal(await tokenStore.load(), null);
  assert.equal(service.getSnapshot().running, false);
  assert.equal(service.getSnapshot().paired, false);
  const before = backend.calls.length;
  clock.release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(backend.calls.length, before);
});

// ---- dashboard status updates ---------------------------------------------------------
test("dashboard: every status the window is sent follows the agent's real state", async () => {
  const { controller, window, backend, tally, clock } = setupDesktop();
  await controller.init();
  await until(() => window.lastSnapshot().service.tallyCheck !== null, "the first Tally check");
  let snapshot = window.lastSnapshot();
  assert.equal(cloudStatus(snapshot).label, "Not paired");
  assert.equal(agentStatus(snapshot).label, "Not paired");
  assert.equal(tallyStatus(snapshot).label, "Connected");
  assert.equal(tallyStatus(snapshot).company, "Acme Traders");
  assert.equal(snapshot.service.pendingJobs, null, "nothing is claimed about QuickApp before a heartbeat");

  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  await controller.pair(PAIR);
  await until(() => clock.sleeps.length === 1, "the first cycle");
  snapshot = window.lastSnapshot();
  assert.equal(cloudStatus(snapshot).label, "Connected");
  assert.equal(agentStatus(snapshot).label, "Running");
  assert.equal(snapshot.service.activity.synced, 1);
  assert.equal(snapshot.service.activity.failed, 0);
  assert.equal(snapshot.service.agent?.lastHeartbeatAt, "2026-12-10T10:00:00.000Z");
  assert.ok(window.snapshots().some((item) => agentStatus(item).label === "Synchronising"), "the window was told while the job ran");

  // TallyPrime closes, then QuickApp becomes unreachable.
  tally.down = true;
  clock.release();
  await until(() => clock.sleeps.length === 2, "the cycle with TallyPrime closed");
  snapshot = window.lastSnapshot();
  assert.equal(tallyStatus(snapshot).label, "Not reachable");
  assert.equal(cloudStatus(snapshot).label, "Connected");

  backend.failNext("tally-agent-heartbeat", () => refusedFetch(""));
  clock.release();
  await until(() => clock.sleeps.length === 3, "the failed cycle");
  snapshot = window.lastSnapshot();
  assert.equal(cloudStatus(snapshot).label, "Disconnected");
  assert.equal(cloudStatus(snapshot).tone, "bad");
  assert.equal(agentStatus(snapshot).label, "Reconnecting");

  tally.down = false;
  clock.release();
  await until(() => clock.sleeps.length === 4, "recovery");
  snapshot = window.lastSnapshot();
  assert.equal(cloudStatus(snapshot).label, "Connected");
  assert.equal(tallyStatus(snapshot).label, "Connected");
  assert.equal(agentStatus(snapshot).label, "Running");

  await controller.stopAgent();
  snapshot = window.lastSnapshot();
  assert.equal(agentStatus(snapshot).label, "Stopped");
  assert.equal(cloudStatus(snapshot).label, "Not connected", "a stopped agent is never shown as connected");
});

test("dashboard: a revoked credential is shown as revoked and the agent stops", async () => {
  const { window, backend, clock, service, tokenStore } = await pairedDesktop();
  backend.token = `tally_agent_${"cd".repeat(32)}`;
  clock.release();
  await until(() => !service.getSnapshot().running, "the agent to stop");
  const snapshot = window.lastSnapshot();
  assert.equal(snapshot.service.paired, false);
  assert.equal(cloudStatus(snapshot).label, "Credential revoked");
  assert.equal(agentStatus(snapshot).label, "Not paired");
  assert.equal(await tokenStore.load(), null);
});

test("dashboard: log lines reach the window without credentials", async () => {
  const { window, logger, controller } = await pairedDesktop();
  logger.info("debugging", { authorization: `Bearer ${TOKEN}`, note: `code ${PAIRING_CODE}` });
  const lines = window.sent.filter((item) => item.channel === "qtc:log").map((item) => (item.payload as { line: string }).line);
  assert.ok(lines.some((line) => line.includes("Paired with QuickApp")));
  assert.equal(lines.join("\n").includes(TOKEN), false);
  assert.equal(lines.join("\n").includes(PAIRING_CODE), false);
  assert.ok(controller.listLogs(0).length >= lines.length);
  const last = controller.listLogs(0).at(-1)!;
  assert.deepEqual(controller.listLogs(last.seq), []);
});

// ---- settings ---------------------------------------------------------------------------
test("settings: only what changed is applied, and preferences do not restart the agent", async () => {
  const { controller, backend, preferences, service, configSource } = await pairedDesktop();
  const heartbeats = () => backend.callsTo("tally-agent-heartbeat").length;
  const before = heartbeats();
  assert.deepEqual(await controller.saveSettings({
    supabaseUrl: "https://example.supabase.co", tallyPort: 9000, agentName: "Accounts PC", autoStartAgent: false, minimizeToTray: false,
  }), { ok: true });
  assert.equal(heartbeats(), before, "unchanged agent settings do not restart the agent");
  assert.equal(preferences.get().autoStartAgent, false);
  assert.equal(preferences.get().minimizeToTray, false);
  assert.equal(service.getSnapshot().running, true);

  assert.deepEqual(await controller.saveSettings({ tallyPort: 9100 }), { ok: true });
  assert.equal(configSource.read().tallyPort, 9100);
  assert.equal(controller.getSnapshot().service.settings.tallyPort, 9100);
  await until(() => heartbeats() > before, "the agent to restart with the new port");

  const locked = await controller.saveSettings({ supabaseUrl: "https://elsewhere.example.com" });
  assert.equal(locked.ok === false && locked.code, "paired_address_locked");
  await controller.stopAgent();
});

test("settings: Start with Windows is set in Windows itself and read back from it", async () => {
  const { controller, loginApp, preferences } = setupDesktop({ packaged: true });
  await controller.init();
  assert.equal(controller.getSnapshot().startWithWindowsAvailable, true);
  assert.deepEqual(await controller.saveSettings({ startWithWindows: true }), { ok: true });
  assert.deepEqual(loginApp.calls, [{ openAtLogin: true, args: [HIDDEN_ARG] }]);
  assert.equal(controller.getSnapshot().preferences.startWithWindows, true);
  assert.equal(preferences.get().startWithWindows, true);

  loginApp.openAtLogin = false; // the user switched it off in Task Manager
  assert.equal(controller.getSnapshot().preferences.startWithWindows, false);

  const source = setupDesktop({ packaged: false });
  await source.controller.init();
  assert.equal(source.controller.getSnapshot().startWithWindowsAvailable, false);
  const refused = await source.controller.saveSettings({ startWithWindows: true });
  assert.equal(refused.ok === false && refused.code, "autostart_unavailable");
  assert.deepEqual(source.loginApp.calls, [], "the development copy of Electron is never registered");
});

// ---- window, tray and shutdown ---------------------------------------------------------------
class FakeTray implements TrayLike {
  tooltip = "";
  menus: TrayMenuItem[][] = [];
  balloons: string[] = [];
  destroyed = false;
  listeners = new Map<string, () => void>();
  setToolTip(text: string) { this.tooltip = text; }
  setContextMenu(menu: unknown) { this.menus.push(menu as TrayMenuItem[]); }
  on(event: "click" | "double-click", listener: () => void) { this.listeners.set(event, listener); }
  displayBalloon(options: { content: string }) { this.balloons.push(options.content); }
  destroy() { this.destroyed = true; }
  item(id: string): TrayMenuItem { return this.menus.at(-1)!.find((entry) => entry.id === id)!; }
}

function withTray(context: ReturnType<typeof setupDesktop>) {
  const tray = new FakeTray();
  context.controller.attachTray(new TrayController({
    createTray: () => tray, buildMenu: (template) => template, actions: context.controller.trayActions,
  }));
  return tray;
}

test("tray: the menu follows the agent's state and its actions work", async () => {
  const context = await pairedDesktop();
  const { controller, service, window } = context;
  const tray = withTray(context);
  assert.equal(tray.tooltip, "QuickApp Tally Connector — Running");
  assert.deepEqual(tray.menus.at(-1)!.map((item) => item.label ?? "-"), [
    "Agent: Running", "-", "Open Dashboard", "Start Agent", "Stop Agent", "-", "Exit",
  ]);
  assert.equal(tray.item("start").enabled, false);
  assert.equal(tray.item("stop").enabled, true);

  tray.item("stop").click!();
  await until(() => !service.getSnapshot().running, "Stop Agent from the tray");
  assert.equal(tray.tooltip, "QuickApp Tally Connector — Stopped");
  assert.equal(tray.item("start").enabled, true);
  assert.equal(tray.item("stop").enabled, false);

  tray.item("start").click!();
  await until(() => service.getSnapshot().running, "Start Agent from the tray");
  assert.equal(tray.item("stop").enabled, true);

  window.visible = false;
  tray.item("open").click!();
  assert.equal(window.visible, true);
  window.visible = false;
  tray.listeners.get("double-click")!();
  assert.equal(window.visible, true);
  await controller.stopAgent();
});

test("window: closing it hides it in the tray and the agent keeps running", async () => {
  const context = await pairedDesktop();
  const { controller, service, window, quits, preferences } = context;
  const tray = withTray(context);

  assert.equal(controller.handleWindowClose(), "hide");
  assert.equal(window.visible, false);
  assert.equal(service.getSnapshot().running, true);
  assert.deepEqual(quits, []);
  assert.equal(tray.balloons.length, 1, "the user is told once that the application is still running");
  assert.equal(preferences.get().trayNoticeShown, true);

  window.show();
  assert.equal(controller.handleWindowClose(), "hide");
  assert.equal(tray.balloons.length, 1);
  await controller.stopAgent();
});

test("window: with minimize-to-tray off, closing the window exits cleanly", async () => {
  const context = await pairedDesktop({ preferences: { minimizeToTray: false } });
  const { controller, quits, service } = context;
  const tray = withTray(context);
  assert.equal(controller.handleWindowClose(), "quit");
  await until(() => quits.length === 1, "the application to quit");
  assert.deepEqual(quits, ["quit after stop"]);
  assert.equal(service.getSnapshot().running, false);
  assert.equal(tray.destroyed, true);
  assert.equal(controller.handleWindowClose(), "allow", "once the agent has stopped the window may close");
});

test("shutdown: Exit stops the agent before the process ends, once", async () => {
  const context = await pairedDesktop();
  const { controller, quits, service, backend, clock } = context;
  const tray = withTray(context);
  assert.equal(controller.readyToQuit, false);

  tray.item("exit").click!();
  await Promise.all([controller.requestQuit(), controller.requestQuit()]);
  assert.deepEqual(quits, ["quit after stop"], "quit is called once, after the agent stopped");
  assert.equal(controller.readyToQuit, true);
  assert.equal(service.getSnapshot().running, false);
  assert.equal(tray.destroyed, true);

  const before = backend.calls.length;
  clock.release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(backend.calls.length, before, "nothing is sent after exit");
  const refused = await controller.startAgent();
  assert.equal(refused.ok === false && refused.code, "service_closed");
});

test("shutdown: Exit does not hang on a request that never returns", async () => {
  const context = await pairedDesktop({ shutdownTimeoutMs: 20 });
  const { controller, quits, backend, clock, logs } = context;
  backend.failNext("tally-agent-heartbeat", () => new Promise<Response>(() => { /* never answers */ }));
  clock.release();
  await until(() => backend.callsTo("tally-agent-heartbeat").length === 2, "the hanging heartbeat");
  await controller.requestQuit();
  assert.equal(quits.length, 1);
  assert.ok(logs.entries().some((entry) => entry.line.includes("still in progress")));
});

test("credential storage: the desktop never keeps the token anywhere but the token store", async () => {
  const saved: string[] = [];
  const memory = new MemoryTokenStore();
  const spy: TokenStore = {
    available: async () => true,
    load: () => memory.load(),
    save: async (token) => { saved.push(token); await memory.save(token); },
    clear: () => memory.clear(),
  };
  const { controller, configSource, preferences, stateStore } = await pairedDesktop({ tokenStore: spy });
  assert.deepEqual(saved, [TOKEN], "saved exactly once, by the agent core");
  const elsewhere = JSON.stringify([configSource.read(), preferences.get(), await stateStore.load(), controller.getSnapshot()]);
  assert.equal(elsewhere.includes("tally_agent_"), false);
  await controller.stopAgent();
});
