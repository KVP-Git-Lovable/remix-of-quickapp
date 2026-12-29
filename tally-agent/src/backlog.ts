// Earlier records: QuickApp records for Tally that the cloud will not hand out
// (again), because its queue already marks them as finished. An export of
// those queue rows, placed next to the agent's settings as
// "earlier-records.json", is sent to TallyPrime by the agent itself.
//
//   * The cloud is not told anything about these records: nothing is
//     acknowledged, so the queue and the database stay exactly as they are.
//   * What happened to each record is remembered in a progress file beside the
//     export, so a record that TallyPrime stored is never sent twice.
//   * The file names the QuickApp company (tenant) it was exported for; a file
//     for another tenant is refused.
//
// File format (version 1):
//   { "version": 1, "tenant_id": "<uuid>", "exported_at": "<ISO time>",
//     "records": [ { "record_type": "LEDGER", "external_id": "<id>", "payload": { ... } } ] }
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { AgentError } from "./errors.ts";

/** The record types an export may contain, in the order they are sent (masters before vouchers). */
export const BACKLOG_TYPES: readonly string[] = ["LEDGER", "STOCK_ITEM", "SALES_VOUCHER", "RECEIPT_VOUCHER"];
const MAX_RECORDS = 20_000;

export interface BacklogRecord {
  /** `<record type>:<QuickApp id>`: identifies the record in the progress file. */
  key: string;
  recordType: string;
  externalId: string;
  payload: Record<string, unknown>;
}

/** stored: TallyPrime confirmed it. failed: TallyPrime refused it. uncertain: the answer was lost. */
/** "skipped": outside the sync scope, so nothing was sent. Looked at again at each start, like "failed". */
export type BacklogStatus = "stored" | "failed" | "uncertain" | "skipped";
export interface BacklogEntry { status: BacklogStatus; message: string | null; at: string }
export interface BacklogSnapshot { records: BacklogRecord[]; progress: Record<string, BacklogEntry> }

export interface BacklogStore {
  /** null when there is nothing to import. Throws an AgentError when the file cannot be used. */
  load(tenantId: string): Promise<BacklogSnapshot | null>;
  mark(key: string, entry: BacklogEntry): Promise<void>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const invalid = (message: string) => new AgentError("backlog_invalid", message);

/** Reads an export. The last row of a record wins; records come back in sending order. */
export function parseBacklog(text: string, tenantId: string): BacklogRecord[] {
  let data: unknown;
  try { data = JSON.parse(text.replace(/^﻿/, "")); } catch { throw invalid("The earlier-records file is not valid JSON"); }
  if (!isObject(data) || data.version !== 1 || !Array.isArray(data.records)) {
    throw invalid("The earlier-records file has an unknown format");
  }
  if (typeof data.tenant_id !== "string" || data.tenant_id.toLowerCase() !== tenantId.toLowerCase()) {
    throw invalid("The earlier-records file was exported for another QuickApp company");
  }
  if (data.records.length > MAX_RECORDS) throw invalid("The earlier-records file holds too many records");

  const byKey = new Map<string, BacklogRecord>();
  for (const raw of data.records) {
    if (!isObject(raw) || typeof raw.record_type !== "string" || !BACKLOG_TYPES.includes(raw.record_type)
      || typeof raw.external_id !== "string" || !raw.external_id.trim() || raw.external_id.length > 200 || !isObject(raw.payload)) {
      throw invalid("The earlier-records file holds a record this connector cannot read");
    }
    const key = `${raw.record_type}:${raw.external_id.trim()}`;
    byKey.delete(key);
    byKey.set(key, { key, recordType: raw.record_type, externalId: raw.external_id.trim(), payload: raw.payload });
  }
  // Array.prototype.sort is stable: within a type the file's order is kept.
  return [...byKey.values()].sort((a, b) => BACKLOG_TYPES.indexOf(a.recordType) - BACKLOG_TYPES.indexOf(b.recordType));
}

export class MemoryBacklogStore implements BacklogStore {
  text: string | null;
  progress: Record<string, BacklogEntry> = {};
  constructor(file: unknown = null) { this.text = file === null ? null : JSON.stringify(file); }
  async load(tenantId: string): Promise<BacklogSnapshot | null> {
    if (this.text === null) return null;
    return { records: parseBacklog(this.text, tenantId), progress: { ...this.progress } };
  }
  async mark(key: string, entry: BacklogEntry) { this.progress[key] = entry; }
}

export class FileBacklogStore implements BacklogStore {
  #path: string;
  #progressPath: string;
  #cache: { stamp: string; tenantId: string; records: BacklogRecord[] } | null = null;
  #progress: Record<string, BacklogEntry> | null = null;

  constructor(path: string) {
    this.#path = path;
    this.#progressPath = path.replace(/\.json$/i, "") + ".progress.json";
  }

  async load(tenantId: string): Promise<BacklogSnapshot | null> {
    let stamp: string;
    try {
      const info = await stat(this.#path);
      stamp = `${info.mtimeMs}:${info.size}`;
    } catch {
      this.#cache = null;
      return null;
    }
    if (!this.#cache || this.#cache.stamp !== stamp || this.#cache.tenantId !== tenantId) {
      this.#cache = { stamp, tenantId, records: parseBacklog(await readFile(this.#path, "utf8"), tenantId) };
    }
    return { records: this.#cache.records, progress: { ...(await this.#loadProgress()) } };
  }

  async #loadProgress(): Promise<Record<string, BacklogEntry>> {
    if (this.#progress) return this.#progress;
    const entries: Record<string, BacklogEntry> = {};
    try {
      const data = JSON.parse(await readFile(this.#progressPath, "utf8"));
      if (isObject(data) && isObject(data.entries)) {
        for (const [key, value] of Object.entries(data.entries)) {
          if (isObject(value) && (value.status === "stored" || value.status === "failed" || value.status === "uncertain" || value.status === "skipped")) {
            entries[key] = {
              status: value.status,
              message: typeof value.message === "string" ? value.message : null,
              at: typeof value.at === "string" ? value.at : "",
            };
          }
        }
      }
    } catch (raw) {
      // No progress file yet is normal. An unreadable one must not lead to sending everything again.
      if ((raw as NodeJS.ErrnoException)?.code !== "ENOENT") throw invalid("The earlier-records progress file cannot be read");
    }
    this.#progress = entries;
    return entries;
  }

  async mark(key: string, entry: BacklogEntry): Promise<void> {
    const entries = await this.#loadProgress();
    entries[key] = entry;
    await mkdir(dirname(this.#progressPath), { recursive: true });
    const temp = `${this.#progressPath}.tmp`;
    await writeFile(temp, JSON.stringify({ version: 1, entries }, null, 2), "utf8");
    await rename(temp, this.#progressPath);
  }
}
