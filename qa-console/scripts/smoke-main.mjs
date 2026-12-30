// Main script of the walk-through (scripts/smoke.mjs starts Electron with it).
// It opens the built console on a throwaway data folder, opens every screen,
// saves a picture of each and writes down what the window showed. It presses
// nothing that starts a check, a fix or a push.
import { app } from "electron";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
// A plain import: the console must be prepared before Electron is ready.
import { prepareApp, startConsole } from "../dist/src/main/bootstrap.js";
import { testId } from "../dist/src/core/playwright.js";
import { readTests } from "../dist/src/core/testsource.js";

const root = resolve(import.meta.dirname, "..");
const outDir = join(root, "smoke-output");

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
// A walk-through that hangs ends by itself.
setTimeout(() => { console.error("The walk-through took too long and was stopped."); app.exit(2); }, 180_000).unref();

/**
 * For the walk-through of the final Approve only: the throwaway project has no Playwright,
 * so its tests are read from its files. Nothing can be run with it.
 */
function listOnly(repo) {
  const tests = [];
  const visit = (folder) => {
    for (const name of readdirSync(join(repo, folder)).sort()) {
      const path = `${folder}/${name}`;
      if (statSync(join(repo, path)).isDirectory()) visit(path);
      else if (name.endsWith(".spec.ts")) {
        for (const block of readTests(readFileSync(join(repo, path), "utf8")).tests) {
          const group = block.groups.join(" › ");
          if (block.title) tests.push({ id: testId(path, group, block.title), file: path, line: block.line, title: block.title, group });
        }
      }
    }
  };
  visit("e2e");
  const never = "The walk-through runs no test.";
  return {
    state: async () => ({ found: true, version: "walk-through", problem: "" }),
    list: async () => ({ ok: true, problem: "", tests }),
    run: async () => ({ ok: false, problem: never, results: [], seconds: 0 }),
    showTrace: async () => ({ ok: false, message: never }),
    stop: async () => {},
  };
}

// Not awaited here: Electron reports "ready" only after this file has finished
// loading, so waiting for the console at the top level would wait for ever.
async function walkThrough() {
  try {
    const dataFolder = process.env.QAC_SMOKE_DATA || mkdtempSync(join(tmpdir(), "qa-console-smoke-"));
    const projectFolder = process.env.QAC_PROJECT || resolve(root, "..");
    const started = await startConsole({ dataFolder, projectFolder, standIns: process.env.QAC_SMOKE_PUSH ? { playwright: listOnly } : undefined });
    const window = started.window();
    if (window.webContents.isLoading()) await new Promise((done) => window.webContents.once("did-finish-load", done));
    await wait(1500);
    // Playwright lists the tests and Docker and Claude Code are asked in the background (all free): give them a moment.
    for (let tries = 0; tries < 120; tries += 1) {
      const known = await window.webContents.executeJavaScript("window.qac.getSnapshot().then((s) => (s.tools.claude.version !== '' || s.tools.claude.problem !== '') && (s.cases.length > 0 || s.planProblem !== '' || !s.project.ok))");
      if (known) break;
      await wait(500);
    }
    mkdirSync(outDir, { recursive: true });

    const report = { dataFolder, projectFolder, screens: [] };
    const labels = await window.webContents.executeJavaScript("[...document.querySelectorAll('#tabs .tab .tab-label')].map((label) => label.textContent)");
    for (const [index, label] of labels.entries()) {
      await window.webContents.executeJavaScript(`document.querySelectorAll('#tabs .tab')[${index}].click()`);
      await wait(600);
      if (label === "Test cases") {
        writeFileSync(join(outDir, "01-cases-list.png"), (await window.webContents.capturePage()).toPNG());
        await window.webContents.executeJavaScript("document.querySelector('.table tbody tr')?.click()");
        await wait(300);
      }
      const image = await window.webContents.capturePage();
      const file = join(outDir, `${String(index + 1).padStart(2, "0")}-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png`);
      writeFileSync(file, image.toPNG());
      const text = await window.webContents.executeJavaScript("document.getElementById('main').innerText.slice(0, 1500)");
      report.screens.push({ label, file, text });
    }
    report.header = await window.webContents.executeJavaScript("document.getElementById('top').innerText");

    if (process.env.QAC_SMOKE_PUSH) {
      // The final Approve, pressed for real, on the throwaway project scripts/smoke-push.mjs made:
      // its "server" is a folder next to it, so nothing here can reach a real repository.
      const shot = async (name) => writeFileSync(join(outDir, name), (await window.webContents.capturePage()).toPNG());
      const js = (code) => window.webContents.executeJavaScript(code);
      const until = async (code, what) => {
        for (let tries = 0; tries < 120; tries += 1) {
          if (await js(code)) return;
          await wait(250);
        }
        throw new Error(`The walk-through waited in vain for: ${what}`);
      };
      await js(`document.querySelectorAll('#tabs .tab')[${labels.indexOf("Final Approve")}].click()`);
      await wait(600);
      await shot("push-1-ready.png");
      report.push = { ready: await js("document.getElementById('main').innerText.slice(0, 900)") };
      await js("[...document.querySelectorAll('#main .btn')].find((button) => button.textContent.startsWith('Approve: push to')).click()");
      await until("document.querySelector('#dialog-root .dialog') !== null", "the confirmation");
      await wait(300);
      await shot("push-2-confirm.png");
      report.push.confirm = await js("document.getElementById('dialog-root').innerText");
      await js("document.querySelector('#dialog-root .btn.primary').click()");
      await until("document.querySelector('#dialog-root .dialog') === null && document.getElementById('top').innerText.includes('Pushed')", "the push to finish");
      await wait(500);
      await shot("push-3-done.png");
      report.push.done = await js("document.getElementById('top').innerText + '\\n' + document.getElementById('main').innerText.slice(0, 500)");
    } else {
      // Screens that only exist in the middle of a check or a fix are drawn from a
      // made-up state, sent to the window the way the console sends its own. Nothing
      // is started and nothing is written: it only shows that the window can draw them.
      const real = started.controller.getSnapshot();
      const lines = (changed) => Array.from({ length: 14 }, (_, i) => i === 6 ? changed : `  // line ${i + 1}`).join("\n");
      const sample = {
        ...real,
        // One made-up failure, so the picture of a test shows what is kept of a failed run.
        cases: real.cases.map((item, index) => index !== 0 ? item : {
          ...item, status: "failed", current: true, lastRunAt: new Date().toISOString(), seconds: 18.6,
          reason: "Error: expect(locator).toBeVisible() failed\n\nLocator: getByText('A made-up text')\nExpected: visible\nTimeout: 15000ms",
          evidence: { screenshots: [], video: "", trace: true, steps: [
            { text: "Navigate /auth", failed: false }, { text: "Fill \"(hidden)\" getByPlaceholder(/password/i)", failed: false },
            { text: "Click getByRole('button', { name: 'Sign in' })", failed: false }, { text: "Expect \"toBeVisible\" getByText('A made-up text')", failed: true },
          ] },
        }),
        check: {
          id: "check-sample", startedAt: new Date().toISOString(), finishedAt: null, state: "asking", head: real.project.head,
          steps: [
            { key: "free", title: "Free checks: type check, lint, build and unit tests", state: "ok", summary: "All four passed.", items: ["Type check", "Lint", "Build", "Unit tests"].map((name) => ({ name, ok: true, detail: "" })), lines: [] },
            { key: "stack", title: "Local test database and test copy of the app", state: "ok", summary: "The database runs on this PC, the test copy was built, and every safeguard holds.", items: [
              { name: "The test database is on this PC", ok: true, detail: "http://127.0.0.1:54321" }, { name: "The test copy does not know the live backend", ok: true, detail: "No built file names the live backend." },
              { name: "Requests that leave this PC are stopped", ok: true, detail: "e2e/fixtures.ts stops every request that is not to 127.0.0.1 or localhost, for every test." },
            ], lines: [] },
            { key: "existing", title: "Existing tests", state: "ok", summary: "23 passed, 0 failed, 0 could not run (2 min 36 s).", items: [], lines: [] },
            { key: "feature", title: "Tests for the new feature", state: "asking", summary: "", items: [], lines: ["Playwright's planner wrote the plan in 3 min 10 s."] },
            { key: "pages", title: "Pages the change affects", state: "waiting", summary: "", items: [], lines: [] },
          ],
          question: {
            kind: "plan", title: "Which of these should become tests?", text: "Playwright's planner wrote this plan for \"payments\" in 3 min 10 s. Only the items you tick are written as tests; each new test then runs three times.",
            items: [
              { id: "s1-1", title: "A cash payment is collected", selected: true, lines: ["1. Open the pending payments", "   Expects: The retailer is listed", "2. Collect the amount in cash", "   Expects: The payment is saved once"] },
              { id: "s1-2", title: "An amount above the balance is refused", selected: true, lines: ["1. Type an amount above the balance", "   Expects: A message says why it is refused"] },
              { id: "s1-3", title: "A made-up third item", selected: false, lines: ["1. A step", "   Expects: A result"] },
            ],
            textLabel: "What the planner should do differently (for \"Plan again\")",
            options: [{ id: "approve", label: "Write tests for the ticked items", primary: true }, { id: "replan", label: "Plan again" }, { id: "skip", label: "No new tests now" }, { id: "stop", label: "Stop the check", danger: true }],
          },
          pages: null, first: [], summary: "",
        },
        fix: {
          mode: "repair", caseId: real.cases[0]?.id ?? "pw-000000000000", title: "A made-up test for this picture", round: 2, maxRounds: 5, state: "review",
          stage: "The repaired test passed 3 of 3 runs.",
          explanation: "The button is found by its role now; its text had changed.\nWhat the test expects is unchanged.",
          files: [{ path: "e2e/sample.spec.ts", kind: "changed",
            before: lines("  await page.getByText(\"Collect\").click();"), after: lines("  await page.getByRole(\"button\", { name: \"Collect payment\" }).click();") }],
          results: [
            { caseId: "pw-000000000000", title: "A made-up test for this picture", status: "passed", reason: "", runs: "3 of 3 runs passed" },
            { caseId: "pw-000000000001", title: "Another made-up test", status: "failed", reason: "The total was not shown.", runs: "" },
          ],
          problem: "", canRetry: true, lines: [],
          question: { kind: "fix_review", title: "Accept this repair, try again, or discard it?", text: "Accept makes one commit \"Repair test: ...\" with exactly the file below.", textLabel: "A note for the next try, or why you discard (optional)",
            options: [{ id: "accept", label: "Accept", primary: true }, { id: "retry", label: "Try again" }, { id: "discard", label: "Discard", danger: true }] },
        },
      };
      started.controller.dispose();
      window.webContents.send("qac:snapshot", sample);
      await wait(400);
      report.samples = [];
      for (const label of ["Check", "Fix", "Test cases"]) {
        const at = labels.indexOf(label);
        if (at < 0) continue;
        await window.webContents.executeJavaScript(`document.querySelectorAll('#tabs .tab')[${at}].click()`);
        await wait(500);
        if (label === "Test cases") {
          await window.webContents.executeJavaScript("document.querySelector('[data-count=failed]')?.click()");
          await wait(300);
          await window.webContents.executeJavaScript("document.querySelector('.table tbody tr')?.click()");
          await wait(300);
          writeFileSync(join(outDir, "sample-cases-detail.png"), (await window.webContents.capturePage()).toPNG());
          // Each tick draws the list again, so the boxes are looked up one at a time.
          for (const at of [0, 1, 2]) await window.webContents.executeJavaScript(`document.querySelectorAll('.table tbody .c-tick input')[${at}]?.click()`);
          await window.webContents.executeJavaScript("document.querySelector('.fix-files')?.scrollIntoView({ block: 'start' })");
          await wait(300);
        }
        const file = join(outDir, `sample-${label.toLowerCase().replace(/[^a-z]+/g, "-")}.png`);
        writeFileSync(file, (await window.webContents.capturePage()).toPNG());
        report.samples.push({ label, file, text: await window.webContents.executeJavaScript("document.getElementById('main').innerText.slice(0, 1200)") });
      }
    }
    report.snapshot = await window.webContents.executeJavaScript(`window.qac.getSnapshot().then((s) => ({
      project: s.project, cases: s.cases.length, statuses: s.cases.reduce((m, c) => (m[c.status] = (m[c.status] || 0) + 1, m), {}),
      tools: s.tools, records: s.records.count, gate: s.gate, planProblem: s.planProblem }))`);
    writeFileSync(join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Walk-through done: ${report.screens.length} screens, ${report.snapshot.cases} tests. Pictures in ${outDir}`);
    await started.controller.shutDown();
    app.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.stack : String(error));
    app.exit(1);
  }
}

if (!prepareApp()) {
  console.error("Another copy of the console is running: close it first.");
  app.exit(1);
} else {
  void walkThrough();
}
