// At the final Approve the user chooses which accepted fixes go to the main
// branch: one that is left out is undone by a new commit, and can be put back.
// The "server" is a bare git repository in a throwaway folder.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ConsoleController } from "../src/main/controller.ts";
import type { Question } from "../src/shared/ipc.ts";
import { validateFixChoice } from "../src/shared/validate.ts";
import { idOf, rig, until } from "./fakes.ts";
import { git, makeRepository, remove, write } from "./helpers.ts";

const none = { text: "", short: "", picked: [] as string[] };
const CART_TEST = "an empty cart cannot be ordered";
const CART = "src/pages/Cart.tsx";
const FIXED = "export default function Cart() { return 'Your cart is empty'; }\n";

async function fullCheck(controller: ConsoleController) {
  assert.equal((await controller.runCheck()).ok, true);
  let answered: Question | null = null;
  for (;;) {
    const next = await until(() => {
      const check = controller.getSnapshot().check;
      if (!check) return null;
      if (check.question && check.question !== answered) return check.question;
      return check.finishedAt !== null && !controller.checkActive ? "done" as const : null;
    }, "the check's next question or its end");
    if (next === "done") return;
    answered = next;
    if (next.kind === "feature") await controller.answerCheck({ option: "skip", ...none });
    else throw new Error(`Unexpected question: ${next.kind}`);
  }
}

/** A project with one commit of its own and one fix accepted in the console, as the real Approve makes it. */
async function withAcceptedFix() {
  const made = makeRepository();
  write(made.work, "src/lib/money.ts", "export const money = 2;\n");
  git(made.work, "commit", "--quiet", "-am", "Show money with two decimals");
  const all = rig(join(made.root, "data"), made.work);
  const { controller, claude } = all;
  assert.equal((await controller.saveSettings({ mainBranch: "main" })).ok, true);
  await controller.refresh(false);
  const caseId = idOf(all, CART_TEST);
  const before = readFileSync(join(made.work, CART), "utf8");
  controller.store.append({ type: "check_started", checkId: "check-x", text: "A check started.", data: {} });
  controller.store.append({ type: "case_result", checkId: "check-x", caseId, text: "It failed.", data: { status: "failed", reason: "Empty.", head: controller.project.head, uncommitted: false } });
  controller.store.append({ type: "check_finished", checkId: "check-x", text: "The check finished.", data: { head: controller.project.head, covers: [controller.project.head], full: false } });
  controller.readCases();
  claude.onChange = () => { writeFileSync(join(made.work, CART), FIXED); return { ok: true, text: "Shows the empty message.", problem: "" }; };
  assert.equal((await controller.decide({ caseId, decision: "approve", note: "" })).ok, true);
  await until(() => controller.getSnapshot().fix?.question?.kind === "fix_review", "the review of the fix");
  await controller.answerFix({ option: "accept", ...none });
  await until(() => controller.getSnapshot().fix === null && !controller.fixActive, "the end of the fix");
  await controller.refresh(false);
  const fix = git(made.work, "rev-parse", "HEAD");
  return { ...made, ...all, caseId, before, fix, head: () => git(made.work, "rev-parse", "HEAD"), cart: () => readFileSync(join(made.work, CART), "utf8") };
}

const serverMain = (remote: string) => git(remote, "rev-parse", "refs/heads/main");
const subjects = (work: string) => git(work, "log", "--format=%s", "origin/main..HEAD").split("\n");

test("an accepted fix goes with the push unless it is left out; leaving it out is a new commit and asks for a new check", async () => {
  const { root, work, remote, controller, before, fix, head, cart } = await withAcceptedFix();
  try {
    const server = serverMain(remote);
    let fixes = controller.getSnapshot().fixes;
    assert.deepEqual(fixes.map((entry) => [entry.commit, entry.mode, entry.title, entry.state, entry.undoneBy, entry.files]), [[fix, "fix", CART_TEST, "in", "", [CART]]]);

    await fullCheck(controller);
    assert.equal(controller.getSnapshot().gate.open, true);
    assert.deepEqual((await controller.previewPush()).fixes.map((entry) => entry.state), ["in"]);

    assert.deepEqual(await controller.chooseFix({ commit: fix, choice: "leave_out" }), { ok: true });
    assert.deepEqual(subjects(work), [`Leave out fix: ${CART_TEST}`, `Fix: ${CART_TEST}`, "Show money with two decimals"]);
    assert.equal(cart(), before, "the app is as it was before the fix");
    assert.equal(git(work, "status", "--porcelain"), "", "nothing is left uncommitted");
    assert.equal(git(work, "rev-parse", "HEAD~1"), fix, "the fix itself stays in the history: nothing is rewritten");
    fixes = controller.getSnapshot().fixes;
    assert.deepEqual(fixes.map((entry) => [entry.commit, entry.state, entry.undoneBy]), [[fix, "out", head()]]);
    const left = controller.store.search({ types: ["fix_left_out"] })[0];
    assert.match(left.text, /The fix for "an empty cart cannot be ordered" \(commit [0-9a-f]{8}\) was left out of the push by you: commit [0-9a-f]{8} undoes it\./);

    // The code changed, so the check from before no longer opens the push.
    assert.deepEqual(controller.getSnapshot().gate.blockers, ["The newest commit has not been checked. Run a full check of the code as it is now."]);
    assert.equal((await controller.previewPush()).ok, false);
    assert.equal((await controller.confirmPush({ head: head(), confirmDeclined: true })).ok, false);
    assert.equal(serverMain(remote), server, "choosing pushes nothing");
    assert.equal((await controller.chooseFix({ commit: fix, choice: "leave_out" })).ok, false, "it cannot be left out twice");

    await fullCheck(controller);
    const preview = await controller.previewPush();
    assert.equal(preview.ok, true, preview.problem);
    assert.deepEqual(preview.fixes.map((entry) => [entry.title, entry.state]), [[CART_TEST, "out"]]);
    assert.equal((await controller.confirmPush({ head: preview.head, confirmDeclined: false })).ok, true);
    assert.equal(serverMain(remote), head());
    assert.equal(git(remote, "show", `refs/heads/main:${CART}`), before.trimEnd(), "the main branch has the code without the fix");
    const pushed = controller.store.search({ types: ["push"] })[0];
    assert.deepEqual((pushed.data as { leftOut: string[] }).leftOut, [CART_TEST]);
    assert.deepEqual(controller.getSnapshot().fixes, [], "what is pushed no longer waits for a choice");
    controller.dispose();
  } finally {
    remove(root);
  }
});

test("a fix that was left out can be put back, again as a new commit", async () => {
  const { root, work, controller, fix, head, cart } = await withAcceptedFix();
  try {
    assert.equal((await controller.chooseFix({ commit: fix, choice: "put_back" })).ok, false, "only a fix that is left out can be put back");
    assert.equal((await controller.chooseFix({ commit: fix, choice: "leave_out" })).ok, true);
    const undo = head();
    assert.deepEqual(await controller.chooseFix({ commit: fix, choice: "put_back" }), { ok: true });
    assert.deepEqual(subjects(work).slice(0, 3), [`Put back fix: ${CART_TEST}`, `Leave out fix: ${CART_TEST}`, `Fix: ${CART_TEST}`]);
    assert.equal(cart(), FIXED, "the fix is in the code again");
    assert.equal(git(work, "rev-parse", "HEAD~1"), undo);
    assert.deepEqual(controller.getSnapshot().fixes.map((entry) => [entry.commit, entry.state, entry.undoneBy]), [[fix, "in", ""]]);
    assert.equal(controller.store.search({ types: ["fix_put_back"] }).length, 1);
    // And out again: the newest undoing commit is the one that counts.
    assert.equal((await controller.chooseFix({ commit: fix, choice: "leave_out" })).ok, true);
    assert.deepEqual(controller.getSnapshot().fixes.map((entry) => [entry.state, entry.undoneBy]), [["out", head()]]);
    controller.dispose();
  } finally {
    remove(root);
  }
});

test("a fix later changes build on is not taken out, and the folder is left as it was", async () => {
  const { root, work, controller, fix, head } = await withAcceptedFix();
  try {
    write(work, CART, FIXED.replace("Your cart is empty", "Your cart is still empty"));
    git(work, "commit", "--quiet", "-am", "Other words for the empty cart");
    await controller.refresh(false);
    const at = head();
    const refused = await controller.chooseFix({ commit: fix, choice: "leave_out" });
    assert.deepEqual(refused, { ok: false, message: "Nothing was changed. Later changes build on the same lines, so git cannot take this change out on its own." });
    assert.equal(head(), at);
    assert.equal(git(work, "status", "--porcelain"), "", "no half-done undo is left behind");
    assert.deepEqual(controller.getSnapshot().fixes.map((entry) => entry.state), ["in"]);

    // Files that are changed but not committed stop it too.
    write(work, "src/lib/money.ts", "export const money = 3;\n");
    await controller.refresh(false);
    const unsaved = await controller.chooseFix({ commit: fix, choice: "leave_out" });
    assert.equal(unsaved.ok, false);
    assert.match(unsaved.ok ? "" : unsaved.message, /changed but not committed \(src\/lib\/money\.ts\)/);
    assert.equal(head(), at);
    assert.equal((await controller.chooseFix({ commit: "0".repeat(40), choice: "leave_out" })).ok, false, "a commit that is not an accepted fix is refused");
    controller.dispose();
  } finally {
    remove(root);
  }
});

test("a choice from the window is read strictly", () => {
  const commit = "a".repeat(40);
  assert.deepEqual(validateFixChoice({ commit, choice: "leave_out" }), { ok: true, value: { commit, choice: "leave_out" } });
  assert.equal(validateFixChoice({ commit, choice: "put_back" }).ok, true);
  assert.equal(validateFixChoice({ commit, choice: "delete" }).ok, false);
  assert.equal(validateFixChoice({ commit: "HEAD~1", choice: "leave_out" }).ok, false);
  assert.equal(validateFixChoice({ commit: "--force", choice: "leave_out" }).ok, false);
  assert.equal(validateFixChoice(null).ok, false);
});
