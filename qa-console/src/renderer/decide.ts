// The decisions on a test that failed or could not run: Approve (a fix of the
// app by Claude Code), Decline, Ignore, and "Test is wrong" (a repair of the
// test by Playwright's healer agent); and Un-ignore for an ignored one. They
// are offered in the test's row, in its details, and for several ticked tests.
import type { CaseView, ConsoleSnapshot, Decision } from "../shared/ipc.ts";
import { button, h, pathList, plural } from "./dom.ts";
import { ask, type Shell } from "./screens.ts";

/** The notes typed next to the decision buttons, per test, kept while the screen redraws. */
export const notes = new Map<string, string>();

export function checking(state: ConsoleSnapshot): boolean {
  return state.check?.state === "running" || state.check?.state === "asking";
}

export function failing(item: CaseView): boolean {
  return item.status === "failed" || item.status === "blocked";
}

/** True when a decision is asked of the user: the test did not pass and is not ignored. */
export function decidable(item: CaseView): boolean {
  return failing(item) && item.decision !== "ignored";
}

const DONE: Record<Decision, string> = {
  approve: "",
  repair: "",
  decline: "Declined for this check.",
  ignore: "Ignored.",
  unignore: "No longer ignored.",
};

export async function decide(shell: Shell, item: CaseView, decision: Decision): Promise<void> {
  const ok = await ask(shell, shell.api.decide({ caseId: item.id, decision, note: notes.get(item.id) ?? "" }), DONE[decision]);
  if (!ok) return;
  notes.delete(item.id);
  if (decision === "approve" || decision === "repair") shell.open("fix");
}

/** Where a test stands with the user: waiting, declined, ignored, or a fix under way. */
export function decisionPill(item: CaseView, state: ConsoleSnapshot): HTMLElement {
  if (state.fix?.caseId === item.id) return h("span", { class: "pill info", text: state.fix.mode === "repair" ? "Repair open" : "Fix open" });
  if (item.decision === "ignored") return h("span", { class: "pill not_run", text: "Ignored" });
  if (!failing(item)) return h("span", { class: "faint", text: "Nothing to decide", title: item.status === "passed" ? "It passed." : "It has not run yet." });
  if (item.decision === "declined") return h("span", { class: "pill not_run", text: "Declined" });
  return h("span", { class: "pill waiting", text: "Waiting" });
}

function small(label: string, kind: string, disabled: boolean, onClick: () => void, title = ""): HTMLButtonElement {
  const element = h("button", { class: `btn small ${kind}`.trim(), text: label, attrs: { type: "button" }, ...(title ? { title } : {}) }) as HTMLButtonElement;
  element.disabled = disabled;
  // A press on a button in a row does not also select the row.
  element.addEventListener("click", (event) => { event.stopPropagation(); onClick(); });
  return element;
}

/** The buttons at the end of a test's row. */
export function rowActions(item: CaseView, state: ConsoleSnapshot, shell: Shell): HTMLElement[] {
  const busy = checking(state);
  if (state.fix?.caseId === item.id) return [small(state.fix.mode === "repair" ? "Open the repair" : "Open the fix", "approve", false, () => shell.open("fix"))];
  if (item.decision === "ignored") return [small("Un-ignore", "", busy, () => { void decide(shell, item, "unignore"); })];
  if (!failing(item)) return [];
  return [
    small("Approve", "approve", busy || state.fix !== null, () => { void decide(shell, item, "approve"); }, "Claude Code fixes the app. It changes app code only."),
    small("Decline", "decline", busy || item.decision === "declined", () => { void decide(shell, item, "decline"); }, "Nothing changes now; it is shown again next check."),
    small("Ignore", "", busy, () => { void decide(shell, item, "ignore"); }, "Accepted as it is, until you un-ignore it."),
    small("Test is wrong", "", busy || state.fix !== null, () => { void decide(shell, item, "repair"); }, "Playwright's healer repairs the test: how it finds things, never what it expects."),
  ];
}

/** The decision in a test's details: a note, the buttons, and what each of them does. */
export function decisionBlock(item: CaseView, state: ConsoleSnapshot, shell: Shell): HTMLElement | null {
  const busy = checking(state);
  if (state.fix?.caseId === item.id) {
    const word = state.fix.mode === "repair" ? "repair" : "fix";
    return h("section", { class: "decide" },
      h("h3", { text: `A ${word} for this test is open` }),
      state.fix.files.length > 0
        ? h("div", { class: "block" }, h("p", { text: `It changes ${plural(state.fix.files.length, "file")} so far (nothing is kept until you accept it):` }), pathList(state.fix.files.map((file) => file.path)))
        : h("p", { class: "muted", text: "No file is changed yet." }),
      h("div", { class: "row" }, button(`Open the ${word}`, () => shell.open("fix"), "primary")));
  }
  if (item.decision === "ignored") {
    return h("section", { class: "decide" }, h("div", { class: "row" },
      button("Un-ignore", () => { void decide(shell, item, "unignore"); }, "", busy)));
  }
  if (!failing(item)) {
    // The buttons are shown greyed out, so that they can be found before a test ever fails.
    const nothing = (): void => {};
    return h("section", { class: "decide" },
      h("h3", { text: "Your decision" }),
      h("p", {
        class: "muted",
        text: item.status === "passed"
          ? "Nothing to decide: this test passed in the last check. The buttons below unlock when it fails."
          : "Nothing to decide yet: this test has not run. Press Run check on the Check screen; the buttons below unlock if it fails.",
      }),
      h("div", { class: "row" },
        button("Approve a fix", nothing, "primary", true),
        button("Decline", nothing, "", true),
        button("Ignore", nothing, "", true),
        button("Test is wrong", nothing, "", true)));
  }
  const note = h("input", {
    id: `note-${item.id}`, attrs: { type: "text", maxlength: "1000", placeholder: "A note for the record (optional)", "aria-label": "Note for this test" },
    on: { input: (event) => { notes.set(item.id, (event.target as HTMLInputElement).value); } },
  }) as HTMLInputElement;
  note.value = notes.get(item.id) ?? "";
  const claude = state.tools.claude;
  return h("section", { class: "decide" },
    h("h3", { text: "Your decision" }),
    note,
    h("div", { class: "row" },
      button("Approve a fix", () => { void decide(shell, item, "approve"); }, "primary", busy || state.fix !== null),
      button("Decline", () => { void decide(shell, item, "decline"); }, "", busy || item.decision === "declined"),
      button("Ignore", () => { void decide(shell, item, "ignore"); }, "", busy),
      button("Test is wrong", () => { void decide(shell, item, "repair"); }, "", busy || state.fix !== null)),
    h("ul", { class: "muted what-buttons" },
      h("li", { text: "Approve: Claude Code fixes the app. It changes app code only, never a test. You see the change before anything is kept." }),
      h("li", { text: "Decline: nothing changes now; the test is shown again in the next check." }),
      h("li", { text: "Ignore: accepted as it is, until you un-ignore it." }),
      h("li", { text: "Test is wrong: Playwright's healer repairs the test. It may change how the test finds things on the page, never what the test expects. You see the change and choose Accept or Discard." })),
    state.fix !== null ? h("p", { class: "muted", text: `A ${state.fix.mode === "repair" ? "repair" : "fix"} for "${state.fix.title}" is open: one at a time.` }) : null,
    !claude.found || !claude.signedIn ? h("p", { class: "reason blocked", text: `Approve and Test is wrong need Claude Code: ${claude.problem || "it is not ready."}` }) : null);
}
