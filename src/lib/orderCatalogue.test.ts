import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/lib/offlineStorage', () => ({
  STORES: { PRICE_BOOK_PRICES: 'p' }, offlineStorage: { getById: async () => null, save: async () => {} },
}));

import {
  applyCatalogue, catalogueToPriceRows, fetchOrderCatalogue, inCatalogue, OPEN_CATALOGUE, type OrderCatalogue,
} from './orderCatalogue';
import { readinessProblems, type PriceBookReadiness } from './priceBookReadiness';

const book = { id: 'b1', name: 'Standard Price Book', version: 3, matched_on: 'standard', currency: 'INR' };
const strict: OrderCatalogue = {
  strict: true, book,
  items: [{ p: 'tea', v: null, r: 90 }, { p: 'tea', v: 'tea-250', r: 25 }, { p: 'salt', v: 'salt-1kg', r: 18 }],
  extra: [{ p: 'tea', v: null, q: 10, r: 85, u: null, uc: null, c: null },
    { p: 'tea', v: null, q: 1, r: 850, u: 'case', uc: 'CASE', c: 10 }],
};
const master = [
  { id: 'tea', rate: 100, variants: [{ id: 'tea-250', price: 30, discount_percentage: 5 }, { id: 'tea-500', price: 55 }] },
  { id: 'salt', rate: 20, variants: [{ id: 'salt-1kg', price: 20 }] },
  { id: 'sugar', rate: 45, variants: [] },
];

describe('applyCatalogue', () => {
  it('changes nothing while the rule is off', () => {
    expect(applyCatalogue(master, OPEN_CATALOGUE)).toBe(master);
    expect(inCatalogue(OPEN_CATALOGUE, 'sugar')).toBe(true);
  });

  it('shows only what the book sells, at the book price', () => {
    const out: any[] = applyCatalogue(master, strict);
    expect(out.map((p) => p.id)).toEqual(['tea', 'salt']);
    expect(out[0].rate).toBe(90);
    expect(out[0].variants).toEqual([{ id: 'tea-250', price: 25, discount_percentage: 0, discount_amount: 0 }]);
  });

  it('keeps a product sold only through its variants, without a master price', () => {
    const salt: any = applyCatalogue(master, strict)[1];
    expect(salt).toMatchObject({ rate: 0, variants_only: true });
    expect(salt.variants[0].price).toBe(18);
    expect(inCatalogue(strict, 'salt')).toBe(false);
    expect(inCatalogue(strict, 'salt', 'salt-1kg')).toBe(true);
  });

  it('shows nothing when the customer has no book', () => {
    expect(applyCatalogue(master, { strict: true, book: null, items: [] })).toEqual([]);
  });
});

describe('catalogueToPriceRows', () => {
  it('keeps slabs and pack prices apart', () => {
    const tea = catalogueToPriceRows(strict).filter((r) => r.product_id === 'tea' && !r.variant_id);
    expect(tea.map((r) => [r.min_quantity, r.price, r.uom_code])).toEqual([[1, 90, null], [10, 85, null], [1, 850, 'CASE']]);
  });
});

describe('fetchOrderCatalogue', () => {
  it('treats a database without the rule as off, and passes on any other error', async () => {
    const client = (code: string) => ({ rpc: async () => ({ data: null, error: { code } }) });
    expect(await fetchOrderCatalogue({ retailerId: 'r' }, client('PGRST202'))).toEqual({ strict: false });
    await expect(fetchOrderCatalogue({ retailerId: 'r' }, client('57014'))).rejects.toBeTruthy();
  });
});

describe('readinessProblems', () => {
  it('counts customers with no book and customers whose book is empty', () => {
    const r = {
      shops_by_book: [
        { book_id: 'b', book: 'B', matched_on: 'standard', customers: 10, products: 5 },
        { book_id: 'c', book: 'C', matched_on: 'territory', customers: 3, products: 0 },
        { book_id: null, book: null, matched_on: null, customers: 2, products: 0 }],
      distributors: [{ id: '1', name: 'One', book: 'C', matched_on: 'assigned', products: 0, inactive: 9 },
        { id: '2', name: 'Two', book: 'B', matched_on: 'standard', products: 5, inactive: 0 }],
    } as unknown as PriceBookReadiness;
    expect(readinessProblems(r)).toEqual({ shopsBlocked: 5, distributorsBlocked: ['One'] });
  });
});
