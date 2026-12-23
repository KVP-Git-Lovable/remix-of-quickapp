// @vitest-environment node
//
// scripts/qa/smoke.mjs is run against the PUBLISHED app after a release. It
// must pass for the normal app, and it must fail when a test build was
// published by mistake (read-only, or the browser-test build) or when the
// host does not hand out the app. These tests run the real script against
// stand-in servers on this machine.
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve(process.cwd(), 'scripts/qa/smoke.mjs');
const PAGE = '<!doctype html><html><head><title>QuickApp</title><script type="module" crossorigin src="/assets/index-abc.js"></script></head><body><div id="root"></div></body></html>';
const program = (extra = '') => `console.log("app");${extra}${'/* filler */'.repeat(6000)}`;

type Site = { page?: string; program?: string | null; spa?: boolean; manifest?: boolean };

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function serve(site: Site): Promise<string> {
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0];
    const send = (status: number, type: string, body: string) => {
      response.writeHead(status, { 'Content-Type': type });
      response.end(body);
    };
    if (path === '/') return send(200, 'text/html', site.page ?? PAGE);
    if (path === '/assets/index-abc.js') {
      return site.program === null ? send(404, 'text/plain', 'not found') : send(200, 'text/javascript', site.program ?? program());
    }
    if (path === '/manifest.webmanifest' && site.manifest !== false) return send(200, 'application/manifest+json', '{"name":"QuickApp"}');
    if (path === '/service-worker.js' && site.manifest !== false) return send(200, 'text/javascript', 'self.addEventListener("fetch",()=>{})');
    // A host set up for a single-page app hands out the page for every other path.
    return site.spa === false ? send(404, 'text/plain', 'not found') : send(200, 'text/html', site.page ?? PAGE);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const run = (address: string) =>
  new Promise<{ code: number; out: string }>((done) => {
    execFile(process.execPath, [SCRIPT, address], (error, stdout, stderr) => {
      done({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` });
    });
  });

describe('the check of a published app', () => {
  it('passes for the normal app', async () => {
    const { code, out } = await run(await serve({}));
    expect(out).toContain('OK: ');
    expect(code).toBe(0);
  });

  it('fails when the read-only test build was published', async () => {
    const { code, out } = await run(await serve({ program: program('console.info("[read-only session] on (VITE_READ_ONLY_SESSION=true)");') }));
    expect(code).toBe(1);
    expect(out).toContain('FAIL  It is not the read-only test build');
  });

  it('fails when the browser-test build was published', async () => {
    const { code, out } = await run(await serve({ program: program('const u="http://127.0.0.1:54321";') }));
    expect(code).toBe(1);
    expect(out).toContain('FAIL  It is not the browser-test build');
  });

  it("fails when the app's program is missing", async () => {
    const { code, out } = await run(await serve({ program: null }));
    expect(code).toBe(1);
    expect(out).toContain("FAIL  The app's program is there");
  });

  it('fails when a page opened by its address is not handed out', async () => {
    const { code, out } = await run(await serve({ spa: false }));
    expect(code).toBe(1);
    expect(out).toContain('FAIL  A page opened by its address works (/auth)');
  });

  it('only notes a missing install manifest and service worker', async () => {
    const { code, out } = await run(await serve({ manifest: false }));
    expect(out).toContain('note  The install manifest is there');
    expect(out).toContain('OK: ');
    expect(code).toBe(0);
  });

  it('fails when nothing answers', async () => {
    const { code, out } = await run('http://127.0.0.1:9');
    expect(code).toBe(1);
    expect(out).toContain('FAIL  The app answers');
  });

  it('asks for an address when none is given', async () => {
    const { code, out } = await run('');
    expect(code).toBe(2);
    expect(out).toContain('Give the address');
  });
});
