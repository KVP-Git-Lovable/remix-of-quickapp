import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchPortalPrices, withPortalPrices } from './portalPrices';

const shop = { id: 's1', phone: '9000000001' };
const client = (answer: { data?: unknown; error?: unknown }) => {
  const calls: unknown[] = [];
  return { calls, rpc: (name: string, args: unknown) => { calls.push([name, args]); return { range: async () => ({ data: null, error: null, ...answer }) }; } } as unknown as SupabaseClient & { calls: unknown[] };
};
const row = { product_id: 'tea', variant_id: null, min_quantity: 1, price: '90', currency: 'INR' };

describe('prices of the shop in the portal', () => {
  it('asks for this shop with its phone number', async () => {
    const c = client({ data: [row] });
    expect((await fetchPortalPrices(shop, c))[0].price).toBe(90);
    expect(c.calls).toEqual([['portal_shop_prices', { p_retailer_id: 's1', p_phone: '9000000001' }]]);
  });
  it('fails instead of quietly using general prices', async () => {
    await expect(fetchPortalPrices(shop, client({ error: { code: '42501' } }))).rejects.toBeTruthy();
  });
  it('works as before on a database without the function', async () => {
    expect(await fetchPortalPrices(shop, client({ error: { code: 'PGRST202' } }))).toEqual([]);
  });
  it('puts own prices on the order cards, general ones where there is none, and none when unknown', async () => {
    const products = [{ id: 'tea', rate: 100, unit: 'kg' }, { id: 'salt', rate: 20, unit: 'Nos' }];
    const rows = await fetchPortalPrices(shop, client({ data: [row, { ...row, min_quantity: 10, price: 80 }] }));
    expect(withPortalPrices(products, rows).map((p) => [p.rate, p.unit])).toEqual([[90, 'KG'], [20, 'NOS']]);
    expect(withPortalPrices(products, null).map((p) => p.rate)).toEqual([0, 0]);
  });
});
