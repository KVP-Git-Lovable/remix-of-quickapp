// A practice run: `npm run practice` in qa-console/.
//
// Opens the console on a throwaway copy of the project in which three tests fail
// on purpose, so that Approve, Decline, Ignore and "Test is wrong" can be tried
// without a real failure. The copy has a "server" of its own (a folder next to
// it) and a record of its own: nothing done in it reaches the project folder,
// GitHub or the real record, also not the final Approve.
//
//   npm run practice               opens the practice copy (makes it first when there is none)
//   npm run practice -- --fresh    throws the copy and its record away and makes them anew
//   npm run practice -- --remove   throws them away
//   npm run practice -- --no-open  makes the copy without opening the console
import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_SETTINGS } from "../src/core/settings.ts";

const root = resolve(import.meta.dirname, "..");
const project = resolve(root, "..");
const base = process.env.QAC_PRACTICE_DIR?.trim() || join(homedir(), "QuickApp QA Console practice");
const server = join(base, "server.git");
const work = join(base, "work");
const data = join(base, "records");
const link = join(work, "node_modules");
const main = DEFAULT_SETTINGS.mainBranch;
const BRANCH = "practice/try-the-buttons";

/** The faults that are planted, each with the test that fails for it and the button it is meant for. */
const FAULTS = [
  {
    file: "src/pages/MyRetailers.tsx", from: "Could not load your retailers", to: "Your retailers are taking a while", every: true,
    test: "My Retailers: a failed load says so", button: "Approve", what: "a fault in the app (the message after a failed load is wrong)",
  },
  {
    file: "e2e/beat.spec.ts", from: '{ name: "Create New Beat" }', to: '{ name: "Create Beat Now" }', every: false,
    test: "the first beat test", button: "Test is wrong", what: "a fault in the test (it looks for a button under a name the app does not use)",
  },
  {
    file: "e2e/beat.spec.ts", from: '{ name: "Create New Beat" }', to: '{ name: "Add A New Beat" }', every: false,
    test: "the second beat test", button: "Decline or Ignore", what: "a second test with the same kind of fault",
  },
];

const say = (line) => console.log(line);
const git = (folder, ...args) => execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function stop(message) {
  console.error(`\nThe practice run did not start: ${message}`);
  process.exit(1);
}

/** The copy's node_modules is a link to the project's: it is taken away first, so that removing the copy never reaches into the project. */
function removeAll() {
  if (!existsSync(base)) return;
  let linked = false;
  try { lstatSync(link); linked = true; } catch { /* no link */ }
  if (linked) rmdirSync(link);
  try { lstatSync(link); stop(`the link ${link} could not be removed. Remove it by hand (rmdir), then try again.`); } catch { /* gone */ }
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

function make() {
  if (!existsSync(join(project, ".git"))) stop(`${project} is not the project folder under git.`);
  if (!existsSync(join(project, "node_modules"))) stop(`${project} has no node_modules. Run "npm install" in the project folder first.`);
  try { git(project, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${main}`); }
  catch { stop(`the project has no copy of the main branch ${main} (origin/${main}). Run "git fetch" in the project folder first.`); }
  const from = git(project, "rev-parse", "--abbrev-ref", "HEAD");
  const head = git(project, "rev-parse", "HEAD");

  say(`Making the practice copy in ${base} ...`);
  mkdirSync(base, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--bare", server]);
  // The practice "server" gets the commit that is checked out, from the project folder; the project is only read.
  // Its main branch stands at the last commit of the real main branch that the checked-out commit holds. With the real
  // main branch itself, commits it got since would keep the practice final Approve locked until a merge.
  const start = git(project, "merge-base", head, `refs/remotes/origin/${main}`);
  git(server, "fetch", "--quiet", project, `+${head}:refs/heads/${BRANCH}`);
  git(server, "update-ref", `refs/heads/${main}`, start);
  execFileSync("git", ["clone", "--quiet", "--branch", BRANCH, server, work], { stdio: ["ignore", "ignore", "pipe"] });
  const origin = git(work, "remote", "get-url", "origin");
  if (resolve(origin) !== resolve(server)) stop(`the copy's server is ${origin}, not the practice folder.`);
  for (const key of ["user.name", "user.email"]) {
    let value = "";
    try { value = git(project, "config", key); } catch { /* not set */ }
    git(work, "config", key, value || (key === "user.name" ? "Practice" : "practice@example.invalid"));
  }
  symlinkSync(join(project, "node_modules"), link, "junction");

  const planted = [];
  for (const fault of FAULTS) {
    const file = join(work, fault.file);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (!text.includes(fault.from)) { say(`  Not planted (the code has changed): ${fault.file}, "${fault.from}"`); continue; }
    writeFileSync(file, fault.every ? text.split(fault.from).join(fault.to) : text.replace(fault.from, fault.to));
    planted.push(fault);
  }
  if (planted.length === 0) stop("none of the practice faults fits the code any more. Change FAULTS in qa-console/scripts/practice.mjs.");
  // A plain message: Claude Code and the healer read the commit, and must judge the code, not a hint.
  git(work, "commit", "--quiet", "-am", "Wording on the retailer list and in the beat tests");
  git(work, "push", "--quiet", "origin", BRANCH);
  mkdirSync(data, { recursive: true });
  writeFileSync(join(base, "READ ME.txt"), [
    "This folder is the practice copy of the QuickApp QA Console (npm run practice in qa-console).",
    "Nothing in it reaches the project folder, GitHub or the real record. It can be deleted with",
    "\"npm run practice -- --remove\" (not by hand: work\\node_modules is a link to the project's).",
    "",
  ].join("\r\n"));
  say(`  from ${from} at ${head.slice(0, 7)}, with ${planted.length} planted ${planted.length === 1 ? "fault" : "faults"}:`);
  for (const fault of planted) say(`  - ${fault.test}: ${fault.what}. Meant for: ${fault.button}.`);
}

const args = new Set(process.argv.slice(2));
if (args.has("--remove")) {
  removeAll();
  say(`The practice copy is removed (${base}).`);
  process.exit(0);
}
if (args.has("--fresh")) removeAll();
if (!existsSync(join(work, ".git"))) {
  removeAll();
  make();
} else {
  say(`The practice copy in ${base} is used as it is ("npm run practice -- --fresh" makes it anew).`);
}
if (args.has("--no-open")) process.exit(0);

say("");
say("Opening the console on the practice copy. In it:");
say("  1. Check screen: press Run check (about 12 minutes; say Continue when the lint step asks).");
say("  2. Test cases screen: the failed tests have Approve, Decline, Ignore and Test is wrong.");
say("Approve and Test is wrong use Claude Code, as in the real console. The final Approve pushes to the practice folder only.");
const electron = createRequire(import.meta.url)("electron");
const child = spawn(electron, [".", `--user-data-dir=${join(base, "app-data")}`], {
  cwd: root, stdio: "inherit",
  env: { ...process.env, QAC_DATA_DIR: data, QAC_PROJECT: work, QAC_PRACTICE: "1" },
});
child.on("exit", (code) => process.exit(code ?? 0));
