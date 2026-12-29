// The final Approve: what still stands in the way, and, once nothing does,
// exactly what would be pushed to the main branch, shown before the user
// confirms. The window decides nothing: the main process works out the rule
// again at the moment of the push.
import type { ConsoleSnapshot, FixChoiceView, PushPreview } from "../shared/ipc.ts";
import { checking } from "./decide.ts";
import { button, h, icon, pathList, plural, when } from "./dom.ts";
import { addScreen, ask, type Shell } from "./screens.ts";
import { addRecordsSearch } from "./search.ts";

const ui = { preview: null as PushPreview | null, loading: false, confirmDeclined: false, pushing: false };
const dialogRoot = () => document.getElementById("dialog-root")!;

function closeDialog(shell: Shell): void {
  ui.preview = null;
  ui.confirmDeclined = false;
  dialogRoot().replaceChildren();
  shell.redraw();
}

function drawDialog(shell: Shell): void {
  const preview = ui.preview;
  if (!preview) { dialogRoot().replaceChildren(); return; }
  const needsConfirm = preview.declined.length > 0;
  const box = h("input", { id: "confirm-declined", attrs: { type: "checkbox" } }) as HTMLInputElement;
  box.checked = ui.confirmDeclined;
  box.addEventListener("change", () => { ui.confirmDeclined = box.checked; drawDialog(shell); });
  const push = button(ui.pushing ? "Pushing…" : `Push ${plural(preview.commits.length, "commit")} to ${preview.to}`, () => {
    ui.pushing = true;
    drawDialog(shell);
    void ask(shell, shell.api.confirmPush({ head: preview.head, confirmDeclined: ui.confirmDeclined })).then(() => {
      ui.pushing = false;
      closeDialog(shell);
    });
  }, "primary big", ui.pushing || (needsConfirm && !ui.confirmDeclined));
  dialogRoot().replaceChildren(h("div", { class: "dialog", attrs: { role: "dialog", "aria-modal": "true", "aria-label": "Confirm the push" } },
    h("h2", { text: "This is what will be pushed" }),
    h("p", {}, h("strong", { text: "From " }), h("span", { text: preview.from }), h("strong", { text: " to " }), h("span", { text: preview.to }),
      h("span", { class: "muted", text: `, up to commit ${preview.head.slice(0, 8)}` })),
    h("h3", { text: plural(preview.commits.length, "commit") }),
    h("ul", { class: "commits" }, ...preview.commits.map((commit) => h("li", {},
      h("code", { text: commit.sha.slice(0, 8) }), h("span", { text: commit.subject }), h("span", { class: "muted", text: ` · ${commit.author}` })))),
    preview.fixes.length > 0 ? h("h3", { text: "Fixes and repaired tests" }) : null,
    preview.fixes.length > 0 ? h("ul", {}, ...preview.fixes.map((fix) => h("li", {},
      h("strong", { text: fix.state === "in" ? "Goes: " : "Left out, not in the pushed code: " }),
      h("span", { text: `${fix.mode === "repair" ? "repaired test" : "fix"} for "${fix.title}"` })))) : null,
    h("h3", { text: "Files that change" }),
    h("pre", { class: "log", text: preview.stat || "No file differs." }),
    h("h3", { text: "What the push sets off" }),
    h("ul", {}, ...preview.consequences.map((line) => h("li", { text: line }))),
    needsConfirm ? h("div", { class: "banner warn" },
      h("div", { class: "block" },
        h("strong", { text: `${plural(preview.declined.length, "test")} did not pass and ${preview.declined.length === 1 ? "was" : "were"} declined:` }),
        h("ul", {}, ...preview.declined.map((item) => h("li", { text: item.title }))),
        h("label", { class: "row" }, box, h("span", { text: "I have seen these, and I push the code with them not passing." })))) : null,
    h("div", { class: "row" }, push, button("Cancel", () => closeDialog(shell), "", ui.pushing))));
}

/** One accepted fix or repaired test, with the button that leaves it out of the push or puts it back. */
function fixRow(fix: FixChoiceView, state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const main = state.project.mainBranch;
  const busy = state.busy !== "" || checking(state) || state.fix !== null;
  const goes = fix.state === "in";
  const summary = fix.summary.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 3).join(" ");
  return h("li", { class: `fix-choice ${fix.state}` },
    h("div", { class: "block" },
      h("div", { class: "row" },
        h("span", { class: `pill ${goes ? "passed" : "not_run"}`, text: goes ? `Goes to ${main}` : "Left out" }),
        h("span", { class: "tag", text: fix.mode === "repair" ? "Repaired test" : "Fix of the app" }),
        h("strong", { class: "selectable", text: fix.title })),
      summary ? h("p", { class: "selectable", text: summary.length > 420 ? `${summary.slice(0, 417)}...` : summary }) : null,
      fix.files.length > 0 ? pathList(fix.files, 6) : null,
      h("p", { class: "faint", text: `Commit ${fix.commit.slice(0, 8)}, accepted ${when(fix.at)}${goes ? "" : `. Undone by commit ${fix.undoneBy.slice(0, 8)}: the code is without it.`}` })),
    button(goes ? "Leave out" : "Put back", () => {
      void ask(shell, shell.api.chooseFix({ commit: fix.commit, choice: goes ? "leave_out" : "put_back" }));
    }, "", busy));
}

/** The fixes and repaired tests the main branch does not have yet: the user chooses which of them go. */
function fixesPanel(state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const main = state.project.mainBranch;
  return h("section", { class: "panel fix-choices" },
    h("h3", { text: `Fixes in this push: you choose which go to ${main}` }),
    state.fixes.length === 0
      ? h("p", { class: "muted", text: `No fix or repaired test made in this console waits to be pushed. One that you accept (Approve or Test is wrong on a failed test, then Accept) is listed here, and you choose whether it goes to ${main}.` })
      : h("p", { class: "muted", text: "Every accepted fix goes with the push unless you leave it out. Leaving one out adds a commit that undoes it; nothing is rewritten. The code then differs from what was checked, so one full check is needed before the push. In that check the test of a left-out fix does not pass again: Decline or Ignore it there." }),
    state.fixes.length > 0 ? h("ul", { class: "fix-list" }, ...state.fixes.map((fix) => fixRow(fix, state, shell))) : null);
}

function render(state: ConsoleSnapshot, shell: Shell): HTMLElement {
  const gate = state.gate;
  const project = state.project;
  const screen = h("div", { class: "screen" });
  screen.append(h("section", { class: `panel gate ${gate.open ? "open" : "closed"}` },
    h("div", { class: "gate-head" },
      h("span", { class: "gate-mark" }, icon(gate.open ? "open" : "lock", 22)),
      h("div", { class: "block" },
        h("h2", { text: gate.open ? `Ready: ${project.devBranch || project.branch} can go to ${project.mainBranch}` : `Not ready to push to ${project.mainBranch} yet` }),
        h("p", { text: `${gate.passed} of ${gate.total} tests passed in the last full check${gate.declined.length > 0 ? `, ${gate.declined.length} declined` : ""}${gate.ignored.length > 0 ? `, ${gate.ignored.length} ignored` : ""}.` }))),
    gate.blockers.length > 0 ? h("div", { class: "block" },
      h("h4", { text: "What still stands in the way" }),
      h("ul", { class: "blockers" }, ...gate.blockers.map((line) => h("li", { class: "selectable", text: line })))) : null,
    gate.declined.length > 0 ? h("div", { class: "block" },
      h("h4", { text: "Declined: these do not pass, and you will be asked to confirm them" }),
      h("ul", {}, ...gate.declined.map((item) => h("li", { text: item.title })))) : null,
    gate.ignored.length > 0 ? h("div", { class: "block" },
      h("h4", { text: "Ignored: not run and not counted" }),
      h("ul", {}, ...gate.ignored.map((item) => h("li", { text: item.title })))) : null,
    h("div", { class: "row" },
      button(ui.loading ? "Asking the server…" : `Approve: push to ${project.mainBranch}`, () => {
        ui.loading = true;
        shell.redraw();
        void shell.api.previewPush().then((preview) => {
          ui.loading = false;
          if (!preview.ok) { shell.say("bad", preview.problem); return; }
          ui.preview = preview;
          ui.confirmDeclined = false;
          shell.redraw();
          drawDialog(shell);
        }).catch((error: unknown) => { ui.loading = false; shell.say("bad", error instanceof Error ? error.message : String(error)); });
      }, "good big", !gate.open || ui.loading),
      h("span", { class: "muted", text: gate.open ? "Nothing is pushed yet: the next step shows exactly what would go, and asks." : "The button unlocks when the list above is empty." }))));
  screen.append(fixesPanel(state, shell));
  screen.append(h("section", { class: "panel" },
    h("h3", { text: "The rule" }),
    h("p", { text: "The push unlocks only after one check that ran to its end on exactly the commit to be pushed (so after the last fix), ran every test that is not ignored, and in which every test passed or was declined by you. A failure you have not decided on blocks it. So do files that are not committed, and commits the main branch has that this branch lacks." })));
  return screen;
}

addScreen({
  id: "approve",
  label: "Final Approve",
  hint: "The push of the checked code to the main branch, and what still stands in its way.",
  icon: "approve",
  group: "work",
  order: 28,
  render,
  badge: (state) => (state.gate.open ? "✓" : ""),
  badgeKind: "good",
});
addRecordsSearch();
