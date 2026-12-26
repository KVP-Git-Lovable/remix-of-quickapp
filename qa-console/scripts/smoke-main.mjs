// Main script of the walk-through (scripts/smoke.mjs starts Electron with it).
// It opens the built console on a throwaway data folder, opens every screen,
// saves a picture of each and writes down what the window showed. It presses
// nothing that starts a check, a fix or a push.
import { app } from "electron";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
// A plain import: the console must be prepared before Electron is ready.
import { prepareApp, startConsole } from "../dist/src/main/bootstrap.js";

const root = resolve(import.meta.dirname, "..");
const outDir = join(root, "smoke-output");

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
// A walk-through that hangs ends by itself.
setTimeout(() => { console.error("The walk-through took too long and was stopped."); app.exit(2); }, 120_000).unref();

// Not awaited here: Electron reports "ready" only after this file has finished
// loading, so waiting for the console at the top level would wait for ever.
async function walkThrough() {
  try {
    const dataFolder = process.env.QAC_SMOKE_DATA || mkdtempSync(join(tmpdir(), "qa-console-smoke-"));
    const projectFolder = process.env.QAC_PROJECT || resolve(root, "..");
    const started = await startConsole({ dataFolder, projectFolder });
    const window = started.window();
    if (window.webContents.isLoading()) await new Promise((done) => window.webContents.once("did-finish-load", done));
    await wait(1500);
    // TestSprite's account and Claude Code are asked in the background (both free): give them a moment.
    for (let tries = 0; tries < 40; tries += 1) {
      const known = await window.webContents.executeJavaScript("window.qac.getSnapshot().then((s) => s.tools.claude.version !== '' || s.tools.claude.problem !== '')");
      if (known) break;
      await wait(500);
    }
    mkdirSync(outDir, { recursive: true });

    const report = { dataFolder, projectFolder, screens: [] };
    const labels = await window.webContents.executeJavaScript("[...document.querySelectorAll('#tabs .tab .tab-label')].map((label) => label.textContent)");
    for (const [index, label] of labels.entries()) {
      await window.webContents.executeJavaScript(`document.querySelectorAll('#tabs .tab')[${index}].click()`);
      await wait(600);
      if (label === "Cases") {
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
      const sample = {
        ...real,
        check: {
          id: "check-sample", startedAt: new Date().toISOString(), finishedAt: null, state: "asking", head: real.project.head,
          steps: [
            { key: "free", title: "Free checks: type check, lint, build and unit tests", state: "ok", summary: "All four passed.", items: ["Type check", "Lint", "Build", "Unit tests"].map((name) => ({ name, ok: true, detail: "" })), lines: [] },
            { key: "readonly", title: "Read-only copy of the development code", state: "ok", summary: "Built, served on this PC and confirmed as a read-only test session.", items: [], lines: [] },
            { key: "existing", title: "Existing cases", state: "asking", summary: "", items: [], lines: [] },
            { key: "feature", title: "Cases for the new feature", state: "waiting", summary: "", items: [], lines: [] },
            { key: "pages", title: "Pages the change affects", state: "waiting", summary: "", items: [], lines: [] },
          ],
          question: {
            kind: "run_existing", title: "Run the existing cases?", text: "26 cases are waiting. TestSprite runs them three at a time against the read-only copy, and every case costs credits.",
            areas: [{ name: "Sign-in", cases: 4, selected: true }, { name: "Orders", cases: 6, selected: true }],
            options: [{ id: "run", label: "Run the ticked areas", primary: true }, { id: "skip", label: "Skip this run" }, { id: "stop", label: "Stop the check", danger: true }],
          },
          pages: null, summary: "",
        },
        fix: {
          caseId: "TC000", title: "A made-up case for this picture", round: 2, maxRounds: 5, state: "review",
          stage: "TC000 passes with this change. TestSprite credits used by this fix: 2 (125.8 left).",
          explanation: "The list was read before the sign-in had finished, so it stayed empty.\nIt now waits for the session. Changed: src/pages/Sample.tsx.",
          files: [{ path: "src/pages/Sample.tsx", kind: "changed",
            before: Array.from({ length: 14 }, (_, i) => i === 6 ? "  const rows = load();" : `  // line ${i + 1}`).join("\n"),
            after: Array.from({ length: 14 }, (_, i) => i === 6 ? "  const session = useSession();\n  const rows = session ? load() : [];" : `  // line ${i + 1}`).join("\n") }],
          results: [{ caseId: "TC000", title: "A made-up case for this picture", status: "passed", reason: "" }, { caseId: "TC001", title: "Another made-up case", status: "failed", reason: "The total was not shown." }],
          problem: "", canRetry: true, lines: [],
          question: { kind: "fix_review", title: "Accept this fix, try again, or discard it?", text: "Accept makes one commit \"Fix TC000: ...\" with exactly the file below.", textLabel: "A note for the next try, or why you discard (optional)",
            options: [{ id: "accept", label: "Accept", primary: true }, { id: "retry", label: "Try again" }, { id: "discard", label: "Discard", danger: true }] },
        },
      };
      started.controller.dispose();
      window.webContents.send("qac:snapshot", sample);
      await wait(400);
      report.samples = [];
      for (const label of ["Check", "Fix", "Cases"]) {
        const at = labels.indexOf(label);
        if (at < 0) continue;
        await window.webContents.executeJavaScript(`document.querySelectorAll('#tabs .tab')[${at}].click()`);
        await wait(500);
        if (label === "Cases") {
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
        const file = join(outDir, `sample-${label.toLowerCase()}.png`);
        writeFileSync(file, (await window.webContents.capturePage()).toPNG());
        report.samples.push({ label, file, text: await window.webContents.executeJavaScript("document.getElementById('main').innerText.slice(0, 1200)") });
      }
    }
    report.snapshot = await window.webContents.executeJavaScript(`window.qac.getSnapshot().then((s) => ({
      project: s.project, cases: s.cases.length, statuses: s.cases.reduce((m, c) => (m[c.status] = (m[c.status] || 0) + 1, m), {}),
      tools: s.tools, records: s.records.count, gate: s.gate, planProblem: s.planProblem }))`);
    writeFileSync(join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Walk-through done: ${report.screens.length} screens, ${report.snapshot.cases} cases. Pictures in ${outDir}`);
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
