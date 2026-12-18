/**
 * One movement, end to end: the document, its lines with dispatched vs received
 * vs difference, every GRN raised against it, and the full status trail.
 */
import { useEffect, useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';
import { Loader2, ArrowRight, Truck, PackageCheck, FileText, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { downloadIndentNote } from '@/utils/indentNoteGenerator';
import {
  loadTransferDetail, formatBaseQty,
  TRANSFER_STATUS_LABELS, TRANSFER_STATUS_CLASS,
  type TransferDetail, type TransferStatus,
} from '@/hooks/useStockTransfers';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  transferId: string | null;
}

const when = (ts?: string | null) =>
  ts ? new Date(ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '-';

const TransferDetailDialog = ({ open, onOpenChange, transferId }: Props) => {
  const [detail, setDetail] = useState<TransferDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [printing, setPrinting] = useState(false);

  const handleDownload = async () => {
    if (!detail) return;
    setPrinting(true);
    try {
      await downloadIndentNote(detail);
    } catch (e: any) {
      toast.error(e?.message || 'Could not build the indent note');
    } finally {
      setPrinting(false);
    }
  };

  useEffect(() => {
    if (!open || !transferId) { setDetail(null); return; }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const d = await loadTransferDetail(transferId);
        if (!cancelled) setDetail(d);
      } catch (e: any) {
        if (!cancelled) toast.error(e?.message || 'Could not load the movement');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, transferId]);

  const h = detail?.header;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-8">
            {h?.transfer_number ?? 'Movement'}
            {h?.status && (
              <Badge variant="secondary" className={TRANSFER_STATUS_CLASS[h.status as TransferStatus]}>
                {TRANSFER_STATUS_LABELS[h.status as TransferStatus] ?? h.status}
              </Badge>
            )}
            {h?.is_direct && <Badge variant="outline">Direct</Badge>}
            {detail && (
              <Button
                variant="outline" size="sm" className="ml-auto"
                onClick={handleDownload} disabled={printing}
              >
                {printing
                  ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                  : <Download className="h-4 w-4 mr-1.5" />}
                Download note
              </Button>
            )}
          </DialogTitle>
          <DialogDescription>
            {h ? (
              <span className="flex flex-wrap items-center gap-1.5">
                {h.source_warehouse} <ArrowRight className="h-3 w-3 inline" /> {h.dest_warehouse}
              </span>
            ) : 'Complete movement history'}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="py-10 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></div>
        ) : !detail ? null : (
          <div className="space-y-5">
            {/* ---- who did what ---- */}
            <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 text-sm">
              {[
                ['Raised by', `${h.raised_by_name ?? '-'} · ${when(h.raised_at)}`],
                ['Approved by', h.approved_at ? `${h.approved_by_name ?? '-'} · ${when(h.approved_at)}` : 'Not approved'],
                ['Dispatched by', h.dispatched_at ? `${h.dispatched_by_name ?? '-'} · ${when(h.dispatched_at)}` : 'Not dispatched'],
                ['Received by', h.received_at ? `${h.received_by_name ?? '-'} · ${when(h.received_at)}` : 'Not received'],
                ['Required by', h.required_by ?? '-'],
                ['Priority', h.priority ?? '-'],
                ['Dispatch reference', h.dispatch_reference ?? '-'],
                ['Vehicle / transporter',
                  [h.vehicle_number, h.transporter_name].filter(Boolean).join(' · ') || '-'],
              ].map(([k, v]) => (
                <div key={k as string} className="flex justify-between gap-3 border-b border-dashed pb-1">
                  <span className="text-muted-foreground">{k}</span>
                  <span className="text-right font-medium">{v}</span>
                </div>
              ))}
            </div>

            {h.rejection_reason && (
              <p className="text-sm text-destructive">Rejected: {h.rejection_reason}</p>
            )}
            {h.cancellation_reason && (
              <p className="text-sm text-muted-foreground">Cancelled: {h.cancellation_reason}</p>
            )}

            <Separator />

            {/* ---- the lines ---- */}
            <div>
              <h3 className="text-sm font-semibold mb-2">Products</h3>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Product</TableHead>
                      <TableHead className="text-right">Requested</TableHead>
                      <TableHead className="text-right">Approved</TableHead>
                      <TableHead className="text-right">Dispatched</TableHead>
                      <TableHead className="text-right">Received</TableHead>
                      <TableHead className="text-right">Damaged</TableHead>
                      <TableHead className="text-right">Short</TableHead>
                      <TableHead className="text-right">In transit</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {detail.items.map(i => (
                      <TableRow key={i.id}>
                        <TableCell>
                          <div className="font-medium">{i.product_name}</div>
                          <div className="text-xs text-muted-foreground">
                            {[i.variant_name, i.batch_number && `Batch ${i.batch_number}`]
                              .filter(Boolean).join(' · ')}
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatBaseQty(i.requested_qty, i.unit)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {i.approved_qty == null ? '-' : formatBaseQty(i.approved_qty, i.unit)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatBaseQty(i.dispatched_qty, i.unit)}</TableCell>
                        <TableCell className="text-right tabular-nums text-green-600">
                          {formatBaseQty(i.received_qty, i.unit)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {i.damaged_qty > 0
                            ? <span className="text-amber-600">{formatBaseQty(i.damaged_qty, i.unit)}</span>
                            : '-'}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {i.shortage_qty > 0
                            ? <span className="text-destructive">{formatBaseQty(i.shortage_qty, i.unit)}</span>
                            : '-'}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {i.in_transit_qty > 0
                            ? <span className="text-indigo-600">{formatBaseQty(i.in_transit_qty, i.unit)}</span>
                            : '-'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>

            {/* ---- GRNs ---- */}
            {detail.receipts.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold mb-2 flex items-center gap-1.5">
                  <PackageCheck className="h-4 w-4" /> Goods receipts
                </h3>
                <div className="space-y-2">
                  {detail.receipts.map((r: any) => (
                    <div key={r.id} className="rounded-md border p-3 text-sm">
                      <div className="flex flex-wrap justify-between gap-2">
                        <span className="font-medium flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5" /> {r.grn_number}
                        </span>
                        <span className="text-muted-foreground">
                          {r.received_by_name ?? '-'} · {when(r.received_at)}
                        </span>
                      </div>
                      {r.notes && <p className="text-muted-foreground mt-1">{r.notes}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ---- status trail ---- */}
            <div>
              <h3 className="text-sm font-semibold mb-2 flex items-center gap-1.5">
                <Truck className="h-4 w-4" /> Movement history
              </h3>
              <ol className="space-y-3">
                {detail.history.map((s: any, idx: number) => (
                  <li key={idx} className="flex gap-3 text-sm">
                    <div className="flex flex-col items-center">
                      <span className="h-2 w-2 rounded-full bg-primary mt-1.5" />
                      {idx < detail.history.length - 1 && <span className="w-px flex-1 bg-border" />}
                    </div>
                    <div className="pb-1">
                      <div className="font-medium">
                        {TRANSFER_STATUS_LABELS[s.to_status as TransferStatus] ?? s.to_status}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {when(s.changed_at)}{s.changed_by_name ? ` · ${s.changed_by_name}` : ''}
                      </div>
                      {s.notes && <div className="text-xs mt-0.5">{s.notes}</div>}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default TransferDetailDialog;
