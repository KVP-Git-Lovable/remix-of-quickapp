// The header sits on a part of the Supabase client that is not public, so this
// looks at the requests that really go out: an update of the library that moves
// it must fail here.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const net = vi.hoisted(() => {
  const state = { calls: [] as { url: string; headers: Headers }[], answer: '[]' };
  // Before the client is made: it keeps the fetch it finds.
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    state.calls.push({ url: String(url), headers: new Headers(init?.headers) });
    return new Response(state.answer, { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return state;
});
vi.mock('@/integrations/supabase/portal-client', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  return { customerPortalSupabase: createClient('https://backend.invalid', 'key', { auth: { persistSession: false } }) };
});
import { customerPortalSupabase } from '@/integrations/supabase/portal-client';
import { endPortalSession, isViewOnly, openPortalAsStaff, portalPass, restorePortalSession, savePortalSession } from './portalShop';

const shop = { id: 'shop-1', name: 'Shop', phone: '9000000001' };
const KEY = 'customer_portal_user';
const sentPasses = async () => {
  net.calls.length = 0;
  await customerPortalSupabase.from('products').select('id');
  await customerPortalSupabase.from('customer_portal_cart').insert({ quantity: 1 });
  await customerPortalSupabase.rpc('banner_feed');
  return net.calls.map(({ headers }) => headers.get('x-portal-pass'));
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  restorePortalSession();
  net.answer = '[]';
});

describe('the login of the customer portal', () => {
  it('sends the pass with every table and function request', async () => {
    savePortalSession('pass-1', shop);
    expect(await sentPasses()).toEqual(['pass-1', 'pass-1', 'pass-1']);
  });

  it('is still there after the page is loaded again', async () => {
    localStorage.setItem(KEY, JSON.stringify({ pass: 'pass-1', shop }));
    expect(restorePortalSession()).toEqual(shop);
    expect(await sentPasses()).toEqual(['pass-1', 'pass-1', 'pass-1']);
  });

  it('drops a login from before the codes, and anything that cannot be read', () => {
    for (const old of [JSON.stringify(shop), '{']) {
      localStorage.setItem(KEY, old);
      expect(restorePortalSession()).toBeNull();
      expect(localStorage.getItem(KEY)).toBeNull();
    }
  });

  it('ends the pass on the server when logging out, and forgets it', async () => {
    savePortalSession('pass-1', shop);
    net.calls.length = 0;
    endPortalSession();
    await vi.waitFor(() => expect(net.calls).toHaveLength(1));
    expect(net.calls[0].url).toContain('/rpc/portal_log_out');
    expect(net.calls[0].headers.get('x-portal-pass')).toBe('pass-1');
    expect([portalPass(), localStorage.getItem(KEY)]).toEqual(['', null]);
    expect(await sentPasses()).toEqual([null, null, null]);
  });

  it('keeps a look by staff in their tab and leaves the login on the device alone', async () => {
    savePortalSession('pass-1', shop);
    net.answer = JSON.stringify({ ...shop, id: 'shop-2', view_only: true });
    expect((await openPortalAsStaff('staff-pass'))?.id).toBe('shop-2');
    expect([isViewOnly(), restorePortalSession()?.id]).toEqual([true, 'shop-2']);
    sessionStorage.clear();   // the tab is closed
    expect([restorePortalSession()?.id, isViewOnly()]).toEqual(['shop-1', false]);
  });

  it('refuses a staff link that no longer works, or that is not one', async () => {
    for (const answer of ['null', JSON.stringify(shop)]) {
      net.answer = answer;
      expect(await openPortalAsStaff('staff-pass')).toBeNull();
      expect(portalPass()).toBe('');
    }
  });
});
