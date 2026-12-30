// What the console knows without a window: pages, the record and its daily copy, settings, Playwright's results, plans, test rules and plain words.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { backUp, backupDue, backupName, dayOf, listBackups } from "../src/core/backup.ts";
import { parseDefinition, PlaywrightAgents } from "../src/core/agents.ts";
import { affectsApp, buildCases, generatedArea } from "../src/core/cases.ts";
import { commandLine, redact, type RunSpec } from "../src/core/exec.ts";
import { affectedPages, codeBehind, importsOf, matchesRoute, parseRoutes, readAppMap } from "../src/core/pages.ts";
import { areaName, draftFile, parsePlan, planFile, scenarioLines, testFile } from "../src/core/plan.ts";
import { parseList, parseProgress, parseResults, parseSteps, testId } from "../src/core/playwright.ts";
import { RecordStore, remember, toCsv, toJson } from "../src/core/records.ts";
import { builtFromProject, looksLikeProject, normalise, DEFAULT_SETTINGS, SettingsStore } from "../src/core/settings.ts";
import { checkSafeguards, liveBackendHost, testSignIns } from "../src/core/stack.ts";
import { generatedProblems, repairProblems } from "../src/core/testrules.ts";
import { describeFile } from "../src/core/words.ts";
import { APP_TSX, makeProject, remove, SPECS, tempDir, write } from "./helpers.ts";

test("the pages of App.tsx are found, redirects are not pages", () => {
  const routes = parseRoutes(APP_TSX);
  assert.deepEqual(routes.map((route) => [route.path, route.component, route.specifier]), [
    ["/auth", "AuthPage", "./pages/AuthPage"],
    ["/my-beats", "MyBeats", "./pages/MyBeats"],
    ["/beat/:id", "MyBeats", "./pages/MyBeats"],
    ["/cart", "Cart", "./pages/Cart"],
  ]);
  assert.ok(matchesRoute("/beat/:id", "/beat/42"));
  assert.ok(!matchesRoute("/beat/:id", "/beat/42/edit"));
});

test("import statements are read in their usual forms", () => {
  const found = importsOf(`import a from "./a";\nimport { b,\n  c } from '@/b';\nexport * from "./d";\nimport "./e.css";\nconst f = () => import("./f");\nimport type { G } from "./g";\nconst text = "from nowhere";`);
  assert.deepEqual(found.sort(), ["./a", "./d", "./e.css", "./f", "./g", "@/b"]);
});

test("a changed file touches the pages that import it, directly or not", () => {
  const root = tempDir();
  try {
    makeProject(root);
    const map = readAppMap(root);
    assert.equal(map.routes.find((route) => route.path === "/cart")!.file, "src/pages/Cart.tsx");
    assert.ok(!map.imports.has("src/lib/money.test.ts"), "test files are not part of the app");

    const money = affectedPages(map, ["src/lib/money.ts"]);
    assert.deepEqual(money.pages.map((page) => page.path), ["/beat/:id", "/cart", "/my-beats"]);
    assert.deepEqual(money.wholeApp, []);

    const auth = affectedPages(map, ["src\\lib\\auth.ts"]);
    assert.deepEqual(auth.pages.map((page) => page.path), ["/auth"]);

    const shell = affectedPages(map, ["src/lib/theme.ts", "src/index.css", "index.html"]);
    assert.deepEqual(shell.wholeApp.sort(), ["index.html", "src/index.css", "src/lib/theme.ts"]);
    assert.deepEqual(shell.pages, []);

    const other = affectedPages(map, ["supabase/functions/tally-agent-poll/index.ts", "supabase/migrations/1.sql", "README.md", "src/lib/money.test.ts"]);
    assert.deepEqual(other.pages, []);
    assert.deepEqual(other.other.map((group) => group.label), ["Database files", "Documents", 'Server function "tally-agent-poll"', "Tests"]);
  } finally {
    remove(root);
  }
});

test("the files behind a page are its own file and the parts few other pages use", () => {
  const root = tempDir();
  try {
    makeProject(root);
    // A part that six pages use is shared code; so is a part every page gets through the layout.
    const extra = ["One", "Two", "Three", "Four", "Five"];
    for (const name of extra) write(root, `src/pages/${name}.tsx`, `import { all } from "@/lib/everywhere";\nexport default function ${name}() { return all; }\n`);
    write(root, "src/lib/everywhere.ts", "export const all = 1;\n");
    write(root, "src/pages/Cart.tsx", `import { money } from "@/lib/money";\nimport { all } from "@/lib/everywhere";\nimport { theme } from "@/lib/theme";\nexport default function Cart() { return [money, all, theme]; }\n`);
    write(root, "src/App.tsx", APP_TSX
      .replace("import MyBeats", `${extra.map((name) => `import ${name} from "./pages/${name}";`).join("\n")}\nimport MyBeats`)
      .replace(`        <Route path="/old"`, `${extra.map((name) => `        <Route path="/${name.toLowerCase()}" element={<${name} />} />`).join("\n")}\n        <Route path="/old"`));
    const map = readAppMap(root);
    assert.equal(map.routes.length, 9);

    const [beats, cart, none] = codeBehind(map, ["/my-beats", "/nowhere", "/cart"]);
    assert.deepEqual(beats, {
      page: "/my-beats", file: "src/pages/MyBeats.tsx", more: 0,
      parts: [{ path: "src/components/beats/index.ts", pages: 1 }, { path: "src/components/beats/BeatList.tsx", pages: 1 }, { path: "src/lib/money.ts", pages: 2 }],
    });
    assert.deepEqual(cart, { page: "/cart", file: "src/pages/Cart.tsx", more: 0, parts: [{ path: "src/lib/money.ts", pages: 2 }] });
    assert.equal(none, undefined, "an address that is not a page of the app has no files");

    // Only files a fix may change are named, and a long list is cut with a count of the rest.
    assert.deepEqual(codeBehind(map, ["/my-beats"], (path) => !path.includes("/beats/"))[0].parts, [{ path: "src/lib/money.ts", pages: 2 }]);
    const short = codeBehind(map, ["/my-beats"], () => true, 1)[0];
    assert.deepEqual([short.parts.map((part) => part.path), short.more], [["src/components/beats/index.ts"], 2]);
  } finally {
    remove(root);
  }
});

test("the record keeps every line, and never a key or a password", () => {
  const root = tempDir();
  try {
    const file = join(root, "data", "records.jsonl");
    const store = new RecordStore(file, () => ["hunter2-secret"]);
    const first = store.append({ type: "note", text: "The key sk-user-abcdefgh12345 and hunter2-secret were seen." });
    store.append({ type: "case_result", checkId: "c1", caseId: "TC001", text: "TC001 failed.", data: { status: "failed", head: "abc", reason: "x hunter2-secret", password: "p", nested: { apiKey: "k", fine: "yes" } } });
    assert.equal(first.seq, 1);
    assert.equal(first.text, "The key [hidden] and [hidden] were seen.");
    const onDisk = readFileSync(file, "utf8");
    assert.ok(!onDisk.includes("hunter2") && !onDisk.includes("sk-user") && !onDisk.includes("password") && !onDisk.includes("apiKey"));
    assert.ok(onDisk.includes('"fine":"yes"'));

    // A damaged line is counted, not lost, and does not stop the rest from being read.
    writeFileSync(file, `${onDisk}this is not a record\n`);
    const again = new RecordStore(file);
    assert.equal(again.count, 2);
    assert.equal(again.unreadable, 1);
    assert.equal(again.append({ type: "note", text: "Third." }).seq, 3);
    assert.equal(again.search({ text: "tc001 failed" }).length, 1);
    assert.equal(again.search({ types: ["note"] }).length, 2);
    assert.equal(again.search({ caseId: "TC001" })[0].seq, 2);
    assert.deepEqual(again.search({ limit: 1 }).map((record) => record.seq), [3], "newest first");
  } finally {
    remove(root);
  }
});

test("records are exported as JSON and as a spreadsheet file", () => {
  const records = [
    { seq: 2, at: "2026-12-24T10:01:00.000Z", type: "note" as const, text: '=SUM(A1) "quoted"', caseId: "TC001" },
    { seq: 1, at: "2026-12-24T10:00:00.000Z", type: "note" as const, text: "First", data: { a: 1 } },
  ];
  assert.deepEqual(JSON.parse(toJson(records)).map((record: { seq: number }) => record.seq), [1, 2]);
  const lines = toCsv(records).split("\r\n");
  assert.ok(lines[0].endsWith('"Number","When","What","Check","Case","In words","Details"'));
  assert.ok(lines[1].startsWith('"1",'));
  assert.ok(lines[2].includes(`"'=SUM(A1) ""quoted"""`), "a formula is written as text");
});

test("the record is copied once a day and an earlier day is never written over", () => {
  const root = tempDir();
  try {
    const file = join(root, "records.jsonl");
    const folder = join(root, "copies");
    const monday = new Date(2026, 11, 21, 9, 0);
    const tuesday = new Date(2026, 11, 22, 9, 0);
    assert.equal(dayOf(monday), "2026-12-21");
    assert.equal(backUp(file, folder, monday).ok, false, "nothing to copy yet");
    writeFileSync(file, "one\n");
    assert.ok(backupDue(file, folder, monday));
    assert.ok(backUp(file, folder, monday).ok);
    assert.ok(!backupDue(file, folder, monday));
    writeFileSync(file, "one\ntwo\n");
    assert.ok(backupDue(file, folder, monday), "the record grew");
    assert.ok(backUp(file, folder, tuesday).ok);
    assert.equal(readFileSync(join(folder, backupName("2026-12-21")), "utf8"), "one\n");
    assert.equal(readFileSync(join(folder, backupName("2026-12-22")), "utf8"), "one\ntwo\n");
    assert.deepEqual(listBackups(folder), ["2026-12-22", "2026-12-21"]);
    assert.equal(backUp(file, root, monday).ok, false, "the record's own folder is not a backup");
    assert.equal(backUp(file, "", monday).ok, false);
  } finally {
    remove(root);
  }
});

test("settings keep only usable branch names", () => {
  const settings = normalise({ mainBranch: "release/1.0", devBranch: "bad name; rm", remote: "origin", backupFolder: " D:\\copies " });
  assert.equal(settings.mainBranch, "release/1.0");
  assert.equal(settings.devBranch, DEFAULT_SETTINGS.devBranch);
  assert.equal(settings.backupFolder, "D:\\copies");
  assert.equal(normalise({ mainBranch: "a..b" }).mainBranch, "tally_connector");
  const root = tempDir();
  try {
    assert.equal(looksLikeProject(root).ok, false);
    makeProject(root);
    assert.equal(looksLikeProject(root).ok, true);
    assert.equal(looksLikeProject("").ok, false);
  } finally {
    remove(root);
  }
});

test("an installed console starts with the project it was built from, while that folder is still the project", () => {
  const root = tempDir();
  try {
    const project = join(root, "project");
    const note = join(root, "built-from.json");
    mkdirSync(project, { recursive: true });
    writeFileSync(note, JSON.stringify({ project }));
    assert.equal(builtFromProject(note), "", "a folder that is not the project is not used");
    makeProject(project);
    assert.equal(builtFromProject(note), project);
    assert.equal(builtFromProject(join(root, "missing.json")), "");
    writeFileSync(note, "not json");
    assert.equal(builtFromProject(note), "");
    writeFileSync(note, JSON.stringify({ project: 7 }));
    assert.equal(builtFromProject(note), "");

    // Settings saved while no project was known do not hide the one found later.
    const file = join(root, "settings.json");
    const store = new SettingsStore(file);
    store.save({ ...DEFAULT_SETTINGS, projectFolder: "" });
    assert.equal(store.load({ projectFolder: project }).projectFolder, project);
    store.save({ ...DEFAULT_SETTINGS, projectFolder: "D:\\chosen" });
    assert.equal(store.load({ projectFolder: project }).projectFolder, "D:\\chosen", "a folder the user chose stays");
  } finally {
    remove(root);
  }
});

test("keys and tokens are taken out of what programs print", () => {
  assert.equal(redact("API_KEY=sk-user-AbCdEf123456 done"), "API_KEY=[hidden] done");
  assert.equal(redact("token ghp_abcdefghijklmnopqrstuvwxyz0123 x"), "token [hidden] x");
  assert.equal(redact("my secret-value-1 here", ["secret-value-1"]), "my [hidden] here");
  assert.equal(redact("short ab", ["ab"]), "short ab", "a very short value is not treated as a secret");
});

test("an argument that is not plain never reaches the Windows command line", () => {
  assert.equal(commandLine("npm", ["run", "typecheck"]), "npm run typecheck");
  assert.equal(commandLine("claude", ["--allowedTools", "Read Edit"]), 'claude --allowedTools "Read Edit"');
  for (const bad of ["a & del x", 'say "hi"', "%PATH%", "a|b", "x^y", "a>b", "$(x)", "a;b", "a\nb"]) {
    assert.throws(() => commandLine("npm", ["run", bad]), /not allowed/, bad);
  }
});


test("what the console remembers is worked out from the record", () => {
  const at = (minute: number) => `2026-12-24T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const evidence = { folder: "check-1-all/pw-1", screenshots: ["screenshot-1.png", "../../secret.png"], video: "video.webm", trace: "trace.zip", steps: [{ text: "Navigate /auth", failed: false }, { text: 7 }] };
  const memory = remember([
    { seq: 1, at: at(0), type: "check_started", checkId: "c1", text: "" },
    { seq: 2, at: at(1), type: "case_result", checkId: "c1", caseId: "pw-1", text: "", data: { status: "failed", head: "h1", reason: "No message", seconds: 4.2, evidence } },
    { seq: 3, at: at(2), type: "decision", checkId: "c1", caseId: "pw-1", text: "", data: { decision: "decline", note: "later" } },
    { seq: 4, at: at(3), type: "decision", caseId: "pw-2", text: "", data: { decision: "ignore", note: "known" } },
    { seq: 5, at: at(4), type: "decision", caseId: "pw-3", text: "", data: { decision: "ignore", note: "" } },
    { seq: 6, at: at(5), type: "decision", caseId: "pw-3", text: "", data: { decision: "unignore", note: "" } },
    { seq: 7, at: at(6), type: "fix_accepted", caseId: "pw-4", text: "", data: { commit: "abc123", summary: "Shows the message", files: ["src/a.ts"], rounds: 2 } },
    { seq: 8, at: at(7), type: "fix_discarded", caseId: "pw-5", text: "", data: { reason: "Wrong place", rounds: 5 } },
    { seq: 9, at: at(8), type: "test_accepted", checkId: "c1", caseId: "pw-6", text: "", data: { area: "payments", description: "Refunds", commit: "h2" } },
    { seq: 10, at: at(9), type: "fix_accepted", caseId: "pw-1", text: "", data: { commit: "def456", summary: "Finds the button by its role", files: ["e2e/a.spec.ts"], rounds: 1, mode: "repair" } },
    { seq: 11, at: at(10), type: "check_finished", checkId: "c1", text: "", data: { head: "h2", covers: ["h1", "h2"], full: true } },
  ]);
  const result = memory.results.get("pw-1")!;
  assert.deepEqual([result.status, result.at, result.checkId, result.head, result.uncommitted, result.reason, result.seconds], ["failed", at(1), "c1", "h1", false, "No message", 4.2]);
  // What is kept of a failed run is taken from the record only in the shapes the console wrote.
  assert.equal(result.evidence!.folder, "check-1-all/pw-1");
  assert.deepEqual(result.evidence!.screenshots, ["screenshot-1.png"], "a name that leaves the folder is dropped");
  assert.deepEqual(result.evidence!.steps, [{ text: "Navigate /auth", failed: false }]);
  assert.equal(memory.declined.get("pw-1")!.note, "later");
  assert.deepEqual([...memory.ignored.keys()], ["pw-2"]);
  assert.deepEqual([memory.fixes.get("pw-4")![0].commit, memory.fixes.get("pw-4")![0].mode, memory.fixes.get("pw-1")![0].mode], ["abc123", "fix", "repair"]);
  assert.equal(memory.lastFixAt, at(9));
  assert.equal(memory.discarded.get("pw-5")![0].reason, "Wrong place");
  assert.deepEqual([memory.generated.get("pw-6")!.description, memory.generated.get("pw-6")!.area], ["Refunds", "payments"]);
  assert.deepEqual(memory.lastCheck, { id: "c1", at: at(0), finishedAt: at(10) });
  assert.deepEqual([memory.lastFinished!.head, memory.lastFinished!.covers, memory.lastFinished!.full], ["h2", ["h2", "h1"], true]);

  // Decline lasts for one check; ignore lasts until it is taken back.
  const next = remember([
    { seq: 1, at: at(0), type: "decision", caseId: "pw-1", text: "", data: { decision: "decline" } },
    { seq: 2, at: at(1), type: "decision", caseId: "pw-2", text: "", data: { decision: "ignore" } },
    { seq: 3, at: at(2), type: "check_started", checkId: "c2", text: "" },
  ]);
  assert.equal(next.declined.size, 0);
  assert.equal(next.ignored.size, 1);
});

test("each test is shown in plain words with the newest thing known about it", () => {
  const root = tempDir();
  try {
    makeProject(root);
    const map = readAppMap(root);
    const tests = [
      { id: "pw-a", file: "e2e/auth.spec.ts", line: 4, title: "a sales rep signs in", group: "sign-in" },
      { id: "pw-b", file: "e2e/beats.spec.ts", line: 4, title: "a beat is listed", group: "beats" },
      { id: "pw-c", file: "e2e/cart.spec.ts", line: 4, title: "an empty cart cannot be ordered", group: "cart" },
      { id: "pw-d", file: "e2e/generated/payments/cash.spec.ts", line: 4, title: "A cash payment is collected", group: "Payments" },
    ];
    write(root, "data/evidence/c1-all/pw-b/screenshot-1.png", "x");
    const memory = remember([
      { seq: 1, at: "2026-12-24T10:00:00.000Z", type: "case_result", checkId: "c1", caseId: "pw-a", text: "", data: { status: "passed", head: "h1" } },
      { seq: 2, at: "2026-12-24T10:00:30.000Z", type: "case_result", checkId: "c1", caseId: "pw-b", text: "", data: { status: "failed", head: "h1", reason: "Not listed", evidence: { folder: "c1-all/pw-b", screenshots: ["screenshot-1.png"], video: "video.webm", trace: "trace.zip", steps: [] } } },
      { seq: 3, at: "2026-12-24T10:01:00.000Z", type: "decision", caseId: "pw-c", text: "", data: { decision: "ignore", note: "known" } },
      { seq: 4, at: "2026-12-24T10:02:00.000Z", type: "fix_accepted", caseId: "pw-b", text: "", data: { fixId: "f1", commit: "abc12345", summary: "Fix: a beat is listed", files: ["src/pages/MyBeats.tsx"], rounds: 1 } },
    ]);
    const input = { repo: root, tests, map, memory, dataFolder: join(root, "data"), head: "h1", appChanged: false };
    const [one, two, three, four] = buildCases(input);
    assert.deepEqual([one.status, one.current, one.area, one.origin], ["passed", true, "Sign-in", "existing"]);
    assert.deepEqual([two.status, two.reason], ["failed", "Not listed"]);
    assert.deepEqual([three.status, three.decision, three.decisionNote], ["not_run", "ignored", "known"]);
    assert.deepEqual([four.area, four.origin, four.does, four.status], ["Payments", "generated", [], "not_run"], "a file that cannot be read gives a test without words, not an error");
    // What the test does and expects, read from its code.
    assert.deepEqual(one.does, ["Open the page /auth", "Sign in as the test sales rep"]);
    assert.deepEqual(one.expects, ["the button \"sign in as user\" is not on the page"]);
    assert.deepEqual(two.does, ["Sign in as the test sales rep", "Open the page /my-beats", "Click the button \"New beat\""]);
    assert.deepEqual(two.expects, ["the text \"E2E Beat North\" is shown"]);
    assert.deepEqual([one.pages, two.pages, three.pages], [["/auth"], ["/my-beats"], ["/cart"]]);
    // Where a fix would be made: the file of each page the test covers, with the parts only that page uses.
    assert.deepEqual(one.code, [{ page: "/auth", file: "src/pages/AuthPage.tsx", parts: [{ path: "src/lib/auth.ts", pages: 1 }], more: 0 }]);
    assert.deepEqual(two.code.map((entry) => entry.file), ["src/pages/MyBeats.tsx"]);
    assert.deepEqual(buildCases({ ...input, fixable: (path) => !path.endsWith("auth.ts") })[0].code[0].parts, []);
    // Only what is still in the console's folder is offered: the picture is, the video and the trace are gone.
    assert.deepEqual(two.evidence, { screenshots: ["app://ui/evidence/c1-all/pw-b/screenshot-1.png"], video: "", trace: false, steps: [] });
    assert.equal(one.evidence, null);
    // An accepted fix is remembered with the files it changed.
    assert.deepEqual(two.fixes.map((fix) => [fix.commit, fix.files, fix.mode]), [["abc12345", ["src/pages/MyBeats.tsx"], "fix"]]);
    // The same result is no longer current once the code moved on or has changes that are not committed.
    assert.equal(buildCases({ ...input, head: "h2" })[0].current, false);
    assert.equal(buildCases({ ...input, appChanged: true })[0].current, false);
  } finally {
    remove(root);
  }
});

test("only files of the app and its tests count as changes a test would see", () => {
  for (const path of ["src/pages/Cart.tsx", "package.json", "e2e/cart.spec.ts", "e2e/generated/payments/cash.spec.ts", "supabase/tests/e2e/seed.sql"]) assert.ok(affectsApp(path), path);
  for (const path of [".claude/launch.json", "qa-console/src/main/main.ts", "README.md", "e2e/plans/payments.md", "test-results/x/trace.zip", "dist-e2e/index.html", "tally-agent/src/agent.ts", "notes/todo.md"]) assert.ok(!affectsApp(path), path);
  assert.deepEqual([generatedArea("e2e/generated/payments/cash.spec.ts"), generatedArea("e2e/payment.spec.ts"), generatedArea("e2e/generated/../x.spec.ts")], ["payments", "", ""]);
});

test("Playwright's list and results are read by file, group and title", () => {
  const repo = "C:\\repo";
  const report = {
    config: { rootDir: "C:\\repo\\e2e" },
    suites: [{
      title: "payment.spec.ts", file: "payment.spec.ts",
      suites: [{
        title: "payments", file: "payment.spec.ts",
        specs: [
          { title: "a payment is collected", file: "payment.spec.ts", line: 5, tests: [{ status: "unexpected", results: [{ status: "failed", duration: 18_640, error: { message: "Error: \u001b[31mexpect(locator).toBeVisible()\u001b[39m failed" }, attachments: [{ name: "screenshot", contentType: "image/png", path: "C:\\repo\\test-results\\x\\test-failed-1.png" }, { name: "note", contentType: "text/plain" }] }] }] },
          { title: "a second one", file: "payment.spec.ts", line: 30, tests: [{ status: "expected", results: [{ status: "passed", duration: 1_240 }] }] },
          { title: "one that wobbles", file: "payment.spec.ts", line: 40, tests: [{ status: "flaky", results: [{ status: "failed", duration: 900, error: { message: "Timed out" } }, { status: "passed", duration: 800 }] }] },
          { title: "one that was left out", file: "payment.spec.ts", line: 50, tests: [{ status: "skipped", results: [{ status: "skipped", duration: 0 }] }] },
        ],
      }],
    }],
  };
  const listed = parseList(report, "C:\\repo");
  assert.deepEqual(listed[0], { id: testId("e2e/payment.spec.ts", "payments", "a payment is collected"), file: "e2e/payment.spec.ts", line: 5, title: "a payment is collected", group: "payments" });
  assert.match(listed[0].id, /^pw-[0-9a-f]{12}$/);
  assert.notEqual(testId("e2e/payment.spec.ts", "payments", "a"), testId("e2e/payment.spec.ts", "orders", "a"));
  const results = parseResults(report, repo);
  assert.deepEqual(results.map((item) => [item.status, item.seconds]), [["failed", 18.6], ["passed", 1.2], ["failed", 0.8], ["blocked", 0]]);
  assert.match(results[0].reason, /expect\(locator\)\.toBeVisible\(\) failed/);
  assert.ok(!results[0].reason.includes("\u001b"), "colour codes are taken out");
  assert.deepEqual(results[0].attachments, [{ name: "screenshot", path: "C:\\repo\\test-results\\x\\test-failed-1.png" }]);
  assert.match(results[2].reason, /It failed and then passed when Playwright tried it again: it is unreliable\.\nTimed out/);
  assert.match(results[3].reason, /It did not run/);

  // The line Playwright prints while a run goes on.
  assert.deepEqual(parseProgress("  ok  3 [chromium] › e2e\\admin-access.spec.ts:20:3 › who gets the page › a rep does not (5.5s)"), { file: "e2e/admin-access.spec.ts", line: 20, passed: true });
  assert.deepEqual(parseProgress("  x  1 [chromium] › e2e\\payment.spec.ts:5:3 › payments › a payment is collected (18.6s)"), { file: "e2e/payment.spec.ts", line: 5, passed: false });
  assert.equal(parseProgress("Running 23 tests using 1 worker"), null);
});

test("a step trace is shown without Playwright's own housekeeping and without what was typed as a password", () => {
  const steps = parseSteps(`Opening trace...\n${JSON.stringify([
    { title: "Before Hooks", status: "passed" }, { title: "Fixture \"blocked\"", status: "passed" }, { title: "Launch browser", status: "passed" },
    { title: "Navigate /auth", status: "passed" }, { title: "Continue request", status: "passed" }, { title: "Abort request", status: "passed" },
    { title: "Fill \"e2e-rep@example.test\" getByLabel(/email/i).first()", status: "passed" },
    { title: "Fill \"Sup3r-Secret!\" getByPlaceholder(/password/i).first()", status: "passed" },
    { title: "Fill \"token-123456\" getByLabel('Code')", status: "passed" },
    { title: "Expect \"toBeVisible\" getByText('E2E Retailer Beta').first()", status: "failed" },
    { title: "After Hooks", status: "passed" }, { title: "Worker Cleanup", status: "passed" }, { status: "passed" },
  ])}`, ["token-123456"]);
  assert.deepEqual(steps, [
    { text: "Navigate /auth", failed: false },
    { text: "Fill \"e2e-rep@example.test\" getByLabel(/email/i).first()", failed: false },
    { text: "Fill \"(hidden)\" getByPlaceholder(/password/i).first()", failed: false },
    { text: "Fill \"[hidden]\" getByLabel('Code')", failed: false },
    { text: "Expect \"toBeVisible\" getByText('E2E Retailer Beta').first()", failed: true },
  ]);
  assert.ok(!JSON.stringify(steps).includes("Sup3r"));
  assert.deepEqual(parseSteps("no trace is open"), []);
});

test("a plan of Playwright's planner is read as scenarios, each with a place for its test", () => {
  const plan = parsePlan([
    "# Payments", "", "## Application Overview", "", "Collecting payments.", "", "## Test Scenarios", "", "### 1. Collecting", "", "**Seed:** `e2e/seed.spec.ts`", "",
    "#### 1.1. A cash payment is collected", "", "**File:** `tests/payments/cash.spec.ts`", "", "**Steps:**", "  1. Open the pending payments", "    - expect: The retailer is listed", "  2. -", "    - expect: Nothing else changed", "",
    "#### 1.2. Ünïcode & symbols / in a name!", "", "**Steps:**", "  1. Do it", "", "### 2. Refunds", "", "#### 2.1. A cash payment is collected", "  1. Refund it", "    - expect: It is gone",
  ].join("\r\n"))!;
  assert.deepEqual([plan.name, plan.overview], ["Payments", "Collecting payments."]);
  assert.deepEqual(plan.scenarios.map((item) => [item.id, item.group, item.name, item.proposedFile]), [
    ["s1-1", "Collecting", "A cash payment is collected", "tests/payments/cash.spec.ts"], ["s1-2", "Collecting", "Ünïcode & symbols / in a name!", ""], ["s2-1", "Refunds", "A cash payment is collected", ""],
  ]);
  assert.deepEqual(scenarioLines(plan.scenarios[0]), ["1. Open the pending payments", "   Expects: The retailer is listed", "   Expects: Nothing else changed"]);
  assert.equal(parsePlan("# A plan\n\nNothing here."), null);

  // The console chooses the place of a test itself; the planner's own file name is never used.
  const first = testFile("payments", plan.scenarios[0]);
  assert.equal(first, "e2e/generated/payments/a-cash-payment-is-collected.spec.ts");
  assert.equal(testFile("payments", plan.scenarios[2], new Set([first])), "e2e/generated/payments/a-cash-payment-is-collected-2.spec.ts");
  assert.match(testFile("payments", plan.scenarios[1]), /^e2e\/generated\/payments\/[a-z0-9-]+\.spec\.ts$/);
  assert.deepEqual([areaName("Payments"), areaName("  pending payments "), areaName("../x"), areaName("123"), areaName("")], ["payments", "pending-payments", "x", "", ""]);
  assert.deepEqual([planFile("payments"), draftFile("payments")], ["e2e/plans/payments.md", "e2e/plans/payments.draft.md"]);
});

const GOOD_TEST = `import { expect, signIn, test } from "../../fixtures";

test.describe("Payments", () => {
  test("a cash payment is collected", async ({ page }) => {
    await signIn(page, "rep");
    await page.goto("/pending-payments-all");
    await page.getByRole("button", { name: "Collect" }).click();
    await expect(page.getByText("Collected 500")).toBeVisible();
  });
});
`;

test("a generated test is kept only when it follows the project's rules", () => {
  assert.deepEqual(generatedProblems(GOOD_TEST, ["Sup3r-Secret!"]), []);
  assert.deepEqual(generatedProblems(GOOD_TEST.replace("await signIn", `const heading = page.getByRole("heading", { name: "E2E Retailer Beta" });\n    const card = page.locator("div").filter({ has: heading.first() }).filter({ has: page.getByRole("button", { name: "Collect payment" }) });\n    await signIn`), []), []);
  const broken: [string, string, RegExp][] = [
    ["Playwright's own test", GOOD_TEST.replace(`"../../fixtures"`, `"@playwright/test"`), /fixtures/],
    ["another import", `import fs from "node:fs";\n${GOOD_TEST}`, /import/i],
    ["a require", GOOD_TEST.replace("await signIn", `require("node:child_process");\n    await signIn`), /require|import/i],
    ["the environment", GOOD_TEST.replace(`"/pending-payments-all"`, "process.env.QA_BASE_URL!"), /process\.env/],
    ["the guard switched off", GOOD_TEST.replace("await signIn", `await page.unroute("**/*");\n    await signIn`), /unroute/],
    ["a filter that looks around the card, from a variable", GOOD_TEST.replace("await signIn", `const main = page.getByRole("main");\n    const card = main.locator("div").filter({ has: main.getByRole("heading", { name: "E2E Retailer Beta" }) });\n    await signIn`), /never matches/],
    ["a filter that looks around the card, from the main region", GOOD_TEST.replace("await signIn", `const card = page.locator("div").filter({ hasNot: page.getByRole("main").getByRole("heading") });\n    await signIn`), /never matches/],
    ["test.only", GOOD_TEST.replace(`test("a cash`, `test.only("a cash`), /only/],
    ["test.fixme", GOOD_TEST.replace(`test("a cash`, `test.fixme("a cash`), /fixme/],
    ["a soft expectation", GOOD_TEST.replace("await expect(", "await expect.soft("), /soft/],
    ["no expectation", GOOD_TEST.replace(/\n\s+await expect\(.*\n/, "\n"), /expect/],
    ["no test", `import { expect, signIn, test } from "../../fixtures";\n`, /no test/i],
    ["an address outside this PC", GOOD_TEST.replace(`"/pending-payments-all"`, `"https://quickapp.example.com/pending"`), /address/],
    ["a sign-in as text", GOOD_TEST.replace("Collected 500", "Sup3r-Secret!"), /sign-in/],
  ];
  for (const [name, code, expected] of broken) {
    const problems = generatedProblems(code, ["Sup3r-Secret!"]);
    assert.ok(problems.length > 0, `${name} should be refused`);
    assert.match(problems.join(" "), expected, name);
  }
});

test("a repair may change how a test finds things, never what it expects", () => {
  const allowed: [string, string][] = [
    ["another locator for a click", GOOD_TEST.replace(`getByRole("button", { name: "Collect" })`, `getByTestId("collect-button")`)],
    ["a narrower place to look for the same text", GOOD_TEST.replace(`page.getByText("Collected 500")`, `page.getByRole("status").getByText("Collected 500")`)],
    ["a step to reach the element", GOOD_TEST.replace("await page.getByRole", `await page.getByRole("tab", { name: "Pending" }).click();\n    await page.getByRole`)],
    ["a wait", GOOD_TEST.replace("await expect(", `await page.waitForLoadState("networkidle");\n    await expect(`)],
    ["a comment and spacing", GOOD_TEST.replace("    await signIn", "    // sign in first\n    await  signIn")],
  ];
  for (const [name, after] of allowed) assert.deepEqual(repairProblems(GOOD_TEST, after), [], name);
  const refused: [string, string][] = [
    ["another expected text", GOOD_TEST.replace("Collected 500", "Collected")],
    ["another matcher", GOOD_TEST.replace(".toBeVisible()", ".toBeAttached()")],
    ["a negated expectation", GOOD_TEST.replace(").toBeVisible()", ").not.toBeVisible()")],
    ["an expectation removed", GOOD_TEST.replace(/\n\s+await expect\(.*\n/, "\n")],
    ["an expectation added in its place", GOOD_TEST.replace(`expect(page.getByText("Collected 500")).toBeVisible()`, `expect(page.locator("body")).toBeVisible()`)],
    ["a swallowed failure", GOOD_TEST.replace(".toBeVisible();", ".toBeVisible().catch(() => {});")],
    ["a try around it", GOOD_TEST.replace("await expect(page.getByText(\"Collected 500\")).toBeVisible();", "try { await expect(page.getByText(\"Collected 500\")).toBeVisible(); } catch {}")],
    ["an early return", GOOD_TEST.replace("await expect(", "if (await page.isHidden(\"x\")) return;\n    await expect(")],
    ["switched off", GOOD_TEST.replace(`test("a cash`, `test.fixme("a cash`)],
    ["skipped inside", GOOD_TEST.replace("await signIn", "test.skip(true, \"later\");\n    await signIn")],
    ["renamed", GOOD_TEST.replace("a cash payment is collected", "a payment")],
    ["a second test", GOOD_TEST.replace("});\n});", "});\n  test(\"extra\", async ({ page }) => { await expect(page).toHaveTitle(\"x\"); });\n});")],
    ["another user", GOOD_TEST.replace(`signIn(page, "rep")`, `signIn(page, "admin")`)],
    ["another import", GOOD_TEST.replace(`"../../fixtures"`, `"@playwright/test"`)],
  ];
  for (const [name, after] of refused) assert.ok(repairProblems(GOOD_TEST, after).length > 0, `${name} should be refused`);
});

test("a test is put into plain words from its code", () => {
  const root = tempDir();
  makeProject(root);
  const routes = readAppMap(root).routes;
  remove(root);
  const said = [...describeFile(SPECS["e2e/cart.spec.ts"], routes).values()];
  assert.deepEqual(said.map((item) => [item.title, item.does, item.expects, item.pages]), [
    ["an empty cart cannot be ordered", ["Sign in as the test sales rep", "Open the page /cart"], ["the text \"Your cart is empty\" is shown"], ["/cart"]],
  ]);
  const more = [...describeFile(`import { db, expect, signIn, test } from "./fixtures";
test("an order is saved once", async ({ page }) => {
  await signIn(page, "rep2");
  await page.goto(\`/beat/\${beatId}\`);
  await page.getByLabel(/quantity/i).fill("12");
  await page.getByRole("button", { name: /place order/i }).click();
  await expect(page.getByText(/order placed/i)).toBeVisible({ timeout: 20_000 });
  const rows = await db("orders", "select=id");
  expect(rows).toHaveLength(1);
  await expect(page).toHaveURL(/orders/);
});`, routes).values()][0];
  assert.deepEqual(more.pages, ["/beat/:id"]);
  assert.deepEqual(more.does.slice(0, 1).concat(more.does.slice(2)), ["Sign in as the second test sales rep", "Type \"12\" into the field \"quantity\"", "Click the button \"place order\"", "Read from the test database"]);
  assert.deepEqual(more.expects, ["the text \"order placed\" is shown", "rows has this many entries: 1", "The address fits \"orders\""]);
});

test("the safeguards of a run are read from the files themselves", () => {
  const root = tempDir();
  try {
    makeProject(root);
    write(root, "src/integrations/supabase/client.ts", `export const url = "https://abcdefghijklmnop.supabase.co";\n`);
    write(root, "supabase/tests/e2e/.auth/users.json", JSON.stringify({ users: { rep: { email: "e2e-rep@example.test", password: "Sup3r-Secret!" }, admin: { password: "short" } } }));
    assert.equal(liveBackendHost(root), "abcdefghijklmnop.supabase.co");
    assert.deepEqual(testSignIns(root), ["Sup3r-Secret!"]);
    const before = Date.now() - 5_000;
    // Not built yet.
    assert.deepEqual(checkSafeguards(root, "http://127.0.0.1:54321", before).map((item) => item.ok), [true, false, false, true, true, true]);
    write(root, "dist-e2e/index.html", "<script src=\"/assets/app.js\"></script>");
    write(root, "dist-e2e/assets/app.js", "const url = \"http://127.0.0.1:54321\";");
    assert.ok(checkSafeguards(root, "http://127.0.0.1:54321", before).every((item) => item.ok));
    // Each rule on its own.
    assert.deepEqual(checkSafeguards(root, "https://abcdefghijklmnop.supabase.co", before).map((item) => item.ok), [false, true, true, true, true, true]);
    assert.equal(checkSafeguards(root, "http://127.0.0.1:54321", Date.now() + 60_000)[1].ok, false, "a build from before this check does not count");
    write(root, "dist-e2e/assets/app.js", "const url = \"https://abcdefghijklmnop.supabase.co\";");
    assert.match(checkSafeguards(root, "http://127.0.0.1:54321", before)[2].detail, /dist-e2e\/assets\/app\.js names the live backend/);
    write(root, "dist-e2e/assets/app.js", "ok");
    write(root, "e2e/playwright.config.ts", `export default { use: { baseURL: "https://quickapp.example.com" } };\n`);
    assert.equal(checkSafeguards(root, "http://127.0.0.1:54321", before)[3].ok, false);
    write(root, "e2e/playwright.config.ts", `export default { use: { baseURL: "http://127.0.0.1:8090" } };\n`);
    // The address put together from a number named in the same file, as the project's own settings do; a value from elsewhere is not trusted.
    write(root, "e2e/playwright.config.ts", "const PORT = 8090;\nexport default { use: { baseURL: `http://127.0.0.1:${PORT}` } };\n");
    assert.deepEqual([checkSafeguards(root, "http://127.0.0.1:54321", before)[3].ok, checkSafeguards(root, "http://127.0.0.1:54321", before)[3].detail], [true, "http://127.0.0.1:8090"]);
    write(root, "e2e/playwright.config.ts", "const HOST = \"quickapp.example.com\";\nexport default { use: { baseURL: `https://${HOST}` } };\n");
    assert.equal(checkSafeguards(root, "http://127.0.0.1:54321", before)[3].ok, false);
    write(root, "e2e/playwright.config.ts", "export default { use: { baseURL: `http://127.0.0.1:${process.env.PORT}` } };\n");
    assert.equal(checkSafeguards(root, "http://127.0.0.1:54321", before)[3].ok, false);
    write(root, "e2e/playwright.config.ts", "const PORT = Number(process.env.PORT);\nexport default { use: { baseURL: `http://127.0.0.1:${PORT}` } };\n");
    assert.equal(checkSafeguards(root, "http://127.0.0.1:54321", before)[3].ok, false);
    write(root, "e2e/playwright.config.ts", `export default { use: { baseURL: "http://127.0.0.1:8090" } };\n`);
    write(root, "e2e/generated/payments/x.spec.ts", `import { test, expect } from "@playwright/test";\n`);
    assert.match(checkSafeguards(root, "http://127.0.0.1:54321", before)[5].detail, /e2e\/generated\/payments\/x\.spec\.ts imports from @playwright\/test directly/);
    write(root, "e2e/generated/payments/x.spec.ts", `import type { Page } from "@playwright/test";\nimport { test } from "../../fixtures";\n`);
    assert.equal(checkSafeguards(root, "http://127.0.0.1:54321", before)[5].ok, true, "a type alone carries no request");
    write(root, "e2e/fixtures.ts", "export const test = 1;\n");
    assert.equal(checkSafeguards(root, "http://127.0.0.1:54321", before)[4].ok, false);
  } finally {
    remove(root);
  }
});

const HEALER = `---
name: playwright-test-healer
description: Use this agent when you need to debug and fix failing Playwright tests
tools: Glob, Grep, Read, Edit, Write, mcp__playwright-test__test_run, mcp__playwright-test__test_debug
model: sonnet
color: red
---

You are the Playwright Test Healer.
`;

test("Playwright's agents are started from its own definitions, with Playwright's tools and no way to run a command", async () => {
  assert.deepEqual(parseDefinition(HEALER), {
    name: "playwright-test-healer",
    definition: {
      description: "Use this agent when you need to debug and fix failing Playwright tests", prompt: "You are the Playwright Test Healer.",
      tools: ["Glob", "Grep", "Read", "Edit", "Write", "mcp__playwright-test__test_run", "mcp__playwright-test__test_debug"], model: "sonnet",
    },
  });
  assert.equal(parseDefinition("no head"), null);

  const root = tempDir();
  try {
    makeProject(root);
    const data = join(root, "data");
    const calls: RunSpec[] = [];
    // Without Playwright in the project there is nothing to ask for the definitions.
    const bare = await new PlaywrightAgents({ repo: root, runner: async () => ({ code: 0, out: "", timedOut: false }), dataFolder: data, playwrightVersion: () => "1.66.1" }).run("planner", "Plan.", () => {});
    assert.deepEqual([bare.ok, bare.problem], [false, "Playwright is not installed in the project folder."]);
    write(root, "node_modules/@playwright/test/cli.js", "// stand-in\n");
    let tools = ["Read", "Glob", "Grep", "Edit", "Write", "mcp__playwright-test__test_run"];
    let servers = [{ name: "playwright-test", status: "connected" }];
    const runner = async (spec: RunSpec) => {
      calls.push(spec);
      if (spec.program === "node") {
        // What "playwright init-agents --loop claude" leaves in the folder it runs in.
        for (const name of ["planner", "generator", "healer"]) write(spec.cwd, `.claude/agents/playwright-test-${name}.md`, HEALER.replace(/healer/g, name));
        return { code: 0, out: "", timedOut: false };
      }
      spec.onLine?.(JSON.stringify({ type: "system", subtype: "init", tools, mcp_servers: servers }));
      spec.onLine?.(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Repaired." }));
      return { code: 0, out: "", timedOut: false };
    };
    const agents = new PlaywrightAgents({ repo: root, runner, dataFolder: data, playwrightVersion: () => "1.66.1" });
    const answer = await agents.run("healer", "Repair the test.", () => {});
    assert.deepEqual([answer.ok, answer.text, answer.problem], [true, "Repaired.", ""]);
    assert.equal(calls[0].program, "node");
    assert.ok(calls[0].args.includes("init-agents") && calls[0].args.includes("claude"));
    assert.ok(!calls[0].cwd.startsWith(join(root, "e2e")) && calls[0].cwd.startsWith(data), "Playwright writes its files into the console's folder, not into the project");
    const claude = calls[1];
    assert.equal(claude.program, "claude");
    assert.equal(claude.cwd, root);
    assert.equal(claude.stdin, "Repair the test.");
    const line = claude.args.join(" ");
    assert.match(line, /^-p --restricted --strict-mcp-config --permission-prompts none --no-session-persistence/);
    assert.match(line, /--agent playwright-test-healer --tools Read,Glob,Grep,Edit,Write --allowedTools mcp__playwright-test --permission-mode acceptEdits$/);
    assert.ok(!/Bash|PowerShell|bypassPermissions/.test(line));
    const config = JSON.parse(readFileSync(claude.args[claude.args.indexOf("--mcp-config") + 1], "utf8")) as { mcpServers: Record<string, { command: string; args: string[] }> };
    assert.deepEqual(Object.keys(config.mcpServers), ["playwright-test"]);
    assert.ok(config.mcpServers["playwright-test"].args.includes("run-test-mcp-server"));

    // The definitions are made once per version of Playwright; the planner gets no tool that changes a file.
    await agents.run("planner", "Plan.", () => {});
    assert.equal(calls.filter((call) => call.program === "node").length, 1);
    assert.match(calls[2].args.join(" "), /--agent playwright-test-planner --tools Read,Glob,Grep --allowedTools/);

    // Playwright's tools did not come up, or a tool that runs commands is there: the agent is stopped at once.
    servers = [{ name: "playwright-test", status: "failed" }];
    const noTools = await agents.run("generator", "Write.", () => {});
    assert.equal(noTools.ok, false);
    assert.match(noTools.problem, /Playwright/);
    servers = [{ name: "playwright-test", status: "connected" }];
    tools = [...tools, "Bash"];
    const shell = await agents.run("generator", "Write.", () => {});
    assert.equal(shell.ok, false);
    assert.match(shell.problem, /Bash/);

    // Without the project's own seed test, Playwright would write one of its own into the project.
    rmSync(join(root, "e2e/seed.spec.ts"));
    const noSeed = await agents.run("planner", "Plan.", () => {});
    assert.equal(noSeed.ok, false);
    assert.match(noSeed.problem, /e2e\/seed\.spec\.ts/);
  } finally {
    remove(root);
  }
});
