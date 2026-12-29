import { afterEach, describe, expect, it, vi } from 'vitest';
import mainSource from '../../main.tsx?raw';
import { BANNER_ID, TITLE_MARK, bannerText } from './banner';
import type { ReadOnlyGuard, ReadOnlySessionState } from './guard';

type WithGuard = typeof globalThis & { __readOnlyGuard?: ReadOnlyGuard };

afterEach(() => {
  (globalThis as WithGuard).__readOnlyGuard?.remove();
  document.getElementById(BANNER_ID)?.remove();
  delete document.documentElement.dataset.readOnlySession;
  document.title = '';
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('starting the app', () => {
  // The guard covers everything only when it is in place before any other code
  // of the app runs, so it has to stay the first import of the entry file.
  it('loads the read-only guard before anything else', () => {
    const firstImport = /^import\s+(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/m.exec(mainSource)?.[1];
    expect(firstImport).toBe('./lib/readOnlySession/install');
  });

  it('changes nothing in a normal start', async () => {
    const fetchBefore = globalThis.fetch;
    await import('./install');

    expect((globalThis as WithGuard).__readOnlyGuard).toBeUndefined();
    expect(globalThis.fetch).toBe(fetchBefore);
    expect(document.getElementById(BANNER_ID)).toBeNull();
    expect(document.documentElement.dataset.readOnlySession).toBeUndefined();
    expect(document.title).toBe('');
  });

  it('puts the guard and its label in place in a read-only test session', async () => {
    const network = vi.fn(async () => new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', network);
    vi.stubEnv('VITE_READ_ONLY_SESSION', 'true');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await import('./install');

    const label = document.getElementById(BANNER_ID);
    expect(label?.textContent).toBe('Read-only test session: nothing is saved');
    // A test service lists the controls of a page for its AI: the label is one of them,
    // it can be hit by the pointer, and the Tab key passes it by.
    expect(label?.tagName).toBe('BUTTON');
    expect(label?.style.pointerEvents).toBe('');
    expect(label?.tabIndex).toBe(-1);
    expect(document.documentElement.dataset.readOnlySession).toBe('active');

    const response = await fetch('https://abcdefghijklmnopqrst.supabase.co/rest/v1/retailers', {
      method: 'POST',
      body: '{}',
    });
    expect(response.status).toBe(403);
    expect(network).not.toHaveBeenCalled();
    expect(label?.textContent).toBe('Read-only test session: nothing is saved (held back: 1)');
    expect(label?.dataset.heldBack).toBe('1');
  });

  it('passes a click on the label on to what lies under it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
    vi.stubEnv('VITE_READ_ONLY_SESSION', 'true');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await import('./install');

    const label = document.getElementById(BANNER_ID) as HTMLElement;
    const button = document.createElement('button');
    const pressed = vi.fn();
    button.addEventListener('click', pressed);
    document.body.appendChild(button);
    // jsdom has no layout: say what lies under the label while it lets the pointer through.
    const whatLiesThere = vi.fn(() => (label.style.pointerEvents === 'none' ? button : label));
    Object.defineProperty(document, 'elementFromPoint', { value: whatLiesThere, configurable: true });

    label.click();

    expect(pressed).toHaveBeenCalledTimes(1);
    expect(label.style.pointerEvents).toBe('');
    button.remove();
    Reflect.deleteProperty(document, 'elementFromPoint');
  });

  it('keeps its mark at the start of the page title, whatever the app sets', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
    vi.stubEnv('VITE_READ_ONLY_SESSION', 'true');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    document.title = 'QuickApp';
    await import('./install');
    expect(document.title).toBe(`${TITLE_MARK} QuickApp`);

    document.title = 'My Retailers';
    await vi.waitFor(() => expect(document.title).toBe(`${TITLE_MARK} My Retailers`));

    // A page without a title of its own gets the mark alone, once.
    document.title = '';
    await vi.waitFor(() => expect(document.title).toBe(TITLE_MARK));
  });

  it('is off for any other value of the setting', async () => {
    vi.stubEnv('VITE_READ_ONLY_SESSION', '1');
    await import('./install');
    expect((globalThis as WithGuard).__readOnlyGuard).toBeUndefined();
  });
});

describe('the label', () => {
  const state = (over: Partial<ReadOnlySessionState>): ReadOnlySessionState => ({
    active: true, heldBack: [], heldBackCount: 0, couldNotRead: [], couldNotReadCount: 0,
    sentWithoutEmpty: [], slippedPast: [], ...over,
  });

  it('says that nothing is saved and counts what was held back', () => {
    expect(bannerText(state({}))).toBe('Read-only test session: nothing is saved');
    expect(bannerText(state({ heldBackCount: 3 }))).toBe('Read-only test session: nothing is saved (held back: 3)');
  });

  it('counts the function calls that could not be sent as a read', () => {
    expect(bannerText(state({ couldNotReadCount: 2 })))
      .toBe('Read-only test session: nothing is saved (could not be read: 2)');
    expect(bannerText(state({ heldBackCount: 3, couldNotReadCount: 1 })))
      .toBe('Read-only test session: nothing is saved (held back: 3, could not be read: 1)');
  });

  it('warns when a request got past the guard', () => {
    expect(bannerText(state({ heldBackCount: 3, slippedPast: ['https://x.supabase.co/rest/v1/orders'] })))
      .toBe('Read-only guard bypassed. Stop this test session.');
  });
});
