import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: vi.fn() } } }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import { supabase } from '@/integrations/supabase/client';
import { RefundHistory, RefundPayment } from './ZohoPaymentRefunds';
import type { PaymentRefund } from '@/lib/zohoRefunds';

const invoke = vi.mocked(supabase.functions.invoke);
const payment = { id: 'a1', amount: 2000, currency: 'INR', reference_number: 'QAT-TEST1', retailerName: 'Test Retailer' };
const refund = (over: Partial<PaymentRefund>): PaymentRefund => ({
  id: 'r1', attempt_id: 'a1', reference_number: 'QAR-1', status: 'succeeded', amount: 500, currency: 'INR',
  reason: 'requested_by_customer', note: null, source: 'quickapp', zoho_refund_id: 'rf1', failure_reason: null,
  created_at: '2026-12-24T10:00:00Z', ...over,
});
const answer = { data: { ok: true, refund: { id: 'r9', status: 'succeeded', amount: '500.00', reference_number: 'QAR-9', message: null }, refunded: '500.00', refundable: '1500.00', refund_state: 'partial' }, error: null };
const sent = () => invoke.mock.calls.map((c) => (c[1] as { body: Record<string, unknown> }).body);

describe('refunding a test payment (administrators)', () => {
  beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue(answer as never); });

  it('starts with an empty amount, shows what is left and refuses more than that', () => {
    render(<RefundPayment payment={payment} refunds={[refund({})]} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refund' }));
    const field = screen.getByLabelText('Refund amount') as HTMLInputElement;
    expect(field.value).toBe('');
    expect(screen.getByText('Can still be refunded').nextSibling?.textContent).toContain('1,500');
    fireEvent.change(field, { target: { value: '1500.01' } });
    expect(screen.getByText('The refund cannot be more than ₹1500.00, what is left of this payment.')).toBeTruthy();
    fireEvent.change(field, { target: { value: '0' } });
    expect(screen.getByText('Enter an amount greater than zero.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Refund ₹/ }));
    expect(invoke).not.toHaveBeenCalled();
  });

  it('sends one request for the typed amount, also when the button is tapped twice', async () => {
    const onChanged = vi.fn();
    render(<RefundPayment payment={payment} refunds={[]} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refund' }));
    fireEvent.change(screen.getByLabelText('Refund amount'), { target: { value: '500' } });
    const send = screen.getByRole('button', { name: /^Refund ₹/ });
    fireEvent.click(send); fireEvent.click(send);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ action: 'request', attempt_id: 'a1', amount: 500, reason: 'requested_by_customer' });
    expect(String(sent()[0].request_key)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('an empty amount asks for a full refund of what is left', async () => {
    const onChanged = vi.fn();
    render(<RefundPayment payment={payment} refunds={[]} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refund' }));
    fireEvent.click(screen.getByRole('button', { name: /^Refund ₹/ }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(sent()[0]).not.toHaveProperty('amount');
  });

  it('offers no refund while one waits for Zoho, and none for a fully refunded payment', () => {
    const { unmount } = render(<RefundPayment payment={payment} refunds={[refund({ status: 'pending' })]} onChanged={() => {}} />);
    expect((screen.getByRole('button', { name: 'Refund' }) as HTMLButtonElement).disabled).toBe(true);
    unmount();
    render(<RefundPayment payment={payment} refunds={[refund({ amount: 2000 })]} onChanged={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Refund' })).toBeNull();
    expect(screen.getByText('Refunded')).toBeTruthy();
  });

  it('lists every refund of the payment with its status', () => {
    render(<RefundHistory onChanged={() => {}} refunds={[
      refund({}), refund({ id: 'r2', reference_number: 'QAR-2', status: 'failed', failure_reason: 'Zoho could not make this refund.' }),
      refund({ id: 'r3', reference_number: 'QAR-3', status: 'pending' }), refund({ id: 'r4', reference_number: 'QAR-4', status: 'rejected' }),
    ]} />);
    for (const label of ['Refunded', 'Failed', 'In progress at Zoho', 'Refused by Zoho']) expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText('Zoho could not make this refund.')).toBeTruthy();
    // Only a refund Zoho is still working on can be asked about.
    expect(screen.getAllByRole('button', { name: /^Ask Zoho about refund/ })).toHaveLength(1);
  });
});
