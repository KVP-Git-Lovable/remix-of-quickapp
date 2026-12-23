import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { priceCart, roundMoney, sameMoney, type PricingScheme } from './portalCartPricing';

const tea = { id: 'tea', name: 'BHARATH CLASSIC TEA', rate: 310, category_id: 'cat-tea', gst_percentage: 5 };
const now = new Date('2026-12-23T10:00:00Z');
const scheme = (over: Partial<PricingScheme>): PricingScheme => ({
  id: 's1', name: 'Offer', product_id: null, category_id: null, condition_quantity: null,
  buy_quantity: null, discount_percentage: null, discount_amount: null, start_date: null, end_date: null,
  ...over,
});

describe('retailer cart pricing', () => {
  it('prices 2 PC at 310 with 5% GST as 651.00', () => {
    const p = priceCart({ cart: [{ id: 'c1', product_id: 'tea', quantity: 2, unit: 'PC' }], products: [tea], prices: [], schemes: [], now });
    expect(roundMoney(p.subtotal)).toBe(620);
    expect(roundMoney(p.tax)).toBe(31);
    expect(roundMoney(p.total)).toBe(651);
  });

  it('uses the price-book slab the quantity reaches instead of the product rate', () => {
    const prices = [
      { product_id: 'tea', variant_id: null, min_quantity: 1, price: 300, currency: 'INR' },
      { product_id: 'tea', variant_id: null, min_quantity: 10, price: 280, currency: 'INR' },
    ];
    const cart = (quantity: number) => [{ id: 'c1', product_id: 'tea', quantity, unit: 'PC' }];
    expect(priceCart({ cart: cart(2), products: [tea], prices, schemes: [], now }).lines[0].unit_price).toBe(300);
    expect(priceCart({ cart: cart(10), products: [tea], prices, schemes: [], now }).lines[0].unit_price).toBe(280);
  });

  it('charges a gram unit one thousandth of the per-KG price', () => {
    const p = priceCart({ cart: [{ id: 'c1', product_id: 'tea', quantity: 500, unit: 'grams' }], products: [tea], prices: [], schemes: [], now });
    expect(roundMoney(p.subtotal)).toBe(155);
  });

  it('applies an offer only from its required quantity, and GST after the offer', () => {
    const offer = [scheme({ product_id: 'tea', condition_quantity: 5, discount_percentage: 10 })];
    const cart = (quantity: number) => [{ id: 'c1', product_id: 'tea', quantity, unit: 'PC' }];
    expect(priceCart({ cart: cart(4), products: [tea], prices: [], schemes: offer, now }).discount).toBe(0);
    const p = priceCart({ cart: cart(5), products: [tea], prices: [], schemes: offer, now });
    expect(roundMoney(p.discount)).toBe(155);
    expect(roundMoney(p.tax)).toBe(69.75);
    expect(roundMoney(p.total)).toBe(1464.75);
  });

  it('ignores an offer that has ended', () => {
    const ended = [scheme({ product_id: 'tea', discount_percentage: 10, end_date: '2026-12-01' })];
    const p = priceCart({ cart: [{ id: 'c1', product_id: 'tea', quantity: 2, unit: 'PC' }], products: [tea], prices: [], schemes: ended, now });
    expect(p.discount).toBe(0);
  });

  it('reports a product that no longer exists instead of pricing it at zero', () => {
    const p = priceCart({ cart: [{ id: 'c1', product_id: 'gone', quantity: 1, unit: 'PC' }], products: [tea], prices: [], schemes: [], now });
    expect(p.missing).toEqual(['gone']);
  });

  it('treats amounts more than one paisa apart as different', () => {
    expect(sameMoney(651, 651.004)).toBe(true);
    expect(sameMoney(651, 651.02)).toBe(false);
  });

  it('is the same file the server prices with', () => {
    const app = readFileSync(resolve(__dirname, 'portalCartPricing.ts'), 'utf8');
    const server = readFileSync(resolve(__dirname, '../../supabase/functions/_shared/zoho-payments/cartPricing.ts'), 'utf8');
    expect(server).toBe(app);
  });
});
