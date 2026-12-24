// Refunds of test payments (Zoho Payments SANDBOX): asking Zoho for one,
// asking Zoho what became of one, and taking in Zoho's notification about
// one. Writes only to zoho_payment_refunds (and the outcome of a stored
// notification): the payment attempt, the order and every business record
// stay as they are. A refund counts only on Zoho's word.
import {
  REFUND_REASONS, decideRefundStatus, isSandboxAnswer, readRefundAnswer, refundBalance, refundFailureText,
  refundStatusFromZoho, resolveRefundAmount, type RefundBalance, type RefundReason, type RefundStatus,
  type ZohoRefundAnswer, type ZohoRefundRecord,
} from "./rules.ts";
import { ZohoCheckFailed, zohoCall, type Db, type ZohoConfig } from "./server.ts";

export const REFUND_COLUMNS =
  "id, attempt_id, retailer_id, payment_id, reference_number, request_key, source, status, amount, currency, reason, note, zoho_refund_id, zoho_status, failure_reason, requested_by, confirmed_at, confirmed_via, created_at";

export interface RefundRow {
  id: string; attempt_id: string; retailer_id: string; payment_id: string; reference_number: string;
  request_key: string; source: "quickapp" | "zoho"; status: RefundStatus; amount: number | string; currency: string;
  reason: string; note: string | null; zoho_refund_id: string | null; zoho_status: string | null;
  failure_reason: string | null; requested_by: string | null; confirmed_at: string | null;
  confirmed_via: string | null; created_at: string;
}

/** The key under which a refund's own reference travels to Zoho and back. */
export const REFUND_META_KEY = "quickapp_refund";

/** A refund request that is not carried out, with a message for the person who asked. */
export class RefundRefusal extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

const guardSays = (error: { message?: string } | null, word: string) => String(error?.message ?? "").includes(word);
const isFinal = (s: RefundStatus) => s === "succeeded" || s === "failed" || s === "rejected";

export async function refundsOfAttempt(admin: Db, attemptId: string): Promise<RefundRow[]> {
  const { data, error } = await admin.from("zoho_payment_refunds").select(REFUND_COLUMNS)
    .eq("attempt_id", attemptId).order("created_at", { ascending: false }).limit(500);
  if (error) throw error;
  return (data ?? []) as RefundRow[];
}

export interface RefundRequest {
  attemptId: string;
  /** Left out: everything that can still be refunded. */
  amount?: number;
  reason: RefundReason;
  note?: string | null;
  /** Made once by the screen for one request: the same key never makes a second refund. */
  requestKey: string;
  requestedBy: string | null;
}

export interface RefundOutcome { refund: RefundRow; duplicate: boolean; balance: RefundBalance }

/**
 * Asks Zoho's Sandbox to refund part or all of a confirmed test payment.
 * The request is stored before Zoho is asked, so that it holds its amount
 * and a repeat finds it; Zoho is asked exactly once per stored request.
 */
export async function requestRefund(admin: Db, cfg: ZohoConfig, input: RefundRequest): Promise<RefundOutcome> {
  const outcome = async (refund: RefundRow, duplicate: boolean): Promise<RefundOutcome> => {
    const { data: paid } = await admin.from("zoho_payment_attempts").select("amount").eq("id", refund.attempt_id).maybeSingle();
    return { refund, duplicate, balance: refundBalance(paid?.amount ?? 0, await refundsOfAttempt(admin, refund.attempt_id)) };
  };
  const byKey = async (): Promise<RefundRow | null> => {
    const { data, error } = await admin.from("zoho_payment_refunds").select(REFUND_COLUMNS)
      .eq("request_key", input.requestKey).maybeSingle();
    if (error) throw error;
    return data as RefundRow | null;
  };

  const repeated = await byKey();
  if (repeated) {
    if (repeated.attempt_id !== input.attemptId) throw new RefundRefusal(409, "key_reused", "This request belongs to another payment.");
    return await outcome(repeated, true);
  }

  const { data: attempt, error: attemptError } = await admin.from("zoho_payment_attempts")
    .select("id, retailer_id, status, amount, currency, payment_id").eq("id", input.attemptId).maybeSingle();
  if (attemptError) throw attemptError;
  if (!attempt) throw new RefundRefusal(404, "not_found", "This payment was not found.");
  if (attempt.status !== "succeeded" || !attempt.payment_id) {
    throw new RefundRefusal(409, "not_paid", "Only a payment Zoho confirmed as paid can be refunded.");
  }

  const earlier = await refundsOfAttempt(admin, attempt.id);
  if (earlier.some((r) => r.status === "requested" || r.status === "pending")) {
    throw new RefundRefusal(409, "refund_in_progress", "A refund of this payment is still waiting for Zoho. Wait for its result first.");
  }
  const balance = refundBalance(attempt.amount, earlier);
  const decided = resolveRefundAmount(balance.refundable, input.amount);
  if (!decided.ok) {
    throw new RefundRefusal(409, decided.code ?? "invalid_amount", decided.message ?? "Invalid refund amount.", { refundable: balance.refundable.toFixed(2) });
  }

  const reference = `QAR-${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
  const { data: created, error: createError } = await admin.from("zoho_payment_refunds").insert({
    attempt_id: attempt.id, retailer_id: attempt.retailer_id, payment_id: String(attempt.payment_id),
    reference_number: reference, request_key: input.requestKey, source: "quickapp", status: "requested",
    amount: decided.amount, currency: attempt.currency, reason: input.reason,
    note: input.note?.trim() ? input.note.trim().slice(0, 200) : null, requested_by: input.requestedBy,
  }).select(REFUND_COLUMNS).maybeSingle();
  if (createError || !created) {
    if (createError?.code === "23505") {
      // The same request at the same moment, or another refund that is still open.
      const same = await byKey();
      if (same && same.attempt_id === input.attemptId) return await outcome(same, true);
      throw new RefundRefusal(409, "refund_in_progress", "A refund of this payment is still waiting for Zoho. Wait for its result first.");
    }
    if (guardSays(createError, "ZOHO_REFUND_EXCEEDS")) {
      throw new RefundRefusal(409, "refund_too_large", "The refund is more than what is left of this payment.");
    }
    if (guardSays(createError, "ZOHO_REFUND_NOT_PAID") || guardSays(createError, "ZOHO_REFUND_WRONG_PAYMENT")) {
      throw new RefundRefusal(409, "not_paid", "Only a payment Zoho confirmed as paid can be refunded.");
    }
    throw createError ?? new Error("refund not stored");
  }
  const row = created as RefundRow;

  // Zoho is asked once. No answer leaves the request open: it is never sent again.
  let http: number | null = null;
  let data: ZohoRefundAnswer | null = null;
  let notSent = false;
  try {
    const call = await zohoCall(cfg, "POST", `/payments/${encodeURIComponent(row.payment_id)}/refunds`, {
      amount: decided.amount, reason: input.reason, type: "initiated_by_merchant",
      description: `QuickApp test refund ${reference}`,
      meta_data: [{ key: REFUND_META_KEY, value: reference }],
    });
    http = call.status; data = call.data;
  } catch (error) {
    // Zoho's sign-in failed before anything was sent: no refund can exist.
    notSent = error instanceof Error && error.message === "zoho_auth_failed";
    console.error("[zoho-payments] refund request not answered", row.id, error instanceof Error ? error.message : "");
  }

  let answer = notSent
    ? { status: "rejected" as RefundStatus, refundId: null, zohoStatus: null, reason: "Zoho's sign-in failed, so the refund request was not sent." }
    : readRefundAnswer(http, data, { paymentId: row.payment_id, amount: decided.amount });
  if (answer.refundId && !isSandboxAnswer(data, data?.refund)) {
    console.error("[zoho-payments] refused a refund answer marked live", row.id);
    answer = { ...answer, status: "pending", reason: "Zoho's answer is marked as live and was not used. Check this refund in Zoho." };
  }

  const { data: saved, error: saveError } = await admin.from("zoho_payment_refunds").update({
    status: answer.status, zoho_refund_id: answer.refundId, zoho_status: answer.zohoStatus,
    failure_reason: answer.reason,
    ...(isFinal(answer.status) ? { confirmed_at: new Date().toISOString(), confirmed_via: "api" } : {}),
    // Only while nothing else (a notification) has spoken about it.
  }).eq("id", row.id).eq("status", "requested").select(REFUND_COLUMNS).maybeSingle();
  if (saveError) {
    // The refund may exist at Zoho: the stored request stays open and holds its amount.
    console.error("[zoho-payments] refund answer not stored", row.id, saveError.message);
    return await outcome(row, false);
  }
  if (saved) return await outcome(saved as RefundRow, false);
  const { data: latest } = await admin.from("zoho_payment_refunds").select(REFUND_COLUMNS).eq("id", row.id).maybeSingle();
  return await outcome((latest ?? row) as RefundRow, false);
}

/**
 * Asks Zoho what became of a refund it knows (one with Zoho's refund number).
 * `asked` is false when there is nothing to ask: a confirmed refund, or a
 * request Zoho never answered.
 */
export async function checkRefund(admin: Db, cfg: ZohoConfig, refundId: string): Promise<{ refund: RefundRow; asked: boolean }> {
  const { data: found, error } = await admin.from("zoho_payment_refunds").select(REFUND_COLUMNS).eq("id", refundId).maybeSingle();
  if (error) throw error;
  if (!found) throw new RefundRefusal(404, "not_found", "This refund was not found.");
  const row = found as RefundRow;
  if (row.status === "succeeded" || !row.zoho_refund_id) return { refund: row, asked: false };

  const call = await zohoCall(cfg, "GET", `/refunds/${encodeURIComponent(row.zoho_refund_id)}`);
  const refund = call.data?.refund;
  if (call.status >= 300 || !refund) throw new ZohoCheckFailed("zoho_unreachable");
  if (!isSandboxAnswer(call.data, refund)) throw new ZohoCheckFailed("not_sandbox");
  if (String(refund.payment_id ?? row.payment_id) !== row.payment_id || Math.abs(Number(refund.amount) - Number(row.amount)) >= 0.005) {
    throw new RefundRefusal(409, "refund_mismatch", "Zoho's record of this refund names another payment or amount. Check it in Zoho.");
  }
  const next = decideRefundStatus(row.status, refundStatusFromZoho(refund.status));
  if (next === row.status) return { refund: row, asked: true };
  return { refund: await storeReport(admin, row, next, refund, "api"), asked: true };
}

async function storeReport(admin: Db, row: RefundRow, next: RefundStatus, refund: ZohoRefundRecord, via: "api" | "webhook"): Promise<RefundRow> {
  const { data: saved, error } = await admin.from("zoho_payment_refunds").update({
    status: next, zoho_refund_id: row.zoho_refund_id ?? String(refund.refund_id),
    zoho_status: refund.status ?? next,
    failure_reason: next === "failed" ? refundFailureText(refund.failure_reason) : null,
    ...(isFinal(next) ? { confirmed_at: new Date().toISOString(), confirmed_via: via } : {}),
  }).eq("id", row.id).neq("status", "succeeded").select(REFUND_COLUMNS).maybeSingle();
  if (error) throw error;
  if (saved) return saved as RefundRow;
  const { data: latest } = await admin.from("zoho_payment_refunds").select(REFUND_COLUMNS).eq("id", row.id).maybeSingle();
  return (latest ?? row) as RefundRow;
}

/** The refund in a notification, as far as it is read here. */
export interface ZohoRefundNotice {
  refund_id?: string | number; payment_id?: string | number; amount?: number | string; status?: string;
  reason?: string; description?: string; failure_reason?: string; reference_number?: string;
  meta_data?: { key?: string; value?: string }[] | null;
}

/**
 * Takes in Zoho's word about a refund of a known, paid attempt. The refund is
 * found by Zoho's refund number, then by the reference QuickApp sent with it,
 * then as the one open request of that payment for the same amount. A refund
 * QuickApp did not ask for (made in Zoho itself) is added to the history.
 * Returns what was done, for the stored notification.
 */
export async function applyRefundNotice(
  admin: Db, attempt: { id: string; retailer_id: string; currency: string }, reported: "succeeded" | "failed", notice: ZohoRefundNotice,
): Promise<string> {
  const zohoId = String(notice.refund_id);
  const paymentId = String(notice.payment_id);
  const amount = Number(notice.amount);
  const all = await refundsOfAttempt(admin, attempt.id);
  const ours = (notice.meta_data ?? []).find((m) => m?.key === REFUND_META_KEY)?.value;
  const row = all.find((r) => r.zoho_refund_id === zohoId)
    ?? (ours ? all.find((r) => !r.zoho_refund_id && r.reference_number === ours) : undefined)
    ?? all.find((r) => !r.zoho_refund_id && r.status === "requested" && Math.abs(Number(r.amount) - amount) < 0.005);

  try {
    if (row) {
      if (!(Math.abs(Number(row.amount) - amount) < 0.005)) return "refund_amount_mismatch";
      const next = decideRefundStatus(row.status, reported);
      if (next === row.status && row.zoho_refund_id) return "refund_unchanged";
      await storeReport(admin, row, next, notice, "webhook");
      return "applied";
    }
    if (!(amount > 0)) return "refund_amount_mismatch";
    const reason = ([...REFUND_REASONS, "system_initiated"] as string[]).includes(notice.reason ?? "") ? notice.reason : "others";
    const { error } = await admin.from("zoho_payment_refunds").insert({
      attempt_id: attempt.id, retailer_id: attempt.retailer_id, payment_id: paymentId,
      reference_number: `ZOHO-${zohoId}`, request_key: `zoho:${zohoId}`, source: "zoho", status: reported,
      amount, currency: attempt.currency, reason, note: notice.description?.trim().slice(0, 200) || null,
      zoho_refund_id: zohoId, zoho_status: notice.status ?? reported,
      failure_reason: reported === "failed" ? refundFailureText(notice.failure_reason) : null,
      confirmed_at: new Date().toISOString(), confirmed_via: "webhook",
    });
    if (error) {
      if (error.code === "23505") return "refund_unchanged";
      throw error;
    }
    return "applied_from_zoho";
  } catch (error) {
    // The database refused it: more than the payment, or a payment that is not paid.
    const e = error as { message?: string };
    if (guardSays(e, "ZOHO_REFUND_")) {
      console.error("[zoho-payments] refund notification not counted", zohoId, e.message);
      return "refund_not_counted";
    }
    throw error;
  }
}
