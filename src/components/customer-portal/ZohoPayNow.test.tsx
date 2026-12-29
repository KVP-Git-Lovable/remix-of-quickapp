// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const payment = vi.hoisted(() => ({ start: vi.fn(), checkout: vi.fn(), verify: vi.fn() }));
vi.mock('@/lib/zohoPayments', async (original) => ({
  ...await original<typeof import('@/lib/zohoPayments')>(),
  startPayment: payment.start,
  openCheckout: payment.checkout,
  checkPayment: payment.verify,
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
import { PayNowButton } from './ZohoPayNow';

const retailer = { id: 'test-shop', name: 'Test Shop', phone: '9000000001' };
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  payment.start.mockResolvedValue({ attempt_id: 'test-attempt' });
  payment.checkout.mockResolvedValue('done');
  payment.verify.mockResolvedValue({ status: 'succeeded', amount: '100.00', currency: 'INR' });
});
afterEach(() => { act(() => root.unmount()); container.remove(); });
const show = (method: string | null = 'upi', amount?: number, onVerified?: (result: unknown) => void) => act(() => root.render(
  <QueryClientProvider client={new QueryClient()}>
    <PayNowButton retailer={retailer} total={100} amount={amount} method={method} onVerified={onVerified} />
  </QueryClientProvider>,
));
const button = () => container.querySelector('button')!;

it('does not start a payment before UPI is selected', async () => {
  show(null);
  expect(button().disabled).toBe(true);
  await act(async () => button().click());
  expect(payment.start).not.toHaveBeenCalled();
});

it('does not start Zoho for a staff-collection method', async () => {
  show('cash');
  expect(button().disabled).toBe(true);
  await act(async () => button().click());
  expect(payment.start).not.toHaveBeenCalled();
});

it('enables for UPI and sends the full total to Zoho checkout', async () => {
  show();
  expect(button().disabled).toBe(false);
  await act(async () => button().click());
  expect(payment.start).toHaveBeenCalledWith({ retailerId: retailer.id, phone: retailer.phone }, 100, undefined);
  expect(payment.checkout).toHaveBeenCalledWith(
    { attempt_id: 'test-attempt' }, { name: retailer.name, phone: retailer.phone }, 'upi',
  );
  expect(payment.verify).toHaveBeenCalledWith(
    { retailerId: retailer.id, phone: retailer.phone }, 'test-attempt', undefined,
  );
});

it('sends a partial amount while still proving the full cart total', async () => {
  show('upi', 40);
  await act(async () => button().click());
  expect(payment.start).toHaveBeenCalledWith({ retailerId: retailer.id, phone: retailer.phone }, 100, 40);
});

it('reports completion only after the server verifies success', async () => {
  const onVerified = vi.fn();
  show('upi', undefined, onVerified);
  payment.verify.mockResolvedValueOnce({ status: 'failed', amount: '100.00', currency: 'INR' });
  await act(async () => button().click());
  expect(onVerified).not.toHaveBeenCalled();
  await act(async () => button().click());
  expect(onVerified).toHaveBeenCalledWith({ status: 'succeeded', amount: '100.00', currency: 'INR' });
});
