// The agent: pairing, and the heartbeat -> poll -> process cycle.
// (Against the classic QuickApp cloud the cycle is poll -> process: see #classicCycle.)
//
// One cycle:
//   1. identify the open Tally company (never throws; Tally being closed is a status)
//   2. send a heartbeat with that status
//   3. if a company is connected and it is the bound one, poll for jobs
//   4. process each job, one at a time
//
// The class has no timers of its own apart from run(). A host (the CLI, or the
// desktop application through AgentService) reads getStatus() for its UI and
// may listen to onEvent to learn when that status changed.
import { BackendClient, type AgentJob, type ClassicAck, type HeartbeatResult } from "./apiClient.ts";
import type { BacklogStore } from "./backlog.ts";
import { SUPPORTED_RECORD_TYPES, type AgentConfig } from "./config.ts";
import { AgentError, isAuthError, isLostRequest, toAgentError } from "./errors.ts";
import type { FetchLike } from "./http.ts";
import { OUT_OF_SCOPE, runClassicJob, VOUCHER_UNCERTAIN } from "./jobs/classic.ts";
import { runPullMasters, type JobOutcome } from "./jobs/pullMasters.ts";
import type { Logger } from "./logger.ts";
import type { StateStore } from "./state.ts";
import { TallyClient } from "./tally/client.ts";
import { identifyCompany, type CompanyIdentity, type CompanyProblem } from "./tally/company.ts";
import type { TokenStore } from "./tokenStore.ts";

export type BackendState = "unknown" | "online" | "offline" | "unpaired" | "revoked";

/** Classic contract: jobs claimed per poll, and how long a batch may run (the lease is five minutes). */
const CLASSIC_BATCH = 10;
const CLASSIC_BATCH_BUDGET_MS = 3.5 * 60_000;
/** A pull whose report got lost is not reported later than this: QuickApp asks for fresh data instead. */
const PULL_REPORT_MAX_AGE_MS = 4 * 60_000;
/** How often a cycle looks for a sign of life from QuickApp before it counts as unreachable. */
const REACH_ATTEMPTS = 3;
/** Earlier records sent per cycle, so that QuickApp keeps being polled in between. */
const BACKLOG_BATCH = 10;
/** Earlier records are not acknowledged to QuickApp: its queue and database stay as they are. */
const NO_REPORT = { ackClassic: async () => {} };

/** Safe to show in a UI: contains no credential. */
export interface AgentStatus {
  paired: boolean;
  agentId: string | null;
  tenantId: string | null;
  backend: BackendState;
  tally: CompanyIdentity["status"] | "company_mismatch" | "unknown";
  /** Why `tally` is not "connected"; null while it is, or when the status says it all. */
  tallyProblem: CompanyProblem | null;
  /** The error code of the request that made `backend` "offline"; null otherwise. */
  backendProblem: string | null;
  company: { guid: string; name: string } | null;
  boundCompany: { guid: string; name: string | null } | null;
  lastError: string | null;
  lastHeartbeatAt: string | null;
  lastJob: { id: string; recordType: string; outcome: JobOutcome["status"]; at: string } | null;
}

export interface JobRef { id: string; recordType: string; attempt: number; maxAttempts: number }

/** Notifications for a host. They carry no credential and no accounting data. */
export type AgentEvent =
  /** getStatus() changed. */
  | { type: "status" }
  /** pendingJobs is null when QuickApp does not report it (classic contract). */
  | { type: "heartbeat"; pendingJobs: number | null }
  | { type: "job_started"; job: JobRef }
  | { type: "job_finished"; job: JobRef; outcome: JobOutcome }
  | { type: "cycle_failed"; code: string; message: string; retryInSeconds: number };

export interface AgentDeps {
  config: AgentConfig;
  tokenStore: TokenStore;
  stateStore: StateStore;
  logger: Logger;
  /** Used for QuickApp requests. */
  fetch?: FetchLike;
  /** Used for TallyPrime requests. */
  tallyFetch?: FetchLike;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => Date;
  /** Called after status changes and job steps. A listener that throws is ignored. */
  onEvent?: (event: AgentEvent) => void;
  /** Earlier QuickApp records to send to TallyPrime (classic contract only): see backlog.ts. */
  backlog?: BacklogStore;
}

export interface CycleResult {
  heartbeat: HeartbeatResult | null;
  jobs: Array<{ id: string; recordType: string; outcome: JobOutcome }>;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); }
    signal?.addEventListener("abort", done, { once: true });
  });
}

export class TallyAgent {
  readonly backend: BackendClient;
  readonly tally: TallyClient;
  #config: AgentConfig;
  #tokens: TokenStore;
  #states: StateStore;
  #log: Logger;
  #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  #now: () => Date;
  #onEvent: ((event: AgentEvent) => void) | undefined;
  #status: AgentStatus;
  #heartbeatSeconds: number;
  /** Jobs being processed right now: a job is never run twice at the same time. */
  #inFlight = new Set<string>();
  #cycleRunning = false;
  /** Which QuickApp contract the cloud speaks. Found out at run time, remembered in the state file. */
  #contract: "current" | "classic" = "current";
  #syncConfig: unknown = null;
  #pullCursor = { offset: 0 };
  /** The last classic poll returned a full batch: more jobs are probably waiting. */
  #moreWork = false;
  /**
   * Results whose acknowledgement got lost on the way (classic contract). They are sent again
   * before the next poll, because a poll makes QuickApp give up on a voucher it has no answer for.
   */
  #unreported = new Map<string, { ack: ClassicAck; pull: boolean; at: number }>();
  #backlog: BacklogStore | undefined;
  /** Earlier records tried since the agent started: a refused record is tried once per start. */
  #backlogTried = new Set<string>();
  /** The last thing logged about the earlier records, so that it is logged once. */
  #backlogNote: string | null = null;

  constructor(deps: AgentDeps) {
    this.#config = deps.config;
    this.#tokens = deps.tokenStore;
    this.#states = deps.stateStore;
    this.#log = deps.logger;
    this.#sleep = deps.sleep ?? defaultSleep;
    this.#now = deps.now ?? (() => new Date());
    this.#onEvent = deps.onEvent;
    this.#backlog = deps.backlog;
    this.#heartbeatSeconds = deps.config.heartbeatIntervalSeconds;
    this.backend = new BackendClient({
      baseUrl: deps.config.supabaseUrl,
      apiKey: deps.config.apiKey,
      fetch: deps.fetch,
      timeoutMs: deps.config.apiTimeoutMs,
      getToken: async () => {
        const token = await this.#tokens.load();
        this.#log.addSecret(token);
        return token;
      },
    });
    this.tally = new TallyClient({
      url: deps.config.tallyUrl,
      fetch: deps.tallyFetch,
      timeoutMs: deps.config.tallyTimeoutMs,
      exportTimeoutMs: deps.config.tallyExportTimeoutMs,
    });
    this.#status = {
      paired: false, agentId: null, tenantId: null, backend: "unknown", tally: "unknown", tallyProblem: null, backendProblem: null,
      company: null, boundCompany: null, lastError: null, lastHeartbeatAt: null, lastJob: null,
    };
  }

  getStatus(): AgentStatus {
    return structuredClone(this.#status);
  }

  #emit(event: AgentEvent) {
    try { this.#onEvent?.(event); } catch { /* a broken listener must not break the agent */ }
  }

  /** Loads saved pairing state. Returns whether the agent holds a credential. */
  async init(): Promise<boolean> {
    const state = await this.#states.load();
    let token: string | null = null;
    try {
      token = await this.#tokens.load();
    } catch (raw) {
      const error = toAgentError(raw);
      this.#log.error("The saved credential cannot be used", { code: error.code, error: error.message });
      this.#status.lastError = error.message;
    }
    this.#log.addSecret(token);
    const paired = !!token && !!state;
    this.#status.paired = paired;
    this.#status.agentId = paired ? state!.agentId : null;
    this.#status.tenantId = paired ? state!.tenantId : null;
    this.#status.backend = paired ? "unknown" : "unpaired";
    this.#status.backendProblem = null;
    if (paired && state!.heartbeatIntervalSeconds >= 5) this.#heartbeatSeconds = state!.heartbeatIntervalSeconds;
    this.#contract = paired && state!.contract === "classic" ? "classic" : "current";
    this.#syncConfig = paired ? state!.syncConfig ?? null : null;
    if (paired && this.#contract === "classic") this.#status.boundCompany = state!.boundCompany ?? null;
    this.#emit({ type: "status" });
    return paired;
  }

  /**
   * Exchanges a one-time pairing code for the device credential and stores it
   * securely. The credential is never returned, logged or written in plaintext.
   */
  async pair(pairingCode: string): Promise<{ agentId: string; tenantId: string }> {
    this.#log.addSecret(pairingCode.trim());
    // A pairing code works once. Do not spend it if the credential could not be stored afterwards.
    if (this.#tokens.available && !(await this.#tokens.available())) {
      throw new AgentError("token_store_unavailable", "Secure credential storage is not available on this system");
    }
    const result = await this.backend.pair({
      pairingCode,
      agentName: this.#config.agentName,
      agentVersion: this.#config.agentVersion,
      tallyPort: this.#config.tallyPort,
    });
    this.#log.addSecret(result.agentToken);
    // Save the credential first: if this fails the pairing is unusable and must be repeated.
    await this.#tokens.save(result.agentToken);
    await this.#states.save({
      agentId: result.agentId,
      tenantId: result.tenantId,
      pairedAt: this.#now().toISOString(),
      heartbeatIntervalSeconds: result.heartbeatIntervalSeconds,
      syncConfig: result.syncConfig,
    });
    this.#heartbeatSeconds = result.heartbeatIntervalSeconds;
    this.#contract = "current";
    this.#syncConfig = result.syncConfig;
    this.#pullCursor.offset = 0;
    this.#unreported.clear();
    this.#status = { ...this.#status, paired: true, agentId: result.agentId, tenantId: result.tenantId, backend: "online", backendProblem: null, lastError: null, boundCompany: null };
    this.#log.info("Paired with QuickApp", { agent_id: result.agentId, tenant_id: result.tenantId });
    this.#emit({ type: "status" });
    return { agentId: result.agentId, tenantId: result.tenantId };
  }

  /** Forgets the local credential and pairing state. */
  async unpair(): Promise<void> {
    await this.#tokens.clear();
    await this.#states.clear();
    this.#unreported.clear();
    this.#status = { ...this.#status, paired: false, agentId: null, tenantId: null, backend: "unpaired", backendProblem: null, boundCompany: null };
    this.#emit({ type: "status" });
  }

  #setBackend(next: BackendState, detail?: string, problem: string | null = null) {
    this.#status.backendProblem = problem;
    if (this.#status.backend !== next) {
      this.#log[next === "online" ? "info" : "warn"](`QuickApp connection: ${next}`, detail ? { reason: detail } : undefined);
      this.#status.backend = next;
    }
  }

  #setTally(next: AgentStatus["tally"], detail?: string | null, problem: CompanyProblem | null = null) {
    this.#status.tallyProblem = problem;
    if (this.#status.tally !== next) {
      this.#log[next === "connected" ? "info" : "warn"](`TallyPrime connection: ${next}`, detail ? { reason: detail } : undefined);
      this.#status.tally = next;
    }
  }

  /** The credential was refused: it is useless now, so remove it. */
  async #handleRevoked(error: AgentError) {
    this.#log.error("QuickApp no longer accepts this agent's credential. Pair the agent again.", { code: error.code });
    await this.#tokens.clear();
    this.#unreported.clear();
    this.#status = { ...this.#status, paired: false, backend: "revoked", backendProblem: null, lastError: "Credential revoked or replaced; pair the agent again" };
    this.#emit({ type: "status" });
  }

  /** Runs one heartbeat/poll/process cycle. Throws only AgentErrors; auth failures are handled here. */
  async cycle(): Promise<CycleResult> {
    const result: CycleResult = { heartbeat: null, jobs: [] };
    if (!this.#status.paired || this.#cycleRunning) return result;
    this.#cycleRunning = true;
    try {
      // 1. Tally
      const company = await identifyCompany(this.tally, this.#config.tallyCompanyName);
      this.#status.company = company.status === "connected" ? { guid: company.guid, name: company.name } : null;

      if (this.#contract === "classic") return await this.#classicCycle(company, result);

      // 2. Heartbeat
      let heartbeat: HeartbeatResult;
      try {
        heartbeat = await this.backend.heartbeat({
          tallyStatus: company.status,
          companyGuid: company.guid,
          companyName: company.name,
          agentVersion: this.#config.agentVersion,
          lastError: company.error,
        });
      } catch (raw) {
        const error = toAgentError(raw);
        if (isAuthError(error)) { await this.#handleRevoked(error); return result; }
        if (error.status === 404) {
          // This QuickApp cloud has no heartbeat function: it speaks the classic contract.
          await this.#setContract("classic");
          return await this.#classicCycle(company, result);
        }
        this.#setTally(company.status, company.error, company.problem);
        this.#setBackend("offline", error.message, error.code);
        this.#status.lastError = error.message;
        this.#emit({ type: "status" });
        throw error;
      }
      result.heartbeat = heartbeat;
      this.#setBackend("online");
      this.#status.lastHeartbeatAt = this.#now().toISOString();
      this.#status.boundCompany = heartbeat.boundCompany;
      if (heartbeat.heartbeatIntervalSeconds >= 5) this.#heartbeatSeconds = heartbeat.heartbeatIntervalSeconds;
      const mismatch = company.status === "connected" && !heartbeat.companyMatch;
      this.#setTally(mismatch ? "company_mismatch" : company.status, mismatch
        ? `This agent is paired for "${heartbeat.boundCompany?.name ?? heartbeat.boundCompany?.guid ?? "another company"}"`
        : company.error, company.problem);
      this.#status.lastError = mismatch ? "A different company is open in TallyPrime than the one this agent is paired for" : company.error;
      this.#emit({ type: "heartbeat", pendingJobs: heartbeat.pendingJobs });

      // 3. Poll only with an identified, matching company.
      if (company.status !== "connected" || mismatch) return result;
      let jobs: AgentJob[];
      try {
        jobs = (await this.backend.poll({
          companyGuid: company.guid,
          companyName: company.name,
          limit: 1,
          recordTypes: SUPPORTED_RECORD_TYPES,
        })).jobs;
      } catch (raw) {
        const error = toAgentError(raw);
        if (isAuthError(error)) { await this.#handleRevoked(error); return result; }
        if (error.code === "company_mismatch") { this.#setTally("company_mismatch", error.message); this.#emit({ type: "status" }); return result; }
        this.#status.lastError = error.message;
        this.#emit({ type: "status" });
        throw error;
      }

      // 4. Process.
      await this.#processJobs(jobs, { guid: company.guid, name: company.name }, result, null);
      return result;
    } finally {
      this.#cycleRunning = false;
    }
  }

  /**
   * Processes claimed jobs one at a time. The same job id is never processed
   * twice in one cycle or concurrently. `deadline` (classic contract): jobs
   * not started by then are left for QuickApp to hand out again, because
   * their lease is about to end.
   */
  async #processJobs(jobs: AgentJob[], company: { guid: string; name: string }, result: CycleResult, deadline: number | null): Promise<void> {
    const seen = new Set<string>();
    for (const job of jobs) {
      if (seen.has(job.id) || this.#inFlight.has(job.id)) {
        this.#log.warn("Ignoring a duplicate job", { job_id: job.id });
        continue;
      }
      if (deadline !== null && this.#now().getTime() > deadline) {
        this.#log.warn("Leaving a job for the next round: the batch took too long", { job_id: job.id });
        continue;
      }
      seen.add(job.id);
      this.#inFlight.add(job.id);
      const ref: JobRef = { id: job.id, recordType: job.recordType, attempt: job.attempt, maxAttempts: job.maxAttempts };
      try {
        this.#emit({ type: "job_started", job: ref });
        const outcome = await this.#process(job, company);
        result.jobs.push({ id: job.id, recordType: job.recordType, outcome });
        this.#status.lastJob = { id: job.id, recordType: job.recordType, outcome: outcome.status, at: this.#now().toISOString() };
        this.#emit({ type: "job_finished", job: ref, outcome });
      } catch (raw) {
        const error = toAgentError(raw);
        if (isAuthError(error)) { await this.#handleRevoked(error); return; }
        throw error;
      } finally {
        this.#inFlight.delete(job.id);
      }
    }
  }

  async #setContract(contract: "current" | "classic") {
    if (this.#contract === contract) return;
    this.#contract = contract;
    this.#log.info(contract === "classic"
      ? "This QuickApp has no heartbeat service; using its polling contract"
      : "This QuickApp expects the current contract; switching back");
    const state = await this.#states.load();
    if (state) await this.#states.save({ ...state, contract });
  }

  /** A harmless request first: a poll whose answer is lost leaves its jobs claimed but unknown. */
  async #reachQuickApp(): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.backend.checkReachable();
      } catch (raw) {
        if (attempt >= REACH_ATTEMPTS) throw raw;
        await this.#sleep(2_000);
      }
    }
  }

  /** Sends the kept results again. Throws while QuickApp cannot be reached, or when the credential is refused. */
  async #sendUnreported(): Promise<void> {
    for (const [jobId, entry] of [...this.#unreported]) {
      if (entry.pull && this.#now().getTime() - entry.at > PULL_REPORT_MAX_AGE_MS) {
        this.#unreported.delete(jobId);
        continue;
      }
      try {
        await this.backend.ackClassic(entry.ack);
        this.#log.info("QuickApp has now recorded the result of an earlier job", { job_id: jobId });
      } catch (raw) {
        const error = toAgentError(raw);
        if (isAuthError(error) || isLostRequest(error)) throw error;
        // Not claimed any more: the first report did arrive, only its answer was lost.
        if (error.code === "job_not_claimed") this.#log.info("QuickApp already had the result of an earlier job", { job_id: jobId });
        else this.#log.warn("QuickApp did not accept the result of an earlier job", { job_id: jobId, code: error.code, error: error.message });
      }
      this.#unreported.delete(jobId);
    }
  }

  /**
   * One cycle of the classic contract: poll (which is also the heartbeat and
   * claims jobs), then process. QuickApp is contacted only while the bound
   * Tally company is open, because a claimed job has to be processed.
   */
  async #classicCycle(company: CompanyIdentity, result: CycleResult): Promise<CycleResult> {
    this.#moreWork = false;
    if (company.status !== "connected") {
      this.#setTally(company.status, company.error, company.problem);
      this.#status.lastError = company.error;
      this.#emit({ type: "status" });
      // A kept result needs QuickApp only. If it does not get through now, a later cycle tries again.
      try {
        await this.#sendUnreported();
      } catch (raw) {
        const error = toAgentError(raw);
        if (isAuthError(error)) await this.#handleRevoked(error);
      }
      return result;
    }

    // The classic cloud does not bind the agent to a company, so the agent does it itself.
    const state = await this.#states.load();
    let bound = state?.boundCompany ?? null;
    if (!bound && state) {
      bound = { guid: company.guid, name: company.name };
      await this.#states.save({ ...state, boundCompany: bound });
      this.#log.info("This agent now works with the open Tally company", { company_guid: company.guid });
    }
    this.#status.boundCompany = bound;
    if (bound && bound.guid.toLowerCase() !== company.guid.toLowerCase()) {
      this.#setTally("company_mismatch", `This agent is paired for "${bound.name}"`);
      this.#status.lastError = "A different company is open in TallyPrime than the one this agent is paired for";
      this.#emit({ type: "status" });
      return result;
    }

    let jobs: AgentJob[];
    try {
      await this.#reachQuickApp();
      await this.#sendUnreported();
      const polled = await this.backend.pollClassic({ companyName: company.name, limit: CLASSIC_BATCH });
      jobs = polled.jobs;
      this.#syncConfig = polled.syncConfig ?? this.#syncConfig;
    } catch (raw) {
      const error = toAgentError(raw);
      if (isAuthError(error)) { await this.#handleRevoked(error); return result; }
      // A cloud that was upgraded answers the classic poll with a validation error.
      if (error.status === 400) await this.#setContract("current");
      this.#setTally(company.status, company.error, company.problem);
      this.#setBackend("offline", error.message, error.code);
      this.#status.lastError = error.message;
      this.#emit({ type: "status" });
      throw error;
    }
    this.#setBackend("online");
    this.#setTally("connected");
    this.#status.lastHeartbeatAt = this.#now().toISOString();
    this.#status.lastError = null;
    const interval = Number((this.#syncConfig as { sync_interval_seconds?: unknown } | null)?.sync_interval_seconds);
    if (Number.isFinite(interval) && interval >= 5) this.#heartbeatSeconds = interval;
    this.#moreWork = jobs.length >= CLASSIC_BATCH;
    this.#emit({ type: "heartbeat", pendingJobs: null });

    await this.#processJobs(jobs, { guid: company.guid, name: company.name }, result, this.#now().getTime() + CLASSIC_BATCH_BUDGET_MS);
    // Come back quickly to send a result again.
    if (this.#unreported.size > 0) this.#moreWork = true;
    if (this.#status.paired) await this.#sendBacklog({ guid: company.guid, name: company.name }, result);
    return result;
  }

  #noteBacklog(level: "info" | "warn", message: string, fields?: Record<string, unknown>) {
    const note = `${message} ${JSON.stringify(fields ?? {})}`;
    if (this.#backlogNote === note) return;
    this.#backlogNote = note;
    this.#log[level](message, fields);
  }

  /**
   * Sends a few earlier records (backlog.ts) to TallyPrime. They go through the
   * same code as queue jobs, with one difference: QuickApp is not told.
   */
  async #sendBacklog(company: { guid: string; name: string }, result: CycleResult): Promise<void> {
    const store = this.#backlog;
    const tenantId = this.#status.tenantId;
    if (!store || !tenantId) return;
    let snapshot;
    try {
      snapshot = await store.load(tenantId);
    } catch (raw) {
      this.#noteBacklog("warn", "The earlier-records file cannot be used", { error: toAgentError(raw).message });
      return;
    }
    if (!snapshot) return;
    const { records, progress } = snapshot;
    const waiting = records.filter((record) => {
      const entry = progress[record.key];
      return !entry || ((entry.status === "failed" || entry.status === "skipped") && !this.#backlogTried.has(record.key));
    });
    if (waiting.length === 0) {
      const count = (status: string) => records.filter((record) => progress[record.key]?.status === status).length;
      this.#noteBacklog(count("stored") + count("skipped") === records.length ? "info" : "warn", "Earlier records: nothing left to send", {
        total: records.length, stored: count("stored"), refused: count("failed"), uncertain: count("uncertain"), outside_scope: count("skipped"),
      });
      return;
    }
    this.#noteBacklog("info", "Sending earlier records to TallyPrime", { total: records.length });

    let sent = 0;
    for (const record of waiting.slice(0, BACKLOG_BATCH)) {
      const id = `earlier:${record.key}`;
      const ref: JobRef = { id, recordType: record.recordType, attempt: 1, maxAttempts: 1 };
      // An export of old rows may say "alter" for a record this company never received.
      const { action: _action, ...payload } = record.payload;
      this.#emit({ type: "job_started", job: ref });
      let outcome = await runClassicJob({
        id, recordType: record.recordType, direction: "APP_TO_TALLY", sourceProduct: "quickapp",
        payload, attempt: 1, maxAttempts: 1, externalId: record.externalId,
      }, {
        backend: NO_REPORT, tally: this.tally, logger: this.#log, company,
        preferredCompanyName: this.#config.tallyCompanyName, syncConfig: this.#syncConfig, scope: this.#config.syncScope, cursor: this.#pullCursor,
      });
      if (outcome.status === "synced") outcome = { ...outcome, note: outcome.note ? `Earlier record. ${outcome.note}` : "Earlier record" };
      this.#log[outcome.status === "synced" ? "info" : "warn"]("Earlier record finished", { record: record.key, ...outcome });
      result.jobs.push({ id, recordType: record.recordType, outcome });
      this.#status.lastJob = { id, recordType: record.recordType, outcome: outcome.status, at: this.#now().toISOString() };
      this.#emit({ type: "job_finished", job: ref, outcome });
      // TallyPrime was not reachable: nothing was sent, so nothing is recorded. The next cycle tries again.
      if (outcome.status === "abandoned" || (outcome.status === "failed" && outcome.willRetry)) return;
      sent += 1;
      this.#backlogTried.add(record.key);
      await store.mark(record.key, {
        status: outcome.status === "synced" ? "stored" : outcome.error === VOUCHER_UNCERTAIN ? "uncertain"
          : outcome.error.startsWith(OUT_OF_SCOPE) ? "skipped" : "failed",
        message: outcome.status === "synced" ? null : outcome.error,
        at: this.#now().toISOString(),
      });
    }
    if (waiting.length > sent) this.#moreWork = true;
  }

  async #process(job: AgentJob, company: { guid: string; name: string }): Promise<JobOutcome> {
    this.#log.info("Processing job", { job_id: job.id, record_type: job.recordType, attempt: job.attempt, max_attempts: job.maxAttempts });
    let outcome: JobOutcome;
    if (this.#contract === "classic") {
      outcome = await runClassicJob(job, {
        backend: this.backend,
        keepUnreported: (kept, ack) => this.#unreported.set(kept.id, { ack, pull: kept.direction !== "APP_TO_TALLY", at: this.#now().getTime() }),
        tally: this.tally, logger: this.#log, company,
        preferredCompanyName: this.#config.tallyCompanyName, syncConfig: this.#syncConfig, scope: this.#config.syncScope, cursor: this.#pullCursor,
      });
    } else if (job.recordType === "PULL_MASTERS") {
      outcome = await runPullMasters(job, {
        backend: this.backend, tally: this.tally, logger: this.#log, company,
        preferredCompanyName: this.#config.tallyCompanyName,
      });
    } else {
      // Should not happen (the agent only asks for supported types). Release it for good.
      const message = `This agent version cannot process ${job.recordType} jobs`;
      try {
        const ack = await this.backend.ackFailed({ jobId: job.id, errorMessage: message, retryable: false });
        outcome = { status: "failed", error: message, willRetry: ack.jobStatus === "pending" };
      } catch (raw) {
        const error = toAgentError(raw);
        if (isAuthError(error)) throw error;
        outcome = { status: "abandoned", reason: error.message };
      }
    }
    this.#log[outcome.status === "synced" ? "info" : "warn"]("Job finished", { job_id: job.id, ...outcome });
    return outcome;
  }

  /** Runs cycles until aborted or the credential is revoked. Network trouble backs off and recovers. */
  async run(signal?: AbortSignal): Promise<void> {
    let failures = 0;
    // A new start is a new chance for earlier records that TallyPrime refused.
    this.#backlogTried.clear();
    while (!signal?.aborted && this.#status.paired) {
      let delaySeconds = this.#heartbeatSeconds;
      try {
        await this.cycle();
        failures = 0;
        // The cycle may have learnt a new interval from QuickApp.
        delaySeconds = this.#heartbeatSeconds;
        // A full batch means more is waiting: come back quickly.
        if (this.#moreWork) delaySeconds = Math.min(delaySeconds, 2);
      } catch (raw) {
        const error = toAgentError(raw);
        failures += 1;
        // 5 s, 10 s, 20 s ... capped at the heartbeat interval (minimum 60 s cap).
        delaySeconds = Math.min(5 * 2 ** Math.min(failures - 1, 6), Math.max(this.#heartbeatSeconds, 60));
        const retryAfter = (error as AgentError & { retryAfterSeconds?: number }).retryAfterSeconds;
        if (retryAfter) delaySeconds = Math.max(delaySeconds, Math.min(retryAfter, 900));
        this.#log.warn("Cycle failed; will retry", { code: error.code, error: error.message, retry_in_seconds: delaySeconds });
        if (this.#status.paired) this.#emit({ type: "cycle_failed", code: error.code, message: error.message, retryInSeconds: delaySeconds });
      }
      if (!this.#status.paired) break;
      await this.#sleep(delaySeconds * 1000, signal);
    }
  }
}
