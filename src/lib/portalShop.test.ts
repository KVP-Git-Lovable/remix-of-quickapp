// The headers sit on a part of the Supabase client that is not public, so this
// looks at the requests that really go out: an update of the library that moves
// them must fail here.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => {
  const calls: { url: string; headers: Headers }[] = [];
  // Before the clients are made: they keep the fetch they find.
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers) });
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return calls;
});
vi.mock('@/integrations/supabase/client', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  return { supabase: createClient('https://backend.invalid', 'key', { auth: { persistSession: false } }) };
});
vi.mock('@/integrations/supabase/portal-client', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  return { customerPortalSupabase: createClient('https://backend.invalid', 'key', { auth: { persistSession: false } }) };
});
import { supabase } from '@/integrations/supabase/client';
import { customerPortalSupabase } from '@/integrations/supabase/portal-client';
import { setPortalShop } from './portalShop';

const ask = async () => {
  sent.length = 0;
  for (const client of [supabase, customerPortalSupabase]) {
    await client.from('products').select('id');
    await client.from('customer_portal_cart').insert({ quantity: 1 });
    await client.rpc('banner_feed');
  }
  return sent.map(({ headers }) => [headers.get('x-portal-shop'), headers.get('x-portal-phone')]);
};

beforeEach(() => setPortalShop(null));
afterEach(() => setPortalShop(null));

it('sends the shop and its phone number with every table and function request of both clients', async () => {
  setPortalShop({ id: 'shop-1', phone: '+91 90000-00001' });
  expect(await ask()).toEqual(Array(6).fill(['shop-1', '9000000001']));
});

it('sends the new shop after switching, and nothing after logging out', async () => {
  setPortalShop({ id: 'shop-1', phone: '9000000001' });
  setPortalShop({ id: 'shop-2', phone: '9000000002' });
  expect(await ask()).toEqual(Array(6).fill(['shop-2', '9000000002']));
  setPortalShop(null);
  expect(await ask()).toEqual(Array(6).fill([null, null]));
});

it('sends nothing for a saved shop without a phone number', async () => {
  setPortalShop({ id: 'shop-1', phone: '' });
  expect(await ask()).toEqual(Array(6).fill([null, null]));
});
