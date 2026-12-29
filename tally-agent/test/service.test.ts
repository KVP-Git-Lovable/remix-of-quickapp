// AgentService: the lifecycle a long-running host (the desktop application)
// drives. In-memory QuickApp and TallyPrime; no network, no real credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileActivityStore, MemoryActivityStore, type ActivityEntry } from "../src/activity.ts";
import { readConfigFile, writeConfigFile } from "../src/config.ts";
import { AgentError } from "../src/errors.ts";
import { LogBuffer } from "../src/logSinks.ts";
import { AgentService, memoryConfigSource, type ServiceSnapshot } from "../src/service.ts";
import { MemoryStateStore } from "../src/state.ts";
import { MemoryTokenStore, type TokenStore } from "../src/tokenStore.ts";
import {
  AGENT_ID, captureLogger, COMPANY_GUID, FakeBackend, FakeTally, JOB_ID, PAIRING_CODE, refusedFetch, TOKEN,
} from "./helpers.ts";

/** A sleep the test controls: the loop waits until release() or until it is aborted. */
function gate() {
  let waiters: Array<() => void> = [];
  const sleeps: number[] = [];
  return {
    sleeps,
    sleep: (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
      sleeps.push(ms);
      if (signal?.aborted) return resolve();
      waiters.push(resolve);
      signal?.addEventListener("abort", () => resolve(), { once: true });
    }),
    release() { const current = waiters; waiters = []; current.forEach((resolve) => resolve()); },
  };
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for: ${what}`);
}

function setup(options: { config?: Record<string, unknown>; tokenStore?: TokenStore } = {}) {
  const backend = new FakeBackend();
  const tally = new FakeTally();
  const tokenStore = options.tokenStore ?? new MemoryTokenStore();
  const stateStore = new MemoryStateStore();
  const activity = new MemoryActivityStore();
  const configSource = memoryConfigSource(options.config ?? { supabaseUrl: "https://example.supabase.co" });
  const { logger, lines } = captureLogger();
  const clock = gate();
  const snapshots: ServiceSnapshot[] = [];
  const service = new AgentService({
    configSource, env: {}, tokenStore, stateStore, logger, activity,
    fetch: backend.fetch, tallyFetch: tally.fetch, sleep: clock.sleep,
    now: () => new Date("2026-12-10T10:00:00.000Z"),
  });
  service.subscribe((snapshot) => snapshots.push(snapshot));
  return { backend, tally, tokenStore, stateStore, activity, configSource, logger, lines, clock, snapshots, service };
}

async function pairedService(options: Parameters<typeof setup>[0] = {}) {
  const context = setup(options);
  await context.service.init();
  await context.service.pair(PAIRING_CODE);
  return context;
}

test("without a QuickApp address the service reports not configured and refuses to start", async () => {
  const { service, backend } = setup({ config: {} });
  const snapshot = await service.init();
  assert.equal(snapshot.configured, false);
  assert.equal(snapshot.paired, false);
  assert.equal(snapshot.running, false);
  assert.match(snapshot.configError ?? "", /address is not set/);
  assert.deepEqual(snapshot.settings, { supabaseUrl: "", tallyPort: 9000, agentName: "QuickApp Tally Connector" });
  await assert.rejects(service.start(), (error: AgentError) => error.code === "not_configured");
  await assert.rejects(service.pair(PAIRING_CODE), (error: AgentError) => error.code === "not_configured");
  assert.equal(backend.calls.length, 0);
});

test("the Tally connection test needs no QuickApp settings and contacts only TallyPrime", async () => {
  const { service, backend, tally } = setup({ config: {} });
  await service.init();
  const check = await service.testTally();
  assert.deepEqual(check, { at: "2026-12-10T10:00:00.000Z", status: "connected", companyName: "Acme Traders", companyGuid: COMPANY_GUID, message: null });
  assert.deepEqual(service.getSnapshot().tallyCheck, check);
  assert.equal(backend.calls.length, 0);

  tally.down = true;
  const down = await service.testTally();
  assert.equal(down.status, "disconnected");
  assert.equal(down.companyName, null);
  assert.match(down.message ?? "", /could not be reached/);
});

test("pairing stores the credential and nothing the UI can read contains it", async () => {
  const { service, tokenStore, snapshots, lines } = setup();
  await service.init();
  const result = await service.pair(PAIRING_CODE, { agentName: "Accounts PC" });
  assert.deepEqual(result, { agentId: AGENT_ID, tenantId: "aaaaaaaa-0000-4000-8000-000000000001" });
  assert.equal(await tokenStore.load(), TOKEN);

  const snapshot = service.getSnapshot();
  assert.equal(snapshot.paired, true);
  assert.equal(snapshot.settings.agentName, "Accounts PC");
  const visible = JSON.stringify([result, snapshot, snapshots, service.getActivity(), lines]);
  assert.equal(visible.includes(TOKEN), false);
  assert.equal(visible.includes(PAIRING_CODE), false);
});

test("a pairing code is not spent when the credential could not be stored", async () => {
  const memory = new MemoryTokenStore();
  const unavailable: TokenStore = {
    available: async () => false, load: () => memory.load(), save: (token) => memory.save(token), clear: () => memory.clear(),
  };
  const { service, backend } = setup({ tokenStore: unavailable });
  await service.init();
  await assert.rejects(service.pair(PAIRING_CODE), (error: AgentError) => error.code === "token_store_unavailable");
  assert.equal(backend.callsTo("tally-agent-pair").length, 0);
  assert.equal(backend.pairingCode, PAIRING_CODE);
  assert.equal(service.getSnapshot().paired, false);
});

test("a wrong pairing code is reported and leaves the service unpaired", async () => {
  const { service, tokenStore } = setup();
  await service.init();
  await assert.rejects(service.pair("TALLY-000000000000"), (error: AgentError) => error.code === "invalid_pairing_code");
  assert.equal(service.getSnapshot().paired, false);
  assert.equal(await tokenStore.load(), null);
});

test("start runs the agent loop, reports real status, records the job, and stop ends it", async () => {
  const { service, backend, clock, activity } = await pairedService();
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });

  await service.start();
  assert.equal(service.getSnapshot().running, true);
  await until(() => clock.sleeps.length === 1, "the first cycle to finish");

  let snapshot = service.getSnapshot();
  assert.equal(snapshot.agent?.backend, "online");
  assert.equal(snapshot.agent?.tally, "connected");
  assert.equal(snapshot.agent?.company?.name, "Acme Traders");
  assert.equal(snapshot.agent?.lastHeartbeatAt, "2026-12-10T10:00:00.000Z");
  assert.equal(snapshot.pendingJobs, 1); // as reported by the heartbeat, before the job was claimed
  assert.equal(snapshot.currentJob, null);
  assert.deepEqual(snapshot.activity, {
    synced: 1, failed: 0, abandoned: 0, lastSyncedAt: "2026-12-10T10:00:00.000Z", lastFinishedAt: "2026-12-10T10:00:00.000Z",
  });
  const [entry] = service.getActivity();
  assert.equal(entry.jobId, JOB_ID);
  assert.equal(entry.recordType, "PULL_MASTERS");
  assert.equal(entry.status, "synced");
  assert.equal(entry.attempt, 1);
  assert.equal(entry.maxAttempts, 3);
  assert.equal(entry.recordsAccepted, entry.recordsSent);
  assert.ok((entry.recordsSent ?? 0) > 0);
  assert.equal(backend.finished.get(JOB_ID)?.status, "synced");

  // Starting again does not start a second loop.
  await service.start();
  clock.release();
  await until(() => clock.sleeps.length === 2, "the second cycle");
  assert.equal(service.getSnapshot().pendingJobs, 0);
  assert.equal(backend.callsTo("tally-agent-heartbeat").length, 2);

  assert.equal(await service.stop(), true);
  snapshot = service.getSnapshot();
  assert.equal(snapshot.running, false);
  assert.equal(snapshot.stopping, false);
  assert.equal(snapshot.startedAt, null);
  assert.equal(activity.entries().length, 1);

  const before = backend.calls.length;
  clock.release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(backend.calls.length, before, "a stopped agent sends nothing");
});

test("a failed job is recorded with its error, and never as a success", async () => {
  const { service, backend, tally, clock } = await pairedService();
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  tally.overrides.set("QTC Ledgers", "<RESPONSE>Unknown Request, cannot be processed</RESPONSE>");
  await service.start();
  await until(() => clock.sleeps.length === 1, "the first cycle to finish");
  const [entry] = service.getActivity();
  assert.equal(entry.status, "failed");
  assert.equal(entry.willRetry, true);
  assert.equal(entry.recordsAccepted, null);
  assert.ok(entry.error && entry.error.length > 0);
  assert.equal(service.getSnapshot().activity.synced, 0);
  assert.equal(service.getSnapshot().activity.failed, 1);
  assert.equal(service.getSnapshot().activity.lastSyncedAt, null);
  await service.stop();
});

test("the agent recovers by itself after a network interruption", async () => {
  const { service, backend, clock } = await pairedService();
  backend.failNext("tally-agent-heartbeat", () => refusedFetch(""));
  await service.start();
  await until(() => clock.sleeps.length === 1, "the failed cycle");

  let snapshot = service.getSnapshot();
  assert.equal(snapshot.running, true, "the agent keeps running while QuickApp is unreachable");
  assert.equal(snapshot.agent?.backend, "offline");
  assert.equal(snapshot.retry?.code, "network_unreachable");
  assert.equal(snapshot.retry?.nextAttemptAt, "2026-12-10T10:00:05.000Z");
  assert.equal(clock.sleeps[0], 5000);

  clock.release();
  await until(() => clock.sleeps.length === 2, "the next cycle");
  snapshot = service.getSnapshot();
  assert.equal(snapshot.agent?.backend, "online");
  assert.equal(snapshot.retry, null);
  assert.equal(snapshot.running, true);
  await service.stop();
});

test("a revoked credential stops the agent, removes the credential and is reported as revoked", async () => {
  const { service, backend, tokenStore, clock } = await pairedService();
  await service.start();
  await until(() => clock.sleeps.length === 1, "the first cycle");
  backend.token = `tally_agent_${"cd".repeat(32)}`; // an administrator paired a replacement

  clock.release();
  await until(() => !service.getSnapshot().running, "the loop to end");
  const snapshot = service.getSnapshot();
  assert.equal(snapshot.paired, false);
  assert.equal(snapshot.agent?.backend, "revoked");
  assert.match(snapshot.agent?.lastError ?? "", /pair the agent again/);
  assert.equal(await tokenStore.load(), null);
  await assert.rejects(service.start(), (error: AgentError) => error.code === "not_paired");
});

test("settings are validated before they are stored, and a running agent restarts with them", async () => {
  const { service, configSource, tally, clock } = await pairedService();
  await service.start();
  await until(() => clock.sleeps.length === 1, "the first cycle");

  await assert.rejects(service.updateSettings({ tallyPort: 70000 }), (error: AgentError) => error.code === "invalid_config");
  assert.equal(configSource.read().tallyPort, undefined, "an invalid value is not written");
  await until(() => service.getSnapshot().running, "the agent to keep running after a rejected change");

  await service.updateSettings({ tallyPort: 9100, agentName: "  Head Office  " });
  assert.equal(configSource.read().tallyPort, 9100);
  assert.equal(configSource.read().agentName, "Head Office");
  const snapshot = service.getSnapshot();
  assert.deepEqual(snapshot.settings, { supabaseUrl: "https://example.supabase.co", tallyPort: 9100, agentName: "Head Office" });
  assert.equal(snapshot.running, true);
  assert.equal(snapshot.paired, true);
  await until(() => tally.requests.length >= 2, "a cycle with the new settings");
  await service.stop();
});

test("the QuickApp address cannot change while a credential for it is stored", async () => {
  const { service, configSource, tokenStore, backend } = await pairedService();
  await assert.rejects(
    service.updateSettings({ supabaseUrl: "https://elsewhere.example.com" }),
    (error: AgentError) => error.code === "paired_address_locked",
  );
  assert.equal(configSource.read().supabaseUrl, "https://example.supabase.co");
  assert.equal(await tokenStore.load(), TOKEN);
  // Saving the same address again (with a trailing slash) is not a change.
  await service.updateSettings({ supabaseUrl: "https://example.supabase.co/" });

  await service.unpair();
  assert.equal(await tokenStore.load(), null);
  assert.equal(service.getSnapshot().paired, false);
  await service.updateSettings({ supabaseUrl: "https://elsewhere.example.com" });
  assert.equal(service.getSnapshot().settings.supabaseUrl, "https://elsewhere.example.com");
  await assert.rejects(service.updateSettings({ supabaseUrl: "http://elsewhere.example.com" }), /must use https/);
  assert.equal(backend.callsTo("tally-agent-heartbeat").length, 0);
});

test("shutdown stops the loop, is safe to repeat, and refuses further work", async () => {
  const { service, clock, backend } = await pairedService();
  await service.start();
  await until(() => clock.sleeps.length === 1, "the first cycle");
  assert.equal(await service.shutdown(), true);
  assert.equal(service.getSnapshot().running, false);
  assert.equal(await service.shutdown(), true);
  await assert.rejects(service.start(), (error: AgentError) => error.code === "service_closed");
  await assert.rejects(service.pair(PAIRING_CODE), (error: AgentError) => error.code === "service_closed");
  const before = backend.calls.length;
  clock.release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(backend.calls.length, before);
});

test("shutdown does not wait for ever for a request that is still in progress", async () => {
  const { service, backend, clock } = await pairedService();
  let finish: (response: Response) => void = () => {};
  backend.failNext("tally-agent-heartbeat", () => new Promise<Response>((resolve) => { finish = resolve; }));
  await service.start();
  await until(() => backend.callsTo("tally-agent-heartbeat").length === 1, "the heartbeat to be sent");
  assert.equal(await service.shutdown(20), false);
  assert.equal(service.getSnapshot().stopping, true);
  finish(new Response("{}", { status: 503 }));
  await until(() => !service.getSnapshot().running, "the loop to end once the request returns");
  assert.equal(clock.sleeps.length, 1);
});

test("the activity file keeps outcomes only, survives a restart and tolerates damage", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qtc-activity-"));
  try {
    const path = join(dir, "activity.json");
    const entry = (index: number, status: ActivityEntry["status"]): ActivityEntry => ({
      jobId: `job-${index}`, recordType: "PULL_MASTERS", status, willRetry: false, recordsSent: 5, recordsAccepted: 5,
      recordsRejected: 0, attempt: 1, maxAttempts: 3, finishedAt: `2026-12-10T10:00:0${index}.000Z`, error: null,
    });
    const store = new FileActivityStore(path, 3);
    await store.load();
    for (let index = 0; index < 5; index += 1) await store.record(entry(index, index === 1 ? "failed" : "synced"));

    const reopened = new FileActivityStore(path, 3);
    await reopened.load();
    assert.deepEqual(reopened.entries().map((item) => item.jobId), ["job-4", "job-3", "job-2"], "newest first, capped");
    assert.deepEqual(reopened.totals(), {
      synced: 4, failed: 1, abandoned: 0, lastSyncedAt: "2026-12-10T10:00:04.000Z", lastFinishedAt: "2026-12-10T10:00:04.000Z",
    });
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(path, "utf8")).entries[0]).sort(), [
      "attempt", "error", "finishedAt", "jobId", "maxAttempts", "recordType", "recordsAccepted", "recordsRejected", "recordsSent", "status", "willRetry",
    ]);

    writeFileSync(path, "{not json", "utf8");
    const damaged = new FileActivityStore(path);
    await damaged.load();
    assert.deepEqual(damaged.entries(), []);
    assert.equal(damaged.totals().synced, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the log buffer keeps the most recent lines and numbers them", () => {
  const buffer = new LogBuffer(3);
  const seen: number[] = [];
  const stop = buffer.onEntry((entry) => seen.push(entry.seq));
  for (let index = 1; index <= 5; index += 1) buffer.sink(`line ${index}`, index === 5 ? "error" : "info");
  assert.deepEqual(buffer.entries().map((entry) => entry.line), ["line 3", "line 4", "line 5"]);
  assert.deepEqual(buffer.entries(4), [{ seq: 5, level: "error", line: "line 5" }]);
  assert.deepEqual(seen, [1, 2, 3, 4, 5]);
  stop();
  buffer.sink("line 6", "info");
  assert.equal(seen.length, 5);
});

test("the settings file is merged, not replaced, and null removes a key", () => {
  const dir = mkdtempSync(join(tmpdir(), "qtc-config-"));
  try {
    const env = { QTC_DATA_DIR: dir };
    assert.deepEqual(readConfigFile(env), {});
    writeConfigFile({ supabaseUrl: "https://example.supabase.co", apiKey: "publishable", tallyUrl: "http://localhost:9001" }, env);
    const stored = writeConfigFile({ tallyPort: 9100, tallyUrl: null }, env);
    assert.deepEqual(stored, { supabaseUrl: "https://example.supabase.co", apiKey: "publishable", tallyPort: 9100 });
    assert.deepEqual(readConfigFile(env), stored);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
