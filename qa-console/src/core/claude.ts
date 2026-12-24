// How the console starts Claude Code without anyone typing.
//
// Claude Code is started as a program (`claude -p`, its non-interactive mode)
// with the request on standard input. Every start is restricted by options of
// Claude Code itself, taken from `claude --help`:
//
//   --restricted            no tool that runs a command or code, no web fetch;
//                           file tools stay inside the project folder; the
//                           project's and the user's settings files are ignored
//   --strict-mcp-config     no MCP server is started (so it cannot reach TestSprite)
//   --tools ...             the only built-in tools it has
//   --permission-mode ...   acceptEdits for a fix (it may change files),
//                           dontAsk for a question (it may only read)
//   --permission-prompts none   anything that would ask for permission is refused
//   --no-session-persistence    the conversation is not kept on disk
//
// It can read and, for a fix, change files. It cannot run a command, push,
// commit, install anything or call a service. What it changed is checked by the
// console afterwards (fix.ts) before anything else happens.
import type { Runner } from "./exec.ts";

export interface ClaudeState { found: boolean; signedIn: boolean; version: string; problem: string }
export interface ClaudeAnswer { ok: boolean; text: string; problem: string }

/** What the console needs from Claude Code. Tests replace it with a stand-in. */
export interface ClaudePort {
  state(): Promise<ClaudeState>;
  /** A question answered by reading the project. Nothing can be changed. */
  ask(prompt: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<ClaudeAnswer>;
  /** A request to change files of the app. */
  change(prompt: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<ClaudeAnswer>;
}

const COMMON = ["-p", "--restricted", "--strict-mcp-config", "--permission-prompts", "none", "--no-session-persistence", "--output-format", "stream-json", "--verbose"];
export const ASK_ARGS = [...COMMON, "--tools", "Read,Glob,Grep", "--permission-mode", "dontAsk"];
export const CHANGE_ARGS = [...COMMON, "--tools", "Read,Glob,Grep,Edit,Write", "--permission-mode", "acceptEdits"];

const NOT_SIGNED_IN = "Claude Code is not signed in on this PC. Open a terminal, run \"claude auth login\" once, then look again.";

function shortPath(value: unknown): string {
  return typeof value === "string" ? value.replace(/\\/g, "/").split("/").slice(-3).join("/") : "";
}

/** One line of Claude Code's stream, as a sentence for the progress view ("" for nothing worth showing). */
export function progressOf(event: unknown): string {
  if (!event || typeof event !== "object") return "";
  const message = (event as { type?: string; message?: { content?: unknown } });
  if (message.type !== "assistant" || !Array.isArray(message.message?.content)) return "";
  const parts: string[] = [];
  for (const block of message.message.content as { type?: string; text?: string; name?: string; input?: Record<string, unknown> }[]) {
    if (block.type === "text" && block.text?.trim()) parts.push(block.text.trim().split(/\r?\n/)[0].slice(0, 300));
    if (block.type === "tool_use") {
      const input = block.input ?? {};
      const target = shortPath(input.file_path) || (typeof input.pattern === "string" ? `"${input.pattern.slice(0, 60)}"` : "");
      const verb = block.name === "Read" ? "Reading" : block.name === "Edit" || block.name === "Write" ? "Changing" : block.name === "Grep" || block.name === "Glob" ? "Searching" : `Using ${block.name}`;
      parts.push(`${verb} ${target}`.trim());
    }
  }
  return parts.join(" · ");
}

export class ClaudeCode implements ClaudePort {
  readonly #runner: Runner;
  readonly #cwd: () => string;

  constructor(runner: Runner, cwd: () => string) {
    this.#runner = runner;
    this.#cwd = cwd;
  }

  async state(): Promise<ClaudeState> {
    const version = await this.#runner({ program: "claude", args: ["--version"], cwd: this.#cwd(), timeoutMs: 60_000 });
    if (version.code !== 0) {
      return { found: false, signedIn: false, version: "", problem: "Claude Code was not found on this PC. It is needed for the Approve button and for new feature cases." };
    }
    const number = /\d+\.\d+\.\d+/.exec(version.out)?.[0] ?? "";
    const auth = await this.#runner({ program: "claude", args: ["auth", "status"], cwd: this.#cwd(), timeoutMs: 60_000 });
    let signedIn = false;
    try {
      const start = auth.out.indexOf("{");
      signedIn = start >= 0 && (JSON.parse(auth.out.slice(start, auth.out.lastIndexOf("}") + 1)) as { loggedIn?: unknown }).loggedIn === true;
    } catch { /* an answer that cannot be read counts as not signed in */ }
    return { found: true, signedIn, version: number, problem: signedIn ? "" : NOT_SIGNED_IN };
  }

  ask(prompt: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<ClaudeAnswer> {
    return this.#start(ASK_ARGS, prompt, onLine, signal);
  }

  change(prompt: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<ClaudeAnswer> {
    return this.#start(CHANGE_ARGS, prompt, onLine, signal);
  }

  async #start(args: string[], prompt: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<ClaudeAnswer> {
    let final: { text: string; isError: boolean } | null = null;
    let plain = "";
    const ran = await this.#runner({
      program: "claude", args, cwd: this.#cwd(), stdin: prompt, timeoutMs: 40 * 60_000, signal,
      onLine: (line) => {
        if (!line.startsWith("{")) { plain = `${plain}\n${line}`.slice(-2_000); return; }
        let event: { type?: string; result?: unknown; is_error?: unknown };
        try { event = JSON.parse(line); } catch { return; }
        if (event.type === "result") {
          final = { text: typeof event.result === "string" ? event.result : "", isError: event.is_error === true };
          return;
        }
        const progress = progressOf(event);
        if (progress) onLine(progress);
      },
    });
    if (signal?.aborted) return { ok: false, text: "", problem: "Stopped." };
    if (ran.timedOut) return { ok: false, text: "", problem: "Claude Code did not finish within 40 minutes and was stopped." };
    const result = final as { text: string; isError: boolean } | null;
    const said = `${result?.text ?? ""}\n${plain}\n${ran.out.slice(-2_000)}`;
    if (/not logged in|please run \/login|claude auth login/i.test(said) && (!result || result.isError)) return { ok: false, text: "", problem: NOT_SIGNED_IN };
    if (!result) return { ok: false, text: "", problem: `Claude Code ended without an answer${plain.trim() ? `: ${plain.trim().split(/\r?\n/).slice(-2).join(" ").slice(0, 400)}` : "."}` };
    if (result.isError) return { ok: false, text: result.text, problem: `Claude Code reported a problem: ${result.text.split(/\r?\n/)[0].slice(0, 400) || "no details"}` };
    return { ok: true, text: result.text.trim(), problem: "" };
  }
}
