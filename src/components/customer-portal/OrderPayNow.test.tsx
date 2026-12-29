// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const payment = vi.hoisted(() => ({ start: vi.fn(), checkout: vi.fn(), verify: vi.fn() }));
vi.mock('@/lib/zohoPayments', async (original) => ({
  ...await original<typeof import('@/lib/zohoPayments')>(),
  startOrderPayment: payment.start,
  openCheckout: payment.checkout,
  checkPayment: payment.verify,
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
import { OrderPayNowButton, OrderPaymentSection } from './OrderPayNow';

const retailer = { id: 'test-shop', name: 'Test Shop', phone: '9000000001' };
const who = { retailerId: retailer.id, phone: retailer.phone };
let root: Root;
let container: HTMLDivElement;
let opened = 0;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  opened = 0;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  payment.start.mockResolvedValue({ attempt_id: 'test-attempt' });
  payment.checkout.mockResolvedValue('done');
  payment.verify.mockResolvedValue({ status: 'succeeded', amount: '380.00', currency: 'INR' });
});
afterEach(() => { act(() => root.unmount()); container.remove(); });
const show = (paymentAmount?: number) => act(() => root.render(
  <QueryClientProvider client={new QueryClient()}>
    <div onClick={() => { opened++; }}>
      <OrderPayNowButton retailer={retailer} orderId="order-1" amount={380} paymentAmount={paymentAmount} orderLabel="23 Dec 2026" />
    </div>
  </QueryClientProvider>,
));
const button = () => container.querySelector('button')!;

it('pays for the chosen order and its pending amount, and asks the server what happened', async () => {
  show();
  await act(async () => button().click());
  expect(payment.start).toHaveBeenCalledWith(who, 'order-1', 380, undefined);
  expect(payment.checkout).toHaveBeenCalledWith({ attempt_id: 'test-attempt' }, { name: retailer.name, phone: retailer.phone }, 'upi');
  expect(payment.verify).toHaveBeenCalledWith(who, 'test-attempt', undefined);
});

it('sends a partial amount while still proving the full outstanding balance', async () => {
  show(100);
  await act(async () => button().click());
  expect(payment.start).toHaveBeenCalledWith(who, 'order-1', 380, 100);
});

it('does not open the order when Pay Now is tapped', async () => {
  show();
  await act(async () => button().click());
  expect(opened).toBe(0);
});

it('reveals payment options only after Pay Now is tapped, without starting checkout or opening the order', () => {
  act(() => root.render(
    <QueryClientProvider client={new QueryClient()}>
      <div onClick={() => { opened++; }}>
        <OrderPaymentSection retailer={retailer} orderId="order-1" amount={380} orderLabel="23 Dec 2026" />
      </div>
    </QueryClientProvider>,
  ));
  expect(button().textContent).toBe('Pay Now');
  expect(container.querySelector('[role="radiogroup"]')).toBeNull();
  act(() => button().click());
  expect(container.querySelector('[role="radiogroup"][aria-label="Payment Mode"]')).not.toBeNull();
  expect(container.querySelector('[role="radiogroup"][aria-label="Payment Method"]')).not.toBeNull();
  expect(payment.start).not.toHaveBeenCalled();
  expect(opened).toBe(0);
});

it('starts one payment only while a payment is open', async () => {
  let finish: (v: string) => void = () => {};
  payment.checkout.mockReturnValue(new Promise((r) => { finish = r; }));
  show();
  await act(async () => button().click());
  expect(button().disabled).toBe(true);
  await act(async () => button().click());
  expect(payment.start).toHaveBeenCalledTimes(1);
  await act(async () => finish('done'));
  expect(button().disabled).toBe(false);
});

it('starts Partial Payment empty with the Enter amount placeholder, even when an amount was stored earlier, and empties it after a confirmed payment', async () => {
  localStorage.setItem(`customer_portal_payment_selection:${retailer.id}:order-9`, JSON.stringify({ mode: 'partial', method: 'upi', partialAmount: '2000' }));
  payment.verify.mockResolvedValue({ status: 'succeeded', amount: '200.00', currency: 'INR', paid_total: '200.00', remaining: '180.00' });
  act(() => root.render(
    <QueryClientProvider client={new QueryClient()}>
      <OrderPaymentSection retailer={retailer} orderId="order-9" amount={380} orderLabel="24 Dec 2026" />
    </QueryClientProvider>,
  ));
  await act(async () => container.querySelector('button')!.click());
  const field = () => container.querySelector('input[type="number"]') as HTMLInputElement;
  expect(field().value).toBe('');
  expect(field().placeholder).toBe('Enter amount');
  expect(container.textContent).toContain('₹380.00');

  const type = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  const payNow = () => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Pay Now'))!;
  type('400');
  expect(container.textContent).toContain('cannot be more than the outstanding balance');
  expect(payNow().disabled).toBe(true);
  type('200');
  expect(container.textContent).toContain('₹180.00');
  expect(localStorage.getItem(`customer_portal_payment_selection:${retailer.id}:order-9`)).not.toContain('200');
  await act(async () => payNow().click());
  expect(payment.start).toHaveBeenCalledWith(who, 'order-9', 380, 200);
  expect(field().value).toBe('');
});
