/**
 * Pay Now in the retailer portal (Zoho Payments, Sandbox).
 *
 * The browser only asks the server to start a payment and to say what
 * happened to it. The amount is priced on the server, the result comes from
 * Zoho through the server, and what Zoho's window reports here is never
 * taken as proof. No Zoho credential is kept in this code.
 */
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
}

export interface PaymentAccess { enabled: boolean; payments: OnlinePayment[] }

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
}

export interface Who { retailerId: string; phone: string }

/** Only a server-verified checkout for this unchanged cart can unlock Place Order. */
export function paymentAllowsOrder(result: PaymentResult | null, paidCart: string | null, currentCart: string, total: number): boolean {
  return result?.status === 'succeeded' && paidCart === currentCart &&
    Number.isFinite(total) && Math.abs(Number(result.amount) - total) < 0.011;
}

export class PaymentRefusal extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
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
    throw new PaymentRefusal(data?.code || 'failed', data?.message || 'Something went wrong. Please try again.');
  }
  return data as T;
}

export const fetchPaymentAccess = (who: Who) =>
  call<PaymentAccess>('zoho-payment-history', { retailer_id: who.retailerId, phone: who.phone });

export const startPayment = (who: Who, expectedTotal: number) =>
  call<PaymentSession>('zoho-payment-create-session', {
    retailer_id: who.retailerId, phone: who.phone, expected_total: expectedTotal,
  });

export const checkPayment = (who: Who, attemptId: string, clientOutcome?: 'closed' | 'failed') =>
  call<PaymentResult>('zoho-payment-verify', {
    retailer_id: who.retailerId, phone: who.phone, attempt_id: attemptId,
    ...(clientOutcome ? { client_outcome: clientOutcome } : {}),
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
