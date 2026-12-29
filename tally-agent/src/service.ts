// AgentService: the agent's lifecycle for a long-running host.
//
// It owns one TallyAgent and adds what a host with a user interface needs:
// start/stop, settings, a status snapshot, and a record of finished jobs.
// Synchronisation itself (heartbeat, polling, PULL_MASTERS, acknowledgement,
// retries) stays in TallyAgent; nothing here talks to QuickApp or TallyPrime
// in any other way, apart from the local "test Tally connection" check.
//
// This module does not import Electron. The desktop application supplies the
// token store, and reads getSnapshot(), which never contains a credential.
import { TallyAgent, type AgentEvent, type AgentStatus, type JobRef } from "./agent.ts";
import { activityEntry, type ActivityEntry, type ActivityStore, type ActivityTotals } from "./activity.ts";
import type { BacklogStore } from "./backlog.ts";
import {
  DEFAULT_AGENT_NAME, readConfigFile, resolveConfig, resolveTallyConfig, writeConfigFile, type AgentConfig,
} from "./config.ts";
import { AgentError, toAgentError } from "./errors.ts";
import type { ConnectionReport } from "./apiClient.ts";
import type { FetchLike } from "./http.ts";
import type { Logger } from "./logger.ts";
import type { StateStore } from "./state.ts";
import { TallyClient } from "./tally/client.ts";
import { identifyCompany, type CompanyIdentity } from "./tally/company.ts";
import type { TokenStore } from "./tokenStore.ts";

type Env = Record<string, string | undefined>;

/** Where settings are kept. The desktop application and the CLI share <dataDir>/config.json. */
export interface ConfigSource {
  /** The stored settings, or {} when none were saved. May throw AgentError("invalid_config"). */
  read(): Record<string, unknown>;
  /** Merges a patch into the stored settings; a null value removes a key. */
  write(patch: Record<string, unknown>): void;
}

export function fileConfigSource(env: Env = process.env): ConfigSource {
  return { read: () => readConfigFile(env), write: (patch) => { writeConfigFile(patch, env); } };
}

export function memoryConfigSource(initial: Record<string, unknown> = {}): ConfigSource {
  let stored = { ...initial };
  return {
    read: () => ({ ...stored }),
    write: (patch) => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === undefined) delete stored[key];
        else stored = { ...stored, [key]: value };
      }
    },
  };
}

/** The settings a user can change. None of them is a secret. */
export interface ServiceSettings {
  /** QuickApp Cloud address, e.g. https://<project>.supabase.co. Empty until configured. */
  supabaseUrl: string;
  tallyPort: number;
  agentName: string;
}

export interface TallyCheck {
  at: string;
  status: CompanyIdentity["status"];
  companyName: string | null;
  companyGuid: string | null;
  message: string | null;
}

/** Everything a UI may show. Contains no credential. */
export interface ServiceSnapshot {
  /** The QuickApp address is set and valid. */
  configured: boolean;
  configError: string | null;
  settings: ServiceSettings;
  paired: boolean;
  running: boolean;
  /** Stop was requested; the current request is being allowed to finish. */
  stopping: boolean;
  startedAt: string | null;
  /** From the agent core; null until the QuickApp address is configured. */
  agent: AgentStatus | null;
  /** Jobs waiting in QuickApp, as reported by the most recent heartbeat. */
  pendingJobs: number | null;
  currentJob: (JobRef & { startedAt: string }) | null;
  /** Set while the agent is waiting to try again after a failed cycle. */
  retry: { code: string; message: string; nextAttemptAt: string } | null;
  /** Result of the most recent "test Tally connection". */
  tallyCheck: TallyCheck | null;
  activity: ActivityTotals;
}

export interface ServiceDeps {
  configSource: ConfigSource;
  /** Environment overrides (QTC_*) applied on top of the stored settings. */
  env?: Env;
  tokenStore: TokenStore;
  stateStore: StateStore;
  logger: Logger;
  activity: ActivityStore;
  /** Earlier QuickApp records to send to TallyPrime: see backlog.ts. */
  backlog?: BacklogStore;
  fetch?: FetchLike;
  tallyFetch?: FetchLike;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => Date;
}

const asText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function timeout(ms: number): Promise<false> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    timer.unref?.();
  });
}

export class AgentService {
  #deps: ServiceDeps;
  #env: Env;
  #now: () => Date;
  #file: Record<string, unknown> = {};
  #config: AgentConfig | null = null;
  #configError: string | null = null;
  #agent: TallyAgent | null = null;
  #listeners = new Set<(snapshot: ServiceSnapshot) => void>();
  #controller: AbortController | null = null;
  #loop: Promise<void> | null = null;
  #stopping = false;
  #startedAt: string | null = null;
  #pendingJobs: number | null = null;
  #currentJob: (JobRef & { startedAt: string }) | null = null;
  #retry: ServiceSnapshot["retry"] = null;
  #tallyCheck: TallyCheck | null = null;
  #closed = false;
  /** Lifecycle operations run one after another (a double click must not start two loops). */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(deps: ServiceDeps) {
    this.#deps = deps;
    this.#env = deps.env ?? {};
    this.#now = deps.now ?? (() => new Date());
  }

  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Loads settings, history and saved pairing state. Call once before anything else. */
  async init(): Promise<ServiceSnapshot> {
    await this.#deps.activity.load();
    await this.#rebuild();
    return this.getSnapshot();
  }

  /** Reads the stored settings and builds the agent for them. The agent must not be running. */
  async #rebuild(): Promise<void> {
    this.#agent = null;
    this.#config = null;
    this.#configError = null;
    try {
      this.#file = this.#deps.configSource.read();
    } catch (raw) {
      this.#file = {};
      this.#configError = toAgentError(raw).message;
      return;
    }
    if (!asText(this.#file.supabaseUrl) && !asText(this.#env.QTC_SUPABASE_URL)) {
      this.#configError = "The QuickApp Cloud address is not set";
      return;
    }
    try {
      this.#config = resolveConfig(this.#file, this.#env);
    } catch (raw) {
      this.#configError = toAgentError(raw).message;
      return;
    }
    this.#agent = new TallyAgent({
      config: this.#config,
      tokenStore: this.#deps.tokenStore,
      stateStore: this.#deps.stateStore,
      logger: this.#deps.logger,
      fetch: this.#deps.fetch,
      tallyFetch: this.#deps.tallyFetch,
      sleep: this.#deps.sleep,
      now: this.#deps.now,
      onEvent: (event) => this.#onAgentEvent(event),
      backlog: this.#deps.backlog,
    });
    await this.#agent.init();
  }

  #onAgentEvent(event: AgentEvent) {
    if (event.type === "heartbeat") {
      this.#pendingJobs = event.pendingJobs;
      this.#retry = null;
    } else if (event.type === "job_started") {
      this.#currentJob = { ...event.job, startedAt: this.#now().toISOString() };
    } else if (event.type === "job_finished") {
      this.#currentJob = null;
      const entry = activityEntry(event.job, event.outcome, this.#now().toISOString());
      // The history is a convenience: failing to save it must not disturb the job.
      this.#deps.activity.record(entry).catch((raw) => {
        this.#deps.logger.warn("The sync history could not be saved", { error: toAgentError(raw).message });
      }).finally(() => this.#emit());
    } else if (event.type === "cycle_failed") {
      this.#retry = {
        code: event.code, message: event.message,
        nextAttemptAt: new Date(this.#now().getTime() + event.retryInSeconds * 1000).toISOString(),
      };
    }
    this.#emit();
  }

  #settings(): ServiceSettings {
    let tallyPort = 9000;
    try { tallyPort = resolveTallyConfig(this.#file, this.#env).tallyPort; } catch { /* reported through configError */ }
    return {
      supabaseUrl: this.#config?.supabaseUrl ?? asText(this.#file.supabaseUrl),
      tallyPort,
      agentName: this.#config?.agentName ?? (asText(this.#file.agentName) || DEFAULT_AGENT_NAME),
    };
  }

  getSnapshot(): ServiceSnapshot {
    const agent = this.#agent?.getStatus() ?? null;
    return {
      configured: !!this.#agent,
      configError: this.#configError,
      settings: this.#settings(),
      paired: agent?.paired ?? false,
      running: !!this.#loop,
      stopping: this.#stopping,
      startedAt: this.#startedAt,
      agent,
      pendingJobs: this.#pendingJobs,
      currentJob: this.#currentJob ? { ...this.#currentJob } : null,
      retry: this.#retry ? { ...this.#retry } : null,
      tallyCheck: this.#tallyCheck ? { ...this.#tallyCheck } : null,
      activity: this.#deps.activity.totals(),
    };
  }

  /** Finished jobs, newest first. Outcomes only: no payloads. */
  getActivity(): ActivityEntry[] {
    return this.#deps.activity.entries();
  }

  /** Calls the listener after every change. Returns a function that removes it. */
  subscribe(listener: (snapshot: ServiceSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #emit() {
    if (this.#listeners.size === 0) return;
    const snapshot = this.getSnapshot();
    for (const listener of this.#listeners) {
      try { listener(snapshot); } catch { /* a broken listener must not break the agent */ }
    }
  }

  #assertOpen() {
    if (this.#closed) throw new AgentError("service_closed", "The connector is shutting down");
  }

  async #startInternal(): Promise<void> {
    this.#assertOpen();
    if (this.#loop) {
      if (this.#stopping) throw new AgentError("agent_stopping", "The agent is still finishing its current request; try again in a moment");
      return;
    }
    const agent = this.#agent;
    if (!agent) throw new AgentError("not_configured", this.#configError ?? "Set the QuickApp Cloud address first");
    // Pick up a credential saved since the last check, and reset stale connection state.
    if (!(await agent.init())) {
      throw new AgentError("not_paired", agent.getStatus().lastError ?? "Pair this connector with QuickApp first");
    }
    const controller = new AbortController();
    this.#controller = controller;
    this.#startedAt = this.#now().toISOString();
    this.#retry = null;
    this.#deps.logger.info("Agent started", { agent_version: this.#config!.agentVersion, tally_url: this.#config!.tallyUrl });
    this.#loop = agent.run(controller.signal)
      .catch((raw) => {
        this.#deps.logger.error("The agent stopped unexpectedly", { error: toAgentError(raw).message });
      })
      .finally(() => {
        this.#controller = null;
        this.#loop = null;
        this.#stopping = false;
        this.#startedAt = null;
        this.#currentJob = null;
        this.#retry = null;
        this.#deps.logger.info("Agent stopped");
        this.#emit();
      });
    this.#emit();
  }

  /** Returns true when the loop has ended, false when it is still finishing a request after `timeoutMs`. */
  async #stopInternal(timeoutMs: number): Promise<boolean> {
    const loop = this.#loop;
    if (!loop) return true;
    this.#stopping = true;
    this.#emit();
    this.#controller?.abort();
    return Promise.race([loop.then(() => true as const), timeout(timeoutMs)]);
  }

  /** Starts synchronising. Does nothing when already running. */
  start(): Promise<void> {
    return this.#exclusive(() => this.#startInternal());
  }

  /**
   * Stops synchronising. A request already sent is allowed to finish; a job
   * interrupted this way is handed out again by QuickApp when its lease ends.
   */
  stop(timeoutMs = 15_000): Promise<boolean> {
    return this.#exclusive(() => this.#stopInternal(timeoutMs));
  }

  /**
   * Exchanges a one-time pairing code for the device credential, which goes
   * straight into the token store. Nothing secret is returned.
   */
  pair(pairingCode: string, options: Partial<Pick<ServiceSettings, "agentName" | "supabaseUrl">> = {}): Promise<{ agentId: string; tenantId: string }> {
    return this.#exclusive(async () => {
      this.#assertOpen();
      if (!(await this.#stopInternal(15_000))) {
        throw new AgentError("agent_stopping", "The agent is still finishing its current request; try again in a moment");
      }
      if (options.agentName !== undefined || options.supabaseUrl !== undefined) await this.#applySettings(options);
      const agent = this.#agent;
      if (!agent) throw new AgentError("not_configured", this.#configError ?? "Set the QuickApp Cloud address first");
      this.#pendingJobs = null;
      try {
        return await agent.pair(pairingCode);
      } finally {
        this.#emit();
      }
    });
  }

  /**
   * Removes the credential and pairing state from this computer. It does not
   * tell QuickApp: an administrator revokes the agent there.
   */
  unpair(): Promise<void> {
    return this.#exclusive(async () => {
      await this.#stopInternal(15_000);
      if (this.#agent) await this.#agent.unpair();
      else {
        await this.#deps.tokenStore.clear();
        await this.#deps.stateStore.clear();
      }
      this.#pendingJobs = null;
      this.#deps.logger.info("The credential was removed from this computer");
      this.#emit();
    });
  }

  async #hasCredential(): Promise<boolean> {
    try { return !!(await this.#deps.tokenStore.load()); } catch { return false; }
  }

  async #applySettings(patch: Partial<ServiceSettings>): Promise<void> {
    const next: Record<string, unknown> = { ...this.#file };
    const change: Record<string, unknown> = {};
    if (patch.supabaseUrl !== undefined) {
      const url = patch.supabaseUrl.trim().replace(/\/+$/, "");
      const current = asText(this.#file.supabaseUrl).replace(/\/+$/, "");
      // The credential belongs to one QuickApp address: never send it anywhere else.
      if (url !== current && (await this.#hasCredential())) {
        throw new AgentError("paired_address_locked", "Disconnect this connector before changing the QuickApp Cloud address");
      }
      change.supabaseUrl = url || null;
    }
    if (patch.tallyPort !== undefined) {
      change.tallyPort = patch.tallyPort;
      change.tallyUrl = null; // the address follows the port: http://localhost:<port>
    }
    if (patch.agentName !== undefined) change.agentName = patch.agentName.trim() || null;
    for (const [key, value] of Object.entries(change)) {
      if (value === null) delete next[key];
      else next[key] = value;
    }
    // Validate before anything is stored.
    resolveTallyConfig(next, this.#env);
    if (asText(next.supabaseUrl) || asText(this.#env.QTC_SUPABASE_URL)) resolveConfig(next, this.#env);
    this.#deps.configSource.write(change);
    await this.#rebuild();
  }

  /** Validates and saves settings. A running agent is restarted with them. */
  updateSettings(patch: Partial<ServiceSettings>): Promise<void> {
    return this.#exclusive(async () => {
      this.#assertOpen();
      const wasRunning = !!this.#loop && !this.#stopping;
      if (!(await this.#stopInternal(15_000))) {
        throw new AgentError("agent_stopping", "The agent is still finishing its current request; try again in a moment");
      }
      try {
        await this.#applySettings(patch);
      } finally {
        if (wasRunning && this.#agent?.getStatus().paired) await this.#startInternal().catch(() => undefined);
        this.#emit();
      }
    });
  }

  /**
   * Asks the local TallyPrime which company is open. Needs no QuickApp
   * settings and no pairing, and sends nothing to QuickApp.
   */
  async testTally(): Promise<TallyCheck> {
    let check: TallyCheck;
    const at = this.#now().toISOString();
    try {
      const tallyConfig = resolveTallyConfig(this.#file, this.#env);
      const client = new TallyClient({
        url: tallyConfig.tallyUrl, fetch: this.#deps.tallyFetch,
        timeoutMs: tallyConfig.tallyTimeoutMs, exportTimeoutMs: tallyConfig.tallyExportTimeoutMs,
      });
      const company = await identifyCompany(client, tallyConfig.tallyCompanyName);
      check = { at, status: company.status, companyName: company.name, companyGuid: company.guid, message: company.error };
    } catch (raw) {
      check = { at, status: "error", companyName: null, companyGuid: null, message: toAgentError(raw).message };
    }
    this.#tallyCheck = check;
    this.#deps.logger.info("Tally connection test", { status: check.status, reason: check.message ?? undefined });
    this.#emit();
    return { ...check };
  }

  /** Tells QuickApp how the connection is doing. Apart from synchronising: it neither waits for a job nor delays one. */
  async reportConnection(report: ConnectionReport, timeoutMs: number): Promise<void> {
    if (!this.#agent || !this.#config) throw new AgentError("not_configured", "The QuickApp Cloud address is not set");
    await this.#agent.backend.reportConnection(report, this.#config.agentVersion, timeoutMs);
  }

  /** Stops the agent and refuses further work. Safe to call more than once. */
  async shutdown(timeoutMs = 10_000): Promise<boolean> {
    if (this.#closed) return !this.#loop;
    this.#closed = true;
    const stopped = await this.#exclusive(() => this.#stopInternal(timeoutMs));
    if (!stopped) this.#deps.logger.warn("Shutting down while a request is still in progress; QuickApp will retry the job");
    return stopped;
  }
}
