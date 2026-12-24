// Stand-ins for the programs outside the console: TestSprite, the read-only
// build and Claude Code. They write down what was asked of them, so a test can
// say "TestSprite was never started" and mean it.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ClaudeAnswer, ClaudePort, ClaudeState } from "../src/core/claude.ts";
import { createRunner, type Runner, type RunSpec } from "../src/core/exec.ts";
import type { ReadonlyPort, ReadonlyResult } from "../src/core/readonly.ts";
import type { CaseRunResult, GenerateInput, GenerateOutcome, RunOutcome, TestSpriteAccount, TestSpritePort, TestSpriteState } from "../src/core/testsprite.ts";
import { ConsoleController, type ControllerPorts } from "../src/main/controller.ts";
import type { ConsoleSnapshot } from "../src/shared/ipc.ts";

export class FakeTestSprite implements TestSpritePort {
  ready: TestSpriteState = { found: true, setUp: true, problem: "" };
  credits = 150;
  /** Credits one case costs in this stand-in. */
  price = 1;
  runs: string[][] = [];
  generated: GenerateInput[] = [];
  /** What a case ends as; a case not named here passes. */
  outcomes = new Map<string, Omit<CaseRunResult, "caseId">>();
  /** When set, the next run does not happen and gives this problem. */
  failNext = "";
  /** The plan the stand-in "writes" when asked for cases. */
  plan: unknown[] = [];
  stopped = 0;
  onRun: (ids: string[]) => void | Promise<void> = () => {};

  state(): TestSpriteState { return this.ready; }
  async account(): Promise<TestSpriteAccount> { return { credits: this.credits, plan: "Free", problem: "" }; }
  async setUp(): Promise<{ ok: boolean; message: string }> { this.ready = { found: true, setUp: true, problem: "" }; return { ok: true, message: "TestSprite is set up for this folder." }; }
  stop(): void { this.stopped += 1; }

  async run(caseIds: string[], onLine: (line: string) => void): Promise<RunOutcome> {
    if (this.failNext) {
      const problem = this.failNext;
      this.failNext = "";
      return { ok: false, problem, results: [] };
    }
    this.runs.push([...caseIds]);
    onLine(`running ${caseIds.join(", ")}`);
    await this.onRun(caseIds);
    this.credits -= caseIds.length * this.price;
    return { ok: true, problem: "", results: caseIds.map((caseId) => ({ caseId, ...(this.outcomes.get(caseId) ?? { status: "passed" as const, reason: "", link: "" }) })) };
  }

  async generate(input: GenerateInput): Promise<GenerateOutcome> {
    this.generated.push(input);
    const file = join(input.workFolder, "testsprite_tests", "testsprite_frontend_test_plan.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(this.plan, null, 2));
    this.credits -= 2;
    return { ok: true, problem: "", cases: [] };
  }
}

export class FakeReadonly implements ReadonlyPort {
  result: ReadonlyResult = { ok: true, problem: "" };
  prepared = 0;
  up = false;
  async prepare(onLine: (line: string) => void): Promise<ReadonlyResult> {
    this.prepared += 1;
    onLine("built");
    this.up = this.result.ok;
    return this.result;
  }
  running(): boolean { return this.up; }
  async stop(): Promise<void> { this.up = false; }
}

export class FakeClaude implements ClaudePort {
  ready: ClaudeState = { found: true, signedIn: true, version: "9.9.9", problem: "" };
  asked: string[] = [];
  changes: string[] = [];
  answer: ClaudeAnswer = { ok: true, text: "", problem: "" };
  /** What a "change" does to the project folder. */
  onChange: (prompt: string) => ClaudeAnswer | Promise<ClaudeAnswer> = () => ({ ok: true, text: "Nothing needed changing.", problem: "" });
  async state(): Promise<ClaudeState> { return this.ready; }
  async ask(prompt: string): Promise<ClaudeAnswer> { this.asked.push(prompt); return this.answer; }
  async change(prompt: string): Promise<ClaudeAnswer> { this.changes.push(prompt); return this.onChange(prompt); }
}

export interface Rig {
  controller: ConsoleController;
  testsprite: FakeTestSprite;
  readonly: FakeReadonly;
  claude: FakeClaude;
  /** Every npm command the console started, as "npm run lint". */
  npm: string[];
  /** npm commands that fail in this test, by the same wording. */
  failing: Set<string>;
  sent: ConsoleSnapshot[];
  saved: { name: string; content: string }[];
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
  const testsprite = new FakeTestSprite();
  const readonly = new FakeReadonly();
  const claude = new FakeClaude();
  const sent: ConsoleSnapshot[] = [];
  const saved: { name: string; content: string }[] = [];
  const controller = new ConsoleController({
    app: { name: "QuickApp QA Console", version: "0.0.0", packaged: false },
    dataFolder, defaultProjectFolder: projectFolder, runner, secrets,
    send: (_channel, payload) => { sent.push(payload as ConsoleSnapshot); },
    pickFolder: async () => null,
    saveFile: async (name, content) => { saved.push({ name, content }); return join(dataFolder, name); },
    testsprite: () => testsprite, readonly: () => readonly, claude,
    ...extra,
  });
  if (!existsSync(dataFolder)) mkdirSync(dataFolder, { recursive: true });
  return { controller, testsprite, readonly, claude, npm, failing, sent, saved };
}

/** Waits until something is true, or fails after a few seconds. */
export async function until<T>(read: () => T | null | undefined | false, what: string, ms = 8_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Waited in vain for: ${what}`);
    await new Promise((done) => setTimeout(done, 15));
  }
}

/** Waits for the check's next question of a kind. */
export function question(controller: ConsoleController, kind: string) {
  return until(() => {
    const asked = controller.getSnapshot().check?.question;
    return asked?.kind === kind ? asked : null;
  }, `the question "${kind}" (the check is at: ${JSON.stringify(controller.getSnapshot().check?.question?.kind ?? controller.getSnapshot().check?.state)})`);
}

export function checkEnded(controller: ConsoleController) {
  return until(() => {
    const check = controller.getSnapshot().check;
    return check && check.finishedAt !== null && !controller.checkActive ? check : null;
  }, "the end of the check");
}
