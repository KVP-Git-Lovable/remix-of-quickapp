// Rules of the Zoho Payments Sandbox integration that need no network or
// database: reading a webhook signature and deciding what a report from Zoho
// means for a payment attempt. Tested in rules.test.ts.
import { roundMoney } from "./cartPricing.ts";

export type AttemptStatus = "created" | "pending" | "succeeded" | "failed" | "cancelled" | "expired";

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function hmacSha256Hex(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)));
}

/** Compares without stopping at the first difference. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** "t=1734340423138,v=48f9..." -> its two parts, or null when it is not that. */
export function parseSignatureHeader(header: string | null): { t: string; v: string } | null {
  if (!header) return null;
  const parts: Record<string, string> = {};
  for (const piece of header.split(",")) {
    const i = piece.indexOf("=");
    if (i > 0) parts[piece.slice(0, i).trim()] = piece.slice(i + 1).trim();
  }
  if (!/^\d{10,16}$/.test(parts.t ?? "") || !/^[0-9a-fA-F]{64}$/.test(parts.v ?? "")) return null;
  return { t: parts.t, v: parts.v.toLowerCase() };
}

/** Zoho signs "<t>.<raw body>" with the webhook's signing key (HMAC-SHA256, hex). */
export async function webhookSignatureValid(
  signingKey: string, header: string | null, rawBody: string,
): Promise<boolean> {
  const parsed = parseSignatureHeader(header);
  if (!parsed || !signingKey) return false;
  return safeEqual(await hmacSha256Hex(signingKey, `${parsed.t}.${rawBody}`), parsed.v);
}

export interface Evidence {
  /** Status of the payment as Zoho reports it, when there is a payment. */
  paymentStatus?: string | null;
  /** The payment belongs to this attempt's session. */
  sessionMatches?: boolean;
  /** The paid amount and currency are the attempt's. */
  amountMatches?: boolean;
  /** The session can no longer be paid: its time is over, its tries are used up, or Zoho closed it. */
  sessionExpired?: boolean;
  /** Zoho knows of a try in this session, finished or not. */
  hasTries?: boolean;
  /** What the browser says happened. Never enough for a success. */
  clientOutcome?: "closed" | "failed" | null;
}

export interface Decision { status: AttemptStatus; reason: string | null }

/**
 * A success is final and needs Zoho's own word plus a matching session and
 * amount. Nothing the browser says can produce it or undo it.
 */
export function decideStatus(current: AttemptStatus, e: Evidence): Decision {
  if (current === "succeeded") return { status: "succeeded", reason: null };

  if (e.paymentStatus === "succeeded") {
    if (e.sessionMatches === false) return { status: "failed", reason: "The payment belongs to another payment session." };
    if (e.amountMatches === false) return { status: "failed", reason: "The paid amount is not the amount of this attempt." };
    if (e.sessionMatches && e.amountMatches) return { status: "succeeded", reason: null };
    return { status: current === "created" ? "pending" : current, reason: null };
  }
  if (e.paymentStatus === "failed" || e.paymentStatus === "canceled" || e.paymentStatus === "blocked") {
    // One failed try does not end the attempt: the session can be paid again
    // until Zoho no longer accepts it, whatever the browser reports.
    if (e.sessionExpired) return { status: "failed", reason: "The payment did not go through." };
    // An attempt that was closed here stays closed: only Pay Now reopens it,
    // which checks the balance and that no other payment of the order is open.
    return {
      status: current === "created" || current === "pending" ? "pending" : current,
      reason: "The last try did not go through. You can try again.",
    };
  }
  if (e.sessionExpired) return { status: "expired", reason: "The payment window closed before a payment was made." };
  // Closed before any try was made: nothing can still arrive for this session.
  if (e.clientOutcome === "closed" && !e.paymentStatus && !e.hasTries) {
    return { status: "cancelled", reason: "The payment window was closed." };
  }
  return { status: current === "created" ? "pending" : current, reason: null };
}

/**
 * Whether Zoho still accepts a payment for a session: not past its time, not
 * closed by Zoho, and with tries left (a session allows five).
 */
export function sessionClosed(
  zohoSessionStatus: string | null | undefined, tries: number, sessionExpiresAt: string | null, now: Date,
): boolean {
  if (sessionExpiresAt && new Date(sessionExpiresAt) <= now) return true;
  if (tries >= 5) return true;
  return /expired|cancel|failed|closed/i.test(zohoSessionStatus ?? "");
}

/** Only an answer that is not marked as live may be used. Zoho's Sandbox never marks one live. */
// deno-lint-ignore no-explicit-any
export function isSandboxAnswer(...objects: any[]): boolean {
  return objects.every((o) => !o || (o.live_mode !== true && o.live_mode !== "true"));
}

/** What the retailer is shown: an unpaid attempt whose time is over reads as expired. */
export function shownStatus(status: AttemptStatus, sessionExpiresAt: string | null, now: Date): AttemptStatus {
  if ((status === "created" || status === "pending") && sessionExpiresAt && new Date(sessionExpiresAt) <= now) {
    return "expired";
  }
  return status;
}

/** Phone numbers are compared by their last ten digits. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const last10 = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "").slice(-10);
  const x = last10(a);
  return x.length === 10 && x === last10(b);
}

export interface PaymentAmountDecision {
  ok: boolean;
  amount: number;
  code: "invalid_amount" | "amount_too_large" | null;
  message: string | null;
}

/**
 * Full payment is the outstanding amount. A partial payment may be smaller,
 * never zero or more than outstanding; the caller still proves the full
 * total shown to the retailer separately.
 */
export function resolvePaymentAmount(outstanding: number, requested?: number): PaymentAmountDecision {
  const full = roundMoney(outstanding);
  const amount = roundMoney(requested ?? full);
  if (!(amount > 0)) {
    return { ok: false, amount: 0, code: "invalid_amount", message: "Enter an amount greater than zero." };
  }
  if (amount > full) {
    return { ok: false, amount, code: "amount_too_large", message: "The payment amount cannot be more than the outstanding balance." };
  }
  return { ok: true, amount, code: null, message: null };
}

export interface OrderForPayment {
  status: string | null;
  payment_status: string | null;
  total_amount: number | string | null;
  amount_collected: number | string | null;
  currency_code?: string | null;
}

/**
 * What can still be paid for an order from My Orders: the order's total less
 * what was collected, as the order card shows it. A cancelled or fully paid
 * order has nothing to pay. Only read from the order, which is never changed.
 */
export function orderOutstanding(o: OrderForPayment): { payable: boolean; amount: number; code: string | null } {
  const amount = Math.round((Math.max(0, (Number(o.total_amount) || 0) - (Number(o.amount_collected) || 0)) + Number.EPSILON) * 100) / 100;
  if ((o.status ?? "").toLowerCase() === "cancelled") return { payable: false, amount: 0, code: "order_cancelled" };
  if ((o.payment_status ?? "").toLowerCase() === "paid" || !(amount > 0)) return { payable: false, amount: 0, code: "nothing_to_pay" };
  if ((o.currency_code ?? "INR").toUpperCase() !== "INR") return { payable: false, amount, code: "currency_not_supported" };
  return { payable: true, amount, code: null };
}

/** An attempt as far as an order's or a cart's balance is concerned. */
export interface BalanceAttempt {
  status: AttemptStatus | string;
  amount: number | string;
  payments_session_id?: string | null;
  session_expires_at?: string | null;
  verified_at?: string | null;
}

/** How long after its end a payment window still holds its amount, for a payment that was on its way. */
export const HOLD_AFTER_SESSION_MS = 300_000;

/**
 * What an attempt takes from the balance: "paid" only when Zoho confirmed it;
 * "held" while it is open, or closed here while Zoho's payment window can
 * still be paid (another tab may have it open); nothing once it failed, was
 * cancelled or expired and its window is over. Same rule as the database
 * trigger zoho_payment_guard_balance.
 */
export function attemptHold(a: BalanceAttempt, now: Date): "paid" | "held" | null {
  if (a.status === "succeeded") return "paid";
  if (a.status === "created" || a.status === "pending") return "held";
  if (a.payments_session_id && a.session_expires_at
    && new Date(a.session_expires_at).getTime() > now.getTime() - HOLD_AFTER_SESSION_MS) return "held";
  return null;
}

export interface PaymentBalance {
  /** Confirmed by Zoho. */
  paid: number;
  /** Not paid, but a payment window for it can still be used. */
  held: number;
  /** Owed less paid: what the retailer still has to pay. */
  remaining: number;
  /** What a NEW payment may be at most: remaining less what is held. */
  available: number;
}

/** Outstanding balance = what is owed − successful payments; unsuccessful attempts never count as paid. */
export function paymentBalance(owed: number, attempts: BalanceAttempt[], now: Date): PaymentBalance {
  let paid = 0, held = 0;
  for (const a of attempts) {
    const hold = attemptHold(a, now);
    if (hold === "paid") paid += Number(a.amount) || 0;
    else if (hold === "held") held += Number(a.amount) || 0;
  }
  paid = roundMoney(paid); held = roundMoney(held);
  const remaining = roundMoney(Math.max(0, roundMoney(owed) - paid));
  return { paid, held, remaining, available: roundMoney(Math.max(0, remaining - held)) };
}

/**
 * An attempt that ended without a success and was not checked with Zoho after
 * its payment window closed: a payment that was on its way may still have
 * arrived, so Zoho is asked once more before the amount is given free.
 */
export function needsFinalCheck(a: BalanceAttempt, now: Date): boolean {
  if (a.status === "succeeded" || !a.payments_session_id || !a.session_expires_at) return false;
  const ended = new Date(a.session_expires_at).getTime();
  if (ended > now.getTime() || ended < now.getTime() - 86_400_000) return false;
  return !a.verified_at || new Date(a.verified_at).getTime() < ended;
}

export interface CartLineForBalance { product_id: string; quantity: number | string; unit?: string | null }

/**
 * Whether a payment's recorded cart holds the same products, quantities and
 * units as the cart now. Used to tell the retailer what was already paid for
 * the cart on screen; the amount itself is still checked against the cart's
 * total by the caller.
 */
export function sameCartLines(a: CartLineForBalance[] | null | undefined, b: CartLineForBalance[] | null | undefined): boolean {
  const key = (lines: CartLineForBalance[] | null | undefined) => {
    const sums = new Map<string, number>();
    for (const l of lines ?? []) {
      const k = `${l.product_id}|${(l.unit ?? "").toLowerCase().trim()}`;
      sums.set(k, (sums.get(k) ?? 0) + (Number(l.quantity) || 0));
    }
    return [...sums.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([k, q]) => `${k}=${q}`).join(";");
  };
  const first = key(a);
  return first !== "" && first === key(b);
}

/** A try Zoho has neither confirmed nor refused yet. */
export function tryInFlight(status: string | null | undefined): boolean {
  return !!status && !["succeeded", "failed", "canceled", "cancelled", "blocked"].includes(status);
}
