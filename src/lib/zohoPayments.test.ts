import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHECKOUT_OPEN_TIMEOUT_MS, PaymentRefusal, openCheckout, paymentAllowsOrder, widgetMethodFor, type PaymentResult,
} from './zohoPayments';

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

describe("Zoho's checkout window", () => {
  const session = {
    attempt_id: 'a', payments_session_id: 's', reference_number: 'QAT-1', amount: '350.00', currency: 'INR',
    description: 'd', account_id: 'acc', api_key: 'key', is_test_mode: true,
  };
  const zohoSays = (action: string, origin = 'https://paymentssandbox.zoho.in') =>
    window.dispatchEvent(new MessageEvent('message', { origin, data: { action } }));
  let closed = 0;
  const fakeWidget = (request: () => Promise<unknown>) => {
    closed = 0;
    (window as any).ZPayments = class {
      requestPaymentMethod() { return request(); }
      close() { closed += 1; }
    };
  };
  afterEach(() => { vi.useRealTimers(); delete (window as any).ZPayments; });

  it('a window that never opens ends with a message instead of an endless wait', async () => {
    vi.useFakeTimers();
    fakeWidget(() => new Promise(() => {}));
    const outcome = openCheckout(session, {}, 'phonepe').catch((e) => e);
    await vi.advanceTimersByTimeAsync(CHECKOUT_OPEN_TIMEOUT_MS + 1);
    const refusal = await outcome;
    expect(refusal).toBeInstanceOf(PaymentRefusal);
    expect(refusal.code).toBe('widget_unavailable');
    expect(refusal.message).toMatch(/did not open/);
    expect(closed).toBe(1);
  });

  it('an open window is never cut off, however long the retailer takes to pay', async () => {
    vi.useFakeTimers();
    let finish: (v: unknown) => void = () => {};
    fakeWidget(() => new Promise((resolve) => { finish = resolve; }));
    const outcome = openCheckout(session, {}, 'phonepe');
    await vi.advanceTimersByTimeAsync(2000);
    zohoSays('widget_booted', 'https://elsewhere.example'); // not Zoho: ignored
    zohoSays('widget_booted');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    finish({ payment_id: 'p' });
    await expect(outcome).resolves.toBe('done');
  });

  it("Zoho reporting that its window failed to load is a message, a closed window is 'closed'", async () => {
    fakeWidget(() => Promise.reject({ code: 'widget_failed_to_load' }));
    await expect(openCheckout(session, {})).rejects.toMatchObject({ code: 'widget_unavailable' });
    fakeWidget(() => Promise.reject({ code: 'widget_closed' }));
    await expect(openCheckout(session, {})).resolves.toBe('closed');
    fakeWidget(() => Promise.reject({ code: 'processor_error' }));
    await expect(openCheckout(session, {})).resolves.toBe('failed');
  });
});
