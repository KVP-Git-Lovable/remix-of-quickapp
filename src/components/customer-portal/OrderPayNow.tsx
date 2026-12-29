import { useCallback, useState, type MouseEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Loader2, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatCurrency } from '@/lib/money';
import { usePortalPaymentSelection } from '@/hooks/usePortalPaymentSelection';
import { payableAmount, paymentSelectionError } from '@/lib/portalPaymentSelection';
import PaymentModeMethodSection from './PaymentModeMethodSection';
import {
  PaymentRefusal, STATUS_LABEL, checkPayment, openCheckout, startOrderPayment,
  type OnlinePaymentStatus, type OrderPayment, type PaymentResult,
} from '@/lib/zohoPayments';

interface Retailer { id: string; name: string; phone: string }

interface OrderPayNowProps {
  retailer: Retailer;
  orderId: string;
  /** What is still to pay: the order's pending amount less the test payments received; the server charges only when it counts the same. */
  amount: number;
  /** The full outstanding or a validated partial amount. Defaults to the full outstanding. */
  paymentAmount?: number;
  /** Only UPI opens Zoho; offline methods are staff-collection choices. */
  method?: string | null;
  /** Tells the orders apart for someone who cannot see the card. */
  orderLabel: string;
  /** Called once the server confirmed a payment, before the new balance is shown. */
  onPaid?: () => void;
  disabled?: boolean;
  className?: string;
}

/**
 * Pay Now on an order card in My Orders. Test payments only (Zoho Payments
 * Sandbox): the order, its payment status and its pending amount stay as they are.
 */
export function OrderPayNowButton({ retailer, orderId, amount, paymentAmount = amount, method = 'upi', orderLabel, onPaid, disabled, className }: OrderPayNowProps) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  const pay = useCallback(async (event: MouseEvent) => {
    // The card around the button opens the order; the button only pays.
    event.stopPropagation();
    if (busy || method !== 'upi') return;
    const who = { retailerId: retailer.id, phone: retailer.phone };
    setBusy(true);
    try {
      const chosenAmount = Math.round(paymentAmount * 100) / 100;
      const requested = Math.abs(chosenAmount - amount) < 0.001 ? undefined : chosenAmount;
      const session = await startOrderPayment(who, orderId, amount, requested);
      const outcome = await openCheckout(session, { name: retailer.name, phone: retailer.phone }, 'upi');
      // Whatever the window reported, only the server's check counts.
      let result: PaymentResult = await checkPayment(who, session.attempt_id, outcome === 'done' ? undefined : outcome);
      for (let i = 0; i < 3 && outcome === 'done' && result.status === 'pending'; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        result = await checkPayment(who, session.attempt_id);
      }
      const paid = formatCurrency(Number(result.amount), result.currency);
      if (result.status === 'succeeded') {
        onPaid?.();
        // The balance on the card comes from the server again, not from this screen.
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['zoho-payment-access', retailer.id] }),
          queryClient.invalidateQueries({ queryKey: ['customer-orders', retailer.id] }),
        ]);
        const counted = Number(result.remaining);
        const left = result.remaining !== undefined && Number.isFinite(counted)
          ? counted
          : Math.round((amount - Number(result.amount)) * 100) / 100;
        toast.success(left > 0.005
          ? `Test payment of ${paid} received. ${formatCurrency(left, result.currency)} is still to pay for this order.`
          : `Test payment of ${paid} received. This order is now paid in full by test payments.`);
      } else if (result.status === 'cancelled') {
        toast('Payment cancelled. Nothing was paid.');
      } else if (result.status === 'pending' && outcome !== 'done') {
        toast(result.reason || 'The payment was not completed. You can tap Pay Now to try again.');
      } else if (result.status === 'pending') {
        toast('We are still waiting for the payment result. It will show on this order in a moment.');
      } else {
        toast.error(result.reason || 'The payment did not go through. Nothing was paid.');
      }
    } catch (err) {
      const refusal = err instanceof PaymentRefusal ? err : null;
      if (['amount_changed', 'amount_too_large', 'already_paid', 'nothing_to_pay', 'order_cancelled'].includes(refusal?.code ?? '')) {
        queryClient.invalidateQueries({ queryKey: ['customer-orders', retailer.id] });
      }
      toast.error(refusal?.message || 'The payment could not be started. Please try again.');
    } finally {
      setBusy(false);
      queryClient.invalidateQueries({ queryKey: ['zoho-payment-access', retailer.id] });
    }
  }, [busy, retailer.id, retailer.phone, retailer.name, orderId, amount, paymentAmount, method, onPaid, queryClient]);

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn('h-7 gap-1 rounded-full border-primary/40 px-2.5 text-xs font-semibold text-primary', className)}
      onClick={pay}
      disabled={disabled || busy || method !== 'upi' || !(paymentAmount > 0)}
      aria-label={`Pay Now: ${formatCurrency(paymentAmount, 'INR')} for the order of ${orderLabel}`}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Wallet size={14} aria-hidden />}
      {busy ? 'Opening…' : 'Pay Now'}
    </Button>
  );
}

/** The same mode/method choice as the cart, scoped to one pending order. */
export function OrderPaymentSection({ retailer, orderId, amount, orderLabel, className }: Omit<OrderPayNowProps, 'paymentAmount' | 'method' | 'disabled' | 'onPaid'>) {
  const [expanded, setExpanded] = useState(false);
  const { selection, updateSelection, clearPartialAmount } = usePortalPaymentSelection(`${retailer.id}:${orderId}`);
  const chosenAmount = payableAmount(selection, amount);
  const error = paymentSelectionError(selection, amount);
  return (
    <div onClick={(event) => event.stopPropagation()} className={className}>
      {!expanded ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1 rounded-full border-primary/40 px-2.5 text-xs font-semibold text-primary"
          aria-label={`Pay Now: choose payment for the order of ${orderLabel}`}
          aria-expanded={false}
          onClick={() => setExpanded(true)}
        >
          <Wallet size={14} aria-hidden />
          Pay Now
        </Button>
      ) : (
        <PaymentModeMethodSection
        selection={selection}
        onChange={updateSelection}
        outstanding={amount}
        action={selection.method === 'upi' ? (
          <OrderPayNowButton
            retailer={retailer}
            orderId={orderId}
            amount={amount}
            paymentAmount={chosenAmount}
            method={selection.method}
            orderLabel={orderLabel}
            onPaid={clearPartialAmount}
            disabled={!!error}
          />
        ) : undefined}
        />
      )}
    </div>
  );
}

const NOTE_TONE: Record<OnlinePaymentStatus, string> = {
  succeeded: 'text-emerald-700 dark:text-emerald-400',
  failed: 'text-rose-700 dark:text-rose-300',
  cancelled: 'text-muted-foreground',
  expired: 'text-muted-foreground',
  pending: 'text-amber-800 dark:text-amber-300',
  created: 'text-amber-800 dark:text-amber-300',
};

const NOTE_TEXT: Record<OnlinePaymentStatus, string> = {
  ...STATUS_LABEL,
  succeeded: 'received',
};

/** The test payments made for an order, shown on its card: what was received and what is left, or the last attempt. */
export function OrderPaymentNote({ payment, className }: { payment: OrderPayment; className?: string }) {
  const paid = Number(payment.paid_total ?? (payment.status === 'succeeded' ? payment.amount : 0)) || 0;
  const refunded = Number(payment.refunded_total ?? 0) || 0;
  const refundedText = refunded > 0 ? ` · ${formatCurrency(refunded, payment.currency)} refunded` : '';
  if (paid > 0) {
    const remaining = Number(payment.remaining ?? 0) || 0;
    return (
      <p className={cn('flex items-center gap-1 text-[11px] font-medium', NOTE_TONE.succeeded, className)}>
        <FlaskConical size={11} className="shrink-0" aria-hidden />
        <span className="truncate">
          {remaining > 0
            ? `Test payments received · ${formatCurrency(paid, payment.currency)} · ${formatCurrency(remaining, payment.currency)} still to pay${refundedText}`
            : `Paid in full by test payments · ${formatCurrency(paid, payment.currency)}${refundedText}`}
        </span>
      </p>
    );
  }
  // Everything that was paid online was refunded: nothing counts as paid any more.
  if (refunded > 0) {
    return (
      <p className={cn('flex items-center gap-1 text-[11px] font-medium', NOTE_TONE.pending, className)}>
        <FlaskConical size={11} className="shrink-0" aria-hidden />
        <span className="truncate">Test payment refunded · {formatCurrency(refunded, payment.currency)}</span>
      </p>
    );
  }
  return (
    <p className={cn('flex items-center gap-1 text-[11px] font-medium', NOTE_TONE[payment.status], className)}>
      <FlaskConical size={11} className="shrink-0" aria-hidden />
      <span className="truncate">
        Test payment {NOTE_TEXT[payment.status].toLowerCase()}
        {` · ${formatCurrency(Number(payment.amount), payment.currency)} · ${payment.reference_number}`}
      </span>
    </p>
  );
}
