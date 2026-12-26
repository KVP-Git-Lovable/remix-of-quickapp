// The Check screen: the "Run check" button, the five steps of a check as they
// happen, and the questions the console asks before it spends credits.
import type { AnswerRequest, CheckView, ConsoleSnapshot, Question, Result, StepView } from "../shared/ipc.ts";
import { button, h, plural, when } from "./dom.ts";
import { addScreen, ask, type Shell } from "./screens.ts";

/** What the user typed or ticked in an open question, kept while the screen redraws. */
const answers = { forQuestion: "", text: "", areas: new Set<string>() };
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
    answers.areas = new Set((question.areas ?? []).filter((area) => area.selected).map((area) => area.name));
  }
  const panel = h("section", { class: "question" }, h("h3", { text: question.title }), h("p", { class: "selectable", text: question.text }));
  if (question.areas) {
    panel.append(h("div", { class: "checks" }, ...question.areas.map((area) => {
      const box = h("input", { attrs: { type: "checkbox" } }) as HTMLInputElement;
      box.checked = answers.areas.has(area.name);
      box.addEventListener("change", () => {
        if (box.checked) answers.areas.add(area.name); else answers.areas.delete(area.name);
        shell.redraw();
      });
      return h("label", {}, box, h("span", { text: `${area.name} (${plural(area.cases, "case")})` }));
    })));
    const chosen = question.areas.filter((area) => answers.areas.has(area.name)).reduce((sum, area) => sum + area.cases, 0);
    panel.append(h("p", { class: "muted", text: `${plural(chosen, "case")} ticked, run in ${plural(Math.ceil(chosen / 3), "group")} of up to three.` }));
  }
  if (question.textLabel) {
    const box = h("textarea", { id: "question-text", attrs: { rows: "4", maxlength: "4000", "aria-label": question.textLabel, placeholder: question.textLabel } }) as HTMLTextAreaElement;
    box.value = answers.text;
    box.addEventListener("input", () => { answers.text = box.value; });
    panel.append(box);
  }
  panel.append(h("div", { class: "row" }, ...question.options.map((option) => button(option.label, () => {
    void ask(shell, send({ option: option.id, text: answers.text, areas: [...answers.areas] }));
  }, option.primary ? "primary" : option.danger ? "danger" : ""))));
  return panel;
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
        h("span", { text: page.cases.length > 0 ? `Covered by ${page.cases.join(", ")}` : "No case covers this page yet" , class: page.cases.length > 0 ? "" : "muted" }),
        h("span", { class: "muted", text: `because of ${page.because.slice(0, 4).join(", ")}${page.because.length > 4 ? ` and ${page.because.length - 4} more` : ""}` }))))));
    if (pages.pages.length > 80) block.append(h("p", { class: "muted", text: `and ${pages.pages.length - 80} more pages` }));
  }
  if (pages.other.length > 0) {
    block.append(h("h4", { text: "Changed, but not part of a page" }),
      h("ul", {}, ...pages.other.map((group) => h("li", { text: `${group.label}: ${plural(group.files.length, "file")}` }))));
  }
  return block;
}

export function toolsPanel(state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const { testsprite, claude } = state.tools;
  const working = state.check?.state === "running" || state.check?.state === "asking";
  return h("section", { class: "panel" },
    h("h2", { text: "What the check uses" }),
    h("p", {},
      h("strong", { text: "TestSprite: " }),
      h("span", { class: testsprite.found && testsprite.setUp ? "state ok" : "state bad", text: !testsprite.found ? "not connected" : !testsprite.setUp ? "connected, not set up for this folder yet" : "ready" }),
      testsprite.credits !== null ? h("span", { text: `, ${testsprite.credits} credits left${testsprite.plan ? ` (${testsprite.plan} plan)` : ""}` }) : null),
    testsprite.problem ? h("p", { class: "muted selectable", text: testsprite.problem }) : null,
    testsprite.found ? h("div", { class: "row" },
      button(testsprite.setUp ? "Change TestSprite's settings" : "Set up TestSprite", () => { void ask(shell, shell.api.setUpTestSprite(), "TestSprite is set up for this folder."); }, testsprite.setUp ? "" : "primary", working),
      h("span", { class: "muted", text: "Opens TestSprite's own page in the browser. The test sign-in is entered there, never in this console." })) : null,
    h("p", {},
      h("strong", { text: "Claude Code: " }),
      h("span", { class: claude.found && claude.signedIn ? "state ok" : "state bad", text: !claude.found ? "not found" : !claude.signedIn ? "found, not signed in" : "ready" }),
      claude.version ? h("span", { class: "muted", text: ` (version ${claude.version})` }) : null),
    claude.problem ? h("p", { class: "muted selectable", text: claude.problem }) : null,
    h("p", { class: "muted", text: "Claude Code is started only by your Approve on a failed case, and to describe changed code when TestSprite writes cases for a new feature." }));
}

function render(state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const check = state.check;
  const working = check?.state === "running" || check?.state === "asking";
  const screen = h("div", { class: "screen" });
  screen.append(h("div", { class: "toolbar" },
    h("div", { class: "row" },
      button("Run check", () => { void ask(shell, shell.api.runCheck()); }, "primary big", working || !state.project.ok || state.fix !== null),
      working ? button("Stop", () => { void ask(shell, shell.api.stopCheck()); }, "danger") : null),
    h("p", { class: "muted", text: "Free checks first, then the read-only copy, then TestSprite. You are asked before any credit is spent." })));
  if (state.needsCheck && !working) screen.append(h("div", { class: "banner info" }, h("span", { text: state.needsCheck })));
  if (state.fix !== null && !working) screen.append(h("div", { class: "banner warn", text: "A fix is open on the Fix screen. Finish it before a new check." }));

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
