// How the console reaches TestSprite.
//
// TestSprite is connected to Claude Code through its MCP server, with a key
// that Claude Code keeps in its own settings file for this project folder. The
// console uses that same connection: it starts the same server program, hands
// it the key in the environment of that one start, and asks it to do what a
// person would ask Claude Code to ask it. The key is held in memory only: it
// is never written to a file, a log or the record, and it is taken out of
// everything TestSprite's program prints.
//
// TestSprite writes the test cases and the test code. The console only asks it
// to write them and to run them, and reads the results.
//
// The server program is started with EXECUTION_TYPE=tool. In that mode (it is
// part of TestSprite's program, see generateCodeAndExecuteMCP in it) a run
// happens inside the one request and its results come back as the answer. The
// other mode, made for an editor's terminal, writes the key to a hand-over file
// and keeps a process alive for an hour after the run.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { caseIdOfTitle, PLAN_FILE, readPlan, REPORT_FILE, RESULTS_FILE, TESTSPRITE_CONFIG_FILE, type PlanCase } from "./cases.ts";
import { commandLine, redact, stopTree, stripAnsi, type Runner } from "./exec.ts";
import { READONLY_PORT } from "./settings.ts";

export interface CaseRunResult {
  caseId: string;
  status: "passed" | "failed" | "blocked";
  /** TestSprite's own words for why it failed or could not run. */
  reason: string;
  link: string;
}

export interface RunOutcome {
  /** False when the run itself did not happen (no connection, no credits, a crash): no case has a result then. */
  ok: boolean;
  problem: string;
  results: CaseRunResult[];
}

export interface GenerateInput {
  /** An empty folder of the console's own, outside the project, that TestSprite works in. */
  workFolder: string;
  /** The summary of the changed code, in TestSprite's format (written by Claude Code). */
  codeSummary: string;
  /** What the feature should do, in the user's words. */
  description: string;
}

export interface GenerateOutcome { ok: boolean; problem: string; cases: PlanCase[] }

export interface TestSpriteState { found: boolean; setUp: boolean; problem: string }
export interface TestSpriteAccount { credits: number | null; plan: string; problem: string }

/** What the check needs from TestSprite. Tests replace it with a stand-in. */
export interface TestSpritePort {
  state(): TestSpriteState;
  account(): Promise<TestSpriteAccount>;
  /** Opens TestSprite's own page where the test sign-in for this folder is entered, once. */
  setUp(onLine: (line: string) => void): Promise<{ ok: boolean; message: string }>;
  /** Runs the given cases (three at most) against the read-only build. */
  run(caseIds: string[], onLine: (line: string) => void): Promise<RunOutcome>;
  /** Has TestSprite write cases for a described change. Nothing in the project folder is touched. */
  generate(input: GenerateInput, onLine: (line: string) => void): Promise<GenerateOutcome>;
  /** Stops a request that is under way. */
  stop(): void;
}

export const TESTSPRITE_PACKAGE = "@testsprite/testsprite-mcp@latest";

/** What TestSprite is told with every run. It is the same for every case and names no record of a customer. */
export const RUN_INSTRUCTION = [
  `This is the read-only test session of QuickApp, served at http://localhost:${READONLY_PORT}.`,
  'Before typing anything, confirm that the page title starts with "[Read-only test]" and that the button with id read-only-session-banner shows "Read-only test session". Stop the test if either is missing.',
  "Sign in once with the given test sign-in and stay inside this app: open no other site.",
  "Saving is held back on purpose in this session. A save that is held back is the expected result, not a failure.",
  "A short pop-up message disappears after about four seconds: read the page immediately after an action that should show one.",
  "Never write the name, phone number or address of a customer, a retailer or a person into a result. Describe a record by its place in the list.",
].join(" ");

interface ServerConfig { key: string }

function normalisePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function isTestSpriteServer(name: string, server: unknown): server is { env?: Record<string, unknown>; args?: unknown[] } {
  if (!server || typeof server !== "object") return false;
  const args = Array.isArray((server as { args?: unknown[] }).args) ? (server as { args: unknown[] }).args : [];
  return /testsprite/i.test(name) || args.some((arg) => typeof arg === "string" && arg.includes("@testsprite/testsprite-mcp"));
}

/**
 * Finds the TestSprite connection Claude Code has for the project folder and
 * returns its key. Looks at the project's entry in Claude Code's settings file,
 * then at connections that hold for every folder. TESTSPRITE_API_KEY in the
 * environment is used when there is no such connection.
 */
export function findConnection(repo: string, claudeConfigFile = join(homedir(), ".claude.json"), env: NodeJS.ProcessEnv = process.env): ServerConfig | null {
  const candidates: Record<string, unknown>[] = [];
  try {
    if (existsSync(claudeConfigFile)) {
      const config = JSON.parse(readFileSync(claudeConfigFile, "utf8")) as { mcpServers?: Record<string, unknown>; projects?: Record<string, { mcpServers?: Record<string, unknown> }> };
      const wanted = normalisePath(repo);
      for (const [folder, project] of Object.entries(config.projects ?? {})) {
        if (normalisePath(folder) === wanted && project?.mcpServers) candidates.push(project.mcpServers);
      }
      if (config.mcpServers) candidates.push(config.mcpServers);
    }
  } catch { /* an unreadable settings file is the same as none */ }
  for (const servers of candidates) {
    for (const [name, server] of Object.entries(servers)) {
      if (!isTestSpriteServer(name, server)) continue;
      const key = server.env?.API_KEY;
      if (typeof key === "string" && key.length >= 8) return { key };
    }
  }
  const fromEnv = env.TESTSPRITE_API_KEY?.trim();
  return fromEnv && fromEnv.length >= 8 ? { key: fromEnv } : null;
}

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }

/** A minimal MCP client over the server's standard input and output. */
export class McpSession {
  readonly #child: ChildProcess;
  readonly #pending = new Map<number, Pending>();
  #next = 1;
  #buffer = "";
  #logBuffer = "";
  #closed = false;

  /** `onLog` gets what the server writes beside its answers (its progress), line by line. */
  constructor(child: ChildProcess, onLog: (line: string) => void = () => {}) {
    this.#child = child;
    child.stdout?.on("data", (chunk: Buffer) => this.#take(chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => {
      this.#logBuffer += chunk.toString("utf8");
      let at: number;
      while ((at = this.#logBuffer.indexOf("\n")) >= 0) {
        const line = stripAnsi(this.#logBuffer.slice(0, at)).trim();
        this.#logBuffer = this.#logBuffer.slice(at + 1);
        if (line) onLog(line);
      }
    });
    const end = (reason: string) => {
      this.#closed = true;
      for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(reason)); }
      this.#pending.clear();
    };
    child.on("error", (error) => end(`TestSprite's program could not be started: ${error.message}`));
    child.on("close", () => end("TestSprite's program ended before it answered."));
    child.stdin?.on("error", () => { /* the program closed its input first */ });
  }

  #take(text: string): void {
    this.#buffer += text;
    let at: number;
    while ((at = this.#buffer.indexOf("\n")) >= 0) {
      const line = this.#buffer.slice(0, at).trim();
      this.#buffer = this.#buffer.slice(at + 1);
      if (!line.startsWith("{")) continue;
      let message: { id?: number; result?: unknown; error?: { message?: string } };
      try { message = JSON.parse(line); } catch { continue; }
      if (typeof message.id !== "number") continue;
      const pending = this.#pending.get(message.id);
      if (!pending) continue;
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message ?? "TestSprite refused the request."));
      else pending.resolve(message.result);
    }
  }

  #send(message: Record<string, unknown>): void {
    this.#child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (this.#closed) return Promise.reject(new Error("TestSprite's program is not running."));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error("TestSprite did not answer in time."));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#send({ id, method, params });
    });
  }

  async open(): Promise<void> {
    await this.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "quickapp-qa-console", version: "1" } }, 120_000);
    this.#send({ method: "notifications/initialized" });
  }

  /** Calls one of TestSprite's tools and returns the text of its answer. */
  async call(tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<string> {
    const result = await this.request("tools/call", { name: tool, arguments: args }, timeoutMs) as { content?: { type?: string; text?: string }[]; isError?: boolean };
    const text = (result?.content ?? []).filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n");
    if (result?.isError) throw new Error(text.slice(0, 800) || "TestSprite reported an error.");
    return text;
  }

  close(): void {
    this.#closed = true;
    stopTree(this.#child);
  }
}

/** Starts TestSprite's server program with the key in its environment. */
export function startMcpServer(key: string, cwd: string): ChildProcess {
  const env = { ...process.env, API_KEY: key, EXECUTION_TYPE: "tool" };
  if (process.platform === "win32") {
    return spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${commandLine("npx", ["-y", TESTSPRITE_PACKAGE])}"`], {
      cwd, env, windowsVerbatimArguments: true, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
  }
  return spawn("npx", ["-y", TESTSPRITE_PACKAGE], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
}

/** The numbers and plan in TestSprite's account answer; no name and no e-mail address is kept. */
export function parseAccount(text: string): { credits: number | null; plan: string; paused: string } {
  let credits: number | null = null;
  let plan = "";
  let paused = "";
  try {
    const answer = JSON.parse(text) as Record<string, unknown>;
    if (typeof answer.credits === "number") credits = answer.credits;
    if (typeof answer.subPlan === "string") plan = answer.subPlan;
    if (answer.paused === true) paused = typeof answer.message === "string" ? answer.message : "The TestSprite workspace is paused.";
    if (typeof answer.status === "string" && typeof answer.message === "string" && credits === null) paused = answer.message;
  } catch {
    const found = /credits?\D{0,20}?(\d[\d,]*)/i.exec(text);
    if (found) credits = Number(found[1].replace(/,/g, ""));
    plan = /\b(free|starter|standard|pro|enterprise|paused)\b/i.exec(text)?.[1] ?? "";
  }
  return { credits, plan, paused };
}

interface LocalSettings { exists: boolean; endpoint: string; secrets: string[] }

/** Reads the address TestSprite tests and nothing else from its local settings; the sign-in in it becomes a value to hide. */
export function readLocalSettings(repo: string): LocalSettings {
  const file = join(repo, TESTSPRITE_CONFIG_FILE);
  if (!existsSync(file)) return { exists: false, endpoint: "", secrets: [] };
  try {
    const config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const secrets = [config.loginUser, config.loginPassword].filter((value): value is string => typeof value === "string" && value.length >= 6);
    return { exists: config.status === "commited", endpoint: typeof config.localEndpoint === "string" ? config.localEndpoint : "", secrets };
  } catch {
    return { exists: false, endpoint: "", secrets: [] };
  }
}

interface FileEntry { status: string; reason: string; link: string }

/** TestSprite's results file, by TestSprite's own id of each test and by the case number in its title. */
function readResultsFile(file: string, secrets: readonly string[]): { byTestId: Map<string, FileEntry>; byCase: Map<string, FileEntry> } {
  const byTestId = new Map<string, FileEntry>();
  const byCase = new Map<string, FileEntry>();
  if (!existsSync(file)) return { byTestId, byCase };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    for (const item of Array.isArray(parsed) ? parsed : []) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const value: FileEntry = {
        status: typeof entry.testStatus === "string" ? entry.testStatus.toUpperCase() : "",
        reason: redact(typeof entry.testError === "string" ? entry.testError.trim() : "", secrets),
        link: typeof entry.portalUrl === "string" ? entry.portalUrl : "",
      };
      if (typeof entry.testId === "string") byTestId.set(entry.testId, value);
      const caseId = caseIdOfTitle(typeof entry.title === "string" ? entry.title : "");
      if (caseId) byCase.set(caseId, value);
    }
  } catch { /* an unreadable file gives no details */ }
  return { byTestId, byCase };
}

function ownLink(link: string): string {
  return /^https:\/\/([a-z0-9-]+\.)?testsprite\.com\//.test(link) ? link : "";
}

export interface TestSpriteOptions {
  repo: string;
  runner: Runner;
  /** Values to hide; the key and the test sign-in are added to it. */
  secrets: string[];
  claudeConfigFile?: string;
  env?: NodeJS.ProcessEnv;
  /** Replaces the start of the server program (tests). */
  startServer?: (key: string, cwd: string) => ChildProcess;
}

export class TestSprite implements TestSpritePort {
  readonly #options: TestSpriteOptions;
  #session: McpSession | null = null;

  constructor(options: TestSpriteOptions) {
    this.#options = options;
  }

  #hide(values: string[]): void {
    for (const value of values) {
      if (!this.#options.secrets.includes(value)) this.#options.secrets.push(value);
    }
  }

  #connection(): ServerConfig | null {
    const connection = findConnection(this.#options.repo, this.#options.claudeConfigFile, this.#options.env);
    if (connection) this.#hide([connection.key]);
    return connection;
  }

  state(): TestSpriteState {
    const connection = this.#connection();
    const local = readLocalSettings(this.#options.repo);
    this.#hide(local.secrets);
    if (!connection) {
      return { found: false, setUp: local.exists, problem: "No TestSprite connection was found for this folder. Add TestSprite to Claude Code for this folder (claude mcp add), then look again." };
    }
    if (!local.exists) {
      return { found: true, setUp: false, problem: "TestSprite has no settings for this folder yet. Press \"Set up TestSprite\": its own page asks for the test sign-in, once." };
    }
    if (!new RegExp(`^https?://(localhost|127\\.0\\.0\\.1):${READONLY_PORT}(/|$)`).test(local.endpoint)) {
      return { found: true, setUp: false, problem: `TestSprite is set to test another address than the read-only build on port ${READONLY_PORT}. Press "Set up TestSprite" and give it port ${READONLY_PORT}.` };
    }
    return { found: true, setUp: true, problem: "" };
  }

  async #withServer<T>(cwd: string, onLine: (line: string) => void, work: (session: McpSession) => Promise<T>): Promise<T> {
    const connection = this.#connection();
    if (!connection) throw new Error("No TestSprite connection was found for this folder.");
    const clean = (text: string) => redact(text, this.#options.secrets);
    const session = new McpSession((this.#options.startServer ?? startMcpServer)(connection.key, cwd), (line) => onLine(clean(line)));
    this.#session = session;
    try {
      await session.open();
      return await work(session);
    } catch (error) {
      throw new Error(clean(error instanceof Error ? error.message : String(error)));
    } finally {
      session.close();
      if (this.#session === session) this.#session = null;
    }
  }

  stop(): void {
    this.#session?.close();
  }

  async account(): Promise<TestSpriteAccount> {
    try {
      const text = await this.#withServer(this.#options.repo, () => {}, (session) => session.call("testsprite_check_account_info", {}, 90_000));
      const account = parseAccount(text);
      return { credits: account.credits, plan: account.plan, problem: account.paused };
    } catch (error) {
      return { credits: null, plan: "", problem: error instanceof Error ? error.message : String(error) };
    }
  }

  async setUp(onLine: (line: string) => void): Promise<{ ok: boolean; message: string }> {
    onLine("Opening TestSprite's own page in the browser. Enter the test sign-in there and save; the console waits until you have.");
    try {
      await this.#withServer(this.#options.repo, onLine, (session) => session.call("testsprite_bootstrap", {
        localPort: READONLY_PORT, type: "frontend", projectPath: this.#options.repo, testScope: "codebase", pathname: "",
      }, 20 * 60_000));
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    const state = this.state();
    return state.setUp ? { ok: true, message: "TestSprite is set up for this folder." } : { ok: false, message: state.problem };
  }

  async run(caseIds: string[], onLine: (line: string) => void): Promise<RunOutcome> {
    const repo = this.#options.repo;
    const nothing = (problem: string): RunOutcome => ({ ok: false, problem, results: [] });
    if (caseIds.length === 0) return { ok: true, problem: "", results: [] };
    const state = this.state();
    if (!state.found || !state.setUp) return nothing(state.problem);

    // The console keeps its own record of every result, so the written report
    // of the earlier runs stays as it is: put back if TestSprite's program
    // removes it.
    const reportFile = join(repo, REPORT_FILE);
    const report = existsSync(reportFile) ? readFileSync(reportFile, "utf8") : null;

    let answer: string;
    let problem = "";
    try {
      answer = await this.#withServer(repo, onLine, (session) => session.call("testsprite_generate_code_and_execute", {
        projectName: basename(repo), projectPath: repo, testIds: caseIds, additionalInstruction: RUN_INSTRUCTION, serverMode: "production",
      }, 45 * 60_000));
    } catch (error) {
      answer = "";
      problem = error instanceof Error ? error.message : String(error);
    }
    if (report !== null && !existsSync(reportFile)) writeFileSync(reportFile, report, "utf8");
    // TestSprite writes the test sign-in into the test files it generates: taken out again at once.
    const scrubbed = await this.#options.runner({ program: "npm", args: ["run", "scrub:tests"], cwd: repo, timeoutMs: 120_000 });
    if (scrubbed.code !== 0) onLine("The test files could not be cleaned of the sign-in (npm run scrub:tests failed). Do not commit them before it works.");
    if (problem) return nothing(`TestSprite could not run the cases: ${problem.split(/\r?\n/)[0].slice(0, 600)}`);

    let listed: { testCaseId?: unknown; testId?: unknown; testStatus?: unknown; testResultUrl?: unknown }[];
    try {
      const parsed = JSON.parse(answer) as { status?: unknown; testResults?: unknown };
      if (!Array.isArray(parsed.testResults)) throw new Error("no results");
      listed = parsed.testResults as typeof listed;
    } catch {
      return nothing("TestSprite's answer was not a list of results. It may have changed how it answers: nothing was recorded.");
    }
    const file = readResultsFile(join(repo, RESULTS_FILE), this.#options.secrets);
    const byCase = new Map<string, CaseRunResult>();
    for (const item of listed) {
      if (typeof item.testCaseId !== "string") continue;
      const details = (typeof item.testId === "string" ? file.byTestId.get(item.testId) : undefined) ?? file.byCase.get(item.testCaseId);
      const word = (typeof item.testStatus === "string" ? item.testStatus : details?.status ?? "").toUpperCase();
      const reason = details?.reason ?? "";
      byCase.set(item.testCaseId, {
        caseId: item.testCaseId,
        status: word === "PASSED" ? "passed" : word === "FAILED" ? "failed" : "blocked",
        reason: word === "PASSED" ? "" : word === "FAILED" ? reason || "TestSprite gave no reason." : reason || `TestSprite ended this case as "${word || "unknown"}".`,
        link: ownLink(typeof item.testResultUrl === "string" ? item.testResultUrl : details?.link ?? ""),
      });
    }
    return {
      ok: true,
      problem: "",
      results: caseIds.map((caseId) => byCase.get(caseId) ?? { caseId, status: "blocked", reason: "TestSprite gave no result for this case.", link: "" }),
    };
  }

  async generate(input: GenerateInput, onLine: (line: string) => void): Promise<GenerateOutcome> {
    const nothing = (problem: string): GenerateOutcome => ({ ok: false, problem, cases: [] });
    if (!this.#connection()) return nothing("No TestSprite connection was found for this folder.");
    // TestSprite reads its input from, and writes its plan into, the folder it is
    // given. A folder of the console's own keeps the project's plan and its
    // description of the whole app untouched. It holds no sign-in.
    const tmp = join(input.workFolder, "testsprite_tests", "tmp");
    try {
      mkdirSync(join(tmp, "prd_files"), { recursive: true });
      writeFileSync(join(tmp, "config.json"), `${JSON.stringify({ status: "commited", type: "frontend", scope: "diff", localEndpoint: `http://localhost:${READONLY_PORT}/` }, null, 2)}\n`);
      writeFileSync(join(tmp, "code_summary.yaml"), input.codeSummary, "utf8");
      writeFileSync(join(tmp, "prd_files", "feature-description.md"), `# What the new feature should do\n\n${input.description.trim()}\n`, "utf8");
    } catch (error) {
      return nothing(`The work folder could not be prepared: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      await this.#withServer(input.workFolder, onLine, async (session) => {
        onLine("TestSprite is reading the description and the summary of the changed code...");
        await session.call("testsprite_generate_standardized_prd", { projectPath: input.workFolder }, 20 * 60_000);
        onLine("TestSprite is writing the test cases...");
        await session.call("testsprite_generate_frontend_test_plan", { projectPath: input.workFolder, needLogin: true }, 30 * 60_000);
      });
    } catch (error) {
      return nothing(`TestSprite could not write the cases: ${(error instanceof Error ? error.message : String(error)).split(/\r?\n/)[0].slice(0, 600)}`);
    }
    if (!existsSync(join(input.workFolder, PLAN_FILE))) return nothing("TestSprite answered, but wrote no cases.");
    const plan = readPlan(input.workFolder);
    if (plan.problem) return nothing(`TestSprite's cases could not be read: ${plan.problem}`);
    return { ok: true, problem: "", cases: plan.cases };
  }
}
