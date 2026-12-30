// "Is this project ready?": what a project folder must hold before the console can run a
// check on it. It only reads files; it starts nothing and changes nothing. The list is the
// same as the one in HANDOVER.md, which says how to add each thing to another project.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_FILE, readProjectFile } from "./coverage.ts";
import { parseRoutes } from "./pages.ts";

export interface ReadyItem {
  name: string;
  ok: boolean;
  /** What was found, or what is missing and what it is for. */
  detail: string;
  /** False for a thing the console works without. */
  needed: boolean;
}

function read(folder: string, file: string): string {
  try { return readFileSync(join(folder, file), "utf8"); } catch { return ""; }
}

const SCRIPTS: [string, string][] = [
  ["typecheck", "the type check"], ["lint", "the lint check"], ["build", "the build"], ["test", "the unit tests"],
  ["e2e:start", "starting the practice database"], ["e2e:build", "building the test copy of the app"], ["e2e", "the browser tests"],
];

/** Looks at a project folder and tells, thing by thing, what a check would find. */
export function readiness(folder: string): ReadyItem[] {
  if (!folder || !existsSync(folder)) return [{ name: "Project folder", ok: false, detail: "No project folder is chosen, or it does not exist. Choose it in Settings.", needed: true }];
  const items: ReadyItem[] = [];
  const add = (name: string, ok: boolean, good: string, bad: string, needed = true) => items.push({ name, ok, detail: ok ? good : bad, needed });
  const has = (file: string) => existsSync(join(folder, file));

  let scripts: Record<string, unknown> = {};
  let dev: Record<string, unknown> = {};
  try {
    const pkg = JSON.parse(read(folder, "package.json")) as { scripts?: Record<string, unknown>; devDependencies?: Record<string, unknown>; dependencies?: Record<string, unknown> };
    scripts = pkg.scripts ?? {};
    dev = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  } catch { /* reported by the first item */ }
  const missing = SCRIPTS.filter(([name]) => typeof scripts[name] !== "string");
  add("Commands in package.json", missing.length === 0,
    `All seven are there: ${SCRIPTS.map(([name]) => name).join(", ")}.`,
    `Missing: ${missing.map(([name, what]) => `"${name}" (${what})`).join(", ")}.`);
  add("Playwright", typeof dev["@playwright/test"] === "string" && has("node_modules/@playwright/test"),
    "@playwright/test is named in package.json and installed.",
    typeof dev["@playwright/test"] === "string" ? "@playwright/test is named in package.json but not installed: run npm install in the project." : "@playwright/test is not in package.json.");

  add("Settings of the browser tests", has("e2e/playwright.config.ts"), "e2e/playwright.config.ts is there.", "e2e/playwright.config.ts is missing.");
  const fixtures = read(folder, "e2e/fixtures.ts");
  const blocks = /auto:\s*true/.test(fixtures) && /route\.abort\(\)/.test(fixtures) && /127\\\.0\\\.0\\\.1|localhost/.test(fixtures);
  add("Requests to outside this PC are stopped", blocks,
    "e2e/fixtures.ts stops every request that is not to this PC, for every test.",
    fixtures ? "e2e/fixtures.ts is there but does not hold the rule that stops requests to outside this PC. No test may run without it." : "e2e/fixtures.ts is missing. It holds the rule that stops requests to outside this PC; no test may run without it.");
  add("Starting point for new tests", has("e2e/seed.spec.ts"), "e2e/seed.spec.ts is there: Playwright's planner and generator start from it.", "e2e/seed.spec.ts is missing: Playwright's planner and generator start from it.");

  const stack = ["supabase/tests/e2e/start.sh", "supabase/tests/e2e/build.sh", "supabase/tests/e2e/seed.sql", "supabase/tests/e2e/prepare.sql"];
  const gone = stack.filter((file) => !has(file));
  add("Practice database", gone.length === 0, "The scripts and the invented records are there (supabase/tests/e2e/).", `Missing: ${gone.join(", ")}.`);
  const start = read(folder, "supabase/tests/e2e/start.sh");
  const structure = /["'/]([\w./-]*structure[\w.-]*\.sql)/.exec(start)?.[1] ?? "";
  const structureFile = structure ? `supabase/tests/qa/${structure.split("/").pop()}` : "";
  add("Structure of the database, without records", structureFile !== "" && has(structureFile),
    `${structureFile} is there: the practice database is built from it.`,
    structureFile ? `${structureFile} is named by start.sh but missing. It is this project's own database structure, without any record.` : "start.sh names no structure file. The practice database needs this project's own database structure, without any record.");

  const vite = read(folder, "vite.config.ts");
  const build = read(folder, "supabase/tests/e2e/build.sh");
  // The build for tests is a mode of its own that throws when a built file still names the live backend.
  const guarded = /["']e2e["']/.test(vite) && /throw new Error\([^)]*live backend/i.test(vite);
  const built = /--mode\s+e2e/.test(build) && /dist-e2e/.test(build);
  add("Test copy of the app cannot name the live backend", guarded && built,
    "vite.config.ts has a build for tests (mode e2e) that refuses to finish while a built file names the live backend, and build.sh uses it (folder dist-e2e).",
    !guarded ? "vite.config.ts has no build for tests (mode e2e) that refuses to finish while a built file names the live backend." : "supabase/tests/e2e/build.sh does not build in mode e2e into dist-e2e.");
  const ignore = read(folder, ".gitignore");
  const open = [["supabase/tests/e2e/.auth", /\.auth/], ["dist-e2e", /dist-e2e/]].filter(([, pattern]) => !(pattern as RegExp).test(ignore)).map(([name]) => name as string);
  add("Test passwords and the test copy stay out of git", open.length === 0,
    ".gitignore covers the generated passwords (.auth) and dist-e2e.", `.gitignore does not cover: ${open.join(", ")}.`);

  const routes = parseRoutes(read(folder, "src/App.tsx")).length;
  add("Pages of the app", routes > 0, `${routes} pages are read from src/App.tsx.`, "No page could be read from src/App.tsx, so the console cannot tell which pages a change affects.");

  const project = readProjectFile(folder);
  add("The project's own notes for the console", project.found && project.problems.length === 0,
    `${PROJECT_FILE} is there and readable.`,
    project.found ? `${PROJECT_FILE}: ${project.problems.join(" ")}` : `${PROJECT_FILE} is not there. The console then uses its defaults: tests one by one, the four usual test users, no list of pages a browser cannot test.`,
    false);
  return items;
}
