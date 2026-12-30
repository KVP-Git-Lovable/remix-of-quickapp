// The tests for the pages a change touches run first in a check: which files
// that is, how the wanted tests are handed to Playwright, and what a check
// does when an order would say nothing.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Runner, RunSpec } from "../src/core/exec.ts";
import { filesFirst, type Affected } from "../src/core/pages.ts";
import { Playwright, testListLines, type PwTest } from "../src/core/playwright.ts";
import { answer, checkEnded, question, rig } from "./fakes.ts";
import { git, makeRepository, remove, tempDir, write } from "./helpers.ts";

const touches = (pages: string[], wholeApp: string[] = []): Affected =>
  ({ wholeApp, pages: pages.map((path) => ({ path, component: "Page", because: ["src/lib/money.ts"] })), other: [] });

const TESTS = [
  { file: "e2e/auth.spec.ts", pages: ["/auth"] },
  { file: "e2e/beats.spec.ts", pages: ["/my-beats"] },
  { file: "e2e/beats.spec.ts", pages: [] },
  { file: "e2e/cart.spec.ts", pages: ["/cart"] },
];

test("the files that run first are those with a test for a page the change touches", () => {
  assert.deepEqual([...filesFirst(touches(["/cart"]), TESTS)], ["e2e/cart.spec.ts"]);
  // A file is taken whole, also when only one of its tests opens the page.
  assert.deepEqual([...filesFirst(touches(["/my-beats", "/beat/:id"]), TESTS)], ["e2e/beats.spec.ts"]);
  // No order where it would say nothing.
  assert.equal(filesFirst(touches(["/cart"], ["src/index.css"]), TESTS).size, 0, "a file every page uses: the whole app is touched");
  assert.equal(filesFirst(touches(["/orders"]), TESTS).size, 0, "no test opens the touched page");
  assert.equal(filesFirst(touches([]), TESTS).size, 0, "nothing of a page changed");
  assert.equal(filesFirst(touches(["/auth", "/my-beats", "/cart"]), TESTS).size, 0, "every file has such a test");
});

const pw = (file: string, group: string, title: string, line = 5): PwTest => ({ id: `pw-${line}`, file, line, title, group });

test("the wanted tests are written as a list Playwright reads from a file", () => {
  const tests = [
    pw("e2e/beat.spec.ts", "beats", "a beat is listed"),
    pw("e2e/beat.spec.ts", "beats", "a beat needs a name", 9),
    pw("e2e/generated/payments/cash.spec.ts", "Payments \u203A cash", "A cash payment is collected"),
    pw("e2e/seed.spec.ts", "", "a signed-in sales rep > home"),
  ];
  assert.deepEqual(testListLines(tests, ["e2e/beat.spec.ts"]), [
    "beat.spec.ts",
    "generated/payments/cash.spec.ts \u203A Payments \u203A cash \u203A A cash payment is collected",
    "seed.spec.ts \u203A a signed-in sales rep > home",
  ], "a whole file is named once; a single test by its file, its groups and its title");
  // A name the list cannot hold: the caller then names the tests by file and line.
  assert.equal(testListLines([pw("e2e/a.spec.ts", "", "one \u203A two")]), null);
  assert.equal(testListLines([pw("e2e/a.spec.ts", "", " padded")]), null);
  assert.equal(testListLines([pw("e2e/a.spec.ts", "", "two\nlines")]), null);
  assert.equal(testListLines([pw("e2e/a>b.spec.ts", "", "fine")]), null);
  assert.equal(testListLines([pw("tests/a.spec.ts", "", "outside the folder of the tests")]), null);
});

test("a run of chosen tests hands Playwright the list as a file, never the titles on the command line", async () => {
  const root = tempDir();
  try {
    const seen: { args: string[]; list: string }[] = [];
    const runner: Runner = async (spec: RunSpec) => {
      const at = spec.args.indexOf("--test-list");
      seen.push({ args: [...spec.args], list: at >= 0 ? readFileSync(spec.args[at + 1], "utf8") : "" });
      return { code: 1, out: "", timedOut: false };
    };
    const playwright = new Playwright({ repo: join(root, "work"), runner, dataFolder: join(root, "data"), secrets: () => [] });
    const tests = [pw("e2e/beat.spec.ts", "beats", "a beat is listed"), pw("e2e/cart.spec.ts", "cart", "an empty cart cannot be ordered", 7)];

    await playwright.run({ runId: "check-1-first", tests, wholeFiles: ["e2e/beat.spec.ts"] }, () => {});
    assert.equal(seen[0].list, "beat.spec.ts\ncart.spec.ts \u203A cart \u203A an empty cart cannot be ordered\n");
    assert.ok(!seen[0].args.join(" ").includes("cannot be ordered"), "no title is part of the command");
    const file = seen[0].args[seen[0].args.indexOf("--test-list") + 1];
    assert.ok(file.startsWith(join(root, "data")), "the list is in the console's own folder, not in the project");
    assert.equal(existsSync(file), false, "and is removed after the run");

    // A title the list cannot hold: every test of that run is named by file and line, as before.
    await playwright.run({ runId: "check-1-rest", tests: [pw("e2e/a.spec.ts", "", "one \u203A two", 12)] }, () => {});
    assert.deepEqual(seen[1].args.slice(-1), ["a.spec.ts:12"]);
    assert.ok(!seen[1].args.includes("--test-list"));

    // Every test: nothing is named at all.
    await playwright.run({ runId: "check-1-all", tests: null }, () => {});
    assert.ok(!seen[2].args.includes("--test-list") && !seen[2].args.some((arg) => arg.includes(".spec.ts")));
  } finally {
    remove(root);
  }
});

test("a check runs every test in one go when the change gives no order", async () => {
  const made = makeRepository();
  try {
    // A file every page uses: the whole app is touched, so no test comes before another.
    write(made.work, "src/index.css", "body{margin:0}\n");
    git(made.work, "commit", "--quiet", "-am", "Change the look of every page");
    const { controller, playwright } = rig(join(made.root, "data"), made.work);
    assert.equal((await controller.saveSettings({ mainBranch: "main" })).ok, true);
    await controller.runCheck();
    await question(controller, "feature");
    await controller.answerCheck(answer("skip"));
    const check = await checkEnded(controller);
    assert.deepEqual(playwright.runs.map((run) => run.titles), [null], "one run of every test");
    assert.deepEqual(check.first, []);
    assert.doesNotMatch(check.steps[2].summary, /Run first/);
    assert.equal(controller.store.memory().lastFinished!.full, true);
    controller.dispose();
  } finally {
    remove(made.root);
  }
});
