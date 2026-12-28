// The local test database and the test copy of the app.
//
// Both are the project's own: supabase/tests/e2e/start.sh starts a Supabase in
// Docker on this PC (127.0.0.1 only), gives it the structure of the live
// database without any record of it, and fills it with invented records;
// supabase/tests/e2e/build.sh builds the app for it into dist-e2e. The console
// starts those two scripts as they are and changes nothing in them.
//
// Every start empties the database and fills it again, so a test that saves
// something always finds the same records. That is why the console starts it
// again before every run.
//
// After the build the console looks at the safeguards itself (safeguards()):
// the address is on this PC, the built app does not name the live backend, and
// every test takes `test` from e2e/fixtures.ts, which stops requests that leave
// this PC.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Runner } from "./exec.ts";
import { E2E_CONFIG, E2E_DIR } from "./playwright.ts";

export interface DockerState { found: boolean; running: boolean; version: string; problem: string }
export interface StackResult { ok: boolean; problem: string }
export interface Safeguard { name: string; ok: boolean; detail: string }

/** What the console needs from the local test backend. Tests replace it with a stand-in. */
export interface StackPort {
  docker(): Promise<DockerState>;
  /** Starts the local test database, or empties and fills it again when it runs already. */
  reset(onLine: (line: string) => void, signal?: AbortSignal): Promise<StackResult>;
  /** Builds the test copy of the app from the files as they are now. */
  build(onLine: (line: string) => void, signal?: AbortSignal): Promise<StackResult>;
  safeguards(): Safeguard[];
  /** True when this console started the database and has not stopped it. */
  running(): boolean;
  address(): string;
  stop(): Promise<StackResult>;
}

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/;
const START_SCRIPT = "supabase/tests/e2e/start.sh";
const BUILD_SCRIPT = "supabase/tests/e2e/build.sh";
const USERS_FILE = "supabase/tests/e2e/.auth/users.json";
const BUILD_DIR = "dist-e2e";
const NOISE = /Supabase CLI|updating regularly|DEP0190|trace-deprecation/;

/** The folder of the PostgreSQL programs (psql 17 or newer), or "" to use the one on the PATH. */
export function findPgBin(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PG_BIN) return env.PG_BIN;
  if (process.platform !== "win32") return "";
  let best = { version: 0, folder: "" };
  for (const root of [env.ProgramFiles, env["ProgramFiles(x86)"]]) {
    if (!root) continue;
    const base = join(root, "PostgreSQL");
    try {
      for (const name of readdirSync(base)) {
        const version = Number(name);
        if (version >= 17 && version > best.version && existsSync(join(base, name, "bin", "psql.exe"))) best = { version, folder: join(base, name, "bin") };
      }
    } catch { /* no PostgreSQL there */ }
  }
  return best.folder.replace(/\\/g, "/");
}

/** The sign-ins of the test users (made new at every start, kept in a file git ignores). Never shown or recorded. */
export function testSignIns(repo: string): string[] {
  try {
    const users = (JSON.parse(readFileSync(join(repo, USERS_FILE), "utf8")) as { users?: Record<string, { password?: unknown }> }).users ?? {};
    return Object.values(users).map((user) => user.password).filter((value): value is string => typeof value === "string" && value.length >= 6);
  } catch {
    return [];
  }
}

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* files(full);
    else yield full;
  }
}

/** The address of the live backend as the app's own code names it ("" when not found). */
export function liveBackendHost(repo: string): string {
  try {
    const code = readFileSync(join(repo, "src/integrations/supabase/client.ts"), "utf8");
    return /https:\/\/([a-z0-9-]+\.supabase\.co)/i.exec(code)?.[1] ?? "";
  } catch {
    return "";
  }
}

/** Looks at the project's safeguards for a test run. Reads files only. */
export function checkSafeguards(repo: string, address: string, builtAfter: number): Safeguard[] {
  const result: Safeguard[] = [];
  result.push({
    name: "The test database is on this PC", ok: LOCAL.test(address),
    detail: LOCAL.test(address) ? address : `The start reported "${address || "no address"}", which is not an address on this PC.`,
  });

  const index = join(repo, BUILD_DIR, "index.html");
  const built = existsSync(index) ? statSync(index).mtimeMs : 0;
  result.push({
    name: "The test copy of the app is built from the code as it is now", ok: built >= builtAfter && built > 0,
    detail: built === 0 ? `${BUILD_DIR}/index.html does not exist.` : built >= builtAfter ? `${BUILD_DIR}, built ${new Date(built).toLocaleTimeString()}` : `${BUILD_DIR} is older than this check.`,
  });

  const live = liveBackendHost(repo);
  let naming = "";
  if (live && built > 0) {
    for (const file of files(join(repo, BUILD_DIR))) {
      if (!/\.(js|mjs|html|css|json|webmanifest)$/.test(file) || statSync(file).size > 60 * 1024 * 1024) continue;
      if (readFileSync(file, "utf8").includes(live)) { naming = file.slice(repo.length + 1).replace(/\\/g, "/"); break; }
    }
  }
  result.push({
    name: "The test copy does not know the live backend", ok: live !== "" && built > 0 && naming === "",
    detail: live === "" ? "The live backend's address was not found in src/integrations/supabase/client.ts, so this could not be checked."
      : naming ? `${naming} names the live backend.` : "No built file names the live backend.",
  });

  let config = "";
  try { config = readFileSync(join(repo, E2E_CONFIG), "utf8"); } catch { /* reported below */ }
  // The address may be put together from a value named earlier in the file (`http://127.0.0.1:${PORT}`).
  // Only a plain number or text written in the file itself is filled in; anything else stays and fails the rule.
  const base = (/baseURL:\s*["'`]([^"'`]+)["'`]/.exec(config)?.[1] ?? "").replace(/\$\{([A-Za-z_$][\w$]*)\}/g, (whole, name: string) =>
    new RegExp(`\\bconst\\s+${name.replace(/\$/g, "\\$")}\\s*=\\s*(?:(\\d+)|["']([^"'\\n]*)["'])\\s*;`).exec(config)?.slice(1).find((value) => value !== undefined) ?? whole);
  result.push({
    name: "The tests open the app on this PC", ok: LOCAL.test(base),
    detail: LOCAL.test(base) ? base : `${E2E_CONFIG} opens "${base || "an address that could not be read"}".`,
  });

  let fixtures = "";
  try { fixtures = readFileSync(join(repo, E2E_DIR, "fixtures.ts"), "utf8"); } catch { /* reported below */ }
  const blocks = /auto:\s*true/.test(fixtures) && /route\.abort\(\)/.test(fixtures) && /127\\\.0\\\.0\\\.1\|localhost/.test(fixtures);
  result.push({
    name: "Requests that leave this PC are stopped", ok: blocks,
    detail: blocks ? "e2e/fixtures.ts stops every request that is not to 127.0.0.1 or localhost, for every test." : "e2e/fixtures.ts no longer holds the rule that stops requests to outside this PC.",
  });

  const direct: string[] = [];
  try {
    for (const file of files(join(repo, E2E_DIR))) {
      if (!/\.spec\.[cm]?[tj]s$/.test(file)) continue;
      const code = readFileSync(file, "utf8");
      const imports = code.match(/^[ \t]*import\s+(?!type\b)[^;]*?from\s*["']@playwright\/test["']/gm) ?? [];
      if (imports.length > 0) direct.push(file.slice(repo.length + 1).replace(/\\/g, "/"));
    }
  } catch { /* reported as not readable */ }
  result.push({
    name: "Every test uses the project's own helpers", ok: direct.length === 0 && fixtures !== "",
    detail: direct.length === 0 ? "Every test file takes `test` from e2e/fixtures.ts." : `${direct.slice(0, 5).join(", ")} ${direct.length === 1 ? "imports" : "import"} from @playwright/test directly, so the rule above would not hold there.`,
  });
  return result;
}

export interface StackOptions {
  repo: string;
  runner: Runner;
  /** The console's list of values that are never shown or recorded; the test sign-ins are added to it. */
  secrets: string[];
}

export class LocalStack implements StackPort {
  readonly #o: StackOptions;
  #running = false;
  #address = "";
  #builtAfter = 0;

  constructor(options: StackOptions) {
    this.#o = options;
    this.#hideSignIns();
  }

  #hideSignIns(): void {
    for (const value of testSignIns(this.#o.repo)) if (!this.#o.secrets.includes(value)) this.#o.secrets.push(value);
  }

  async docker(): Promise<DockerState> {
    const asked = await this.#o.runner({ program: "docker", args: ["version", "--format", "{{.Server.Version}}"], cwd: this.#o.repo, timeoutMs: 60_000 });
    const version = /^\d+\.\d+[\w.+-]*$/m.exec(asked.out.trim())?.[0] ?? "";
    if (asked.code === 0 && version) return { found: true, running: true, version, problem: "" };
    if (/ENOENT|not recognized|not found/i.test(asked.out) && !/daemon|docker API|pipe|socket/i.test(asked.out)) {
      return { found: false, running: false, version: "", problem: "Docker was not found on this PC. The local test database runs in Docker Desktop." };
    }
    return { found: true, running: false, version: "", problem: "Docker is installed but not running. Start Docker Desktop, wait until it says it is running, then look again." };
  }

  async reset(onLine: (line: string) => void, signal?: AbortSignal): Promise<StackResult> {
    const { repo, runner } = this.#o;
    if (!existsSync(join(repo, START_SCRIPT))) return { ok: false, problem: `${START_SCRIPT} is missing from the project folder.` };
    let address = "";
    const pgBin = findPgBin();
    const ran = await runner({
      program: "bash", args: [START_SCRIPT], cwd: repo, env: pgBin ? { PG_BIN: pgBin } : {}, timeoutMs: 30 * 60_000, signal,
      onLine: (line) => {
        if (NOISE.test(line)) return;
        const ready = /Local Supabase ready at (\S+)/.exec(line);
        if (ready) address = ready[1];
        onLine(line);
      },
    });
    this.#hideSignIns();
    if (signal?.aborted) return { ok: false, problem: "Stopped." };
    // The containers may be up even when the script stopped half-way.
    if (/Starting the local Supabase/.test(ran.out)) this.#running = true;
    if (ran.code !== 0 || !address) {
      const said = ran.out.split(/\r?\n/).filter((line) => line.trim() && !NOISE.test(line)).slice(-6).join("\n");
      return { ok: false, problem: ran.timedOut ? "The local test database did not start within 30 minutes." : `The local test database did not start:\n${said || "the script printed nothing"}` };
    }
    if (!LOCAL.test(address)) return { ok: false, problem: `The start reported the address "${address}", which is not on this PC. Nothing was run.` };
    this.#address = address;
    this.#running = true;
    return { ok: true, problem: "" };
  }

  async build(onLine: (line: string) => void, signal?: AbortSignal): Promise<StackResult> {
    const { repo, runner } = this.#o;
    if (!existsSync(join(repo, BUILD_SCRIPT))) return { ok: false, problem: `${BUILD_SCRIPT} is missing from the project folder.` };
    // A second less: file times are kept in whole seconds on some drives.
    this.#builtAfter = Date.now() - 2_000;
    const ran = await runner({
      program: "bash", args: [BUILD_SCRIPT], cwd: repo, timeoutMs: 30 * 60_000, signal,
      onLine: (line) => { if (!NOISE.test(line)) onLine(line); },
    });
    if (signal?.aborted) return { ok: false, problem: "Stopped." };
    if (ran.code !== 0) {
      const said = ran.out.split(/\r?\n/).filter((line) => line.trim() && !NOISE.test(line)).slice(-10).join("\n");
      return { ok: false, problem: ran.timedOut ? "The build of the test copy did not finish within 30 minutes." : `The test copy of the app could not be built:\n${said}` };
    }
    return { ok: true, problem: "" };
  }

  safeguards(): Safeguard[] {
    return checkSafeguards(this.#o.repo, this.#address, this.#builtAfter);
  }

  running(): boolean {
    return this.#running;
  }

  address(): string {
    return this.#address;
  }

  async stop(): Promise<StackResult> {
    if (!this.#running) return { ok: true, problem: "" };
    const ran = await this.#o.runner({
      program: "npx", args: ["--no-install", "supabase", "stop", "--workdir", "supabase/tests/e2e/stack"], cwd: this.#o.repo, timeoutMs: 5 * 60_000,
    });
    if (ran.code !== 0) return { ok: false, problem: `The local test database could not be stopped: ${ran.out.split(/\r?\n/).filter((line) => line.trim() && !NOISE.test(line)).slice(-3).join(" ")}` };
    this.#running = false;
    this.#address = "";
    return { ok: true, problem: "" };
  }
}
