/**
 * Payment methods a retailer can prefer in the customer portal.
 *
 * This only records a preference on the device. No payment is taken here:
 * the payment itself will be handled by the Zoho Payments checkout once it
 * is connected, so nothing in this file talks to a gateway or holds a key.
 */
export type PaymentGroupId = 'upi' | 'card' | 'netbanking' | 'wallet';

export type PaymentOptionId =
  | 'upi'
  | 'google_pay'
  | 'phonepe'
  | 'paytm'
  | 'credit_card'
  | 'debit_card'
  | 'net_banking'
  | 'wallet';

export interface PaymentOption {
  id: PaymentOptionId;
  group: PaymentGroupId;
  label: string;
  hint: string;
}

export interface PaymentGroup {
  id: PaymentGroupId;
  title: string;
  description: string;
}

/**
 * Which kinds of payment the Zoho Payments account has switched on.
 * A kind set to false is not shown anywhere and cannot stay selected.
 */
export const ENABLED_PAYMENT_GROUPS: Record<PaymentGroupId, boolean> = {
  upi: true,
  card: true,
  netbanking: true,
  wallet: true,
};

export const PAYMENT_GROUPS: PaymentGroup[] = [
  { id: 'upi', title: 'UPI Payments', description: 'Pay instantly from any UPI app' },
  { id: 'card', title: 'Credit / Debit Cards', description: 'Visa, Mastercard and RuPay' },
  { id: 'netbanking', title: 'Net Banking', description: 'Pay from your bank account' },
  { id: 'wallet', title: 'Digital Wallets', description: 'Pay from a wallet balance' },
];

export const PAYMENT_OPTIONS: PaymentOption[] = [
  { id: 'upi', group: 'upi', label: 'UPI', hint: 'Any UPI app' },
  { id: 'google_pay', group: 'upi', label: 'Google Pay', hint: 'UPI' },
  { id: 'phonepe', group: 'upi', label: 'PhonePe', hint: 'UPI' },
  { id: 'paytm', group: 'upi', label: 'Paytm', hint: 'UPI' },
  { id: 'credit_card', group: 'card', label: 'Credit Card', hint: 'Pay on credit' },
  { id: 'debit_card', group: 'card', label: 'Debit Card', hint: 'Pay from bank' },
  { id: 'net_banking', group: 'netbanking', label: 'Net Banking', hint: 'Choose your bank at checkout' },
  { id: 'wallet', group: 'wallet', label: 'Wallets', hint: 'Choose your wallet at checkout' },
];

export function availableOptions(
  enabled: Record<PaymentGroupId, boolean> = ENABLED_PAYMENT_GROUPS,
): PaymentOption[] {
  return PAYMENT_OPTIONS.filter((option) => enabled[option.group]);
}

/** The remembered choice, or null when it is unknown or no longer offered. */
export function resolveSelection(
  stored: string | null | undefined,
  enabled: Record<PaymentGroupId, boolean> = ENABLED_PAYMENT_GROUPS,
): PaymentOptionId | null {
  if (!stored) return null;
  const match = availableOptions(enabled).find((option) => option.id === stored);
  return match ? match.id : null;
}

export function findOption(id: PaymentOptionId | null): PaymentOption | null {
  return PAYMENT_OPTIONS.find((option) => option.id === id) ?? null;
}

/** Show catalog payment choices only once a product has been selected. */
export function hasSelectedPaymentProduct(rows: ReadonlyArray<{ product?: { id: string } }>): boolean {
  return rows.some((row) => Boolean(row.product?.id));
}

const storageKey = (retailerId: string) => `customer_portal_payment_method:${retailerId}`;

export function loadPreferredPaymentMethod(retailerId: string): PaymentOptionId | null {
  try {
    return resolveSelection(localStorage.getItem(storageKey(retailerId)));
  } catch {
    return null;
  }
}

export function savePreferredPaymentMethod(retailerId: string, id: PaymentOptionId): void {
  try {
    localStorage.setItem(storageKey(retailerId), id);
  } catch {
    // The choice still holds for this screen when the device refuses storage.
  }
}
