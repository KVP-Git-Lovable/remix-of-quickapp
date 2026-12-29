/**
 * Refunds of test payments (Zoho Payments, Sandbox), for system
 * administrators. The server decides everything: it checks who asks, what is
 * left of the payment and what Zoho answered (supabase/functions/
 * _shared/zoho-payments/refunds.ts). The rules here only help the screen say
 * the same before a request is sent.
 */
import { supabase } from '@/integrations/supabase/client';

export type RefundStatus = 'requested' | 'pending' | 'succeeded' | 'failed' | 'rejected';
export type RefundReason = 'requested_by_customer' | 'duplicate' | 'fraudulent' | 'others';

export interface PaymentRefund {
  id: string;
  attempt_id: string;
  reference_number: string;
  status: RefundStatus;
  amount: number | string;
  currency: string;
  reason: string;
  note: string | null;
  source: 'quickapp' | 'zoho';
  zoho_refund_id: string | null;
  failure_reason: string | null;
  created_at: string;
}

export const REFUND_STATUS_LABEL: Record<RefundStatus, string> = {
  requested: 'Waiting for Zoho',
  pending: 'In progress at Zoho',
  succeeded: 'Refunded',
  failed: 'Failed',
  rejected: 'Refused by Zoho',
};

export const REFUND_REASON_LABEL: Record<RefundReason, string> = {
  requested_by_customer: 'Requested by the retailer',
  duplicate: 'Paid twice',
  fraudulent: 'Not a genuine payment',
  others: 'Other',
};

const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface RefundSummary {
  /** Confirmed by Zoho. */
  refunded: number;
  /** Asked for, not confirmed yet: reserved until Zoho answers. */
  inProgress: number;
  /** What a new refund may be at most. */
  refundable: number;
  state: 'none' | 'partial' | 'full';
}

/** Same rule as refundBalance on the server and the database's refund safeguard. */
export function refundSummary(paid: number | string, refunds: Pick<PaymentRefund, 'status' | 'amount'>[]): RefundSummary {
  let refunded = 0, inProgress = 0;
  for (const r of refunds) {
    if (r.status === 'succeeded') refunded += Number(r.amount) || 0;
    else if (r.status === 'requested' || r.status === 'pending') inProgress += Number(r.amount) || 0;
  }
  const amount = round(Number(paid) || 0);
  refunded = round(Math.min(amount, refunded)); inProgress = round(inProgress);
  return {
    refunded, inProgress,
    refundable: round(Math.max(0, amount - refunded - inProgress)),
    state: refunded <= 0 ? 'none' : refunded < amount ? 'partial' : 'full',
  };
}

/** Why a typed refund amount cannot be sent, or null. An empty field means a full refund of what is left. */
export function refundAmountError(typed: string, refundable: number): string | null {
  if (!(refundable > 0)) return 'Nothing of this payment is left to refund.';
  if (typed.trim() === '') return null;
  const amount = Number(typed);
  if (!Number.isFinite(amount) || !(amount > 0)) return 'Enter an amount greater than zero.';
  if (round(amount) > refundable) return `The refund cannot be more than ₹${refundable.toFixed(2)}, what is left of this payment.`;
  return null;
}

export interface RefundAnswer {
  duplicate?: boolean;
  asked?: boolean;
  refund: { id: string; status: RefundStatus; amount: string; reference_number: string; message: string | null };
  refunded: string;
  refundable: string;
  refund_state: 'none' | 'partial' | 'full';
}

export class RefundRefusal extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

async function call(body: Record<string, unknown>): Promise<RefundAnswer> {
  const { data, error } = await supabase.functions.invoke('zoho-payment-refund', { body });
  let answer = data as (RefundAnswer & { ok?: boolean; code?: string; message?: string }) | null;
  if (error) {
    // A refusal comes with the server's own words.
    const response = (error as { context?: Response }).context;
    answer = response && typeof response.json === 'function' ? await response.json().catch(() => null) : null;
  }
  if (!answer?.ok) {
    throw new RefundRefusal(answer?.code || 'failed', answer?.message || 'The refund could not be handled. Check the refund list before trying again.');
  }
  return answer;
}

/**
 * Asks Zoho's Sandbox to refund a test payment. `requestKey` is made once per
 * opened refund window: sending it twice never makes a second refund.
 */
export const requestRefund = (input: { attemptId: string; amount?: number; reason: RefundReason; note?: string; requestKey: string }) =>
  call({
    action: 'request', attempt_id: input.attemptId, reason: input.reason, request_key: input.requestKey,
    ...(input.amount !== undefined ? { amount: input.amount } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
  });

/** Asks Zoho what became of a refund it has accepted. */
export const checkRefund = (refundId: string) => call({ action: 'check', refund_id: refundId });
