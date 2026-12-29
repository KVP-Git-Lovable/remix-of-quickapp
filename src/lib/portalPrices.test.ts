import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchPortalPrices, withPortalPrices } from './portalPrices';

const client = (answer: { data?: unknown; error?: unknown }) => {
  const calls: unknown[] = [];
  return { calls, rpc: (name: string, args: unknown) => { calls.push([name, args]); return { range: async () => ({ data: null, error: null, ...answer }) }; } } as unknown as SupabaseClient & { calls: unknown[] };
};
const row = { product_id: 'tea', variant_id: null, min_quantity: 1, price: '90', currency: 'INR' };

describe('prices of the shop in the portal', () => {
  it('asks without naming a shop: the pass says which one it is', async () => {
    const c = client({ data: [row] });
    expect((await fetchPortalPrices(c))[0].price).toBe(90);
    expect(c.calls).toEqual([['portal_my_prices', undefined]]);
  });
  it('fails instead of quietly using general prices', async () => {
    await expect(fetchPortalPrices(client({ error: { code: '42501' } }))).rejects.toBeTruthy();
  });
  it('puts own prices on the order cards, general ones where there is none, and none when unknown', async () => {
    const products = [{ id: 'tea', rate: 100, unit: 'kg' }, { id: 'salt', rate: 20, unit: 'Nos' }];
    const rows = await fetchPortalPrices(client({ data: [row, { ...row, min_quantity: 10, price: 80 }] }));
    expect(withPortalPrices(products, rows).map((p) => [p.rate, p.unit])).toEqual([[90, 'KG'], [20, 'NOS']]);
    expect(withPortalPrices(products, null).map((p) => p.rate)).toEqual([0, 0]);
  });
});
