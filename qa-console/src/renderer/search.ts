// Search and export on the Records screen.
import type { ConsoleSnapshot } from "../shared/ipc.ts";
import { button, h } from "./dom.ts";
import { loadRecords, recordsUi, setRecordsTools, TYPE_WORDS } from "./records.ts";
import type { Shell } from "./screens.ts";

/** The kinds offered as quick filters; the rest are found by words. */
const KINDS: [string, string[]][] = [
  ["Checks", ["check_started", "check_finished", "check_stopped", "free_check", "stack", "pages_affected", "readonly_build"]],
  ["Test results", ["case_result"]],
  ["Plans and new tests", ["plan_made", "plan_approved", "test_generated", "test_rejected", "test_accepted", "cases_generated"]],
  ["Decisions", ["decision"]],
  ["Fixes and repairs", ["fix_started", "fix_round", "fix_accepted", "fix_discarded", "fix_left_out", "fix_put_back"]],
  ["Claude use", ["claude_use"]],
  ["Pushes", ["push"]],
];

let timer: ReturnType<typeof setTimeout> | null = null;
function later(shell: Shell): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => loadRecords(shell), 250);
}

function tools(snapshot: ConsoleSnapshot, shell: Shell): HTMLElement {
  const text = h("input", {
    id: "record-search", attrs: { type: "search", placeholder: "Search the record: a word, a test, a file, a commit", "aria-label": "Search the record" },
    on: { input: (event) => { recordsUi.text = (event.target as HTMLInputElement).value; later(shell); } },
  }) as HTMLInputElement;
  text.value = recordsUi.text;
  const cases = h("select", { id: "record-case", attrs: { "aria-label": "Test" }, on: { change: (event) => { recordsUi.caseId = (event.target as HTMLSelectElement).value; loadRecords(shell); } } },
    h("option", { text: "Every test", attrs: { value: "" } }),
    ...snapshot.cases.map((item) => h("option", { text: item.title.slice(0, 70), attrs: { value: item.id } }))) as HTMLSelectElement;
  cases.value = recordsUi.caseId;
  const on = (kinds: string[]) => kinds.every((kind) => recordsUi.types.has(kind));
  const save = (format: "json" | "csv") => () => {
    void shell.api.exportRecords({ format, text: recordsUi.text, types: [...recordsUi.types], caseId: recordsUi.caseId }).then((result) => {
      if (result.ok) shell.say("ok", `Saved as ${result.file}.`);
      else if (result.message !== "No file was chosen.") shell.say("bad", result.message);
    });
  };
  const filtered = recordsUi.text !== "" || recordsUi.types.size > 0 || recordsUi.caseId !== "";
  return h("div", { class: "panel" },
    h("div", { class: "toolbar" },
      h("div", { class: "chips" },
        button("Everything", () => { recordsUi.types.clear(); loadRecords(shell); }, `chip ${recordsUi.types.size === 0 ? "on" : ""}`),
        ...KINDS.map(([label, kinds]) => button(label, () => {
          if (on(kinds)) for (const kind of kinds) recordsUi.types.delete(kind); else for (const kind of kinds) recordsUi.types.add(kind);
          loadRecords(shell);
        }, `chip ${on(kinds) ? "on" : ""}`, false))),
      h("div", { class: "toolbar-right" }, cases, text)),
    h("div", { class: "row" },
      h("span", { class: "muted", text: `${recordsUi.rows.length}${recordsUi.rows.length >= 300 ? " or more" : ""} shown${filtered ? " for this search" : ""}. Save ${filtered ? "what fits the search" : "the whole record"} as:` }),
      button("Spreadsheet (CSV)", save("csv")),
      button("JSON", save("json")),
      recordsUi.types.size > 0 ? h("span", { class: "muted", text: [...recordsUi.types].map((kind) => TYPE_WORDS[kind] ?? kind).join(", ") }) : null));
}

export function addRecordsSearch(): void {
  setRecordsTools(tools);
}
