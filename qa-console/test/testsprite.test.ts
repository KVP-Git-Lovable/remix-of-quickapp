// The console's own connection to TestSprite, against a stand-in for
// TestSprite's server program (test/fake-mcp.mjs). No credit can be spent here.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner } from "../src/core/exec.ts";
import { findConnection, parseAccount, readLocalSettings, RUN_INSTRUCTION, TestSprite } from "../src/core/testsprite.ts";
import { makeProject, remove, tempDir, write } from "./helpers.ts";

const KEY = "sk-user-FAKEKEYFORTESTS0123456789";
const FAKE = join(import.meta.dirname, "fake-mcp.mjs");

function setUp(extraEnv: Record<string, string> = {}) {
  const root = tempDir();
  const repo = join(root, "project");
  makeProject(repo);
  write(repo, "package.json", JSON.stringify({ name: "app", scripts: { "scrub:tests": "node -e \"\"" } }));
  // Claude Code's settings file, with the connection for this folder (and another folder's, which must not be used).
  const claudeConfig = join(root, "claude.json");
  write(root, "claude.json", JSON.stringify({
    projects: {
      "C:/somewhere/else": { mcpServers: { TestSprite: { command: "npx", args: ["@testsprite/testsprite-mcp@latest"], env: { API_KEY: "sk-user-ANOTHERFOLDERSKEY" } } } },
      [repo.replace(/\\/g, "/").toUpperCase()]: { mcpServers: { other: { command: "x" }, TestSprite: { type: "stdio", command: "cmd", args: ["/c", "npx", "-y", "@testsprite/testsprite-mcp@latest"], env: { API_KEY: KEY } } } },
    },
  }));
  const calls = join(root, "calls.jsonl");
  const secrets: string[] = [];
  const lines: string[] = [];
  const scrubbed: string[] = [];
  const real = createRunner(() => secrets);
  const testsprite = new TestSprite({
    repo, secrets, claudeConfigFile: claudeConfig, env: {},
    runner: async (spec) => { if (spec.program === "npm") { scrubbed.push(spec.args.join(" ")); return { code: 0, out: "", timedOut: false }; } return real(spec); },
    startServer: (key, cwd) => spawn(process.execPath, [FAKE], { cwd, env: { ...process.env, API_KEY: key, EXECUTION_TYPE: "tool", FAKE_MCP_LOG: calls, ...extraEnv }, stdio: ["pipe", "pipe", "pipe"] }),
  });
  const asked = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  return { root, repo, testsprite, secrets, lines, scrubbed, asked, onLine: (line: string) => { lines.push(line); } };
}

function everyFile(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? everyFile(join(dir, entry.name)) : [join(dir, entry.name)]));
}

test("the connection of this folder is found in Claude Code's settings, and only this folder's", () => {
  const { root, repo } = setUp();
  try {
    assert.equal(findConnection(repo, join(root, "claude.json"), {})!.key, KEY);
    assert.equal(findConnection(join(root, "unknown"), join(root, "claude.json"), {}), null);
    assert.equal(findConnection(join(root, "unknown"), join(root, "missing.json"), { TESTSPRITE_API_KEY: "sk-user-FROMENVIRONMENT" })!.key, "sk-user-FROMENVIRONMENT");
  } finally {
    remove(root);
  }
});

test("TestSprite is ready only when it is connected and set up for the read-only port", () => {
  const { root, repo, testsprite, secrets } = setUp();
  try {
    assert.deepEqual([testsprite.state().found, testsprite.state().setUp], [true, false]);
    assert.match(testsprite.state().problem, /Set up TestSprite/);
    write(repo, "testsprite_tests/tmp/config.json", JSON.stringify({ status: "commited", type: "frontend", localEndpoint: "http://localhost:5173/", loginUser: "tester@example.invalid", loginPassword: "hunter2-test" }));
    assert.match(testsprite.state().problem, /another address than the read-only build on port 8080/);
    write(repo, "testsprite_tests/tmp/config.json", JSON.stringify({ status: "init", type: "frontend", localEndpoint: "http://localhost:8080/" }));
    assert.equal(testsprite.state().setUp, false, "settings that were not saved on TestSprite's page do not count");
    write(repo, "testsprite_tests/tmp/config.json", JSON.stringify({ status: "commited", type: "frontend", localEndpoint: "http://localhost:8080/", loginUser: "tester@example.invalid", loginPassword: "hunter2-test" }));
    assert.deepEqual(testsprite.state(), { found: true, setUp: true, problem: "" });
    assert.deepEqual(readLocalSettings(repo).secrets, ["tester@example.invalid", "hunter2-test"]);
    assert.deepEqual([...secrets].sort(), [KEY, "hunter2-test", "tester@example.invalid"].sort(), "the key and the test sign-in are values to hide");
  } finally {
    remove(root);
  }
});

test("the account answer gives the credits and the plan, never the name or the address", async () => {
  const { root, testsprite } = setUp();
  try {
    assert.deepEqual(await testsprite.account(), { credits: 127.8, plan: "Free", problem: "" });
    assert.deepEqual(parseAccount(JSON.stringify({ subPlan: "Paused", credits: 0, paused: true, message: "Billing is paused." })), { credits: 0, plan: "Paused", paused: "Billing is paused." });
    assert.equal(parseAccount(JSON.stringify({ status: "No API Key", message: "No API key found." })).paused, "No API key found.");
  } finally {
    remove(root);
  }
});

test("a run asks TestSprite for the given cases and reads each result", async () => {
  const { root, repo, testsprite, lines, scrubbed, asked, onLine } = setUp();
  try {
    write(repo, "testsprite_tests/tmp/config.json", JSON.stringify({ status: "commited", type: "frontend", localEndpoint: "http://localhost:8080/", loginUser: "tester@example.invalid", loginPassword: "hunter2-test" }));
    write(repo, "testsprite_tests/testsprite-mcp-test-report.md", "| TC001 | ✅ Passed | |\n");
    const outcome = await testsprite.run(["TC001", "TC002", "TC003"], onLine);
    assert.equal(outcome.ok, true, outcome.problem);
    assert.deepEqual(outcome.results, [
      { caseId: "TC001", status: "passed", reason: "", link: "https://www.testsprite.com/dashboard/mcp/tests/p1/t-TC001" },
      { caseId: "TC002", status: "failed", reason: "The list stayed empty after signing in as [hidden]", link: "https://www.testsprite.com/dashboard/mcp/tests/p1/t-TC002" },
      { caseId: "TC003", status: "blocked", reason: 'TestSprite ended this case as "TIMEOUT".', link: "https://www.testsprite.com/dashboard/mcp/tests/p1/t-TC003" },
    ]);
    const call = asked().find((entry) => entry.tool === "testsprite_generate_code_and_execute");
    assert.deepEqual(call.args.testIds, ["TC001", "TC002", "TC003"]);
    assert.equal(call.args.projectPath, repo);
    assert.equal(call.args.additionalInstruction, RUN_INSTRUCTION);
    assert.deepEqual([call.hasKey, call.mode], [true, "tool"], "the key travels in the environment, and results come back as the answer");
    assert.ok(!JSON.stringify(call.args).includes(KEY));
    assert.deepEqual(scrubbed, ["run scrub:tests"], "the sign-in is taken out of the generated files after every run");
    assert.ok(lines.some((line) => line.includes("started with key [hidden]")), "what the program prints is shown without the key");
    assert.ok(!lines.join("\n").includes(KEY));
    assert.ok(existsSync(join(repo, "testsprite_tests/testsprite-mcp-test-report.md")));
    // Nothing the console itself wrote holds the key.
    for (const file of everyFile(repo)) assert.ok(!readFileSync(file, "utf8").includes(KEY), file);
  } finally {
    remove(root);
  }
});

test("a run that TestSprite refuses gives no results and names no key", async () => {
  const { root, repo, testsprite, onLine } = setUp({ FAKE_MCP_FAIL: "1" });
  try {
    assert.equal((await testsprite.run(["TC001"], onLine)).ok, false, "not set up yet");
    write(repo, "testsprite_tests/tmp/config.json", JSON.stringify({ status: "commited", type: "frontend", localEndpoint: "http://localhost:8080/" }));
    const outcome = await testsprite.run(["TC001"], onLine);
    assert.deepEqual(outcome, { ok: false, problem: "TestSprite could not run the cases: Failed to generate and execute tests: no credits for key [hidden]", results: [] });
    assert.deepEqual(await testsprite.run([], onLine), { ok: true, problem: "", results: [] });
  } finally {
    remove(root);
  }
});

test("cases for a feature are written in a folder of the console's own, from the description and the summary", async () => {
  const { root, repo, testsprite, asked, onLine } = setUp();
  try {
    const before = readFileSync(join(repo, "testsprite_tests/testsprite_frontend_test_plan.json"), "utf8");
    const workFolder = join(root, "data", "feature-work", "check-1");
    const outcome = await testsprite.generate({ workFolder, codeSummary: 'version: "2"\ntype: frontend\nfeatures: []\n', description: "Totals show two decimals." }, onLine);
    assert.equal(outcome.ok, true, outcome.problem);
    assert.deepEqual(outcome.cases.map((item) => [item.id, item.title, item.description]), [["TC001", "Written from the description", "Totals show two decimals."]]);
    assert.deepEqual(asked().map((entry) => [entry.tool, entry.args.projectPath]), [
      ["testsprite_generate_standardized_prd", workFolder], ["testsprite_generate_frontend_test_plan", workFolder],
    ]);
    assert.equal(readFileSync(join(repo, "testsprite_tests/testsprite_frontend_test_plan.json"), "utf8"), before, "the project's plan is not touched here");
    const config = JSON.parse(readFileSync(join(workFolder, "testsprite_tests/tmp/config.json"), "utf8"));
    assert.deepEqual(Object.keys(config).sort(), ["localEndpoint", "scope", "status", "type"], "the work folder holds no sign-in");
    for (const file of everyFile(workFolder)) assert.ok(!readFileSync(file, "utf8").includes(KEY), file);
  } finally {
    remove(root);
  }
});
