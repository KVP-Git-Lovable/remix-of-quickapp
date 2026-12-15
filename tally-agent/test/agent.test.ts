// End-to-end behaviour of the agent against an in-memory QuickApp backend and
// an in-memory TallyPrime: pairing, heartbeat, polling, Pull Masters, batch
// acknowledgement, duplicate jobs, revocation and recovery.
import test from "node:test";
import assert from "node:assert/strict";
import { TallyAgent } from "../src/agent.ts";
import { AgentError } from "../src/errors.ts";
import { splitIntoBatches } from "../src/jobs/pullMasters.ts";
import { MemoryStateStore } from "../src/state.ts";
import { MemoryTokenStore } from "../src/tokenStore.ts";
import {
  AGENT_ID, captureLogger, COMPANY_GUID, FakeBackend, FakeTally, JOB_ID, json, LINE_ERROR, PAIRING_CODE,
  refusedFetch, TENANT_ID, testConfig, TOKEN,
} from "./helpers.ts";

function setup(options: { paired?: boolean; config?: Record<string, unknown> } = {}) {
  const backend = new FakeBackend();
  const tally = new FakeTally();
  const tokenStore = new MemoryTokenStore();
  const stateStore = new MemoryStateStore();
  const { logger, lines } = captureLogger();
  const sleeps: number[] = [];
  const agent = new TallyAgent({
    config: testConfig(options.config), tokenStore, stateStore, logger,
    fetch: backend.fetch, tallyFetch: tally.fetch,
    sleep: async (ms) => { sleeps.push(ms); },
    now: () => new Date("2026-12-10T10:00:00.000Z"),
  });
  return { backend, tally, tokenStore, stateStore, logger, lines, sleeps, agent };
}

async function paired(options: { config?: Record<string, unknown> } = {}) {
  const context = setup(options);
  await context.agent.pair(PAIRING_CODE);
  return context;
}

test("acceptance: pair, connect to Tally, identify the company, pull masters, acknowledge", async () => {
  const { agent, backend, tally, tokenStore, stateStore, lines } = setup();

  assert.equal(await agent.init(), false);
  assert.deepEqual(await agent.cycle(), { heartbeat: null, jobs: [] }, "an unpaired agent does nothing");
  assert.equal(backend.calls.length, 0);

  // 1-2. Pair; the credential is stored, never returned.
  const pairing = await agent.pair(PAIRING_CODE);
  assert.deepEqual(pairing, { agentId: AGENT_ID, tenantId: TENANT_ID });
  assert.equal(JSON.stringify(pairing).includes("tally_agent_"), false);
  assert.equal(await tokenStore.load(), TOKEN);
  assert.equal(JSON.stringify(await stateStore.load()).includes(TOKEN), false, "the state file never holds the credential");
  assert.equal(JSON.stringify(agent.getStatus()).includes(TOKEN), false);

  // An administrator queues the job.
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });

  // 3-8. One cycle does the rest.
  const result = await agent.cycle();
  assert.equal(result.heartbeat!.tallyStatus, "connected");
  assert.deepEqual(result.heartbeat!.boundCompany, { guid: COMPANY_GUID, name: "Acme Traders" });
  assert.equal(result.jobs.length, 1);
  assert.deepEqual(result.jobs[0].outcome, {
    status: "synced", recordsSent: 7, recordsAccepted: 7, recordsRejected: 0, snapshotComplete: true, warnings: [],
  });

  // Heartbeat reported the company by GUID.
  assert.deepEqual(backend.callsTo("tally-agent-heartbeat")[0].body, {
    tally_status: "connected", company_guid: COMPANY_GUID, company_name: "Acme Traders", agent_version: "0.4.0",
  });
  // Poll asked only for what this agent can do.
  assert.deepEqual(backend.callsTo("tally-agent-poll")[0].body, {
    company_guid: COMPANY_GUID, limit: 1, record_types: ["PULL_MASTERS"], company_name: "Acme Traders",
  });
  // Acknowledged as synced with a validated complete snapshot.
  const ack = backend.callsTo("tally-agent-ack").at(-1)!.body;
  assert.equal(ack.status, "synced");
  assert.equal(ack.company_guid, COMPANY_GUID);
  assert.equal(ack.snapshot_complete, true);
  assert.equal(ack.tally_response.counts.ledgers, 4);
  assert.equal(backend.finished.get(JOB_ID)!.status, "synced");
  assert.deepEqual(backend.received.get(JOB_ID)!.map((record) => record.master_type).sort(),
    ["GODOWN", "LEDGER", "LEDGER", "STOCK_ITEM", "TAX_LEDGER", "TAX_LEDGER", "UNIT"]);
  // The company was checked again after reading, before anything was sent.
  assert.equal(tally.requests.filter((request) => request.id === "QTC Open Companies").length, 2);

  const status = agent.getStatus();
  assert.equal(status.backend, "online");
  assert.equal(status.tally, "connected");
  assert.deepEqual(status.lastJob, { id: JOB_ID, recordType: "PULL_MASTERS", outcome: "synced", at: "2026-12-10T10:00:00.000Z" });

  // Nothing secret was logged anywhere along the way.
  const log = lines.join("\n");
  assert.equal(log.includes(TOKEN), false);
  assert.equal(log.includes(TOKEN.slice(12)), false);
  assert.equal(log.includes(PAIRING_CODE), false);
  assert.match(log, /Paired with QuickApp/);
});

test("pairing: a failed save or a refused code leaves the agent unpaired", async () => {
  const context = setup();
  await assert.rejects(context.agent.pair("TALLY-000000000000"), (error: unknown) =>
    error instanceof AgentError && error.code === "invalid_pairing_code");
  assert.equal(await context.tokenStore.load(), null);
  assert.equal(context.agent.getStatus().paired, false);

  // Secure storage is unavailable: pairing must fail loudly rather than keep the token somewhere else.
  const broken = setup();
  broken.tokenStore.save = async () => { throw new AgentError("token_store_unavailable", "Secure credential storage is not available on this system"); };
  await assert.rejects(broken.agent.pair(PAIRING_CODE), (error: unknown) => error instanceof AgentError && error.code === "token_store_unavailable");
  assert.equal(await broken.stateStore.load(), null);
  assert.equal(broken.agent.getStatus().paired, false);
  assert.equal(broken.lines.join("\n").includes(TOKEN), false);
});

test("pairing state survives a restart", async () => {
  const first = await paired();
  const { logger } = captureLogger();
  const restarted = new TallyAgent({
    config: testConfig(), tokenStore: first.tokenStore, stateStore: first.stateStore, logger,
    fetch: first.backend.fetch, tallyFetch: first.tally.fetch,
  });
  assert.equal(await restarted.init(), true);
  assert.equal(restarted.getStatus().agentId, AGENT_ID);
  assert.equal((await restarted.cycle()).heartbeat!.tallyStatus, "connected");
});

test("heartbeat: TallyPrime being closed, empty or broken never crashes the agent and never polls", async () => {
  const { agent, backend, tally } = await paired();
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });

  tally.down = true;
  const closed = await agent.cycle();
  assert.equal(closed.heartbeat!.tallyStatus, "disconnected");
  assert.deepEqual(backend.callsTo("tally-agent-heartbeat").at(-1)!.body, {
    tally_status: "disconnected", agent_version: "0.4.0", last_error: "TallyPrime could not be reached",
  });
  assert.equal(agent.getStatus().tally, "disconnected");

  tally.down = false;
  tally.companies = [];
  assert.equal((await agent.cycle()).heartbeat!.tallyStatus, "no_company");

  tally.companies = [{ name: "Acme Traders", guid: COMPANY_GUID }];
  tally.overrides.set("QTC Open Companies", LINE_ERROR);
  assert.equal((await agent.cycle()).heartbeat!.tallyStatus, "error");
  assert.match(backend.callsTo("tally-agent-heartbeat").at(-1)!.body.last_error, /Could not find Report/);

  assert.equal(backend.callsTo("tally-agent-poll").length, 0, "no polling without an identified company");
  assert.equal(backend.queue.length, 1);

  // Tally comes back: the waiting job is picked up.
  tally.overrides.clear();
  const recovered = await agent.cycle();
  assert.equal(recovered.jobs[0].outcome.status, "synced");
  assert.equal(agent.getStatus().tally, "connected");
});

test("company GUID validation: the wrong company never polls or receives jobs", async () => {
  const { agent, backend, tally } = await paired();
  await agent.cycle(); // binds to COMPANY_GUID
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });

  // Same name, different company.
  tally.companies = [{ name: "Acme Traders", guid: "some-other-company-guid" }];
  const result = await agent.cycle();
  assert.equal(result.heartbeat!.tallyStatus, "company_mismatch");
  assert.equal(result.jobs.length, 0);
  assert.equal(backend.callsTo("tally-agent-poll").length, 1, "only the first (matching) cycle polled");
  assert.equal(agent.getStatus().tally, "company_mismatch");
  assert.equal(backend.queue.length, 1);
});

test("the company changing while a job runs fails the attempt instead of delivering mixed data", async () => {
  const { agent, backend, tally } = await paired();
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  let listings = 0;
  tally.overrides.set("QTC Open Companies", () => {
    listings += 1;
    return `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION><COMPANY NAME="Acme Traders"><GUID>${listings === 1 ? COMPANY_GUID : "switched-guid"}</GUID></COMPANY></COLLECTION></DATA></BODY></ENVELOPE>`;
  });
  const result = await agent.cycle();
  assert.deepEqual(result.jobs[0].outcome, { status: "failed", error: "The open Tally company changed while the job was running", willRetry: true });
  assert.equal(backend.received.get(JOB_ID), undefined, "no record was delivered");
  assert.equal(backend.finished.get(JOB_ID)!.status, "pending");
});

test("batch acknowledgement: 1,203 masters go out as 500 + 500 + final 203", async () => {
  const { agent, backend, tally } = await paired();
  tally.ledgers = Array.from({ length: 1200 }, (_, index) => ({ name: `Ledger ${index + 1}`, parent: "Sundry Debtors" }));
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });

  const result = await agent.cycle();
  assert.deepEqual(result.jobs[0].outcome, {
    status: "synced", recordsSent: 1203, recordsAccepted: 1203, recordsRejected: 0, snapshotComplete: true, warnings: [],
  });
  const acks = backend.callsTo("tally-agent-ack").map((call) => call.body);
  assert.deepEqual(acks.map((body) => [body.partial === true, body.pulled_records.length, body.snapshot_complete]), [
    [true, 500, undefined], [true, 500, undefined], [false, 203, true],
  ]);
  assert.ok(acks.every((body) => body.company_guid === COMPANY_GUID && body.job_id === JOB_ID));
  assert.equal(new Set(backend.received.get(JOB_ID)!.map((record) => `${record.master_type}:${record.name}`)).size, 1203);
});

test("batching respects the record and size limits", () => {
  const record = (name: string, pad = 0) => ({ master_type: "LEDGER" as const, name, parent_group: null, tally_guid: null, tally_alter_id: null, metadata: { pad: "x".repeat(pad) } });
  assert.deepEqual(splitIntoBatches([]), []);
  assert.deepEqual(splitIntoBatches(Array.from({ length: 500 }, (_, i) => record(`L${i}`))).map((batch) => batch.length), [500]);
  assert.deepEqual(splitIntoBatches(Array.from({ length: 501 }, (_, i) => record(`L${i}`))).map((batch) => batch.length), [500, 1]);
  const big = splitIntoBatches(Array.from({ length: 10 }, (_, i) => record(`L${i}`, 400_000)));
  assert.deepEqual(big.map((batch) => batch.length), [3, 3, 3, 1], "large records are split by size");
  for (const batch of big) assert.ok(Buffer.byteLength(JSON.stringify(batch)) < 2_000_000);
});

test("snapshot_complete is false unless the whole snapshot was read and validated", async () => {
  // An optional master type could not be read.
  const partial = await paired();
  partial.tally.overrides.set("QTC Godowns", LINE_ERROR);
  partial.backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  const outcome = (await partial.agent.cycle()).jobs[0].outcome;
  assert.equal(outcome.status, "synced");
  assert.equal(outcome.status === "synced" && outcome.snapshotComplete, false);
  const ack = partial.backend.callsTo("tally-agent-ack").at(-1)!.body;
  assert.equal(ack.snapshot_complete, false);
  assert.match(ack.tally_response.warnings[0], /godowns could not be retrieved/);

  // The backend rejected a record in an earlier batch.
  const rejecting = await paired();
  rejecting.tally.ledgers = Array.from({ length: 600 }, (_, index) => ({ name: `Ledger ${index + 1}`, parent: "Sundry Debtors" }));
  rejecting.backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  rejecting.backend.failNext("tally-agent-ack", () => {
    rejecting.backend.received.set(JOB_ID, new Array(499).fill({}));
    return json(200, { kind: "job_records_accepted", job_id: JOB_ID, result: { cached: 499, rejected: 1, records_received: 499 } });
  });
  const second = (await rejecting.agent.cycle()).jobs[0].outcome;
  assert.equal(second.status === "synced" && second.snapshotComplete, false);
  assert.equal(second.status === "synced" && second.recordsRejected, 1);
  assert.equal(rejecting.backend.callsTo("tally-agent-ack").at(-1)!.body.snapshot_complete, false);
});

test("failed jobs: Tally errors are reported as failed attempts, never as success", async () => {
  // Tally rejects a required request.
  const rejected = await paired();
  rejected.tally.overrides.set("QTC Ledgers", LINE_ERROR);
  rejected.backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  const first = (await rejected.agent.cycle()).jobs[0].outcome;
  assert.equal(first.status, "failed");
  assert.equal(first.status === "failed" && first.willRetry, true);
  const failure = rejected.backend.callsTo("tally-agent-ack")[0].body;
  assert.equal(failure.status, "failed");
  assert.equal(failure.retryable, true);
  assert.match(failure.error_message, /Could not find Report/);
  assert.equal(rejected.backend.received.get(JOB_ID), undefined);
  assert.equal(rejected.agent.getStatus().lastJob!.outcome, "failed");

  // An empty answer for ledgers is a failure, not an empty success.
  const empty = await paired();
  empty.tally.ledgers = [];
  empty.backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  assert.equal((await empty.agent.cycle()).jobs[0].outcome.status, "failed");
  assert.match(empty.backend.callsTo("tally-agent-ack")[0].body.error_message, /no groups or no ledgers/);

  // Retries stop when the backend says the budget is used up.
  const exhausted = await paired();
  exhausted.tally.overrides.set("QTC Ledgers", "");
  exhausted.backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  const outcomes = [];
  for (let attempt = 0; attempt < 4; attempt += 1) outcomes.push(...(await exhausted.agent.cycle()).jobs.map((job) => job.outcome));
  assert.deepEqual(outcomes.map((outcome) => outcome.status === "failed" && outcome.willRetry), [true, true, false]);
  assert.equal(exhausted.backend.finished.get(JOB_ID)!.status, "failed");
});

test("the backend answering HTTP 200 without recording the job is not treated as success", async () => {
  const { agent, backend } = await paired();
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  backend.failNext("tally-agent-ack", () => json(200, { kind: "job_acknowledged", job_id: JOB_ID, result: { job_status: "pending", cached: 0, rejected: 0 } }));
  const outcome = (await agent.cycle()).jobs[0].outcome;
  assert.equal(outcome.status, "failed");
  assert.match(outcome.status === "failed" ? outcome.error : "", /not synced/);
  const acks = backend.callsTo("tally-agent-ack").map((call) => call.body.status);
  assert.deepEqual(acks, ["synced", "failed"], "the agent reported the failed attempt afterwards");
});

test("duplicate job handling: a repeated job id is processed once, and a job that is no longer ours is abandoned", async () => {
  // The same job appears twice in one poll response.
  const duplicate = await paired();
  const job = { id: JOB_ID, record_type: "PULL_MASTERS", direction: "TALLY_TO_APP", source_product: "quickapp", payload: {}, attempt: 1, max_attempts: 3 };
  duplicate.backend.failNext("tally-agent-poll", () => {
    duplicate.backend.claimed.add(JOB_ID);
    return json(200, { kind: "agent_jobs", jobs: [job, job], lease_seconds: 300 });
  });
  const result = await duplicate.agent.cycle();
  assert.equal(result.jobs.length, 1);
  assert.equal(duplicate.backend.callsTo("tally-agent-ack").length, 1);
  assert.match(duplicate.lines.join("\n"), /Ignoring a duplicate job/);

  // A job the backend already finished / released (never claimed by us): stop, do not retry, do not report success.
  const stale = await paired();
  stale.backend.failNext("tally-agent-poll", () => json(200, { kind: "agent_jobs", jobs: [job], lease_seconds: 300 }));
  const outcome = (await stale.agent.cycle()).jobs[0].outcome;
  assert.deepEqual(outcome, { status: "abandoned", reason: "Queue job is not claimed by this agent" });
  assert.equal(stale.backend.callsTo("tally-agent-ack").length, 1, "one refused acknowledgement, then nothing more");
  assert.equal(stale.backend.finished.size, 0);

  // Overlapping cycles do not run the same work twice.
  const overlapping = await paired();
  overlapping.backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  const [a, b] = await Promise.all([overlapping.agent.cycle(), overlapping.agent.cycle()]);
  assert.equal(a.jobs.length + b.jobs.length, 1);
  assert.equal(overlapping.backend.callsTo("tally-agent-heartbeat").length, 1);
});

test("an unsupported job type is released as a permanent failure", async () => {
  const { agent, backend } = await paired();
  backend.failNext("tally-agent-poll", () => {
    backend.claimed.add(JOB_ID);
    return json(200, { kind: "agent_jobs", jobs: [{ id: JOB_ID, record_type: "RUN_SYNC" }], lease_seconds: 300 });
  });
  const outcome = (await agent.cycle()).jobs[0].outcome;
  assert.equal(outcome.status, "failed");
  const body = backend.callsTo("tally-agent-ack")[0].body;
  assert.equal(body.retryable, false);
  assert.match(body.error_message, /cannot process RUN_SYNC/);
});

test("invalid credentials: a revoked token stops the agent and removes the local credential", async () => {
  const { agent, backend, tokenStore, lines } = await paired();
  await agent.cycle();
  backend.token = null; // revoked (or replaced by a new pairing) on the server

  const result = await agent.cycle();
  assert.deepEqual(result, { heartbeat: null, jobs: [] });
  assert.equal(await tokenStore.load(), null, "a dead credential is not kept");
  const status = agent.getStatus();
  assert.equal(status.paired, false);
  assert.equal(status.backend, "revoked");
  assert.match(lines.join("\n"), /Pair the agent again/);

  const calls = backend.calls.length;
  await agent.cycle();
  await agent.run();
  assert.equal(backend.calls.length, calls, "no further requests after revocation");
});

test("revocation in the middle of a job stops the job", async () => {
  const { agent, backend, tokenStore } = await paired();
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  backend.failNext("tally-agent-ack", () => json(401, { error: "Invalid or revoked agent token", code: "invalid_agent_token" }));
  const result = await agent.cycle();
  assert.equal(result.jobs.length, 0);
  assert.equal(await tokenStore.load(), null);
  assert.equal(agent.getStatus().backend, "revoked");
  assert.equal(backend.callsTo("tally-agent-ack").length, 1);
});

test("network recovery: the loop backs off while QuickApp is unreachable and resumes by itself", async () => {
  const { agent, backend, sleeps, lines } = await paired();
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  backend.failNext("tally-agent-heartbeat", () => refusedFetch(""));
  backend.failNext("tally-agent-heartbeat", () => refusedFetch(""));
  backend.failNext("tally-agent-heartbeat", () => json(503, { error: "unavailable", code: "unavailable" }));

  const controller = new AbortController();
  let cycles = 0;
  const original = agent.cycle.bind(agent);
  agent.cycle = async () => {
    cycles += 1;
    try { return await original(); } finally { if (cycles === 5) controller.abort(); }
  };
  await agent.run(controller.signal);

  assert.deepEqual(sleeps, [5000, 10000, 20000, 30000, 30000], "exponential backoff, then the normal interval");
  assert.equal(backend.finished.get(JOB_ID)!.status, "synced", "the job was processed once the backend was reachable");
  assert.equal(agent.getStatus().backend, "online");
  const log = lines.join("\n");
  assert.match(log, /QuickApp connection: offline/);
  assert.match(log, /QuickApp connection: online/);
});

test("several companies open: the configured company is used for every request", async () => {
  const { agent, backend, tally } = await paired({ config: { tallyCompanyName: "Beta Stores" } });
  tally.companies = [{ name: "Acme Traders", guid: COMPANY_GUID }, { name: "Beta Stores", guid: "beta-guid" }];
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" });
  const result = await agent.cycle();
  assert.equal(result.heartbeat!.boundCompany!.guid, "beta-guid");
  assert.equal(result.jobs[0].outcome.status, "synced");
  assert.ok(tally.requests.filter((request) => request.id?.startsWith("QTC ") && request.id !== "QTC Open Companies")
    .every((request) => request.company === "Beta Stores"));
});
