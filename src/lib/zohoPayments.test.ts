import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHECKOUT_OPEN_TIMEOUT_MS, PaymentRefusal, cartPaidTotal, openCheckout, orderOutstanding, orderPayNowOffered, orderPaymentView, orderRemaining, paymentAllowsOrder, paymentStatusLabel, widgetMethodFor, type PaymentResult,
} from './zohoPayments';

describe('pay first for every retailer', () => {
  const paid: PaymentResult = { attempt_id: 'test', reference_number: 'test', status: 'succeeded', amount: '100.00', currency: 'INR', payment_method: 'upi', reason: null };
  it('blocks before payment and after incomplete or failed checkout', () => {
    expect(paymentAllowsOrder(null, null, 'cart', 100)).toBe(false);
    for (const status of ['created', 'pending', 'failed', 'cancelled', 'expired'] as const) {
      expect(paymentAllowsOrder({ ...paid, status }, 'cart', 'cart', 100)).toBe(false);
    }
  });
  it('allows a server-verified payment only for the unchanged cart and chosen amount', () => {
    expect(paymentAllowsOrder(paid, 'cart', 'cart', 100)).toBe(true);
    expect(paymentAllowsOrder(paid, 'cart', 'changed', 100)).toBe(false);
    expect(paymentAllowsOrder(paid, 'cart', 'cart', 101)).toBe(false);
    expect(paymentAllowsOrder({ ...paid, amount: '40.00' }, 'cart', 'cart', 40)).toBe(true);
    expect(paymentAllowsOrder({ ...paid, amount: '40.00' }, 'cart', 'cart', 100)).toBe(false);
  });
  it('counts several part payments for the same cart together, as the server totals them', () => {
    const second = { ...paid, amount: '60.00', paid_total: '100.00' };
    expect(paymentAllowsOrder(second, 'cart', 'cart', 100)).toBe(true);
    expect(paymentAllowsOrder({ ...paid, amount: '40.00', paid_total: '40.00' }, 'cart', 'cart', 100)).toBe(false);
  });
});

describe('Pay Now on an order in My Orders', () => {
  const order = { status: 'confirmed', payment_status: 'pending', total_amount: 380, amount_collected: 0 };
  it('is offered for a pending order, for exactly what is still owed', () => {
    expect(orderPayNowOffered(order)).toBe(true);
    expect(orderOutstanding(order)).toBe(380);
    expect(orderOutstanding({ ...order, total_amount: '651.00', amount_collected: '150.50' })).toBe(500.5);
  });
  it('is not offered for a fully paid order', () => {
    expect(orderPayNowOffered({ ...order, payment_status: 'paid' })).toBe(false);
    expect(orderPayNowOffered({ ...order, amount_collected: 380 })).toBe(false);
  });
  it('is not offered for a cancelled order', () => {
    expect(orderPayNowOffered({ ...order, status: 'cancelled' })).toBe(false);
  });
  it('after a part payment is offered only for what is left, and not at all once the order is covered', () => {
    const big = { ...order, total_amount: 3000 };
    expect(orderRemaining(big, { paid_total: '2000.00' })).toBe(1000);
    expect(orderPayNowOffered(big, { paid_total: '2000.00' })).toBe(true);
    expect(orderRemaining(big, { paid_total: '3000.00' })).toBe(0);
    expect(orderPayNowOffered(big, { paid_total: '3000.00' })).toBe(false);
    expect(orderRemaining(big, { paid_total: '3500.00' })).toBe(0);
  });
  it('shows the order as unpaid, then partly paid with the right balance, then paid', () => {
    const big = { ...order, total_amount: 3000 };
    expect(orderPaymentView(big, null)).toEqual({ paidOnline: 0, remaining: 3000, state: 'unpaid' });
    expect(orderPaymentView(big, { paid_total: '2000.00' })).toEqual({ paidOnline: 2000, remaining: 1000, state: 'partial' });
    expect(orderPaymentView(big, { paid_total: '3000.00' })).toEqual({ paidOnline: 3000, remaining: 0, state: 'paid' });
    // What staff collected and a test payment count together.
    expect(orderPaymentView({ ...big, amount_collected: 500 }, { paid_total: '2500.00' }).state).toBe('paid');
    expect(orderPaymentView({ ...big, amount_collected: 500 }, null)).toEqual({ paidOnline: 0, remaining: 2500, state: 'partial' });
  });
  it('is still offered for the full pending amount after a failed or closed attempt', () => {
    expect(orderRemaining(order, { paid_total: '0.00' })).toBe(380);
    expect(orderPayNowOffered(order, { paid_total: '0.00' })).toBe(true);
    expect(orderPayNowOffered(order, null)).toBe(true);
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

describe('what was already paid for the cart on screen', () => {
  const cart = { total: '3000.00', paid_total: '1500.00', remaining: '1500.00', attempt_id: 'test' };
  it('takes the server balance only for the same cart total', () => {
    expect(cartPaidTotal(cart, 3000)).toBe(1500);
    expect(cartPaidTotal(cart, 3000.01)).toBe(0);
    expect(cartPaidTotal(cart, 2500)).toBe(0);
  });
  it('counts nothing without a server balance', () => {
    expect(cartPaidTotal(null, 3000)).toBe(0);
    expect(cartPaidTotal(undefined, 3000)).toBe(0);
    expect(cartPaidTotal({ ...cart, paid_total: '0.00' }, 3000)).toBe(0);
  });
});

describe('a refunded test payment no longer counts as paid', () => {
  const order = { status: 'confirmed', payment_status: 'pending', total_amount: 3000, amount_collected: 0 };
  it('reads Refunded or Partly refunded, never plain Paid', () => {
    expect(paymentStatusLabel({ status: 'succeeded' })).toBe('Paid');
    expect(paymentStatusLabel({ status: 'succeeded', refund_state: 'partial' })).toBe('Partly refunded');
    expect(paymentStatusLabel({ status: 'succeeded', refund_state: 'full' })).toBe('Refunded');
    expect(paymentStatusLabel({ status: 'failed', refund_state: 'full' })).toBe('Failed');
  });
  it('takes the order back to partly paid or unpaid, with Pay Now for what was refunded', () => {
    // 3,000 paid in full online, then 500 refunded: the server reports 2,500 paid.
    expect(orderPaymentView(order, { paid_total: '3000.00' }).state).toBe('paid');
    expect(orderPaymentView(order, { paid_total: '2500.00' })).toEqual({ paidOnline: 2500, remaining: 500, state: 'partial' });
    expect(orderPayNowOffered(order, { paid_total: '2500.00' })).toBe(true);
    // Refunded in full: nothing counts as paid.
    expect(orderPaymentView(order, { paid_total: '0.00' })).toEqual({ paidOnline: 0, remaining: 3000, state: 'unpaid' });
    expect(orderRemaining(order, { paid_total: '0.00' })).toBe(3000);
  });
});
