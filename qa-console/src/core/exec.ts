// Starts the other programs the console uses (git, npm, node, Playwright through
// npx, Docker, Git's bash for the test database's own scripts, Claude Code) and
// hands back what they printed.
//
// Two rules hold for every start:
//   - A program is named from a short fixed list, and its arguments are checked
//     before they reach the Windows command line: nothing typed by a person or
//     read from a test result is ever part of a command. Long text (a prompt)
//     goes in through standard input.
//   - What a program prints is cleaned of anything that looks like a key or a
//     token before it is shown or recorded (redact).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

export type Program = "git" | "node" | "npm" | "npx" | "claude" | "bash" | "docker";

export interface RunSpec {
  program: Program;
  args: string[];
  cwd: string;
  /** Sent to the program's standard input, then closed. */
  stdin?: string;
  /** Added to the environment of this start only (undefined takes a variable away). Never recorded. */
  env?: Record<string, string | undefined>;
  onLine?: (line: string) => void;
  timeoutMs?: number;
  /** Stops the program, and everything it started, when it fires. */
  signal?: AbortSignal;
}

export interface RunResult {
  /** The program's exit code; -1 when it could not be started or was stopped. */
  code: number;
  /** Everything it printed (the end of it, when it printed a great deal). */
  out: string;
  timedOut: boolean;
}

export type Runner = (spec: RunSpec) => Promise<RunResult>;

const KEEP = 400_000;
// Colour and cursor codes a program writes for a terminal (built from text so no control character is in this file).
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]|${ESC}\\][^${BEL}]*${BEL}`, "g");
/** Programs that are batch files on Windows and so need the command interpreter. */
const VIA_CMD = new Set<Program>(["npm", "npx", "claude"]);
const SAFE_ARG = /^[A-Za-z0-9_@:.,=/\\+*()[\]~ -]*$/;

const TOKEN_SHAPES = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  // The keys of a Supabase project, the local test one included.
  /\bsb_(secret|publishable)_[A-Za-z0-9_-]{8,}/g,
];

/** Takes keys, tokens and the given secret values out of a text. */
export function redact(text: string, secrets: readonly string[] = []): string {
  let clean = text;
  for (const secret of secrets) {
    if (secret.length >= 6) clean = clean.split(secret).join("[hidden]");
  }
  for (const shape of TOKEN_SHAPES) clean = clean.replace(shape, "[hidden]");
  return clean;
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

/** True for an argument that can be handed to a program started through the Windows command line. */
export function plainArg(arg: string): boolean {
  return SAFE_ARG.test(arg);
}

/** The Windows command line for a batch-file program, or an error for an argument that is not plain. */
export function commandLine(program: Program, args: readonly string[]): string {
  const parts: string[] = [program];
  for (const arg of args) {
    if (!SAFE_ARG.test(arg)) throw new Error(`Refused to start ${program}: an argument has characters that are not allowed.`);
    parts.push(/[ ()*[\]]/.test(arg) || arg === "" ? `"${arg}"` : arg);
  }
  return parts.join(" ");
}

let foundBash: string | null = null;

/**
 * The bash that runs the project's own scripts. On Windows that is the one Git
 * for Windows brings: a plain "bash" can be the one of the Windows Subsystem
 * for Linux, which sees neither Docker nor the project's programs. "" when
 * none was found.
 */
export function bashPath(): string {
  if (process.platform !== "win32") return "bash";
  if (foundBash !== null) return foundBash;
  const folders = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs") : ""]
    .filter((folder): folder is string => Boolean(folder)).map((folder) => join(folder, "Git"));
  const asked = spawnSync("where", ["git"], { encoding: "utf8", windowsHide: true });
  for (const line of (asked.stdout ?? "").split(/\r?\n/)) {
    // ...\Git\cmd\git.exe or ...\Git\bin\git.exe
    if (line.trim()) folders.push(dirname(dirname(line.trim())));
  }
  foundBash = folders.map((folder) => join(folder, "bin", "bash.exe")).find((file) => existsSync(file)) ?? "";
  return foundBash;
}

/** Variables a Claude Code session sets for the programs it starts; a Claude Code the console starts must not inherit them. */
const NESTED_SESSION = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_CODE_SESSION_ID"];

function start(spec: RunSpec): ChildProcess {
  // git never waits for an answer typed into a terminal the console does not have.
  const env: NodeJS.ProcessEnv = { ...process.env, ...spec.env, FORCE_COLOR: "0", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" };
  if (spec.program === "claude") {
    for (const name of NESTED_SESSION) delete env[name];
  }
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete env[name];
  }
  if (process.platform === "win32" && VIA_CMD.has(spec.program)) {
    return spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${commandLine(spec.program, spec.args)}"`], {
      cwd: spec.cwd, env, windowsVerbatimArguments: true, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
  }
  let program: string = spec.program;
  if (spec.program === "bash") {
    program = bashPath();
    if (!program) throw new Error("Git's bash was not found on this PC. It comes with Git for Windows and runs the test database's scripts.");
  }
  return spawn(program, spec.args, { cwd: spec.cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
}

/** Stops a program together with everything it started. */
export function stopTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  } else {
    child.kill("SIGTERM");
  }
}

function lines(onLine: (line: string) => void): { push(chunk: string): void; end(): void } {
  let rest = "";
  return {
    push(chunk) {
      rest += chunk;
      let at: number;
      while ((at = rest.search(/\r?\n|\r/)) >= 0) {
        const line = rest.slice(0, at);
        rest = rest.slice(at + (rest.startsWith("\r\n", at) ? 2 : 1));
        if (line.trim()) onLine(line);
      }
    },
    end() { if (rest.trim()) onLine(rest); rest = ""; },
  };
}

/** The runner the console uses for real. `secrets` are taken out of everything that is handed back. */
export function createRunner(secrets: () => readonly string[] = () => []): Runner {
  return (spec) => new Promise<RunResult>((resolve) => {
    let child: ChildProcess;
    try {
      child = start(spec);
    } catch (error) {
      resolve({ code: -1, out: error instanceof Error ? error.message : String(error), timedOut: false });
      return;
    }
    let out = "";
    let timedOut = false;
    const clean = (text: string) => redact(stripAnsi(text), secrets());
    const split = lines((line) => spec.onLine?.(clean(line)));
    const take = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      out = (out + text).slice(-KEEP);
      split.push(text);
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    const timer = spec.timeoutMs
      ? setTimeout(() => { timedOut = true; stopTree(child); }, spec.timeoutMs)
      : null;
    let stopped = false;
    const onAbort = () => { stopped = true; stopTree(child); };
    if (spec.signal?.aborted) onAbort();
    else spec.signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (code: number) => {
      if (timer) clearTimeout(timer);
      spec.signal?.removeEventListener("abort", onAbort);
      split.end();
      resolve({ code: stopped ? -1 : code, out: clean(out), timedOut });
    };
    child.on("error", (error) => { out += `\n${error.message}`; finish(-1); });
    child.on("close", (code) => finish(timedOut ? -1 : code ?? -1));
    child.stdin?.on("error", () => { /* the program closed its input first */ });
    child.stdin?.end(spec.stdin ?? "");
  });
}

export interface Server {
  /** Resolves when the program has ended, with what it printed. */
  ended: Promise<RunResult>;
  stop(): Promise<void>;
}

/** Starts a program that keeps running until it is stopped. */
export function startServer(spec: RunSpec, secrets: () => readonly string[] = () => []): Server {
  let child: ChildProcess | null = null;
  let out = "";
  const ended = new Promise<RunResult>((resolve) => {
    try {
      child = start(spec);
    } catch (error) {
      resolve({ code: -1, out: error instanceof Error ? error.message : String(error), timedOut: false });
      return;
    }
    const split = lines((line) => spec.onLine?.(redact(stripAnsi(line), secrets())));
    const take = (chunk: Buffer) => { const text = chunk.toString("utf8"); out = (out + text).slice(-KEEP); split.push(text); };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", (error) => resolve({ code: -1, out: `${out}\n${error.message}`, timedOut: false }));
    child.on("close", (code) => resolve({ code: code ?? -1, out: redact(stripAnsi(out), secrets()), timedOut: false }));
    child.stdin?.end();
  });
  return {
    ended,
    async stop() {
      if (child) stopTree(child);
      await ended;
    },
  };
}
