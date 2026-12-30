// The Whole app screen: every page of the app in its area, which pages a test opens,
// what a browser cannot test, and whether the project folder holds what a check needs.
// Nothing here starts Claude or a test: it is a list to read and to pick from.
import type { ConsoleSnapshot, CoverageArea, ReadyItem } from "../shared/ipc.ts";
import { button, h, plural } from "./dom.ts";
import { addScreen, type Shell } from "./screens.ts";

const ui = { only: "open" as "open" | "all", picked: new Set<string>(), loaded: false };
const KEY = "qac-next-areas";

function load(): void {
  if (ui.loaded) return;
  ui.loaded = true;
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    if (Array.isArray(saved)) for (const name of saved) if (typeof name === "string") ui.picked.add(name);
  } catch { /* the picks then live until the window closes */ }
}

function save(): void {
  try { window.localStorage.setItem(KEY, JSON.stringify([...ui.picked])); } catch { /* see load */ }
}

export function coverageSummary(snapshot: ConsoleSnapshot): string {
  const c = snapshot.coverage;
  if (c.pages === 0) return "No page of the app is known yet. Choose the project folder in Settings and press Look again.";
  const areas = c.areas.filter((area) => area.covered > 0).length;
  const blocked = c.notTestable > 0 ? ` ${plural(c.notTestable, "page")} cannot be tested by a browser, or only up to a point.` : "";
  return `${c.covered} of ${plural(c.pages, "page")} are opened by at least one test, in ${areas} of ${plural(c.areas.length, "area")}.${blocked}`;
}

function readyPanel(items: ReadyItem[]): HTMLElement {
  const missing = items.filter((item) => !item.ok && item.needed).length;
  return h("div", { class: "panel", attrs: { id: "ready-panel" } },
    h("h3", { text: "Is this project ready?" }),
    h("p", {
      class: missing === 0 ? "muted" : "banner warn",
      text: missing === 0
        ? "The project folder holds everything a check needs. Docker, Playwright and Claude Code are shown at the bottom left."
        : `${plural(missing, "thing")} a check needs ${missing === 1 ? "is" : "are"} missing in the project folder. HANDOVER.md in the console's folder says how to add each.`,
    }),
    h("ul", { class: "ready-list" }, ...items.map((item) => h("li", { class: item.ok ? "ready ok" : item.needed ? "ready bad" : "ready soft" },
      h("span", { class: "ready-mark", text: item.ok ? "Yes" : item.needed ? "Missing" : "Not there" }),
      h("span", { class: "ready-name", text: item.name }),
      h("span", { class: "muted selectable", text: item.detail })))));
}

function areaRow(area: CoverageArea, shell: Shell): HTMLElement {
  const blocked = area.pages.filter((page) => page.notTestable !== "").length;
  const box = h("input", {
    attrs: { type: "checkbox", "aria-label": `Do the area ${area.name} next` },
    on: { change: (event) => { if ((event.target as HTMLInputElement).checked) ui.picked.add(area.name); else ui.picked.delete(area.name); save(); shell.redraw(); }, click: (event) => event.stopPropagation() },
  }) as HTMLInputElement;
  box.checked = ui.picked.has(area.name);
  return h("details", { class: `area ${area.covered === 0 ? "area-open" : ""}` },
    h("summary", {},
      box,
      h("span", { class: "area-name", text: area.name }),
      h("span", { class: area.covered === 0 ? "tag bad" : area.covered === area.pages.length ? "tag ok" : "tag", text: `${area.covered} of ${plural(area.pages.length, "page")} tested` }),
      area.tests > 0 ? h("span", { class: "muted", text: plural(area.tests, "test") }) : null,
      area.planned ? h("span", { class: "tag ok", text: "plan approved" }) : null,
      blocked > 0 ? h("span", { class: "tag warn", text: `${blocked} not fully testable` }) : null),
    h("ul", { class: "area-pages" }, ...area.pages.map((page) => h("li", {},
      h("code", { class: "selectable", text: page.path }),
      h("span", { class: page.tests > 0 ? "muted" : "area-none", text: page.tests > 0 ? plural(page.tests, "test") : "no test" }),
      page.notTestable ? h("span", { class: "muted selectable", text: `A browser cannot test all of it: ${page.notTestable}` }) : null))));
}

addScreen({
  id: "coverage",
  label: "Whole app",
  hint: "Every page of the app in its area: what has a test, what has none, and what a browser cannot test.",
  icon: "page",
  group: "keep",
  order: 27,
  render(snapshot, shell) {
    load();
    const c = snapshot.coverage;
    const shown = ui.only === "open" ? c.areas.filter((area) => area.covered < area.pages.length) : c.areas;
    const known = new Set(c.areas.map((area) => area.name));
    const picked = [...ui.picked].filter((name) => known.has(name));
    return h("section", { class: "screen" },
      h("p", { class: "selectable", attrs: { id: "coverage-summary" }, text: coverageSummary(snapshot) }),
      h("p", { class: "muted", text: "Nothing on this screen starts Claude or a test. New tests are written one area at a time, in a check, after you approve the plan for that area. Tick the areas you want next; the list of your ticks is kept on this PC." }),
      c.problems.length > 0 ? h("div", { class: "banner warn selectable", text: `${c.projectFile.path}: ${c.problems.join(" ")}` }) : null,
      readyPanel(snapshot.ready),
      h("div", { class: "panel" },
        h("div", { class: "toolbar" },
          h("div", { class: "chips" },
            button("Areas with pages without a test", () => { ui.only = "open"; shell.redraw(); }, `chip ${ui.only === "open" ? "on" : ""}`),
            button("Every area", () => { ui.only = "all"; shell.redraw(); }, `chip ${ui.only === "all" ? "on" : ""}`)),
          h("div", { class: "toolbar-right" },
            h("span", { class: "muted", text: c.projectFile.testsAtATime > 1 ? `Test files run ${c.projectFile.testsAtATime} at a time.` : "Tests run one by one." }))),
        h("p", { class: "selectable", attrs: { id: "coverage-next" }, text: picked.length > 0 ? `Next, in the order ticked: ${picked.join(", ")}.` : "No area is ticked for next." }),
        picked.length > 0 ? button("Clear the ticks", () => { ui.picked.clear(); save(); shell.redraw(); }) : null),
      shown.length === 0
        ? h("p", { class: "muted", text: c.pages === 0 ? "" : "Every page has at least one test." })
        : h("div", { class: "areas" }, ...shown.map((area) => areaRow(area, shell))));
  },
});
