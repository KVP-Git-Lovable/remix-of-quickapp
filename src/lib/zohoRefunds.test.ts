import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: vi.fn() } } }));

import { supabase } from '@/integrations/supabase/client';
import { RefundRefusal, refundAmountError, refundSummary, requestRefund } from './zohoRefunds';

describe('what can still be refunded of a test payment', () => {
  it('is the payment less confirmed refunds and less refunds still waiting for Zoho', () => {
    expect(refundSummary(2000, [])).toEqual({ refunded: 0, inProgress: 0, refundable: 2000, state: 'none' });
    expect(refundSummary(2000, [{ status: 'succeeded', amount: 500 }])).toEqual({ refunded: 500, inProgress: 0, refundable: 1500, state: 'partial' });
    expect(refundSummary(2000, [{ status: 'succeeded', amount: 500 }, { status: 'pending', amount: 300 }, { status: 'requested', amount: 200 }]).refundable).toBe(1000);
    expect(refundSummary(2000, [{ status: 'succeeded', amount: 500 }, { status: 'succeeded', amount: 700 }, { status: 'succeeded', amount: 800 }]))
      .toEqual({ refunded: 2000, inProgress: 0, refundable: 0, state: 'full' });
  });
  it('ignores failed and refused refunds', () => {
    expect(refundSummary(2000, [{ status: 'failed', amount: 900 }, { status: 'rejected', amount: 900 }]).refundable).toBe(2000);
  });
});

describe('the refund amount an administrator types', () => {
  it('may be empty (a full refund) or anything up to what is left', () => {
    expect(refundAmountError('', 1500)).toBeNull();
    expect(refundAmountError('1500', 1500)).toBeNull();
    expect(refundAmountError('0.01', 1500)).toBeNull();
  });
  it('is refused when zero, negative, not a number or more than what is left', () => {
    expect(refundAmountError('0', 1500)).toBe('Enter an amount greater than zero.');
    expect(refundAmountError('-5', 1500)).toBe('Enter an amount greater than zero.');
    expect(refundAmountError('abc', 1500)).toBe('Enter an amount greater than zero.');
    expect(refundAmountError('1500.01', 1500)).toBe('The refund cannot be more than ₹1500.00, what is left of this payment.');
    expect(refundAmountError('', 0)).toBe('Nothing of this payment is left to refund.');
  });
});

describe('asking the server for a refund', () => {
  const invoke = vi.mocked(supabase.functions.invoke);
  const input = { attemptId: 'a1', reason: 'requested_by_customer' as const, requestKey: 'k1' };
  it('sends the amount only for a partial refund, and always the key of the request', async () => {
    invoke.mockResolvedValue({ data: { ok: true, refund: { status: 'succeeded' } }, error: null } as never);
    await requestRefund(input);
    expect(invoke).toHaveBeenLastCalledWith('zoho-payment-refund', { body: { action: 'request', attempt_id: 'a1', reason: 'requested_by_customer', request_key: 'k1' } });
    await requestRefund({ ...input, amount: 500, note: ' twice ' });
    expect(invoke).toHaveBeenLastCalledWith('zoho-payment-refund', { body: { action: 'request', attempt_id: 'a1', reason: 'requested_by_customer', request_key: 'k1', amount: 500, note: 'twice' } });
  });
  it("passes the server's refusal on in its own words", async () => {
    invoke.mockResolvedValue({
      data: null,
      error: { context: new Response(JSON.stringify({ ok: false, code: 'refund_too_large', message: 'The refund is more than what is left of this payment.' }), { status: 409 }) },
    } as never);
    await expect(requestRefund(input)).rejects.toEqual(new RefundRefusal('refund_too_large', 'The refund is more than what is left of this payment.'));
  });
});
