// The final Approve: when it unlocks, what it shows, and what it pushes.
// The "server" is a bare git repository in a throwaway folder; nothing here
// can reach a real one.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ConsoleController } from "../src/main/controller.ts";
import type { Question } from "../src/shared/ipc.ts";
import { idOf, rig, until } from "./fakes.ts";
import { git, makeRepository, remove, write } from "./helpers.ts";

const none = { text: "", short: "", picked: [] as string[] };
const BEAT = "a beat is listed";
const CART_TEST = "an empty cart cannot be ordered";

/** A project whose main branch has a workflow file, and whose development branch removes it and changes the app. */
async function start() {
  const made = makeRepository();
  git(made.work, "checkout", "--quiet", "main");
  write(made.work, ".github/workflows/qa.yml", "on: push\n");
  write(made.work, "supabase/functions/hello/index.ts", "export const hello = 1;\n");
  git(made.work, "add", "-A");
  git(made.work, "commit", "--quiet", "-m", "Workflow and a function");
  git(made.work, "push", "--quiet", "origin", "main");
  git(made.work, "checkout", "--quiet", "dev");
  git(made.work, "merge", "--quiet", "--ff-only", "main");
  git(made.work, "rm", "--quiet", ".github/workflows/qa.yml");
  write(made.work, "src/lib/money.ts", "export const money = 2;\n");
  write(made.work, "supabase/functions/hello/index.ts", "export const hello = 2;\n");
  git(made.work, "add", "-A");
  git(made.work, "commit", "--quiet", "-m", "Show money with two decimals");
  const data = join(made.root, "data");
  const all = rig(data, made.work);
  assert.equal((await all.controller.saveSettings({ mainBranch: "main" })).ok, true);
  return { ...made, ...all, data, id: (title: string) => idOf(all, title) };
}

/** Runs a check to its end, describing no feature. `broken` is what to answer when Playwright could not run the tests. */
async function fullCheck(controller: ConsoleController, broken = "retry") {
  assert.equal((await controller.runCheck()).ok, true);
  let answered: Question | null = null;
  for (;;) {
    const next = await until(() => {
      const check = controller.getSnapshot().check;
      if (!check) return null;
      if (check.question && check.question !== answered) return check.question;
      return check.finishedAt !== null && !controller.checkActive ? "done" as const : null;
    }, "the check's next question or its end");
    if (next === "done") return controller.getSnapshot().check!;
    answered = next;
    if (next.kind === "run_failed") await controller.answerCheck({ option: broken, ...none });
    else if (next.kind === "feature") await controller.answerCheck({ option: "skip", ...none });
    else if (next.kind === "uncommitted") await controller.answerCheck({ option: "continue", ...none });
    else throw new Error(`Unexpected question: ${next.kind}`);
  }
}

const serverMain = (remote: string) => git(remote, "rev-parse", "refs/heads/main");

test("the push unlocks after one full check of the commit, shows exactly what goes, and is a plain push", async () => {
  const { root, work, remote, controller, saved, id } = await start();
  try {
    const before = serverMain(remote);
    const head = git(work, "rev-parse", "HEAD");
    let gate = controller.getSnapshot().gate;
    assert.deepEqual([gate.open, gate.blockers], [false, ["No check has run to its end yet."]]);
    const refused = await controller.previewPush();
    assert.deepEqual([refused.ok, refused.problem], [false, "No check has run to its end yet."]);
    assert.equal((await controller.confirmPush({ head, confirmDeclined: true })).ok, false);
    assert.equal(serverMain(remote), before, "nothing is pushed while the rule is not met");

    await fullCheck(controller);
    gate = controller.getSnapshot().gate;
    assert.deepEqual(gate, { open: true, blockers: [], declined: [], ignored: [], passed: 4, total: 4 });

    const preview = await controller.previewPush();
    assert.equal(preview.ok, true, preview.problem);
    assert.deepEqual([preview.from, preview.to, preview.head], ["dev (this PC)", "main on origin", head]);
    assert.deepEqual(preview.commits.map((commit) => commit.subject), ["Show money with two decimals"]);
    assert.match(preview.stat, /src\/lib\/money\.ts/);
    assert.match(preview.stat, /3 files changed/);
    assert.equal(serverMain(remote), before, "a check, however it ends, pushes nothing");
    assert.match(preview.consequences[0], new RegExp(`Branch main on origin moves from ${before.slice(0, 8)} to ${head.slice(0, 8)}\\. It is a plain push`));
    assert.match(preview.consequences[1], /this code has no workflow files, so the push starts no GitHub Actions run\. It removes the 1 that main has now \(qa\.yml\)/);
    assert.match(preview.consequences[2], /deploys every function in supabase\/functions to the live project\. This push changes 1 file there \(supabase\/functions\/hello\/index\.ts\)/);
    assert.match(preview.consequences[3], /holds no migration or database file/);
    assert.equal(serverMain(remote), before, "looking at what would be pushed pushes nothing");

    assert.equal((await controller.confirmPush({ head: before, confirmDeclined: false })).ok, false, "the commit must be the one that was shown");
    assert.equal(serverMain(remote), before);
    assert.deepEqual(await controller.confirmPush({ head, confirmDeclined: false }), { ok: true });
    assert.equal(serverMain(remote), head, "the server's main branch is at the checked commit");
    assert.equal(git(remote, "rev-list", "--count", `${before}..refs/heads/main`), "1");

    const record = controller.store.search({ types: ["push"] })[0];
    assert.match(record.text, /1 commit was pushed to main \(now at [0-9a-f]{8}\)\. 4 tests passed\./);
    assert.deepEqual([record.data!.ok, record.data!.head, record.data!.from, record.data!.branch], [true, head, before, "main"]);
    assert.deepEqual(controller.store.memory().lastPush!.head, head);
    gate = controller.getSnapshot().gate;
    assert.equal(gate.open, false);
    assert.match(gate.blockers[0], /There is nothing to push: main already has every commit of dev\./);
    assert.equal(controller.getSnapshot().needsCheck, "");

    // The record can be saved as a spreadsheet file or as JSON, whole or for a search.
    const csv = await controller.exportRecords({ format: "csv", text: "", types: ["push"], caseId: "" });
    assert.equal(csv.ok, true);
    assert.match(saved[0].name, /^qa-console-records-\d{4}-\d{2}-\d{2}\.csv$/);
    assert.equal(saved[0].content.trim().split("\r\n").length, 2, "the heading and the one push");
    assert.equal((await controller.exportRecords({ format: "json", text: "", types: [], caseId: id(BEAT) })).ok, true);
    const json = JSON.parse(saved[1].content) as { caseId: string; type: string }[];
    assert.ok(json.length > 0 && json.every((entry) => entry.caseId === id(BEAT)));
    assert.equal((await controller.exportRecords({ format: "json", text: "no such words anywhere", types: [], caseId: "" })).ok, false);
    controller.dispose();
  } finally {
    remove(root);
  }
});

test("a failure nobody decided on blocks; a declined one is listed and must be confirmed; an ignored one is left out", async () => {
  const { root, work, remote, controller, playwright, id } = await start();
  try {
    const before = serverMain(remote);
    const head = git(work, "rev-parse", "HEAD");
    playwright.outcomes.set(BEAT, { status: "failed", reason: "The beat was not listed." });
    playwright.outcomes.set(CART_TEST, { status: "blocked", reason: "The test copy did not answer." });
    await fullCheck(controller);
    let gate = controller.getSnapshot().gate;
    assert.equal(gate.open, false);
    assert.deepEqual(gate.blockers, [`2 tests did not pass and wait for your decision (Approve, Decline, Ignore or Test is wrong): "${BEAT}", "${CART_TEST}".`]);

    await controller.decide({ caseId: id(BEAT), decision: "decline", note: "known, fixed next week" });
    gate = controller.getSnapshot().gate;
    assert.deepEqual(gate.blockers, [`One test did not pass and waits for your decision (Approve, Decline, Ignore or Test is wrong): "${CART_TEST}".`]);
    await controller.decide({ caseId: id(CART_TEST), decision: "ignore", note: "test data" });
    gate = controller.getSnapshot().gate;
    assert.deepEqual(gate, {
      open: true, blockers: [], declined: [{ id: id(BEAT), title: BEAT }],
      ignored: [{ id: id(CART_TEST), title: CART_TEST }], passed: 2, total: 4,
    });

    const preview = await controller.previewPush();
    assert.deepEqual(preview.declined, [{ id: id(BEAT), title: BEAT }]);
    const unconfirmed = await controller.confirmPush({ head, confirmDeclined: false });
    assert.deepEqual(unconfirmed, { ok: false, message: "Nothing was pushed: confirm the 1 declined test first." });
    assert.equal(serverMain(remote), before);
    assert.equal((await controller.confirmPush({ head, confirmDeclined: true })).ok, true);
    assert.equal(serverMain(remote), head);
    const record = controller.store.search({ types: ["push"] })[0];
    assert.match(record.text, /2 tests passed, 1 declined \("a beat is listed"\), 1 ignored\./);
    assert.deepEqual([record.data!.declined, record.data!.ignored], [[BEAT], [CART_TEST]]);
    controller.dispose();
  } finally {
    remove(root);
  }
});

test("a check that did not run the tests, files that are not committed, or a fix after the check keep the push locked", async () => {
  const { root, work, remote, controller, claude, playwright, id } = await start();
  try {
    const before = serverMain(remote);
    playwright.failNext = "Playwright ended with code 1 and gave no results.";
    await fullCheck(controller, "skip");
    assert.deepEqual(controller.getSnapshot().gate.blockers, ["The last check did not run every test (the run was skipped or broke off, or files were not committed). Run a full check."]);

    await fullCheck(controller);
    assert.equal(controller.getSnapshot().gate.open, true);

    // A file of the app changes without a commit: what would be pushed is no longer what was checked.
    writeFileSync(join(work, "src/lib/money.ts"), "export const money = 3;\n");
    await controller.refresh(false);
    assert.match(controller.getSnapshot().gate.blockers[0], /Files of the app or its tests are changed but not committed \(src\/lib\/money\.ts\)/);
    assert.equal((await controller.confirmPush({ head: git(work, "rev-parse", "HEAD"), confirmDeclined: true })).ok, false);
    // A check of the uncommitted files does not count either.
    await fullCheck(controller);
    assert.equal(controller.getSnapshot().gate.open, false);
    git(work, "checkout", "--quiet", "--", "src/lib/money.ts");
    await controller.refresh(false);

    // A fix is accepted: the results from before it no longer count.
    controller.store.append({ type: "check_started", checkId: "check-x", text: "A check started.", data: {} });
    controller.store.append({ type: "case_result", checkId: "check-x", caseId: id(CART_TEST), text: "It failed.", data: { status: "failed", reason: "Empty.", head: controller.project.head, uncommitted: false } });
    controller.store.append({ type: "check_finished", checkId: "check-x", text: "The check finished.", data: { head: controller.project.head, covers: [controller.project.head], full: false } });
    controller.readCases();
    claude.onChange = () => { writeFileSync(join(work, "src/pages/Cart.tsx"), "export default function Cart() { return 'Your cart is empty'; }\n"); return { ok: true, text: "Shows the empty message.", problem: "" }; };
    assert.equal((await controller.decide({ caseId: id(CART_TEST), decision: "approve", note: "" })).ok, true);
    assert.match(controller.getSnapshot().gate.blockers.join(" "), /A fix or a repair for "an empty cart cannot be ordered" is open: accept or discard it first\./);
    await until(() => controller.getSnapshot().fix?.question?.kind === "fix_review", "the review of the fix");
    assert.equal((await controller.previewPush()).ok, false);
    await controller.answerFix({ option: "accept", ...none });
    await until(() => controller.getSnapshot().fix === null && !controller.fixActive, "the end of the fix");
    assert.deepEqual(controller.getSnapshot().gate.blockers, ["A fix, a repaired test or a new test was accepted after the last check. Run a full check of the code as it is now."]);
    assert.equal((await controller.confirmPush({ head: git(work, "rev-parse", "HEAD"), confirmDeclined: true })).ok, false);
    assert.equal(serverMain(remote), before, "nothing was pushed in all of this");

    // One full check after the last fix opens it, and both commits go.
    await fullCheck(controller);
    assert.equal(controller.getSnapshot().gate.open, true);
    const preview = await controller.previewPush();
    assert.deepEqual(preview.commits.map((commit) => commit.subject), ["Fix: an empty cart cannot be ordered", "Show money with two decimals"]);
    assert.equal((await controller.confirmPush({ head: preview.head, confirmDeclined: false })).ok, true);
    assert.equal(serverMain(remote), git(work, "rev-parse", "HEAD"));
    controller.dispose();
  } finally {
    remove(root);
  }
});

test("the main branch is never overwritten: when it moved on the server, nothing is pushed", async () => {
  const { root, work, remote, controller } = await start();
  try {
    await fullCheck(controller);
    const preview = await controller.previewPush();
    assert.equal(preview.ok, true);

    // Someone else pushes to main between the preview and the confirmation.
    const other = join(root, "other");
    git(root, "clone", "--quiet", "--branch", "main", remote, other);
    write(other, "README.md", "A change from elsewhere.\n");
    git(other, "add", "-A");
    git(other, "commit", "--quiet", "-m", "From elsewhere");
    git(other, "push", "--quiet", "origin", "main");
    const moved = serverMain(remote);

    const refused = await controller.confirmPush({ head: preview.head, confirmDeclined: false });
    assert.equal(refused.ok, false);
    assert.match((refused as { message: string }).message, /Nothing was pushed\. main has 1 commit that dev lacks\. Bring them into dev first, then run a full check/);
    assert.equal(serverMain(remote), moved, "the other person's commit is still the newest on the server");
    assert.equal(controller.store.search({ types: ["push"] }).length, 0);
    assert.equal(controller.getSnapshot().project.behind, 1);

    // After bringing main in, the merge is a new commit: it needs its own full check.
    git(work, "merge", "--quiet", "--no-edit", "origin/main");
    await controller.refresh(true);
    assert.deepEqual(controller.getSnapshot().gate.blockers, ["The newest commit has not been checked. Run a full check of the code as it is now."]);
    await fullCheck(controller);
    const again = await controller.previewPush();
    assert.equal(again.ok, true, again.problem);
    assert.equal((await controller.confirmPush({ head: again.head, confirmDeclined: false })).ok, true);
    assert.equal(serverMain(remote), git(work, "rev-parse", "HEAD"));
    assert.equal(git(remote, "merge-base", "--is-ancestor", moved, "refs/heads/main") === "", true, "the other commit is part of main's history");
    controller.dispose();
  } finally {
    remove(root);
  }
});

test("when the server cannot be asked, nothing is pushed, and the folder on the main branch is never used", async () => {
  const { root, work, remote, controller } = await start();
  try {
    await fullCheck(controller);
    const head = git(work, "rev-parse", "HEAD");
    const before = serverMain(remote);
    git(work, "remote", "set-url", "origin", join(root, "nowhere.git"));
    const preview = await controller.previewPush();
    assert.equal(preview.ok, false);
    assert.match(preview.problem, /The server copy could not be asked .* Nothing is pushed without knowing what the server has\./);
    assert.deepEqual(await controller.confirmPush({ head, confirmDeclined: true }), { ok: false, message: "The server copy could not be asked, so nothing was pushed." });
    git(work, "remote", "set-url", "origin", remote);
    assert.equal(serverMain(remote), before);

    // On the main branch itself the console does nothing at all.
    git(work, "checkout", "--quiet", "main");
    await controller.refresh(true);
    assert.match(controller.getSnapshot().gate.blockers[0], /The project folder is on the main branch \(main\)/);
    assert.equal((await controller.runCheck()).ok, false);
    assert.equal((await controller.confirmPush({ head: git(work, "rev-parse", "HEAD"), confirmDeclined: true })).ok, false);
    controller.dispose();
    rmSync(join(root, "data"), { recursive: true, force: true });
  } finally {
    remove(root);
  }
});
