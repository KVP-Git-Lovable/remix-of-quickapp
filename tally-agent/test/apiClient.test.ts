// Backend contract: pairing, invalid credentials, heartbeat, polling, acknowledgement.
import test from "node:test";
import assert from "node:assert/strict";
import { BackendClient, type MasterRecord } from "../src/apiClient.ts";
import { AgentError, isAuthError } from "../src/errors.ts";
import {
  AGENT_ID, COMPANY_GUID, FakeBackend, hangingFetch, JOB_ID, json, PAIRING_CODE, refusedFetch, TENANT_ID, TOKEN,
} from "./helpers.ts";

const code = (expected: string) => (error: unknown) => error instanceof AgentError && error.code === expected;
const record = (name: string): MasterRecord => ({ master_type: "LEDGER", name, parent_group: null, tally_guid: null, tally_alter_id: null, metadata: {} });

function client(backend: FakeBackend, token: string | null = TOKEN, apiKey: string | null = null) {
  return new BackendClient({ baseUrl: "https://example.supabase.co/", apiKey, fetch: backend.fetch, timeoutMs: 200, getToken: async () => token });
}

test("pairing: sends the exact contract and returns the credential", async () => {
  const backend = new FakeBackend();
  const result = await client(backend, null, "public-anon-key").pair({
    pairingCode: "  tally-ab12cd34ef56 ", agentName: "QuickApp Tally Connector", agentVersion: "0.4.2", tallyPort: 9000,
  });
  assert.deepEqual(result, {
    agentId: AGENT_ID, tenantId: TENANT_ID, agentToken: TOKEN, syncConfig: { sync_interval_seconds: 30 }, heartbeatIntervalSeconds: 30,
  });
  const [call] = backend.calls;
  assert.equal(call.endpoint, "tally-agent-pair");
  assert.deepEqual(call.body, {
    pairing_code: PAIRING_CODE, agent_name: "QuickApp Tally Connector", agent_version: "0.4.2", tally_port: 9000,
  });
  assert.equal(call.authorization, null, "pairing carries no credential");
  assert.equal(call.apikey, "public-anon-key");
});

test("pairing: malformed codes never leave the machine; refusals are reported", async () => {
  const backend = new FakeBackend();
  const api = client(backend, null);
  const request = { agentName: "a", agentVersion: "0.4.2", tallyPort: 9000 };
  await assert.rejects(api.pair({ ...request, pairingCode: "TALLY-123" }), code("invalid_pairing_code_format"));
  await assert.rejects(api.pair({ ...request, pairingCode: "" }), code("invalid_pairing_code_format"));
  assert.equal(backend.calls.length, 0);

  await assert.rejects(api.pair({ ...request, pairingCode: "TALLY-000000000000" }), (error: unknown) =>
    error instanceof AgentError && error.code === "invalid_pairing_code" && error.status === 401 && !error.retryable);

  backend.failNext("tally-agent-pair", () => json(429, { error: "Too many pairing attempts. Try again later.", code: "too_many_attempts" }, { "Retry-After": "900" }));
  await assert.rejects(api.pair({ ...request, pairingCode: PAIRING_CODE }), (error: unknown) =>
    error instanceof AgentError && error.code === "too_many_attempts" && error.retryable &&
    (error as AgentError & { retryAfterSeconds?: number }).retryAfterSeconds === 900);
});

test("pairing: a 200 response without a well-formed credential is not accepted", async () => {
  const request = { pairingCode: PAIRING_CODE, agentName: "a", agentVersion: "0.4.2", tallyPort: 9000 };
  const good = { kind: "agent_paired", agent_id: AGENT_ID, tenant_id: TENANT_ID, agent_token: TOKEN, heartbeat_interval_seconds: 30 };
  for (const body of [
    { ...good, agent_token: "short" },
    { ...good, agent_token: undefined },
    { ...good, agent_id: "not-a-uuid" },
    { ...good, tenant_id: null },
    { ...good, kind: "something_else" },
    "plain text",
    [good],
  ]) {
    const backend = new FakeBackend();
    backend.failNext("tally-agent-pair", () => json(200, body));
    await assert.rejects(client(backend, null).pair(request), code("invalid_backend_response"));
  }
  const backend = new FakeBackend();
  backend.failNext("tally-agent-pair", () => new Response("<html>gateway</html>", { status: 200 }));
  await assert.rejects(client(backend, null).pair(request), code("invalid_backend_response"));
});

test("invalid credentials: unknown, revoked and missing tokens", async () => {
  const backend = new FakeBackend();
  backend.token = TOKEN;
  const wrong = client(backend, `tally_agent_${"00".repeat(32)}`);
  for (const call of [
    () => wrong.heartbeat({ tallyStatus: "disconnected" }),
    () => wrong.poll({ companyGuid: COMPANY_GUID, recordTypes: ["PULL_MASTERS"] }),
    () => wrong.submitRecords(JOB_ID, COMPANY_GUID, [record("a")]),
    () => wrong.ackFailed({ jobId: JOB_ID, errorMessage: "x", retryable: true }),
  ]) {
    await assert.rejects(call(), (error: unknown) => isAuthError(error) && (error as AgentError).status === 401 && !(error as AgentError).retryable);
  }
  // Not paired: nothing is sent at all.
  const before = backend.calls.length;
  await assert.rejects(client(backend, null).heartbeat({ tallyStatus: "disconnected" }), code("not_paired"));
  assert.equal(backend.calls.length, before);
});

test("heartbeat: request body and response validation", async () => {
  const backend = new FakeBackend();
  backend.token = TOKEN;
  const api = client(backend);

  const down = await api.heartbeat({ tallyStatus: "disconnected", agentVersion: "0.4.2", lastError: "TallyPrime could not be reached" });
  assert.deepEqual(backend.calls[0].body, { tally_status: "disconnected", agent_version: "0.4.2", last_error: "TallyPrime could not be reached" });
  assert.equal(backend.calls[0].authorization, `Bearer ${TOKEN}`);
  assert.equal(down.tallyStatus, "disconnected");
  assert.equal(down.boundCompany, null);

  const up = await api.heartbeat({ tallyStatus: "connected", companyGuid: COMPANY_GUID, companyName: "Acme Traders", agentVersion: "0.4.2", tallyVersion: "TallyPrime 5.1" });
  assert.deepEqual(backend.calls[1].body, {
    tally_status: "connected", company_guid: COMPANY_GUID, company_name: "Acme Traders", agent_version: "0.4.2", tally_version: "TallyPrime 5.1",
  });
  assert.deepEqual(up.boundCompany, { guid: COMPANY_GUID, name: "Acme Traders" });
  assert.equal(up.companyMatch, true);

  const other = await api.heartbeat({ tallyStatus: "connected", companyGuid: "another-guid", companyName: "Acme Traders" });
  assert.equal(other.tallyStatus, "company_mismatch");
  assert.equal(other.companyMatch, false);

  backend.failNext("tally-agent-heartbeat", () => json(200, { kind: "agent_heartbeat", agent_id: AGENT_ID }));
  await assert.rejects(api.heartbeat({ tallyStatus: "error" }), code("invalid_backend_response"));
  backend.failNext("tally-agent-heartbeat", () => json(503, { error: "upstream", code: "unavailable" }));
  await assert.rejects(api.heartbeat({ tallyStatus: "error" }), (error: unknown) => error instanceof AgentError && error.retryable && error.status === 503);
});

test("polling: only supported record types are requested, the company GUID is mandatory", async () => {
  const backend = new FakeBackend();
  backend.token = TOKEN;
  backend.queue.push({ id: JOB_ID, record_type: "PULL_MASTERS" }, { id: "99999999-2222-4333-8444-555555555555", record_type: "INVOICE" });
  const api = client(backend);

  await assert.rejects(api.poll({ companyGuid: "", recordTypes: ["PULL_MASTERS"] }), code("company_required"));
  await assert.rejects(api.poll({ companyGuid: COMPANY_GUID, recordTypes: [] }), code("invalid_request"));
  assert.equal(backend.calls.length, 0);

  const result = await api.poll({ companyGuid: COMPANY_GUID, companyName: "Acme Traders", limit: 5, recordTypes: ["PULL_MASTERS"] });
  assert.deepEqual(backend.calls[0].body, { company_guid: COMPANY_GUID, limit: 5, record_types: ["PULL_MASTERS"], company_name: "Acme Traders" });
  assert.equal(result.leaseSeconds, 300);
  assert.deepEqual(result.jobs, [{
    id: JOB_ID, recordType: "PULL_MASTERS", direction: "TALLY_TO_APP", sourceProduct: "quickapp", payload: {}, attempt: 1, maxAttempts: 3,
  }]);
  assert.equal(backend.queue.length, 1, "the unsupported job was not requested and stays queued");

  backend.boundGuid = "bound-guid";
  await assert.rejects(api.poll({ companyGuid: COMPANY_GUID, recordTypes: ["PULL_MASTERS"] }), (error: unknown) =>
    error instanceof AgentError && error.code === "company_mismatch" && error.status === 409);

  backend.boundGuid = null;
  backend.failNext("tally-agent-poll", () => json(200, { kind: "agent_jobs", jobs: [{ id: "nope", record_type: "PULL_MASTERS" }] }));
  await assert.rejects(api.poll({ companyGuid: COMPANY_GUID, recordTypes: ["PULL_MASTERS"] }), code("invalid_backend_response"));
  backend.failNext("tally-agent-poll", () => json(200, { kind: "agent_jobs" }));
  await assert.rejects(api.poll({ companyGuid: COMPANY_GUID, recordTypes: ["PULL_MASTERS"] }), code("invalid_backend_response"));
});

test("timeout and network recovery: transport failures are retryable errors, not crashes", async () => {
  const slow = new BackendClient({ baseUrl: "https://example.supabase.co", fetch: hangingFetch, timeoutMs: 30, getToken: async () => TOKEN });
  await assert.rejects(slow.heartbeat({ tallyStatus: "disconnected" }), (error: unknown) =>
    error instanceof AgentError && error.code === "network_timeout" && error.retryable);
  const offline = new BackendClient({ baseUrl: "https://example.supabase.co", fetch: refusedFetch, timeoutMs: 30, getToken: async () => TOKEN });
  await assert.rejects(offline.poll({ companyGuid: COMPANY_GUID, recordTypes: ["PULL_MASTERS"] }), (error: unknown) =>
    error instanceof AgentError && error.code === "network_unreachable" && error.retryable);
});

test("acknowledgement: batches, success and failure are validated, not assumed", async () => {
  const backend = new FakeBackend();
  backend.token = TOKEN;
  backend.claimed.add(JOB_ID);
  const api = client(backend);

  await assert.rejects(api.submitRecords(JOB_ID, COMPANY_GUID, []), code("invalid_request"));
  await assert.rejects(api.submitRecords(JOB_ID, COMPANY_GUID, Array.from({ length: 501 }, (_, i) => record(`L${i}`))), code("invalid_request"));
  assert.equal(backend.calls.length, 0);

  const batch = await api.submitRecords(JOB_ID, COMPANY_GUID, [record("A"), record("B")]);
  assert.deepEqual(batch, { cached: 2, rejected: 0, recordsReceived: 2 });
  assert.deepEqual(backend.calls[0].body, { job_id: JOB_ID, partial: true, company_guid: COMPANY_GUID, pulled_records: [record("A"), record("B")] });

  // The server did not account for every record: not accepted.
  backend.failNext("tally-agent-ack", () => json(200, { kind: "job_records_accepted", job_id: JOB_ID, result: { cached: 1, rejected: 0, records_received: 3 } }));
  await assert.rejects(api.submitRecords(JOB_ID, COMPANY_GUID, [record("C"), record("D")]), code("invalid_backend_response"));
  // A response for a different job is not ours.
  backend.failNext("tally-agent-ack", () => json(200, { kind: "job_records_accepted", job_id: AGENT_ID, result: { cached: 1, rejected: 0, records_received: 1 } }));
  await assert.rejects(api.submitRecords(JOB_ID, COMPANY_GUID, [record("C")]), code("invalid_backend_response"));

  // HTTP 200 whose body says the job was NOT recorded as synced.
  backend.failNext("tally-agent-ack", () => json(200, { kind: "job_acknowledged", job_id: JOB_ID, result: { job_status: "pending", cached: 0, rejected: 0 } }));
  await assert.rejects(api.ackSynced({ jobId: JOB_ID, companyGuid: COMPANY_GUID, records: [], snapshotComplete: true, summary: {} }), code("ack_not_recorded"));
  backend.failNext("tally-agent-ack", () => json(200, { ok: true }));
  await assert.rejects(api.ackSynced({ jobId: JOB_ID, companyGuid: COMPANY_GUID, records: [], snapshotComplete: true, summary: {} }), code("invalid_backend_response"));

  const done = await api.ackSynced({ jobId: JOB_ID, companyGuid: COMPANY_GUID, records: [record("E")], snapshotComplete: true, summary: { counts: { ledgers: 3 } } });
  assert.equal(done.jobStatus, "synced");
  assert.equal(done.recordsReceived, 3);
  const sent = backend.calls.at(-1)!.body;
  assert.deepEqual(
    { job_id: sent.job_id, status: sent.status, company_guid: sent.company_guid, snapshot_complete: sent.snapshot_complete, n: sent.pulled_records.length, partial: sent.partial },
    { job_id: JOB_ID, status: "synced", company_guid: COMPANY_GUID, snapshot_complete: true, n: 1, partial: undefined },
  );

  // Duplicate acknowledgement: the job is no longer ours.
  await assert.rejects(api.ackSynced({ jobId: JOB_ID, companyGuid: COMPANY_GUID, records: [], snapshotComplete: false, summary: {} }), (error: unknown) =>
    error instanceof AgentError && error.code === "job_not_claimed" && error.status === 409 && !error.retryable);
});

test("acknowledgement: failed and retryable reporting", async () => {
  const backend = new FakeBackend();
  backend.token = TOKEN;
  const api = client(backend);

  backend.claimed.add(JOB_ID);
  backend.attempts.set(JOB_ID, 1);
  const retry = await api.ackFailed({ jobId: JOB_ID, errorMessage: "TallyPrime could not be reached", retryable: true });
  assert.equal(retry.jobStatus, "pending");
  assert.equal(retry.nextAttemptAt, "2026-12-10T10:00:30.000Z");
  assert.deepEqual(backend.calls[0].body, { job_id: JOB_ID, status: "failed", error_message: "TallyPrime could not be reached", retryable: true });

  backend.claimed.add(JOB_ID);
  const terminal = await api.ackFailed({ jobId: JOB_ID, errorMessage: "", retryable: false });
  assert.equal(terminal.jobStatus, "failed");
  assert.equal(backend.calls[1].body.error_message, "Unknown error", "error_message is required by the backend");
  assert.equal(backend.calls[1].body.retryable, false);
});
