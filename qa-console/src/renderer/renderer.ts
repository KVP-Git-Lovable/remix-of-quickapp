// The window. It shows the state the main process sends (the snapshot) and
// sends back what the user pressed; it decides nothing itself.
import type { ConsoleApi, ConsoleSnapshot } from "../shared/ipc.ts";
import { casesUi, renderCases } from "./cases.ts";
import { button, h, keepPlace, plural, when } from "./dom.ts";
import { addScreen, screens, type Shell } from "./screens.ts";
import "./check.ts";
import "./fix.ts";
import "./push.ts";
import "./records.ts";
import "./settings.ts";

const api = (window as unknown as { qac: ConsoleApi }).qac;
const top = document.getElementById("top")!;
const tabs = document.getElementById("tabs")!;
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
  label: "Cases",
  order: 10,
  render: (state) => renderCases(state, shell),
  badge: (state) => {
    const undecided = state.cases.filter((item) => (item.status === "failed" || item.status === "blocked") && item.decision === null).length;
    return undecided > 0 ? String(undecided) : "";
  },
});

function header(state: ConsoleSnapshot): HTMLElement[] {
  const project = state.project;
  const parts: HTMLElement[] = [
    h("div", { class: "top-row" },
      h("h1", { text: "QuickApp QA Console" }),
      h("div", { class: "top-right" },
        state.busy ? h("span", { class: "busy", text: state.busy }) : null,
        button("Look again", () => { void api.refresh(); }, "", state.busy !== ""))),
  ];
  if (project.ok || project.branch) {
    const ahead = project.ahead;
    parts.push(h("p", { class: "top-line" },
      h("span", { text: `Development branch ${project.devBranch || project.branch}` }),
      h("span", { class: "sep", text: "→" }),
      h("span", { text: `main branch ${project.mainBranch}` }),
      ahead === null ? null : h("span", {
        class: ahead > 0 ? "tag new" : "tag",
        text: ahead > 0 ? `${plural(ahead, "commit")} the main branch does not have` : "nothing new for the main branch",
      }),
      project.behind ? h("span", { class: "tag old", text: `the main branch has ${plural(project.behind, "commit")} this branch lacks` }) : null,
      project.uncommitted.length > 0 ? h("span", { class: "tag old", text: `${plural(project.uncommitted.length, "changed file")} not committed`, title: project.uncommitted.slice(0, 30).join("\n") }) : null,
      project.fetchedAt ? h("span", { class: "muted", text: `server copy asked ${when(project.fetchedAt)}` }) : null));
  }
  if (!project.ok) parts.push(h("div", { class: "banner bad", text: project.problem }));
  if (state.needsCheck && openScreen !== "check") {
    parts.push(h("div", { class: "banner info" }, h("span", { text: state.needsCheck }), button("Open the check", () => shell.open("check"), "link")));
  }
  if (state.fix && openScreen !== "fix") {
    parts.push(h("div", { class: "banner warn" },
      h("span", { text: state.fix.question ? `The fix for ${state.fix.caseId} is waiting for your choice.` : `A fix for ${state.fix.caseId} is under way: ${state.fix.stage}` }),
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
  top.replaceChildren(...header(state));
  tabs.replaceChildren(...screens.map((screen) => {
    const badge = screen.badge?.(state) ?? "";
    return h("button", {
      class: `tab ${screen.id === openScreen ? "on" : ""}`, attrs: { type: "button", "aria-current": screen.id === openScreen ? "page" : "false" },
      on: { click: () => shell.open(screen.id) },
    }, h("span", { text: screen.label }), badge ? h("span", { class: `badge ${screen.badgeKind ?? ""}`.trim(), text: badge }) : null);
  }));
  const screen = screens.find((candidate) => candidate.id === openScreen) ?? screens[0];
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
  // Open on what needs attention.
  if (first.cases.some((item) => item.status === "failed" && item.decision === null)) casesUi.filter = "all";
  draw();
});
draw();
