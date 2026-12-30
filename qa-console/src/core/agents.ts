// How the console starts Playwright's three test agents without anyone typing.
//
// Playwright brings a planner (writes a test plan), a generator (turns one
// item of a plan into a test) and a healer (repairs a failing test). They are
// instructions for an AI assistant plus a set of tools of Playwright's own
// (its "test MCP server": open the app in a browser, click, read the page, run
// a test, save a plan, write a test file).
//
// The console sets them up exactly as Playwright's own command does for Claude
// Code (`npx playwright init-agents --loop claude`): that command is run once
// per Playwright version in the console's own folder, never in the project, and
// the three definitions it writes are handed to Claude Code with --agents.
// Each agent is then one restricted start of Claude Code (claude.ts): no tool
// that runs a command, file tools inside the project folder only, and no MCP
// server but Playwright's test tools, started for the project's own settings
// file. So an agent opens the app the way the tests do: the test copy on
// 127.0.0.1, with every request to outside this PC stopped.
//
// What an agent wrote is checked by the console afterwards (testrules.ts)
// before anything is kept.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMMON_ARGS, modelArgs, startClaude, type ClaudeAnswer } from "./claude.ts";
import type { Runner } from "./exec.ts";
import { E2E_CONFIG, SEED_FILE } from "./playwright.ts";

export type AgentName = "planner" | "generator" | "healer";
export interface AgentAnswer extends ClaudeAnswer { seconds: number }

/** What the console needs from Playwright's agents. Tests replace it with a stand-in. */
export interface AgentsPort {
  run(agent: AgentName, request: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<AgentAnswer>;
}

const SERVER = "playwright-test";
/** The built-in tools of Claude Code an agent may have besides Playwright's own. Only the healer changes files itself. */
const BUILT_IN: Record<AgentName, string> = {
  planner: "Read,Glob,Grep",
  generator: "Read,Glob,Grep",
  healer: "Read,Glob,Grep,Edit,Write",
};

export interface AgentDefinition { description: string; prompt: string; tools: string[]; model?: string }

/** Reads one definition as `playwright init-agents --loop claude` writes it: a head between --- lines, then the instructions. */
export function parseDefinition(text: string): { name: string; definition: AgentDefinition } | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!match) return null;
  const head = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (pair) head.set(pair[1], pair[2].trim().replace(/^'([\s\S]*)'$/, "$1").replace(/^"([\s\S]*)"$/, "$1"));
  }
  const name = head.get("name") ?? "";
  const tools = (head.get("tools") ?? "").split(",").map((tool) => tool.trim()).filter(Boolean);
  if (!/^[a-z0-9-]{3,60}$/.test(name) || tools.length === 0 || !match[2].trim()) return null;
  const model = head.get("model");
  return { name, definition: { description: head.get("description") ?? name, prompt: match[2].trim(), tools, ...(model ? { model } : {}) } };
}

export interface AgentsOptions {
  repo: string;
  runner: Runner;
  /** The console's own folder; the agent definitions are kept under it. */
  dataFolder: string;
  playwrightVersion: () => string;
  /** The model for an agent, by Claude Code's short name; "" or absent leaves the choice to Claude Code. */
  model?: (agent: AgentName) => string;
}

export class PlaywrightAgents implements AgentsPort {
  readonly #o: AgentsOptions;

  constructor(options: AgentsOptions) {
    this.#o = options;
  }

  /** Has Playwright write its agent definitions (once per version) and turns them into what Claude Code is started with. */
  async #prepare(): Promise<{ ok: true; agentsFile: string; serverFile: string } | { ok: false; problem: string }> {
    const { repo, runner } = this.#o;
    // Without the project's seed file Playwright would write its own default one into e2e/.
    if (!existsSync(join(repo, SEED_FILE))) return { ok: false, problem: `${SEED_FILE} is missing from the project folder. It is where Playwright's agents start: a signed-in sales rep on the local test database.` };
    const folder = join(this.#o.dataFolder, "agents", (this.#o.playwrightVersion() || "unknown").replace(/[^0-9A-Za-z.-]/g, ""));
    const agentsFile = join(folder, "agents.json");
    const serverFile = join(folder, "test-tools.json");
    if (!existsSync(agentsFile)) {
      mkdirSync(folder, { recursive: true });
      const cli = join(repo, "node_modules", "@playwright", "test", "cli.js");
      if (!existsSync(cli)) return { ok: false, problem: "Playwright is not installed in the project folder." };
      const made = await runner({ program: "node", args: [cli, "init-agents", "--loop", "claude", "-c", join(repo, E2E_CONFIG)], cwd: folder, timeoutMs: 5 * 60_000 });
      const agents: Record<string, AgentDefinition> = {};
      for (const name of ["planner", "generator", "healer"]) {
        const file = join(folder, ".claude", "agents", `playwright-test-${name}.md`);
        const parsed = existsSync(file) ? parseDefinition(readFileSync(file, "utf8")) : null;
        if (!parsed) return { ok: false, problem: `Playwright did not write a usable definition for its ${name} agent: ${made.out.split(/\r?\n/).filter((line) => line.trim()).slice(-2).join(" ").slice(0, 300) || "no answer"}` };
        agents[parsed.name] = parsed.definition;
      }
      writeFileSync(agentsFile, `${JSON.stringify(agents, null, 2)}\n`, "utf8");
    }
    // Playwright's own test tools, for the project's settings file and without a browser window.
    const start = ["playwright", "run-test-mcp-server", "--headless", "-c", E2E_CONFIG];
    const server = process.platform === "win32" ? { command: "cmd", args: ["/c", "npx", ...start] } : { command: "npx", args: start };
    writeFileSync(serverFile, `${JSON.stringify({ mcpServers: { [SERVER]: server } }, null, 2)}\n`, "utf8");
    return { ok: true, agentsFile, serverFile };
  }

  async run(agent: AgentName, request: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<AgentAnswer> {
    const started = Date.now();
    const seconds = () => Math.round((Date.now() - started) / 1000);
    const ready = await this.#prepare();
    if (!ready.ok) return { ok: false, text: "", problem: ready.problem, seconds: seconds() };
    const args = [
      ...COMMON_ARGS, "--mcp-config", ready.serverFile, "--agents", ready.agentsFile, "--agent", `playwright-test-${agent}`,
      "--tools", BUILT_IN[agent], "--allowedTools", `mcp__${SERVER}`, "--permission-mode", "acceptEdits",
      ...modelArgs(this.#o.model?.(agent) ?? ""),
    ];
    const answer = await startClaude(this.#o.runner, this.#o.repo, args, request, onLine, signal, (start) => {
      const server = start.servers.find((item) => item.name === SERVER);
      if (!server || server.status !== "connected") return "Playwright's test tools did not start for the agent, so it was not run. Check that \"npx playwright --version\" answers in the project folder.";
      if (!start.tools.some((tool) => tool.startsWith(`mcp__${SERVER}__`))) return "Claude Code started the agent without Playwright's test tools, so it was stopped.";
      // --restricted takes the command-running tools away; this is the console's own look at it.
      const runs = start.tools.filter((tool) => /^(Bash|PowerShell|WebFetch|WebSearch|Task|Agent)$/.test(tool));
      return runs.length > 0 ? `Claude Code started the agent with tools it must not have (${runs.join(", ")}), so it was stopped.` : "";
    });
    return { ...answer, seconds: seconds() };
  }
}
