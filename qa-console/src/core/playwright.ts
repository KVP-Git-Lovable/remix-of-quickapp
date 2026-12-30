// How the console uses Playwright, the only source of tests.
//
// Playwright is started as a program (npx playwright ...) in the project
// folder, with the project's own settings file (e2e/playwright.config.ts):
//   - `test --list` tells which tests exist;
//   - `test` runs them against the test copy of the app and the local test
//     database, and writes its results as a JSON file the console reads;
//   - `trace` reads the step trace Playwright keeps for a failed test;
//   - `show-trace` opens Playwright's own viewer for it.
//
// The safeguards are the project's and stay as they are: the settings file
// starts the app on 127.0.0.1 only, e2e/global-setup.ts refuses a database that
// is not on this PC, and e2e/fixtures.ts stops every request that leaves this
// PC. The console adds its own look at them before a run (stack.ts).
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { readProjectFile } from "./coverage.ts";
import { plainArg, redact, startServer, stripAnsi, type Runner, type Server } from "./exec.ts";

/**
 * Test files Playwright runs side by side, when the project asks for more than one
 * ("testsAtATime" in its own file). The tests of one file stay in their order. Without
 * the setting nothing is passed and the project's Playwright settings decide: one by one.
 */
export function sideBySide(repo: string): string[] {
  const count = readProjectFile(repo).testsAtATime;
  return count > 1 ? [`--workers=${count}`] : [];
}

export const E2E_DIR = "e2e";
export const E2E_CONFIG = "e2e/playwright.config.ts";
/** The file Playwright's agents start from: a signed-in sales rep on the local test database. */
export const SEED_FILE = "e2e/seed.spec.ts";
/** Where tests generated in this console go, one folder per area. */
export const GENERATED_DIR = "e2e/generated";
/** Where approved test plans are kept, one file per area. */
export const PLANS_DIR = "e2e/plans";

export interface PwTest {
  /** The console's own name for the test: it stays the same while file, group and title stay. */
  id: string;
  /** From the project folder, with forward slashes. */
  file: string;
  line: number;
  title: string;
  /** The groups it is written in ("" when none). */
  group: string;
}

export interface Evidence {
  /** The folder under the console's evidence folder, "<run>/<test>". */
  folder: string;
  /** File names in that folder. */
  screenshots: string[];
  video: string;
  trace: string;
  steps: { text: string; failed: boolean }[];
}

export interface PwResult {
  id: string;
  status: "passed" | "failed" | "blocked";
  reason: string;
  seconds: number;
  evidence: Evidence | null;
}

export interface RunRequest {
  /** A name for this run; its evidence is kept under it. Letters, digits, - and _ only. */
  runId: string;
  /** The tests to run; null for every test. */
  tests: readonly PwTest[] | null;
  /** For a run of every test: how many there are, so a large set gets the time it needs. */
  expected?: number;
  /** Files of which every test is wanted: such a file is named once, not test by test. */
  wholeFiles?: readonly string[];
}

/**
 * The tests of a run as the lines of a Playwright test list (--test-list): a
 * file alone for a whole file, else the file with the groups and the title of
 * one test. A list is a file, so a run of many tests does not hit the length a
 * command line may have. null when a name cannot be written in such a list.
 */
export function testListLines(tests: readonly PwTest[], wholeFiles: readonly string[] = []): string[] | null {
  const whole = new Set(wholeFiles);
  const lines = new Set<string>();
  for (const test of tests) {
    if (!test.file.startsWith(`${E2E_DIR}/`)) return null;
    // The list names a file from the folder of the tests, as Playwright does.
    const file = test.file.slice(E2E_DIR.length + 1);
    if (/[\u203A>\r\n#]|:\d+$/.test(file) || file.startsWith("[") || file !== file.trim()) return null;
    if (whole.has(test.file)) { lines.add(file); continue; }
    const names = [...(test.group ? test.group.split(" \u203A ") : []), test.title];
    if (names.some((name) => name === "" || name !== name.trim() || /[\u203A\r\n]/.test(name))) return null;
    lines.add([file, ...names].join(" \u203A "));
  }
  return [...lines];
}

export interface RunOutcome {
  /** False when the run itself broke (the app did not start, the database was not there). */
  ok: boolean;
  problem: string;
  results: PwResult[];
  seconds: number;
}

export interface PlaywrightState { found: boolean; version: string; problem: string }

/** What the console needs from Playwright. Tests replace it with a stand-in. */
export interface PlaywrightPort {
  state(): Promise<PlaywrightState>;
  list(): Promise<{ ok: boolean; problem: string; tests: PwTest[] }>;
  /** `onResult` is called for each test as soon as Playwright prints how it ended. */
  run(request: RunRequest, onLine: (line: string) => void, signal?: AbortSignal, onResult?: (id: string, passed: boolean | null) => void): Promise<RunOutcome>;
  /** Opens Playwright's own viewer for a kept step trace. */
  showTrace(file: string): Promise<{ ok: boolean; message: string }>;
  stop(): Promise<void>;
}

export function testId(file: string, group: string, title: string): string {
  return `pw-${createHash("sha1").update(`${file}\n${group}\n${title}`).digest("hex").slice(0, 12)}`;
}

// --- Playwright's JSON report ---------------------------------------------------------------

interface JsonRun {
  status?: string;
  duration?: number;
  error?: { message?: string };
  errors?: { message?: string }[];
  attachments?: { name?: string; contentType?: string; path?: string }[];
}
interface JsonTest { status?: string; results?: JsonRun[] }
interface JsonSpec { title?: string; file?: string; line?: number; tests?: JsonTest[] }
interface JsonSuite { title?: string; file?: string; specs?: JsonSpec[]; suites?: JsonSuite[] }
export interface JsonReport { config?: { rootDir?: string }; suites?: JsonSuite[]; errors?: { message?: string }[] }

interface Found { test: PwTest; entry: JsonTest | null }

function slashes(path: string): string {
  return path.replace(/\\/g, "/");
}

function walk(report: JsonReport, repo: string): Found[] {
  const root = report.config?.rootDir ?? join(repo, E2E_DIR);
  const found: Found[] = [];
  const visit = (suite: JsonSuite, groups: string[]) => {
    for (const spec of suite.specs ?? []) {
      if (!spec.file || !spec.title) continue;
      const file = slashes(relative(repo, isAbsolute(spec.file) ? spec.file : join(root, spec.file)));
      const group = groups.join(" › ");
      found.push({ test: { id: testId(file, group, spec.title), file, line: spec.line ?? 1, title: spec.title, group }, entry: spec.tests?.[0] ?? null });
    }
    for (const child of suite.suites ?? []) visit(child, [...groups, child.title ?? ""].filter(Boolean));
  };
  // The outermost suites are the files; their names are not groups.
  for (const fileSuite of report.suites ?? []) visit(fileSuite, []);
  return found;
}

/** The tests a `--list` report names. */
export function parseList(report: JsonReport, repo: string): PwTest[] {
  return walk(report, repo).map((item) => item.test);
}

function reasonOf(run: JsonRun | undefined): string {
  const messages = [run?.error?.message, ...(run?.errors ?? []).map((error) => error.message)].filter((text): text is string => Boolean(text));
  const unique = [...new Set(messages.map((text) => stripAnsi(text).trim()))];
  return unique.join("\n\n").split(/\r?\n/).slice(0, 40).join("\n").slice(0, 4_000);
}

export interface RawResult { test: PwTest; status: PwResult["status"]; reason: string; seconds: number; attachments: { name: string; path: string }[] }

/** What each test of a run report ended as. */
export function parseResults(report: JsonReport, repo: string): RawResult[] {
  return walk(report, repo).map(({ test, entry }) => {
    const runs = entry?.results ?? [];
    const last = runs[runs.length - 1];
    let status: PwResult["status"] = "blocked";
    let reason = "";
    if (entry?.status === "expected" && last?.status === "passed") {
      status = "passed";
    } else if (entry?.status === "flaky") {
      status = "failed";
      reason = `It failed and then passed when Playwright tried it again: it is unreliable.\n${reasonOf(runs[0])}`;
    } else if (entry?.status === "unexpected") {
      status = "failed";
      reason = reasonOf(last) || (last?.status === "timedOut" ? "It did not finish within the time a test is given." : "It failed without a message.");
    } else {
      reason = last?.status === "interrupted" ? "The run was broken off before this test finished."
        : "It did not run: it is switched off in its file, an earlier test of its group failed, or the run broke off.";
    }
    const attachments = (last?.attachments ?? []).filter((item) => item.name && item.path).map((item) => ({ name: item.name!, path: item.path! }));
    return { test, status, reason, seconds: Math.round((last?.duration ?? 0) / 100) / 10, attachments };
  });
}

/** A line of Playwright's list reporter: "  ok  3 [chromium] › e2e\x.spec.ts:6:3 › group › title (7.1s)". */
export function parseProgress(line: string): { file: string; line: number; passed: boolean | null } | null {
  const match = /^\s*(ok|x|-|✓|✘|×)\s+\d+\s.*?›\s+(\S+?\.spec\.[a-z]+):(\d+):\d+\s+›/u.exec(line);
  if (!match) return null;
  return { file: slashes(match[2]), line: Number(match[3]), passed: match[1] === "ok" || match[1] === "✓" ? true : match[1] === "-" ? null : false };
}

// --- step traces ------------------------------------------------------------------------------

const NOT_A_STEP = /^(Continue request|Abort request|Fulfill request|Fallback request|Route requests|Unroute|Fixture |Before Hooks|After Hooks|Launch browser|Create context|Create page|Close context|Close page|Worker Cleanup|Attach |Set viewport)/;

/** The steps a person would recognise, from what `playwright trace actions --json` printed. */
export function parseSteps(json: string, secrets: readonly string[] = []): Evidence["steps"] {
  let actions: { title?: unknown; status?: unknown }[];
  try {
    const parsed: unknown = JSON.parse(json.slice(json.indexOf("[")));
    actions = Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
  const steps: Evidence["steps"] = [];
  for (const action of actions) {
    let title = typeof action.title === "string" ? action.title.replace(/\s+/g, " ").trim() : "";
    if (!title || NOT_A_STEP.test(title)) continue;
    // What is typed into a password field is never shown, whatever it is.
    if (/^(Fill|Type|Press sequentially) "/.test(title) && /passw/i.test(title)) title = title.replace(/^(\w+(?: \w+)?) "(?:[^"\\]|\\.)*"/, '$1 "(hidden)"');
    steps.push({ text: redact(title, secrets).slice(0, 300), failed: action.status === "failed" });
  }
  return steps.slice(0, 120);
}

// --- the real thing -----------------------------------------------------------------------------

export interface PlaywrightOptions {
  repo: string;
  runner: Runner;
  /** Where run reports and evidence are kept: the console's own folder, never the project. */
  dataFolder: string;
  secrets: () => readonly string[];
}

const KEEP_RUNS = 40;

export function evidenceRoot(dataFolder: string): string {
  return join(dataFolder, "evidence");
}

export class Playwright implements PlaywrightPort {
  readonly #o: PlaywrightOptions;
  #viewer: Server | null = null;

  constructor(options: PlaywrightOptions) {
    this.#o = options;
  }

  async state(): Promise<PlaywrightState> {
    if (!existsSync(join(this.#o.repo, "node_modules", "@playwright", "test"))) {
      return { found: false, version: "", problem: "Playwright is not installed in the project folder. Run \"npm install --legacy-peer-deps\" there once." };
    }
    const asked = await this.#o.runner({ program: "npx", args: ["--no-install", "playwright", "--version"], cwd: this.#o.repo, timeoutMs: 60_000 });
    const version = /\d+\.\d+\.\d+/.exec(asked.out)?.[0] ?? "";
    return asked.code === 0 && version
      ? { found: true, version, problem: "" }
      : { found: false, version: "", problem: "Playwright did not answer. Run \"npm install --legacy-peer-deps\" in the project folder once." };
  }

  #reportFile(name: string): string {
    const folder = join(this.#o.dataFolder, "runs");
    mkdirSync(folder, { recursive: true });
    return join(folder, `${name}.json`);
  }

  #read(file: string): JsonReport | null {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as JsonReport;
    } catch {
      return null;
    }
  }

  async list(): Promise<{ ok: boolean; problem: string; tests: PwTest[] }> {
    const file = this.#reportFile("list");
    rmSync(file, { force: true });
    const ran = await this.#o.runner({
      program: "npx", args: ["--no-install", "playwright", "test", "--config", E2E_CONFIG, "--list", "--reporter=json"], cwd: this.#o.repo,
      env: { PLAYWRIGHT_JSON_OUTPUT_FILE: file }, timeoutMs: 5 * 60_000,
    });
    const report = this.#read(file);
    if (!report) return { ok: false, problem: `Playwright could not list the tests: ${tail(ran.out, 6) || "no answer"}`, tests: [] };
    const problems = (report.errors ?? []).map((error) => stripAnsi(error.message ?? "").split(/\r?\n/)[0]).filter(Boolean);
    return { ok: problems.length === 0, problem: problems.length > 0 ? `Playwright cannot read a test file: ${problems.slice(0, 3).join("; ")}` : "", tests: parseList(report, this.#o.repo) };
  }

  async run(request: RunRequest, onLine: (line: string) => void, signal?: AbortSignal, onResult?: (id: string, passed: boolean | null) => void): Promise<RunOutcome> {
    const { repo } = this.#o;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(request.runId)) return { ok: false, problem: "The name of the run is not usable.", results: [], seconds: 0 };
    const file = this.#reportFile(request.runId);
    rmSync(file, { force: true });
    const wanted = request.tests;
    if (wanted !== null && wanted.length === 0) return { ok: true, problem: "", results: [], seconds: 0 };
    // The wanted tests go to Playwright as a list in a file of the console's own folder. A title never becomes
    // part of a command. Where a name cannot be written in a list, a test is named by its file and line instead.
    let filters: string[] = [];
    const listFile = this.#reportFile(`${request.runId}.tests`).replace(/\.json$/, ".txt");
    if (wanted !== null) {
      const lines = testListLines(wanted, request.wholeFiles);
      if (lines && plainArg(listFile)) {
        writeFileSync(listFile, `${lines.join("\n")}\n`, "utf8");
        filters = ["--test-list", listFile];
      } else {
        filters = [...new Set(wanted.map((test) => `${test.file.replace(/^e2e\//, "")}:${test.line}`))];
      }
    }
    const known = new Map((wanted ?? []).map((test) => [`${test.file}:${test.line}`, test.id]));
    const started = Date.now();
    const count = wanted === null ? Math.max(60, request.expected ?? 0) : wanted.length;
    const ran = await this.#o.runner({
      program: "npx", args: ["--no-install", "playwright", "test", "--config", E2E_CONFIG, "--reporter=list,json", ...sideBySide(repo), ...filters], cwd: repo,
      env: { PLAYWRIGHT_JSON_OUTPUT_FILE: file, PLAYWRIGHT_HTML_OPEN: "never" },
      timeoutMs: (10 + count * 3) * 60_000, signal,
      onLine: (line) => {
        onLine(line);
        const progress = parseProgress(line);
        if (!progress || !onResult) return;
        const path = progress.file.startsWith(`${E2E_DIR}/`) ? progress.file : `${E2E_DIR}/${progress.file}`;
        const id = known.get(`${path}:${progress.line}`);
        if (id) onResult(id, progress.passed);
      },
    });
    const seconds = Math.round((Date.now() - started) / 1000);
    rmSync(listFile, { force: true });
    if (signal?.aborted) return { ok: false, problem: "Stopped.", results: [], seconds };
    if (ran.timedOut) return { ok: false, problem: "Playwright did not finish in time and was stopped.", results: [], seconds };
    const report = this.#read(file);
    if (!report) return { ok: false, problem: `Playwright ended without results: ${tail(ran.out, 8) || "it printed nothing"}`, results: [], seconds };
    const raw = parseResults(report, repo);
    const broke = (report.errors ?? []).map((error) => stripAnsi(error.message ?? "").trim()).filter(Boolean);
    if (raw.length === 0 || (broke.length > 0 && raw.every((item) => item.status === "blocked"))) {
      return { ok: false, problem: `The run did not get to the tests: ${(broke.join("\n") || tail(ran.out, 8) || "no test fitted").slice(0, 1_500)}`, results: [], seconds };
    }
    const results: PwResult[] = [];
    let traces = 0;
    for (const item of raw) {
      let evidence: Evidence | null = null;
      if (item.status !== "passed" && item.attachments.length > 0) {
        evidence = this.#keep(request.runId, item);
        if (evidence?.trace && traces < 25) {
          traces += 1;
          evidence.steps = await this.#steps(join(evidenceRoot(this.#o.dataFolder), evidence.folder), evidence.trace);
        }
      }
      results.push({ id: item.test.id, status: item.status, reason: redact(item.reason, this.#o.secrets()), seconds: item.seconds, evidence });
    }
    this.#prune();
    return { ok: true, problem: "", results, seconds };
  }

  /** Copies what Playwright kept of a failure out of the project folder: the next run empties that folder. */
  #keep(runId: string, item: RawResult): Evidence | null {
    const folder = `${runId}/${item.test.id}`;
    const target = join(evidenceRoot(this.#o.dataFolder), runId, item.test.id);
    const evidence: Evidence = { folder, screenshots: [], video: "", trace: "", steps: [] };
    const output = resolve(this.#o.repo, "test-results");
    try {
      mkdirSync(target, { recursive: true });
      for (const attachment of item.attachments) {
        // Only files Playwright wrote into its own results folder are taken.
        const source = resolve(attachment.path);
        if (!source.startsWith(output) || !existsSync(source) || statSync(source).size > 300 * 1024 * 1024) continue;
        const ending = extname(source).toLowerCase();
        if (attachment.name === "screenshot" && (ending === ".png" || ending === ".jpg" || ending === ".jpeg") && evidence.screenshots.length < 6) {
          const name = `screenshot-${evidence.screenshots.length + 1}${ending}`;
          copyFileSync(source, join(target, name));
          evidence.screenshots.push(name);
        } else if (attachment.name === "video" && ending === ".webm" && !evidence.video) {
          copyFileSync(source, join(target, "video.webm"));
          evidence.video = "video.webm";
        } else if (attachment.name === "trace" && ending === ".zip" && !evidence.trace) {
          copyFileSync(source, join(target, "trace.zip"));
          evidence.trace = "trace.zip";
        }
      }
    } catch {
      return null;
    }
    return evidence.screenshots.length > 0 || evidence.video || evidence.trace ? evidence : null;
  }

  /** Reads the steps of a kept trace with Playwright's own trace command. */
  async #steps(folder: string, trace: string): Promise<Evidence["steps"]> {
    const { runner } = this.#o;
    const playwright = ["--prefix", this.#o.repo, "--no-install", "playwright", "trace"];
    try {
      const opened = await runner({ program: "npx", args: [...playwright, "open", trace], cwd: folder, timeoutMs: 120_000 });
      if (opened.code !== 0) return [];
      const listed = await runner({ program: "npx", args: [...playwright, "actions", "--json"], cwd: folder, timeoutMs: 120_000 });
      return listed.code === 0 ? parseSteps(listed.out, this.#o.secrets()) : [];
    } finally {
      await runner({ program: "npx", args: [...playwright, "close"], cwd: folder, timeoutMs: 60_000 }).catch(() => {});
      rmSync(join(folder, ".playwright-cli"), { recursive: true, force: true });
    }
  }

  /** Keeps the evidence and reports of the newest runs only. */
  #prune(): void {
    for (const folder of [evidenceRoot(this.#o.dataFolder), join(this.#o.dataFolder, "runs")]) {
      try {
        const entries = readdirSync(folder).map((name) => ({ name, at: statSync(join(folder, name)).mtimeMs })).sort((a, b) => b.at - a.at);
        for (const entry of entries.slice(KEEP_RUNS)) rmSync(join(folder, entry.name), { recursive: true, force: true });
      } catch { /* nothing kept yet */ }
    }
  }

  async showTrace(file: string): Promise<{ ok: boolean; message: string }> {
    if (!existsSync(file)) return { ok: false, message: "The step trace of this run is no longer kept." };
    await this.stop();
    this.#viewer = startServer({ program: "npx", args: ["--no-install", "playwright", "show-trace", file], cwd: this.#o.repo }, this.#o.secrets);
    return { ok: true, message: "" };
  }

  async stop(): Promise<void> {
    const viewer = this.#viewer;
    this.#viewer = null;
    await viewer?.stop().catch(() => {});
  }
}

function tail(output: string, count: number): string {
  return output.split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim() && !/Supabase CLI|updating regularly|DEP0190|trace-deprecation/.test(line)).slice(-count).join("\n");
}
