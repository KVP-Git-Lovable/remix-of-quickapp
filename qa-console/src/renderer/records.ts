// The Records screen: the permanent record of what happened, newest first,
// and its daily copy.
import type { ConsoleSnapshot, RecordView } from "../shared/ipc.ts";
import { button, h, plural, when } from "./dom.ts";
import { addScreen, ask, type Shell } from "./screens.ts";

export const TYPE_WORDS: Record<string, string> = {
  check_started: "Check started",
  free_check: "Free check",
  stack: "Test database and test copy",
  case_result: "Test result",
  plan_made: "Test plan written",
  plan_approved: "Test plan approved",
  test_generated: "Test generated",
  test_rejected: "Test rejected",
  test_accepted: "Test accepted",
  pages_affected: "Pages affected",
  check_stopped: "Check stopped",
  check_finished: "Check finished",
  decision: "Decision",
  fix_started: "Fix started",
  fix_round: "Fix try",
  fix_accepted: "Fix or repair accepted",
  fix_discarded: "Fix or repair discarded",
  fix_left_out: "Fix left out of the push",
  claude_use: "Claude was used",
  fix_put_back: "Fix put back",
  push: "Push",
  backup: "Backup",
  settings: "Settings",
  note: "Note",
  // Written by the console's first version; still shown.
  readonly_build: "Read-only copy",
  cases_generated: "New tests",
};

export const recordsUi = { rows: [] as RecordView[], loadedFor: -1, open: new Set<number>(), text: "", types: new Set<string>(), caseId: "" };

export function loadRecords(shell: Shell): void {
  void shell.api.searchRecords({ text: recordsUi.text, types: [...recordsUi.types], caseId: recordsUi.caseId, limit: 300 }).then((rows) => {
    recordsUi.rows = rows;
    shell.redraw();
  });
}

export function recordRow(row: RecordView, redraw: () => void): HTMLElement {
  const open = recordsUi.open.has(row.seq);
  return h("li", { class: `record ${row.type}` },
    h("button", {
      class: "record-head", attrs: { type: "button", "aria-expanded": String(open) },
      on: { click: () => { if (open) recordsUi.open.delete(row.seq); else recordsUi.open.add(row.seq); redraw(); } },
    },
      h("span", { class: "record-when", text: when(row.at), title: row.at }),
      h("span", { class: "tag", text: TYPE_WORDS[row.type] ?? row.type }),
      row.caseId ? h("span", { class: "case-id", text: row.caseId }) : null,
      h("span", { class: "record-text", text: row.text })),
    open ? h("div", { class: "record-body" },
      h("p", { class: "muted", text: `Record ${row.seq} · ${new Date(row.at).toLocaleString()}${row.checkId ? ` · check ${row.checkId}` : ""}` }),
      row.details ? h("pre", { class: "selectable", text: row.details }) : h("p", { class: "muted", text: "No further details." })) : null);
}

/** The line about Claude on the Records screen. */
export function claudeWeekText(week: ConsoleSnapshot["records"]["claudeWeek"]): string {
  if (week.starts === 0) return "Claude in the last 7 days: not started from this console. Each plan, new test, fix try and repair try is one start; a check alone uses none.";
  const n = (value: number) => Math.round(value).toLocaleString("en-US");
  const price = week.apiPrice > 0 ? ` At pay-per-use prices that is about $${week.apiPrice.toFixed(2)}; on a subscription it is not a bill.` : "";
  return `Claude in the last 7 days: ${week.starts === 1 ? "1 start" : `${n(week.starts)} starts`} from this console, ${n(week.read)} tokens read and ${n(week.written)} written.${price} Each start is listed under "Claude use" below.`;
}

export function backupPanel(snapshot: ConsoleSnapshot, shell: Shell): HTMLElement {
  const backup = snapshot.backup;
  return h("div", { class: "panel" },
    h("h3", { text: "Daily copy of the record" }),
    h("p", {
      text: backup.folder
        ? `A copy goes to ${backup.folder} once a day (one file per day; earlier days are never written over).`
        : "No backup folder is chosen yet. Until one is, the record exists in one place only.",
    }),
    backup.lastAt ? h("p", { class: "muted", text: `Last copy: ${when(backup.lastAt)}${backup.lastFile ? ` (${backup.lastFile})` : ""}` }) : null,
    backup.problem && backup.folder ? h("p", { class: "reason failed", text: backup.problem }) : null,
    h("div", { class: "row" },
      button(backup.folder ? "Change folder" : "Choose folder", () => { void ask(shell, shell.api.chooseFolder("backup"), "The backup folder is set."); }, backup.folder ? "" : "primary"),
      button("Copy now", () => { void ask(shell, shell.api.backupNow(), "The record was copied."); }, "", !backup.folder)));
}

/** The part above the list. The search section replaces it with its own. */
export type RecordsTools = (snapshot: ConsoleSnapshot, shell: Shell) => HTMLElement | null;
let tools: RecordsTools = () => null;
export function setRecordsTools(next: RecordsTools): void { tools = next; }

addScreen({
  id: "records",
  label: "Records",
  hint: "Everything the console did and everything you decided, kept for good.",
  icon: "records",
  group: "keep",
  order: 30,
  opened: loadRecords,
  render(snapshot, shell) {
    if (recordsUi.loadedFor !== snapshot.records.count) {
      recordsUi.loadedFor = snapshot.records.count;
      loadRecords(shell);
    }
    return h("section", { class: "screen" },
      h("p", { class: "muted selectable", text: `${plural(snapshot.records.count, "record")} so far, in ${snapshot.records.file}.` }),
      snapshot.records.unreadable > 0 ? h("div", { class: "banner warn", text: `${plural(snapshot.records.unreadable, "line")} of the record could not be read. They are still in the file.` }) : null,
      h("p", { class: "muted selectable", attrs: { id: "claude-week" }, text: claudeWeekText(snapshot.records.claudeWeek) }),
      backupPanel(snapshot, shell),
      tools(snapshot, shell),
      recordsUi.rows.length === 0
        ? h("p", { class: "empty", text: snapshot.records.count === 0 ? "Nothing has been recorded yet." : "No record fits this search." })
        : h("ul", { class: "records" }, ...recordsUi.rows.map((row) => recordRow(row, shell.redraw))));
  },
});
