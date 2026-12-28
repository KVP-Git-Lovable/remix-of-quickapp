// Reading TestSprite's files, working out pages, the record and its daily copy.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { backUp, backupDue, backupName, dayOf, listBackups } from "../src/core/backup.ts";
import { caseIdOfTitle, pagesOfCase, parseReport, plain, readPlan, readRunResults } from "../src/core/cases.ts";
import { commandLine, redact } from "../src/core/exec.ts";
import { affectedPages, codeBehind, importsOf, matchesRoute, parseRoutes, readAppMap } from "../src/core/pages.ts";
import { RecordStore, remember, toCsv, toJson } from "../src/core/records.ts";
import { builtFromProject, looksLikeProject, normalise, DEFAULT_SETTINGS, SettingsStore } from "../src/core/settings.ts";
import { affectsApp, buildCases } from "../src/core/view.ts";
import { APP_TSX, makeProject, PLAN, remove, tempDir, write } from "./helpers.ts";

test("the plan is read as cases, and a broken plan is explained", () => {
  const root = tempDir();
  try {
    assert.match(readPlan(root).problem, /not written a plan yet/);
    makeProject(root);
    const plan = readPlan(root);
    assert.equal(plan.problem, "");
    assert.deepEqual(plan.cases.map((item) => item.id), ["TC001", "TC002", "TC003"]);
    assert.equal(plan.cases[0].steps.length, 3);
    write(root, "testsprite_tests/testsprite_frontend_test_plan.json", "{ not json");
    assert.match(readPlan(root).problem, /not valid JSON/);
  } finally {
    remove(root);
  }
});

test("placeholders in a step are named for what they stand for", () => {
  assert.equal(plain("Fill in password with {{LOGIN_PASSWORD}}"), "Fill in password with the test password");
  assert.equal(plain("Navigate to http://localhost:8080/auth"), "Navigate to /auth");
});

test("a result belongs to the case its title starts with", () => {
  assert.equal(caseIdOfTitle("TC012-Create a beat from My Beats"), "TC012");
  assert.equal(caseIdOfTitle("tc7 Something"), "TC7");
  assert.equal(caseIdOfTitle("Create a beat"), null);
});

test("TestSprite's last run is read without its code or its sign-in", () => {
  const root = tempDir();
  try {
    write(root, "testsprite_tests/tmp/test_results.json", JSON.stringify([
      { title: "TC002-Create a beat", testStatus: "FAILED", testError: "The beat was not listed.", code: "password = 'x'", modified: "2026-12-22T10:26:54.064Z", portalUrl: "https://www.testsprite.com/dashboard/x" },
      { title: "TC001-Sign in", testStatus: "PASSED", testError: "", portalUrl: "https://evil.example/x" },
      { title: "No number", testStatus: "PASSED" },
    ]));
    const results = readRunResults(root);
    assert.equal(results.size, 2);
    assert.deepEqual(results.get("TC002"), {
      status: "failed", note: "The beat was not listed.", at: "2026-12-22T10:26:54.064Z", source: "testsprite", link: "https://www.testsprite.com/dashboard/x",
    });
    assert.equal(results.get("TC001")!.link, "", "a link that is not TestSprite's own is dropped");
    assert.ok(!JSON.stringify([...results]).includes("password"));
  } finally {
    remove(root);
  }
});

test("the written report gives a status and a note per case", () => {
  const report = parseReport([
    "| Test | Status | Notes |", "|---|---|---|",
    "| TC001 Sign in and reach the dashboard | ✅ Passed | |",
    "| TC006 Save with valid details is held back | ⛔ Blocked | The form needs a beat. |",
    "| TC022 Empty state | ❌ Failed | The account has pending payments. |",
    "| Sign-in | 5 | 5 | 0 | 0 |",
  ].join("\n"));
  assert.equal(report.get("TC001")!.status, "passed");
  assert.deepEqual([report.get("TC006")!.status, report.get("TC006")!.note], ["blocked", "The form needs a beat."]);
  assert.equal(report.get("TC022")!.status, "failed");
  assert.equal(report.size, 3);
});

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

test("a case covers the pages of its area and the addresses its steps name", () => {
  const root = tempDir();
  try {
    makeProject(root);
    const map = readAppMap(root);
    assert.deepEqual(pagesOfCase(PLAN[0], map.routes), ["/auth", "/dashboard"]);
    // Signing in first does not make the sign-in page a subject of the case.
    assert.deepEqual(pagesOfCase(PLAN[1], map.routes), ["/my-beats", "/create-beat"]);
    assert.deepEqual(pagesOfCase({ ...PLAN[2], category: "Something new", steps: [{ type: "action", description: "Open /beat/7 and /nowhere" }] }, map.routes), ["/beat/:id"]);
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

test("what the console remembers is worked out from the record", () => {
  const at = (minute: number) => `2026-12-24T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const memory = remember([
    { seq: 1, at: at(0), type: "check_started", checkId: "c1", text: "" },
    { seq: 2, at: at(1), type: "case_result", checkId: "c1", caseId: "TC001", text: "", data: { status: "failed", head: "h1", reason: "No message", link: "" } },
    { seq: 3, at: at(2), type: "decision", checkId: "c1", caseId: "TC001", text: "", data: { decision: "decline", note: "later" } },
    { seq: 4, at: at(3), type: "decision", caseId: "TC002", text: "", data: { decision: "ignore", note: "known" } },
    { seq: 5, at: at(4), type: "decision", caseId: "TC003", text: "", data: { decision: "ignore", note: "" } },
    { seq: 6, at: at(5), type: "decision", caseId: "TC003", text: "", data: { decision: "unignore", note: "" } },
    { seq: 7, at: at(6), type: "fix_accepted", caseId: "TC004", text: "", data: { commit: "abc123", summary: "Shows the message", files: ["src/a.ts"], rounds: 2 } },
    { seq: 8, at: at(7), type: "fix_discarded", caseId: "TC005", text: "", data: { reason: "Wrong place", rounds: 5 } },
    { seq: 9, at: at(8), type: "cases_generated", checkId: "c1", text: "", data: { caseIds: ["TC027"], description: "Refunds" } },
    { seq: 10, at: at(9), type: "check_finished", checkId: "c1", text: "" },
  ]);
  assert.deepEqual(memory.results.get("TC001"), { status: "failed", at: at(1), checkId: "c1", head: "h1", uncommitted: false, reason: "No message", link: "" });
  assert.equal(memory.declined.get("TC001")!.note, "later");
  assert.deepEqual([...memory.ignored.keys()], ["TC002"]);
  assert.equal(memory.fixes.get("TC004")![0].commit, "abc123");
  assert.equal(memory.lastFixAt, at(6));
  assert.equal(memory.discarded.get("TC005")![0].reason, "Wrong place");
  assert.equal(memory.generated.get("TC027")!.description, "Refunds");
  assert.deepEqual(memory.lastCheck, { id: "c1", at: at(0), finishedAt: at(9) });

  // Decline lasts for one check; ignore lasts until it is taken back.
  const next = remember([
    { seq: 1, at: at(0), type: "decision", caseId: "TC001", text: "", data: { decision: "decline" } },
    { seq: 2, at: at(1), type: "decision", caseId: "TC002", text: "", data: { decision: "ignore" } },
    { seq: 3, at: at(2), type: "check_started", checkId: "c2", text: "" },
  ]);
  assert.equal(next.declined.size, 0);
  assert.equal(next.ignored.size, 1);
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

test("each case shows the newest thing known about it", () => {
  const root = tempDir();
  try {
    makeProject(root);
    const plan = readPlan(root).cases;
    const map = readAppMap(root);
    const memory = remember([
      { seq: 1, at: "2026-12-24T10:00:00.000Z", type: "case_result", checkId: "c1", caseId: "TC001", text: "", data: { status: "passed", head: "h1" } },
      { seq: 2, at: "2026-12-24T10:01:00.000Z", type: "decision", caseId: "TC003", text: "", data: { decision: "ignore", note: "known" } },
      { seq: 3, at: "2026-12-24T10:02:00.000Z", type: "fix_accepted", caseId: "TC002", text: "", data: { fixId: "f1", commit: "abc12345", summary: "Fix TC002: Create a beat", files: ["src/pages/MyBeats.tsx"], rounds: 1 } },
    ]);
    const input = {
      plan, map, memory,
      runResults: new Map([["TC001", { status: "failed" as const, note: "old", at: null, source: "testsprite" as const, link: "" }], ["TC002", { status: "failed" as const, note: "Not listed", at: "2026-12-22T10:00:00Z", source: "testsprite" as const, link: "" }]]),
      report: new Map([["TC002", { status: "passed" as const, note: "", at: null, source: "report" as const, link: "" }], ["TC003", { status: "blocked" as const, note: "No retailer", at: null, source: "report" as const, link: "" }]]),
      head: "h1", appChanged: false,
    };
    const [one, two, three] = buildCases(input);
    assert.deepEqual([one.status, one.source, one.current], ["passed", "console", true]);
    assert.deepEqual([two.status, two.source, two.reason], ["failed", "testsprite", "Not listed"]);
    assert.deepEqual([three.status, three.source, three.decision, three.decisionNote], ["blocked", "report", "ignored", "known"]);
    assert.deepEqual(one.does, ["Navigate to /auth", "Fill in password with the test password"]);
    assert.deepEqual(one.expects, ["Verify the dashboard is shown"]);
    // Where a fix would be made: the file of each page the case covers, with the parts only that page uses.
    assert.deepEqual(one.code, [{ page: "/auth", file: "src/pages/AuthPage.tsx", parts: [{ path: "src/lib/auth.ts", pages: 1 }], more: 0 }]);
    assert.deepEqual(two.code.map((entry) => entry.file), ["src/pages/MyBeats.tsx"]);
    assert.deepEqual(buildCases({ ...input, fixable: (path) => !path.endsWith("auth.ts") })[0].code[0].parts, []);
    // An accepted fix is remembered with the files it changed.
    assert.deepEqual(two.fixes.map((fix) => [fix.commit, fix.files]), [["abc12345", ["src/pages/MyBeats.tsx"]]]);
    // The same result is no longer current once the code moved on or has changes that are not committed.
    assert.equal(buildCases({ ...input, head: "h2" })[0].current, false);
    assert.equal(buildCases({ ...input, appChanged: true })[0].current, false);
  } finally {
    remove(root);
  }
});

test("only files of the app count as changes a test would see", () => {
  assert.ok(affectsApp("src/pages/Cart.tsx"));
  assert.ok(affectsApp("package.json"));
  assert.ok(!affectsApp("testsprite_tests/TC001_x.py"));
  assert.ok(!affectsApp(".claude/launch.json"));
  assert.ok(!affectsApp("qa-console/src/main/main.ts"));
  assert.ok(!affectsApp("README.md"));
  assert.ok(!existsSync("this-file-does-not-exist"));
});
