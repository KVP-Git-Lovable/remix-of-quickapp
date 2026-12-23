/**
 * The guard under the real Supabase client library, as the app uses it.
 * The network is a stand-in: nothing in these tests leaves the computer, and
 * the project address is made up.
 */
import { createClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReadOnlyGuard, READ_ONLY_CODE, type ReadOnlyGuard } from './guard';

const BACKEND = 'https://abcdefghijklmnopqrst.supabase.co';

let sent: string[];
let guard: ReadOnlyGuard | undefined;
/** When true, the stand-in accepts the sign-in and answers with a session. */
let signInWorks: boolean;

/** A session as the sign-in service answers it. The token is put together here, it is no real one. */
function madeUpSession(): Record<string, unknown> {
  const part = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, '');
  const token = [
    part({ alg: 'none', typ: 'JWT' }),
    part({ sub: 'tester-1', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 }),
    'not-signed',
  ].join('.');
  return {
    access_token: token,
    token_type: 'bearer',
    expires_in: 3600,
    refresh_token: 'made-up-refresh-value',
    user: { id: 'tester-1', aud: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {} },
  };
}

const newClient = () =>
  createClient(BACKEND, 'public-test-value', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

function standInNetwork(): void {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    sent.push(`${method} ${url.pathname}${url.search}`);
    const signIn = url.pathname.startsWith('/auth/v1/token');
    const body = signIn
      ? (signInWorks ? madeUpSession() : { error: 'invalid_grant', error_description: 'Invalid login credentials' })
      : url.pathname.startsWith('/storage/v1/object/sign')
        ? { signedURL: '/object/sign/tally-connector/setup.exe?token=abc' }
        : [];
    const status = signIn && !signInWorks ? 400 : 200;
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  });
}

beforeEach(() => {
  sent = [];
  signInWorks = false;
  standInNetwork();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  guard?.remove();
  guard = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the Supabase client in a read-only session', () => {
  it('cannot add, change or remove a row', async () => {
    guard = installReadOnlyGuard();
    const supabase = newClient();

    const added = await supabase.from('retailers').insert({ name: 'Test shop' }).select().single();
    const changed = await supabase.from('orders').update({ status: 'cancelled' }).eq('id', 7);
    const merged = await supabase.from('retailer_payment_collections').upsert({ id: 7, amount: 100 });
    const removed = await supabase.from('beats').delete().eq('id', 7);

    expect(sent).toEqual([]);
    for (const result of [added, changed, merged, removed]) {
      expect(result.data).toBeNull();
      expect(result.error?.code).toBe(READ_ONLY_CODE);
      expect(result.status).toBe(403);
    }
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual([
      'add to retailers',
      'change in orders',
      'add to retailer_payment_collections',
      'remove from beats',
    ]);
  });

  it('can read', async () => {
    guard = installReadOnlyGuard();
    const { error } = await newClient().from('retailers').select('id,name').eq('beat_id', 3).limit(10);

    expect(error).toBeNull();
    expect(sent).toEqual(['GET /rest/v1/retailers?select=id%2Cname&beat_id=eq.3&limit=10']);
  });

  it('calls a database function as a read', async () => {
    guard = installReadOnlyGuard();
    const { error } = await newClient().rpc('tally_enqueue_manual_command', { p_command: 'PULL_MASTERS' });

    expect(error).toBeNull();
    expect(sent).toEqual(['GET /rest/v1/rpc/tally_enqueue_manual_command?p_command=PULL_MASTERS']);
  });

  it('cannot call a server function', async () => {
    guard = installReadOnlyGuard();
    const { data, error } = await newClient().functions.invoke('send-order-confirmation-whatsapp', {
      body: { order_id: 7 },
    });

    expect(sent).toEqual([]);
    expect(data).toBeNull();
    expect(error).toBeTruthy();
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual(['send-order-confirmation-whatsapp']);
  });

  it('cannot upload or remove a file, and can still get a download link', async () => {
    guard = installReadOnlyGuard();
    const storage = newClient().storage;

    const uploaded = await storage.from('retailer-photos').upload('shop.txt', new Blob(['x']));
    const removed = await storage.from('retailer-photos').remove(['shop.txt']);
    const link = await storage.from('tally-connector').createSignedUrl('setup.exe', 3600);

    expect(uploaded.error).toBeTruthy();
    expect(removed.error).toBeTruthy();
    expect(link.error).toBeNull();
    expect(sent).toEqual(['POST /storage/v1/object/sign/tally-connector/setup.exe']);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual([
      'upload to folder retailer-photos',
      'remove from folder retailer-photos',
    ]);
  });

  it('cannot create an account or ask for a password reset, and can try to sign in', async () => {
    guard = installReadOnlyGuard();
    const auth = newClient().auth;

    const created = await auth.signUp({ email: 'new.person@example.test', password: 'x'.repeat(12) });
    const reset = await auth.resetPasswordForEmail('new.person@example.test');
    const signedIn = await auth.signInWithPassword({ email: 'new.person@example.test', password: 'x'.repeat(12) });

    expect(created.error?.status).toBe(403);
    expect(reset.error?.status).toBe(403);
    expect(signedIn.error?.message).toBe('Invalid login credentials');
    expect(sent).toEqual(['POST /auth/v1/token?grant_type=password']);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual(['new account', 'password reset message']);
  });

  // The app signs out without saying where, which the sign-in service takes as
  // "on every device". That request is held back; the client still forgets its
  // session, so the person is signed out in this browser.
  it('signs out of this browser without ending the sessions on other devices', async () => {
    guard = installReadOnlyGuard();
    signInWorks = true;
    const auth = newClient().auth;
    const signedIn = await auth.signInWithPassword({ email: 'tester@example.test', password: 'x'.repeat(12) });
    expect(signedIn.error).toBeNull();
    expect((await auth.getSession()).data.session).not.toBeNull();

    const signedOut = await auth.signOut();

    expect(signedOut.error).toBeNull();
    expect((await auth.getSession()).data.session).toBeNull();
    expect(sent).toEqual(['POST /auth/v1/token?grant_type=password']);
    expect(guard.state.heldBack.map((entry) => entry.what)).toEqual(['sign-out on every device']);
  });

  it('lets a sign-out of this browser alone reach the sign-in service', async () => {
    guard = installReadOnlyGuard();
    signInWorks = true;
    const auth = newClient().auth;
    await auth.signInWithPassword({ email: 'tester@example.test', password: 'x'.repeat(12) });

    const signedOut = await auth.signOut({ scope: 'local' });

    expect(signedOut.error).toBeNull();
    expect((await auth.getSession()).data.session).toBeNull();
    expect(sent).toEqual(['POST /auth/v1/token?grant_type=password', 'POST /auth/v1/logout?scope=local']);
    expect(guard.state.heldBack).toEqual([]);
  });

  it('writes the lists of a function call as the function expects them', async () => {
    guard = installReadOnlyGuard();
    const { error } = await newClient().rpc('get_by_ids', { p_ids: ['a', 'b'], p_none: [], p_user: null });

    expect(error).toBeNull();
    expect(sent).toHaveLength(1);
    const address = new URL(`${BACKEND}${sent[0].slice('GET '.length)}`);
    expect(Object.fromEntries(address.searchParams)).toEqual({ p_ids: '["a","b"]', p_none: '[]' });
    expect(guard.state.sentWithoutEmpty).toMatchObject([{ what: 'get_by_ids: p_user' }]);
  });

  // The app's client is made when its file is loaded. Should that ever happen
  // before the guard is in place, the client must still be covered.
  it('is covered even when the client was made before the guard', async () => {
    const supabase = newClient();
    guard = installReadOnlyGuard();

    const { error } = await supabase.from('retailers').insert({ name: 'Test shop' });

    expect(sent).toEqual([]);
    expect(error?.code).toBe(READ_ONLY_CODE);
  });
});
