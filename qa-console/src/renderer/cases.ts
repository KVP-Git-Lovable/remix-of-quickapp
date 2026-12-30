// The Cases screen: one row per Playwright test with its latest result and the
// user's decision, the counts as filters above, and the details of the
// selected test in a panel beside the list: what it does and expects in plain
// words, the pages it covers, its result, and for a failure the screenshot,
// the video and the step trace Playwright kept, with the decision.
import type { CaseStatus, CaseView, CodeView, ConsoleSnapshot, EvidenceView } from "../shared/ipc.ts";
import { checking, decidable, decisionBlock, decisionPill, failing, rowActions } from "./decide.ts";
import { button, h, icon, pathList, plural, when } from "./dom.ts";
import { ask, type Shell } from "./screens.ts";

export const STATUS_WORDS: Record<CaseStatus, string> = {
  passed: "Passed",
  failed: "Failed",
  blocked: "Could not run",
  not_run: "Not run yet",
};

type DecisionFilter = "" | "waiting" | "declined" | "ignored";

export interface CasesUi {
  text: string;
  area: string;
  result: "" | CaseStatus;
  decision: DecisionFilter;
  /** The case whose details are open ("" for none). */
  selected: string;
  /** The cases ticked for one decision on all of them. */
  ticked: Set<string>;
  /** The note for the ticked cases. */
  note: string;
  /** The decision on the ticked cases that waits for a "yes". */
  confirm: "" | "decline" | "ignore";
  recording: boolean;
}

export const casesUi: CasesUi = { text: "", area: "", result: "", decision: "", selected: "", ticked: new Set(), note: "", confirm: "", recording: false };

export function pill(item: CaseView): HTMLElement {
  return h("span", { class: `pill ${item.status}`, text: STATUS_WORDS[item.status] });
}

/** True for a test the last check ran first, because it opens a page the change touches. */
function touched(item: CaseView, state: ConsoleSnapshot): boolean {
  return state.check?.first.includes(item.id) ?? false;
}

function waiting(item: CaseView): boolean {
  return failing(item) && item.decision === null;
}

function shown(item: CaseView): boolean {
  const ui = casesUi;
  if (ui.area && item.area !== ui.area) return false;
  // An ignored case is counted under "ignored" only, as the final Approve counts it.
  if (ui.result && (item.status !== ui.result || (ui.decision !== "ignored" && item.decision === "ignored"))) return false;
  if (ui.decision === "waiting" && !waiting(item)) return false;
  if (ui.decision === "declined" && item.decision !== "declined") return false;
  if (ui.decision === "ignored" && item.decision !== "ignored") return false;
  const words = ui.text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const files = item.code.flatMap((entry) => [entry.file, ...entry.parts.map((part) => part.path)]).join(" ");
  const haystack = `${item.title} ${item.area} ${item.file} ${item.does.join(" ")} ${item.expects.join(" ")} ${item.pages.join(" ")} ${files} ${item.reason}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

// --- the counts and the filters ---------------------------------------------------------------

function counts(cases: CaseView[], redraw: () => void): HTMLElement {
  const active = cases.filter((item) => item.decision !== "ignored");
  const of = (status: CaseStatus) => active.filter((item) => item.status === status).length;
  const ui = casesUi;
  const set = (result: CasesUi["result"], decision: DecisionFilter) => () => { ui.result = result; ui.decision = decision; redraw(); };
  const entries: [string, number, string, string, CasesUi["result"], DecisionFilter][] = [
    ["all", cases.length, cases.length === 1 ? "test case" : "test cases", "", "", ""],
    ["waiting", active.filter(waiting).length, "waiting for a decision", "warn", "", "waiting"],
    ["passed", of("passed"), "passed", "good", "passed", ""],
    ["failed", of("failed"), "failed", "bad", "failed", ""],
    ["blocked", of("blocked"), "could not run", "warn", "blocked", ""],
    ["not_run", of("not_run"), "not run yet", "", "not_run", ""],
    ["ignored", cases.length - active.length, "ignored", "", "", "ignored"],
  ];
  return h("div", { class: "counts" }, ...entries.map(([name, size, label, tone, result, decision]) => {
    const current = ui.result === result && ui.decision === decision;
    return h("button", {
      class: `count ${tone} ${current ? "current" : ""}`.trim(),
      attrs: { type: "button", "aria-pressed": String(current), "data-count": name },
      on: { click: set(result, decision) },
    }, h("b", { text: String(size) }), h("span", { text: label }));
  }));
}

function select<T extends string>(id: string, label: string, value: T, options: [T, string][], onChange: (value: T) => void): HTMLSelectElement {
  const element = h("select", { id, attrs: { "aria-label": label }, on: { change: (event) => onChange((event.target as HTMLSelectElement).value as T) } },
    ...options.map(([option, text]) => h("option", { text, attrs: { value: option } }))) as HTMLSelectElement;
  element.value = value;
  return element;
}

function filters(cases: CaseView[], visible: number, redraw: () => void): HTMLElement {
  const ui = casesUi;
  const search = h("input", {
    id: "case-search", attrs: { type: "search", placeholder: "Search test cases, pages and files", "aria-label": "Search test cases, pages and files" },
    on: { input: (event) => { ui.text = (event.target as HTMLInputElement).value; redraw(); } },
  }) as HTMLInputElement;
  search.value = ui.text;
  const areas = [...new Set(cases.map((item) => item.area))].sort();
  return h("div", { class: "filters" },
    search,
    select("case-area", "Area", ui.area, [["", "Any area"], ...areas.map((area): [string, string] => [area, area])], (value) => { ui.area = value; redraw(); }),
    select<CasesUi["result"]>("case-result", "Result", ui.result,
      [["", "Any result"], ["passed", "Passed"], ["failed", "Failed"], ["blocked", "Could not run"], ["not_run", "Not run yet"]], (value) => { ui.result = value; redraw(); }),
    select<DecisionFilter>("case-decision", "Decision", ui.decision,
      [["", "Any decision"], ["waiting", "Waiting for a decision"], ["declined", "Declined"], ["ignored", "Ignored"]], (value) => { ui.decision = value; redraw(); }),
    h("span", { class: "filters-shown", text: `${visible} of ${cases.length} shown` }));
}

// --- several cases at once ---------------------------------------------------------------------

async function decideSeveral(shell: Shell, decision: "decline" | "ignore", ids: string[]): Promise<void> {
  const ui = casesUi;
  ui.recording = true;
  shell.redraw();
  let done = 0;
  let problem = "";
  try {
    for (const caseId of ids) {
      const result = await shell.api.decide({ caseId, decision, note: ui.note });
      if (!result.ok) { problem = result.message; break; }
      done += 1;
    }
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }
  ui.recording = false;
  ui.confirm = "";
  ui.ticked.clear();
  if (!problem) ui.note = "";
  const words = decision === "decline" ? "declined for this check" : "ignored";
  shell.say(problem ? "bad" : "ok", problem
    ? `${done} of ${plural(ids.length, "test case")} ${words}. Then it stopped: ${problem}`
    : `${plural(done, "test case")} ${words}.`);
}

function several(ids: string[], state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const ui = casesUi;
  const busy = ui.recording || checking(state);
  const note = h("input", {
    id: "several-note", attrs: { type: "text", maxlength: "1000", placeholder: "One note for all of them (optional)", "aria-label": "Note for the selected test cases" },
    on: { input: (event) => { ui.note = (event.target as HTMLInputElement).value; } },
  }) as HTMLInputElement;
  note.value = ui.note;
  note.readOnly = ui.confirm !== "";
  const count = ids.length;
  const bar = h("div", { class: "several" },
    h("strong", { text: `${count} selected` }),
    note,
    h("div", { class: "row" },
      button(`Decline ${count}`, () => { ui.confirm = "decline"; shell.redraw(); }, "", busy || ui.confirm !== ""),
      button(`Ignore ${count}`, () => { ui.confirm = "ignore"; shell.redraw(); }, "", busy || ui.confirm !== ""),
      button("Clear", () => { ui.ticked.clear(); ui.confirm = ""; shell.redraw(); }, "link", ui.recording)));
  if (ui.confirm !== "") {
    const decision = ui.confirm;
    bar.append(h("div", { class: "confirm" },
      h("span", {
        text: decision === "decline"
          ? `Decline ${plural(count, "test case")}? Nothing is changed, and they are shown again in the next check.`
          : `Ignore ${plural(count, "test case")}? They are not run and not raised again until you un-ignore them.`,
      }),
      button(ui.recording ? "Recording…" : decision === "decline" ? `Yes, decline ${count}` : `Yes, ignore ${count}`, () => { void decideSeveral(shell, decision, ids); }, "primary", busy),
      button("Cancel", () => { ui.confirm = ""; shell.redraw(); }, "", ui.recording)));
  }
  return bar;
}

// --- the list -----------------------------------------------------------------------------------

function row(item: CaseView, state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const ui = casesUi;
  const open = () => { ui.selected = item.id; shell.redraw(); };
  let tick: HTMLInputElement | null = null;
  if (decidable(item)) {
    tick = h("input", { attrs: { type: "checkbox", "aria-label": `Select ${item.title}` } }) as HTMLInputElement;
    tick.checked = ui.ticked.has(item.id);
    tick.disabled = ui.confirm !== "";
    tick.addEventListener("click", (event) => event.stopPropagation());
    tick.addEventListener("change", () => { if (tick!.checked) ui.ticked.add(item.id); else ui.ticked.delete(item.id); shell.redraw(); });
  }
  const stale = item.status !== "not_run" && !item.current;
  return h("tr", {
    class: `selectable ${ui.selected === item.id ? "selected" : ""}`.trim(),
    attrs: { tabindex: "0", "data-case": item.id, "aria-selected": String(ui.selected === item.id) },
    on: { click: open, keydown: (event) => { if ((event as KeyboardEvent).key === "Enter") open(); } },
  },
    h("td", { class: "c-tick" }, tick),
    h("td", {},
      h("div", { class: "case-title", text: item.title }),
      h("div", { class: "case-sub" },
        h("span", { text: [item.file.replace(/^e2e\//, ""), ...item.pages].join(" · ") }),
        item.origin === "generated" ? h("span", { class: "tag new", text: "Generated" }) : null,
        touched(item, state) ? h("span", { class: "tag new", text: "Page changed", title: "This test opens a page the change touches. The last check ran it first.", attrs: { "data-touched": "" } }) : null,
        stale ? h("span", { class: "tag old", text: "Result is for older code", title: "The code changed since this test last ran." }) : null)),
    h("td", { class: "c-area", text: item.area }),
    h("td", {}, pill(item), item.lastRunAt ? h("div", { class: "faint", text: when(item.lastRunAt) }) : null),
    h("td", {}, decisionPill(item, state)),
    h("td", { class: "c-actions cell-actions" }, ...rowActions(item, state, shell)));
}

function table(visible: CaseView[], tickable: string[], state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const ui = casesUi;
  const all = h("input", { attrs: { type: "checkbox", "aria-label": "Select every test case shown that waits for a decision" } }) as HTMLInputElement;
  all.checked = tickable.length > 0 && tickable.every((id) => ui.ticked.has(id));
  all.indeterminate = !all.checked && tickable.some((id) => ui.ticked.has(id));
  all.disabled = tickable.length === 0 || ui.confirm !== "";
  all.addEventListener("change", () => {
    if (all.checked) for (const id of tickable) ui.ticked.add(id); else ui.ticked.clear();
    shell.redraw();
  });
  return h("div", { class: "table-wrap", attrs: { "data-scroll": "cases" } },
    h("table", { class: "table fixed" },
      h("colgroup", {},
        h("col", { class: "c-tick" }), h("col", {}), h("col", { class: "c-area" }), h("col", { class: "c-result" }), h("col", { class: "c-decision" }), h("col", { class: "c-actions" })),
      h("thead", {}, h("tr", {},
        h("th", { class: "c-tick" }, all),
        h("th", { text: "Test case" }),
        h("th", { class: "c-area", text: "Area" }),
        h("th", { text: "Latest result" }),
        h("th", { text: "Decision" }),
        h("th", { class: "c-actions" }))),
      h("tbody", {}, ...visible.map((item) => row(item, state, shell)))),
    visible.length === 0 ? h("p", { class: "empty", text: "No test case fits these filters." }) : null);
}

// --- the selected case --------------------------------------------------------------------------

function touchRow(label: string, ...content: (HTMLElement | null)[]): HTMLElement {
  return h("div", { class: "touch-row" }, h("span", { text: label }), h("div", { class: "touch-what" }, ...content));
}

/** One file with a line under it that says what it is to the page. */
function fileLine(path: string, note: string, own = false): HTMLElement {
  return h("li", {}, icon("file", 14),
    h("div", { class: "file-words" }, h("span", { class: "path selectable", text: path }), h("span", { class: own ? "file-note own" : "file-note", text: note })));
}

function codeOfPage(entry: CodeView): HTMLElement {
  return h("div", { class: "code-page" },
    h("div", { class: "code-page-head" }, icon("page", 15), h("span", { class: "route", text: entry.page })),
    entry.file
      ? h("ul", { class: "paths" },
        fileLine(entry.file, "the page itself", true),
        ...entry.parts.map((part) => fileLine(part.path, part.pages <= 1 ? "a part only this page uses" : `a part ${part.pages} pages use`)),
        entry.more > 0 ? h("li", { class: "muted", text: `and ${plural(entry.more, "more part")} of this page` }) : null)
      : h("p", { class: "muted", text: "The file of this page was not found in the code." }));
}

/** What Playwright kept of the failed run: the picture, the video, and the steps up to the failure. */
const players = new Map<string, HTMLVideoElement>();

function evidenceBlock(item: CaseView, evidence: EvidenceView, shell: Shell): HTMLElement {
  const openIt = (what: "trace" | "video" | "folder") => () => { void ask(shell, shell.api.openEvidence({ caseId: item.id, what })); };
  const block = h("section", { class: "evidence" }, h("h3", { text: "What the browser showed when it failed" }));
  for (const [index, address] of evidence.screenshots.entries()) {
    block.append(h("img", { class: "shot", attrs: { src: address, alt: `Screenshot ${index + 1} of the failed run`, loading: "lazy" } }));
  }
  if (evidence.video) {
    // The same player is kept while the screen redraws, so a video is not started over.
    let player = players.get(evidence.video);
    if (!player) {
      player = h("video", { class: "shot", attrs: { src: evidence.video, controls: "", preload: "metadata", "aria-label": "Video of the failed run" } }) as HTMLVideoElement;
      players.clear();
      players.set(evidence.video, player);
    }
    block.append(player);
  }
  if (evidence.steps.length > 0) {
    block.append(h("h4", { text: "Step trace" }),
      h("ol", { class: "trace" }, ...evidence.steps.map((step) => h("li", { class: step.failed ? "trace-failed" : "", text: step.failed ? `${step.text}  (failed here)` : step.text }))));
  }
  block.append(h("div", { class: "row" },
    evidence.trace ? button("Open the full step trace", openIt("trace"), "small") : null,
    evidence.video ? button("Open the video", openIt("video"), "small") : null,
    button("Open the folder", openIt("folder"), "small link")));
  if (evidence.trace) block.append(h("p", { class: "muted", text: "The full step trace opens in Playwright's own viewer, with the page as it looked at every step. It stays on this PC." }));
  return block;
}

/** For a case that failed or could not run: the files a fix would most likely change. */
function fixFiles(item: CaseView): HTMLElement {
  const count = item.code.reduce((sum, entry) => sum + (entry.file ? 1 : 0) + entry.parts.length, 0);
  return h("section", { class: "fix-files" },
    h("h3", { text: "Files a fix would most likely change" }),
    item.code.length === 0
      ? h("p", { text: "Not known: this test opens no page the console could read from it, so the code gives no file to point at." })
      : h("div", { class: "code-pages" }, ...item.code.map(codeOfPage)),
    h("p", {
      class: "muted",
      text: `${count > 0 ? `${plural(count, "file")} listed, read from the app's code: the page this test covers and the parts few other pages use. ` : ""}`
        + "Claude Code decides the exact files when it works on the fix and may find the cause elsewhere in the app's code. Before anything is kept, the Fix screen shows every changed file, before and after. A fix can never change a test, the database, a server function or the Tally connector.",
    }));
}

function detail(item: CaseView, state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const files = item.code.filter((entry) => entry.file);
  const stale = item.status !== "not_run" && !item.current;
  // Where something is asked or open, the decision is the first thing in the details; what was kept of the run follows it.
  const decisionFirst = failing(item) || item.decision === "ignored" || state.fix?.caseId === item.id;
  return h("aside", { class: "detail", attrs: { "data-scroll": `case:${item.id}`, "aria-label": `Details of ${item.title}` } },
    h("div", { class: "detail-head" },
      h("h2", { class: "selectable", text: item.title }),
      h("button", { class: "close", text: "✕", title: "Close", attrs: { type: "button", "aria-label": "Close the details" }, on: { click: () => { casesUi.selected = ""; shell.redraw(); } } })),
    h("div", { class: "detail-meta" },
      h("span", { class: "pill info", text: "Playwright" }),
      pill(item),
      failing(item) || item.decision ? decisionPill(item, state) : null,
      item.origin === "generated" ? h("span", { class: "tag new", text: "Generated" }) : null,
      stale ? h("span", { class: "tag old", text: "Result is for older code", title: "The code changed since this test last ran." }) : null),
    h("div", { class: "detail-file selectable", text: `${item.file}, line ${item.line}` }),
    decisionFirst ? decisionBlock(item, state, shell) : null,

    item.does.length > 0 ? h("section", {}, h("h3", { text: "What it does" }), h("ol", {}, ...item.does.map((step) => h("li", { text: step })))) : null,
    item.expects.length > 0 ? h("section", {}, h("h3", { text: "What it expects" }), h("ul", {}, ...item.expects.map((step) => h("li", { text: step })))) : null,
    item.does.length + item.expects.length === 0 ? h("section", {}, h("h3", { text: "What it does" }), h("p", { class: "muted", text: "The console could not put this test into words. Its file is named above." })) : null,

    h("section", {},
      h("h3", { text: "What it touches" }),
      touchRow("Area", h("span", { class: "tag", text: item.area || "Not named" })),
      touchRow("Pages", ...(item.pages.length > 0
        ? item.pages.map((page) => h("span", { class: "route", text: page }))
        : [h("span", { class: "muted", text: "Not known: the test opens no page by its address." })])),
      touchRow("Files", files.length > 0
        ? pathList(files.map((entry) => entry.file))
        : h("span", { class: "muted", text: "No file of a page was found in the code." }))),

    h("section", {},
      h("h3", { text: "Latest result" }),
      h("p", {
        text: item.status === "not_run"
          ? "This test has not run from this console yet."
          : `${STATUS_WORDS[item.status]}${item.lastRunAt ? `, ${when(item.lastRunAt)}` : ""}${item.seconds > 0 ? `, after ${item.seconds} seconds` : ""}.`,
      }),
      item.reason && item.status !== "passed" ? h("p", { class: `reason ${item.status}`, text: item.reason }) : null,
      item.reason && item.status === "passed" ? h("p", { class: "muted", text: item.reason }) : null),

    item.evidence ? evidenceBlock(item, item.evidence, shell) : null,

    decidable(item) ? fixFiles(item) : null,

    item.decision ? h("section", {},
      h("h3", { text: item.decision === "ignored" ? "Ignored" : "Declined" }),
      h("p", {
        text: item.decision === "ignored"
          ? `Accepted as it is ${when(item.decisionAt)}. It is not run and not raised again until you un-ignore it.${item.decisionNote ? ` Note: ${item.decisionNote}` : ""}`
          : `Declined ${when(item.decisionAt)}: nothing was changed, and it is shown again in the next check.${item.decisionNote ? ` Note: ${item.decisionNote}` : ""}`,
      })) : null,
    item.generatedFor ? h("section", {}, h("h3", { text: "Generated for this feature" }), h("p", { text: item.generatedFor })) : null,
    item.fixes.length > 0 ? h("section", {},
      h("h3", { text: "Commits made for this test" }),
      h("ul", { class: "fixes" }, ...item.fixes.map((fix) => h("li", {},
        h("p", {}, h("span", { class: "tag", text: fix.mode === "repair" ? "Test repaired" : "App fixed" }), h("span", { text: " " }), h("code", { class: "selectable", text: fix.commit.slice(0, 8) }), h("span", { text: ` ${fix.summary}` }), h("span", { class: "muted", text: ` · ${when(fix.at)}` })),
        fix.files.length > 0 ? pathList(fix.files) : null)))) : null,
    item.discarded > 0 ? h("p", { class: "muted", text: `${plural(item.discarded, "fix or repair", "fixes or repairs")} for this test ${item.discarded === 1 ? "was" : "were"} discarded. The Records screen has the reasons.` }) : null,
    decisionFirst ? null : decisionBlock(item, state, shell));
}

export function renderCases(snapshot: ConsoleSnapshot, shell: Shell): HTMLElement {
  const ui = casesUi;
  const cases = snapshot.cases;
  const root = h("section", { class: "screen cases-screen" });
  // Without a project the heading already says so, with the button to choose one.
  if (snapshot.planProblem && snapshot.project.ok) root.append(h("div", { class: "banner warn", text: snapshot.planProblem }));
  if (cases.length === 0) {
    root.append(h("p", { class: "empty", text: snapshot.project.ok
      ? "There are no tests to show yet. Press Look again, or run a check."
      : "The test cases appear here once the project folder is chosen." }));
    return root;
  }
  // What waits for a decision comes first, then what was declined, then what is ignored; the rest keeps its order.
  const rank = (item: CaseView): number => item.decision === "ignored" ? 2 : !failing(item) ? 3 : item.decision === "declined" ? 1 : 0;
  // Within each of these, the tests for the pages the change touches come before the others.
  const later = (item: CaseView): number => touched(item, snapshot) ? 0 : 1;
  const visible = cases.filter(shown).map((item, at) => ({ item, at }))
    .sort((a, b) => rank(a.item) - rank(b.item) || later(a.item) - later(b.item) || a.at - b.at).map((entry) => entry.item);
  // A tick holds only while the filters show its case and a decision is still asked for it.
  const tickable = visible.filter(decidable).map((item) => item.id);
  for (const id of [...ui.ticked]) if (!tickable.includes(id)) ui.ticked.delete(id);
  if (ui.ticked.size === 0) ui.confirm = "";
  const selected = cases.find((item) => item.id === ui.selected) ?? null;

  root.append(counts(cases, shell.redraw), filters(cases, visible.length, shell.redraw));
  if (!cases.some(failing)) {
    root.append(h("p", {
      class: "muted where-buttons",
      text: "No test is failing, so nothing waits for a decision. Approve, Decline, Ignore and Test is wrong unlock on a test that fails in a check: at the end of its row here, and at the top of its details when you select it. To try them without a real failure, see \"Practice run\" in the README.",
    }));
  }
  if (ui.ticked.size > 0) root.append(several(tickable.filter((id) => ui.ticked.has(id)), snapshot, shell));
  root.append(h("div", { class: `split ${selected ? "with-detail" : ""}`.trim() },
    table(visible, tickable, snapshot, shell),
    selected ? detail(selected, snapshot, shell) : null));
  return root;
}
