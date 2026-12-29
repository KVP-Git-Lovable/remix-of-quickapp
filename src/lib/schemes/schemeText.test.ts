import { describe, it, expect } from 'vitest';
import { offerText, schemeTypeLabel, minOrderValue } from '@/lib/schemes/schemeText';

/* The three live schemes a distributor actually sees, exactly as the DB has
   them, plus the two shapes that produced the bugs in the screenshot. */
const live = {
  scheme_type: 'buy_x_get_y_free',
  buy_quantity: 1, buy_quantity_unit: null, free_quantity: 1,
  discount_percentage: 0, discount_amount: 0, min_order_value: 0,
};

describe('scheme wording', () => {
  it('never prints a raw enum', () => {
    expect(schemeTypeLabel('buy_x_get_y_free')).toBe('Buy & get free');
    expect(schemeTypeLabel('buy_x_get_y_free')).not.toContain('_');
  });
  it('replaces EVERY underscore for a type it does not know', () => {
    expect(schemeTypeLabel('some_new_future_type')).toBe('Some new future type');
    expect(schemeTypeLabel('some_new_future_type')).not.toContain('_');
  });
  it('describes the live buy-one-get-one offer', () => {
    expect(offerText(live)).toBe('Buy 1 → 1 free');
  });
  it('treats a zero minimum as no minimum, so no stray 0 is rendered', () => {
    expect(minOrderValue(live)).toBeNull();
    expect(minOrderValue({ min_order_value: null })).toBeNull();
    expect(minOrderValue({ min_order_value: 5000 })).toBe(5000);
  });
  it('still reads sensibly with no threshold and a percentage', () => {
    expect(offerText({ scheme_type: 'percentage_discount', discount_percentage: 10 }))
      .toBe('No minimum → 10% off');
  });
  it('falls back to words when a benefit is unset rather than an em dash', () => {
    expect(offerText({ scheme_type: 'flat_discount' })).toBe('No minimum → benefit not set');
  });
});
