// The window. It shows the state the main process sends (the snapshot) and
// sends back what the user pressed; it decides nothing itself.
//
// Layout: a side bar (the sections, the branches, the two programs a check
// uses) and, next to it, the open screen under its title.
import type { ConsoleApi, ConsoleSnapshot } from "../shared/ipc.ts";
import { renderCases } from "./cases.ts";
import { button, h, icon, keepPlace, plural, when } from "./dom.ts";
import { addScreen, ask, screens, type Screen, type Shell } from "./screens.ts";
import "./check.ts";
import "./fix.ts";
import "./push.ts";
import "./coverage.ts";
import "./records.ts";
import "./settings.ts";
import "./models.ts";

const api = (window as unknown as { qac: ConsoleApi }).qac;
const brand = document.getElementById("brand")!;
const tabs = document.getElementById("tabs")!;
const status = document.getElementById("status")!;
const top = document.getElementById("top")!;
const main = document.getElementById("main")!;

let snapshot: ConsoleSnapshot | null = null;
let openScreen = "cases";
let said: { tone: "ok" | "warn" | "bad"; text: string } | null = null;

const shell: Shell = {
  api,
  redraw: () => draw(),
  say: (tone, text) => { said = { tone, text }; draw(); },
  open: (screen) => {
    openScreen = screen;
    screens.find((candidate) => candidate.id === screen)?.opened?.(shell);
    draw();
    main.scrollTop = 0;
  },
};

addScreen({
  id: "cases",
  label: "Test cases",
  hint: "Playwright's tests in plain words, with their latest result and your decision. Select one to see what it does, what it expects and what it touches.",
  icon: "cases",
  group: "work",
  order: 10,
  render: (state) => renderCases(state, shell),
  badge: (state) => {
    const undecided = state.cases.filter((item) => (item.status === "failed" || item.status === "blocked") && item.decision === null).length;
    return undecided > 0 ? String(undecided) : "";
  },
});

brand.replaceChildren(
  h("span", { class: "logo" }, icon("tick", 20)),
  h("div", { class: "brand-words" }, h("strong", { text: "QuickApp" }), h("span", { text: "QA Console" })));

const GROUPS: [Screen["group"], string][] = [["work", "Workflow"], ["keep", "Record and set-up"]];

/** The sections, in the side bar. */
function nav(state: ConsoleSnapshot): HTMLElement[] {
  const parts: HTMLElement[] = [];
  for (const [group, title] of GROUPS) {
    const listed = screens.filter((screen) => screen.group === group);
    if (listed.length === 0) continue;
    parts.push(h("p", { class: "side-title", text: title }));
    for (const screen of listed) {
      const badge = screen.badge?.(state) ?? "";
      const on = screen.id === openScreen;
      parts.push(h("button", {
        class: `tab ${on ? "on" : ""}`.trim(), attrs: { type: "button", "aria-current": on ? "page" : "false" },
        on: { click: () => shell.open(screen.id) },
      },
        icon(screen.icon),
        h("span", { class: "tab-label", text: screen.label }),
        badge ? h("span", { class: `badge ${screen.badgeKind ?? ""}`.trim(), text: badge }) : null));
    }
  }
  return parts;
}

function tool(name: string, tone: "ok" | "warn" | "bad", value: string, title: string): HTMLElement {
  return h("button", { class: "tool", title, attrs: { type: "button" }, on: { click: () => shell.open("check") } },
    h("span", { class: `dot ${tone}` }),
    h("span", { class: "tool-name", text: name }),
    h("span", { class: "tool-value", text: value }));
}

/** The foot of the side bar: the branches, the programs a check uses, and "Look again". */
function sideStatus(state: ConsoleSnapshot): HTMLElement[] {
  const project = state.project;
  const { docker, playwright, database, claude } = state.tools;
  const parts: HTMLElement[] = [];
  if (project.ok || project.branch) {
    const ahead = project.ahead;
    parts.push(h("div", { class: "side-card" },
      h("p", { class: "side-title", text: "Branches" }),
      h("div", { class: "flow" },
        h("span", { class: "branch", text: project.devBranch || project.branch, title: "Development branch" }),
        icon("arrow", 14),
        h("span", { class: "branch", text: project.mainBranch, title: "Main branch: approved code is pushed here" })),
      ahead === null ? h("p", { class: "side-note", text: "The server copy has not been asked yet." })
        : h("p", { class: `side-note ${ahead > 0 ? "new" : ""}`.trim(), text: ahead > 0 ? `${plural(ahead, "commit")} the main branch does not have` : "Nothing new for the main branch" }),
      project.behind ? h("p", { class: "side-note warn", text: `The main branch has ${plural(project.behind, "commit")} this branch lacks` }) : null,
      project.uncommitted.length > 0
        ? h("p", { class: "side-note warn", text: `${plural(project.uncommitted.length, "changed file")} not committed`, title: project.uncommitted.slice(0, 30).join("\n") }) : null));
  }
  parts.push(h("div", { class: "side-card" },
    h("p", { class: "side-title", text: "What a check uses" }),
    tool("Docker",
      !docker.found ? "bad" : !docker.running ? "warn" : "ok",
      !docker.found ? "not found" : !docker.running ? "not running" : database.running ? "test database on" : "running",
      docker.problem || "Docker runs the local test database. Details are on the Check screen."),
    tool("Playwright",
      playwright.found ? "ok" : "bad",
      playwright.found ? (playwright.version || "ready") : "not found",
      playwright.problem || "Playwright runs the tests on this PC. Details are on the Check screen."),
    tool("Claude Code",
      !claude.found ? "bad" : !claude.signedIn ? "warn" : "ok",
      !claude.found ? "not found" : !claude.signedIn ? "not signed in" : "ready",
      claude.problem || "Claude Code is started only by you: for a fix, a repair of a test, a test plan or new tests. Details are on the Check screen.")));
  parts.push(h("div", { class: "side-foot" },
    h("button", { class: "side-btn", attrs: { type: "button" }, on: { click: () => { void api.refresh(); } } }, icon("refresh", 15), h("span", { text: "Look again" })),
    project.fetchedAt ? h("span", { class: "side-note", text: `Server copy asked ${when(project.fetchedAt)}` }) : null));
  (parts[parts.length - 1].firstChild as HTMLButtonElement).disabled = state.busy !== "";
  return parts;
}

/** The title of the open screen and the messages that need attention. */
function header(state: ConsoleSnapshot, screen: Screen): HTMLElement[] {
  const project = state.project;
  const parts: HTMLElement[] = [
    h("div", { class: "top-row" },
      h("div", { class: "top-title" }, h("h1", { text: screen.label }), h("p", { class: "top-hint", text: screen.hint })),
      h("div", { class: "top-right" }, state.busy ? h("span", { class: "busy", text: state.busy }) : null)),
  ];
  if (!project.ok) {
    parts.push(h("div", { class: "banner bad" },
      h("span", { text: project.folder ? project.problem : "No project folder is chosen yet. Choose the folder of the QuickApp project on this PC: the test cases are read from it." }),
      button("Choose the project folder", () => { void ask(shell, shell.api.chooseFolder("project"), "The project folder is set."); }, "link")));
  }
  if (state.needsCheck && openScreen !== "check") {
    parts.push(h("div", { class: "banner info" }, h("span", { text: state.needsCheck }), button("Open the check", () => shell.open("check"), "link")));
  }
  if (state.fix && openScreen !== "fix") {
    parts.push(h("div", { class: "banner warn" },
      h("span", { text: state.fix.question ? `The ${state.fix.mode === "repair" ? "repair" : "fix"} for "${state.fix.title}" is waiting for your choice.` : `A ${state.fix.mode === "repair" ? "repair" : "fix"} for "${state.fix.title}" is under way: ${state.fix.stage}` }),
      button("Open the fix", () => shell.open("fix"), "link")));
  }
  if (state.check?.question && openScreen !== "check") {
    parts.push(h("div", { class: "banner warn" }, h("span", { text: `The check is waiting for your answer: ${state.check.question.title}` }), button("Answer", () => shell.open("check"), "link")));
  }
  if (project.fetchProblem) parts.push(h("div", { class: "banner warn", text: project.fetchProblem }));
  const notice = said ?? state.notice;
  if (notice) {
    parts.push(h("div", { class: `banner ${notice.tone}` },
      h("span", { text: notice.text }),
      button("Close", () => { said = null; if (snapshot) snapshot.notice = null; draw(); }, "link")));
  }
  return parts;
}

function draw(): void {
  const state = snapshot;
  if (!state) {
    main.replaceChildren(h("p", { class: "empty", text: "Reading the project folder…" }));
    return;
  }
  const screen = screens.find((candidate) => candidate.id === openScreen) ?? screens[0];
  tabs.replaceChildren(...nav(state));
  status.replaceChildren(...sideStatus(state));
  top.replaceChildren(...header(state, screen));
  main.dataset.screen = screen.id;
  keepPlace(main, () => main.replaceChildren(screen.render(state, shell)));
}

api.onSnapshot((next) => {
  // A notice from the main process replaces what the window said itself.
  if (next.notice && next.notice.text !== snapshot?.notice?.text) said = null;
  snapshot = next;
  draw();
});

void api.getSnapshot().then((first) => {
  snapshot = first;
  draw();
});
draw();
