// The Settings screen: which folder and branches the console works with, and
// whether the programs it needs are ready.
import type { ConsoleSnapshot } from "../shared/ipc.ts";
import { button, h } from "./dom.ts";
import { addScreen, ask, type Shell } from "./screens.ts";

const draft = { mainBranch: null as string | null, devBranch: null as string | null };

function field(id: string, label: string, value: string, hint: string, onInput: (value: string) => void): HTMLElement {
  const input = h("input", { id, attrs: { type: "text", spellcheck: "false" }, on: { input: (event) => onInput((event.target as HTMLInputElement).value) } }) as HTMLInputElement;
  input.value = value;
  return h("label", { class: "field", attrs: { for: id } }, h("span", { text: label }), input, h("small", { class: "muted", text: hint }));
}

function ready(ok: boolean, yes: string, no: string): HTMLElement {
  return h("p", { class: ok ? "state ok" : "state bad", text: ok ? yes : no });
}

/** Extra panels, added by the sections that need other programs. */
export type SettingsExtras = (snapshot: ConsoleSnapshot, shell: Shell) => HTMLElement | null;
const extras: SettingsExtras[] = [];
export function addSettingsExtras(next: SettingsExtras): void { extras.push(next); }

addScreen({
  id: "settings",
  label: "Settings",
  hint: "The project folder, the branches and where the console keeps its own files.",
  icon: "settings",
  group: "keep",
  order: 40,
  render(snapshot, shell) {
    const settings = snapshot.settings;
    const main = draft.mainBranch ?? settings.mainBranch;
    const dev = draft.devBranch ?? settings.devBranch;
    const changed = main !== settings.mainBranch || dev !== settings.devBranch;
    return h("section", { class: "screen narrow" },
      h("div", { class: "panel" },
        h("h3", { text: "Project folder" }),
        h("p", { class: "selectable", text: settings.projectFolder || "None chosen yet." }),
        ready(snapshot.project.ok, `Ready. It is on branch ${snapshot.project.branch}.`, snapshot.project.problem),
        h("div", { class: "row" }, button("Choose folder", () => { void ask(shell, shell.api.chooseFolder("project"), "The project folder is set."); }))),
      h("div", { class: "panel" },
        h("h3", { text: "Branches" }),
        field("set-main", "Main branch", main, "Approved code is pushed here, and only by the final Approve button.", (value) => { draft.mainBranch = value; shell.redraw(); }),
        field("set-dev", "Development branch", dev, "Leave empty to use the branch the project folder is on.", (value) => { draft.devBranch = value; shell.redraw(); }),
        h("div", { class: "row" },
          button("Save", () => {
            void ask(shell, shell.api.saveSettings({ mainBranch: main.trim(), devBranch: dev.trim() }), "Saved.").then((ok) => {
              if (ok) { draft.mainBranch = null; draft.devBranch = null; shell.redraw(); }
            });
          }, "primary", !changed),
          button("Undo", () => { draft.mainBranch = null; draft.devBranch = null; shell.redraw(); }, "", !changed))),
      ...extras.map((extra) => extra(snapshot, shell)),
      h("div", { class: "panel" },
        h("h3", { text: "Where the console keeps its own files" }),
        h("p", { class: "selectable", text: snapshot.app.dataFolder }),
        h("p", { class: "muted", text: "The record, these settings, and the screenshots, videos and step traces of failed runs. Nothing of it is in the project folder, the web app or the database." }),
        h("p", { class: "muted", text: `${snapshot.app.name} ${snapshot.app.version}${snapshot.app.packaged ? "" : " (run from source)"}` })));
  },
});
