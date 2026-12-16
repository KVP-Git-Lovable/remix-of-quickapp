// When the user is told that the connection was interrupted or restored, and
// in which words: each failure, its recovery, and what must stay silent.
import test from "node:test";
import assert from "node:assert/strict";
import { COMPANY_GUID, PAIRING_CODE } from "../../test/helpers.ts";
import { connectionState } from "../src/main/connectionMonitor.ts";
import { TrayController, type TrayLike } from "../src/main/tray.ts";
import { durationText, interruptedText } from "../src/shared/alerts.ts";
import type { AlertReason } from "../src/shared/ipc.ts";
import { setupDesktop, until } from "./helpers.ts";

const PAIR = { pairingCode: PAIRING_CODE, agentName: "Accounts PC", supabaseUrl: "https://example.supabase.co" };

async function connected(options: Parameters<typeof setupDesktop>[0] = {}) {
  const context = setupDesktop(options);
  await context.controller.init();
  assert.deepEqual(await context.controller.pair(PAIR), { ok: true });
  await until(() => context.clock.sleeps.length === 1, "the first cycle after pairing");
  /** One more round of the agent: it asks TallyPrime and QuickApp again. */
  const cycle = async () => {
    const before = context.clock.sleeps.length;
    context.clock.release();
    await until(() => context.clock.sleeps.length > before || !context.service.getSnapshot().running, "the next cycle");
  };
  const alert = () => context.controller.getSnapshot().alert;
  return { ...context, cycle, alert };
}

type Context = Awaited<ReturnType<typeof connected>>;
const refuse = () => Promise.reject(new TypeError("fetch failed"));
const answer503 = () => new Response(JSON.stringify({ error: "unavailable", code: "unavailable" }), { status: 503 });

/** The next two rounds of the agent fail to reach QuickApp, whichever contract it speaks. */
function failRequests(c: Context, response: () => Response | Promise<Response>) {
  for (let i = 0; i < 2; i += 1) {
    c.backend.failNext("tally-agent-heartbeat", response);
    c.classicBackend.failNext("tally-agent-poll", response);
  }
}

/** Certain at once: TallyPrime or its company was closed. Anything else may pass by itself. */
const waitFor = (reason: AlertReason) => (["tally_unreachable", "no_company", "several_companies", "wrong_company"].includes(reason) ? 8 : 60);

const FAILURES: Array<{ name: string; reason: AlertReason; title: string; message: RegExp; start(c: Context): void; end(c: Context): void }> = [
  {
    name: "TallyPrime is closed", reason: "tally_unreachable", title: "Tally sync interrupted", message: /TallyPrime is closed .* Open TallyPrime/,
    start: (c) => { c.tally.down = true; }, end: (c) => { c.tally.down = false; },
  },
  {
    name: "no company is open", reason: "no_company", title: "Tally sync paused", message: /No company is open.*Open Acme Traders to resume/,
    start: (c) => { c.tally.companies = []; }, end: (c) => { c.tally.companies = [{ name: "Acme Traders", guid: COMPANY_GUID }]; },
  },
  {
    name: "several companies are open", reason: "several_companies", title: "Tally sync paused", message: /More than one company.*Keep only Acme Traders open/,
    start: (c) => { c.tally.companies.push({ name: "Other", guid: "other-guid" }); }, end: (c) => { c.tally.companies.pop(); },
  },
  {
    name: "another company is open", reason: "wrong_company", title: "Tally sync paused", message: /A different company.*Open Acme Traders to resume/,
    start: (c) => { c.tally.companies = [{ name: "Other", guid: "other-guid" }]; }, end: (c) => { c.tally.companies = [{ name: "Acme Traders", guid: COMPANY_GUID }]; },
  },
  {
    name: "the internet is gone", reason: "quickapp_unreachable", title: "QuickApp connection lost", message: /can't reach QuickApp.*internet/,
    start: (c) => { failRequests(c, refuse); }, end: () => {},
  },
  {
    name: "QuickApp has a fault", reason: "quickapp_error", title: "QuickApp connection lost", message: /not responding properly/,
    start: (c) => { failRequests(c, answer503); }, end: () => {},
  },
];

for (const classic of [false, true]) for (const failure of FAILURES) {
  test(`alerts (${classic ? "deployed" : "current"} cloud): ${failure.name} - told once after ${waitFor(failure.reason)} seconds, and once when it is over`, async () => {
    const c = await connected({ classic });
    assert.equal(c.alert(), null);

    failure.start(c);
    await c.cycle();
    c.alertClock.advance(waitFor(failure.reason) - 1);
    assert.equal(c.notified.length, 0, "not at the first sign of it");
    await c.cycle();
    c.alertClock.advance(1);
    assert.equal(c.notified.length, 1);
    assert.equal(c.notified[0].state, "interrupted");
    assert.equal(c.notified[0].reason, failure.reason);
    assert.equal(c.notified[0].title, failure.title);
    assert.match(c.notified[0].message, failure.message);
    assert.deepEqual(c.window.lastSnapshot().alert, c.notified[0], "the window shows the same words");

    c.alertClock.advance(12 * 60 - waitFor(failure.reason));
    assert.equal(c.notified.length, 1, "the same interruption is not repeated");

    failure.end(c);
    await c.cycle();
    assert.equal(c.notified.length, 2);
    assert.equal(c.notified[1].title, "Tally sync restored");
    assert.equal(c.notified[1].message, "The connection is working again after 12 minutes.");
    assert.equal(c.alert()?.state, "restored");
    c.alertClock.advance(15);
    assert.equal(c.alert(), null, "the good news disappears by itself");
    assert.equal(c.window.lastSnapshot().alert, null);
    await c.cycle();
    assert.equal(c.notified.length, 2);
    await c.controller.stopAgent();
  });
}

test("alerts: a short glitch stays silent", async () => {
  const c = await connected();
  for (let i = 0; i < 3; i += 1) {
    c.tally.down = true;
    await c.cycle();
    c.alertClock.advance(7);
    c.tally.down = false;
    await c.cycle();
    c.alertClock.advance(40);
    failRequests(c, refuse);
    await c.cycle();
    c.alertClock.advance(40);
    await c.cycle();
    await c.cycle();
    c.alertClock.advance(40);
  }
  assert.deepEqual(c.notified, []);
  await c.controller.stopAgent();
});

test("alerts: another computer was paired - told at once, and restored after pairing again", async () => {
  const c = await connected();
  c.backend.token = `tally_agent_${"0".repeat(64)}`;
  await c.cycle();
  assert.equal(c.notified.length, 1);
  assert.equal(c.notified[0].title, "Connector disconnected");
  assert.match(c.notified[0].message, /another computer was paired.*Pair this PC again/);
  c.alertClock.advance(300);
  assert.equal(c.notified.length, 1, "the agent that stopped because of it is not a second problem");

  c.backend.pairingCode = PAIRING_CODE;
  const before = c.clock.sleeps.length;
  assert.deepEqual(await c.controller.pair(PAIR), { ok: true });
  await until(() => c.clock.sleeps.length > before, "the first cycle after pairing again");
  assert.equal(c.notified.length, 2);
  assert.equal(c.notified[1].message, "The connection is working again after 5 minutes.");
  await c.controller.stopAgent();
});

test("alerts: the cause changes while the connection is down - the new cause is told, the duration counts from the start", async () => {
  const c = await connected();
  c.tally.down = true;
  await c.cycle();
  c.alertClock.advance(60);
  // TallyPrime is opened, but no company in it.
  c.tally.down = false;
  c.tally.companies = [];
  await c.cycle();
  c.alertClock.advance(59);
  assert.equal(c.notified.length, 1, "someone who is just opening the company is not disturbed");
  c.alertClock.advance(1);
  assert.deepEqual(c.notified.map((item) => item.reason), ["tally_unreachable", "no_company"]);
  assert.equal(c.notified[1].since, c.notified[0].since);
  c.tally.companies = [{ name: "Acme Traders", guid: c.backend.boundGuid! }];
  await c.cycle();
  assert.equal(c.notified[2].message, "The connection is working again after 2 minutes.");
  await c.controller.stopAgent();
});

test("alerts: stopping the agent is told, starting it again is the end of it", async () => {
  const c = await connected();
  await c.controller.stopAgent();
  c.alertClock.advance(3);
  assert.deepEqual(c.notified.map((item) => item.title), ["Tally sync stopped"]);
  const before = c.clock.sleeps.length;
  await c.controller.startAgent();
  await until(() => c.clock.sleeps.length > before, "the first cycle after starting");
  assert.equal(c.notified.at(-1)!.title, "Tally sync restored");
  await c.controller.stopAgent();
});

test("alerts: after starting the connector there is a minute to open TallyPrime", async () => {
  const c = await connected();
  await c.controller.unpair();
  c.tally.down = true;
  c.backend.pairingCode = PAIRING_CODE;
  const before = c.clock.sleeps.length;
  assert.deepEqual(await c.controller.pair(PAIR), { ok: true });
  await until(() => c.clock.sleeps.length > before, "the first cycle");
  c.alertClock.advance(59);
  assert.deepEqual(c.notified, []);
  c.alertClock.advance(1);
  assert.equal(c.notified.length, 1);
  await c.controller.stopAgent();
});

test("alerts: saving settings restarts the agent without a message", async () => {
  const c = await connected();
  const before = c.clock.sleeps.length;
  assert.deepEqual(await c.controller.saveSettings({ tallyPort: 9100 }), { ok: true });
  await until(() => c.clock.sleeps.length > before, "the agent to restart");
  c.alertClock.advance(120);
  assert.deepEqual(c.notified, []);
  await c.controller.stopAgent();
});

test("alerts: an agent that was never started, disconnecting this PC, and exiting are not interruptions", async () => {
  const idle = setupDesktop({ preferences: { autoStartAgent: false } });
  await idle.controller.init();
  idle.alertClock.advance(300);
  assert.deepEqual(idle.notified, []);

  const c = await connected();
  c.tally.down = true;
  await c.cycle();
  c.alertClock.advance(60);
  assert.equal(c.notified.length, 1);
  await c.controller.unpair();
  assert.equal(c.alert(), null, "there is no connection left to report on");
  c.alertClock.advance(300);
  assert.equal(c.notified.length, 1);

  const exiting = await connected();
  await exiting.controller.requestQuit();
  exiting.alertClock.advance(300);
  assert.deepEqual(exiting.notified, []);
});

test("alerts: waking up from sleep is not mistaken for a long interruption", async () => {
  const c = await connected();
  c.tally.down = true;
  await c.cycle();
  c.alertClock.advance(5);
  c.alertClock.sleep(8 * 3600);
  assert.deepEqual(c.notified, []);
  c.tally.down = false;
  await c.cycle();
  c.alertClock.advance(120);
  assert.deepEqual(c.notified, []);

  // Still broken a while after waking up: that is worth a message.
  c.tally.down = true;
  await c.cycle();
  c.alertClock.sleep(8 * 3600);
  c.alertClock.advance(60);
  assert.equal(c.notified.length, 1);
  await c.controller.stopAgent();
});

test("alerts: the tray and the log say it too, and a notification that cannot be shown harms nothing", async () => {
  const c = await connected();
  const tray = { tooltip: "", setToolTip(text: string) { this.tooltip = text; }, setContextMenu() {}, on() {}, destroy() {} } satisfies TrayLike & { tooltip: string };
  c.controller.attachTray(new TrayController({ createTray: () => tray, buildMenu: (template) => template, actions: c.controller.trayActions }));
  c.notified.push = () => { throw new Error("no notification service"); };
  c.tally.down = true;
  await c.cycle();
  c.alertClock.advance(60);
  assert.equal(tray.tooltip, "QuickApp Tally Connector — Tally sync interrupted");
  assert.equal(c.alert()?.title, "Tally sync interrupted");
  assert.ok(c.logs.entries().some((entry) => entry.level === "warn" && entry.line.includes("Tally sync interrupted") && entry.line.includes("tally_unreachable")));
  c.tally.down = false;
  await c.cycle();
  assert.equal(tray.tooltip, "QuickApp Tally Connector — Running");
  await c.controller.stopAgent();
});

test("alerts: every message fits a Windows notification and works without a company name", () => {
  const reasons: AlertReason[] = [
    "tally_unreachable", "tally_not_answering", "tally_error", "no_company", "several_companies", "wrong_company",
    "quickapp_unreachable", "quickapp_error", "pairing_replaced", "stopped",
  ];
  for (const reason of reasons) {
    for (const company of [null, "Example_Traders_Pvt"]) {
      const text = interruptedText(reason, company);
      assert.ok(text.title.length <= 40 && text.message.length <= 160, `${reason}: ${text.message.length}`);
      assert.doesNotMatch(text.message, /null|undefined/);
    }
  }
});

test("alerts: durations in words", () => {
  const minute = 60_000;
  assert.deepEqual([0, minute, 12 * minute, 60 * minute, 61 * minute, 125 * minute, 24 * 60 * minute, 51 * 60 * minute].map(durationText), [
    "less than a minute", "1 minute", "12 minutes", "1 hour", "1 hour 1 minute", "2 hours 5 minutes", "1 day", "2 days 3 hours",
  ]);
});

test("alerts: a TallyPrime that is open but does not answer is told apart from one that is closed", async () => {
  const c = await connected();
  const service = c.service.getSnapshot();
  const state = (agent: Partial<NonNullable<typeof service.agent>>) => connectionState({ ...service, agent: { ...service.agent!, ...agent } });
  assert.equal(state({}), "healthy");
  assert.equal(state({ tally: "disconnected", tallyProblem: "tally_not_answering" }), "tally_not_answering");
  assert.equal(state({ tally: "disconnected", tallyProblem: "tally_unreachable" }), "tally_unreachable");
  assert.equal(state({ tally: "error", tallyProblem: "tally_error" }), "tally_error");
  assert.equal(state({ backend: "offline", backendProblem: "network_timeout" }), "quickapp_unreachable");
  assert.equal(state({ backend: "unknown" }), "unknown", "starting is neither good nor bad news");
  await c.controller.stopAgent();
});
