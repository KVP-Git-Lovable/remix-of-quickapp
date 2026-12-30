// Brings the QA set-up to another project folder (the main QuickApp project).
//
//   npm run handover -- "C:\path\to\the\main\project"            only looks and reports
//   npm run handover -- "C:\path\to\the\main\project" --copy     also copies what is missing
//
// It copies files that git tracks here and that the other folder does not have yet.
// It never overwrites a file, never deletes, never commits and never pushes: what it did
// shows as new files in the other project, for a person to read and commit there.
// What cannot be copied because it belongs to one project (its database structure, lines
// in package.json, vite.config.ts and .gitignore) is listed at the end; HANDOVER.md has
// the details.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const copy = args.includes("--copy");
const wanted = args.find((arg) => !arg.startsWith("--"));

function stop(message) {
  console.error(message);
  process.exit(1);
}

if (!wanted) stop("Name the other project's folder: npm run handover -- \"C:\\path\\to\\project\" [--copy]");
const target = resolve(wanted);
if (!existsSync(target) || !statSync(target).isDirectory()) stop(`${target} is not a folder.`);
if (realpathSync(target) === realpathSync(here)) stop("That is this project itself.");
if (!existsSync(join(target, "package.json"))) stop(`${target} has no package.json, so it is not a project folder.`);
if (!existsSync(join(target, ".git"))) stop(`${target} is not a git repository. Copying into it could not be undone with git, so nothing is done.`);

// What moves as it is. Everything else belongs to one project and is listed below instead.
const PARTS = [
  ["The console", "qa-console"],
  ["The browser tests and their helpers", "e2e"],
  ["The practice database: scripts and invented records", "supabase/tests/e2e"],
];
// Tests for the Tally connector: only for a project that has the connector.
const TALLY = ["e2e/tally-connector.spec.ts"];
// Plans and generated tests belong to the project they were written for.
const LEFT = (file) => file.startsWith("e2e/plans/") || file.startsWith("e2e/generated/");

const tracked = (folder) => execFileSync("git", ["ls-files", "-z", "--", folder], { cwd: here, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  .split("\0").filter(Boolean);
const hasTally = existsSync(join(target, "tally-agent")) || existsSync(join(target, "supabase/functions/tally-agent-poll"));

let copied = 0;
let same = 0;
const differs = [];
const missing = [];
const skipped = [];
for (const [label, folder] of PARTS) {
  const files = tracked(folder).filter((file) => !LEFT(file));
  let lacks = 0;
  for (const file of files) {
    if (TALLY.includes(file) && !hasTally) { skipped.push(file); continue; }
    const to = join(target, file);
    if (existsSync(to)) {
      if (readFileSync(to).equals(readFileSync(join(here, file)))) same += 1; else differs.push(file);
      continue;
    }
    lacks += 1;
    missing.push(file);
    if (copy) {
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(here, file), to);
      copied += 1;
    }
  }
  console.log(`${label} (${folder}/): ${files.length} files, ${lacks} not in the other project${copy ? ", now copied" : ""}.`);
}

console.log("");
console.log(copy ? `Copied ${copied} files. Nothing was overwritten, committed or pushed.` : `${missing.length} files would be copied. Nothing was changed: add --copy to copy them.`);
if (same > 0) console.log(`${same} files are there already and are the same.`);
if (differs.length > 0) {
  console.log(`${differs.length} files are there already and differ. They were left as they are; compare them by hand:`);
  for (const file of differs.slice(0, 40)) console.log(`  ${file}`);
  if (differs.length > 40) console.log(`  ... and ${differs.length - 40} more`);
}
if (skipped.length > 0) console.log(`Left out, because the other project has no Tally connector: ${skipped.join(", ")}.`);

// What a person adds by hand, read from the other project as it is now.
const read = (file) => { try { return readFileSync(join(target, file), "utf8"); } catch { return ""; } };
let scripts = {};
let deps = {};
try {
  const pkg = JSON.parse(read("package.json"));
  scripts = pkg.scripts ?? {};
  deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
} catch { /* reported as missing below */ }
const ours = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const byHand = [];
for (const name of ["typecheck", "lint", "build", "test", "e2e:start", "e2e:build", "e2e", "e2e:stop"]) {
  if (typeof scripts[name] !== "string") byHand.push(`package.json, "scripts": add  "${name}": ${JSON.stringify(ours.scripts?.[name] ?? "")}`);
}
if (typeof deps["@playwright/test"] !== "string") byHand.push(`package.json: add @playwright/test (here: ${ours.devDependencies?.["@playwright/test"] ?? "see this project"}) with npm install -D @playwright/test, then npx playwright install chromium`);
if (typeof deps.supabase !== "string") byHand.push(`package.json: add the supabase command line tool (here: ${ours.devDependencies?.supabase ?? "see this project"}) with npm install -D supabase`);
const vite = read("vite.config.ts");
if (!(/["']e2e["']/.test(vite) && /live backend/i.test(vite))) byHand.push("vite.config.ts: add the build for tests (mode e2e). Copy the block from this project's vite.config.ts and check that the two lines it replaces in src/integrations/supabase/client.ts are the same there.");
const ignore = read(".gitignore");
for (const line of ["supabase/tests/e2e/.auth/", "dist-e2e/", "supabase/tests/e2e/stack/supabase/functions/", "test-results/"]) {
  if (!ignore.split(/\r?\n/).some((have) => have.trim() === line || have.trim() === line.replace(/\/$/, ""))) byHand.push(`.gitignore: add the line  ${line}`);
}
if (!existsSync(join(target, "supabase/tests/qa/structure-files.sh"))) byHand.push("supabase/tests/qa/: the practice database is built from the other project's OWN database structure, without records (a schema-only dump), and its own list of later migrations (structure-files.sh). Neither can be copied from here. See HANDOVER.md, \"The database structure\".");

console.log("");
if (byHand.length === 0) {
  console.log("Nothing is left to add by hand, as far as files can tell. Open the console on that folder and look at \"Whole app\", \"Is this project ready?\".");
} else {
  console.log(`${byHand.length} things are left to do by hand in the other project:`);
  for (const [index, line] of byHand.entries()) console.log(`  ${index + 1}. ${line}`);
}
