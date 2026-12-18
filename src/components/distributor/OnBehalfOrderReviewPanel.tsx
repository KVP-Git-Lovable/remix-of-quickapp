import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { CheckCircle2, AlertCircle, History, UserCheck, Info } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';

/**
 * Review and audit for an order a coordinator placed on a distributor's behalf.
 *
 * Reviewing is NOT dispatch approval: review_status is a separate column and the
 * order moves through the normal submitted-order workflow either way. The
 * distributor cannot edit such an order — the database blocks it — so a
 * disagreement is raised here instead, with a reason, and it is recorded.
 */

export type ReviewStatus = 'pending' | 'reviewed' | 'disputed' | null;

interface LogRow {
  id: string;
  event: string;
  actor_side: string;
  actor_name: string | null;
  note: string | null;
  order_status: string | null;
  created_at: string;
}

const EVENT_LABEL: Record<string, string> = {
  created_on_behalf: 'Entered on a visit',
  reviewed: 'Marked reviewed',
  disputed: 'Disputed',
  modification_requested: 'Change requested',
  reopened: 'Reopened',
  order_changed: 'Order changed',
};

export const reviewChip = (status: ReviewStatus) => {
  if (status === 'reviewed') return { label: 'Reviewed', variant: 'default' as const };
  if (status === 'disputed') return { label: 'Disputed', variant: 'destructive' as const };
  if (status === 'pending') return { label: 'Pending review', variant: 'secondary' as const };
  return null;
};

const fmt = (ts: string) =>
  new Date(ts).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
  });

export function OnBehalfOrderReviewPanel({
  orderId, reviewStatus, placedByName, viewerSide, onChanged,
}: {
  orderId: string;
  reviewStatus: ReviewStatus;
  placedByName?: string | null;
  /** 'distributor' may review and dispute; 'staff' may only mark reviewed. */
  viewerSide: 'distributor' | 'staff';
  onChanged?: () => void;
}) {
  const [log, setLog] = useState<LogRow[]>([]);
  const [status, setStatus] = useState<ReviewStatus>(reviewStatus);
  const [busy, setBusy] = useState(false);
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [note, setNote] = useState('');

  const loadLog = useCallback(async () => {
    const { data } = await (supabase as any)
      .from('primary_order_review_log')
      .select('id, event, actor_side, actor_name, note, order_status, created_at')
      .eq('order_id', orderId)
      .order('created_at', { ascending: false });
    setLog(data ?? []);
  }, [orderId]);

  useEffect(() => { loadLog(); }, [loadLog]);
  useEffect(() => { setStatus(reviewStatus); }, [reviewStatus]);

  const act = async (action: string, reason?: string) => {
    setBusy(true);
    try {
      const { data, error } = await (supabase as any).rpc('review_primary_order_on_behalf', {
        p_order_id: orderId,
        p_action: action,
        p_note: reason ?? null,
        p_requested_changes: null,
      });
      if (error) throw new Error(error.message || 'That could not be recorded.');
      setStatus((data?.review_status ?? null) as ReviewStatus);
      toast.success(
        action === 'reviewed' ? 'Marked as reviewed' : 'Recorded — the coordinator will see it',
        { description: 'The order itself is unchanged and still follows the normal workflow.' },
      );
      setDisputeOpen(false);
      setNote('');
      await loadLog();
      onChanged?.();
    } catch (e: any) {
      toast.error(e?.message ?? 'That could not be recorded.', { duration: 8000 });
    } finally {
      setBusy(false);
    }
  };

  const chip = reviewChip(status);

  return (
    <Card className="border-primary/20">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
          <UserCheck className="h-4 w-4" />
          Placed on your behalf
          {chip && <Badge variant={chip.variant} className="text-xs">{chip.label}</Badge>}
        </CardTitle>
        {placedByName && (
          <p className="text-xs text-muted-foreground">Entered by {placedByName} on a visit.</p>
        )}
      </CardHeader>

      <CardContent className="space-y-4">
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Marking this reviewed is not an approval to dispatch — the order follows the
          normal workflow regardless. If something is wrong, raise it here rather than
          editing the order.
        </p>

        <div className="flex flex-wrap gap-2">
          {status !== 'reviewed' && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act('reviewed')}>
              <CheckCircle2 className="mr-1.5 h-4 w-4" />
              Mark reviewed
            </Button>
          )}
          {viewerSide === 'distributor' && (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setDisputeOpen(true)}
              >
                <AlertCircle className="mr-1.5 h-4 w-4" />
                Dispute
              </Button>
              {status === 'disputed' && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => act('reopened')}>
                  Withdraw the dispute
                </Button>
              )}
            </>
          )}
        </div>

        {log.length > 0 && (
          <div>
            <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <History className="h-3.5 w-3.5" />
              History
            </p>
            <ol className="space-y-2 border-l pl-3">
              {log.map((r) => (
                <li key={r.id} className="text-xs">
                  <span className="font-medium">{EVENT_LABEL[r.event] ?? r.event}</span>
                  <span className="text-muted-foreground">
                    {' · '}{r.actor_name ?? 'User'}
                    {r.actor_side === 'distributor' ? ' (distributor)' : r.actor_side === 'coordinator' ? ' (coordinator)' : ''}
                    {' · '}{fmt(r.created_at)}
                  </span>
                  {r.note && <p className="mt-0.5 text-muted-foreground">“{r.note}”</p>}
                </li>
              ))}
            </ol>
          </div>
        )}
      </CardContent>

      <Dialog open={disputeOpen} onOpenChange={(o) => { if (!busy) setDisputeOpen(o); }}>
        <DialogContent className="max-w-[95vw] sm:max-w-md">
          <DialogHeader>
            <DialogTitle>What is wrong with this order?</DialogTitle>
            <DialogDescription>
              The order is not changed by this. The coordinator sees your reason and can
              correct it.
            </DialogDescription>
          </DialogHeader>
          <div>
            <Label className="text-xs">Reason</Label>
            <Textarea
              className="mt-1"
              rows={4}
              placeholder="e.g. quantity on VAYU 50G should be 6, not 10"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDisputeOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              disabled={busy || !note.trim()}
              onClick={() => act('modification_requested', note.trim())}
            >
              {busy ? 'Recording…' : 'Raise it'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
