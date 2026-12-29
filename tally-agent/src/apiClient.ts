// Client for the QuickApp Tally Edge Functions. Implements the backend
// contract exactly (see supabase/functions/tally-agent-*):
//
//   POST /functions/v1/tally-agent-pair        (no auth)
//   POST /functions/v1/tally-agent-heartbeat   (Bearer device token)
//   POST /functions/v1/tally-agent-poll        (Bearer device token)
//   POST /functions/v1/tally-agent-ack         (Bearer device token)
//   POST /functions/v1/tally-agent-status      (Bearer device token; may not be deployed)
//
// Every response is validated: a 2xx status alone is never treated as success.
//
// Two versions of that contract exist. The "classic" one (the QuickApp cloud
// that is deployed today) has no heartbeat function: polling is the heartbeat,
// it hands out whole queue rows, and a job is finished with one
// acknowledgement of at most 500 records. The *Classic methods below speak it.
import { AgentError } from "./errors.ts";
import { httpRequest, type FetchLike } from "./http.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^tally_agent_[0-9a-f]{64}$/;
const PAIRING_CODE_RE = /^TALLY-[0-9A-F]{12}$/;

export type TallyStatus = "connected" | "disconnected" | "no_company" | "error";
export type MasterType = "LEDGER" | "STOCK_ITEM" | "TAX_LEDGER" | "UNIT" | "GODOWN";

export interface MasterRecord {
  master_type: MasterType;
  name: string;
  parent_group?: string | null;
  tally_guid?: string | null;
  tally_alter_id?: string | null;
  metadata: Record<string, unknown>;
}

export interface PairRequest {
  pairingCode: string;
  agentName: string;
  agentVersion: string;
  tallyPort: number;
}
export interface PairResult {
  agentId: string;
  tenantId: string;
  agentToken: string;
  syncConfig: unknown;
  heartbeatIntervalSeconds: number;
}

export interface HeartbeatRequest {
  tallyStatus: TallyStatus;
  companyGuid?: string | null;
  companyName?: string | null;
  agentVersion?: string | null;
  tallyVersion?: string | null;
  lastError?: string | null;
}
export interface HeartbeatResult {
  agentId: string;
  tenantId: string;
  /** May be "company_mismatch" or "unknown": decided by the server. */
  tallyStatus: string;
  companyMatch: boolean;
  boundCompany: { guid: string; name: string | null } | null;
  pendingJobs: number;
  syncConfig: unknown;
  heartbeatIntervalSeconds: number;
  serverTime: string | null;
}

export interface PollRequest {
  companyGuid: string;
  companyName?: string | null;
  limit?: number;
  recordTypes: readonly string[];
}
export interface AgentJob {
  id: string;
  recordType: string;
  direction: string;
  sourceProduct: string;
  payload: unknown;
  attempt: number;
  maxAttempts: number;
  /** The QuickApp record the job is about (classic contract), if any. */
  externalId?: string | null;
}

export interface ClassicPollResult {
  jobs: AgentJob[];
  syncConfig: unknown;
  serverTime: string | null;
}
export interface ClassicAck {
  jobId: string;
  status: "synced" | "failed";
  tallyGuid?: string | null;
  tallyAlterId?: string | null;
  response: Record<string, unknown>;
  errorMessage?: string | null;
  records?: MasterRecord[];
}
export interface PollResult {
  jobs: AgentJob[];
  leaseSeconds: number;
}

export interface BatchResult { cached: number; rejected: number; recordsReceived: number }
export interface AckResult {
  jobStatus: "synced" | "failed" | "pending";
  nextAttemptAt: string | null;
  cached: number;
  rejected: number;
  removed: number;
  recordsReceived: number;
}

/** What the connector tells QuickApp about its connection, so that QuickApp can tell people who are not at this computer. */
export type ConnectionReport =
  /** Synchronising. endedReason: why QuickApp could not be reached before. */
  | { state: "ok"; endedReason?: "quickapp_unreachable" | "quickapp_error" }
  /** Running, but not sure yet. */
  | { state: "checking" }
  | {
    state: "interrupted";
    reason: "tally_unreachable" | "tally_not_answering" | "tally_error" | "no_company" | "several_companies" | "wrong_company" | "stopped" | "quickapp_error";
    sinceSeconds: number;
  }
  /** The last report for now: the application exits, or this computer is being disconnected. */
  | { state: "closed"; reason: "connector_closed" | "connector_disconnected" };

export interface BackendClientOptions {
  baseUrl: string;
  apiKey?: string | null;
  fetch?: FetchLike;
  timeoutMs?: number;
  /** Returns the device token, or null when the agent is not paired. */
  getToken: () => Promise<string | null>;
}

export function normalizePairingCode(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonNegativeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}
const invalid = (endpoint: string, what: string) =>
  new AgentError("invalid_backend_response", `QuickApp returned an unexpected ${endpoint} response (${what})`, { retryable: true });

export class BackendClient {
  #baseUrl: string;
  #healthUrl: string;
  #apiKey: string | null;
  #fetch: FetchLike;
  #timeoutMs: number;
  #getToken: () => Promise<string | null>;

  constructor(options: BackendClientOptions) {
    this.#baseUrl = `${options.baseUrl.replace(/\/+$/, "")}/functions/v1`;
    this.#healthUrl = `${options.baseUrl.replace(/\/+$/, "")}/auth/v1/health`;
    this.#apiKey = options.apiKey ?? null;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#getToken = options.getToken;
  }

  /**
   * Asks QuickApp's server for a sign of life; any HTTP answer will do. Carries no
   * credential and changes nothing, so it may be repeated. Throws when nothing comes back.
   */
  async checkReachable(timeoutMs = 8_000): Promise<void> {
    await httpRequest(this.#fetch, this.#healthUrl, { method: "GET", timeoutMs, errorPrefix: "network", target: "QuickApp" });
  }

  /** Sends one request and returns the parsed JSON body of a 2xx response. */
  async #post(endpoint: string, body: unknown, authenticated: boolean, timeoutMs = this.#timeoutMs): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.#apiKey) headers.apikey = this.#apiKey;
    if (authenticated) {
      const token = await this.#getToken();
      if (!token) throw new AgentError("not_paired", "This agent is not paired with QuickApp");
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await httpRequest(this.#fetch, `${this.#baseUrl}/${endpoint}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      timeoutMs,
      errorPrefix: "network",
      target: "QuickApp",
    });

    let parsed: unknown = null;
    try {
      parsed = JSON.parse(new TextDecoder().decode(response.bytes));
    } catch { /* handled below */ }

    if (response.status >= 200 && response.status < 300) {
      if (!isObject(parsed)) throw invalid(endpoint, "body is not a JSON object");
      return parsed;
    }

    const code = isObject(parsed) && typeof parsed.code === "string" ? parsed.code : `http_${response.status}`;
    // Server messages are written for callers and contain no credentials.
    const message = isObject(parsed) && typeof parsed.error === "string"
      ? parsed.error.slice(0, 500)
      : `QuickApp returned HTTP ${response.status}`;
    const retryAfter = Number(response.headers.get("retry-after") ?? "");
    const error = new AgentError(code, message, {
      status: response.status,
      // Server faults and throttling may clear up; everything else needs a change on our side.
      retryable: response.status >= 500 || response.status === 429 || response.status === 408,
    });
    if (Number.isFinite(retryAfter) && retryAfter > 0) (error as AgentError & { retryAfterSeconds?: number }).retryAfterSeconds = retryAfter;
    throw error;
  }

  // ---- pairing ------------------------------------------------------------
  async pair(request: PairRequest): Promise<PairResult> {
    const code = normalizePairingCode(request.pairingCode);
    if (!PAIRING_CODE_RE.test(code)) {
      throw new AgentError("invalid_pairing_code_format", "A pairing code looks like TALLY-XXXXXXXXXXXX");
    }
    const data = await this.#post("tally-agent-pair", {
      pairing_code: code,
      agent_name: request.agentName,
      agent_version: request.agentVersion,
      tally_port: request.tallyPort,
    }, false);

    if (data.kind !== "agent_paired") throw invalid("pairing", "kind");
    if (typeof data.agent_id !== "string" || !UUID_RE.test(data.agent_id)) throw invalid("pairing", "agent_id");
    if (typeof data.tenant_id !== "string" || !UUID_RE.test(data.tenant_id)) throw invalid("pairing", "tenant_id");
    if (typeof data.agent_token !== "string" || !TOKEN_RE.test(data.agent_token)) throw invalid("pairing", "agent_token");
    const interval = nonNegativeInt(data.heartbeat_interval_seconds);
    return {
      agentId: data.agent_id,
      tenantId: data.tenant_id,
      agentToken: data.agent_token,
      syncConfig: data.sync_config ?? null,
      heartbeatIntervalSeconds: interval && interval >= 5 ? interval : 30,
    };
  }

  // ---- heartbeat ----------------------------------------------------------
  async heartbeat(request: HeartbeatRequest): Promise<HeartbeatResult> {
    const body: Record<string, unknown> = { tally_status: request.tallyStatus };
    if (request.companyGuid) body.company_guid = request.companyGuid;
    if (request.companyName) body.company_name = request.companyName.slice(0, 200);
    if (request.agentVersion) body.agent_version = request.agentVersion.slice(0, 60);
    if (request.tallyVersion) body.tally_version = request.tallyVersion.slice(0, 120);
    if (request.lastError) body.last_error = request.lastError.slice(0, 1000);
    const data = await this.#post("tally-agent-heartbeat", body, true);

    if (data.kind !== "agent_heartbeat") throw invalid("heartbeat", "kind");
    if (typeof data.agent_id !== "string" || typeof data.tenant_id !== "string") throw invalid("heartbeat", "agent");
    if (typeof data.tally_status !== "string" || typeof data.company_match !== "boolean") throw invalid("heartbeat", "status");
    const bound = isObject(data.bound_company) && typeof data.bound_company.guid === "string"
      ? { guid: data.bound_company.guid, name: typeof data.bound_company.name === "string" ? data.bound_company.name : null }
      : null;
    const interval = nonNegativeInt(data.heartbeat_interval_seconds);
    return {
      agentId: data.agent_id,
      tenantId: data.tenant_id,
      tallyStatus: data.tally_status,
      companyMatch: data.company_match,
      boundCompany: bound,
      pendingJobs: nonNegativeInt(data.pending_jobs) ?? 0,
      syncConfig: data.sync_config ?? null,
      heartbeatIntervalSeconds: interval && interval >= 5 ? interval : 30,
      serverTime: typeof data.server_time === "string" ? data.server_time : null,
    };
  }

  // ---- connection report ----------------------------------------------------
  /** Never part of synchronising: a QuickApp without this function answers HTTP 404. */
  async reportConnection(report: ConnectionReport, agentVersion: string, timeoutMs: number): Promise<void> {
    const body: Record<string, unknown> = { state: report.state, agent_version: agentVersion.slice(0, 60) };
    if (report.state === "ok" && report.endedReason) body.ended_reason = report.endedReason;
    if (report.state === "interrupted" || report.state === "closed") body.reason = report.reason;
    if (report.state === "interrupted") body.since_seconds = Math.min(Math.max(Math.round(report.sinceSeconds), 0), 30 * 86_400);
    const data = await this.#post("tally-agent-status", body, true, timeoutMs);
    if (data.kind !== "agent_status") throw invalid("status", "kind");
  }

  // ---- polling ------------------------------------------------------------
  async poll(request: PollRequest): Promise<PollResult> {
    if (!request.companyGuid) throw new AgentError("company_required", "A Tally company must be identified before polling");
    if (request.recordTypes.length === 0) throw new AgentError("invalid_request", "At least one record type is required");
    const body: Record<string, unknown> = {
      company_guid: request.companyGuid,
      limit: Math.min(Math.max(request.limit ?? 1, 1), 20),
      record_types: [...request.recordTypes],
    };
    if (request.companyName) body.company_name = request.companyName.slice(0, 200);
    const data = await this.#post("tally-agent-poll", body, true);

    if (data.kind !== "agent_jobs" || !Array.isArray(data.jobs)) throw invalid("poll", "jobs");
    const jobs: AgentJob[] = [];
    for (const raw of data.jobs) {
      if (!isObject(raw) || typeof raw.id !== "string" || !UUID_RE.test(raw.id) || typeof raw.record_type !== "string") {
        throw invalid("poll", "job");
      }
      jobs.push({
        id: raw.id,
        recordType: raw.record_type,
        direction: typeof raw.direction === "string" ? raw.direction : "",
        sourceProduct: typeof raw.source_product === "string" ? raw.source_product : "",
        payload: raw.payload ?? null,
        attempt: nonNegativeInt(raw.attempt) ?? 1,
        maxAttempts: nonNegativeInt(raw.max_attempts) ?? 1,
      });
    }
    return { jobs, leaseSeconds: nonNegativeInt(data.lease_seconds) ?? 300 };
  }

  // ---- classic contract ---------------------------------------------------
  /**
   * Classic poll: records the heartbeat AND claims up to `limit` jobs of any
   * type. A claimed job must be acknowledged, or it is handed out again after
   * the five-minute lease.
   */
  async pollClassic(request: { companyName?: string | null; limit?: number }): Promise<ClassicPollResult> {
    const body: Record<string, unknown> = { limit: Math.min(Math.max(request.limit ?? 1, 1), 100) };
    if (request.companyName) body.company_name = request.companyName.slice(0, 200);
    // The jobs in a lost answer are claimed but unknown here, so a slow answer is worth waiting for.
    const data = await this.#post("tally-agent-poll", body, true, this.#timeoutMs * 2);
    if (data.kind !== "agent_jobs" || !Array.isArray(data.jobs)) throw invalid("poll", "jobs");
    const jobs: AgentJob[] = [];
    for (const raw of data.jobs) {
      if (!isObject(raw) || typeof raw.id !== "string" || !UUID_RE.test(raw.id) || typeof raw.record_type !== "string") {
        throw invalid("poll", "job");
      }
      jobs.push({
        id: raw.id,
        recordType: raw.record_type,
        direction: typeof raw.direction === "string" ? raw.direction : "",
        sourceProduct: typeof raw.source_product === "string" ? raw.source_product : "",
        payload: raw.payload ?? null,
        // The classic queue counts failures; it has no attempt limit of its own.
        attempt: (nonNegativeInt(raw.retry_count) ?? 0) + 1,
        maxAttempts: (nonNegativeInt(raw.retry_count) ?? 0) + 1,
        externalId: typeof raw.external_id === "string" ? raw.external_id : null,
      });
    }
    const agent = isObject(data.agent) ? data.agent : {};
    return { jobs, syncConfig: agent.sync_config ?? null, serverTime: typeof data.server_time === "string" ? data.server_time : null };
  }

  /** Classic acknowledgement: one call finishes the job. */
  async ackClassic(input: ClassicAck): Promise<void> {
    const records = input.records ?? [];
    if (records.length > 500) throw new AgentError("invalid_request", "A batch must contain at most 500 records");
    const body: Record<string, unknown> = {
      job_id: input.jobId,
      status: input.status,
      tally_response: input.response,
      pulled_records: records,
    };
    if (input.tallyGuid) body.tally_guid = input.tallyGuid.slice(0, 200);
    if (input.tallyAlterId) body.tally_alter_id = input.tallyAlterId.slice(0, 100);
    if (input.status === "failed") body.error_message = (input.errorMessage || "Unknown error").slice(0, 4000);
    const data = await this.#post("tally-agent-ack", body, true);
    // The HTTP call succeeding is not the same as the job being recorded.
    if (data.kind !== "job_acknowledged" || data.job_id !== input.jobId || data.status !== input.status) {
      throw invalid("acknowledgement", "kind");
    }
    if (input.status === "synced" && nonNegativeInt(data.pulled_records) !== records.length) {
      throw invalid("acknowledgement", "counts do not add up");
    }
  }

  // ---- delivery + acknowledgement -----------------------------------------
  /** Delivers one intermediate batch (max 500 records). The job stays in progress. */
  async submitRecords(jobId: string, companyGuid: string, records: MasterRecord[]): Promise<BatchResult> {
    if (records.length === 0 || records.length > 500) {
      throw new AgentError("invalid_request", "A batch must contain 1 to 500 records");
    }
    const data = await this.#post("tally-agent-ack", {
      job_id: jobId, partial: true, company_guid: companyGuid, pulled_records: records,
    }, true);
    if (data.kind !== "job_records_accepted" || data.job_id !== jobId || !isObject(data.result)) {
      throw invalid("batch", "kind");
    }
    const cached = nonNegativeInt(data.result.cached);
    const rejected = nonNegativeInt(data.result.rejected);
    const received = nonNegativeInt(data.result.records_received);
    if (cached === null || rejected === null || received === null) throw invalid("batch", "counts");
    // The server must account for every record that was sent.
    if (cached + rejected !== records.length) throw invalid("batch", "counts do not add up");
    return { cached, rejected, recordsReceived: received };
  }

  /** Finishes a job successfully, optionally with a last batch of records. */
  async ackSynced(input: {
    jobId: string;
    companyGuid: string;
    records: MasterRecord[];
    snapshotComplete: boolean;
    summary: Record<string, unknown>;
  }): Promise<AckResult> {
    if (input.records.length > 500) throw new AgentError("invalid_request", "A batch must contain at most 500 records");
    const data = await this.#post("tally-agent-ack", {
      job_id: input.jobId,
      status: "synced",
      company_guid: input.companyGuid,
      tally_response: input.summary,
      pulled_records: input.records,
      snapshot_complete: input.snapshotComplete,
    }, true);
    const result = this.#ackResult(data, input.jobId);
    // The HTTP call succeeding is not the same as the job being recorded as synced.
    if (result.jobStatus !== "synced") {
      throw new AgentError("ack_not_recorded", `QuickApp recorded the job as ${result.jobStatus}, not synced`, { retryable: true });
    }
    if (result.cached + result.rejected !== input.records.length) throw invalid("acknowledgement", "counts do not add up");
    return result;
  }

  /** Reports a failed attempt. The server decides between a retry (pending) and a terminal failure. */
  async ackFailed(input: { jobId: string; errorMessage: string; retryable: boolean; companyGuid?: string | null }): Promise<AckResult> {
    const body: Record<string, unknown> = {
      job_id: input.jobId,
      status: "failed",
      error_message: (input.errorMessage || "Unknown error").slice(0, 4000),
      retryable: input.retryable,
    };
    if (input.companyGuid) body.company_guid = input.companyGuid;
    const result = this.#ackResult(await this.#post("tally-agent-ack", body, true), input.jobId);
    if (result.jobStatus === "synced") throw invalid("acknowledgement", "failed job reported as synced");
    return result;
  }

  #ackResult(data: Record<string, unknown>, jobId: string): AckResult {
    if (data.kind !== "job_acknowledged" || data.job_id !== jobId || !isObject(data.result)) {
      throw invalid("acknowledgement", "kind");
    }
    const result = data.result;
    const status = result.job_status;
    if (status !== "synced" && status !== "failed" && status !== "pending") throw invalid("acknowledgement", "job_status");
    return {
      jobStatus: status,
      nextAttemptAt: typeof result.next_attempt_at === "string" ? result.next_attempt_at : null,
      cached: nonNegativeInt(result.cached) ?? 0,
      rejected: nonNegativeInt(result.rejected) ?? 0,
      removed: nonNegativeInt(result.removed) ?? 0,
      recordsReceived: nonNegativeInt(result.records_received) ?? 0,
    };
  }
}
