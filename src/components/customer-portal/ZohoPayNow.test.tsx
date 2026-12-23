// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { savePreferredPaymentMethod } from '@/lib/paymentMethods';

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
  localStorage.clear();
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  payment.start.mockResolvedValue({ attempt_id: 'test-attempt' });
  payment.checkout.mockResolvedValue('done');
  payment.verify.mockResolvedValue({ status: 'succeeded', amount: '100.00', currency: 'INR' });
});
afterEach(() => { act(() => root.unmount()); container.remove(); });
const show = () => act(() => root.render(
  <QueryClientProvider client={new QueryClient()}>
    <PayNowButton retailer={retailer} total={100} />
  </QueryClientProvider>,
));
const button = () => container.querySelector('button')!;

it('does not start a payment before a method is selected', async () => {
  show();
  expect(button().disabled).toBe(true);
  await act(async () => button().click());
  expect(payment.start).not.toHaveBeenCalled();
});

it('enables after selection and sends the selected method to Zoho checkout', async () => {
  show();
  act(() => {
    savePreferredPaymentMethod(retailer.id, 'debit_card');
    window.dispatchEvent(new Event('customer-portal-payment-method-changed'));
  });
  expect(button().disabled).toBe(false);
  await act(async () => button().click());
  expect(payment.start).toHaveBeenCalledWith({ retailerId: retailer.id, phone: retailer.phone }, 100);
  expect(payment.checkout).toHaveBeenCalledWith(
    { attempt_id: 'test-attempt' }, { name: retailer.name, phone: retailer.phone }, 'debit_card',
  );
  expect(payment.verify).toHaveBeenCalledWith(
    { retailerId: retailer.id, phone: retailer.phone }, 'test-attempt', undefined,
  );
});

it('reports completion only after the server verifies success', async () => {
  savePreferredPaymentMethod(retailer.id, 'upi');
  const onVerified = vi.fn();
  act(() => root.render(<QueryClientProvider client={new QueryClient()}>
    <PayNowButton retailer={retailer} total={100} onVerified={onVerified} />
  </QueryClientProvider>));
  payment.verify.mockResolvedValueOnce({ status: 'failed', amount: '100.00', currency: 'INR' });
  await act(async () => button().click());
  expect(onVerified).not.toHaveBeenCalled();
  await act(async () => button().click());
  expect(onVerified).toHaveBeenCalledWith({ status: 'succeeded', amount: '100.00', currency: 'INR' });
});