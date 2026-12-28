// The Check screen: the "Run check" button, the five steps of a check as they
// happen, and the questions the console asks on the way: whether to go on after
// a failed free check, what the new feature is, which items of the test plan to
// turn into tests, and which new tests to keep.
import type { AnswerRequest, CheckView, ConsoleSnapshot, Question, QuestionItem, Result, StepView } from "../shared/ipc.ts";
import { button, h, plural, when } from "./dom.ts";
import { addScreen, ask, type Shell } from "./screens.ts";

/** What the user typed or ticked in an open question, kept while the screen redraws. */
const answers = { forQuestion: "", text: "", short: "", picked: new Set<string>(), open: new Set<string>() };
const openLogs = new Set<string>();

const STATE_WORDS: Record<StepView["state"], string> = {
  waiting: "Waiting", running: "Running", ok: "Done", failed: "Problem", skipped: "Skipped", asking: "Needs your answer",
};

/** A question of a check or a fix, with its choices. `send` hands the answer to the main process. */
export function questionPanel(question: Question, shell: Shell, send: (answer: AnswerRequest) => Promise<Result>): HTMLElement {
  const key = `${question.kind}:${question.title}`;
  if (answers.forQuestion !== key) {
    answers.forQuestion = key;
    answers.text = "";
    answers.short = question.shortValue ?? "";
    answers.picked = new Set((question.items ?? []).filter((item) => item.selected && !item.locked).map((item) => item.id));
    answers.open = new Set();
  }
  const panel = h("section", { class: "question", attrs: { "data-question": question.kind } }, h("h3", { text: question.title }), h("p", { class: "selectable", text: question.text }));
  if (question.items) {
    const items = question.items;
    const tickable = items.filter((item) => !item.locked);
    panel.append(h("div", { class: "plan-items" }, ...items.map((item) => planItem(item, shell))));
    if (tickable.length > 0) {
      panel.append(h("p", { class: "muted", text: `${answers.picked.size} of ${tickable.length} ticked.` }));
    }
  }
  if (question.shortLabel) {
    const box = h("input", { id: "question-short", attrs: { type: "text", maxlength: "100", "aria-label": question.shortLabel, placeholder: question.shortLabel } }) as HTMLInputElement;
    box.value = answers.short;
    box.addEventListener("input", () => { answers.short = box.value; });
    panel.append(h("label", { class: "field" }, h("span", { text: question.shortLabel }), box));
  }
  if (question.textLabel) {
    const box = h("textarea", { id: "question-text", attrs: { rows: "4", maxlength: "4000", "aria-label": question.textLabel, placeholder: question.textLabel } }) as HTMLTextAreaElement;
    box.value = answers.text;
    box.addEventListener("input", () => { answers.text = box.value; });
    panel.append(box);
  }
  panel.append(h("div", { class: "row" }, ...question.options.map((option) => button(option.label, () => {
    void ask(shell, send({ option: option.id, text: answers.text, short: answers.short, picked: [...answers.picked] }));
  }, option.primary ? "primary" : option.danger ? "danger" : ""))));
  return panel;
}

/** One item of a plan or one new test: a tick box, its name, and what it does in plain words. */
function planItem(item: QuestionItem, shell: Shell): HTMLElement {
  const box = h("input", { attrs: { type: "checkbox", "aria-label": item.title, "data-item": item.id } }) as HTMLInputElement;
  box.checked = !item.locked && answers.picked.has(item.id);
  box.disabled = item.locked === true;
  box.addEventListener("change", () => {
    if (box.checked) answers.picked.add(item.id); else answers.picked.delete(item.id);
    shell.redraw();
  });
  const open = answers.open.has(item.id) || item.lines.length <= 6;
  const lines = open ? item.lines : item.lines.slice(0, 5);
  return h("div", { class: `plan-item ${item.locked ? "locked" : ""}`.trim() },
    h("label", { class: "plan-item-head" }, box,
      h("strong", { text: item.title }),
      item.mark ? h("span", { class: `pill ${item.tone === "ok" ? "passed" : item.tone === "bad" ? "failed" : item.tone === "warn" ? "blocked" : "not_run"}`, text: item.mark }) : null),
    lines.length > 0 ? h("pre", { class: "plan-lines selectable", text: lines.join("\n") }) : null,
    item.lines.length > 6 ? button(open ? "Show less" : `Show all ${item.lines.length} lines`, () => {
      if (open) answers.open.delete(item.id); else answers.open.add(item.id);
      shell.redraw();
    }, "link") : null);
}

function mark(ok: boolean | null): HTMLElement {
  return h("span", { class: `mark ${ok === null ? "none" : ok ? "ok" : "bad"}`, text: ok === null ? "…" : ok ? "Passed" : "Failed" });
}

export function logView(id: string, lines: string[], running: boolean, redraw: () => void): HTMLElement | null {
  if (lines.length === 0) return null;
  const open = openLogs.has(id);
  const shown = open ? lines : running ? lines.slice(-4) : [];
  return h("div", { class: "block" },
    button(open ? "Hide what the programs printed" : `Show what the programs printed (${plural(lines.length, "line")})`, () => {
      if (open) openLogs.delete(id); else openLogs.add(id);
      redraw();
    }, "link"),
    shown.length > 0 ? h("pre", { class: "log", text: shown.join("\n") }) : null);
}

function stepCard(step: StepView, index: number, check: CheckView, shell: Shell): HTMLElement {
  const card = h("section", { class: `step ${step.state}` },
    h("div", { class: "step-head" },
      h("span", { class: "step-letter", text: "abcde"[index] ?? "" }),
      h("span", { class: "step-title", text: step.title }),
      h("span", { class: `pill ${step.state === "ok" ? "passed" : step.state === "failed" ? "failed" : step.state === "asking" ? "blocked" : "not_run"}`, text: STATE_WORDS[step.state] })),
    step.summary ? h("p", { class: "selectable", text: step.summary }) : null);
  if (step.items.length > 0) {
    card.append(h("ul", { class: "items" }, ...step.items.map((item) => h("li", { class: "item" },
      mark(item.ok),
      h("div", { class: "block" },
        h("span", { text: item.name }),
        item.detail ? h("pre", { class: item.ok === false ? "reason failed" : "muted", text: item.detail }) : null)))));
  }
  if (step.key === "pages" && check.pages) card.append(pagesView(check));
  const log = logView(`${check.id}:${step.key}`, step.lines, step.state === "running", shell.redraw);
  if (log) card.append(log);
  return card;
}

function pagesView(check: CheckView): HTMLElement {
  const pages = check.pages!;
  const block = h("div", { class: "block" });
  if (pages.wholeApp.length > 0) {
    block.append(h("p", { class: "reason blocked", text: `Used by every page, so the whole app is affected: ${pages.wholeApp.slice(0, 12).join(", ")}${pages.wholeApp.length > 12 ? ` and ${pages.wholeApp.length - 12} more` : ""}` }));
  }
  if (pages.pages.length > 0) {
    block.append(h("ul", { class: "items" }, ...pages.pages.slice(0, 80).map((page) => h("li", { class: "item" },
      h("span", { class: "case-id", text: page.path }),
      h("div", { class: "block" },
        h("span", { text: page.cases.length > 0 ? `Covered by: ${page.cases.slice(0, 4).join("; ")}${page.cases.length > 4 ? ` and ${page.cases.length - 4} more` : ""}` : "No test covers this page yet" , class: page.cases.length > 0 ? "" : "muted" }),
        h("span", { class: "muted", text: `because of ${page.because.slice(0, 4).join(", ")}${page.because.length > 4 ? ` and ${page.because.length - 4} more` : ""}` }))))));
    if (pages.pages.length > 80) block.append(h("p", { class: "muted", text: `and ${pages.pages.length - 80} more pages` }));
  }
  if (pages.other.length > 0) {
    block.append(h("h4", { text: "Changed, but not part of a page" }),
      h("ul", {}, ...pages.other.map((group) => h("li", { text: `${group.label}: ${plural(group.files.length, "file")}` }))));
  }
  return block;
}

function toolLine(name: string, ok: boolean, words: string, extra = "", problem = ""): HTMLElement[] {
  return [
    h("p", {}, h("strong", { text: `${name}: ` }), h("span", { class: ok ? "state ok" : "state bad", text: words }), extra ? h("span", { class: "muted", text: ` ${extra}` }) : null),
    ...(problem ? [h("p", { class: "muted selectable", text: problem })] : []),
  ];
}

export function toolsPanel(state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const { docker, playwright, database, claude } = state.tools;
  const working = state.check?.state === "running" || state.check?.state === "asking";
  return h("section", { class: "panel" },
    h("h2", { text: "What the check uses" }),
    ...toolLine("Docker", docker.found && docker.running, !docker.found ? "not found" : !docker.running ? "installed, not running" : "running", docker.version ? `(version ${docker.version})` : "", docker.problem),
    ...toolLine("Local test database", database.running, database.running ? "running on this PC" : "not started by this console", database.address ? `(${database.address})` : ""),
    database.running ? h("div", { class: "row" },
      button("Stop the test database", () => { void ask(shell, shell.api.stopDatabase(), "The local test database is stopped."); }, "", working || state.fix !== null || state.busy !== ""),
      h("span", { class: "muted", text: "It holds invented test records only and is filled afresh before every run. Closing the console stops it too." })) : null,
    ...toolLine("Playwright", playwright.found, playwright.found ? "ready" : "not found", playwright.version ? `(version ${playwright.version})` : "", playwright.problem),
    ...toolLine("Claude Code", claude.found && claude.signedIn, !claude.found ? "not found" : !claude.signedIn ? "found, not signed in" : "ready", claude.version ? `(version ${claude.version})` : "", claude.problem),
    h("p", { class: "muted", text: "Claude Code is started only by you: by Approve (a fix of the app), by Test is wrong (a repair of the test), and in a check when you ask for a test plan or approve items of it. Running the tests needs no Claude Code." }));
}

function render(state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const check = state.check;
  const working = check?.state === "running" || check?.state === "asking";
  const screen = h("div", { class: "screen" });
  screen.append(h("div", { class: "toolbar" },
    h("div", { class: "row" },
      button("Run check", () => { void ask(shell, shell.api.runCheck()); }, "primary big", working || !state.project.ok || state.fix !== null),
      working ? button("Stop", () => { void ask(shell, shell.api.stopCheck()); }, "danger") : null),
    h("p", { class: "muted", text: "Free checks first, then the local test database and the test copy of the app, then Playwright's tests. Everything runs on this PC. Claude Code starts only on your answer." })));
  if (state.needsCheck && !working) screen.append(h("div", { class: "banner info" }, h("span", { text: state.needsCheck })));
  if (state.fix !== null && !working) screen.append(h("div", { class: "banner warn", text: "A fix or a repair is open on the Fix screen. Finish it before a new check." }));

  if (check) {
    const head = check.head ? ` of commit ${check.head.slice(0, 8)}` : "";
    screen.append(h("h2", { text: working ? `Check${head} under way, started ${when(check.startedAt)}` : `Last check${head}, ${when(check.finishedAt ?? check.startedAt)}` }));
    if (check.summary) screen.append(h("div", { class: `banner ${check.state === "finished" ? "ok" : check.state === "stopped" ? "warn" : "bad"}`, text: check.summary }));
    if (check.question) screen.append(questionPanel(check.question, shell, (answer) => shell.api.answerCheck(answer)));
    screen.append(h("div", { class: "steps" }, ...check.steps.map((step, index) => stepCard(step, index, check, shell))));
  } else {
    screen.append(h("p", { class: "empty", text: "No check has run since the console was opened. Earlier checks are on the Records screen." }));
  }
  screen.append(toolsPanel(state, shell));
  return screen;
}

addScreen({
  id: "check",
  label: "Check",
  hint: "The checks that run before development code goes to the main branch.",
  icon: "check",
  group: "work",
  order: 20,
  render,
  badge: (state) => (state.check?.question ? "!" : state.needsCheck ? "•" : ""),
});
