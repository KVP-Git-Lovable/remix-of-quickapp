// A local record of the jobs this installation has processed, for a host UI.
//
// It stores outcomes only: identifiers, counts, times and error text. Job
// payloads and the records read from TallyPrime are never written here.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { JobRef } from "./agent.ts";
import type { JobOutcome } from "./jobs/pullMasters.ts";
import { redactText } from "./logger.ts";

export interface ActivityEntry {
  jobId: string;
  recordType: string;
  status: "synced" | "failed" | "abandoned";
  /** Only for failed: QuickApp will hand the job out again. */
  willRetry: boolean;
  recordsSent: number | null;
  /** Records QuickApp confirmed it stored. */
  recordsAccepted: number | null;
  recordsRejected: number | null;
  attempt: number;
  maxAttempts: number;
  finishedAt: string;
  error: string | null;
}

export interface ActivityTotals {
  synced: number;
  failed: number;
  abandoned: number;
  lastSyncedAt: string | null;
  lastFinishedAt: string | null;
}

export interface ActivityStore {
  load(): Promise<void>;
  record(entry: ActivityEntry): Promise<void>;
  entries(): ActivityEntry[];
  totals(): ActivityTotals;
}

const EMPTY_TOTALS: ActivityTotals = { synced: 0, failed: 0, abandoned: 0, lastSyncedAt: null, lastFinishedAt: null };

export function activityEntry(job: JobRef, outcome: JobOutcome, finishedAt: string): ActivityEntry {
  const base = {
    jobId: job.id, recordType: job.recordType, attempt: job.attempt, maxAttempts: job.maxAttempts, finishedAt,
  };
  if (outcome.status === "synced") {
    return {
      ...base, status: "synced", willRetry: false, recordsSent: outcome.recordsSent,
      recordsAccepted: outcome.recordsAccepted, recordsRejected: outcome.recordsRejected,
      error: outcome.note !== undefined ? outcome.note
        : outcome.snapshotComplete ? null : "Some masters could not be read; the previous snapshot was kept for those",
    };
  }
  const text = outcome.status === "failed" ? outcome.error : outcome.reason;
  return {
    ...base, status: outcome.status, willRetry: outcome.status === "failed" && outcome.willRetry,
    recordsSent: null, recordsAccepted: null, recordsRejected: null,
    error: redactText(String(text)).slice(0, 500),
  };
}

export class MemoryActivityStore implements ActivityStore {
  #max: number;
  #entries: ActivityEntry[] = [];
  #totals: ActivityTotals = { ...EMPTY_TOTALS };

  constructor(max = 200) { this.#max = Math.max(1, max); }

  async load(): Promise<void> { /* nothing to read */ }

  async record(entry: ActivityEntry): Promise<void> {
    this.apply(entry);
  }

  /** Newest first. */
  entries(): ActivityEntry[] { return this.#entries.map((entry) => ({ ...entry })); }
  totals(): ActivityTotals { return { ...this.#totals }; }

  protected apply(entry: ActivityEntry) {
    this.#entries.unshift({ ...entry });
    if (this.#entries.length > this.#max) this.#entries.length = this.#max;
    this.#totals[entry.status] += 1;
    this.#totals.lastFinishedAt = entry.finishedAt;
    if (entry.status === "synced") this.#totals.lastSyncedAt = entry.finishedAt;
  }

  protected restore(entries: ActivityEntry[], totals: ActivityTotals) {
    this.#entries = entries.slice(0, this.#max);
    this.#totals = totals;
  }
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isTime = (value: unknown): value is string | null => value === null || typeof value === "string";

function validEntry(value: unknown): value is ActivityEntry {
  const entry = value as ActivityEntry;
  return !!entry && typeof entry === "object" && typeof entry.jobId === "string" && typeof entry.recordType === "string" &&
    ["synced", "failed", "abandoned"].includes(entry.status) && typeof entry.finishedAt === "string";
}

/** Persists to one JSON file. A missing or damaged file is treated as an empty history. */
export class FileActivityStore extends MemoryActivityStore {
  #path: string;

  constructor(path: string, max = 200) {
    super(max);
    this.#path = path;
  }

  override async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.#path, "utf8"));
      const entries = Array.isArray(parsed?.entries) ? parsed.entries.filter(validEntry) : [];
      const totals = parsed?.totals ?? {};
      this.restore(entries, {
        synced: isCount(totals.synced) ? totals.synced : 0,
        failed: isCount(totals.failed) ? totals.failed : 0,
        abandoned: isCount(totals.abandoned) ? totals.abandoned : 0,
        lastSyncedAt: isTime(totals.lastSyncedAt) ? totals.lastSyncedAt : null,
        lastFinishedAt: isTime(totals.lastFinishedAt) ? totals.lastFinishedAt : null,
      });
    } catch {
      this.restore([], { ...EMPTY_TOTALS });
    }
  }

  override async record(entry: ActivityEntry): Promise<void> {
    this.apply(entry);
    await mkdir(dirname(this.#path), { recursive: true });
    const temp = `${this.#path}.tmp`;
    await writeFile(temp, JSON.stringify({ v: 1, totals: this.totals(), entries: this.entries() }), "utf8");
    await rename(temp, this.#path);
  }
}
