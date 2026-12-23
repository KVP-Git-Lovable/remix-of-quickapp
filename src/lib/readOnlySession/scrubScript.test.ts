// @vitest-environment node
//
// scripts/qa/scrub-testsprite.mjs stands between the test files TestSprite
// writes (with the test sign-in in them as plain text) and this public
// repository. These tests feed it files shaped like TestSprite's.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

const SCRIPT = resolve(process.cwd(), 'scripts/qa/scrub-testsprite.mjs');

type Scrubbed = { text: string; changes: string[]; problems: string[] };
let scrub: (text: string, secrets?: [string, string][]) => Scrubbed;
let MARK: string;

beforeAll(async () => {
  const script = (await import(/* @vite-ignore */ pathToFileURL(SCRIPT).href)) as { scrub: typeof scrub; MARK: string };
  scrub = script.scrub;
  MARK = script.MARK;
});

// Made-up values: no such account exists.
const EMAIL = 'someone@tests.example';
const PASSWORD = 'not-a-real-password';
const SECRETS: [string, string][] = [['QA_TEST_EMAIL', EMAIL], ['QA_TEST_PASSWORD', PASSWORD]];

/** A file shaped like the ones TestSprite exports. */
const generated = (steps: string) => `import asyncio
import re
from playwright import async_api
from playwright.async_api import expect

async def run_test():
    pw = None
    try:
        page = await context.new_page()
        # -> navigate
        await page.goto("http://localhost:8080")
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
${steps}
    finally:
        pass

asyncio.run(run_test())
`;

const signInSteps = `        elem = page.get_by_role("textbox", name="Email Address")
        await elem.fill("${EMAIL}")
        elem = page.get_by_role("textbox", name="Enter your password")
        await elem.fill("${PASSWORD}")
        await page.goto("http://localhost:8080/pending-payments-all")`;

describe('scrub', () => {
  it('takes the sign-in out and reads it from the environment instead', () => {
    const { text, problems } = scrub(generated(signInSteps), SECRETS);

    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(PASSWORD);
    expect(text).toContain('await elem.fill(os.environ["QA_TEST_EMAIL"])');
    expect(text).toContain('await elem.fill(os.environ["QA_TEST_PASSWORD"])');
    expect(text).toMatch(/^import os$/m);
    expect(problems).toEqual([]);
  });

  it('reads the address of the app from QA_BASE_URL and keeps the paths', () => {
    const { text } = scrub(generated(signInSteps), SECRETS);

    expect(text).toContain('BASE_URL = os.environ.get("QA_BASE_URL", "http://localhost:8080").rstrip("/")');
    expect(text).toContain('await page.goto(BASE_URL)');
    expect(text).toContain('await page.goto(BASE_URL + "/pending-payments-all")');
    expect(text.match(/localhost:8080/g)).toHaveLength(1);
  });

  it('puts the check of the read-only marks before the first thing a test types', () => {
    const { text } = scrub(generated(signInSteps), SECRETS);

    const check = text.indexOf(MARK);
    expect(check).toBeGreaterThan(text.indexOf('await page.goto(BASE_URL)'));
    expect(check).toBeLessThan(text.indexOf('.fill('));
    expect(text).toContain('to_have_title(re.compile(r"^\\[Read-only test\\]")');
    expect(text).toContain('page.locator("#read-only-session-banner")');
  });

  it('leaves a file it has cleaned exactly as it is', () => {
    const once = scrub(generated(signInSteps), SECRETS).text;
    const twice = scrub(once, SECRETS);

    expect(twice.text).toBe(once);
    expect(twice.changes).toEqual([]);
    expect(twice.problems).toEqual([]);
  });

  it('says so when it finds no place for the check', () => {
    const odd = 'import asyncio\nimport re\nfrom playwright.async_api import expect\n\nprint("no page is opened here")\n';

    expect(scrub(odd, SECRETS).problems).toContain('no check of the read-only marks');
  });

  it('says so when the sign-in is somewhere it cannot replace', () => {
    const inComment = generated(`        # typed ${PASSWORD} into the form`);

    expect(scrub(inComment, SECRETS).problems).toContain('the sign-in is still in the file');
  });
});

describe('the script', () => {
  const folders: string[] = [];
  afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

  const project = (withSignIn: boolean) => {
    const folder = mkdtempSync(join(tmpdir(), 'scrub-'));
    folders.push(folder);
    mkdirSync(join(folder, 'tmp'));
    if (withSignIn) writeFileSync(join(folder, 'tmp', 'config.json'), JSON.stringify({ loginUser: EMAIL, loginPassword: PASSWORD }));
    writeFileSync(join(folder, 'TC001_Sign_in.py'), generated(signInSteps));
    return folder;
  };
  const run = (...args: string[]) =>
    new Promise<{ code: number; out: string }>((done) => {
      execFile(process.execPath, [SCRIPT, ...args], (error, stdout, stderr) => {
        done({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` });
      });
    });

  it('with --check refuses files that still hold the sign-in, changes nothing and never prints it', async () => {
    const folder = project(true);

    const { code, out } = await run(folder, '--check');

    expect(code).toBe(1);
    expect(out).toContain('NOT CLEAN');
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain(PASSWORD);
    expect(readFileSync(join(folder, 'TC001_Sign_in.py'), 'utf8')).toContain(PASSWORD);
  });

  it('cleans the files, after which --check passes', async () => {
    const folder = project(true);

    const cleaned = await run(folder);
    const checked = await run(folder, '--check');

    expect(cleaned.code).toBe(0);
    expect(cleaned.out).not.toContain(PASSWORD);
    expect(readFileSync(join(folder, 'TC001_Sign_in.py'), 'utf8')).not.toContain(PASSWORD);
    expect(checked.code).toBe(0);
    expect(checked.out).toContain('OK: 1 test file(s)');
  });

  it('without the setup file says that it cannot see a sign-in', async () => {
    const folder = project(false);

    const { out } = await run(folder);

    expect(out).toContain('No sign-in in testsprite_tests/tmp/config.json');
  });
});
