// Settings: which Claude model does which job. The strongest model thinks hardest and uses
// the most of a Claude plan; the frequent, narrow jobs do not need it.
import type { ConsoleSnapshot, Settings } from "../shared/ipc.ts";
import { h } from "./dom.ts";
import { ask, type Shell } from "./screens.ts";
import { addSettingsExtras } from "./settings.ts";

type ModelKey = "modelPlan" | "modelTest" | "modelRepair" | "modelFix";

const CHOICES: [string, string][] = [
  ["fable", "Fable: the strongest, uses the most"],
  ["opus", "Opus: strong"],
  ["sonnet", "Sonnet: the middle one, uses much less"],
  ["haiku", "Haiku: the lightest, more mistakes"],
  ["", "Not named: Playwright's agents then use Sonnet, a fix uses your account's own model"],
];

export const MODEL_JOBS: [ModelKey, string, string][] = [
  ["modelPlan", "Writing the plan for an area", "Few starts, and every test is written from the plan. Raise it to a stronger model if the plans turn out thin."],
  ["modelTest", "Writing a test from an approved plan", "The most frequent job, with the steps already written down. A stronger model here uses much more of your plan."],
  ["modelRepair", "Repairing a test (Test is wrong)", "A narrow job: finding a button or a field again."],
  ["modelFix", "Fixing the app (Approve)", "A wrong fix can break something else. The strongest model is worth it."],
];

function choice(settings: Settings, key: ModelKey, label: string, hint: string, shell: Shell): HTMLElement {
  const select = h("select", {
    id: `set-${key}`,
    on: { change: (event) => { void ask(shell, shell.api.saveSettings({ [key]: (event.target as HTMLSelectElement).value }), "Saved. It counts from the next start of Claude."); } },
  }, ...CHOICES.map(([value, text]) => h("option", { text, attrs: { value } }))) as HTMLSelectElement;
  select.value = settings[key];
  return h("label", { class: "field", attrs: { for: `set-${key}` } }, h("span", { text: label }), select, h("small", { class: "muted", text: hint }));
}

addSettingsExtras((snapshot: ConsoleSnapshot, shell: Shell) => h("div", { class: "panel", attrs: { id: "models-panel" } },
  h("h3", { text: "Which Claude model does which job" }),
  h("p", { class: "muted", text: "A stronger model uses more of your Claude plan with every start. The Records screen, \"Claude use\", shows the model and the tokens of each start, so you can compare." }),
  ...MODEL_JOBS.map(([key, label, hint]) => choice(snapshot.settings, key, label, hint, shell))));
