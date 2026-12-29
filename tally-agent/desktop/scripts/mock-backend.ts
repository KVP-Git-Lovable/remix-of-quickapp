// A stand-in for QuickApp Cloud (and, optionally, TallyPrime) on this computer,
// for trying the desktop application without a deployed backend:
//
//   npm run mock:backend            QuickApp on http://127.0.0.1:54999
//   npm run mock:backend -- --tally also a pretend TallyPrime on port 9099
//
// It serves the same in-memory test doubles the automated tests use
// (tally-agent/test/helpers.ts). Every value in it is invented: the pairing
// code and the credential it issues work only against this mock, and nothing
// here talks to the internet. Do not use it for anything but local testing.
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { FakeBackend, FakeClassicBackend, FakeTally, PAIRING_CODE, type ClassicRow } from "../../test/helpers.ts";

export interface MockOptions {
  port?: number;
  /** Start a pretend TallyPrime on this port too (0 picks a free one). */
  tallyPort?: number | null;
  /** Seconds between heartbeats the mock asks the agent for. */
  heartbeatSeconds?: number;
  /** Behave like the classic QuickApp cloud: no heartbeat function, jobs in both directions. */
  classic?: boolean;
}

export interface Mock {
  url: string;
  tallyPort: number | null;
  pairingCode: string;
  backend: FakeBackend | FakeClassicBackend;
  tally: FakeTally;
  /** Classic cloud only: adds a job of any type. */
  queueClassic(row: Omit<ClassicRow, "id">): string;
  /** Adds a PULL_MASTERS job, as "Pull Masters Now" does in the Admin Panel. */
  queueJob(): string;
  /** QuickApp answers HTTP 503 while down. */
  setDown(down: boolean): void;
  /** TallyPrime stops accepting connections, as when it is closed, or accepts them again. */
  setTallyDown(down: boolean): Promise<void>;
  /** What an administrator does when they revoke or replace the agent. */
  revoke(): void;
  close(): Promise<void>;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

const close = (server: Server) => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });

export async function startMock(options: MockOptions = {}): Promise<Mock> {
  const backend = options.classic ? new FakeClassicBackend() : new FakeBackend();
  const tally = new FakeTally();
  if (backend instanceof FakeClassicBackend) backend.syncConfig = { ...backend.syncConfig, sync_interval_seconds: options.heartbeatSeconds ?? 5 };
  const heartbeatSeconds = options.heartbeatSeconds ?? 30;
  let down = false;

  const api = createServer(async (request, response) => {
    try {
      if (down) {
        response.writeHead(503, { "Content-Type": "application/json" });
        return void response.end(JSON.stringify({ error: "Service unavailable (mock is set to down)", code: "unavailable" }));
      }
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) if (typeof value === "string") headers[name] = value;
      const answer = await backend.fetch(`http://mock${request.url ?? ""}`, { method: request.method, headers, body: await readBody(request) });
      let body = await answer.text();
      try {
        const parsed = JSON.parse(body);
        if (typeof parsed.heartbeat_interval_seconds === "number") {
          parsed.heartbeat_interval_seconds = heartbeatSeconds;
          body = JSON.stringify(parsed);
        }
      } catch { /* not JSON: pass through */ }
      response.writeHead(answer.status, { "Content-Type": "application/json" });
      response.end(body);
    } catch {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "Bad request", code: "bad_request" }));
    }
  });
  const port = await listen(api, options.port ?? 54999);

  let tallyServer: Server | null = null;
  let tallyPort: number | null = null;
  if (options.tallyPort !== null && options.tallyPort !== undefined) {
    tallyServer = createServer(async (request, response) => {
      const answer = await tally.fetch("http://mock-tally", { method: request.method, body: await readBody(request) });
      response.writeHead(answer.status, { "Content-Type": "text/xml; charset=utf-8" });
      response.end(await answer.text());
    });
    tallyPort = await listen(tallyServer, options.tallyPort);
  }

  return {
    url: `http://127.0.0.1:${port}`,
    tallyPort,
    pairingCode: PAIRING_CODE,
    backend,
    tally,
    queueJob: () => {
      const id = randomUUID();
      if (backend instanceof FakeClassicBackend) backend.queue.push({ id, record_type: "PULL_MASTERS", direction: "TALLY_TO_APP" });
      else backend.queue.push({ id, record_type: "PULL_MASTERS" });
      return id;
    },
    queueClassic: (row) => {
      if (!(backend instanceof FakeClassicBackend)) throw new Error("not a classic mock");
      const id = randomUUID();
      backend.queue.push({ ...row, id, external_id: row.external_id ?? randomUUID() });
      return id;
    },
    setDown: (value) => { down = value; },
    setTallyDown: async (value) => {
      if (!tallyServer || tallyPort === null) throw new Error("the mock has no TallyPrime");
      if (value) await close(tallyServer);
      else await listen(tallyServer, tallyPort);
    },
    revoke: () => { backend.token = `tally_agent_${"0".repeat(64)}`; },
    close: async () => {
      await close(api);
      if (tallyServer?.listening) await close(tallyServer);
    },
  };
}

if (import.meta.main) {
  const withTally = process.argv.includes("--tally");
  const mock = await startMock({ tallyPort: withTally ? 9099 : null, heartbeatSeconds: 10, classic: process.argv.includes("--classic") });
  console.log(`Mock QuickApp Cloud:  ${mock.url}   (local test double; nothing here is real)`);
  console.log(`Pairing code:         ${mock.pairingCode}   (works once, against this mock only)`);
  if (mock.tallyPort) console.log(`Mock TallyPrime:      port ${mock.tallyPort}   (set "Tally HTTP port" to this in Settings)`);
  console.log("\nIn the application: enter the address and the pairing code on the Pairing screen.");
  console.log("Press Enter here to queue a Pull Masters job, Ctrl+C to stop.\n");
  process.stdin.on("data", () => console.log(`Queued job ${mock.queueJob()}`));
}
