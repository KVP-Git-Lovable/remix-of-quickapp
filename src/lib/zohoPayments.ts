/**
 * Pay Now in the retailer portal (Zoho Payments, Sandbox).
 *
 * The browser only asks the server to start a payment and to say what
 * happened to it. The amount is priced on the server, the result comes from
 * Zoho through the server, and what Zoho's window reports here is never
 * taken as proof. No Zoho credential is kept in this code.
 */
import { portalPass } from '@/lib/portalShop';

export type OnlinePaymentStatus = 'created' | 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'expired';

export interface OnlinePayment {
  id: string;
  reference_number: string;
  status: OnlinePaymentStatus;
  amount: string;
  currency: string;
  payment_method: string | null;
  payment_id: string | null;
  reason: string | null;
  created_at: string;
  /** What Zoho confirmed as refunded of this payment; absent when nothing was. */
  refunded?: string;
  refund_state?: 'partial' | 'full';
}

/** The newest payment attempt for an order, with what Zoho confirmed for the order so far. */
export interface OrderPayment {
  order_id: string;
  id: string;
  reference_number: string;
  status: OnlinePaymentStatus;
  amount: string;
  currency: string;
  payment_method: string | null;
  reason: string | null;
  created_at: string;
  /** All test payments Zoho confirmed for this order, less what was refunded of them. */
  paid_total?: string;
  /** Everything refunded of this order's test payments. */
  refunded_total?: string;
  /** Refunds of the newest attempt itself. */
  refunded?: string;
  refund_state?: 'partial' | 'full';
  /** The order's pending amount less those payments, as the server counts it. */
  remaining?: string;
}

/** What the server confirmed for the cart the retailer has now. */
export interface CartBalance {
  /** The cart total the payments were priced for. */
  total: string;
  paid_total: string;
  remaining: string;
  /** The newest confirmed payment of this cart; the server checks it again before Place Order. */
  attempt_id: string | null;
}

export interface PaymentAccess { enabled: boolean; payments: OnlinePayment[]; order_payments?: OrderPayment[]; cart?: CartBalance | null }

/**
 * What the server confirmed for the cart on screen: its balance counts only
 * when it was worked out for the total the retailer sees now.
 */
export function cartPaidTotal(cart: CartBalance | null | undefined, total: number): number {
  if (!cart || !Number.isFinite(total) || Math.abs(Number(cart.total) - total) > 0.005) return 0;
  const paid = Number(cart.paid_total);
  return Number.isFinite(paid) && paid > 0 ? Math.round(paid * 100) / 100 : 0;
}

export interface PaymentSession {
  attempt_id: string;
  payments_session_id: string;
  reference_number: string;
  amount: string;
  currency: string;
  description: string;
  account_id: string;
  api_key: string;
  is_test_mode: boolean;
}

export interface PaymentResult {
  attempt_id: string;
  reference_number: string;
  status: OnlinePaymentStatus;
  amount: string;
  currency: string;
  payment_method: string | null;
  reason: string | null;
  /** Everything Zoho confirmed for the same cart or order, this payment included. */
  paid_total?: string;
  /** What is still to pay for that cart or order, as the server counts it after this payment. */
  remaining?: string;
}

export interface Who { retailerId: string; phone: string }

/**
 * Only server-verified payments for this unchanged cart that cover the chosen
 * full/partial amount can unlock Place Order. Several part payments for the
 * same cart count together (the server's paid_total).
 */
export function paymentAllowsOrder(result: PaymentResult | null, paidCart: string | null, currentCart: string, total: number): boolean {
  if (result?.status !== 'succeeded' || paidCart !== currentCart || !Number.isFinite(total)) return false;
  const paid = Number(result.paid_total ?? result.amount);
  return Number.isFinite(paid) && paid > total - 0.011;
}

export class PaymentRefusal extends Error {
  code: string;
  /** What the server sent with the refusal, such as the payment that already covers a cart. */
  details: Record<string, unknown>;
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

async function call<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  let res: Response;
  try {
    res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new PaymentRefusal('offline', 'No connection. Please check your internet and try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    throw new PaymentRefusal(data?.code || 'failed', data?.message || 'Something went wrong. Please try again.', data ?? {});
  }
  return data as T;
}

export const fetchPaymentAccess = (who: Who) =>
  call<PaymentAccess>('zoho-payment-history', { retailer_id: who.retailerId, pass: portalPass() });

export const startPayment = (who: Who, expectedTotal: number, requestedAmount?: number) =>
  call<PaymentSession>('zoho-payment-create-session', {
    retailer_id: who.retailerId, pass: portalPass(), expected_total: expectedTotal,
    ...(requestedAmount !== undefined ? { requested_amount: requestedAmount } : {}),
  });

/** Starts a test payment for what is still owed on one order; the server reads the amount from the order itself. */
export const startOrderPayment = (who: Who, orderId: string, expectedAmount: number, requestedAmount?: number) =>
  call<PaymentSession>('zoho-payment-order-session', {
    retailer_id: who.retailerId, pass: portalPass(), order_id: orderId, expected_amount: expectedAmount,
    ...(requestedAmount !== undefined ? { requested_amount: requestedAmount } : {}),
  });

export interface PayableOrder {
  status?: string | null;
  payment_status?: string | null;
  total_amount?: number | string | null;
  amount_collected?: number | string | null;
}

/** What is still owed on an order, as its card shows it. */
export const orderOutstanding = (order: PayableOrder): number =>
  Math.round(Math.max(0, (Number(order.total_amount) || 0) - (Number(order.amount_collected) || 0)) * 100) / 100;

/**
 * What can still be paid online for an order: its pending amount less the test
 * payments Zoho confirmed for it. Never below zero. The server works out the
 * same before every payment (paymentBalance in
 * supabase/functions/_shared/zoho-payments/rules.ts) and refuses anything above it.
 */
export function orderRemaining(order: PayableOrder, payment?: Pick<OrderPayment, 'paid_total'> | null): number {
  const paid = Number(payment?.paid_total ?? 0) || 0;
  return Math.round(Math.max(0, orderOutstanding(order) - paid) * 100) / 100;
}

export interface OrderPaymentView {
  /** Test payments Zoho confirmed for the order. */
  paidOnline: number;
  /** Still to pay after what staff collected and after those test payments. */
  remaining: number;
  state: 'paid' | 'partial' | 'unpaid';
}

/**
 * What the retailer is shown for an order: paid, partly paid or unpaid, from
 * what staff collected plus the test payments received. Display only: the
 * order's own payment status and pending amount are never changed by a test payment.
 */
export function orderPaymentView(order: PayableOrder, payment?: Pick<OrderPayment, 'paid_total'> | null): OrderPaymentView {
  const paidOnline = Math.round((Number(payment?.paid_total ?? 0) || 0) * 100) / 100;
  const remaining = orderRemaining(order, payment);
  const anyPaid = paidOnline > 0 || (Number(order.amount_collected) || 0) > 0;
  return { paidOnline, remaining, state: remaining <= 0 ? 'paid' : anyPaid ? 'partial' : 'unpaid' };
}

/**
 * Pay Now is offered on an order that is not cancelled or paid and still has
 * something to pay after the test payments already received for it.
 */
export function orderPayNowOffered(order: PayableOrder, payment?: Pick<OrderPayment, 'paid_total'> | null): boolean {
  if ((order.status ?? '').toLowerCase() === 'cancelled') return false;
  if ((order.payment_status ?? '').toLowerCase() === 'paid') return false;
  return orderRemaining(order, payment) > 0;
}

export const checkPayment = (who: Who, attemptId: string, clientOutcome?: 'closed' | 'failed') =>
  call<PaymentResult>('zoho-payment-verify', {
    retailer_id: who.retailerId, pass: portalPass(), attempt_id: attemptId,
    ...(clientOutcome ? { client_outcome: clientOutcome } : {}),
  });

/**
 * After Place Order: attaches the cart's verified payments to the order the
 * cart became, so My Orders counts them against that order's balance.
 */
export const linkPaymentToOrder = (who: Who, attemptId: string, orderId: string) =>
  call<PaymentResult & { linked?: number }>('zoho-payment-verify', {
    retailer_id: who.retailerId, pass: portalPass(), attempt_id: attemptId, link_order_id: orderId,
  });

/** Zoho's checkout accepts these as the tab to open first; anything else shows all. */
export function widgetMethodFor(preferred: string | null | undefined): 'upi' | 'card' | 'net_banking' | undefined {
  if (!preferred) return undefined;
  if (['upi', 'google_pay', 'phonepe', 'paytm'].includes(preferred)) return 'upi';
  if (['credit_card', 'debit_card'].includes(preferred)) return 'card';
  if (preferred === 'net_banking') return 'net_banking';
  return undefined;
}

export const STATUS_LABEL: Record<OnlinePaymentStatus, string> = {
  created: 'Not completed',
  pending: 'Not completed',
  succeeded: 'Paid',
  failed: 'Failed',
  cancelled: 'Cancelled',
  expired: 'Expired',
};

/**
 * What a payment reads as: a refunded payment is never shown as plain "Paid".
 * The refund itself is confirmed by Zoho through the server.
 */
export function paymentStatusLabel(p: Pick<OnlinePayment, 'status' | 'refund_state'>): string {
  if (p.status === 'succeeded' && p.refund_state === 'full') return 'Refunded';
  if (p.status === 'succeeded' && p.refund_state === 'partial') return 'Partly refunded';
  return STATUS_LABEL[p.status];
}

export const METHOD_LABEL: Record<string, string> = {
  upi: 'UPI', card: 'Card', net_banking: 'Net Banking', wallet: 'Wallet', bank_transfer: 'Bank transfer',
};

const WIDGET_SRC = 'https://static.zohocdn.com/zpay/zpay-js/v1/zpayments.js';
/** Zoho's Sandbox checkout page; its messages tell whether the window has opened. */
const CHECKOUT_ORIGIN = 'https://paymentssandbox.zoho.in';
/** Zoho's code never reports a window that fails to load, so the wait ends here. */
export const CHECKOUT_OPEN_TIMEOUT_MS = 25_000;
const SCRIPT_TIMEOUT_MS = 20_000;
let widgetLoading: Promise<void> | null = null;

const notOpened = () => new PaymentRefusal(
  'widget_unavailable',
  "Zoho's payment window did not open. Check your internet, switch off any ad or tracker blocker for this page, and tap Pay Now again. Nothing was paid.",
);

function loadWidget(): Promise<void> {
  if ((window as any).ZPayments) return Promise.resolve();
  if (!widgetLoading) {
    widgetLoading = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      const fail = () => {
        clearTimeout(timer);
        widgetLoading = null;
        script.remove();
        reject(notOpened());
      };
      const timer = setTimeout(fail, SCRIPT_TIMEOUT_MS);
      script.src = WIDGET_SRC;
      script.async = true;
      script.onload = () => { clearTimeout(timer); resolve(); };
      script.onerror = fail;
      document.head.appendChild(script);
    });
  }
  return widgetLoading;
}

/**
 * Opens Zoho's checkout window for a session and resolves when it is done.
 * The return value is only a hint for the server check that follows.
 * A window that does not open is a refusal with a message, never an endless wait.
 */
export async function openCheckout(
  session: PaymentSession,
  customer: { name?: string; phone?: string },
  preferredMethod?: string | null,
): Promise<'done' | 'closed' | 'failed'> {
  await loadWidget();
  const ZPayments = (window as any).ZPayments;
  if (typeof ZPayments !== 'function') throw notOpened();

  let giveUp: (reason: PaymentRefusal) => void = () => {};
  const stalled = new Promise<never>((_, reject) => { giveUp = reject; });
  stalled.catch(() => { /* reported through the race below */ });
  const timer = setTimeout(() => giveUp(notOpened()), CHECKOUT_OPEN_TIMEOUT_MS);
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== CHECKOUT_ORIGIN) return;
    const action = (event.data as { action?: string } | null)?.action;
    if (action === 'widget_booted') clearTimeout(timer);
    else if (action === 'widget_boot_failed') giveUp(notOpened());
  };
  window.addEventListener('message', onMessage);

  let instance: any;
  try {
    instance = new ZPayments({
      account_id: session.account_id,
      domain: 'IN',
      otherOptions: { api_key: session.api_key, is_test_mode: true },
    });
    const method = widgetMethodFor(preferredMethod);
    await Promise.race([
      instance.requestPaymentMethod({
        amount: session.amount,
        currency_code: session.currency,
        currency_symbol: '₹',
        payments_session_id: session.payments_session_id,
        description: session.description,
        reference_number: session.reference_number,
        ...(method ? { payment_method: method } : {}),
        address: { name: customer.name || '', phone: customer.phone || '' },
      }),
      stalled,
    ]);
    return 'done';
  } catch (err: any) {
    if (err instanceof PaymentRefusal) throw err;
    if (err?.code === 'widget_closed') return 'closed';
    if (!instance || err?.code === 'widget_failed_to_load' || err?.code === 'inadequate_params_to_load_widget') throw notOpened();
    return 'failed';
  } finally {
    clearTimeout(timer);
    window.removeEventListener('message', onMessage);
    try { await instance?.close(); } catch { /* already closed */ }
    // Takes Zoho's own backdrop and spinner off the page as well.
    try { instance?.destroy?.(); } catch { /* already gone */ }
  }
}
