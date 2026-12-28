// Stand-ins for the programs outside the console: Playwright, Docker with the
// local test database, Playwright's agents and Claude Code. They write down
// what was asked of them, so a test can say "the generator was never started"
// and mean it. git is the real one.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentAnswer, AgentName, AgentsPort } from "../src/core/agents.ts";
import type { ClaudeAnswer, ClaudePort, ClaudeState } from "../src/core/claude.ts";
import { createRunner, type Runner, type RunSpec } from "../src/core/exec.ts";
import { evidenceRoot, testId, type PlaywrightPort, type PlaywrightState, type PwResult, type PwTest, type RunOutcome, type RunRequest } from "../src/core/playwright.ts";
import type { DockerState, Safeguard, StackPort, StackResult } from "../src/core/stack.ts";
import { readTests } from "../src/core/testsource.ts";
import { ConsoleController, type ControllerPorts } from "../src/main/controller.ts";
import type { ConsoleSnapshot } from "../src/shared/ipc.ts";

type Ending = { status: PwResult["status"]; reason?: string; evidence?: boolean };

export class FakePlaywright implements PlaywrightPort {
  ready: PlaywrightState = { found: true, version: "1.66.1", problem: "" };
  /** Every run: its name and the titles it was asked for (null for "every test"). */
  runs: { runId: string; titles: string[] | null }[] = [];
  /** What a test ends as, by its title; a test not named here passes. `times` counts the runs of that test, from 1. */
  outcomes = new Map<string, Ending | ((times: number) => Ending)>();
  /** When set, the next run does not happen and gives this problem. */
  failNext = "";
  shown: string[] = [];
  stopped = 0;
  onRun: (titles: string[]) => void | Promise<void> = () => {};
  readonly #times = new Map<string, number>();
  readonly #repo: string;
  readonly #data: string;

  constructor(repo: string, dataFolder: string) {
    this.#repo = repo;
    this.#data = dataFolder;
  }

  async state(): Promise<PlaywrightState> { return this.ready; }

  /** Reads the test files of the throwaway project the way Playwright lists them. */
  tests(): PwTest[] {
    const found: PwTest[] = [];
    const visit = (folder: string) => {
      for (const name of readdirSync(join(this.#repo, folder)).sort()) {
        const path = `${folder}/${name}`;
        if (statSync(join(this.#repo, path)).isDirectory()) { visit(path); continue; }
        if (!name.endsWith(".spec.ts")) continue;
        for (const block of readTests(readFileSync(join(this.#repo, path), "utf8")).tests) {
          if (!block.title) continue;
          const group = block.groups.join(" › ");
          found.push({ id: testId(path, group, block.title), file: path, line: block.line, title: block.title, group });
        }
      }
    };
    visit("e2e");
    return found;
  }

  async list(): Promise<{ ok: boolean; problem: string; tests: PwTest[] }> {
    return { ok: true, problem: "", tests: this.tests() };
  }

  async run(request: RunRequest, onLine: (line: string) => void, _signal?: AbortSignal, onResult?: (id: string, passed: boolean | null) => void): Promise<RunOutcome> {
    if (this.failNext) {
      const problem = this.failNext;
      this.failNext = "";
      return { ok: false, problem, results: [], seconds: 0 };
    }
    const all = this.tests();
    const wanted = request.tests === null ? all : all.filter((test) => request.tests!.some((asked) => asked.id === test.id));
    this.runs.push({ runId: request.runId, titles: request.tests === null ? null : wanted.map((test) => test.title) });
    onLine(`Running ${wanted.length} tests`);
    await this.onRun(wanted.map((test) => test.title));
    const results: PwResult[] = wanted.map((test) => {
      const times = (this.#times.get(test.title) ?? 0) + 1;
      this.#times.set(test.title, times);
      const set = this.outcomes.get(test.title);
      const ending = typeof set === "function" ? set(times) : set ?? { status: "passed" as const };
      let evidence: PwResult["evidence"] = null;
      if (ending.status !== "passed" && ending.evidence !== false) {
        const folder = `${request.runId}/${test.id}`;
        mkdirSync(join(evidenceRoot(this.#data), folder), { recursive: true });
        for (const name of ["screenshot-1.png", "video.webm", "trace.zip"]) writeFileSync(join(evidenceRoot(this.#data), folder, name), "not a real file");
        evidence = { folder, screenshots: ["screenshot-1.png"], video: "video.webm", trace: "trace.zip", steps: [{ text: "Navigate /auth", failed: false }, { text: "Expect \"toBeVisible\"", failed: true }] };
      }
      onResult?.(test.id, ending.status === "passed" ? true : ending.status === "failed" ? false : null);
      return { id: test.id, status: ending.status, reason: ending.reason ?? "", seconds: 2, evidence };
    });
    return { ok: true, problem: "", results, seconds: 2 * results.length };
  }

  async showTrace(file: string): Promise<{ ok: boolean; message: string }> { this.shown.push(file); return { ok: true, message: "" }; }
  async stop(): Promise<void> { this.stopped += 1; }
}

export class FakeStack implements StackPort {
  dockerState: DockerState = { found: true, running: true, version: "29.0.0", problem: "" };
  resets = 0;
  builds = 0;
  resetResult: StackResult = { ok: true, problem: "" };
  buildResult: StackResult = { ok: true, problem: "" };
  guards: Safeguard[] = [{ name: "The test database is on this PC", ok: true, detail: "http://127.0.0.1:54321" }];
  up = false;
  stops = 0;
  /** What happened, in order: "reset" and "build". */
  log: string[] = [];
  async docker(): Promise<DockerState> { return this.dockerState; }
  async reset(onLine: (line: string) => void): Promise<StackResult> {
    this.resets += 1;
    this.log.push("reset");
    onLine("== Local Supabase ready at http://127.0.0.1:54321");
    if (this.resetResult.ok) this.up = true;
    return this.resetResult;
  }
  async build(onLine: (line: string) => void): Promise<StackResult> {
    this.builds += 1;
    this.log.push("build");
    onLine("built in 1s");
    return this.buildResult;
  }
  safeguards(): Safeguard[] { return this.guards; }
  running(): boolean { return this.up; }
  address(): string { return this.up ? "http://127.0.0.1:54321" : ""; }
  async stop(): Promise<StackResult> { this.stops += 1; this.up = false; return { ok: true, problem: "" }; }
}

export class FakeAgents implements AgentsPort {
  /** Every start: which agent and what it was asked. */
  starts: { agent: AgentName; request: string }[] = [];
  /** What an agent does to the project folder, and what it answers. */
  onRun: (agent: AgentName, request: string) => Partial<AgentAnswer> | Promise<Partial<AgentAnswer>> = () => ({});
  async run(agent: AgentName, request: string, onLine: (line: string) => void): Promise<AgentAnswer> {
    this.starts.push({ agent, request });
    onLine(`${agent} is working`);
    const answer = await this.onRun(agent, request);
    return { ok: true, text: `The ${agent} is done.`, problem: "", seconds: 30, ...answer };
  }
  count(agent: AgentName): number { return this.starts.filter((start) => start.agent === agent).length; }
}

export class FakeClaude implements ClaudePort {
  ready: ClaudeState = { found: true, signedIn: true, version: "9.9.9", problem: "" };
  changes: string[] = [];
  /** What a "change" does to the project folder. */
  onChange: (prompt: string) => ClaudeAnswer | Promise<ClaudeAnswer> = () => ({ ok: true, text: "Nothing needed changing.", problem: "" });
  async state(): Promise<ClaudeState> { return this.ready; }
  async change(prompt: string): Promise<ClaudeAnswer> { this.changes.push(prompt); return this.onChange(prompt); }
}

export interface Rig {
  controller: ConsoleController;
  playwright: FakePlaywright;
  stack: FakeStack;
  agents: FakeAgents;
  claude: FakeClaude;
  /** Every npm command the console started, as "npm run lint". */
  npm: string[];
  /** npm commands that fail in this test, by the same wording. */
  failing: Set<string>;
  sent: ConsoleSnapshot[];
  saved: { name: string; content: string }[];
  opened: string[];
  secrets: string[];
}

/** A console on a throwaway project, with stand-ins for everything outside it. git is the real one. */
export function rig(dataFolder: string, projectFolder: string, extra: Partial<ControllerPorts> = {}): Rig {
  const secrets: string[] = [];
  const real = createRunner(() => secrets);
  const npm: string[] = [];
  const failing = new Set<string>();
  const runner: Runner = async (spec: RunSpec) => {
    if (spec.program === "git") return real(spec);
    const line = `${spec.program} ${spec.args.join(" ")}`;
    npm.push(line);
    spec.onLine?.(`> ${line}`);
    return failing.has(line) ? { code: 1, out: `> ${line}\nerror: it failed on purpose`, timedOut: false } : { code: 0, out: "ok", timedOut: false };
  };
  if (!existsSync(dataFolder)) mkdirSync(dataFolder, { recursive: true });
  const playwright = new FakePlaywright(projectFolder, dataFolder);
  const stack = new FakeStack();
  const agents = new FakeAgents();
  const claude = new FakeClaude();
  const sent: ConsoleSnapshot[] = [];
  const saved: { name: string; content: string }[] = [];
  const opened: string[] = [];
  const controller = new ConsoleController({
    app: { name: "QuickApp QA Console", version: "0.0.0", packaged: false },
    dataFolder, defaultProjectFolder: projectFolder, runner, secrets,
    send: (_channel, payload) => { sent.push(payload as ConsoleSnapshot); },
    pickFolder: async () => null,
    saveFile: async (name, content) => { saved.push({ name, content }); return join(dataFolder, name); },
    openPath: async (path) => { opened.push(path); return ""; },
    playwright: () => playwright, stack: () => stack, agents: () => agents, claude,
    ...extra,
  });
  return { controller, playwright, stack, agents, claude, npm, failing, sent, saved, opened, secrets };
}

/** Waits until something is true, or fails after a few seconds. */
export async function until<T>(read: () => T | null | undefined | false, what: string | (() => string), ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Waited in vain for: ${typeof what === "string" ? what : what()}`);
    await new Promise((done) => setTimeout(done, 15));
  }
}

/** Waits for the check's next question of a kind. */
export function question(controller: ConsoleController, kind: string) {
  return until(() => {
    const asked = controller.getSnapshot().check?.question;
    return asked?.kind === kind ? asked : null;
  }, () => {
    const check = controller.getSnapshot().check;
    return `the question "${kind}" (the check is at: ${JSON.stringify(check?.question?.kind ?? check?.state)}; ${check?.summary ?? ""} ${check?.steps.map((step) => `${step.key}=${step.state}:${step.summary}`).join(" | ") ?? ""})`;
  });
}

export function checkEnded(controller: ConsoleController) {
  return until(() => {
    const check = controller.getSnapshot().check;
    return check && check.finishedAt !== null && !controller.checkActive ? check : null;
  }, () => `the end of the check (it asks: ${controller.getSnapshot().check?.question?.kind ?? "nothing"})`);
}

export const answer = (option: string, extra: { text?: string; short?: string; picked?: string[] } = {}) =>
  ({ option, text: extra.text ?? "", short: extra.short ?? "", picked: extra.picked ?? [] });

/** The id the console gives a test of the throwaway project, by its title. */
export function idOf(made: Rig, title: string): string {
  const found = made.playwright.tests().find((test) => test.title === title);
  if (!found) throw new Error(`The throwaway project has no test "${title}".`);
  return found.id;
}
