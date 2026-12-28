// Walk-through of the final Approve: `npm run smoke:push` in qa-console/.
//
// Makes a throwaway project under git with a throwaway "server" (a folder next
// to it) and a record in which one full check passed, starts the built console
// on it, presses the final Approve and its confirmation in the real window, and
// then looks at the "server": its main branch must be at the checked commit.
// Nothing here knows the real project or a real server.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { testId } from "../src/core/playwright.ts";
import { git, makeRepository, remove, SPECS, write } from "../test/helpers.ts";

const root = resolve(import.meta.dirname, "..");
const made = makeRepository();
let status = 1;
try {
  write(made.work, "src/lib/money.ts", "export const money = 2;\n");
  git(made.work, "commit", "--quiet", "-am", "Show money with two decimals");
  const head = git(made.work, "rev-parse", "HEAD");
  const before = git(made.remote, "rev-parse", "refs/heads/main");

  const data = join(made.root, "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "settings.json"), JSON.stringify({ projectFolder: made.work, mainBranch: "main", devBranch: "", remote: "origin", backupFolder: "" }));
  const at = new Date().toISOString();
  // The tests of the throwaway project, named the way the console names them.
  const tests = Object.entries(SPECS).map(([file, code]) => {
    const group = /test\.describe\("([^"]+)"/.exec(code)?.[1] ?? "";
    const title = /\btest\("([^"]+)"/.exec(code)[1];
    return { id: testId(file, group, title), title };
  });
  const lines = [
    { type: "check_started", checkId: "check-walk", text: "A check started.", data: { head } },
    ...tests.map((item) => ({ type: "case_result", checkId: "check-walk", caseId: item.id, text: `"${item.title}" passed.`, data: { status: "passed", reason: "", seconds: 1, head, uncommitted: false } })),
    { type: "check_finished", checkId: "check-walk", text: "The check finished.", data: { head, covers: [head], full: true } },
  ].map((record, index) => JSON.stringify({ seq: index + 1, at, ...record }));
  writeFileSync(join(data, "records.jsonl"), `${lines.join("\n")}\n`);

  const electron = createRequire(import.meta.url)("electron");
  const env = { ...process.env, QAC_SMOKE_DATA: data, QAC_PROJECT: made.work, QAC_SMOKE_PUSH: "1" };
  const result = spawnSync(electron, [join(root, "scripts", "smoke-main.mjs")], { stdio: "inherit", cwd: root, env });
  const after = git(made.remote, "rev-parse", "refs/heads/main");
  const pushes = readFileSync(join(data, "records.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((record) => record.type === "push");
  console.log(`The server's main branch was at ${before.slice(0, 8)}, the checked commit is ${head.slice(0, 8)}, and after the final Approve it is at ${after.slice(0, 8)}.`);
  console.log(pushes.length === 1 ? `The record says: ${pushes[0].text}` : `The record has ${pushes.length} push lines.`);
  status = result.status === 0 && after === head && pushes.length === 1 && pushes[0].data.ok === true ? 0 : 1;
  console.log(status === 0 ? "Final Approve walk-through: passed." : "Final Approve walk-through: FAILED.");
} finally {
  remove(made.root);
}
process.exit(status);
