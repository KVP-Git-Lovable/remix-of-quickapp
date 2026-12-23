import { describe, expect, it } from 'vitest';
import { availableOptions, resolveSelection, ENABLED_PAYMENT_GROUPS, hasSelectedPaymentProduct } from './paymentMethods';

describe('payment method preference', () => {
  it('hides catalog payment methods before selection and after the last product is removed', () => {
    expect(hasSelectedPaymentProduct([])).toBe(false);
    expect(hasSelectedPaymentProduct([{}])).toBe(false);
  });

  it('shows catalog payment methods as soon as any product is selected, without requiring quantity', () => {
    expect(hasSelectedPaymentProduct([{}, { product: { id: 'product-1' } }])).toBe(true);
  });

  it('keeps a remembered method that is still offered', () => {
    expect(resolveSelection('google_pay')).toBe('google_pay');
  });

  it('starts with nothing selected and ignores unknown values', () => {
    expect(resolveSelection(null)).toBeNull();
    expect(resolveSelection('cash_in_envelope')).toBeNull();
  });

  it('hides and forgets methods the payment account has not enabled', () => {
    const enabled = { ...ENABLED_PAYMENT_GROUPS, wallet: false };
    expect(availableOptions(enabled).some((o) => o.group === 'wallet')).toBe(false);
    expect(resolveSelection('wallet', enabled)).toBeNull();
    expect(resolveSelection('upi', enabled)).toBe('upi');
  });
});
