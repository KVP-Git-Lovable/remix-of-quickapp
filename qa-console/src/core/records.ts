// The console's permanent record: one line per thing that happened, added at
// the end of one file and never changed or removed afterwards.
//
// Every check, test result, test plan, new test, decision (approve, decline,
// ignore, test is wrong), fix, repair, discard and push is a line, with a sentence in plain words and the details behind it.
// What the console "remembers" (which cases are ignored, what was fixed before)
// is worked out from these lines every time it starts, so the record and the
// console's memory cannot drift apart.
//
// No key, token or password is ever written here: text that comes from another
// program passes through redact() first (exec.ts), and append() does it again.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { redact } from "./exec.ts";

export type RecordType =
  | "check_started" | "free_check" | "stack" | "case_result" | "pages_affected"
  | "plan_made" | "plan_approved" | "test_generated" | "test_rejected" | "test_accepted"
  | "check_stopped" | "check_finished"
  | "decision"
  | "fix_started" | "fix_round" | "fix_accepted" | "fix_discarded" | "fix_left_out" | "fix_put_back"
  | "claude_use"
  | "push"
  | "backup" | "settings" | "note"
  // Written by the console's first version (TestSprite); still readable, no longer written.
  | "readonly_build" | "cases_generated";

export const RECORD_TYPES: readonly RecordType[] = [
  "check_started", "free_check", "stack", "case_result", "pages_affected",
  "plan_made", "plan_approved", "test_generated", "test_rejected", "test_accepted",
  "check_stopped", "check_finished", "decision", "fix_started", "fix_round", "fix_accepted", "fix_discarded", "fix_left_out", "fix_put_back", "claude_use",
  "push", "backup", "settings", "note", "readonly_build", "cases_generated",
];

export interface QaRecord {
  seq: number;
  /** When it happened (ISO time). */
  at: string;
  type: RecordType;
  /** The check this belongs to. */
  checkId?: string;
  /** The test case this is about. */
  caseId?: string;
  /** What happened, in a sentence a person can read. */
  text: string;
  data?: Record<string, unknown>;
}

export type NewRecord = Omit<QaRecord, "seq" | "at"> & { at?: string };

export type Decision = "approve" | "decline" | "ignore" | "unignore" | "repair";
export type ResultStatus = "passed" | "failed" | "blocked";

export interface RememberedResult {
  status: ResultStatus;
  at: string;
  checkId: string;
  /** The commit the app's code was at when the case ran. */
  head: string;
  /** True when files of the app differed from that commit (a fix that was not accepted yet). */
  uncommitted: boolean;
  reason: string;
  /** How long the run took. */
  seconds: number;
  /** What Playwright kept of a failure: file names in a folder of the console's own. */
  evidence: RememberedEvidence | null;
}

export interface RememberedEvidence {
  /** "<run>/<test>", under the console's evidence folder. */
  folder: string;
  screenshots: string[];
  video: string;
  trace: string;
  steps: { text: string; failed: boolean }[];
}

export interface RememberedFix {
  at: string;
  commit: string;
  summary: string;
  files: string[];
  rounds: number;
  /** "fix": the app was changed. "repair": the test was changed. */
  mode: "fix" | "repair";
  /** The test it was made for, in words. */
  title: string;
}

/** What the console knows from its record. */
export interface Memory {
  ignored: Map<string, { at: string; note: string }>;
  /** Declined in the check that is current; cleared when the next check starts. */
  declined: Map<string, { at: string; note: string; checkId: string }>;
  results: Map<string, RememberedResult>;
  fixes: Map<string, RememberedFix[]>;
  /** Accepted fixes the user left out of the push afterwards, by the fix's commit: the commit that undoes it. */
  leftOut: Map<string, { at: string; by: string }>;
  /** Every start of Claude that was recorded, oldest first, with what Claude Code said it used. */
  claude: { at: string; read: number; written: number; apiPrice: number }[];
  discarded: Map<string, { at: string; reason: string; rounds: number }[]>;
  /** Tests generated in this console and accepted: the feature description and the area they were written for. */
  generated: Map<string, { at: string; description: string; area: string }>;
  lastCheck: { id: string; at: string; finishedAt: string | null } | null;
  /** The last check that ran to its end: the commit it checked, and whether it ran every case that is not ignored. */
  /**
   * `covers`: the commits this check's results stand for. More than one when the check itself committed
   * new tests: those commits add test files and change nothing the other tests saw.
   */
  lastFinished: { id: string; at: string; head: string; full: boolean; covers: string[] } | null;
  lastFixAt: string | null;
  /** A fix that was started and neither accepted nor discarded yet. */
  openFix: { fixId: string; caseId: string; mode: "fix" | "repair"; at: string; round: number; files: string[]; explanation: string } | null;
  lastPush: { at: string; head: string; branch: string } | null;
  lastBackupAt: string | null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function modeOf(value: unknown): "fix" | "repair" {
  return value === "repair" ? "repair" : "fix";
}

const FILE_NAME = /^[A-Za-z0-9._-]{1,80}$/;

function evidenceOf(value: unknown): RememberedEvidence | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  const folder = str(data.folder);
  // Only names the console itself made: they become part of a file path.
  if (!/^[A-Za-z0-9_-]{1,80}\/[A-Za-z0-9_-]{1,80}$/.test(folder)) return null;
  const name = (item: unknown) => (typeof item === "string" && FILE_NAME.test(item) && !item.includes("..") ? item : "");
  return {
    folder,
    screenshots: (Array.isArray(data.screenshots) ? data.screenshots.map(name).filter(Boolean) : []).slice(0, 6),
    video: name(data.video),
    trace: name(data.trace),
    steps: (Array.isArray(data.steps) ? data.steps : []).slice(0, 120).map((step) => {
      const entry = (step ?? {}) as Record<string, unknown>;
      return { text: str(entry.text), failed: entry.failed === true };
    }).filter((step) => step.text),
  };
}

/** Replays the record into what the console remembers. */
function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** The starts of Claude since a moment, added up. */
export function claudeSince(memory: Memory, since: Date): { starts: number; read: number; written: number; apiPrice: number } {
  const total = { starts: 0, read: 0, written: 0, apiPrice: 0 };
  for (const use of memory.claude) {
    if (new Date(use.at).getTime() < since.getTime()) continue;
    total.starts += 1;
    total.read += use.read;
    total.written += use.written;
    total.apiPrice += use.apiPrice;
  }
  total.apiPrice = Math.round(total.apiPrice * 100) / 100;
  return total;
}

export function remember(records: readonly QaRecord[]): Memory {
  const memory: Memory = {
    ignored: new Map(), declined: new Map(), results: new Map(), fixes: new Map(), leftOut: new Map(), claude: [], discarded: new Map(),
    generated: new Map(), lastCheck: null, lastFinished: null, lastFixAt: null, openFix: null, lastPush: null, lastBackupAt: null,
  };
  // What each case's result was before a fix ran it again, so a discarded fix leaves no result behind.
  const beforeFix = new Map<string, Map<string, RememberedResult | null>>();
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
  for (const record of records) {
    const data = record.data ?? {};
    const caseId = record.caseId ?? "";
    switch (record.type) {
      case "check_started":
        memory.lastCheck = { id: record.checkId ?? "", at: record.at, finishedAt: null };
        // "Decline" lasts for one check: the case is raised again in the next one.
        memory.declined.clear();
        break;
      case "check_finished":
        memory.lastFinished = {
          id: record.checkId ?? "", at: record.at, head: str(data.head), full: data.full === true,
          covers: [...new Set([str(data.head), ...strings(data.covers)])].filter(Boolean),
        };
        if (memory.lastCheck && memory.lastCheck.id === record.checkId) memory.lastCheck.finishedAt = record.at;
        break;
      case "check_stopped":
        if (memory.lastCheck && memory.lastCheck.id === record.checkId) memory.lastCheck.finishedAt = record.at;
        break;
      case "case_result": {
        const status = str(data.status);
        if (!caseId || (status !== "passed" && status !== "failed" && status !== "blocked")) break;
        const earlier = beforeFix.get(str(data.fixId));
        if (earlier && !earlier.has(caseId)) earlier.set(caseId, memory.results.get(caseId) ?? null);
        memory.results.set(caseId, {
          status, at: record.at, checkId: record.checkId ?? "", head: str(data.head),
          uncommitted: data.uncommitted === true, reason: str(data.reason),
          seconds: typeof data.seconds === "number" ? data.seconds : 0, evidence: evidenceOf(data.evidence),
        });
        break;
      }
      case "test_accepted":
        if (caseId) memory.generated.set(caseId, { at: record.at, description: str(data.description), area: str(data.area) });
        // A new test is a commit: results from before it are for other code.
        memory.lastFixAt = record.at;
        break;
      case "decision": {
        if (!caseId) break;
        const decision = str(data.decision);
        const note = str(data.note);
        if (decision === "ignore") { memory.ignored.set(caseId, { at: record.at, note }); memory.declined.delete(caseId); }
        else if (decision === "unignore") memory.ignored.delete(caseId);
        else if (decision === "decline") memory.declined.set(caseId, { at: record.at, note, checkId: record.checkId ?? "" });
        else if (decision === "approve" || decision === "repair") memory.declined.delete(caseId);
        break;
      }
      case "fix_started":
        memory.openFix = { fixId: str(data.fixId), caseId, mode: modeOf(data.mode), at: record.at, round: 1, files: [], explanation: "" };
        beforeFix.set(str(data.fixId), new Map());
        break;
      case "fix_round":
        if (memory.openFix && memory.openFix.fixId === str(data.fixId)) {
          memory.openFix = {
            ...memory.openFix, round: typeof data.round === "number" ? data.round : memory.openFix.round,
            files: strings(data.files), explanation: str(data.explanation),
          };
        }
        break;
      case "fix_accepted": {
        if (memory.openFix?.fixId === str(data.fixId)) memory.openFix = null;
        beforeFix.delete(str(data.fixId));
        if (!caseId) break;
        const fix: RememberedFix = {
          at: record.at, commit: str(data.commit), summary: str(data.summary),
          files: Array.isArray(data.files) ? data.files.filter((file): file is string => typeof file === "string") : [],
          rounds: typeof data.rounds === "number" ? data.rounds : 1, mode: modeOf(data.mode), title: str(data.title),
        };
        memory.fixes.set(caseId, [...(memory.fixes.get(caseId) ?? []), fix]);
        memory.lastFixAt = record.at;
        break;
      }
      case "claude_use":
        memory.claude.push({ at: record.at, read: num(data.read), written: num(data.written), apiPrice: num(data.apiPrice) });
        break;
      case "fix_left_out":
        if (str(data.commit)) memory.leftOut.set(str(data.commit), { at: record.at, by: str(data.by) });
        break;
      case "fix_put_back":
        memory.leftOut.delete(str(data.commit));
        break;
      case "fix_discarded": {
        if (memory.openFix?.fixId === str(data.fixId)) memory.openFix = null;
        // The results the discarded fix produced are for code that no longer exists.
        for (const [id, earlier] of beforeFix.get(str(data.fixId)) ?? []) {
          if (earlier) memory.results.set(id, earlier); else memory.results.delete(id);
        }
        beforeFix.delete(str(data.fixId));
        if (!caseId) break;
        memory.discarded.set(caseId, [...(memory.discarded.get(caseId) ?? []), {
          at: record.at, reason: str(data.reason), rounds: typeof data.rounds === "number" ? data.rounds : 1,
        }]);
        break;
      }
      case "push":
        if (data.ok === true) memory.lastPush = { at: record.at, head: str(data.head), branch: str(data.branch) };
        break;
      case "backup":
        if (data.ok === true) memory.lastBackupAt = record.at;
        break;
      default:
        break;
    }
  }
  return memory;
}

function cleanValue(value: unknown, secrets: readonly string[], depth = 0): unknown {
  if (typeof value === "string") return redact(value, secrets).slice(0, 20_000);
  if (Array.isArray(value)) return depth > 6 ? [] : value.slice(0, 2_000).map((item) => cleanValue(item, secrets, depth + 1));
  if (value && typeof value === "object") {
    if (depth > 6) return {};
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      // A field that names a credential is never kept, whatever it holds.
      if (/passw(or)?d|passphrase|secret|token|api[_-]?key|authorization|credential/i.test(key)) continue;
      result[key] = cleanValue(item, secrets, depth + 1);
    }
    return result;
  }
  return value;
}

export interface SearchQuery {
  /** Words that must all appear (in the sentence, the case or the details). */
  text?: string;
  types?: readonly RecordType[];
  caseId?: string;
  /** Newest first, at most this many. */
  limit?: number;
}

export function matches(record: QaRecord, query: SearchQuery): boolean {
  if (query.types && query.types.length > 0 && !query.types.includes(record.type)) return false;
  if (query.caseId && record.caseId !== query.caseId) return false;
  const words = (query.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = `${record.text} ${record.caseId ?? ""} ${record.checkId ?? ""} ${record.type} ${JSON.stringify(record.data ?? {})}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

export class RecordStore {
  readonly file: string;
  readonly #secrets: () => readonly string[];
  #records: QaRecord[] = [];
  /** Lines of the file that could not be read (kept in the file, shown as a count). */
  unreadable = 0;

  constructor(file: string, secrets: () => readonly string[] = () => []) {
    this.file = file;
    this.#secrets = secrets;
    this.#load();
  }

  #load(): void {
    if (!existsSync(this.file)) return;
    for (const line of readFileSync(this.file, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line) as QaRecord;
        if (typeof record.seq === "number" && typeof record.at === "string" && typeof record.type === "string" && typeof record.text === "string") {
          this.#records.push(record);
        } else {
          this.unreadable += 1;
        }
      } catch {
        this.unreadable += 1;
      }
    }
  }

  /** Adds a line to the end of the record and returns it as stored. */
  append(entry: NewRecord): QaRecord {
    const secrets = this.#secrets();
    const last = this.#records[this.#records.length - 1];
    const record: QaRecord = {
      seq: (last?.seq ?? 0) + 1,
      at: entry.at ?? new Date().toISOString(),
      type: entry.type,
      ...(entry.checkId ? { checkId: entry.checkId } : {}),
      ...(entry.caseId ? { caseId: entry.caseId } : {}),
      text: redact(entry.text, secrets).slice(0, 2_000),
      ...(entry.data ? { data: cleanValue(entry.data, secrets) as Record<string, unknown> } : {}),
    };
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, `${JSON.stringify(record)}\n`, "utf8");
    this.#records.push(record);
    return record;
  }

  all(): readonly QaRecord[] {
    return this.#records;
  }

  get count(): number {
    return this.#records.length;
  }

  memory(): Memory {
    return remember(this.#records);
  }

  search(query: SearchQuery): QaRecord[] {
    const limit = Math.min(Math.max(query.limit ?? 200, 1), 5_000);
    const found: QaRecord[] = [];
    for (let index = this.#records.length - 1; index >= 0 && found.length < limit; index -= 1) {
      if (matches(this.#records[index], query)) found.push(this.#records[index]);
    }
    return found;
  }
}

function csvCell(value: string): string {
  // A cell that a spreadsheet would read as a formula is written as text.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** The records as a spreadsheet file (CSV), oldest first. */
export function toCsv(records: readonly QaRecord[]): string {
  const rows = [["Number", "When", "What", "Check", "Case", "In words", "Details"].map(csvCell).join(",")];
  for (const record of [...records].sort((a, b) => a.seq - b.seq)) {
    rows.push([
      String(record.seq), record.at, record.type, record.checkId ?? "", record.caseId ?? "", record.text,
      record.data ? JSON.stringify(record.data) : "",
    ].map(csvCell).join(","));
  }
  return `\uFEFF${rows.join("\r\n")}\r\n`;
}

export function toJson(records: readonly QaRecord[]): string {
  return `${JSON.stringify([...records].sort((a, b) => a.seq - b.seq), null, 2)}\n`;
}
