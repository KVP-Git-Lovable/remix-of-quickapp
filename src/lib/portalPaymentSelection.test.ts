import { describe, expect, it } from 'vitest';
import {
  defaultPortalPaymentSelection,
  normalizePortalPaymentSelection,
  partialAmountError,
  payableAmount,
  paymentSelectionError,
  remainingBalance,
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
});
