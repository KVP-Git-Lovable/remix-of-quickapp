// The whole-app list, the project's own file, and the readiness check. None of them starts anything.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { areaOf, coverageOf, fits, plannedAreas, PROJECT_FILE, readProjectFile } from "../src/core/coverage.ts";
import { sideBySide } from "../src/core/playwright.ts";
import { readiness } from "../src/core/ready.ts";
import { plannerPrompt } from "../src/main/check.ts";

function folder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "qac-coverage-"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content, "utf8");
  }
  return root;
}

test("a page's area is the first telling word of its address", () => {
  assert.equal(areaOf("/my-retailers"), "retailer");
  assert.equal(areaOf("/add-retailer"), "retailer");
  assert.equal(areaOf("/retailer/:id"), "retailer");
  assert.equal(areaOf("/my-beats"), "beat");
  assert.equal(areaOf("/admin/connectors"), "admin");
  assert.equal(areaOf("/"), "start");
  assert.equal(areaOf("/:id"), "start");
  assert.equal(fits("/admin/*", "/admin/zoho-sync"), true);
  assert.equal(fits("/attendance", "/attendance-management"), false);
});

test("without a file of its own a project gets the safe defaults", () => {
  const root = folder({ "package.json": "{}" });
  try {
    const project = readProjectFile(root);
    assert.equal(project.found, false);
    assert.equal(project.testsAtATime, 1);
    assert.deepEqual(project.testUsers, ["rep", "rep2", "admin", "sysadmin"]);
    assert.deepEqual(sideBySide(root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the project's file is used where it is right and reported where it is wrong", () => {
  const root = folder({
    [PROJECT_FILE]: JSON.stringify({
      testsAtATime: 3, testUsers: ["seller", "boss"],
      notTestable: [{ pages: ["/attendance"], why: "needs the camera" }, { pages: ["no-slash"], why: "x" }, { pages: ["/a"] }],
      areas: { payments: ["/pending-payments-all", "/collect*"], "Bad Name": ["/x"] },
    }),
  });
  try {
    const project = readProjectFile(root);
    assert.equal(project.testsAtATime, 3);
    assert.deepEqual(project.testUsers, ["seller", "boss"]);
    assert.deepEqual(project.notTestable, [{ pages: ["/attendance"], why: "needs the camera" }]);
    assert.deepEqual(project.areas, [{ name: "payments", pages: ["/pending-payments-all", "/collect*"] }]);
    assert.equal(project.problems.length, 3);
    assert.deepEqual(sideBySide(root), ["--workers=3"]);
    const prompt = plannerPrompt({ area: "payments", description: "x", changed: [], pages: [], note: "", users: project.testUsers });
    assert.match(prompt, /The test users are "seller" and "boss"\. A test signs in with signIn\(page, "seller"\)/);
    assert.doesNotMatch(prompt, /sysadmin/);
  } finally { rmSync(root, { recursive: true, force: true }); }
  const wrong = folder({ [PROJECT_FILE]: "{ not json", "x": "" });
  try {
    const project = readProjectFile(wrong);
    assert.equal(project.testsAtATime, 1);
    assert.match(project.problems[0], /could not be read as JSON/);
    const many = folder({ [PROJECT_FILE]: JSON.stringify({ testsAtATime: 40 }) });
    try { assert.equal(readProjectFile(many).testsAtATime, 1); assert.deepEqual(sideBySide(many), []); } finally { rmSync(many, { recursive: true, force: true }); }
  } finally { rmSync(wrong, { recursive: true, force: true }); }
});

test("the whole-app list counts the tests of each page and puts areas without a test first", () => {
  const routes = ["/my-retailers", "/add-retailer", "/retailer/:id", "/my-beats", "/pending-payments-all", "/attendance", "/admin/zoho-sync", "*"].map((path) => ({ path }));
  const tests = [{ pages: ["/my-retailers"] }, { pages: ["/my-retailers", "/retailer/42"] }, { pages: ["/pending-payments-all"] }];
  const project = { ...readProjectFile("/nowhere"), notTestable: [{ pages: ["/attendance"], why: "needs the camera" }], areas: [{ name: "payments", pages: ["/pending-payments-all"] }] };
  const coverage = coverageOf(routes, tests, project, new Set(["payments"]));
  assert.equal(coverage.pages, 7);
  assert.equal(coverage.covered, 3);
  assert.equal(coverage.notTestable, 1);
  assert.deepEqual(coverage.areas.map((area) => `${area.name} ${area.covered}/${area.pages.length}`), ["admin 0/1", "attendance 0/1", "beat 0/1", "retailer 2/3", "payments 1/1"]);
  const retailer = coverage.areas.find((area) => area.name === "retailer");
  assert.equal(retailer?.tests, 2);
  assert.deepEqual(retailer?.pages.map((page) => page.tests), [0, 2, 1]);
  assert.equal(coverage.areas.find((area) => area.name === "payments")?.planned, true);
  assert.equal(coverage.areas.find((area) => area.name === "attendance")?.pages[0].notTestable, "needs the camera");
});

test("approved plans are read from the plans folder, drafts are not", () => {
  const root = folder({ "e2e/plans/payments.md": "# x", "e2e/plans/orders.draft.md": "# y", "e2e/plans/notes.txt": "" });
  try {
    assert.deepEqual([...plannedAreas(root, "e2e/plans")], ["payments"]);
    assert.deepEqual([...plannedAreas(root, "e2e/none")], []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the readiness check names what a project folder lacks, and passes one that has it all", () => {
  assert.equal(readiness("")[0].ok, false);
  const bare = folder({ "package.json": JSON.stringify({ scripts: { build: "vite build", test: "vitest run" } }), "src/App.tsx": `<Route path="/a" element={<A />} />` });
  try {
    const items = readiness(bare);
    const by = (name: string) => items.find((item) => item.name === name);
    assert.match(by("Commands in package.json")?.detail ?? "", /Missing: "typecheck".*"lint".*"e2e:start".*"e2e:build".*"e2e"/);
    assert.equal(by("Playwright")?.ok, false);
    assert.match(by("Requests to outside this PC are stopped")?.detail ?? "", /fixtures\.ts is missing/);
    assert.equal(by("Pages of the app")?.ok, true);
    assert.equal(by("The project's own notes for the console")?.needed, false);
    assert.ok(items.filter((item) => !item.ok && item.needed).length >= 6);
  } finally { rmSync(bare, { recursive: true, force: true }); }
  const whole = folder({
    "package.json": JSON.stringify({ scripts: { typecheck: "t", lint: "l", build: "b", test: "u", "e2e:start": "s", "e2e:build": "b", e2e: "p" }, devDependencies: { "@playwright/test": "1" } }),
    "node_modules/@playwright/test/package.json": "{}",
    "e2e/playwright.config.ts": "", "e2e/seed.spec.ts": "",
    "e2e/fixtures.ts": "export const test = base.extend({ guard: [async ({ page }, use) => { await page.route('**/*', (route) => /^https?:\\/\\/(127\\.0\\.0\\.1|localhost)/.test(route.request().url()) ? route.continue() : route.abort()); await use(); }, { auto: true }] });",
    "supabase/tests/e2e/start.sh": "node x.mjs \"$REPO/supabase/tests/qa/live-structure-2026-12-18.sql\" out.sql", "supabase/tests/e2e/build.sh": "npx vite build --mode e2e --outDir dist-e2e",
    "supabase/tests/e2e/seed.sql": "", "supabase/tests/e2e/prepare.sql": "", "supabase/tests/qa/live-structure-2026-12-18.sql": "",
    "vite.config.ts": "if (mode === \"e2e\") { if (named.length) throw new Error(`The e2e build still names the live backend in: ${named}`); }", ".gitignore": "supabase/tests/e2e/.auth/\ndist-e2e/\n",
    "src/App.tsx": `<Route path="/a" element={<A />} />`, [PROJECT_FILE]: "{}",
  });
  try {
    assert.deepEqual(readiness(whole).filter((item) => !item.ok).map((item) => `${item.name}: ${item.detail}`), []);
  } finally { rmSync(whole, { recursive: true, force: true }); }
});

test("this project's own file is readable and names only pages the app has", async () => {
  const { readFileSync } = await import("node:fs");
  const { parseRoutes } = await import("../src/core/pages.ts");
  const repo = join(import.meta.dirname, "..", "..");
  const project = readProjectFile(repo);
  assert.equal(project.found, true);
  assert.deepEqual(project.problems, []);
  const paths = new Set(parseRoutes(readFileSync(join(repo, "src/App.tsx"), "utf8")).map((route) => route.path));
  for (const entry of project.notTestable) for (const page of entry.pages) assert.ok(paths.has(page), `${page} is not a page of the app`);
});
