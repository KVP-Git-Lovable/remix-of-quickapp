// `probe` is a local TallyPrime diagnostic: it must work with no
// QuickApp/Supabase configuration at all, while pair/run still require it.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, loadTallyConfig, resolveConfig, resolveTallyConfig } from "../src/config.ts";
import { AgentError } from "../src/errors.ts";
import { runProbe } from "../src/probe.ts";
import { TallyClient } from "../src/tally/client.ts";
import { COMPANY_GUID, FakeTally, LINE_ERROR } from "./helpers.ts";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.ts");
const invalidConfig = (error: unknown) => error instanceof AgentError && error.code === "invalid_config";

/** Runs the real CLI in a child process with a clean environment (no QTC_* variables). */
function cli(args: string[], env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("QTC_")));
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...clean, ...env }, timeout: 30_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, stdout, stderr });
    });
  });
}

/** Serves a FakeTally over real loopback HTTP on a free port. */
async function serveTally(fake: FakeTally) {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const reply = await fake.fetch("http://localhost/", { method: request.method, body: Buffer.concat(chunks).toString("utf8") });
    response.writeHead(reply.status, { "Content-Type": "text/xml" });
    response.end(Buffer.from(await reply.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { port, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

test("tally settings: default to localhost:9000 and need no Supabase configuration", () => {
  const tally = resolveTallyConfig({}, {});
  assert.deepEqual(tally, {
    tallyUrl: "http://localhost:9000", tallyPort: 9000, tallyCompanyName: null, tallyTimeoutMs: 10_000, tallyExportTimeoutMs: 120_000,
  });
  assert.equal("supabaseUrl" in tally, false, "no cloud setting, real or placeholder, is produced");
  assert.equal(resolveTallyConfig({ tallyPort: 9001 }, { QTC_TALLY_COMPANY: "Acme Traders" }).tallyUrl, "http://localhost:9001");
  assert.throws(() => resolveTallyConfig({ tallyUrl: "http://192.168.1.20:9000" }, {}), invalidConfig);
  // The full configuration is unchanged: it still demands supabaseUrl, and agrees on the Tally part.
  assert.throws(() => resolveConfig({}, {}), invalidConfig);
  const full = resolveConfig({ supabaseUrl: "https://a.supabase.co", tallyPort: 9001 }, {});
  assert.equal(full.tallyUrl, "http://localhost:9001");
  assert.equal(full.tallyTimeoutMs, 10_000);
});

test("tally settings: loading them from an empty data directory works and writes nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qtc-probe-"));
  try {
    const env = { QTC_DATA_DIR: join(dir, "data") };
    assert.equal(loadTallyConfig(env).tallyUrl, "http://localhost:9000");
    assert.deepEqual(await readdir(dir), [], "no data directory is created");
    assert.throws(() => loadConfig(env), invalidConfig);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("probe: uses only the Tally client and reports companies and masters", async () => {
  const fake = new FakeTally();
  const tally = new TallyClient({ url: "http://localhost:9000", fetch: fake.fetch, timeoutMs: 200, exportTimeoutMs: 200 });
  const lines: string[] = [];
  const code = await runProbe({ tally, url: "http://localhost:9000", raw: true, print: (line) => lines.push(line) });
  const output = lines.join("\n");
  assert.equal(code, 0);
  assert.match(output, /TallyPrime endpoint: http:\/\/localhost:9000/);
  assert.match(output, /Tally HTTP server: reachable/);
  assert.match(output, /--- raw company response ---/);
  assert.ok(output.includes(COMPANY_GUID));
  assert.match(output, /"ledgers": 4/);

  // Tally closed, or answering with an error: a report and exit code 1, never an exception.
  fake.down = true;
  lines.length = 0;
  assert.equal(await runProbe({ tally, url: "http://localhost:9000", print: (line) => lines.push(line) }), 1);
  assert.match(lines.join("\n"), /not reachable \(TallyPrime could not be reached\)/);
  fake.down = false;
  fake.overrides.set("QTC Open Companies", LINE_ERROR);
  lines.length = 0;
  assert.equal(await runProbe({ tally, url: "http://localhost:9000", raw: true, print: (line) => lines.push(line) }), 1);
  assert.match(lines.join("\n"), /Open companies could not be read/);
  fake.overrides.clear();
  fake.overrides.set("QTC Ledgers", LINE_ERROR);
  assert.equal(await runProbe({ tally, url: "http://localhost:9000", print: (line) => lines.push(line) }), 1);
  assert.match(lines.join("\n"), /Masters could not be read/);
});

test("cli: `probe --raw` works with no Supabase configuration; pair and run still require it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qtc-probe-"));
  const server = await serveTally(new FakeTally());
  try {
    const env = { QTC_DATA_DIR: join(dir, "data"), QTC_TALLY_PORT: String(server.port) };

    const probe = await cli(["probe", "--raw"], env);
    assert.equal(probe.stderr.includes("invalid_config"), false, probe.stderr);
    assert.equal(probe.stderr.includes("supabaseUrl"), false);
    assert.equal(probe.code, 0, probe.stdout + probe.stderr);
    assert.match(probe.stdout, new RegExp(`TallyPrime endpoint: http://localhost:${server.port}`));
    assert.match(probe.stdout, /Tally HTTP server: reachable/);
    assert.ok(probe.stdout.includes(COMPANY_GUID));
    assert.match(probe.stdout, /"ledgers": 4/);
    assert.deepEqual(await readdir(dir), [], "probe creates no data directory, log or credential file");

    // Commands that talk to QuickApp keep the requirement.
    for (const args of [["pair", "--code", "TALLY-AB12CD34EF56"], ["run"], ["status"]]) {
      const result = await cli(args, env);
      assert.equal(result.code, 1, args.join(" "));
      assert.match(result.stderr, /Error \(invalid_config\): supabaseUrl is required/, args.join(" "));
    }
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("cli: probe without TallyPrime running reports that, not a configuration error", async () => {
  // Find a free port, then close it so nothing is listening there.
  const closed = await serveTally(new FakeTally());
  await closed.close();
  const dir = await mkdtemp(join(tmpdir(), "qtc-probe-"));
  try {
    const result = await cli(["probe"], { QTC_DATA_DIR: join(dir, "data"), QTC_TALLY_PORT: String(closed.port) });
    assert.equal(result.code, 1);
    assert.match(result.stdout, /Tally HTTP server: not reachable/);
    assert.equal(result.stderr.includes("invalid_config"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
