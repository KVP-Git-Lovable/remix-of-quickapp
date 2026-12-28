// The Fix screen. (The four buttons of a failed test are in decide.ts.)
//
// A fix exists only after the user pressed Approve on one test (Claude Code
// changes the app), a repair only after "Test is wrong" (Playwright's healer
// changes the test). This screen shows what was changed, before and after,
// with the new results, and asks: Accept, Try again or Discard.
import type { ConsoleSnapshot, FixFile, FixView } from "../shared/ipc.ts";
import { STATUS_WORDS } from "./cases.ts";
import { logView, questionPanel } from "./check.ts";
import { sideBySide, type DiffLine } from "./diff.ts";
import { button, h, pathList, plural } from "./dom.ts";
import { addScreen, ask, type Shell } from "./screens.ts";

function side(title: string, lines: DiffLine[], empty: string): HTMLElement {
  const block = h("div", { class: "side" }, h("h4", { text: title }));
  if (lines.length === 0) {
    block.append(h("p", { class: "muted", text: empty }));
    return block;
  }
  const code = h("pre", { class: "code" });
  for (const line of lines) {
    code.append(h("span", { class: line.kind === "gone" ? "line-gone" : line.kind === "new" ? "line-new" : line.kind === "skip" ? "line-skip" : "line-same" },
      h("span", { class: "line-number", text: line.number > 0 ? String(line.number) : "" }),
      h("span", { text: line.text === "" ? " " : line.text })));
  }
  block.append(code);
  return block;
}

function fileView(file: FixFile): HTMLElement {
  const diff = sideBySide(file.before, file.after);
  return h("div", { class: "file" },
    h("div", { class: "file-head" },
      h("span", { class: `pill ${file.kind === "deleted" ? "failed" : file.kind === "new" ? "passed" : "blocked"}`, text: file.kind === "deleted" ? "Deleted" : file.kind === "new" ? "New file" : "Changed" }),
      h("span", { class: "selectable", text: file.path }),
      h("span", { class: "muted", text: `${plural(diff.added, "line")} added, ${diff.removed} removed` })),
    h("div", { class: "sides" },
      side("Before", diff.before, file.kind === "new" ? "The file did not exist." : "No line of this part changed."),
      side("After", diff.after, file.kind === "deleted" ? "The file is gone." : "No line of this part changed.")));
}

/** The tries of a fix as dots: done, the one under way, and the ones left. */
function tries(fix: FixView): HTMLElement {
  return h("span", { class: "tries", title: `Try ${fix.round} of ${fix.maxRounds}` },
    ...Array.from({ length: fix.maxRounds }, (_, index) => h("span", { class: `try ${index + 1 < fix.round ? "done" : index + 1 === fix.round ? "now" : ""}`.trim() })));
}

function fixScreen(state: ConsoleSnapshot, fix: FixView, shell: Shell): HTMLElement[] {
  const working = fix.state === "working";
  const item = state.cases.find((candidate) => candidate.id === fix.caseId);
  const repair = fix.mode === "repair";
  const agent = repair ? "Playwright's healer" : "Claude Code";
  const parts: HTMLElement[] = [
    h("section", { class: "panel fix-head" },
      h("div", { class: "toolbar" },
        h("div", { class: "block" },
          h("h2", { text: `${repair ? "Repair of the test" : "Fix of the app for"}: ${fix.title}` }),
          h("p", { class: "muted", text: repair
            ? "Playwright's healer changes the test only: how it finds things on the page, never what it expects. The console compares the test before and after."
            : "Claude Code changes app code only. A change to a test, the database or a setting is put back." }),
          h("p", {}, tries(fix), h("strong", { text: ` Try ${fix.round} of ${fix.maxRounds}. ` }), h("span", { text: fix.stage }))),
        working ? button("Stop", () => { void ask(shell, shell.api.answerFix({ option: "stop", text: "", short: "", picked: [] })); }, "danger") : null),
      fix.files.length > 0
        ? h("div", { class: "block" },
          h("h4", { text: `${plural(fix.files.length, "file")} this ${repair ? "repair" : "fix"} changes` }),
          pathList(fix.files.map((file) => file.path), 40))
        : working && !repair && item && item.code.some((entry) => entry.file)
          ? h("div", { class: "block" },
            h("h4", { text: "Where Claude Code starts reading" }),
            pathList(item.code.filter((entry) => entry.file).flatMap((entry) => [entry.file, ...entry.parts.map((part) => part.path)])),
            h("p", { class: "muted", text: "These are the files behind the pages the test covers. The files it really changes are listed here as soon as it has changed them." }))
          : null),
  ];
  if (fix.problem) parts.push(h("div", { class: "banner bad" }, h("pre", { class: "plain", text: fix.problem })));
  if (fix.question) parts.push(questionPanel(fix.question, shell, (answer) => shell.api.answerFix(answer)));
  if (fix.results.length > 0) {
    parts.push(h("section", { class: "panel" },
      h("h3", { text: "The tests with this change" }),
      h("ul", { class: "items" }, ...fix.results.map((result) => h("li", { class: "item" },
        h("span", { class: `pill ${result.status}`, text: STATUS_WORDS[result.status] }),
        h("div", { class: "block" },
          h("span", { text: `${result.title}${result.caseId === fix.caseId ? ` (the test this ${repair ? "repair" : "fix"} is for)` : ""}${result.runs ? `. Runs: ${result.runs}` : ""}` }),
          result.reason && result.status !== "passed" ? h("pre", { class: `reason ${result.status}`, text: result.reason }) : null))))));
  }
  if (fix.explanation) {
    parts.push(h("section", { class: "panel" }, h("h3", { text: `What ${agent} said` }), h("pre", { class: "plain selectable", text: fix.explanation })));
  }
  if (fix.files.length > 0) {
    parts.push(h("section", { class: "panel" },
      h("h3", { text: `Changed files, before and after (${fix.files.length})` }),
      h("div", { class: "files" }, ...fix.files.map(fileView))));
  } else if (!working) {
    parts.push(h("p", { class: "muted", text: "No file is changed." }));
  }
  const log = logView(`fix:${fix.caseId}`, fix.lines, working, shell.redraw);
  if (log) parts.push(log);
  return parts;
}

function render(state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const screen = h("div", { class: "screen" });
  if (!state.fix) {
    screen.append(h("p", { class: "empty", text: "No fix is open. A fix of the app starts only when you press Approve on a test that failed or could not run, a repair of a test only when you press Test is wrong (Test cases screen). Nothing is ever fixed or repaired by itself." }));
    return screen;
  }
  screen.append(...fixScreen(state, state.fix, shell));
  return screen;
}

addScreen({
  id: "fix",
  label: "Fix",
  hint: "The fix or repair that is open: what was changed, before and after, and the new results.",
  icon: "fix",
  group: "work",
  order: 25,
  render,
  badge: (state) => (state.fix ? (state.fix.question ? "!" : "…") : ""),
});
