// The read-only copy of the development code: built, served on this PC and
// confirmed before TestSprite is allowed near it.
//
// TestSprite may only ever run against this copy. "Confirmed" means three
// things, checked every time:
//   - the build finished and wrote dist-readonly/;
//   - the console's own server answers on the port (a server someone else
//     started there is refused, it could be serving older code or the normal app);
//   - `npm run check:readonly`, the project's own check, says what answers is a
//     read-only test session, and the page that answers is the one just built.
import { existsSync, readFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { startServer, type Runner, type Server } from "./exec.ts";
import { READONLY_PORT } from "./settings.ts";

export interface ReadonlyResult { ok: boolean; problem: string }

/** What the check needs from the read-only build. Tests replace it with a stand-in. */
export interface ReadonlyPort {
  /** Builds the code as it is in the project folder, serves it and confirms it. */
  prepare(onLine: (line: string) => void, signal?: AbortSignal): Promise<ReadonlyResult>;
  running(): boolean;
  stop(): Promise<void>;
}

export const READONLY_DIR = "dist-readonly";

/** The page a local address answers with, or null when nothing answers. */
export function fetchPage(url: string, timeoutMs = 3_000): Promise<string | null> {
  return new Promise((resolve) => {
    const request = get(url, { timeout: timeoutMs, headers: { accept: "text/html" } }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { body = (body + chunk).slice(0, 2_000_000); });
      response.on("end", () => resolve(body));
      response.on("error", () => resolve(null));
    });
    request.on("timeout", () => { request.destroy(); resolve(null); });
    request.on("error", () => resolve(null));
  });
}

const sameText = (a: string, b: string) => a.replace(/\r\n/g, "\n").trim() === b.replace(/\r\n/g, "\n").trim();
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export interface ReadonlyOptions {
  repo: string;
  runner: Runner;
  secrets: () => readonly string[];
  port?: number;
}

export class ReadonlyBuild implements ReadonlyPort {
  readonly #options: ReadonlyOptions;
  readonly #url: string;
  #server: Server | null = null;
  #ended = true;

  constructor(options: ReadonlyOptions) {
    this.#options = options;
    this.#url = `http://localhost:${options.port ?? READONLY_PORT}/`;
  }

  running(): boolean {
    return this.#server !== null && !this.#ended;
  }

  async stop(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    if (server) await server.stop();
  }

  async prepare(onLine: (line: string) => void, signal?: AbortSignal): Promise<ReadonlyResult> {
    const { repo, runner } = this.#options;
    const port = this.#options.port ?? READONLY_PORT;
    const fail = (problem: string): ReadonlyResult => ({ ok: false, problem });
    await this.stop();
    if (await fetchPage(this.#url, 1_500) !== null) {
      return fail(`Something else already answers on port ${port} (a dev server, or a preview started by hand). Close it and run the check again: the console must serve the copy it has just built itself.`);
    }

    onLine("Building the read-only copy (npm run build:readonly)...");
    const built = await runner({ program: "npm", args: ["run", "build:readonly"], cwd: repo, onLine, timeoutMs: 20 * 60_000, signal });
    if (signal?.aborted) return fail("Stopped.");
    if (built.code !== 0) return fail(built.timedOut ? "The read-only build did not finish within 20 minutes." : "The read-only build failed. Its last lines are shown below.");
    const indexFile = join(repo, READONLY_DIR, "index.html");
    if (!existsSync(indexFile)) return fail(`The build finished, but ${READONLY_DIR}/index.html is missing.`);

    onLine(`Serving it on port ${port}...`);
    this.#ended = false;
    const server = startServer({
      program: "npx", args: ["vite", "preview", "--outDir", READONLY_DIR, "--port", String(port), "--strictPort"], cwd: repo, onLine,
    }, this.#options.secrets);
    this.#server = server;
    void server.ended.then(() => { this.#ended = true; });
    let page: string | null = null;
    for (let tries = 0; tries < 90 && !this.#ended && !signal?.aborted; tries += 1) {
      page = await fetchPage(this.#url, 1_500);
      if (page !== null) break;
      await wait(1_000);
    }
    if (signal?.aborted) { await this.stop(); return fail("Stopped."); }
    if (page === null) {
      await this.stop();
      return fail(`The server of the read-only copy did not start on port ${port}.`);
    }

    onLine("Confirming that it is a read-only test session (npm run check:readonly)...");
    const checked = await runner({ program: "npm", args: ["run", "check:readonly"], cwd: repo, onLine, timeoutMs: 120_000, signal });
    if (checked.code !== 0) {
      await this.stop();
      return fail("The project's own check (npm run check:readonly) did not confirm a read-only test session. TestSprite was not started.");
    }
    if (!sameText(page, readFileSync(indexFile, "utf8"))) {
      await this.stop();
      return fail(`What answers on port ${port} is not the copy that was just built. TestSprite was not started.`);
    }
    if (!this.running()) return fail("The server of the read-only copy stopped by itself.");
    return { ok: true, problem: "" };
  }
}
