// The decisions on a case that failed or could not run: Approve (a fix by
// Claude Code), Decline and Ignore, and Un-ignore for an ignored one. They are
// offered in the case's row, in its details, and for several ticked cases.
import type { CaseView, ConsoleSnapshot, Decision } from "../shared/ipc.ts";
import { button, h, pathList, plural } from "./dom.ts";
import { ask, type Shell } from "./screens.ts";

/** The notes typed next to the decision buttons, per case, kept while the screen redraws. */
export const notes = new Map<string, string>();

export function checking(state: ConsoleSnapshot): boolean {
  return state.check?.state === "running" || state.check?.state === "asking";
}

export function failing(item: CaseView): boolean {
  return item.status === "failed" || item.status === "blocked";
}

/** True when a decision is asked of the user: the case did not pass and is not ignored. */
export function decidable(item: CaseView): boolean {
  return failing(item) && item.decision !== "ignored";
}

const DONE: Record<Decision, (id: string) => string> = {
  approve: () => "",
  decline: (id) => `${id} is declined for this check.`,
  ignore: (id) => `${id} is ignored.`,
  unignore: (id) => `${id} is no longer ignored.`,
};

export async function decide(shell: Shell, item: CaseView, decision: Decision): Promise<void> {
  const ok = await ask(shell, shell.api.decide({ caseId: item.id, decision, note: notes.get(item.id) ?? "" }), DONE[decision](item.id));
  if (!ok) return;
  notes.delete(item.id);
  if (decision === "approve") shell.open("fix");
}

/** Where a case stands with the user: waiting, declined, ignored, or a fix under way. */
export function decisionPill(item: CaseView, state: ConsoleSnapshot): HTMLElement {
  if (state.fix?.caseId === item.id) return h("span", { class: "pill info", text: "Fix open" });
  if (item.decision === "ignored") return h("span", { class: "pill not_run", text: "Ignored" });
  if (!failing(item)) return h("span", { class: "faint", text: "Nothing to decide", title: item.status === "passed" ? "It passed." : "It has not run yet." });
  if (item.decision === "declined") return h("span", { class: "pill not_run", text: "Declined" });
  return h("span", { class: "pill waiting", text: "Waiting" });
}

function small(label: string, kind: string, disabled: boolean, onClick: () => void): HTMLButtonElement {
  const element = h("button", { class: `btn small ${kind}`.trim(), text: label, attrs: { type: "button" } }) as HTMLButtonElement;
  element.disabled = disabled;
  // A press on a button in a row does not also select the row.
  element.addEventListener("click", (event) => { event.stopPropagation(); onClick(); });
  return element;
}

/** The buttons at the end of a case's row. */
export function rowActions(item: CaseView, state: ConsoleSnapshot, shell: Shell): HTMLElement[] {
  const busy = checking(state);
  if (state.fix?.caseId === item.id) return [small("Open the fix", "approve", false, () => shell.open("fix"))];
  if (item.decision === "ignored") return [small("Un-ignore", "", busy, () => { void decide(shell, item, "unignore"); })];
  if (!failing(item)) return [];
  return [
    small("Approve", "approve", busy || state.fix !== null, () => { void decide(shell, item, "approve"); }),
    small("Decline", "decline", busy || item.decision === "declined", () => { void decide(shell, item, "decline"); }),
    small("Ignore", "", busy, () => { void decide(shell, item, "ignore"); }),
  ];
}

/** The decision in a case's details: a note, the buttons, and what each of them does. */
export function decisionBlock(item: CaseView, state: ConsoleSnapshot, shell: Shell): HTMLElement | null {
  const busy = checking(state);
  if (state.fix?.caseId === item.id) {
    return h("section", { class: "decide" },
      h("h3", { text: "A fix for this case is open" }),
      state.fix.files.length > 0
        ? h("div", { class: "block" }, h("p", { text: `It changes ${plural(state.fix.files.length, "file")} so far (nothing is kept until you accept it):` }), pathList(state.fix.files.map((file) => file.path)))
        : h("p", { class: "muted", text: "No file is changed yet." }),
      h("div", { class: "row" }, button("Open the fix", () => shell.open("fix"), "primary")));
  }
  if (item.decision === "ignored") {
    return h("section", { class: "decide" }, h("div", { class: "row" },
      button("Un-ignore", () => { void decide(shell, item, "unignore"); }, "", busy)));
  }
  if (!failing(item)) return null;
  const note = h("input", {
    id: `note-${item.id}`, attrs: { type: "text", maxlength: "1000", placeholder: "A note for the record (optional)", "aria-label": `Note for ${item.id}` },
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
      button("Ignore", () => { void decide(shell, item, "ignore"); }, "", busy)),
    h("p", { class: "muted", text: "Approve sends this one failure to Claude Code, which changes the app (never a test); you see the change before anything is kept. Decline changes nothing and shows the case again next check. Ignore accepts it as it is until you un-ignore it." }),
    state.fix !== null ? h("p", { class: "muted", text: `A fix for ${state.fix.caseId} is open: one fix at a time.` }) : null,
    !claude.found || !claude.signedIn ? h("p", { class: "reason blocked", text: `Approve needs Claude Code: ${claude.problem || "it is not ready."}` }) : null);
}
