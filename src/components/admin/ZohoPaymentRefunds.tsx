import { useState } from 'react';
import { format } from 'date-fns';
import { Loader2, RefreshCw, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatCurrency } from '@/lib/money';
import {
  REFUND_REASON_LABEL, REFUND_STATUS_LABEL, RefundRefusal, checkRefund, refundAmountError, refundSummary, requestRefund,
  type PaymentRefund, type RefundReason,
} from '@/lib/zohoRefunds';

export interface RefundablePayment {
  id: string;
  amount: number;
  currency: string;
  reference_number: string;
  retailerName: string;
}

const TONE: Record<PaymentRefund['status'], string> = {
  succeeded: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  pending: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  requested: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  failed: 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300',
  rejected: 'bg-muted text-muted-foreground',
};

/** The refunds of one test payment, newest first, under its line in the payment list. */
export function RefundHistory({ refunds, onChanged }: { refunds: PaymentRefund[]; onChanged: () => void }) {
  const [checking, setChecking] = useState<string | null>(null);
  if (refunds.length === 0) return null;

  const check = async (refund: PaymentRefund) => {
    setChecking(refund.id);
    try {
      const answer = await checkRefund(refund.id);
      toast(answer.asked ? `Zoho says: ${REFUND_STATUS_LABEL[answer.refund.status].toLowerCase()}.` : 'Zoho has not answered about this refund yet.');
      onChanged();
    } catch (err) {
      toast.error(err instanceof RefundRefusal ? err.message : 'Zoho could not be asked. Please try again.');
    } finally {
      setChecking(null);
    }
  };

  return (
    <ul className="mt-1.5 space-y-1 border-l-2 border-border/60 pl-2.5" aria-label="Refunds of this payment">
      {refunds.map((r) => (
        <li key={r.id} className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs">
              Refund {formatCurrency(Number(r.amount), r.currency)}
              <span className="text-muted-foreground"> · {format(new Date(r.created_at), 'd MMM yyyy, h:mm a')} · {r.reference_number}</span>
            </p>
            {(r.failure_reason || r.note || r.source === 'zoho') && (
              <p className="text-[11px] text-muted-foreground">
                {r.failure_reason ?? (r.source === 'zoho' ? 'Made in Zoho, not from QuickApp.' : r.note)}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {(r.status === 'pending' || r.status === 'requested') && r.zoho_refund_id && (
              <Button
                variant="ghost" size="icon" className="h-6 w-6" aria-label={`Ask Zoho about refund ${r.reference_number}`}
                disabled={checking === r.id} onClick={() => check(r)}
              >
                {checking === r.id ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              </Button>
            )}
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${TONE[r.status]}`}>{REFUND_STATUS_LABEL[r.status]}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** "Refund" on a confirmed test payment, with the window that sends the request to Zoho's Sandbox. */
export function RefundPayment({ payment, refunds, onChanged }: { payment: RefundablePayment; refunds: PaymentRefund[]; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState<RefundReason>('requested_by_customer');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  // One key per opened window: a second tap or a retry of the same window never makes a second refund.
  const [requestKey, setRequestKey] = useState('');

  const summary = refundSummary(payment.amount, refunds);
  const waiting = refunds.some((r) => r.status === 'requested' || r.status === 'pending');
  const error = refundAmountError(amount, summary.refundable);
  const toRefund = amount.trim() === '' ? summary.refundable : Number(amount);

  const start = () => {
    setAmount(''); setNote(''); setReason('requested_by_customer');
    setRequestKey(crypto.randomUUID());
    setOpen(true);
  };

  const send = async () => {
    if (error || sending) return;
    setSending(true);
    try {
      const answer = await requestRefund({
        attemptId: payment.id, reason, note, requestKey,
        ...(amount.trim() === '' ? {} : { amount: Number(amount) }),
      });
      const sum = formatCurrency(Number(answer.refund.amount), payment.currency);
      if (answer.refund.status === 'succeeded') toast.success(`Zoho confirmed the refund of ${sum}.`);
      else if (answer.refund.status === 'pending') toast(`Zoho accepted the refund of ${sum}. It counts once Zoho confirms it.`);
      else if (answer.refund.status === 'requested') toast(`Zoho did not answer. The refund of ${sum} is reserved and will not be sent again.`);
      else toast.error(answer.refund.message || 'Zoho did not make this refund.');
      setOpen(false);
    } catch (err) {
      toast.error(err instanceof RefundRefusal ? err.message : 'The refund could not be sent.');
    } finally {
      setSending(false);
      onChanged();
    }
  };

  if (summary.state === 'full') return <Badge variant="secondary">Refunded</Badge>;
  return (
    <>
      <Button
        variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={start}
        disabled={waiting || !(summary.refundable > 0)}
        title={waiting ? 'A refund of this payment is waiting for Zoho' : undefined}
      >
        <Undo2 size={12} /> Refund
      </Button>
      <Dialog open={open} onOpenChange={(next) => { if (!sending) setOpen(next); }}>
        <DialogContent className="max-h-[90vh] max-w-sm overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base">Refund test payment</DialogTitle>
            <DialogDescription>
              {payment.retailerName} · {payment.reference_number}. The request goes to Zoho's Sandbox: no real money moves, and
              the order, its invoice and collections are not changed.
            </DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-2 gap-y-1 rounded-xl bg-muted/50 p-3 text-xs">
            <dt className="text-muted-foreground">Paid</dt>
            <dd className="text-right font-medium">{formatCurrency(payment.amount, payment.currency)}</dd>
            <dt className="text-muted-foreground">Already refunded</dt>
            <dd className="text-right font-medium">{formatCurrency(summary.refunded, payment.currency)}</dd>
            <dt className="text-muted-foreground">Can still be refunded</dt>
            <dd className="text-right font-semibold">{formatCurrency(summary.refundable, payment.currency)}</dd>
          </dl>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="refund-amount" className="text-xs">Refund amount</Label>
              <Input
                id="refund-amount" type="number" inputMode="decimal" min="0" step="0.01" className="h-9"
                value={amount} onChange={(e) => setAmount(e.target.value)}
                placeholder={`Full refund: ${summary.refundable.toFixed(2)}`}
                aria-invalid={!!error} aria-describedby="refund-amount-help"
              />
              <p id="refund-amount-help" className={`text-[11px] ${error ? 'text-rose-700 dark:text-rose-300' : 'text-muted-foreground'}`}>
                {error ?? 'Leave empty to refund everything that is left of this payment.'}
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="refund-reason" className="text-xs">Reason</Label>
              <select
                id="refund-reason" value={reason} onChange={(e) => setReason(e.target.value as RefundReason)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              >
                {(Object.keys(REFUND_REASON_LABEL) as RefundReason[]).map((r) => (
                  <option key={r} value={r}>{REFUND_REASON_LABEL[r]}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="refund-note" className="text-xs">Note (optional)</Label>
              <Input id="refund-note" className="h-9" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" className="h-9" disabled={sending} onClick={() => setOpen(false)}>Cancel</Button>
            <Button className="h-9 gap-1.5" disabled={!!error || sending} onClick={send}>
              {sending && <Loader2 size={14} className="animate-spin" />}
              Refund {formatCurrency(error ? 0 : toRefund, payment.currency)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
