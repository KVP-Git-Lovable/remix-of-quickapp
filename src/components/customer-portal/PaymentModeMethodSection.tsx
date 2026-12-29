import { useId, type ReactNode } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { formatCurrency } from '@/lib/money';
import {
  PORTAL_PAYMENT_METHODS,
  PORTAL_PAYMENT_MODES,
  partialAmountError,
  payableAmount,
  remainingBalance,
  type PortalPaymentSelection,
} from '@/lib/portalPaymentSelection';

interface PaymentModeMethodSectionProps {
  selection: PortalPaymentSelection;
  onChange: (patch: Partial<PortalPaymentSelection>) => void;
  /** What can still be paid: the cart total or an order's balance, less the payments the server confirmed. */
  outstanding: number;
  /** Payments the server confirmed for this cart so far; shown with the balance when above zero. */
  paid?: number;
  currency?: string;
  /** The existing Zoho Sandbox Pay Now control, shown only for UPI. */
  action?: ReactNode;
  disabled?: boolean;
  className?: string;
}

/** One payment mode/method interface for the catalogue, cart and My Orders. */
export default function PaymentModeMethodSection({
  selection, onChange, outstanding, paid = 0, currency = 'INR', action, disabled = false, className,
}: PaymentModeMethodSectionProps) {
  const id = useId().replace(/:/g, '');
  const amount = payableAmount(selection, outstanding);
  const remaining = remainingBalance(selection, outstanding);
  const partialError = selection.mode === 'partial' && selection.partialAmount
    ? partialAmountError(selection.partialAmount, outstanding)
    : null;
  const money = (value: number) => formatCurrency(value, currency);

  return (
    <section aria-label="Payment selection" className={cn('rounded-2xl border border-border/70 bg-card p-3 shadow-card sm:p-4', className)}>
      <h2 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Payment Mode</h2>
      <div role="radiogroup" aria-label="Payment Mode" className="mt-2 grid grid-cols-3 gap-2">
        {PORTAL_PAYMENT_MODES.map((mode) => {
          const selected = selection.mode === mode.id;
          return (
            <button
              key={mode.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange({ mode: mode.id })}
              className={cn(
                'h-10 rounded-lg border px-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm',
                selected
                  ? 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/30 dark:text-sky-300'
                  : 'border-border/80 bg-card text-foreground hover:border-primary/30 hover:bg-accent/50',
                disabled && 'cursor-not-allowed opacity-60',
              )}
            >
              {mode.label}
            </button>
          );
        })}
      </div>

      {selection.mode === 'partial' && (
        <div className="mt-3 rounded-lg border border-border/70 bg-muted/30 p-2.5">
          <Label htmlFor={`${id}-partial-amount`} className="text-xs">Amount to pay</Label>
          <div className="relative mt-1.5">
            <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">₹</span>
            <Input
              id={`${id}-partial-amount`}
              type="number"
              inputMode="decimal"
              min="0.01"
              max={outstanding}
              step="0.01"
              placeholder="Enter amount"
              value={selection.partialAmount}
              disabled={disabled}
              aria-invalid={!!partialError}
              onChange={(event) => onChange({ partialAmount: event.target.value })}
              className="h-9 pl-7 text-sm"
            />
          </div>
          {partialError && <p className="mt-1 text-[11px] text-destructive">{partialError}</p>}
          <div className="mt-2 flex items-center justify-between border-t border-border/60 pt-2 text-xs">
            <span className="text-muted-foreground">{paid > 0 ? `Paid so far ${money(paid)} · Remaining balance` : 'Remaining balance'}</span>
            <span className="font-semibold text-foreground">{money(remaining)}</span>
          </div>
        </div>
      )}

      {paid > 0 && selection.mode !== 'partial' && (
        <div className="mt-3 flex items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-2.5 py-2 text-xs">
          <span className="text-muted-foreground">Paid so far {money(paid)} · Remaining balance</span>
          <span className="font-semibold text-foreground">{money(outstanding)}</span>
        </div>
      )}

      <div className="mt-4 border-t border-border/60 pt-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Payment Method</h2>
          {selection.mode !== 'credit' && selection.method === 'upi' && action}
        </div>
        <div role="radiogroup" aria-label="Payment Method" className="mt-2 grid grid-cols-4 gap-1.5">
          {PORTAL_PAYMENT_METHODS.map((method) => {
            const inputId = `${id}-method-${method.id}`;
            return (
              <label key={method.id} htmlFor={inputId} className={cn('flex min-w-0 cursor-pointer items-center gap-1.5 text-xs text-foreground sm:text-sm', (disabled || selection.mode === 'credit') && 'cursor-not-allowed opacity-50')}>
                <input
                  id={inputId}
                  type="radio"
                  name={`${id}-payment-method`}
                  value={method.id}
                  checked={selection.method === method.id}
                  disabled={disabled || selection.mode === 'credit'}
                  onChange={() => onChange({ method: method.id })}
                  className="h-3.5 w-3.5 shrink-0 accent-primary"
                />
                <span className="truncate">{method.label}</span>
              </label>
            );
          })}
        </div>

        {selection.mode === 'credit' ? (
          <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
            Full Credit places the order unpaid. No online payment is started.
          </p>
        ) : selection.method && selection.method !== 'upi' ? (
          <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
            Choice only: your sales team will collect {money(amount)} by {PORTAL_PAYMENT_METHODS.find((m) => m.id === selection.method)?.label}. No payment is recorded here.
          </p>
        ) : selection.method === 'upi' ? (
          <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
            Pay Now opens Zoho's Sandbox checkout for {money(amount)}. The server confirms the result; this never marks the order as paid.
          </p>
        ) : (
          <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
            Choose UPI to pay online, or Cash, Cheque or NEFT for staff collection.
          </p>
        )}
      </div>
    </section>
  );
}
