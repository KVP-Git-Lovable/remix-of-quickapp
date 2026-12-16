// What QuickApp is told about the connection, so that it can tell people who
// are not at this computer - and that telling it never disturbs anything.
import test from "node:test";
import assert from "node:assert/strict";
import { PAIRING_CODE } from "../../test/helpers.ts";
import { setupDesktop, until } from "./helpers.ts";

const PAIR = { pairingCode: PAIRING_CODE, agentName: "Accounts PC", supabaseUrl: "https://example.supabase.co" };
const ENDPOINT = "tally-agent-status";
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

async function connected(options: Parameters<typeof setupDesktop>[0] & { acceptsReports?: boolean } = {}) {
  const context = setupDesktop({ classic: true, ...options });
  const cloud = options.classic === false ? context.backend : context.classicBackend;
  cloud.acceptsReports = options.acceptsReports ?? true;
  await context.controller.init();
  assert.deepEqual(await context.controller.pair(PAIR), { ok: true });
  await until(() => context.clock.sleeps.length === 1, "the first cycle after pairing");
  await settle();
  const cycle = async () => {
    const before = context.clock.sleeps.length;
    context.clock.release();
    await until(() => context.clock.sleeps.length > before || !context.service.getSnapshot().running, "the next cycle");
    await settle();
  };
  /** Moves the clock in small steps, so that reports are answered in between. */
  const wait = async (seconds: number) => {
    for (let left = seconds; left > 0; left -= 5) { context.alertClock.advance(Math.min(left, 5)); await settle(); }
  };
  const reports = () => cloud.callsTo(ENDPOINT).map((call) => {
    const { agent_version, ...rest } = call.body;
    assert.equal(agent_version, "0.6.0");
    return rest as Record<string, unknown>;
  });
  const last = () => reports().at(-1);
  return { ...context, cloud, cycle, wait, reports, last };
}

test("reports: a working connection is reported once, then repeated as a sign of life", async () => {
  for (const classic of [true, false]) {
    const c = await connected({ classic });
    assert.deepEqual(c.last(), { state: "ok" });
    const before = c.reports().length;
    for (let i = 0; i < 5; i += 1) await c.cycle();
    assert.equal(c.reports().length, before, "nothing new, nothing sent");
    await c.wait(120);
    assert.equal(c.reports().length, before + 3, "every 40 seconds");
    assert.ok(c.cloud.callsTo(ENDPOINT).every((call) => call.authorization === `Bearer ${c.cloud.token}`));
    await c.controller.stopAgent();
  }
});

test("reports: TallyPrime is closed - told with its reason when the user is told, and the sign of life goes on although nothing is polled", async () => {
  const c = await connected();
  c.tally.down = true;
  await c.cycle();
  assert.deepEqual(c.last(), { state: "checking" });
  await c.wait(60);
  assert.deepEqual(c.last(), { state: "interrupted", reason: "tally_unreachable", since_seconds: 60 });
  const polls = c.cloud.callsTo("tally-agent-poll").length;
  const before = c.reports().length;
  await c.wait(120);
  assert.equal(c.cloud.callsTo("tally-agent-poll").length, polls);
  assert.equal(c.reports().length, before + 3);
  assert.deepEqual(c.last(), { state: "interrupted", reason: "tally_unreachable", since_seconds: 180 });
  c.tally.down = false;
  await c.cycle();
  assert.deepEqual(c.last(), { state: "ok" });
  await c.controller.stopAgent();
});

test("reports: a short glitch is never reported as an interruption", async () => {
  const c = await connected();
  for (let i = 0; i < 3; i += 1) {
    c.tally.down = true;
    await c.cycle();
    await c.wait(50);
    c.tally.down = false;
    await c.cycle();
    await c.wait(20);
  }
  assert.ok(c.reports().every((report) => report.state !== "interrupted"));
  assert.deepEqual(c.last(), { state: "ok" });
  await c.controller.stopAgent();
});

test("reports: after an internet outage QuickApp is told why it heard nothing, once", async () => {
  const c = await connected();
  const gone = () => Promise.reject(new TypeError("fetch failed"));
  for (let i = 0; i < 60; i += 1) { c.cloud.failNext("tally-agent-poll", gone); c.cloud.failNext(ENDPOINT, gone); }
  await c.cycle();
  await c.wait(70);
  assert.equal(c.notified.at(-1)!.reason, "quickapp_unreachable");
  c.cloud.once.clear();
  await c.cycle();
  await c.wait(15);
  assert.deepEqual(c.last(), { state: "ok", ended_reason: "quickapp_unreachable" });
  await c.wait(40);
  assert.deepEqual(c.last(), { state: "ok" });
  await c.controller.stopAgent();
});

test("reports: QuickApp refuses to hand out jobs but takes reports - told, because nobody would notice otherwise", async () => {
  const c = await connected();
  const fault = () => new Response(JSON.stringify({ error: "unavailable", code: "unavailable" }), { status: 503 });
  for (let i = 0; i < 10; i += 1) c.cloud.failNext("tally-agent-poll", fault);
  await c.cycle();
  await c.wait(60);
  assert.equal(c.last()!.reason, "quickapp_error");
  c.cloud.once.clear();
  await c.cycle();
  assert.deepEqual(c.last(), { state: "ok", ended_reason: "quickapp_error" });
  await c.controller.stopAgent();
});

test("reports: stopping is told, exiting and disconnecting are the last thing said", async () => {
  const stopped = await connected();
  await stopped.controller.stopAgent();
  await stopped.wait(5);
  assert.equal(stopped.last()!.reason, "stopped");
  await stopped.controller.requestQuit();
  assert.deepEqual(stopped.last(), { state: "closed", reason: "connector_closed" });
  const count = stopped.reports().length;
  await stopped.wait(300);
  assert.equal(stopped.reports().length, count);
  assert.deepEqual(stopped.quits, ["quit after stop"]);

  const unpaired = await connected();
  const token = unpaired.cloud.token;
  assert.deepEqual(await unpaired.controller.unpair(), { ok: true });
  assert.deepEqual(unpaired.last(), { state: "closed", reason: "connector_disconnected" });
  assert.equal(unpaired.cloud.callsTo(ENDPOINT).at(-1)!.authorization, `Bearer ${token}`, "said while the credential still existed");
  const after = unpaired.reports().length;
  await unpaired.wait(300);
  assert.equal(unpaired.reports().length, after, "a computer that is not paired has nothing to report");

  // Paired again: reports start again.
  unpaired.cloud.pairingCode = PAIRING_CODE;
  const before = unpaired.clock.sleeps.length;
  assert.deepEqual(await unpaired.controller.pair(PAIR), { ok: true });
  await until(() => unpaired.clock.sleeps.length > before, "the first cycle after pairing again");
  await settle();
  assert.deepEqual(unpaired.last(), { state: "ok" });
  await unpaired.controller.stopAgent();
});

test("reports: a connector that is open but whose agent was never started says so", async () => {
  const first = await connected();
  await first.controller.requestQuit();
  const idle = setupDesktop({ classic: true, preferences: { autoStartAgent: false }, tokenStore: first.tokenStore });
  await idle.stateStore.save((await first.stateStore.load())!);
  idle.classicBackend.token = first.cloud.token;
  await idle.controller.init();
  await settle();
  const reports = () => idle.classicBackend.callsTo(ENDPOINT).map((call) => call.body);
  assert.equal(reports()[0].state, "checking");
  for (let i = 0; i < 8; i += 1) { idle.alertClock.advance(5); await settle(); }
  assert.equal(reports().at(-1).reason, "stopped");
  assert.deepEqual(idle.notified, [], "the person at this computer is not disturbed");
});

test("reports: a QuickApp without them (as deployed today) is asked rarely, and everything else works as before", async () => {
  const c = await connected({ acceptsReports: false });
  const asked = c.reports().length;
  c.tally.down = true;
  await c.cycle();
  await c.wait(300);
  assert.equal(c.reports().length, asked);
  assert.equal(c.notified.length, 1, "the person at this computer is told");
  assert.ok(c.logs.entries().every((entry) => !/status|404|NOT_FOUND/.test(entry.line) || !/warn|error/.test(entry.level)), "no noise in the log");
  // Deployed in the meantime: used without restarting the connector.
  c.cloud.acceptsReports = true;
  await c.wait(300);
  assert.equal(c.last()!.reason, "tally_unreachable");
  c.cloud.acceptsReports = false;
  await c.controller.requestQuit();
  assert.deepEqual(c.quits, ["quit after stop"]);
});

test("reports: a replaced connector does not go on talking with a credential that no longer counts", async () => {
  const c = await connected();
  c.cloud.token = `tally_agent_${"0".repeat(64)}`;
  await c.cycle();
  await c.wait(60);
  const count = c.reports().length;
  await c.wait(300);
  assert.equal(c.reports().length, count);
  await c.controller.requestQuit();
  assert.equal(c.reports().length, count);
});

test("reports: a report that gets no answer holds up neither synchronising nor exiting", async () => {
  const c = await connected();
  c.cloud.failNext(ENDPOINT, () => new Promise<Response>(() => {}));
  await c.wait(40);
  const polls = c.cloud.callsTo("tally-agent-poll").length;
  await c.cycle();
  await c.cycle();
  assert.equal(c.cloud.callsTo("tally-agent-poll").length, polls + 2);
  const started = Date.now();
  await c.controller.requestQuit();
  assert.ok(Date.now() - started < 5_000);
  assert.deepEqual(c.quits, ["quit after stop"]);
});

test("reports: after waking up, what was seen before the sleep is not reported as working", async () => {
  const c = await connected();
  c.alertClock.sleep(8 * 3600);
  await settle();
  assert.deepEqual(c.last(), { state: "checking" });
  await c.cycle();
  assert.deepEqual(c.last(), { state: "ok" });
  await c.controller.stopAgent();
});
