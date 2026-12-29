// Decides when the user is told that the connection was interrupted or restored.
//
// It watches the agent's own status and turns it into at most one interruption
// at a time: a problem is reported only after it has lasted for a while (a
// short glitch stays silent), it is reported once, and its end is reported
// once. No Electron import: the clock, the timers and what happens with an
// alert are passed in.
import type { AgentStatus } from "../../../src/agent.ts";
import type { ConnectionReport } from "../../../src/apiClient.ts";
import type { ServiceSnapshot } from "../../../src/service.ts";
import type { AlertReason, ConnectionAlert } from "../shared/ipc.ts";
import { interruptedText, restoredText } from "../shared/alerts.ts";

export interface MonitorTimers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface MonitorOptions {
  /** How long a problem must last before it is reported, whatever it is. */
  waitMs?: number;
  /** How long the window keeps showing that the connection is back. */
  restoredMs?: number;
  now?: () => number;
  timers?: MonitorTimers;
  /** A new interruption, a new reason for it, or its end: shown outside the window. */
  onAlert(alert: ConnectionAlert): void;
  /** current() changed. */
  onChange(): void;
}

export const DEFAULT_WAIT_MS = 60_000;
/**
 * TallyPrime was closed, or its company: that is certain and does not pass by
 * itself, unlike a lost internet connection or a TallyPrime that is busy. Long
 * enough for a second look.
 */
const CERTAIN_WAIT_MS = 8_000;
const CERTAIN: AlertReason[] = ["tally_unreachable", "no_company", "several_companies", "wrong_company"];
const DEFAULT_RESTORED_MS = 15_000;
/** Long enough for the restart that follows a change of settings. */
const STOPPED_WAIT_MS = 3_000;
/** A timer this late means the computer was asleep: what was seen before that says nothing about now. */
const ASLEEP_MS = 30_000;

const TALLY_REASONS: Partial<Record<AgentStatus["tally"], AlertReason>> = {
  disconnected: "tally_unreachable", no_company: "no_company", company_mismatch: "wrong_company", error: "tally_error",
};

/**
 * "healthy": synchronising. "unknown": starting, stopping or not paired, which
 * neither starts nor ends an interruption.
 */
export function connectionState(service: ServiceSnapshot): AlertReason | "healthy" | "unknown" {
  const agent = service.agent;
  if (!agent) return "unknown";
  if (agent.backend === "revoked") return "pairing_replaced";
  if (!service.paired || service.stopping) return "unknown";
  if (!service.running) return "stopped";
  // Tally first: the classic cloud is not contacted while the company is not
  // open, so what is known about QuickApp is older than what is known about Tally.
  if (agent.tallyProblem === "tally_not_answering") return "tally_not_answering";
  if (agent.tallyProblem === "several_companies_open") return "several_companies";
  if (agent.tallyProblem === "configured_company_not_open") return "wrong_company";
  const tally = TALLY_REASONS[agent.tally];
  if (tally) return tally;
  if (agent.backend === "offline") {
    return agent.backendProblem === "network_unreachable" || agent.backendProblem === "network_timeout"
      ? "quickapp_unreachable" : "quickapp_error";
  }
  return agent.backend === "online" && agent.tally === "connected" ? "healthy" : "unknown";
}

export class ConnectionMonitor {
  #options: MonitorOptions;
  #now: () => number;
  #timers: MonitorTimers;
  #state: ReturnType<typeof connectionState> = "unknown";
  #company: string | null = null;
  /** Whether the agent has run: one that was never started was not interrupted. */
  #hasRun = false;
  /** Synchronising worked, and nothing was reported since. Someone who is only opening TallyPrime gets more time. */
  #working = false;
  /** Since when the agent is not running, whether it ever ran or not. */
  #stoppedSince: number | null = null;
  /** A problem that has not lasted long enough yet. */
  #pending: { reason: AlertReason; since: number; due: number; timer: unknown } | null = null;
  #interruption: { reason: AlertReason; since: number } | null = null;
  #alert: ConnectionAlert | null = null;
  #restoredTimer: unknown = null;
  #disposed = false;

  constructor(options: MonitorOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#timers = options.timers ?? {
      set: (callback, ms) => { const timer = setTimeout(callback, ms); timer.unref(); return timer; },
      clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
    };
  }

  /** What the window shows now: an interruption until it ends, then for a moment that it ended. */
  current(): ConnectionAlert | null {
    return this.#alert ? { ...this.#alert } : null;
  }

  /**
   * The same, for QuickApp to pass on to people elsewhere. They are also told
   * of an agent that was never started: they cannot see that it is not.
   */
  report(): Exclude<ConnectionReport, { state: "closed" }> {
    const now = this.#now();
    const idle = this.#stoppedSince !== null && now - this.#stoppedSince >= STOPPED_WAIT_MS
      ? { reason: "stopped" as const, since: this.#stoppedSince } : null;
    const held = this.#interruption ?? idle;
    if (!held) return { state: this.#state === "healthy" ? "ok" : "checking" };
    // If this arrives, QuickApp can be reached again; and the credential of a replaced connector is not accepted.
    if (held.reason === "quickapp_unreachable" || held.reason === "pairing_replaced") return { state: "checking" };
    return { state: "interrupted", reason: held.reason, sinceSeconds: (now - held.since) / 1000 };
  }

  observe(service: ServiceSnapshot): void {
    if (this.#disposed) return;
    if (service.running) this.#hasRun = true;
    this.#company = service.agent?.boundCompany?.name ?? this.#company;
    const state = connectionState(service);
    this.#state = state;
    this.#stoppedSince = state === "stopped" ? this.#stoppedSince ?? this.#now() : null;
    if (state === "unknown" || (state === "stopped" && !this.#hasRun)) return;
    if (state === "healthy") {
      this.#dropPending();
      this.#working = true;
      if (this.#interruption) this.#restored(this.#interruption.since);
      return;
    }
    if (this.#interruption?.reason === state) return this.#dropPending();
    if (this.#pending?.reason === state) return;
    this.#wait(state);
  }

  /** The user disconnected this computer: there is no connection to report on. */
  reset(): void {
    this.#dropPending();
    this.#clearRestored();
    this.#interruption = null;
    this.#hasRun = false;
    this.#working = false;
    this.#stoppedSince = null;
    this.#company = null;
    this.#state = "unknown";
    if (!this.#alert) return;
    this.#alert = null;
    this.#options.onChange();
  }

  /** The application is exiting: stopping the agent is now not worth a message. */
  dispose(): void {
    this.#disposed = true;
    this.#dropPending();
    this.#clearRestored();
  }

  #wait(reason: AlertReason): void {
    const now = this.#now();
    const before = this.#pending;
    this.#dropPending();
    if (reason === "pairing_replaced") return this.#interrupted(reason, before?.since ?? now);
    // A reason that changes while the connection stays down does not start the wait again.
    const since = reason === "stopped" ? now : before?.since ?? now;
    const wait = this.#options.waitMs ?? (this.#working && CERTAIN.includes(reason) ? CERTAIN_WAIT_MS : DEFAULT_WAIT_MS);
    const due = since + (reason === "stopped" ? STOPPED_WAIT_MS : wait);
    this.#pending = { reason, since, due, timer: this.#timers.set(() => this.#elapsed(), Math.max(0, due - now)) };
  }

  #elapsed(): void {
    const pending = this.#pending;
    if (!pending) return;
    this.#pending = null;
    // The agent was restarted or is starting: its next status decides.
    if (this.#state !== pending.reason) return;
    if (this.#now() - pending.due > ASLEEP_MS) return this.#wait(pending.reason);
    this.#interrupted(pending.reason, pending.since);
  }

  #interrupted(reason: AlertReason, since: number): void {
    this.#clearRestored();
    this.#working = false;
    // Another reason for the same interruption: it still began when the first one did.
    this.#interruption = { reason, since: this.#interruption?.since ?? since };
    this.#raise({
      state: "interrupted", reason, ...interruptedText(reason, this.#company),
      since: new Date(this.#interruption.since).toISOString(),
    });
  }

  #restored(since: number): void {
    const reason = this.#interruption!.reason;
    this.#interruption = null;
    this.#raise({
      state: "restored", reason, ...restoredText(this.#now() - since), since: new Date(since).toISOString(),
    });
    this.#restoredTimer = this.#timers.set(() => {
      this.#restoredTimer = null;
      this.#alert = null;
      this.#options.onChange();
    }, this.#options.restoredMs ?? DEFAULT_RESTORED_MS);
  }

  #raise(alert: ConnectionAlert): void {
    this.#alert = alert;
    this.#options.onAlert({ ...alert });
    this.#options.onChange();
  }

  #dropPending(): void {
    if (this.#pending) this.#timers.clear(this.#pending.timer);
    this.#pending = null;
  }

  #clearRestored(): void {
    if (this.#restoredTimer !== null) this.#timers.clear(this.#restoredTimer);
    this.#restoredTimer = null;
  }
}
