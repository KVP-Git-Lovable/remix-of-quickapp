import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { CheckCircle2, CircleAlert, Clock, FlaskConical, Loader2, Undo2, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { formatCurrency } from '@/lib/money';
import {
  METHOD_LABEL, PaymentRefusal, STATUS_LABEL, paymentStatusLabel, checkPayment, fetchPaymentAccess, openCheckout, startPayment,
  type OnlinePayment, type OnlinePaymentStatus, type PaymentResult,
} from '@/lib/zohoPayments';

interface Retailer { id: string; name: string; phone: string }

const accessKey = (retailerId: string) => ['zoho-payment-access', retailerId];

/** Whether Pay Now is offered to this retailer, and the retailer's online payments. */
export function useOnlinePayments(retailer: Retailer) {
  return useQuery({
    queryKey: accessKey(retailer.id),
    queryFn: () => fetchPaymentAccess({ retailerId: retailer.id, phone: retailer.phone }),
    enabled: !!retailer.id && !!retailer.phone,
    staleTime: 60_000,
    retry: false,
  });
}

const STATUS_TONE: Record<OnlinePaymentStatus, string> = {
  succeeded: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  failed: 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300',
  cancelled: 'bg-muted text-muted-foreground',
  expired: 'bg-muted text-muted-foreground',
  pending: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  created: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
};

interface PayNowProps {
  retailer: Retailer;
  /** The full total the retailer sees; the server charges only when it prices the cart the same. */
  total: number;
  /** Full total or the validated partial amount. Defaults to the full total. */
  amount?: number;
  /** Only UPI opens Zoho; the other methods are staff-collection choices. */
  method: string | null;
  disabled?: boolean;
  className?: string;
  onPriceChanged?: () => void;
  onVerified?: (result: PaymentResult) => void;
}

/** Pay Now beside payment selection. Test payments only: no order is created. */
export function PayNowButton({ retailer, total, amount = total, method, disabled, className, onPriceChanged, onVerified }: PayNowProps) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const who = { retailerId: retailer.id, phone: retailer.phone };

  const pay = useCallback(async () => {
    if (method !== 'upi') {
      toast('Choose UPI to pay online.');
      return;
    }
    setBusy(true);
    try {
      const fullTotal = Math.round(total * 100) / 100;
      const chosenAmount = Math.round(amount * 100) / 100;
      const requested = Math.abs(chosenAmount - fullTotal) < 0.001 ? undefined : chosenAmount;
      const session = await startPayment(who, fullTotal, requested);
      const outcome = await openCheckout(
        session, { name: retailer.name, phone: retailer.phone }, 'upi',
      );
      // Whatever the window reported, only the server's check counts.
      let result: PaymentResult = await checkPayment(who, session.attempt_id, outcome === 'done' ? undefined : outcome);
      for (let i = 0; i < 3 && outcome === 'done' && result.status === 'pending'; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        result = await checkPayment(who, session.attempt_id);
      }
      const paid = formatCurrency(Number(result.amount), result.currency);
      if (result.status === 'succeeded') {
        onVerified?.(result);
        toast.success(`Test payment of ${paid} received. No order was created.`);
      } else if (result.status === 'cancelled') {
        toast('Payment cancelled. Nothing was paid.');
      } else if (result.status === 'pending' && outcome !== 'done') {
        toast(result.reason || 'The payment was not completed. You can tap Pay Now to try again.');
      } else if (result.status === 'pending') {
        toast('We are still waiting for the payment result. Check "Online payments" below in a moment.');
      } else {
        toast.error(result.reason || 'The payment did not go through. Nothing was paid.');
      }
    } catch (err) {
      const refusal = err instanceof PaymentRefusal ? err : null;
      if (refusal?.code === 'price_changed') onPriceChanged?.();
      // The cart already has payments: the server's check of the last one
      // tells Place Order how much was received, nothing is paid twice.
      const earlier = typeof refusal?.details.attempt_id === 'string' ? refusal.details.attempt_id : null;
      if (earlier) {
        try {
          const result = await checkPayment(who, earlier);
          if (result.status === 'succeeded') onVerified?.(result);
        } catch { /* the refusal below is what the retailer needs to read */ }
      }
      if (refusal?.code === 'already_paid') toast(refusal.message);
      else toast.error(refusal?.message || 'The payment could not be started. Please try again.');
    } finally {
      setBusy(false);
      queryClient.invalidateQueries({ queryKey: accessKey(retailer.id) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retailer.id, retailer.phone, retailer.name, total, amount, method, onPriceChanged, onVerified, queryClient]);

  return (
    <Button
      type="button"
      variant="outline"
      className={cn('h-12 gap-1.5 border-primary/40 px-2 text-xs font-semibold text-primary', className)}
      onClick={pay}
      disabled={disabled || busy || method !== 'upi' || !(amount > 0)}
      title={method !== 'upi' ? 'Choose UPI to pay online' : undefined}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wallet size={16} />}
      {busy ? 'Opening payment…' : 'Pay Now'}
    </Button>
  );
}

export function TestPaymentNote({ className }: { className?: string }) {
  return (
    <p className={cn('flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground', className)}>
      <FlaskConical size={12} className="mt-0.5 shrink-0" aria-hidden />
      Pay Now is in test mode: no real money is taken and no order is placed. Use Place Order to order.
    </p>
  );
}

const StatusIcon = ({ status }: { status: OnlinePaymentStatus }) =>
  status === 'succeeded' ? <CheckCircle2 size={12} aria-hidden />
    : status === 'failed' ? <CircleAlert size={12} aria-hidden />
      : <Clock size={12} aria-hidden />;

/** The retailer's own online payments, newest first. */
export function OnlinePaymentHistory({ payments, className }: { payments: OnlinePayment[]; className?: string }) {
  if (payments.length === 0) return null;
  return (
    <section className={className} aria-label="Online payments">
      <h2 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-foreground">
        Online payments
        <span className="rounded-full bg-amber-100 px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
          Test
        </span>
      </h2>
      <Card className="divide-y divide-border/50">
        {payments.map((p) => (
          <div key={p.id} className="flex items-center justify-between gap-2 px-2.5 py-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">{formatCurrency(Number(p.amount), p.currency)}</p>
              <p className="truncate text-[10px] text-muted-foreground">
                {format(new Date(p.created_at), 'd MMM yyyy, h:mm a')}
                {p.payment_method ? ` · ${METHOD_LABEL[p.payment_method] ?? p.payment_method}` : ''}
                {` · ${p.reference_number}`}
              </p>
              {p.refund_state && (
                <p className="text-[10px] text-muted-foreground">
                  {formatCurrency(Number(p.refunded), p.currency)} refunded
                </p>
              )}
            </div>
            <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold', p.refund_state ? STATUS_TONE.pending : STATUS_TONE[p.status])}>
              {p.refund_state ? <Undo2 size={12} aria-hidden /> : <StatusIcon status={p.status} />}
              {paymentStatusLabel(p)}
            </span>
          </div>
        ))}
      </Card>
    </section>
  );
}
