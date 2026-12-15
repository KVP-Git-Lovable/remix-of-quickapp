// Log sinks shared by every host of the agent (CLI, desktop application).
// The logger redacts each line before it reaches a sink, so sinks never see a
// credential.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { localTime, type LogLevel, type LogSink } from "./logger.ts";

/** Appends to <dataDir>/logs/agent-YYYY-MM-DD.log, one file per day on this computer's clock. */
export function fileLogSink(dataDir: string, now: () => Date = () => new Date()): LogSink {
  const dir = join(dataDir, "logs");
  mkdirSync(dir, { recursive: true });
  return (line) => appendFileSync(join(dir, `agent-${localTime(now()).slice(0, 10)}.log`), `${line}\n`, "utf8");
}

export interface LogEntry {
  /** Increases by one per line; lets a viewer ask only for what it has not seen. */
  seq: number;
  level: LogLevel;
  line: string;
}

/** Keeps the most recent lines in memory for a log viewer. */
export class LogBuffer {
  #max: number;
  #entries: LogEntry[] = [];
  #seq = 0;
  #listeners = new Set<(entry: LogEntry) => void>();

  constructor(max = 1000) {
    this.#max = Math.max(1, max);
  }

  readonly sink: LogSink = (line, level) => {
    const entry: LogEntry = { seq: ++this.#seq, level, line };
    this.#entries.push(entry);
    if (this.#entries.length > this.#max) this.#entries.splice(0, this.#entries.length - this.#max);
    for (const listener of this.#listeners) {
      try { listener(entry); } catch { /* a broken viewer must not break logging */ }
    }
  };

  entries(afterSeq = 0): LogEntry[] {
    return this.#entries.filter((entry) => entry.seq > afterSeq).map((entry) => ({ ...entry }));
  }

  onEntry(listener: (entry: LogEntry) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }
}
