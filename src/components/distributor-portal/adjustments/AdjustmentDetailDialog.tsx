/**
 * Everything a posted adjustment has to be able to explain about itself:
 * what changed, who asked, who approved, on what evidence, and what the
 * stock ledger actually recorded.
 */
import { useEffect, useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Loader2, Paperclip, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { formatBaseQty } from '@/hooks/useStockTransfers';
import {
  loadAdjustmentDetail, signEvidenceUrl,
  ADJ_STATUS_CLASS, ADJ_STATUS_LABELS,
  type AdjustmentDetail, type AdjustmentStatus,
} from '@/hooks/useStockAdjustments';

interface Props {
  adjustmentId: string | null;
  onOpenChange: (open: boolean) => void;
}

const when = (v?: string | null) =>
  v ? new Date(v).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
  }) : '—';

export default function AdjustmentDetailDialog({ adjustmentId, onOpenChange }: Props) {
  const [detail, setDetail] = useState<AdjustmentDetail | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!adjustmentId) { setDetail(null); return; }
    let cancelled = false;
    setLoading(true);
    loadAdjustmentDetail(adjustmentId)
      .then(d => { if (!cancelled) setDetail(d); })
      .catch(e => { if (!cancelled) toast.error(e?.message || 'Could not load it'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [adjustmentId]);

  const openEvidence = async (path: string) => {
    const url = await signEvidenceUrl(path);
    if (!url) { toast.error('Could not open that file'); return; }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const h = detail?.header ?? null;

  return (
    <Dialog open={!!adjustmentId} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="pr-8 flex items-center gap-2 flex-wrap">
            {h?.adjustment_number ?? 'Adjustment'}
            {h?.status && (
              <Badge variant="secondary"
                     className={ADJ_STATUS_CLASS[h.status as AdjustmentStatus]}>
                {ADJ_STATUS_LABELS[h.status as AdjustmentStatus] ?? h.status}
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        {loading && (
          <p className="text-sm text-muted-foreground flex items-center gap-2 py-6">
            <Loader2 className="h-4 w-4 animate-spin" />Loading…
          </p>
        )}

        {h && !loading && (
          <div className="space-y-5 text-sm">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <Fact label="Reason" value={h.reason_label} />
              <Fact label="Warehouse" value={h.warehouse_name} />
              <Fact label="Date" value={h.adjustment_date} />
              <Fact label="Raised by" value={h.created_by_name} />
              <Fact label="Approved by" value={h.approved_by_name} />
              <Fact label="Reference" value={h.reference_number} />
            </div>

            {h.reverses_number && (
              <p className="text-xs rounded border px-2 py-1.5 bg-muted">
                This document reverses <strong>{h.reverses_number}</strong>.
              </p>
            )}
            {h.reversed_by_number && (
              <p className="text-xs rounded border px-2 py-1.5 bg-muted">
                Reversed by <strong>{h.reversed_by_number}</strong>.
              </p>
            )}
            {h.rejection_reason && (
              <p className="text-xs rounded border border-destructive/40 px-2 py-1.5
                            text-destructive">
                Rejected: {h.rejection_reason}
              </p>
            )}
            {h.remarks && (
              <div>
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Remarks</p>
                <p>{h.remarks}</p>
              </div>
            )}

            <Section title="Products">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="text-left font-medium py-1">Product</th>
                    <th className="text-right font-medium py-1">System</th>
                    <th className="text-right font-medium py-1">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail?.items ?? []).map((it: any, i: number) => (
                    <tr key={i} className="border-t">
                      <td className="py-1.5">
                        {it.product_name}
                        {it.batch_number && (
                          <span className="block text-xs text-muted-foreground">
                            {it.batch_number}
                          </span>
                        )}
                      </td>
                      <td className="text-right tabular-nums whitespace-nowrap">
                        {formatBaseQty(Number(it.system_qty), it.unit)}
                      </td>
                      <td className={`text-right tabular-nums whitespace-nowrap ${
                        Number(it.adjustment_qty) > 0
                          ? 'text-green-600 dark:text-green-400' : 'text-destructive'}`}>
                        {Number(it.adjustment_qty) > 0 ? '+' : '−'}
                        {formatBaseQty(Math.abs(Number(it.adjustment_qty)), it.unit)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>

            {(detail?.attachments ?? []).length > 0 && (
              <Section title="Evidence">
                <div className="space-y-1">
                  {detail!.attachments.map((a: any) => (
                    <Button key={a.id} variant="outline" size="sm"
                            className="w-full justify-between"
                            onClick={() => openEvidence(a.storage_path)}>
                      <span className="flex items-center gap-2 truncate">
                        <Paperclip className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{a.file_name || 'Attachment'}</span>
                      </span>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                    </Button>
                  ))}
                </div>
              </Section>
            )}

            {(detail?.ledger ?? []).length > 0 && (
              <Section title="What the stock ledger recorded">
                <div className="space-y-1">
                  {detail!.ledger.map((l: any, i: number) => (
                    <div key={i} className="flex justify-between gap-2 text-xs">
                      <span className="truncate">{l.product_name}</span>
                      <span className="tabular-nums whitespace-nowrap text-muted-foreground">
                        {Number(l.balance_qty) > 0 ? '+' : '−'}
                        {formatBaseQty(Math.abs(Number(l.balance_qty)), l.unit)}
                        {' → '}{formatBaseQty(Number(l.running_balance), l.unit)}
                      </span>
                    </div>
                  ))}
                </div>
              </Section>
            )}

            <Section title="Trail">
              <div className="space-y-1.5">
                {(detail?.history ?? []).map((e: any, i: number) => (
                  <div key={i} className="flex justify-between gap-3 text-xs">
                    <span>
                      <span className="capitalize">{e.action}</span>
                      {e.actor_name && <span className="text-muted-foreground"> · {e.actor_name}</span>}
                      {e.notes && <span className="block text-muted-foreground">{e.notes}</span>}
                    </span>
                    <span className="text-muted-foreground whitespace-nowrap">{when(e.acted_at)}</span>
                  </div>
                ))}
              </div>
            </Section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Fact({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p>{value || '—'}</p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}
