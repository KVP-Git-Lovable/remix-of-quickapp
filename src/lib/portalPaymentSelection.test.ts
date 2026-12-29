import { describe, expect, it } from 'vitest';
import {
  defaultPortalPaymentSelection,
  normalizePortalPaymentSelection,
  partialAmountError,
  payableAmount,
  loadPortalPaymentSelection,
  paymentSelectionError,
  placeOrderError,
  remainingBalance,
  savePortalPaymentSelection,
  requiresOnlinePayment,
  type PortalPaymentSelection,
} from './portalPaymentSelection';

const selection = (patch: Partial<PortalPaymentSelection> = {}): PortalPaymentSelection => ({
  ...defaultPortalPaymentSelection(), ...patch,
});

describe('portal payment mode and amount', () => {
  it('full payment uses the whole outstanding balance', () => {
    expect(payableAmount(selection({ mode: 'full', method: 'upi' }), 380)).toBe(380);
    expect(remainingBalance(selection({ mode: 'full', method: 'upi' }), 380)).toBe(0);
  });

  it('partial payment uses the entered amount and shows the remaining balance', () => {
    const chosen = selection({ mode: 'partial', method: 'upi', partialAmount: '150.50' });
    expect(payableAmount(chosen, 380)).toBe(150.5);
    expect(remainingBalance(chosen, 380)).toBe(229.5);
  });

  it('rejects empty, zero, negative and more-than-outstanding partial amounts', () => {
    expect(partialAmountError('', 380)).toMatch(/Enter the amount/);
    expect(partialAmountError('0', 380)).toMatch(/greater than zero/);
    expect(partialAmountError('-1', 380)).toMatch(/greater than zero/);
    expect(partialAmountError('380.01', 380)).toMatch(/cannot be more/);
    expect(partialAmountError('380', 380)).toBeNull();
  });

  it('requires a method for full and partial payment, but not for full credit', () => {
    expect(paymentSelectionError(selection({ mode: 'full' }), 380)).toMatch(/Choose a payment method/);
    expect(paymentSelectionError(selection({ mode: 'partial', partialAmount: '100' }), 380)).toMatch(/Choose a payment method/);
    expect(paymentSelectionError(selection({ mode: 'credit' }), 380)).toBeNull();
  });

  it('only UPI needs an online payment; offline choices and full credit do not', () => {
    expect(requiresOnlinePayment(selection({ mode: 'full', method: 'upi' }))).toBe(true);
    expect(requiresOnlinePayment(selection({ mode: 'partial', method: 'upi', partialAmount: '100' }))).toBe(true);
    expect(requiresOnlinePayment(selection({ mode: 'full', method: 'cash' }))).toBe(false);
    expect(requiresOnlinePayment(selection({ mode: 'credit', method: 'upi' }))).toBe(false);
  });

  it('full credit clears the method and other modes clear a partial amount', () => {
    expect(normalizePortalPaymentSelection({ mode: 'credit', method: 'upi', partialAmount: '100' })).toEqual({ mode: 'credit', method: null, partialAmount: '' });
    expect(normalizePortalPaymentSelection({ mode: 'full', method: 'cash', partialAmount: '100' })).toEqual({ mode: 'full', method: 'cash', partialAmount: '' });
  });

  it('₹380 cart: the whole balance remains until an amount is entered, then it follows the amount', () => {
    const partial = (partialAmount: string) => selection({ mode: 'partial', method: 'upi', partialAmount });
    expect(remainingBalance(partial(''), 380)).toBe(380);
    expect(remainingBalance(partial('200'), 380)).toBe(180);
    expect(remainingBalance(partial('380'), 380)).toBe(0);
    // ₹400 is refused, so nothing is paid and the whole balance remains.
    expect(partialAmountError('400', 380)).toMatch(/cannot be more/);
    expect(paymentSelectionError(partial('400'), 380)).toMatch(/cannot be more/);
    expect(remainingBalance(partial('400'), 380)).toBe(380);
    expect(remainingBalance(partial('0'), 380)).toBe(380);
    expect(remainingBalance(partial('-5'), 380)).toBe(380);
  });

  it('after each confirmed part payment the next amount is limited by what is left: 3,000 → 2,000 → 1,500 → 500 → 0', () => {
    let left = 3000;
    for (const [amount, expected] of [[1000, 2000], [500, 1500], [1000, 500], [500, 0]]) {
      const chosen = selection({ mode: 'partial', method: 'upi', partialAmount: String(amount) });
      expect(paymentSelectionError(chosen, left)).toBeNull();
      expect(paymentSelectionError({ ...chosen, partialAmount: String(left + 0.01) }, left)).toMatch(/cannot be more/);
      left = remainingBalance(chosen, left);
      expect(left).toBe(expected);
    }
    expect(paymentSelectionError(selection({ mode: 'partial', method: 'upi', partialAmount: '1' }), left)).toMatch(/nothing to pay/);
  });

  it('Place Order: full payment needs the whole total confirmed, partial payment one confirmed payment, credit and staff collection none', () => {
    const upi = (mode: 'full' | 'partial') => selection({ mode, method: 'upi' });
    expect(placeOrderError(upi('full'), 3000, 0)).toBe('Pay first');
    expect(placeOrderError(upi('full'), 3000, 2999.99)).toBe('Pay first');
    expect(placeOrderError(upi('full'), 3000, 3000)).toBeNull();
    expect(placeOrderError(upi('partial'), 3000, 0)).toBe('Pay first');
    // The amount field is empty again after a confirmed payment and no longer asked for.
    expect(placeOrderError(upi('partial'), 3000, 1000)).toBeNull();
    expect(placeOrderError(selection({ mode: 'full', method: 'cash' }), 3000, 0)).toBeNull();
    expect(placeOrderError(selection({ mode: 'credit' }), 3000, 0)).toBeNull();
    expect(placeOrderError(selection({ mode: 'full' }), 3000, 0)).toMatch(/Choose a payment method/);
  });
});

describe('what the device remembers', () => {
  const store = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };

  it('never reads back an amount stored earlier, such as the ₹2,000 of a previous payment', () => {
    store.set('customer_portal_payment_selection:shop', JSON.stringify({ mode: 'partial', method: 'upi', partialAmount: '2000' }));
    expect(loadPortalPaymentSelection('shop')).toEqual({ mode: 'partial', method: 'upi', partialAmount: '' });
  });

  it('stores the mode and method only, never the amount', () => {
    savePortalPaymentSelection('shop', { mode: 'partial', method: 'upi', partialAmount: '750' });
    expect(JSON.parse(store.get('customer_portal_payment_selection:shop')!)).toEqual({ mode: 'partial', method: 'upi' });
  });
});
