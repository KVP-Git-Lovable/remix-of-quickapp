// @vitest-environment node
//
// scripts/qa/check-readonly.mjs is what people and test runs rely on before they
// sign in: "OK" has to mean the app on that address holds every change back.
// These tests run the real script against stand-in servers on this machine.
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve(process.cwd(), 'scripts/qa/check-readonly.mjs');

// A made-up project: no such backend exists, and nothing here connects to it.
const PROJECT = 'abcdefghijklmnopqrst';
const BACKEND = `https://${PROJECT}.supabase.co`;

type Files = Record<string, string | { body: string; type: string }>;

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** A server that hands out the given files and, like Vite, its page for any other address. */
async function serve(files: Files): Promise<string> {
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0];
    const file = files[path] ?? files['/'];
    const body = typeof file === 'string' ? file : file.body;
    const type =
      typeof file !== 'string' ? file.type : path in files && /\.(js|ts|tsx)$/.test(path) ? 'text/javascript' : 'text/html';
    response.writeHead(200, { 'Content-Type': type });
    response.end(body);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function check(address: string): Promise<{ code: number; said: string }> {
  return new Promise((done) => {
    execFile(process.execPath, [SCRIPT, address], (error, stdout, stderr) => {
      done({ code: error ? Number(error.code ?? 1) : 0, said: `${stdout}${stderr}` });
    });
  });
}

// --- the dev server -----------------------------------------------------------

const DEV_PAGE = '<html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>';
const flagFile = (setting: string) =>
  `import.meta.env = {"BASE_URL": "/", "MODE": "readonly", ${setting}"DEV": true};\nexport function isReadOnlySession() { return import.meta.env.VITE_READ_ONLY_SESSION === "true"; }\n`;
const MAIN_GUARD_FIRST =
  'import __vite__cjsImport0 from "/node_modules/.vite/deps/react.js?v=1";\nimport "/src/lib/readOnlySession/install.ts";\nimport App from "/src/App.tsx";\n';
const MAIN_GUARD_LATER = 'import App from "/src/App.tsx";\nimport "/src/lib/readOnlySession/install.ts";\n';

function devServer(setting: string, main: string): Promise<string> {
  return serve({
    '/': DEV_PAGE,
    '/src/lib/readOnlySession/flag.ts': flagFile(setting),
    '/src/main.tsx': main,
  });
}

// --- the built app ------------------------------------------------------------

const START_FILE = '/assets/index-AbCd1234.js';
const BUILT_PAGE = `<html><head><script type="module" crossorigin src="${START_FILE}"></script></head><body><div id="root"></div></body></html>`;
const FILLER = 'function f(){return 1}'.repeat(40);
const switchOn = (setting: string, address = BACKEND) =>
  `{const t=g({extraHosts:h("${address}")});b(t.state),console.info("[read-only session] on (VITE_READ_ONLY_SESSION=${setting}): the app can sign in and read.")}`;
const CLIENT = `const u="${BACKEND}",c=k(u);`;

function builtApp(startFile: string, more: Files = {}): Promise<string> {
  return serve({ '/': BUILT_PAGE, [START_FILE]: startFile, ...more });
}

describe('check-readonly: the dev server', () => {
  it('says OK for a read-only start that loads the guard first', async () => {
    const answer = await check(await devServer('"VITE_READ_ONLY_SESSION": "true", ', MAIN_GUARD_FIRST));
    expect(answer.said).toContain('OK:');
    expect(answer.said).toContain('(dev server)');
    expect(answer.code).toBe(0);
  });

  it('refuses a normal start', async () => {
    const answer = await check(await devServer('', MAIN_GUARD_FIRST));
    expect(answer.said).toContain('NOT SAFE');
    expect(answer.said).toContain('started normally');
    expect(answer.code).toBe(1);
  });

  it('refuses a start with the setting switched off', async () => {
    const answer = await check(await devServer('"VITE_READ_ONLY_SESSION": "false", ', MAIN_GUARD_FIRST));
    expect(answer.said).toContain('NOT SAFE');
    expect(answer.code).toBe(1);
  });

  it('refuses when the guard is no longer the first file of the app', async () => {
    const answer = await check(await devServer('"VITE_READ_ONLY_SESSION": "true", ', MAIN_GUARD_LATER));
    expect(answer.said).toContain('no longer loads the read-only guard first');
    expect(answer.code).toBe(1);
  });
});

describe('check-readonly: the built app', () => {
  it('says OK for a read-only build that switches the guard on before it reaches for the backend', async () => {
    const answer = await check(await builtApp(`${FILLER}${switchOn('true')}${FILLER}${CLIENT}`));
    expect(answer.said).toContain('OK:');
    expect(answer.said).toContain('(built app)');
    expect(answer.code).toBe(0);
  });

  it('refuses a normal build', async () => {
    const answer = await check(await builtApp(`${FILLER}${CLIENT}`));
    expect(answer.said).toContain('normal build');
    expect(answer.code).toBe(1);
  });

  it('refuses a build that holds the guard but was made without the setting', async () => {
    const answer = await check(await builtApp(`${FILLER}${switchOn('undefined')}${FILLER}${CLIENT}`));
    expect(answer.said).toContain('normal build');
    expect(answer.code).toBe(1);
  });

  it('refuses a build that reaches for the backend before the guard is switched on', async () => {
    const answer = await check(await builtApp(`${CLIENT}${FILLER}${switchOn('true')}`));
    expect(answer.said).toContain('reaches for the backend before');
    expect(answer.code).toBe(1);
  });

  it('refuses a build that names the project before the guard is switched on', async () => {
    const answer = await check(await builtApp(`const p="${PROJECT}";${FILLER}${switchOn('true')}${FILLER}${CLIENT}`));
    expect(answer.said).toContain('reaches for the backend before');
    expect(answer.code).toBe(1);
  });

  it('refuses a build whose guard does not show which backend it covers', async () => {
    const hidden = `console.info("[read-only session] on (VITE_READ_ONLY_SESSION=true): the app can sign in and read.")`;
    const answer = await check(await builtApp(`${FILLER}${hidden}${FILLER}${CLIENT}`));
    expect(answer.said).toContain('does not show which backend');
    expect(answer.code).toBe(1);
  });

  it('refuses a build that loads a file knowing the backend before its own code', async () => {
    const answer = await check(
      await builtApp(`import{k}from"./vendor-12345678.js";${FILLER}${switchOn('true')}`, {
        '/assets/vendor-12345678.js': `export const k=()=>fetch("${BACKEND}/rest/v1/x");`,
      }),
    );
    expect(answer.said).toContain('loads code that knows the backend');
    expect(answer.code).toBe(1);
  });

  it('follows the files that such a file loads in turn', async () => {
    const answer = await check(
      await builtApp(`import"./a-12345678.js";${FILLER}${switchOn('true')}`, {
        '/assets/a-12345678.js': 'import{k}from"./b-12345678.js";export const a=1;',
        '/assets/b-12345678.js': `export const k="${PROJECT}";`,
      }),
    );
    expect(answer.said).toContain('loads code that knows the backend');
    expect(answer.code).toBe(1);
  });

  it('accepts a file loaded first that knows nothing of the backend, and files loaded on demand', async () => {
    const answer = await check(
      await builtApp(
        `import{r}from"./react-12345678.js";${FILLER}${switchOn('true')}${FILLER}${CLIENT}const later=()=>import("./page-12345678.js");`,
        { '/assets/react-12345678.js': 'export const r=1;' },
      ),
    );
    expect(answer.said).toContain('OK:');
    expect(answer.code).toBe(0);
  });

  it('refuses when a file loaded first cannot be read', async () => {
    const answer = await check(await builtApp(`import{r}from"./gone-12345678.js";${FILLER}${switchOn('true')}`));
    expect(answer.said).toContain('could not be read');
    expect(answer.code).toBe(1);
  });

  it('refuses a build that has a service worker', async () => {
    const answer = await check(
      await builtApp(`${FILLER}${switchOn('true')}${FILLER}${CLIENT}`, {
        '/service-worker.js': { body: 'self.addEventListener("fetch",()=>{});', type: 'text/javascript' },
      }),
    );
    expect(answer.said).toContain('service worker');
    expect(answer.code).toBe(1);
  });
});

describe('check-readonly: anything else on the address', () => {
  it('refuses another program', async () => {
    const answer = await check(await serve({ '/': '<html><body>Hello</body></html>' }));
    expect(answer.said).toContain('is not this app');
    expect(answer.code).toBe(1);
  });

  it('refuses when nothing answers', async () => {
    const address = await serve({ '/': DEV_PAGE });
    await new Promise<void>((done) => servers.splice(0)[0].close(() => done()));
    const answer = await check(address);
    expect(answer.said).toContain('no app answered');
    expect(answer.code).toBe(1);
  });
});
