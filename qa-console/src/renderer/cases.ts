// The Cases screen: TestSprite's cases and their results in plain words.
import type { CaseStatus, CaseView, ConsoleSnapshot } from "../shared/ipc.ts";
import { button, h, plural, when } from "./dom.ts";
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
  const pillElement = h("span", { class: `pill ${item.status}`, text: STATUS_WORDS[item.status] });
  return pillElement;
}

function shown(item: CaseView): boolean {
  const ui = casesUi;
  if (ui.area && item.area !== ui.area) return false;
  if (ui.filter === "ignored" && item.decision !== "ignored") return false;
  if (ui.filter === "undecided" && !((item.status === "failed" || item.status === "blocked") && item.decision === null)) return false;
  if (ui.filter !== "all" && ui.filter !== "ignored" && ui.filter !== "undecided" && (item.status !== ui.filter || item.decision === "ignored")) return false;
  const words = ui.text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = `${item.id} ${item.title} ${item.area} ${item.description} ${item.pages.join(" ")} ${item.reason}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

function list(title: string, items: string[], ordered: boolean): HTMLElement | null {
  if (items.length === 0) return null;
  return h("div", { class: "block" },
    h("h4", { text: title }),
    h(ordered ? "ol" : "ul", {}, ...items.map((item) => h("li", { text: item }))));
}

function card(item: CaseView, snapshot: ConsoleSnapshot, shell: Shell): HTMLElement {
  const redraw = shell.redraw;
  const open = casesUi.open.has(item.id);
  const head = h("button", {
    class: "case-head", attrs: { type: "button", "aria-expanded": String(open) },
    on: { click: () => { if (open) casesUi.open.delete(item.id); else casesUi.open.add(item.id); redraw(); } },
  },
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
      h("h4", { text: "Page it covers" }),
      h("p", { text: item.pages.length > 0 ? item.pages.join(", ") : "Not known: its steps name no page and its area has no page listed." })),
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
      h("ul", {}, ...item.fixes.map((fix) => h("li", { text: `${when(fix.at)} — commit ${fix.commit.slice(0, 8)}: ${fix.summary}` })))) : null,
    item.discarded > 0 ? h("p", { class: "muted", text: `${plural(item.discarded, "fix", "fixes")} for this case ${item.discarded === 1 ? "was" : "were"} discarded. The Records screen has the reasons.` }) : null,
    extras(item, snapshot, shell)) : null;

  return h("article", { class: `case ${open ? "open" : ""}` }, head, body);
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

  const active = cases.filter((item) => item.decision !== "ignored");
  const count = (status: CaseStatus) => active.filter((item) => item.status === status).length;
  const ignored = cases.length - active.length;
  const undecided = active.filter((item) => (item.status === "failed" || item.status === "blocked") && item.decision === null).length;
  const chips: [CasesUi["filter"], string][] = [
    ["all", `All ${cases.length}`],
    ["passed", `Passed ${count("passed")}`],
    ["failed", `Failed ${count("failed")}`],
    ["undecided", `Waiting for your decision ${undecided}`],
    ["blocked", `Could not run ${count("blocked")}`],
    ["not_run", `Not run yet ${count("not_run")}`],
    ["ignored", `Ignored ${ignored}`],
  ];
  const areas = [...new Set(cases.map((item) => item.area))].sort();
  const areaSelect = h("select", { id: "case-area", attrs: { "aria-label": "Area" }, on: { change: (event) => { casesUi.area = (event.target as HTMLSelectElement).value; redraw(); } } },
    h("option", { text: "Every area", attrs: { value: "" } }),
    ...areas.map((area) => h("option", { text: area, attrs: { value: area } }))) as HTMLSelectElement;
  areaSelect.value = casesUi.area;
  const search = h("input", {
    id: "case-search", attrs: { type: "search", placeholder: "Search cases", "aria-label": "Search cases" },
    on: { input: (event) => { casesUi.text = (event.target as HTMLInputElement).value; redraw(); } },
  }) as HTMLInputElement;
  search.value = casesUi.text;

  root.append(h("div", { class: "toolbar" },
    h("div", { class: "chips" }, ...chips.map(([filter, label]) => button(label, () => { casesUi.filter = filter; redraw(); }, `chip ${casesUi.filter === filter ? "on" : ""}`))),
    h("div", { class: "toolbar-right" }, areaSelect, search)));

  const visible = cases.filter(shown);
  if (visible.length === 0) root.append(h("p", { class: "empty", text: "No case fits this filter." }));
  for (const area of areas) {
    const inArea = visible.filter((item) => item.area === area);
    if (inArea.length === 0) continue;
    const pages = [...new Set(inArea.flatMap((item) => item.pages))];
    root.append(h("section", { class: "area" },
      h("div", { class: "area-head" },
        h("h3", { text: area }),
        h("span", { class: "muted", text: `${plural(inArea.length, "case")}${pages.length > 0 ? ` · ${pages.join(", ")}` : ""}` }),
        button("Open all", () => { for (const item of inArea) casesUi.open.add(item.id); redraw(); }, "link"),
        button("Close all", () => { for (const item of inArea) casesUi.open.delete(item.id); redraw(); }, "link")),
      ...inArea.map((item) => card(item, snapshot, shell))));
  }
  return root;
}
