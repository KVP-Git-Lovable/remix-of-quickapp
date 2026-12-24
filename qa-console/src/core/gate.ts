// The rule of the final Approve, in one place.
//
// The push to the main branch unlocks only when ONE check that ran to its end
//   - checked exactly the commit that would be pushed (so it came after the last fix),
//   - ran every case that is not ignored,
//   - and each of those cases passed, or failed and was declined by the user.
// Declined cases do not block, but they are listed and must be confirmed.
// A failure nobody decided on blocks. So does anything that makes the pushed
// code differ from the checked code.
import type { Memory } from "./records.ts";
import type { CaseView, GateView, ProjectView } from "../shared/ipc.ts";

export interface GateInput {
  project: ProjectView;
  cases: readonly CaseView[];
  memory: Memory;
  checkRunning: boolean;
  /** The case a fix is open for ("" when none). */
  fixOpenFor: string;
}

function listed(ids: string[]): string {
  return ids.length <= 8 ? ids.join(", ") : `${ids.slice(0, 8).join(", ")} and ${ids.length - 8} more`;
}

export function computeGate(input: GateInput): GateView {
  const { project, cases, memory } = input;
  const blockers: string[] = [];
  const ignored = cases.filter((item) => item.decision === "ignored").map((item) => ({ id: item.id, title: item.title }));
  const wanted = cases.filter((item) => item.decision !== "ignored");
  const declined: { id: string; title: string }[] = [];
  let passed = 0;

  if (!project.ok) blockers.push(project.problem || "The project folder is not ready.");
  if (input.checkRunning) blockers.push("A check is running.");
  if (input.fixOpenFor) blockers.push(`A fix for ${input.fixOpenFor} is open: accept or discard it first.`);
  if (project.ok) {
    if (project.uncommitted.length > 0) {
      blockers.push(`Files of the app are changed but not committed (${listed(project.uncommitted)}). What is pushed is the last commit, so the check must be of committed code.`);
    }
    if (project.ahead === 0) blockers.push(`There is nothing to push: ${project.mainBranch} already has every commit of ${project.devBranch}.`);
    if ((project.behind ?? 0) > 0) {
      blockers.push(`${project.mainBranch} has ${project.behind} ${project.behind === 1 ? "commit" : "commits"} that ${project.devBranch} lacks. Bring them into ${project.devBranch} first, then run a full check: the console never overwrites the main branch.`);
    }
  }

  const last = memory.lastFinished;
  if (cases.length === 0) {
    blockers.push("There are no test cases, so nothing was checked.");
  } else if (wanted.length === 0) {
    blockers.push("Every case is ignored, so nothing was checked.");
  } else if (!last) {
    blockers.push("No check has run to its end yet.");
  } else if (project.ok && last.head !== project.head) {
    blockers.push(memory.lastFixAt && memory.lastFixAt > last.at
      ? "A fix was accepted after the last check. Run a full check of the code as it is now."
      : "The newest commit has not been checked. Run a full check of the code as it is now.");
  } else {
    if (!last.full) blockers.push("The last check did not run every case (an area was left out, the run was skipped, or files were not committed). Run a full check.");
    const missing: string[] = [];
    const undecided: string[] = [];
    for (const item of wanted) {
      const result = memory.results.get(item.id);
      if (!result || result.checkId !== last.id || result.head !== project.head || result.uncommitted) {
        missing.push(item.id);
      } else if (result.status === "passed") {
        passed += 1;
      } else if (memory.declined.has(item.id)) {
        declined.push({ id: item.id, title: item.title });
      } else {
        undecided.push(item.id);
      }
    }
    if (missing.length > 0 && last.full) blockers.push(`${missing.length === 1 ? "One case has" : `${missing.length} cases have`} no result from the last check: ${listed(missing)}. Run a full check.`);
    if (undecided.length > 0) {
      blockers.push(`${undecided.length === 1 ? "One case" : `${undecided.length} cases`} did not pass and ${undecided.length === 1 ? "waits" : "wait"} for your decision (Approve, Decline or Ignore): ${listed(undecided)}.`);
    }
  }
  return { open: blockers.length === 0, blockers, declined, ignored, passed, total: cases.length };
}
