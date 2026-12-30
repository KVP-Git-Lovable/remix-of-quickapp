// How the console starts Claude Code without anyone typing.
//
// Claude Code is started as a program (`claude -p`, its non-interactive mode)
// with the request on standard input. Every start is restricted by options of
// Claude Code itself, taken from `claude --help`:
//
//   --restricted            no tool that runs a command or code, no web fetch;
//                           file tools stay inside the project folder; the
//                           project's and the user's settings files are ignored
//   --strict-mcp-config     no MCP server is started but the ones the console names
//                           (none for a fix; Playwright's own test tools for
//                           Playwright's agents, see agents.ts)
//   --tools ...             the only built-in tools it has
//   --permission-mode acceptEdits   it may change files inside the project folder
//   --permission-prompts none   anything that would ask for permission is refused
//   --no-session-persistence    the conversation is not kept on disk
//
// It can read and, for a fix, change files. It cannot run a command, push,
// commit, install anything or call a service. What it changed is checked by the
// console afterwards (fix.ts) before anything else happens.
import type { Runner } from "./exec.ts";

export interface ClaudeState { found: boolean; signedIn: boolean; version: string; problem: string }
/**
 * What one start used, as Claude Code itself reports it in its last line. Tokens are the
 * unit a Claude subscription's allowance is counted in; the plan's limits themselves are
 * not published as numbers, so this is for comparing starts with each other.
 */
export interface ClaudeUsage {
  /** Everything Claude read: fresh + stored + reread. */
  read: number;
  /** Read for the first time and not kept. */
  fresh: number;
  /** Read for the first time and kept for the next turn. */
  stored: number;
  /** Read again from what was kept: the cheapest kind, and usually the largest. */
  reread: number;
  written: number;
  turns: number;
  models: string[];
  /** What the same work costs at pay-per-use prices, in US dollars. On a subscription this is not a bill. */
  apiPrice: number;
}

export interface ClaudeAnswer { ok: boolean; text: string; problem: string; usage?: ClaudeUsage }

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Reads the usage out of Claude Code's last line; nothing when that line names none. */
export function usageOf(event: Record<string, unknown>): ClaudeUsage | undefined {
  const usage = (event.usage !== null && typeof event.usage === "object" ? event.usage : {}) as Record<string, unknown>;
  const fresh = count(usage.input_tokens);
  const stored = count(usage.cache_creation_input_tokens);
  const reread = count(usage.cache_read_input_tokens);
  const written = count(usage.output_tokens);
  const models = event.modelUsage !== null && typeof event.modelUsage === "object"
    ? Object.keys(event.modelUsage as object).slice(0, 6).map((name) => name.slice(0, 80))
    : [];
  const apiPrice = Math.round(count(event.total_cost_usd) * 100) / 100;
  if (fresh + stored + reread + written === 0 && apiPrice === 0) return undefined;
  return { read: fresh + stored + reread, fresh, stored, reread, written, turns: Math.round(count(event.num_turns)), models, apiPrice };
}

/** One sentence for the record and the screen. */
export function usageText(usage: ClaudeUsage | undefined): string {
  if (!usage) return "Claude Code did not say what this start used.";
  const n = (value: number) => Math.round(value).toLocaleString("en-US");
  const model = usage.models.length > 0 ? ` (${usage.models.join(", ")})` : "";
  const price = usage.apiPrice > 0 ? ` At pay-per-use prices the same work is about $${usage.apiPrice.toFixed(2)}; on a subscription that is not a bill.` : "";
  return `Claude read ${n(usage.read)} tokens, ${n(usage.reread)} of them a second time, and wrote ${n(usage.written)}, in ${n(usage.turns)} turns${model}.${price}`;
}

/** What the console needs from Claude Code. Tests replace it with a stand-in. */
export interface ClaudePort {
  state(): Promise<ClaudeState>;
  /** A request to change files of the app. */
  change(prompt: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<ClaudeAnswer>;
}

const COMMON = ["-p", "--restricted", "--strict-mcp-config", "--permission-prompts", "none", "--no-session-persistence", "--output-format", "stream-json", "--verbose"];
export const COMMON_ARGS: readonly string[] = COMMON;
export const CHANGE_ARGS = [...COMMON, "--tools", "Read,Glob,Grep,Edit,Write", "--permission-mode", "acceptEdits"];

const NOT_SIGNED_IN = "Claude Code is not signed in on this PC. Open a terminal, run \"claude auth login\" once, then look again. A setup token works too: store it in the Windows variable CLAUDE_CODE_OAUTH_TOKEN and open the console again.";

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
      const name = (block.name ?? "").replace(/^mcp__[^_]+(?:[-_][^_]+)*__/, "");
      const verb = name === "Read" ? "Reading" : name === "Edit" || name === "Write" ? "Changing" : name === "Grep" || name === "Glob" ? "Searching" : `Using ${name.replace(/_/g, " ")}`;
      const what = target || (typeof input.url === "string" ? input.url.slice(0, 80) : typeof input.element === "string" ? input.element.slice(0, 80) : "");
      parts.push(`${verb} ${what}`.trim());
    }
  }
  return parts.join(" · ");
}

export interface ClaudeStart {
  /** What Claude Code says it was started with: the tools it has and the MCP servers that answered. */
  tools: string[];
  servers: { name: string; status: string }[];
}

/**
 * Starts Claude Code once with the given options and the request on standard
 * input, and waits for its answer. `onStart` is told what it was started with;
 * when it returns a text, the start is stopped and that text is the problem.
 */
export async function startClaude(
  runner: Runner, cwd: string, args: readonly string[], prompt: string, onLine: (line: string) => void,
  signal?: AbortSignal, onStart?: (start: ClaudeStart) => string,
): Promise<ClaudeAnswer> {
  let final: { text: string; isError: boolean; usage?: ClaudeUsage } | null = null;
  let plain = "";
  let refused = "";
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  if (signal?.aborted) stop.abort(); else signal?.addEventListener("abort", onAbort, { once: true });
  const ran = await runner({
    program: "claude", args: [...args], cwd, stdin: prompt, timeoutMs: 40 * 60_000, signal: stop.signal,
    onLine: (line) => {
      if (!line.startsWith("{")) { plain = `${plain}\n${line}`.slice(-2_000); return; }
      let event: { type?: string; subtype?: string; result?: unknown; is_error?: unknown; tools?: unknown; mcp_servers?: unknown };
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === "system" && event.subtype === "init" && onStart && !refused) {
        const servers = Array.isArray(event.mcp_servers)
          ? (event.mcp_servers as { name?: unknown; status?: unknown }[]).map((server) => ({ name: String(server.name ?? ""), status: String(server.status ?? "") }))
          : [];
        refused = onStart({ tools: Array.isArray(event.tools) ? event.tools.filter((tool): tool is string => typeof tool === "string") : [], servers });
        if (refused) stop.abort();
        return;
      }
      if (event.type === "result") {
        final = { text: typeof event.result === "string" ? event.result : "", isError: event.is_error === true, usage: usageOf(event) };
        return;
      }
      const progress = progressOf(event);
      if (progress) onLine(progress);
    },
  });
  signal?.removeEventListener("abort", onAbort);
  if (refused) return { ok: false, text: "", problem: refused };
  if (signal?.aborted) return { ok: false, text: "", problem: "Stopped." };
  if (ran.timedOut) return { ok: false, text: "", problem: "Claude Code did not finish within 40 minutes and was stopped." };
  const result = final as { text: string; isError: boolean; usage?: ClaudeUsage } | null;
  const said = `${result?.text ?? ""}\n${plain}\n${ran.out.slice(-2_000)}`;
  if (/not logged in|please run \/login|claude auth login/i.test(said) && (!result || result.isError)) return { ok: false, text: "", problem: NOT_SIGNED_IN };
  if (!result) return { ok: false, text: "", problem: `Claude Code ended without an answer${plain.trim() ? `: ${plain.trim().split(/\r?\n/).slice(-2).join(" ").slice(0, 400)}` : "."}` };
  if (result.isError) return { ok: false, text: result.text, problem: `Claude Code reported a problem: ${result.text.split(/\r?\n/)[0].slice(0, 400) || "no details"}`, usage: result.usage };
  return { ok: true, text: result.text.trim(), problem: "", usage: result.usage };
}

/** "--model sonnet" for a named model; nothing when the choice is left to Claude Code or the name is not a plain one. */
export function modelArgs(model: string): string[] {
  return /^[a-z][a-z0-9.-]{1,40}$/.test(model) ? ["--model", model] : [];
}

export class ClaudeCode implements ClaudePort {
  readonly #model: () => string;
  readonly #runner: Runner;
  readonly #cwd: () => string;

  constructor(runner: Runner, cwd: () => string, model: () => string = () => "") {
    this.#model = model;
    this.#runner = runner;
    this.#cwd = cwd;
  }

  async state(): Promise<ClaudeState> {
    const version = await this.#runner({ program: "claude", args: ["--version"], cwd: this.#cwd(), timeoutMs: 60_000 });
    if (version.code !== 0) {
      return { found: false, signedIn: false, version: "", problem: "Claude Code was not found on this PC. It is needed for a fix (Approve), for new tests and for the repair of a test." };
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

  change(prompt: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<ClaudeAnswer> {
    return startClaude(this.#runner, this.#cwd(), [...CHANGE_ARGS, ...modelArgs(this.#model())], prompt, onLine, signal);
  }
}
