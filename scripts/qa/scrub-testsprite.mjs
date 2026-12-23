// Makes the test files TestSprite writes into testsprite_tests/ fit for this
// public repository, and tells whether they are:
//
//   - TestSprite writes the test sign-in into every file as plain text. Here it
//     is replaced by QA_TEST_EMAIL and QA_TEST_PASSWORD, read when the test runs.
//   - The app's address becomes QA_BASE_URL (default http://localhost:8080).
//   - Every test first checks the marks of a read-only test session, before
//     anything is typed (src/lib/readOnlySession/banner.ts).
//
//   npm run scrub:tests            after every TestSprite run, before a commit
//   npm run scrub:tests -- --check changes nothing; exit code 1 if a file is not clean
//
// The sign-in to look for is read from testsprite_tests/tmp/config.json, which
// TestSprite keeps on this PC only (git ignores it). It is never printed.
// Without that file the script cannot know the sign-in: it then checks only
// what it can see (the marks check, the address) and says so.
//
// It does not know customer names: read a new test file before committing it.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MARK = "# Read-only test session: stop before anything is typed if its marks are missing";
const CHECK = [
  `        ${MARK}`,
  '        await expect(page).to_have_title(re.compile(r"^\\[Read-only test\\]"), timeout=15000)',
  '        await expect(page.locator("#read-only-session-banner")).to_contain_text("Read-only test session", timeout=15000)',
].join("\n");
const ADDRESS_LINE =
  'BASE_URL = os.environ.get("QA_BASE_URL", "http://localhost:8080").rstrip("/")';
const LOCAL_ADDRESS = /"http:\/\/localhost:8080([^"]*)"/g;

/**
 * One test file, cleaned. `secrets` is a list of [variable name, value].
 * Returns the new text, what was changed, and what is still wrong with it.
 */
export function scrub(text, secrets = []) {
  const changes = [];
  const problems = [];
  let next = text;

  for (const [variable, value] of secrets) {
    if (!value) continue;
    for (const quote of ['"', "'"]) {
      const literal = quote + value + quote;
      const count = next.split(literal).length - 1;
      if (count > 0) {
        next = next.split(literal).join(`os.environ["${variable}"]`);
        changes.push(`${variable} x${count}`);
      }
    }
  }

  // The app's address, everywhere but on the line that holds its default.
  let addresses = 0;
  next = next
    .split("\n")
    .map((line) =>
      line.startsWith("BASE_URL = ")
        ? line
        : line.replace(LOCAL_ADDRESS, (_all, path) => {
            addresses += 1;
            return path ? `BASE_URL + "${path}"` : "BASE_URL";
          }),
    )
    .join("\n");
  if (addresses > 0) changes.push(`address x${addresses}`);

  if (!next.includes(MARK)) {
    // TestSprite opens the app first, then waits for the page: the check goes right after.
    const opened = next.match(/( +)await page\.goto\([^\n]*\n\1try:\n[^\n]*\n\1except Exception:\n\1 {4}pass\n/);
    if (opened) {
      next = next.replace(opened[0], `${opened[0]}${CHECK}\n`);
      changes.push("check added");
    }
  }

  if (/os\.environ|BASE_URL/.test(next) && !/^import os$/m.test(next)) {
    next = next.replace(/^import asyncio$/m, "import asyncio\nimport os");
  }
  if (/BASE_URL/.test(next) && !/^BASE_URL = /m.test(next)) {
    next = next.replace(
      /^(from playwright\.async_api import expect)$/m,
      `$1\n\n# The read-only test session of the app (npm run preview:readonly)\n${ADDRESS_LINE}`,
    );
  }

  if (!next.includes(MARK)) problems.push("no check of the read-only marks");
  if (secrets.some(([, value]) => value && next.includes(value))) problems.push("the sign-in is still in the file");
  const stray = next.split("\n").some((line) => !line.startsWith("BASE_URL = ") && /https?:\/\/localhost:8080/.test(line) && !line.trimStart().startsWith("#"));
  if (stray) problems.push("the app's address is written out");
  if (/BASE_URL/.test(next) && !/^BASE_URL = /m.test(next)) problems.push("BASE_URL is used but not set");
  if (/os\.environ/.test(next) && !/^import os$/m.test(next)) problems.push("os is used but not imported");

  return { text: next, changes, problems };
}

function signIn(folder) {
  const file = join(folder, "tmp", "config.json");
  if (!existsSync(file)) return null;
  try {
    const config = JSON.parse(readFileSync(file, "utf8"));
    const found = [
      ["QA_TEST_EMAIL", config.loginUser],
      ["QA_TEST_PASSWORD", config.loginPassword],
    ].filter(([, value]) => typeof value === "string" && value.length > 0);
    return found.length > 0 ? found : null;
  } catch {
    return null;
  }
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const folder = resolve(args.find((arg) => !arg.startsWith("--")) ?? "testsprite_tests");
  if (!existsSync(folder)) {
    console.log(`No folder ${folder}: nothing to do.`);
    return 0;
  }
  const secrets = signIn(folder);
  if (!secrets) {
    console.log("No sign-in in testsprite_tests/tmp/config.json: files are checked for the marks and the address only.");
  }

  let unclean = 0;
  const files = readdirSync(folder).filter((name) => /^TC\d+.*\.py$/.test(name)).sort();
  for (const name of files) {
    const file = join(folder, name);
    const before = readFileSync(file, "utf8");
    const result = scrub(before, secrets ?? []);
    const id = name.slice(0, 5);
    if (checkOnly) {
      const pending = result.text !== before ? ["would be changed by a scrub"] : [];
      const all = [...pending, ...result.problems];
      if (all.length > 0) {
        unclean += 1;
        console.log(`${id}: ${all.join("; ")}`);
      }
      continue;
    }
    if (result.text !== before) writeFileSync(file, result.text);
    if (result.problems.length > 0) unclean += 1;
    if (result.changes.length > 0 || result.problems.length > 0) {
      console.log(`${id}: ${[...result.changes, ...result.problems.map((p) => `NOT CLEAN: ${p}`)].join(", ")}`);
    }
  }

  if (unclean > 0) {
    console.log(`NOT CLEAN: ${unclean} of ${files.length} test file(s). Do not commit them as they are.`);
    return 1;
  }
  console.log(`OK: ${files.length} test file(s) hold no sign-in${secrets ? "" : " that this check can see"}, no fixed address, and check the read-only marks first.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
