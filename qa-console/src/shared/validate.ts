// Checks of what the window sends, used by the main process before anything
// is done with it. A request is rebuilt from its checked parts: a field the
// console does not know is dropped, a value of the wrong kind is refused.
import type { AnswerRequest, DecideRequest, Decision, EvidenceRequest, ExportRequest, FixChoiceRequest, PushRequest, SearchRequest, Settings } from "./ipc.ts";

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function shortText(value: unknown, most: number): string | null {
  return typeof value === "string" && value.length <= most ? value : null;
}

const CASE_ID = /^[A-Za-z0-9_-]{1,40}$/;
const DECISIONS: readonly Decision[] = ["approve", "decline", "ignore", "unignore", "repair"];

export function validateFolderKind(value: unknown): Checked<"project" | "backup"> {
  return value === "project" || value === "backup" ? { ok: true, value } : fail("Unknown folder kind.");
}

export function validateSettings(value: unknown): Checked<Partial<Settings>> {
  const source = record(value);
  if (!source) return fail("The settings are not readable.");
  const result: Partial<Settings> = {};
  for (const key of ["projectFolder", "mainBranch", "devBranch", "remote", "backupFolder", "modelPlan", "modelTest", "modelRepair", "modelFix"] as const) {
    if (!(key in source)) continue;
    const text = shortText(source[key], 500);
    if (text === null) return fail(`The setting ${key} is not text.`);
    result[key] = text.trim();
  }
  return { ok: true, value: result };
}

export function validateDecide(value: unknown): Checked<DecideRequest> {
  const source = record(value);
  if (!source) return fail("The request is not readable.");
  const caseId = shortText(source.caseId, 40);
  const note = shortText(source.note ?? "", 1_000);
  if (!caseId || !CASE_ID.test(caseId)) return fail("The test is not known.");
  if (!DECISIONS.includes(source.decision as Decision)) return fail("The decision is not known.");
  if (note === null) return fail("The note is too long.");
  return { ok: true, value: { caseId, decision: source.decision as Decision, note: note.trim() } };
}

export function validateAnswer(value: unknown): Checked<AnswerRequest> {
  const source = record(value);
  if (!source) return fail("The answer is not readable.");
  const option = shortText(source.option, 40);
  const text = shortText(source.text ?? "", 4_000);
  if (!option || !/^[a-z_]{1,40}$/.test(option)) return fail("The answer is not known.");
  if (text === null) return fail("The text is too long (4,000 characters at most).");
  const short = shortText(source.short ?? "", 100);
  if (short === null) return fail("The short text is too long (100 characters at most).");
  if (source.picked !== undefined && !Array.isArray(source.picked)) return fail("The list of ticked items is not readable.");
  const picked: unknown[] = source.picked ?? [];
  if (picked.length > 200 || picked.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,60}$/.test(id))) return fail("The list of ticked items is not readable.");
  return { ok: true, value: { option, text: text.trim(), short: short.trim(), picked: picked as string[] } };
}

export function validateEvidence(value: unknown): Checked<EvidenceRequest> {
  const source = record(value);
  if (!source) return fail("The request is not readable.");
  const caseId = shortText(source.caseId, 40);
  if (!caseId || !CASE_ID.test(caseId)) return fail("The test is not known.");
  if (source.what !== "trace" && source.what !== "video" && source.what !== "folder") return fail("That cannot be opened.");
  return { ok: true, value: { caseId, what: source.what } };
}

function searchParts(source: Record<string, unknown>): Checked<{ text: string; types: string[]; caseId: string }> {
  const text = shortText(source.text ?? "", 300);
  const caseId = shortText(source.caseId ?? "", 40);
  const types = Array.isArray(source.types) ? source.types : [];
  if (text === null) return fail("The search text is too long.");
  if (caseId === null || (caseId !== "" && !CASE_ID.test(caseId))) return fail("The test is not known.");
  if (types.length > 40 || types.some((type) => typeof type !== "string" || !/^[a-z_]{1,40}$/.test(type))) return fail("The kinds are not readable.");
  return { ok: true, value: { text, types: types as string[], caseId } };
}

export function validateSearch(value: unknown): Checked<SearchRequest> {
  const source = record(value);
  if (!source) return fail("The search is not readable.");
  const parts = searchParts(source);
  if (!parts.ok) return parts;
  const limit = typeof source.limit === "number" && Number.isInteger(source.limit) ? Math.min(Math.max(source.limit, 1), 2_000) : 200;
  return { ok: true, value: { ...parts.value, limit } };
}

export function validateExport(value: unknown): Checked<ExportRequest> {
  const source = record(value);
  if (!source) return fail("The request is not readable.");
  if (source.format !== "json" && source.format !== "csv") return fail("The file kind is not known.");
  const parts = searchParts(source);
  if (!parts.ok) return parts;
  return { ok: true, value: { format: source.format, ...parts.value } };
}

export function validatePush(value: unknown): Checked<PushRequest> {
  const source = record(value);
  if (!source) return fail("The request is not readable.");
  const head = shortText(source.head, 64);
  if (!head || !/^[0-9a-f]{7,64}$/.test(head)) return fail("The commit is not readable.");
  return { ok: true, value: { head, confirmDeclined: source.confirmDeclined === true } };
}

export function validateFixChoice(value: unknown): Checked<FixChoiceRequest> {
  const source = record(value);
  if (!source) return fail("The request is not readable.");
  const commit = shortText(source.commit, 64);
  if (!commit || !/^[0-9a-f]{40,64}$/.test(commit)) return fail("The fix is not known.");
  if (source.choice !== "leave_out" && source.choice !== "put_back") return fail("The choice is not known.");
  return { ok: true, value: { commit, choice: source.choice } };
}
