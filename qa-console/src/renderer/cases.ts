// The Cases screen: TestSprite's cases and their results in plain words, and,
// for each case, the files of the app that stand behind it.
import type { CaseStatus, CaseView, CodeView, ConsoleSnapshot } from "../shared/ipc.ts";
import { button, h, icon, plural, when } from "./dom.ts";
import type { Shell } from "./screens.ts";

export const STATUS_WORDS: Record<CaseStatus, string> = {
  passed: "Passed",
  failed: "Failed",
  blocked: "Could not run",
  not_run: "Not run yet",
};

const SOURCE_WORDS: Record<CaseView["source"], string> = {
  console: "a check run from this console",
  testsprite: "TestSprite's last run on this PC",
  report: "the written report in testsprite_tests (earlier runs)",
  none: "",
};

export interface CasesUi {
  filter: "all" | CaseStatus | "ignored" | "undecided";
  area: string;
  text: string;
  open: Set<string>;
}

export const casesUi: CasesUi = { filter: "all", area: "", text: "", open: new Set() };

/** Extra buttons and blocks for a case, added by the sections that decide and fix. */
export type CaseExtras = (item: CaseView, snapshot: ConsoleSnapshot, shell: Shell) => HTMLElement | null;
let extras: CaseExtras = () => null;
export function setCaseExtras(next: CaseExtras): void { extras = next; }

export function pill(item: CaseView): HTMLElement {
  if (item.decision === "ignored") return h("span", { class: "pill ignored", text: "Ignored" });
  return h("span", { class: `pill ${item.status}`, text: STATUS_WORDS[item.status] });
}

/** A list of file names, one per line. */
export function pathList(paths: readonly string[], most = 12): HTMLElement {
  return h("ul", { class: "paths" },
    ...paths.slice(0, most).map((path) => h("li", {}, icon("file", 14), h("span", { class: "path selectable", text: path }))),
    paths.length > most ? h("li", { class: "muted", text: `and ${paths.length - most} more` }) : null);
}

function shown(item: CaseView): boolean {
  const ui = casesUi;
  if (ui.area && item.area !== ui.area) return false;
  if (ui.filter === "ignored" && item.decision !== "ignored") return false;
  if (ui.filter === "undecided" && !((item.status === "failed" || item.status === "blocked") && item.decision === null)) return false;
  if (ui.filter !== "all" && ui.filter !== "ignored" && ui.filter !== "undecided" && (item.status !== ui.filter || item.decision === "ignored")) return false;
  const words = ui.text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const files = item.code.flatMap((entry) => [entry.file, ...entry.parts.map((part) => part.path)]).join(" ");
  const haystack = `${item.id} ${item.title} ${item.area} ${item.description} ${item.pages.join(" ")} ${files} ${item.reason}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

function list(title: string, items: string[], ordered: boolean): HTMLElement | null {
  if (items.length === 0) return null;
  return h("div", { class: "block" },
    h("h4", { text: title }),
    h(ordered ? "ol" : "ul", {}, ...items.map((item) => h("li", { text: item }))));
}

/** For a case that passed or has not run: each page it covers with the file the page is written in. */
function pagesBlock(item: CaseView): HTMLElement {
  const known = new Map(item.code.map((entry) => [entry.page, entry]));
  return h("div", { class: "block" },
    h("h4", { text: item.pages.length === 1 ? "Page it covers, and its file" : "Pages it covers, and their files" }),
    item.pages.length === 0
      ? h("p", { text: "Not known: its steps name no page and its area has no page listed." })
      : h("ul", { class: "page-files" }, ...item.pages.map((page) => {
        const file = known.get(page)?.file ?? "";
        return h("li", {},
          h("span", { class: "route", text: page }),
          file ? h("span", { class: "path selectable", text: file }) : h("span", { class: "muted", text: "its file was not found in the code" }));
      })));
}

function partTag(pages: number): HTMLElement {
  return pages <= 1
    ? h("span", { class: "tag", text: "only this page uses it" })
    : h("span", { class: "tag", text: `${pages} pages use it` });
}

function codeOfPage(entry: CodeView): HTMLElement {
  return h("div", { class: "code-page" },
    h("div", { class: "code-page-head" }, icon("page", 15), h("span", { class: "route", text: entry.page })),
    entry.file
      ? h("ul", { class: "paths" },
        h("li", {}, icon("file", 14), h("span", { class: "path selectable", text: entry.file }), h("span", { class: "tag new", text: "the page itself" })),
        ...entry.parts.map((part) => h("li", {}, icon("file", 14), h("span", { class: "path selectable", text: part.path }), partTag(part.pages))),
        entry.more > 0 ? h("li", { class: "muted", text: `and ${plural(entry.more, "more part")} of this page` }) : null)
      : h("p", { class: "muted", text: "The file of this page was not found in the code." }));
}

/** For a case that failed or could not run: the files a fix would most likely change. */
function fixFilesBlock(item: CaseView): HTMLElement {
  const count = item.code.reduce((sum, entry) => sum + (entry.file ? 1 : 0) + entry.parts.length, 0);
  return h("div", { class: "block fix-files" },
    h("h4", { text: "Files a fix would most likely change" }),
    item.code.length === 0
      ? h("p", { text: "Not known: this case names no page of the app, so the code gives no file to point at." })
      : h("div", { class: "code-pages" }, ...item.code.map(codeOfPage)),
    h("p", {
      class: "muted",
      text: `${count > 0 ? `${plural(count, "file")} listed, read from the app's code: the page this case covers and the parts few other pages use. ` : ""}`
        + "Claude Code decides the exact files when it works on the fix and may find the cause elsewhere in the app's code. Before anything is kept, the Fix screen shows every changed file, before and after. A fix can never change a test, the database, a server function or the Tally connector.",
    }));
}

function card(item: CaseView, snapshot: ConsoleSnapshot, shell: Shell): HTMLElement {
  const redraw = shell.redraw;
  const open = casesUi.open.has(item.id);
  const failing = item.status === "failed" || item.status === "blocked";
  const head = h("button", {
    class: "case-head", attrs: { type: "button", "aria-expanded": String(open) },
    on: { click: () => { if (open) casesUi.open.delete(item.id); else casesUi.open.add(item.id); redraw(); } },
  },
    icon("chevron", 16),
    pill(item),
    h("span", { class: "case-id", text: item.id }),
    h("span", { class: "case-title", text: item.title }),
    item.decision === "declined" ? h("span", { class: "tag", text: "Declined for this check" }) : null,
    item.generatedFor ? h("span", { class: "tag new", text: "New feature" }) : null,
    item.status !== "not_run" && item.source === "console" && !item.current
      ? h("span", { class: "tag old", text: "Result is for older code", title: "The code changed since this case last ran." }) : null,
    h("span", { class: "case-pages", text: item.pages.join("  ") }));

  const body = open ? h("div", { class: "case-body" },
    item.description ? h("p", { class: "lead", text: item.description }) : null,
    h("div", { class: "columns" },
      list("What it does", item.does, true),
      list("What it expects", item.expects, false)),
    h("div", { class: "block" },
      h("h4", { text: "Result" }),
      h("p", {
        text: item.status === "not_run"
          ? "This case has not run yet."
          : `${STATUS_WORDS[item.status]}${item.lastRunAt ? `, ${when(item.lastRunAt)}` : ""}. This comes from ${SOURCE_WORDS[item.source]}.`,
      }),
      item.reason && item.status !== "passed" ? h("p", { class: `reason ${item.status}`, text: item.reason }) : null,
      item.reason && item.status === "passed" ? h("p", { class: "muted", text: item.reason }) : null,
      item.link ? h("p", { class: "muted selectable", text: `TestSprite's page for this run: ${item.link}` }) : null),
    failing && item.decision !== "ignored" ? fixFilesBlock(item) : pagesBlock(item),
    item.decision ? h("div", { class: "block" },
      h("h4", { text: item.decision === "ignored" ? "Ignored" : "Declined" }),
      h("p", {
        text: item.decision === "ignored"
          ? `Accepted as it is ${when(item.decisionAt)}. It is not run and not raised again until you un-ignore it.${item.decisionNote ? ` Note: ${item.decisionNote}` : ""}`
          : `Declined ${when(item.decisionAt)}: nothing was changed, and it is shown again in the next check.${item.decisionNote ? ` Note: ${item.decisionNote}` : ""}`,
      })) : null,
    item.generatedFor ? h("div", { class: "block" },
      h("h4", { text: "Written for this feature" }), h("p", { text: item.generatedFor })) : null,
    item.fixes.length > 0 ? h("div", { class: "block" },
      h("h4", { text: "Fixes made for this case" }),
      h("ul", { class: "fixes" }, ...item.fixes.map((fix) => h("li", {},
        h("p", {}, h("code", { class: "selectable", text: fix.commit.slice(0, 8) }), h("span", { text: ` ${fix.summary}` }), h("span", { class: "muted", text: ` · ${when(fix.at)}` })),
        fix.files.length > 0 ? pathList(fix.files) : null)))) : null,
    item.discarded > 0 ? h("p", { class: "muted", text: `${plural(item.discarded, "fix", "fixes")} for this case ${item.discarded === 1 ? "was" : "were"} discarded. The Records screen has the reasons.` }) : null,
    extras(item, snapshot, shell)) : null;

  const tone = item.decision === "ignored" ? "ignored" : item.status;
  return h("article", { class: `case ${tone} ${open ? "open" : ""}`.trim() }, head, body);
}

/** The counts at the top of the screen. Each count is also the filter for it. */
function overview(cases: CaseView[], redraw: () => void): HTMLElement {
  const active = cases.filter((item) => item.decision !== "ignored");
  const count = (status: CaseStatus) => active.filter((item) => item.status === status).length;
  const ignored = cases.length - active.length;
  const undecided = active.filter((item) => (item.status === "failed" || item.status === "blocked") && item.decision === null).length;
  const passed = count("passed");
  const ran = active.length - count("not_run");

  const stats: [CasesUi["filter"], string, number, string][] = [
    ["all", "All", cases.length, "all"],
    ["passed", "Passed", passed, "passed"],
    ["failed", "Failed", count("failed"), "failed"],
    ["blocked", "Could not run", count("blocked"), "blocked"],
    ["not_run", "Not run yet", count("not_run"), "not_run"],
    ["undecided", "To decide", undecided, "undecided"],
    ["ignored", "Ignored", ignored, "ignored"],
  ];
  const meter = h("div", { class: "meter", attrs: { role: "img", "aria-label": `${passed} passed, ${count("failed")} failed, ${count("blocked")} could not run, ${count("not_run")} not run yet` } });
  for (const status of ["passed", "failed", "blocked", "not_run"] as CaseStatus[]) {
    const size = count(status);
    if (size === 0) continue;
    const part = h("span", { class: `meter-part ${status}`, title: `${STATUS_WORDS[status]}: ${size}` });
    part.style.flexGrow = String(size);
    meter.append(part);
  }
  return h("section", { class: "panel overview" },
    h("div", { class: "overview-head" },
      h("div", {},
        h("h2", { text: plural(cases.length, "test case") }),
        h("p", { class: "muted", text: ran === 0 ? "None has run yet." : `${passed} of the ${ran} that ran passed.${undecided > 0 ? ` ${plural(undecided, "failure")} ${undecided === 1 ? "waits" : "wait"} for your decision.` : ""}` })),
      ran > 0 ? h("div", { class: "rate" }, h("strong", { text: `${Math.round((passed / ran) * 100)}%` }), h("span", { text: "passed" })) : null),
    meter,
    h("div", { class: "stats" }, ...stats.map(([filter, label, size, tone]) => h("button", {
      class: `stat ${tone} ${casesUi.filter === filter ? "on" : ""}`.trim(),
      attrs: { type: "button", "aria-pressed": String(casesUi.filter === filter) },
      on: { click: () => { casesUi.filter = filter; redraw(); } },
    }, h("span", { class: "stat-label", text: label }), h("span", { class: "stat-count", text: String(size) })))));
}

export function renderCases(snapshot: ConsoleSnapshot, shell: Shell): HTMLElement {
  const redraw = shell.redraw;
  const cases = snapshot.cases;
  const root = h("section", { class: "screen" });
  if (snapshot.planProblem) root.append(h("div", { class: "banner warn", text: snapshot.planProblem }));
  if (cases.length === 0) {
    root.append(h("p", { class: "empty", text: "There are no test cases to show yet." }));
    return root;
  }
  root.append(overview(cases, redraw));

  const areas = [...new Set(cases.map((item) => item.area))].sort();
  const areaSelect = h("select", { id: "case-area", attrs: { "aria-label": "Area" }, on: { change: (event) => { casesUi.area = (event.target as HTMLSelectElement).value; redraw(); } } },
    h("option", { text: "Every area", attrs: { value: "" } }),
    ...areas.map((area) => h("option", { text: area, attrs: { value: area } }))) as HTMLSelectElement;
  areaSelect.value = casesUi.area;
  const search = h("input", {
    id: "case-search", attrs: { type: "search", placeholder: "Search cases, pages and files", "aria-label": "Search cases, pages and files" },
    on: { input: (event) => { casesUi.text = (event.target as HTMLInputElement).value; redraw(); } },
  }) as HTMLInputElement;
  search.value = casesUi.text;

  const visible = cases.filter(shown);
  root.append(h("div", { class: "toolbar" },
    h("div", { class: "row" }, search, areaSelect),
    h("div", { class: "row" },
      h("span", { class: "muted", text: `${visible.length} of ${cases.length} shown` }),
      button("Open all", () => { for (const item of visible) casesUi.open.add(item.id); redraw(); }, "link"),
      button("Close all", () => { casesUi.open.clear(); redraw(); }, "link"))));

  if (visible.length === 0) root.append(h("p", { class: "empty", text: "No case fits this filter." }));
  for (const area of areas) {
    const inArea = visible.filter((item) => item.area === area);
    if (inArea.length === 0) continue;
    const pages = [...new Set(inArea.flatMap((item) => item.pages))];
    root.append(h("section", { class: "area" },
      h("div", { class: "area-head" },
        h("h3", { text: area }),
        h("span", { class: "muted", text: `${plural(inArea.length, "case")}${pages.length > 0 ? ` · ${pages.join(", ")}` : ""}` })),
      ...inArea.map((item) => card(item, snapshot, shell))));
  }
  return root;
}
