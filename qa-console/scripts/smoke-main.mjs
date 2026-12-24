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
    const labels = await window.webContents.executeJavaScript("[...document.querySelectorAll('#tabs .tab')].map((tab) => tab.firstChild.textContent)");
    for (const [index, label] of labels.entries()) {
      await window.webContents.executeJavaScript(`document.querySelectorAll('#tabs .tab')[${index}].click()`);
      await wait(600);
      if (label === "Cases") {
        await window.webContents.executeJavaScript("document.querySelector('.case-head')?.click()");
        await wait(300);
      }
      const image = await window.webContents.capturePage();
      const file = join(outDir, `${String(index + 1).padStart(2, "0")}-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png`);
      writeFileSync(file, image.toPNG());
      const text = await window.webContents.executeJavaScript("document.getElementById('main').innerText.slice(0, 1500)");
      report.screens.push({ label, file, text });
    }
    report.header = await window.webContents.executeJavaScript("document.getElementById('top').innerText");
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
