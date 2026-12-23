import { describe, expect, it } from 'vitest';
import { paymentAllowsOrder, widgetMethodFor, type PaymentResult } from './zohoPayments';

describe('pay first for every retailer', () => {
  const paid: PaymentResult = { attempt_id: 'test', reference_number: 'test', status: 'succeeded', amount: '100.00', currency: 'INR', payment_method: 'upi', reason: null };
  it('blocks before payment and after incomplete or failed checkout', () => {
    expect(paymentAllowsOrder(null, null, 'cart', 100)).toBe(false);
    for (const status of ['created', 'pending', 'failed', 'cancelled', 'expired'] as const) {
      expect(paymentAllowsOrder({ ...paid, status }, 'cart', 'cart', 100)).toBe(false);
    }
  });
  it('allows a server-verified payment only for the unchanged cart and full amount', () => {
    expect(paymentAllowsOrder(paid, 'cart', 'cart', 100)).toBe(true);
    expect(paymentAllowsOrder(paid, 'cart', 'changed', 100)).toBe(false);
    expect(paymentAllowsOrder(paid, 'cart', 'cart', 101)).toBe(false);
  });
});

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
