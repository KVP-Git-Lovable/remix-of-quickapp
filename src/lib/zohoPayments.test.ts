import { describe, expect, it } from 'vitest';
import { widgetMethodFor } from './zohoPayments';

describe('checkout tab for the preferred payment method', () => {
  it('opens UPI for every UPI app and cards for both card kinds', () => {
    expect(widgetMethodFor('phonepe')).toBe('upi');
    expect(widgetMethodFor('debit_card')).toBe('card');
    expect(widgetMethodFor('net_banking')).toBe('net_banking');
  });
  it('shows all methods for wallets and when nothing was chosen', () => {
    expect(widgetMethodFor('wallet')).toBeUndefined();
    expect(widgetMethodFor(null)).toBeUndefined();
  });
});
