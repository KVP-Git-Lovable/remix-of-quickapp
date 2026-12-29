/**
 * The retailer portal's payment mode and method choice.
 *
 * A choice is not a payment. Only UPI opens the Zoho Sandbox checkout;
 * Cash, Cheque and NEFT are collection choices for the sales team, and
 * Full Credit places the order without a payment.
 */
export type PortalPaymentMode = 'full' | 'partial' | 'credit';
export type PortalPaymentMethod = 'cash' | 'cheque' | 'upi' | 'neft';

export interface PortalPaymentSelection {
  mode: PortalPaymentMode;
  method: PortalPaymentMethod | null;
  partialAmount: string;
}

export const PORTAL_PAYMENT_MODES: ReadonlyArray<{ id: PortalPaymentMode; label: string }> = [
  { id: 'full', label: 'Full Payment' },
  { id: 'partial', label: 'Partial Payment' },
  { id: 'credit', label: 'Full Credit' },
];

export const PORTAL_PAYMENT_METHODS: ReadonlyArray<{ id: PortalPaymentMethod; label: string }> = [
  { id: 'cash', label: 'Cash' },
  { id: 'cheque', label: 'Cheque' },
  { id: 'upi', label: 'UPI' },
  { id: 'neft', label: 'NEFT' },
];

export const defaultPortalPaymentSelection = (): PortalPaymentSelection => ({
  mode: 'full', method: null, partialAmount: '',
});

export function normalizePortalPaymentSelection(
  value?: Partial<PortalPaymentSelection> | null,
): PortalPaymentSelection {
  const mode: PortalPaymentMode = PORTAL_PAYMENT_MODES.some((m) => m.id === value?.mode)
    ? value!.mode as PortalPaymentMode
    : 'full';
  const candidate = value?.method;
  const method = PORTAL_PAYMENT_METHODS.some((m) => m.id === candidate)
    ? candidate as PortalPaymentMethod
    : null;
  return {
    mode,
    method: mode === 'credit' ? null : method,
    partialAmount: mode === 'partial' && typeof value?.partialAmount === 'string' ? value.partialAmount : '',
  };
}

const storageKey = (scope: string) => `customer_portal_payment_selection:${scope}`;

/**
 * Only the mode and the method are remembered on the device. A partial amount
 * belongs to one cart or order as it is now, so it is never stored and an
 * amount stored by an earlier version is never read back: the field starts empty.
 */
export function loadPortalPaymentSelection(scope: string): PortalPaymentSelection {
  try {
    const raw = localStorage.getItem(storageKey(scope));
    if (!raw) return defaultPortalPaymentSelection();
    const stored = JSON.parse(raw);
    const selection = { ...normalizePortalPaymentSelection(stored), partialAmount: '' };
    // An amount left by an earlier version is taken off the device as well.
    if (stored && typeof stored === 'object' && 'partialAmount' in stored) savePortalPaymentSelection(scope, selection);
    return selection;
  } catch {
    return defaultPortalPaymentSelection();
  }
}

export function savePortalPaymentSelection(scope: string, selection: PortalPaymentSelection): void {
  try {
    const { mode, method } = normalizePortalPaymentSelection(selection);
    localStorage.setItem(storageKey(scope), JSON.stringify({ mode, method }));
  } catch {
    // The choice still holds for this screen when the device refuses storage.
  }
}

export const roundPaymentAmount = (value: number): number =>
  Math.round((Number(value) + Number.EPSILON) * 100) / 100;

/** What the chosen mode asks to pay now; Full Credit asks for nothing. */
export function payableAmount(selection: PortalPaymentSelection, outstanding: number): number {
  if (selection.mode === 'credit') return 0;
  if (selection.mode === 'full') return roundPaymentAmount(outstanding);
  const amount = Number(selection.partialAmount);
  return Number.isFinite(amount) ? roundPaymentAmount(amount) : 0;
}

/**
 * What is left of the outstanding balance after the chosen amount. An empty
 * or refused partial amount (zero, negative, above the balance) pays nothing,
 * so the whole balance remains.
 */
export function remainingBalance(selection: PortalPaymentSelection, outstanding: number): number {
  const owed = roundPaymentAmount(Math.max(0, outstanding));
  const paying = payableAmount(selection, outstanding);
  if (selection.mode === 'partial' && (!(paying > 0) || paying > owed)) return owed;
  return roundPaymentAmount(Math.max(0, owed - paying));
}

export function partialAmountError(partialAmount: string, outstanding: number): string | null {
  if (!partialAmount.trim()) return 'Enter the amount to pay.';
  const amount = Number(partialAmount);
  if (!Number.isFinite(amount) || amount <= 0) return 'Enter an amount greater than zero.';
  if (roundPaymentAmount(amount) > roundPaymentAmount(outstanding)) {
    return 'The amount cannot be more than the outstanding balance.';
  }
  return null;
}

/** A problem that must be fixed before Pay Now or Place Order can proceed. */
export function paymentSelectionError(selection: PortalPaymentSelection, outstanding: number): string | null {
  if (selection.mode === 'credit') return null;
  if (!(outstanding > 0)) return 'There is nothing to pay.';
  if (selection.mode === 'partial') {
    const error = partialAmountError(selection.partialAmount, outstanding);
    if (error) return error;
  }
  if (!selection.method) return 'Choose a payment method.';
  return null;
}

/**
 * What still stops Place Order in the cart. `paid` is what the server
 * confirmed for this cart so far. Online (UPI): Full Payment needs the whole
 * total paid, Partial Payment needs at least one confirmed payment, after
 * which the amount field is empty again and no longer asked for. Cash, Cheque
 * and NEFT are choices for staff collection and need no payment here.
 */
export function placeOrderError(selection: PortalPaymentSelection, total: number, paid: number): string | null {
  if (selection.mode === 'credit') return null;
  if (!(total > 0)) return 'There is nothing to pay.';
  if (!selection.method) return 'Choose a payment method.';
  const owed = roundPaymentAmount(total);
  const received = roundPaymentAmount(Math.max(0, paid));
  if (selection.method !== 'upi') {
    return selection.mode === 'partial' ? partialAmountError(selection.partialAmount, roundPaymentAmount(Math.max(0, owed - received))) : null;
  }
  if (selection.mode === 'full') return received > owed - 0.005 ? null : 'Pay first';
  return received > 0 ? null : 'Pay first';
}

/** Only UPI is paid online in the portal; the other methods are staff collection choices. */
export function requiresOnlinePayment(selection: PortalPaymentSelection): boolean {
  return selection.mode !== 'credit' && selection.method === 'upi';
}
