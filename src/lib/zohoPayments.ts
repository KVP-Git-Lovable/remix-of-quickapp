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
let widgetLoading: Promise<void> | null = null;

function loadWidget(): Promise<void> {
  if ((window as any).ZPayments) return Promise.resolve();
  if (!widgetLoading) {
    widgetLoading = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = WIDGET_SRC;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        widgetLoading = null;
        script.remove();
        reject(new PaymentRefusal('widget_unavailable', 'The payment window could not be opened. Please try again.'));
      };
      document.head.appendChild(script);
    });
  }
  return widgetLoading;
}

/**
 * Opens Zoho's checkout window for a session and resolves when it is done.
 * The return value is only a hint for the server check that follows.
 */
export async function openCheckout(
  session: PaymentSession,
  customer: { name?: string; phone?: string },
  preferredMethod?: string | null,
): Promise<'done' | 'closed' | 'failed'> {
  await loadWidget();
  const ZPayments = (window as any).ZPayments;
  const instance = new ZPayments({
    account_id: session.account_id,
    domain: 'IN',
    otherOptions: { api_key: session.api_key, is_test_mode: true },
  });
  try {
    const method = widgetMethodFor(preferredMethod);
    await instance.requestPaymentMethod({
      amount: session.amount,
      currency_code: session.currency,
      currency_symbol: '₹',
      payments_session_id: session.payments_session_id,
      description: session.description,
      reference_number: session.reference_number,
      ...(method ? { payment_method: method } : {}),
      address: { name: customer.name || '', phone: customer.phone || '' },
    });
    return 'done';
  } catch (err: any) {
    return err?.code === 'widget_closed' ? 'closed' : 'failed';
  } finally {
    try { await instance.close(); } catch { /* already closed */ }
  }
}

/** What the administrator-only connection check (`zoho-payment-selfcheck`) answers. */
export interface ConnectionCheckResult {
  secrets: Record<string, boolean>;
  api_root: string;
  sign_in: { ok: boolean; http_status: number; error: string | null; scopes: string[]; scopes_as_required: boolean } | null;
  api: {
    account_id_is_digits: boolean;
    own_account: { http_status: number; zoho_code: number | null; zoho_message: string; payments_listed: number | null };
    other_account: { http_status: number; zoho_code: number | null; zoho_message: string };
  } | null;
}
export interface ConnectionCheckRow { label: string; pass: boolean | null; detail: string }

/** The check's answer as PASS / FAIL rows; `null` means it could not be tried. */
export function connectionCheckRows(r: ConnectionCheckResult): ConnectionCheckRow[] {
  const missing = Object.entries(r.secrets).filter(([, set]) => !set).map(([name]) => name);
  const zoho = (a: { http_status: number; zoho_code: number | null; zoho_message: string }) =>
    `Zoho answered ${a.http_status}${a.zoho_message ? `: ${a.zoho_message}` : ''}`;
  const reached = !!r.api && r.api.own_account.http_status === 200 && r.api.own_account.zoho_code === 0;
  return [
    {
      label: 'All six credentials are available', pass: missing.length === 0,
      detail: missing.length === 0 ? 'Values stay hidden.' : `Missing: ${missing.join(', ')}`,
    },
    {
      label: 'Sign-in to Zoho with the saved client and refresh token', pass: r.sign_in ? r.sign_in.ok : null,
      detail: !r.sign_in ? 'Not tried.' : r.sign_in.ok ? 'Zoho issued an access token.' : `Zoho refused: ${r.sign_in.error} (${r.sign_in.http_status})`,
    },
    {
      label: 'The token has exactly the Sandbox permissions', pass: r.sign_in?.ok ? r.sign_in.scopes_as_required : null,
      detail: r.sign_in?.ok ? (r.sign_in.scopes.join(', ') || 'Zoho did not name any.') : 'Not tried.',
    },
    {
      label: 'A signed-in request reaches Zoho Payments Sandbox',
      pass: r.api ? reached && r.api_root.startsWith('https://paymentssandbox.zoho.in/') : null,
      detail: r.api ? `${r.api_root} — ${zoho(r.api.own_account)}` : 'Not tried.',
    },
    {
      label: 'The Account ID belongs to this sign-in',
      pass: r.api ? reached && r.api.account_id_is_digits && r.api.other_account.http_status !== 200 : null,
      detail: !r.api ? 'Not tried.'
        : reached ? `Accepted for the saved account; another account was refused (${r.api.other_account.http_status}).`
        : zoho(r.api.own_account),
    },
  ];
}
