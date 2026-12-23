// Runs the tests of the server functions in supabase/functions.
//
//   npm run test:functions
//   npm run test:functions -- supabase/functions/zoho-pull-items
//
// These are Deno tests (Deno.test, jsr: and https: imports), so Vitest cannot
// run them. The Deno on PATH is used; where there is none, the pinned version
// is fetched through npx, so nothing has to be installed by hand.
//
// Why the options are what they are:
// - --no-check: the tests are run, not type-checked. Deno's type check stops
//   today on type errors that come from the Supabase client's typings.
// - --no-lock and DENO_NO_PACKAGE_JSON: the deno.lock in the repo root is out
//   of date and tied to package.json. The tests must not depend on it and
//   must never rewrite it.
// - --allow-env=WRITE_REPORT_FIXTURE: the only permission a test asks for.
// - TZ=UTC: the functions run on servers whose clock is on UTC. Deno on
//   Windows ignores TZ, so on a Windows PC that is not on UTC the two sales
//   report tests about periods fail. The QA workflow runs them on UTC.
import { spawnSync } from "node:child_process";

// Keep in step with deno-version in .github/workflows/qa.yml.
const DENO_VERSION = "2.9.9";

const targets = process.argv.slice(2);
const args = [
  "test",
  "--no-check",
  "--no-lock",
  "--allow-env=WRITE_REPORT_FIXTURE",
  ...(targets.length > 0 ? targets : ["supabase/functions"]),
];

const env = {
  ...process.env,
  TZ: "UTC",
  DENO_NO_PACKAGE_JSON: "1",
  DENO_NO_UPDATE_CHECK: "1",
};

const onPath = spawnSync("deno", ["--version"], { stdio: "ignore" }).status === 0;

// npx is a .cmd file on Windows and needs a shell there; with a shell the
// command is one string, so anything with a space is quoted.
const quote = (value) => (/\s/.test(value) ? JSON.stringify(value) : value);
const result = onPath
  ? spawnSync("deno", args, { stdio: "inherit", env })
  : spawnSync(["npx", "--yes", `deno@${DENO_VERSION}`, ...args].map(quote).join(" "), {
      stdio: "inherit",
      env,
      shell: true,
    });

if (result.error) {
  console.error(`Could not start Deno: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
