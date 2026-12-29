// Writes a short Markdown report of a Playwright run (its JSON results) for
// the summary of a GitHub job, so the result of every browser test shows on
// the pull request's checks page.
//
//   node scripts/qa/e2e-summary.mjs test-results/e2e-results.json [title] >> "$GITHUB_STEP_SUMMARY"
import { existsSync, readFileSync } from "node:fs";

const file = process.argv[2] ?? "test-results/e2e-results.json";
const title = process.argv[3] ?? "Browser tests";
if (!existsSync(file)) {
  console.log(`### ${title}\n\nNo results file: the tests did not run.`);
  process.exit(0);
}
const report = JSON.parse(readFileSync(file, "utf8"));
const rows = [];
const walk = (suite, path) => {
  for (const spec of suite.specs ?? []) {
    const results = spec.tests?.flatMap((t) => t.results ?? []) ?? [];
    const last = results[results.length - 1];
    const status = spec.ok ? (results.length > 1 ? "passed after a retry" : "passed") : (last?.status ?? "failed");
    const seconds = ((last?.duration ?? 0) / 1000).toFixed(1);
    const error = spec.ok ? "" : (last?.error?.message ?? "").replace(/\u001b\[[0-9;]*m/g, "").split("\n")[0].slice(0, 160);
    rows.push({ file: path || suite.title, title: spec.title, status, seconds, error });
  }
  for (const child of suite.suites ?? []) walk(child, path || suite.file || suite.title);
};
for (const suite of report.suites ?? []) walk(suite, suite.file ?? "");

const failed = rows.filter((r) => !r.status.startsWith("passed"));
const cell = (text) => String(text).replace(/\|/g, "\\|");
console.log(`### ${title}: ${rows.length - failed.length} of ${rows.length} passed`);
console.log("");
console.log("Real saves, in a throwaway local backend on the runner. Screenshots, video and a step-by-step trace of a failed test are in the artifact `playwright-report`.");
console.log("");
console.log("| Result | Test | File | Seconds |");
console.log("|---|---|---|---|");
for (const r of rows) {
  const mark = r.status.startsWith("passed") ? "✅" : "❌";
  console.log(`| ${mark} ${cell(r.status)} | ${cell(r.title)}${r.error ? `<br>${cell(r.error)}` : ""} | ${cell(r.file)} | ${r.seconds} |`);
}
