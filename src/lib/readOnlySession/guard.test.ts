import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReadOnlyGuard, READ_ONLY_CODE, READ_ONLY_EVENT, type ReadOnlyGuard } from './guard';

const BACKEND = 'https://abcdefghijklmnopqrst.supabase.co';

type Sent = { method: string; url: string; headers: Record<string, string>; body: unknown };

let sent: Sent[];
let answers: Array<() => Response>;
let guard: ReadOnlyGuard;

const json = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  sent = [];
  answers = [];
  // Stands in for the network: nothing in these tests leaves the computer.
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => {
      headers[name] = value;
    });
    sent.push({
      method: (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase(),
      url: input instanceof Request ? input.url : String(input),
      headers,
      body: init?.body,
    });
    return (answers.shift() ?? json(200, []))();
  });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  guard = installReadOnlyGuard();
});

afterEach(() => {
  guard.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('changes', () => {
  it('are not sent, and come back as an ordinary refusal', async () => {
    const response = await fetch(`${BACKEND}/rest/v1/retailers`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Test shop' }),
    });

    expect(sent).toEqual([]);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: READ_ONLY_CODE,
      message: 'Read-only test session: not saved (add to retailers).',
      details: 'POST /rest/v1/retailers',
    });
    expect(guard.state.heldBack).toMatchObject([
      { area: 'table', what: 'add to retailers', method: 'POST', path: '/rest/v1/retailers' },
    ]);
    expect(guard.state.heldBackCount).toBe(1);
  });

  it('are held back whatever way the request is written', async () => {
    await fetch(new Request(`${BACKEND}/rest/v1/orders?id=eq.7`, { method: 'DELETE' }));
    await fetch(new URL(`${BACKEND}/rest/v1/beats?id=eq.7`), { method: 'patch', body: '{}' });
    await fetch(`${BACKEND}/functions/v1/send-order-confirmation-whatsapp`, { method: 'POST', body: '{}' });
    await fetch(`${BACKEND}/functions/v1/retailer-visit-insight`);
    await fetch(`${BACKEND}/storage/v1/object/retailer-photos/shop.jpg`, { method: 'POST', body: new FormData() });
    await fetch(`${BACKEND}/auth/v1/signup`, { method: 'POST', body: '{}' });

    expect(sent).toEqual([]);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual([
      'remove from orders',
      'change in beats',
      'send-order-confirmation-whatsapp',
      'retailer-visit-insight',
      'upload to folder retailer-photos',
      'new account',
    ]);
  });

  it('are judged by the method that is really sent', async () => {
    // What is given next to a request wins over what the request itself says.
    const written = await fetch(new Request(`${BACKEND}/rest/v1/retailers`), { method: 'POST', body: '{}' });
    const read = await fetch(new Request(`${BACKEND}/rest/v1/retailers`, { method: 'DELETE' }), { method: 'GET' });

    expect(written.status).toBe(403);
    expect(read.status).toBe(200);
    expect(sent.map((request) => request.method)).toEqual(['GET']);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual(['add to retailers']);
  });

  it('are held back when the address has no host of its own', async () => {
    const response = await fetch('/rest/v1/retailers', { method: 'POST', body: '{}' });
    await fetch('/functions/v1/send-order-confirmation-whatsapp', { method: 'POST', body: '{}' });

    expect(sent).toEqual([]);
    expect(response.status).toBe(403);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual([
      'add to retailers', 'send-order-confirmation-whatsapp',
    ]);
  });

  it('are held back when the address is written in an unusual way', async () => {
    await fetch('https://abcdefghijklmnopqrst.supabase.co./rest/v1/retailers', { method: 'POST', body: '{}' });
    await fetch('https://abcdefghijklmnopqrst.supabase.co./%72est/v1/retailers', { method: 'POST', body: '{}' });
    await fetch(`${BACKEND}/storage/v1/object/list/a/b.jpg`, { method: 'POST', body: new FormData() });

    expect(sent).toEqual([]);
    expect(guard.state.heldBackCount).toBe(3);
  });

  it('include a sign-out that would reach other devices, and not the one of this browser', async () => {
    const everywhere = await fetch(`${BACKEND}/auth/v1/logout?scope=global`, { method: 'POST' });
    const unnamed = await fetch(`${BACKEND}/auth/v1/logout`, { method: 'POST' });
    const here = await fetch(`${BACKEND}/auth/v1/logout?scope=local`, { method: 'POST' });

    expect([everywhere.status, unnamed.status, here.status]).toEqual([403, 403, 200]);
    expect(sent.map((request) => request.url)).toEqual([`${BACKEND}/auth/v1/logout?scope=local`]);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual([
      'sign-out on every device', 'sign-out on every device',
    ]);
  });

  it('are refused without a body when the request was a HEAD', async () => {
    const response = await fetch(`${BACKEND}/functions/v1/health`, { method: 'HEAD' });
    expect(response.status).toBe(403);
    expect(await response.text()).toBe('');
  });

  it('are announced on the page', async () => {
    const heard = vi.fn();
    window.addEventListener(READ_ONLY_EVENT, heard);
    await fetch(`${BACKEND}/rest/v1/retailers`, { method: 'POST', body: '{}' });
    window.removeEventListener(READ_ONLY_EVENT, heard);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('keep only the newest 500 in the list and count them all', async () => {
    for (let i = 0; i < 510; i += 1) {
      await fetch(`${BACKEND}/rest/v1/module_usage_logs`, { method: 'POST', body: '{}' });
    }
    expect(guard.state.heldBack).toHaveLength(500);
    expect(guard.state.heldBackCount).toBe(510);
  });
});

describe('reads and everything outside the backend', () => {
  it('go out untouched', async () => {
    const init = { headers: { apikey: 'k' } };
    await fetch(`${BACKEND}/rest/v1/retailers?select=id,name&order=name`, init);
    await fetch(`${BACKEND}/storage/v1/object/sign/tally-connector/setup.exe`, { method: 'POST', body: '{"expiresIn":3600}' });
    await fetch('https://nominatim.openstreetmap.org/reverse?format=json', { method: 'POST', body: 'x' });

    expect(sent.map((request) => `${request.method} ${request.url}`)).toEqual([
      `GET ${BACKEND}/rest/v1/retailers?select=id,name&order=name`,
      `POST ${BACKEND}/storage/v1/object/sign/tally-connector/setup.exe`,
      'POST https://nominatim.openstreetmap.org/reverse?format=json',
    ]);
    expect(sent[0].headers).toEqual({ apikey: 'k' });
    expect(guard.state.heldBack).toEqual([]);
  });

  it('lets a sign-in through exactly as it was written', async () => {
    const body = JSON.stringify({ any: 'thing' });
    await fetch(`${BACKEND}/auth/v1/token?grant_type=password`, { method: 'POST', body });
    expect(sent).toMatchObject([{ method: 'POST', url: `${BACKEND}/auth/v1/token?grant_type=password`, body }]);
  });
});

describe('database functions', () => {
  const call = (fn: string, args: unknown, extra = '') =>
    fetch(`${BACKEND}/rest/v1/rpc/${fn}${extra}`, {
      method: 'POST',
      headers: {
        apikey: 'k',
        Authorization: 'Bearer t',
        'Content-Type': 'application/json',
        'Content-Profile': 'public',
        Prefer: 'count=exact',
      },
      body: JSON.stringify(args),
    });

  it('are sent as a read, with their values in the address', async () => {
    answers.push(json(200, [{ id: 1 }]));
    const response = await call('get_report', { p_days: 7, p_ids: ['a', 'b'], p_user: null }, '?select=id&limit=5');

    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe('GET');
    expect(sent[0].body).toBeUndefined();
    const address = new URL(sent[0].url);
    expect(address.pathname).toBe('/rest/v1/rpc/get_report');
    expect(Object.fromEntries(address.searchParams)).toEqual({
      select: 'id', limit: '5', p_days: '7', p_ids: '["a","b"]',
    });
    expect(sent[0].headers).toEqual({
      apikey: 'k', authorization: 'Bearer t', 'accept-profile': 'public', prefer: 'count=exact',
    });
    expect(await response.json()).toEqual([{ id: 1 }]);
    expect(guard.state.heldBack).toEqual([]);
    // The empty value could not be sent; that is kept, so a difference can be traced.
    expect(guard.state.sentWithoutEmpty).toMatchObject([{ what: 'get_report: p_user' }]);
  });

  it('leave no note when every value could be sent', async () => {
    await call('get_report', { p_days: 7 });
    expect(guard.state.sentWithoutEmpty).toEqual([]);
  });

  it('that try to write are stopped by the database, and that is recorded as held back', async () => {
    answers.push(json(405, { code: '25006', message: 'cannot execute INSERT in a read-only transaction' }));
    const response = await call('tally_enqueue_manual_command', { p_command: 'PULL_MASTERS' });

    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe('GET');
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: READ_ONLY_CODE });
    expect(guard.state.heldBack).toMatchObject([
      { area: 'database function', what: 'tally_enqueue_manual_command' },
    ]);
  });

  const malformed = (text: string) =>
    json(400, { code: '22P02', details: null, hint: null, message: `malformed array literal: "${text}"` });

  it('get a list written the database\'s way when the function takes that kind of list', async () => {
    answers.push(malformed('["a","b"]'), json(200, [1]));
    const response = await call('get_by_ids', { p_ids: ['a', 'b'] });

    expect(sent).toHaveLength(2);
    expect(new URL(sent[0].url).searchParams.get('p_ids')).toBe('["a","b"]');
    expect(new URL(sent[1].url).searchParams.get('p_ids')).toBe('{"a","b"}');
    expect(response.status).toBe(200);
    expect(guard.state.couldNotRead).toEqual([]);
  });

  // {} would also be a JSON object: a function that takes JSON must get [].
  it('send an empty list as [] and rewrite it only when the database asks', async () => {
    await call('save_items_preview', { p_items: [] });
    expect(sent).toHaveLength(1);
    expect(new URL(sent[0].url).searchParams.get('p_items')).toBe('[]');

    sent.length = 0;
    answers.push(malformed('[]'), json(200, []));
    await call('get_by_ids', { p_ids: [] });
    expect(sent.map((request) => new URL(request.url).searchParams.get('p_ids'))).toEqual(['[]', '{}']);
  });

  it('rewrite only the list the database names, one at a time', async () => {
    answers.push(malformed('["x"]'), malformed('[1,2]'), json(200, []));
    const response = await call('mixed', { p_tags: ['x'], p_json: ['keep', 'me'], p_counts: [1, 2] });

    expect(response.status).toBe(200);
    expect(sent.map((request) => Object.fromEntries(new URL(request.url).searchParams))).toEqual([
      { p_tags: '["x"]', p_json: '["keep","me"]', p_counts: '[1,2]' },
      { p_tags: '{"x"}', p_json: '["keep","me"]', p_counts: '[1,2]' },
      { p_tags: '{"x"}', p_json: '["keep","me"]', p_counts: '{1,2}' },
    ]);
  });

  it('are not guessed at when two lists are the same and the database refuses one', async () => {
    answers.push(malformed('[]'));
    const response = await call('mixed', { p_ids: [], p_items: [] });

    expect(sent).toHaveLength(1);
    expect(response.status).toBe(403);
    expect(guard.state.couldNotRead).toMatchObject([
      { what: 'mixed: p_ids and p_items hold the same list, and which of them the database refused cannot be told' },
    ]);
  });

  it('are not sent twice when the database refuses something that is not a list', async () => {
    answers.push(json(400, { code: '22P02', message: 'invalid input syntax for type uuid: "not-an-id"' }));
    const response = await call('get_one', { p_id: 'not-an-id', p_ids: ['a'] });
    expect(sent).toHaveLength(1);
    expect(response.status).toBe(400);
  });

  it('that catch the database\'s refusal and report it themselves count as held back', async () => {
    answers.push(json(200, { success: false, error: 'cannot execute INSERT in a read-only transaction' }));
    const caught = await call('save_visit', { p_retailer: 'r-1' });
    answers.push(json(400, { code: 'P0001', message: 'Could not save: cannot execute UPDATE in a read-only transaction' }));
    const passedOn = await call('close_visit', { p_visit: 'v-1' });

    // The app gets the function's own answer; the list shows what was tried.
    expect(await caught.json()).toMatchObject({ success: false });
    expect(passedOn.status).toBe(400);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual(['save_visit', 'close_visit']);
    expect(guard.state.heldBackCount).toBe(2);
  });

  it('whose long answer happens to hold those words are plain reads', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: i, note: 'cannot execute INSERT in a read-only transaction' }));
    answers.push(json(200, rows));
    const response = await call('get_error_log', { p_days: 7 });

    expect(await response.json()).toHaveLength(200);
    expect(guard.state.heldBack).toEqual([]);
  });

  it('that need an empty value cannot be read, and say so', async () => {
    answers.push(json(404, { code: 'PGRST202', message: 'Could not find the function' }));
    const response = await call('get_report', { p_days: 7, p_user: null });

    expect(response.status).toBe(403);
    expect((await response.json()).message).toContain('it needs an empty value for p_user');
    expect(guard.state.couldNotRead).toMatchObject([{ what: 'get_report: it needs an empty value for p_user' }]);
    expect(guard.state.couldNotReadCount).toBe(1);
    expect(guard.state.heldBack).toEqual([]);
  });

  // Two functions of one name: without the empty value the database cannot choose.
  it('that the database cannot choose between without the empty value cannot be read either', async () => {
    answers.push(json(300, { code: 'PGRST203', message: 'Could not choose the best candidate function' }));
    const response = await call('get_productivity_summary', { user_full_name: 'A', start_date: null });

    expect(response.status).toBe(403);
    expect(guard.state.couldNotRead).toMatchObject([
      { what: 'get_productivity_summary: it needs an empty value for start_date' },
    ]);
  });

  it('that do not exist answer as they always do', async () => {
    answers.push(json(404, { code: 'PGRST202', message: 'Could not find the function' }));
    const response = await call('no_such_function', { p_days: 7 });
    expect(response.status).toBe(404);
    expect(guard.state.couldNotRead).toEqual([]);
  });

  it('are not sent at all when a read would change their meaning', async () => {
    const filterLike = await call('search_retailers', { p_search: 'eq.5' });
    const tooLong = await call('get_by_ids', { p_ids: Array.from({ length: 400 }, (_, i) => `00000000-0000-0000-0000-${i}`) });
    const notJson = await fetch(`${BACKEND}/rest/v1/rpc/import_rows`, { method: 'POST', body: new FormData() });

    expect(sent).toEqual([]);
    expect([filterLike.status, tooLong.status, notJson.status]).toEqual([403, 403, 403]);
    expect(guard.state.couldNotRead).toHaveLength(3);
  });
});

describe('other ways out of the page', () => {
  it('holds back a beacon to the backend and lets other beacons go', () => {
    guard.remove();
    const beacons: string[] = [];
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      writable: true,
      value: (url: string | URL) => {
        beacons.push(String(url));
        return true;
      },
    });
    guard = installReadOnlyGuard();

    expect(navigator.sendBeacon(`${BACKEND}/rest/v1/module_usage_logs?id=eq.1`, '{}')).toBe(false);
    expect(navigator.sendBeacon('https://example.com/collect', '{}')).toBe(true);
    expect(beacons).toEqual(['https://example.com/collect']);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual(['add to module_usage_logs']);

    guard.remove();
    Reflect.deleteProperty(navigator, 'sendBeacon');
    guard = installReadOnlyGuard();
  });

  it('judges an XMLHttpRequest by the address it was last opened with', () => {
    const request = new XMLHttpRequest();
    request.open('GET', 'https://example.com/anything');
    request.open('POST', `${BACKEND}/auth/v1/logout?scope=global`);
    expect(() => request.send()).toThrow(/Read-only test session/);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual(['sign-out on every device']);
  });

  it('holds back a change sent with XMLHttpRequest', () => {
    const request = new XMLHttpRequest();
    request.open('POST', `${BACKEND}/rest/v1/retailers`);
    expect(() => request.send('{}')).toThrow(/Read-only test session/);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual(['add to retailers']);
  });
});

describe('the check on the guard itself', () => {
  type Entry = { name: string; initiatorType: string };
  let report: (entries: Entry[]) => void;

  beforeEach(() => {
    guard.remove();
    // Stands in for the browser's own list of finished requests.
    vi.stubGlobal('PerformanceObserver', class {
      constructor(callback: (list: { getEntries: () => Entry[] }) => void) {
        report = (entries) => callback({ getEntries: () => entries });
      }
      observe(): void {}
      disconnect(): void {}
    });
    guard = installReadOnlyGuard();
  });

  it('stays quiet about requests that went through the guard', async () => {
    await fetch(`${BACKEND}/rest/v1/retailers?select=id`);
    await fetch(`${BACKEND}/rest/v1/retailers?select=id`);
    answers.push(json(200, []));
    await fetch(`${BACKEND}/rest/v1/rpc/get_report`, { method: 'POST', body: '{"p_days":7}' });

    report([
      { name: `${BACKEND}/rest/v1/retailers?select=id`, initiatorType: 'fetch' },
      { name: `${BACKEND}/rest/v1/retailers?select=id`, initiatorType: 'fetch' },
      { name: `${BACKEND}/rest/v1/rpc/get_report?p_days=7`, initiatorType: 'fetch' },
      { name: `${BACKEND}/storage/v1/object/public/product-images/a.png`, initiatorType: 'img' },
      { name: 'https://nominatim.openstreetmap.org/reverse', initiatorType: 'fetch' },
    ]);
    expect(guard.state.slippedPast).toEqual([]);
  });

  it('reports a request to the backend that it never saw', async () => {
    await fetch(`${BACKEND}/rest/v1/retailers?select=id`);
    report([
      { name: `${BACKEND}/rest/v1/retailers?select=id`, initiatorType: 'fetch' },
      { name: `${BACKEND}/rest/v1/retailers?select=id`, initiatorType: 'fetch' },
      { name: `${BACKEND}/rest/v1/orders`, initiatorType: 'xmlhttprequest' },
    ]);
    expect(guard.state.slippedPast).toEqual([`${BACKEND}/rest/v1/retailers`, `${BACKEND}/rest/v1/orders`]);
  });
});

describe('putting the guard in place', () => {
  it('happens once, however often it is asked for', () => {
    expect(installReadOnlyGuard()).toBe(guard);
  });

  it('can be undone', async () => {
    guard.remove();
    await fetch(`${BACKEND}/rest/v1/retailers`, { method: 'POST', body: '{}' });
    expect(sent).toHaveLength(1);
    guard = installReadOnlyGuard();
  });
});
