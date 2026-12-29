// Tells QuickApp how the connection is doing, so that people who are not at
// this computer can be told too.
//
// What is reported comes from ConnectionMonitor, so QuickApp and the window
// never say different things. A report is sent when something changes and
// repeated as a sign of life: while TallyPrime is closed the agent does not
// poll, and without the repetition QuickApp could not tell that from a
// computer that is switched off. Reporting is apart from synchronising:
// whatever goes wrong here stays silent and changes nothing there. No Electron
// import: the clock and the timers are passed in.
import type { ConnectionReport } from "../../../src/apiClient.ts";
import { toAgentError } from "../../../src/errors.ts";
import type { AlertReason } from "../shared/ipc.ts";
import type { MonitorTimers } from "./connectionMonitor.ts";

export interface ReporterOptions {
  /** What to say now; null while this computer is not paired. */
  current(): ConnectionReport | null;
  send(report: ConnectionReport, timeoutMs: number): Promise<void>;
  now?: () => number;
  timers?: MonitorTimers;
}

/** QuickApp calls a connector silent after two minutes (tally_evaluate_connection): one lost report must not be enough. */
const REPEAT_MS = 40_000;
/** "refused": QuickApp does not know these reports yet, or does not accept this connector. */
type Answer = "accepted" | "failed" | "refused";
const WAIT_MS: Record<Answer, number> = { accepted: REPEAT_MS, failed: 15_000, refused: 10 * 60_000 };
const SEND_TIMEOUT_MS = 10_000;
/** Exiting does not wait longer than this for the last report. */
const CLOSE_TIMEOUT_MS = 3_000;
/** A timer this late means the computer was asleep: what was seen before that says nothing about now. */
const ASLEEP_MS = 30_000;

type EndedReason = "quickapp_unreachable" | "quickapp_error";
const key = (report: ConnectionReport) => `${report.state} ${"reason" in report ? report.reason : ""}`;

export class ConnectionReporter {
  #options: ReporterOptions;
  #now: () => number;
  #timers: MonitorTimers;
  #active = false;
  /** The report that was tried last, delivered or not. */
  #tried: string | null = null;
  #accepted = false;
  #refused = false;
  #asleep = false;
  #ended: EndedReason | null = null;
  #sending: Promise<void> | null = null;
  #timer: unknown = null;
  /** Counts the credentials, so that an answer to the previous one is not taken for an answer to this one. */
  #credential = 0;

  constructor(options: ReporterOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#timers = options.timers ?? {
      set: (callback, ms) => { const timer = setTimeout(callback, ms); timer.unref(); return timer; },
      clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
    };
  }

  start(): void {
    this.#active = true;
    this.#refused = false;
    this.#tried = null;
    this.#next();
  }

  /** The agent is about to report its status: from now on, what is known about it is recent. */
  awake(): void {
    this.#asleep = false;
  }

  /** Sends at once if there is something new to say. */
  changed(): void {
    if (!this.#active || this.#refused || this.#sending) return;
    const report = this.#report();
    if (report && key(report) !== this.#tried) this.#next();
  }

  /** An interruption is over. QuickApp could not be told of its own absence while it lasted. */
  ended(reason: AlertReason): void {
    if (reason === "quickapp_unreachable" || reason === "quickapp_error") this.#ended = reason;
  }

  /** Another credential, or none: what QuickApp answered before no longer counts. */
  reset(): void {
    this.#credential += 1;
    this.#accepted = false;
    this.#ended = null;
    this.start();
  }

  /** The last report. Waits for it only briefly, and not at all if QuickApp never accepted one. */
  async close(reason: "connector_closed" | "connector_disconnected"): Promise<void> {
    this.#active = false;
    this.#clearTimer();
    const last = async () => {
      await this.#sending;
      if (!this.#accepted || this.#refused || !this.#options.current()) return;
      await this.#options.send({ state: "closed", reason }, CLOSE_TIMEOUT_MS);
    };
    let timer: NodeJS.Timeout | undefined;
    const enough = new Promise<void>((resolve) => { timer = setTimeout(resolve, CLOSE_TIMEOUT_MS); });
    await Promise.race([last().catch(() => undefined), enough]);
    clearTimeout(timer);
  }

  #report(): ConnectionReport | null {
    const report = this.#options.current();
    if (report?.state !== "ok") return report;
    if (this.#asleep) return { state: "checking" };
    return this.#ended ? { state: "ok", endedReason: this.#ended } : report;
  }

  #next(): void {
    if (!this.#active || this.#sending) return;
    this.#clearTimer();
    const report = this.#report();
    if (!report) {
      this.#tried = null;
      return this.#schedule(REPEAT_MS);
    }
    this.#tried = key(report);
    const credential = this.#credential;
    this.#sending = this.#send(report).then((answer) => {
      this.#sending = null;
      if (credential !== this.#credential) return this.#next();
      if (answer === "accepted") {
        this.#accepted = true;
        if (report.state === "ok" && report.endedReason === this.#ended) this.#ended = null;
      }
      this.#refused = answer === "refused";
      if (!this.#active) return;
      this.#schedule(WAIT_MS[answer]);
      // Something may have changed while the report was on its way.
      this.changed();
    });
  }

  /** Never fails. */
  async #send(report: ConnectionReport): Promise<Answer> {
    try {
      await this.#options.send(report, SEND_TIMEOUT_MS);
      return "accepted";
    } catch (raw) {
      return toAgentError(raw).retryable ? "failed" : "refused";
    }
  }

  #schedule(ms: number): void {
    this.#clearTimer();
    const due = this.#now() + ms;
    this.#timer = this.#timers.set(() => {
      this.#timer = null;
      this.#refused = false;
      if (this.#now() - due > ASLEEP_MS) this.#asleep = true;
      this.#next();
    }, ms);
  }

  #clearTimer(): void {
    if (this.#timer !== null) this.#timers.clear(this.#timer);
    this.#timer = null;
  }
}
