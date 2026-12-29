/**
 * The three steps that move an indent along: approve, dispatch, receive.
 *
 * Each dialog loads the document fresh rather than trusting the register row,
 * so two people working the same indent cannot act on a stale view.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';
import { Loader2, AlertTriangle } from 'lucide-react';
import {
  approveTransfer, rejectTransfer, dispatchTransfer, receiveTransfer,
  loadTransferDetail, formatBaseQty, fromBaseQty, toBaseQty, isWeightUnit,
  type TransferDetail,
} from '@/hooks/useStockTransfers';

interface BaseProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  transferId: string | null;
  transferNumber?: string;
  onSuccess: () => void;
}

/** Shared loader: every dialog needs the lines before it can do anything. */
function useDetail(transferId: string | null, open: boolean) {
  const [detail, setDetail] = useState<TransferDetail | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!open || !transferId) { setDetail(null); return; }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const d = await loadTransferDetail(transferId);
        if (!cancelled) setDetail(d);
      } catch (e: any) {
        if (!cancelled) toast.error(e?.message || 'Could not load the indent');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, transferId]);
  return { detail, loading };
}

const unitLabel = (unit?: string | null) => (isWeightUnit(unit) ? 'KG' : unit || '');

/* ===================== Approve / reject ===================== */

export const ApproveTransferDialog = ({
  open, onOpenChange, transferId, transferNumber, onSuccess,
}: BaseProps) => {
  const { detail, loading } = useDetail(transferId, open);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!detail) { setQty({}); setNotes(''); setReason(''); return; }
    const next: Record<string, string> = {};
    for (const i of detail.items) {
      next[i.id] = String(fromBaseQty(i.approved_qty ?? i.requested_qty, i.unit));
    }
    setQty(next);
  }, [detail]);

  const run = async (mode: 'approve' | 'reject') => {
    if (!transferId) return;
    setBusy(true);
    try {
      if (mode === 'reject') {
        if (!reason.trim()) { toast.error('Give a reason for the rejection'); setBusy(false); return; }
        await rejectTransfer(transferId, reason.trim());
        toast.success(`${transferNumber ?? 'Indent'} rejected`);
      } else {
        const items = (detail?.items ?? []).map(i => ({
          item_id: i.id,
          approved_qty: toBaseQty(Number(qty[i.id] ?? 0), i.unit),
        }));
        await approveTransfer(transferId, items, notes.trim() || null);
        toast.success(`${transferNumber ?? 'Indent'} approved, ready to dispatch`);
      }
      onOpenChange(false);
      onSuccess();
    } catch (e: any) {
      toast.error(e?.message || 'Could not update the indent');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Approve {transferNumber}</DialogTitle>
          <DialogDescription>
            Approve the whole request or cut any line. A line approved at zero is not sent.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="py-8 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></div>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Requested</TableHead>
                  <TableHead className="w-[140px] text-right">Approve</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(detail?.items ?? []).map(i => (
                  <TableRow key={i.id}>
                    <TableCell>
                      <div className="font-medium">{i.product_name}</div>
                      {i.variant_name && (
                        <div className="text-xs text-muted-foreground">{i.variant_name}</div>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatBaseQty(i.requested_qty, i.unit)}
                    </TableCell>
                    <TableCell>
                      <div className="relative">
                        <Input
                          type="number" min="0" step="any"
                          value={qty[i.id] ?? ''}
                          onChange={e => setQty(q => ({ ...q, [i.id]: e.target.value }))}
                          className="text-right pr-9"
                        />
                        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                          {unitLabel(i.unit)}
                        </span>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            <div className="grid gap-3 sm:grid-cols-2 mt-2">
              <div className="space-y-1.5">
                <Label>Approval note</Label>
                <Textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Rejection reason</Label>
                <Textarea rows={2} value={reason} onChange={e => setReason(e.target.value)}
                          placeholder="Required only if you reject" />
              </div>
            </div>
          </>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Close</Button>
          <Button variant="destructive" onClick={() => run('reject')} disabled={busy || loading}>
            Reject
          </Button>
          <Button onClick={() => run('approve')} disabled={busy || loading}>
            {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Approve
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/* ===================== Dispatch ===================== */

export const DispatchTransferDialog = ({
  open, onOpenChange, transferId, transferNumber, onSuccess,
}: BaseProps) => {
  const { detail, loading } = useDetail(transferId, open);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [reference, setReference] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [transporter, setTransporter] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!detail) { setPicked({}); setReference(''); setVehicle(''); setTransporter(''); setNotes(''); return; }
    const next: Record<string, string> = {};
    for (const i of detail.items) {
      next[i.id] = String(fromBaseQty(i.approved_qty ?? i.requested_qty, i.unit));
    }
    setPicked(next);
  }, [detail]);

  const run = async () => {
    if (!transferId) return;
    setBusy(true);
    try {
      const items = (detail?.items ?? []).map(i => ({
        item_id: i.id,
        dispatched_qty: toBaseQty(Number(picked[i.id] ?? 0), i.unit),
        batch_number: i.batch_number,
        expiry_date: i.expiry_date,
      }));
      const res = await dispatchTransfer({
        transferId, items,
        dispatchReference: reference.trim() || null,
        vehicleNumber: vehicle.trim() || null,
        transporterName: transporter.trim() || null,
        notes: notes.trim() || null,
      });
      toast.success(`${transferNumber} dispatched - ${res.lines} line(s) now in transit`);
      onOpenChange(false);
      onSuccess();
    } catch (e: any) {
      toast.error(e?.message || 'Could not dispatch');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Dispatch {transferNumber}</DialogTitle>
          <DialogDescription>
            Record what was actually picked. This takes the stock out of the sending
            warehouse and puts it in transit - it does not reach the receiving warehouse
            until someone records the receipt.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="py-8 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></div>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Approved</TableHead>
                  <TableHead className="w-[140px] text-right">Picked</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(detail?.items ?? []).map(i => (
                  <TableRow key={i.id}>
                    <TableCell>
                      <div className="font-medium">{i.product_name}</div>
                      {i.batch_number && (
                        <div className="text-xs text-muted-foreground">Batch {i.batch_number}</div>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatBaseQty(i.approved_qty ?? i.requested_qty, i.unit)}
                    </TableCell>
                    <TableCell>
                      <div className="relative">
                        <Input type="number" min="0" step="any"
                               value={picked[i.id] ?? ''}
                               onChange={e => setPicked(p => ({ ...p, [i.id]: e.target.value }))}
                               className="text-right pr-9" />
                        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                          {unitLabel(i.unit)}
                        </span>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            <div className="grid gap-3 sm:grid-cols-3 mt-2">
              <div className="space-y-1.5">
                <Label>Dispatch reference</Label>
                <Input value={reference} onChange={e => setReference(e.target.value)}
                       placeholder="DC / LR number" />
              </div>
              <div className="space-y-1.5">
                <Label>Vehicle number</Label>
                <Input value={vehicle} onChange={e => setVehicle(e.target.value)}
                       placeholder="Optional" />
              </div>
              <div className="space-y-1.5">
                <Label>Transporter</Label>
                <Input value={transporter} onChange={e => setTransporter(e.target.value)}
                       placeholder="Optional" />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
            </div>
          </>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button onClick={run} disabled={busy || loading}>
            {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Dispatch
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/* ===================== Receive ===================== */

export const ReceiveTransferDialog = ({
  open, onOpenChange, transferId, transferNumber, onSuccess,
}: BaseProps) => {
  const { detail, loading } = useDetail(transferId, open);
  const [recd, setRecd] = useState<Record<string, string>>({});
  const [dmg, setDmg] = useState<Record<string, string>>({});
  const [short, setShort] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  // One key per open of the dialog: a double-click on Confirm cannot post twice.
  const [idemKey, setIdemKey] = useState('');

  useEffect(() => {
    if (!detail) { setRecd({}); setDmg({}); setShort({}); setNotes(''); return; }
    const r: Record<string, string> = {};
    for (const i of detail.items) {
      const openQty = i.dispatched_qty - i.received_qty - i.damaged_qty - i.shortage_qty;
      r[i.id] = String(fromBaseQty(openQty, i.unit));
    }
    setRecd(r); setDmg({}); setShort({});
    setIdemKey(`${transferId}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  }, [detail, transferId]);

  const openQtyOf = (i: any) =>
    i.dispatched_qty - i.received_qty - i.damaged_qty - i.shortage_qty;

  const rowIssue = (i: any): string | null => {
    const total =
      toBaseQty(Number(recd[i.id] || 0), i.unit) +
      toBaseQty(Number(dmg[i.id] || 0), i.unit) +
      toBaseQty(Number(short[i.id] || 0), i.unit);
    if (total > openQtyOf(i)) {
      return `Over by ${formatBaseQty(total - openQtyOf(i), i.unit)}`;
    }
    return null;
  };

  const issues = (detail?.items ?? []).some(i => rowIssue(i) !== null);

  const totals = useMemo(() => {
    let good = 0, damaged = 0, shortage = 0, dispatched = 0;
    for (const i of detail?.items ?? []) {
      good += toBaseQty(Number(recd[i.id] || 0), i.unit);
      damaged += toBaseQty(Number(dmg[i.id] || 0), i.unit);
      shortage += toBaseQty(Number(short[i.id] || 0), i.unit);
      dispatched += openQtyOf(i);
    }
    return { good, damaged, shortage, dispatched };
  }, [detail, recd, dmg, short]);

  const run = async () => {
    if (!transferId) return;
    const items = (detail?.items ?? [])
      .map(i => ({
        item_id: i.id,
        received_qty: toBaseQty(Number(recd[i.id] || 0), i.unit),
        damaged_qty: toBaseQty(Number(dmg[i.id] || 0), i.unit),
        shortage_qty: toBaseQty(Number(short[i.id] || 0), i.unit),
        batch_number: i.batch_number,
        expiry_date: i.expiry_date,
      }))
      .filter(x => x.received_qty + x.damaged_qty + x.shortage_qty > 0);

    if (items.length === 0) { toast.error('Record what was received'); return; }

    setBusy(true);
    try {
      const res = await receiveTransfer({ transferId, items, notes: notes.trim() || null, idempotencyKey: idemKey });
      if (res.already_applied) {
        toast.info(`Already recorded as ${res.grn_number}`);
      } else {
        toast.success(
          `${res.grn_number} recorded` +
          (res.still_in_transit > 0 ? ` - ${res.still_in_transit} base units still in transit` : ' - transfer complete'),
        );
      }
      onOpenChange(false);
      onSuccess();
    } catch (e: any) {
      toast.error(e?.message || 'Could not record the receipt');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Receive {transferNumber}</DialogTitle>
          <DialogDescription>
            Count what physically arrived. Anything damaged in transit is taken into the
            damaged bucket; anything that never arrived is recorded as a shortage against
            this indent.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="py-8 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">In transit</TableHead>
                    <TableHead className="w-[110px] text-right">Good</TableHead>
                    <TableHead className="w-[110px] text-right">Damaged</TableHead>
                    <TableHead className="w-[110px] text-right">Short</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(detail?.items ?? []).map(i => {
                    const issue = rowIssue(i);
                    const cell = (
                      state: Record<string, string>,
                      set: (f: (s: Record<string, string>) => Record<string, string>) => void,
                    ) => (
                      <Input type="number" min="0" step="any"
                             value={state[i.id] ?? ''}
                             onChange={e => set(s => ({ ...s, [i.id]: e.target.value }))}
                             className={`text-right ${issue ? 'border-destructive' : ''}`} />
                    );
                    return (
                      <TableRow key={i.id}>
                        <TableCell>
                          <div className="font-medium">{i.product_name}</div>
                          <div className="text-xs text-muted-foreground">
                            {unitLabel(i.unit)}
                            {i.batch_number ? ` · Batch ${i.batch_number}` : ''}
                          </div>
                          {issue && <div className="text-xs text-destructive mt-1">{issue}</div>}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatBaseQty(openQtyOf(i), i.unit)}
                        </TableCell>
                        <TableCell>{cell(recd, setRecd)}</TableCell>
                        <TableCell>{cell(dmg, setDmg)}</TableCell>
                        <TableCell>{cell(short, setShort)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            {(totals.damaged > 0 || totals.shortage > 0) && (
              <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 p-3 text-sm">
                <AlertTriangle className="h-4 w-4 mt-0.5 text-amber-600 shrink-0" />
                <p>
                  This receipt records a discrepancy. It will show in the Stock Transfer
                  Register against {transferNumber} with the reason you give below.
                </p>
              </div>
            )}

            <div className="space-y-1.5">
              <Label>Receipt notes {(totals.damaged > 0 || totals.shortage > 0) && '(explain the difference)'}</Label>
              <Textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
            </div>
          </>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button onClick={run} disabled={busy || loading || issues}>
            {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Confirm receipt
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
