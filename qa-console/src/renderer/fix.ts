// The Fix screen, and the three buttons of a failed case.
//
// A fix exists only after the user pressed Approve on one case. This screen
// shows what Claude Code changed, before and after, with the new results, and
// asks: Accept, Try again or Discard.
import type { CaseView, ConsoleSnapshot, FixFile, FixView } from "../shared/ipc.ts";
import { pathList, setCaseExtras, STATUS_WORDS } from "./cases.ts";
import { logView, questionPanel } from "./check.ts";
import { sideBySide, type DiffLine } from "./diff.ts";
import { button, h, plural } from "./dom.ts";
import { addScreen, ask, type Shell } from "./screens.ts";

/** The notes typed next to the decision buttons, per case, kept while the screen redraws. */
const notes = new Map<string, string>();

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
  const parts: HTMLElement[] = [
    h("section", { class: "panel fix-head" },
      h("div", { class: "toolbar" },
        h("div", { class: "block" },
          h("h2", { text: `Fix for ${fix.caseId}: ${fix.title}` }),
          h("p", {}, tries(fix), h("strong", { text: ` Try ${fix.round} of ${fix.maxRounds}. ` }), h("span", { text: fix.stage }))),
        working ? button("Stop", () => { void ask(shell, shell.api.answerFix({ option: "stop", text: "", areas: [] })); }, "danger") : null),
      fix.files.length > 0
        ? h("div", { class: "block" },
          h("h4", { text: `${plural(fix.files.length, "file")} this fix changes` }),
          pathList(fix.files.map((file) => file.path), 40))
        : working && item && item.code.some((entry) => entry.file)
          ? h("div", { class: "block" },
            h("h4", { text: "Where Claude Code starts reading" }),
            pathList(item.code.filter((entry) => entry.file).flatMap((entry) => [entry.file, ...entry.parts.map((part) => part.path)])),
            h("p", { class: "muted", text: "These are the files behind the pages the case covers. The files it really changes are listed here as soon as it has changed them." }))
          : null),
  ];
  if (fix.problem) parts.push(h("div", { class: "banner bad" }, h("pre", { class: "plain", text: fix.problem })));
  if (fix.question) parts.push(questionPanel(fix.question, shell, (answer) => shell.api.answerFix(answer)));
  if (fix.results.length > 0) {
    parts.push(h("section", { class: "panel" },
      h("h3", { text: "The cases with this change" }),
      h("ul", { class: "items" }, ...fix.results.map((result) => h("li", { class: "item" },
        h("span", { class: `pill ${result.status}`, text: STATUS_WORDS[result.status] }),
        h("div", { class: "block" },
          h("span", { text: `${result.caseId} ${result.title}${result.caseId === fix.caseId ? " (the case this fix is for)" : ""}` }),
          result.reason && result.status !== "passed" ? h("pre", { class: `reason ${result.status}`, text: result.reason }) : null))))));
  }
  if (fix.explanation) {
    parts.push(h("section", { class: "panel" }, h("h3", { text: "What Claude Code said" }), h("pre", { class: "plain selectable", text: fix.explanation })));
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
    screen.append(h("p", { class: "empty", text: "No fix is open. A fix starts only when you press Approve on a case that failed or could not run (Cases screen). Nothing is ever fixed by itself." }));
    return screen;
  }
  screen.append(...fixScreen(state, state.fix, shell));
  return screen;
}

addScreen({
  id: "fix",
  label: "Fix",
  hint: "The fix that is open: what Claude Code changed, before and after, and the new results.",
  icon: "fix",
  group: "work",
  order: 25,
  render,
  badge: (state) => (state.fix ? (state.fix.question ? "!" : "…") : ""),
});

/** Approve, Decline and Ignore under a case that failed or could not run; Un-ignore under an ignored one. */
function decisionBlock(item: CaseView, state: ConsoleSnapshot, shell: Shell): HTMLElement | null {
  const checking = state.check?.state === "running" || state.check?.state === "asking";
  const decide = (decision: "approve" | "decline" | "ignore" | "unignore", done: string) => async () => {
    const ok = await ask(shell, shell.api.decide({ caseId: item.id, decision, note: notes.get(item.id) ?? "" }), done);
    if (!ok) return;
    notes.delete(item.id);
    if (decision === "approve") shell.open("fix");
  };
  if (state.fix?.caseId === item.id) {
    return h("div", { class: "block decide" },
      h("h4", { text: "A fix for this case is open" }),
      state.fix.files.length > 0
        ? h("div", { class: "block" }, h("p", { text: `It changes ${plural(state.fix.files.length, "file")} so far (nothing is kept until you accept it):` }), pathList(state.fix.files.map((file) => file.path)))
        : h("p", { class: "muted", text: "No file is changed yet." }),
      h("div", { class: "row" }, button("Open the fix", () => shell.open("fix"), "primary")));
  }
  if (item.decision === "ignored") {
    return h("div", { class: "block decide" }, h("div", { class: "row" },
      button("Un-ignore", () => { void decide("unignore", `${item.id} is no longer ignored.`)(); }, "", checking)));
  }
  if (item.status !== "failed" && item.status !== "blocked") return null;
  const note = h("input", {
    id: `note-${item.id}`, attrs: { type: "text", maxlength: "1000", placeholder: "A note for the record (optional)", "aria-label": `Note for ${item.id}` },
    on: { input: (event) => { notes.set(item.id, (event.target as HTMLInputElement).value); } },
  }) as HTMLInputElement;
  note.value = notes.get(item.id) ?? "";
  const busy = checking || state.fix !== null;
  const claude = state.tools.claude;
  return h("div", { class: "block decide" },
    h("h4", { text: "Your decision" }),
    note,
    h("div", { class: "row" },
      button("Approve a fix", () => { void decide("approve", "")(); }, "primary", busy),
      button("Decline", () => { void decide("decline", `${item.id} is declined for this check.`)(); }, "", checking || item.decision === "declined"),
      button("Ignore", () => { void decide("ignore", `${item.id} is ignored.`)(); }, "", checking)),
    h("p", { class: "muted", text: "Approve sends this one failure to Claude Code, which changes the app (never a test); you see the change before anything is kept. Decline changes nothing and shows the case again next check. Ignore accepts it as it is until you un-ignore it." }),
    state.fix !== null ? h("p", { class: "muted", text: `A fix for ${state.fix.caseId} is open: one fix at a time.` }) : null,
    !claude.found || !claude.signedIn ? h("p", { class: "reason blocked", text: `Approve needs Claude Code: ${claude.problem || "it is not ready."}` }) : null);
}

setCaseExtras(decisionBlock);
