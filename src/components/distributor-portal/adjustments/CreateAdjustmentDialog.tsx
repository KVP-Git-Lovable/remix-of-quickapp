/**
 * Raise a stock adjustment.
 *
 * The entry field follows the reason, because a storekeeper does not think
 * the same way in both cases. Counting stock, they know what is on the rack,
 * so they type the PHYSICAL figure and the difference is worked out for them.
 * Writing off damage, they know what broke, so they type the quantity to
 * remove. Making them compute a signed delta either way is how counts get
 * entered backwards.
 *
 * Quantities are typed in the unit the storekeeper reads (KG for weight
 * goods, pieces otherwise) and converted to base units on save.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { Plus, Trash2, Loader2, Paperclip, X, AlertTriangle } from 'lucide-react';
import { formatBaseQty, isWeightUnit, toBaseQty } from '@/hooks/useStockTransfers';
import {
  createAdjustmentDraft, loadAdjustmentSourceStock, submitAdjustment,
  uploadAdjustmentEvidence,
  type AdjustmentReason, type AdjustmentSourceRow, type NewAdjustmentLine,
} from '@/hooks/useStockAdjustments';

interface WarehouseOption { id: string; name: string; code?: string | null }

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  distributorId: string;
  warehouses: WarehouseOption[];
  reasons: AdjustmentReason[];
  onSuccess: () => void;
}

interface Line {
  key: string;
  stockKey: string;
  entered: string;
  notes: string;
}

const rowKey = (r: AdjustmentSourceRow) =>
  `${r.product_id}::${r.variant_id ?? ''}::${r.batch_number ?? ''}`;

export default function CreateAdjustmentDialog({
  open, onOpenChange, distributorId, warehouses, reasons, onSuccess,
}: Props) {
  const [warehouseId, setWarehouseId] = useState('');
  const [reasonCode, setReasonCode] = useState('');
  const [reference, setReference] = useState('');
  const [remarks, setRemarks] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [stock, setStock] = useState<AdjustmentSourceRow[]>([]);
  const [loadingStock, setLoadingStock] = useState(false);
  const [saving, setSaving] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  const reason = useMemo(
    () => reasons.find(r => r.code === reasonCode) ?? null,
    [reasons, reasonCode],
  );

  /** Counting stock means typing what is there; a write-off means typing what went. */
  const mode: 'count' | 'remove' | 'add' =
    !reason ? 'count'
      : reason.direction === 'decrease' ? 'remove'
      : reason.direction === 'increase' ? 'add'
      : 'count';

  useEffect(() => {
    if (!open) return;
    setWarehouseId(''); setReasonCode(''); setReference(''); setRemarks('');
    setLines([]); setStock([]); setFiles([]);
  }, [open]);

  useEffect(() => {
    if (!open || !warehouseId) { setStock([]); return; }
    let cancelled = false;
    setLoadingStock(true);
    loadAdjustmentSourceStock(distributorId, warehouseId)
      .then(rows => { if (!cancelled) setStock(rows); })
      .catch(e => { if (!cancelled) toast.error(e?.message || 'Could not load the stock'); })
      .finally(() => { if (!cancelled) setLoadingStock(false); });
    return () => { cancelled = true; };
  }, [open, warehouseId, distributorId]);

  // Changing the warehouse invalidates every line, since the products differ.
  useEffect(() => { setLines([]); }, [warehouseId]);

  const stockOf = (k: string) => stock.find(r => rowKey(r) === k) ?? null;

  const addLine = () =>
    setLines(l => [...l, { key: crypto.randomUUID(), stockKey: '', entered: '', notes: '' }]);

  const setLine = (key: string, patch: Partial<Line>) =>
    setLines(l => l.map(x => (x.key === key ? { ...x, ...patch } : x)));

  const dropLine = (key: string) => setLines(l => l.filter(x => x.key !== key));

  /** Base-unit delta for a line: signed, positive adds. */
  const deltaOf = (l: Line): number | null => {
    const row = stockOf(l.stockKey);
    if (!row) return null;
    const n = Number(l.entered);
    if (!Number.isFinite(n)) return null;
    const base = toBaseQty(Math.abs(n), row.unit);
    if (mode === 'count') return base - row.on_hand;
    if (mode === 'remove') return -base;
    return base;
  };

  const lineError = (l: Line): string | null => {
    const row = stockOf(l.stockKey);
    if (!row) return null;
    if (l.entered.trim() === '') return null;
    const n = Number(l.entered);
    if (!Number.isFinite(n) || n < 0) return 'Enter a number';
    const d = deltaOf(l);
    if (d === null) return null;
    if (d === 0) return mode === 'count' ? 'Same as the system' : 'Cannot be zero';

    if (d < 0) {
      // Judge the TOTAL asked for this product: two lines of 30 against 50
      // would each pass on their own and only fail when posting.
      const asked = lines.reduce((sum, x) => {
        if (x.stockKey !== l.stockKey) return sum;
        const dd = deltaOf(x);
        return dd !== null && dd < 0 ? sum + Math.abs(dd) : sum;
      }, 0);
      if (asked > row.available) {
        return `Only ${formatBaseQty(row.available, row.unit)} unreserved`;
      }
    }
    return null;
  };

  const totals = useMemo(() => {
    let incWeight = 0, decWeight = 0, incCount = 0, decCount = 0;
    lines.forEach(l => {
      const row = stockOf(l.stockKey);
      const d = deltaOf(l);
      if (!row || d === null || d === 0) return;
      const weight = isWeightUnit(row.unit);
      if (d > 0) { if (weight) incWeight += d; else incCount += d; }
      else { if (weight) decWeight += Math.abs(d); else decCount += Math.abs(d); }
    });
    return { incWeight, decWeight, incCount, decCount };
  }, [lines, stock, mode]);

  const ready = useMemo(() => {
    if (!warehouseId || !reason) return false;
    if (reason.requires_remarks && remarks.trim() === '') return false;
    const usable = lines.filter(l => l.stockKey && deltaOf(l) !== null && deltaOf(l) !== 0);
    if (usable.length === 0) return false;
    return !lines.some(l => lineError(l));
  }, [warehouseId, reason, remarks, lines, stock, mode]);

  const needsEvidence = !!reason?.requires_evidence;

  const save = async () => {
    if (!reason) return;
    setSaving(true);
    let draftId: string | null = null;
    let draftNumber = '';
    try {
      const items: NewAdjustmentLine[] = [];
      lines.forEach(l => {
        const row = stockOf(l.stockKey);
        const d = deltaOf(l);
        if (!row || d === null || d === 0) return;
        items.push({
          product_id: row.product_id,
          variant_id: row.variant_id,
          product_name: row.product_name,
          variant_name: row.variant_name,
          sku: row.sku,
          unit: row.unit,
          batch_number: row.batch_number,
          expiry_date: row.expiry_date,
          system_qty: row.on_hand,
          physical_qty: mode === 'count' ? row.on_hand + d : null,
          adjustment_qty: d,
          unit_cost: row.unit_cost,
          notes: l.notes.trim() || null,
        });
      });

      const draft = await createAdjustmentDraft({
        distributorId, warehouseId, reasonCode: reason.code, items,
        remarks: remarks.trim() || null,
        referenceNumber: reference.trim() || null,
      });
      draftId = draft.adjustment_id;
      draftNumber = draft.adjustment_number;

      for (const f of files) {
        await uploadAdjustmentEvidence(draftId, f);
      }

      await submitAdjustment(draftId);
      toast.success(`${draftNumber} sent for approval`);
      onOpenChange(false);
      onSuccess();
    } catch (e: any) {
      // The draft survives a failed submit, so say where it went rather than
      // letting the user think everything they typed was thrown away.
      if (draftId) {
        toast.error(`${e?.message || 'Could not submit'} — saved as draft ${draftNumber}`);
        onOpenChange(false);
        onSuccess();
      } else {
        toast.error(e?.message || 'Could not save the adjustment');
      }
    } finally {
      setSaving(false);
    }
  };

  const entryLabel =
    mode === 'count' ? 'Physical' : mode === 'remove' ? 'Remove' : 'Add';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New stock adjustment</DialogTitle>
          <DialogDescription>
            Correct what the system holds against what is actually in the warehouse.
            Nothing moves until it is approved.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Warehouse</Label>
            <Select value={warehouseId} onValueChange={setWarehouseId}>
              <SelectTrigger><SelectValue placeholder="Choose a warehouse" /></SelectTrigger>
              <SelectContent>
                {warehouses.map(w => (
                  <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Reason</Label>
            <Select value={reasonCode} onValueChange={setReasonCode}>
              <SelectTrigger><SelectValue placeholder="Why is it being adjusted?" /></SelectTrigger>
              <SelectContent>
                {reasons.map(r => (
                  <SelectItem key={r.code} value={r.code}>{r.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {reason && (
          <p className="text-xs text-muted-foreground -mt-2">
            {reason.direction === 'decrease' && 'Removes stock only. '}
            {reason.direction === 'increase' && 'Adds stock only. '}
            {reason.direction === 'both' && 'Can go either way. '}
            {reason.stock_bucket === 'damaged' &&
              'The stock leaves Available and is counted as Damaged, not deleted.'}
            {reason.stock_bucket === 'expired' &&
              'The stock leaves Available and is counted as Expired, not deleted.'}
            {reason.stock_bucket === 'none' && reason.direction === 'decrease' &&
              'The stock leaves the warehouse entirely.'}
          </p>
        )}

        <div className="space-y-1.5">
          <Label>Reference <span className="text-muted-foreground font-normal">(optional)</span></Label>
          <Input value={reference} onChange={e => setReference(e.target.value)}
                 placeholder="Count sheet or document number" />
        </div>

        <div className="space-y-1.5">
          <Label>
            Remarks{reason?.requires_remarks &&
              <span className="text-destructive"> *</span>}
          </Label>
          <Textarea value={remarks} onChange={e => setRemarks(e.target.value)}
                    rows={2} placeholder="What happened, in a sentence" />
        </div>

        {/* ---------------- lines ---------------- */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label>Products</Label>
            <Button type="button" size="sm" variant="outline" onClick={addLine}
                    disabled={!warehouseId || loadingStock || lines.length >= stock.length}>
              <Plus className="h-3.5 w-3.5 mr-1" />Add product
            </Button>
          </div>

          {!warehouseId && (
            <p className="text-sm text-muted-foreground">Choose a warehouse first.</p>
          )}
          {warehouseId && loadingStock && (
            <p className="text-sm text-muted-foreground flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />Loading stock…
            </p>
          )}

          {lines.length > 0 && (
            <div className="hidden sm:grid grid-cols-[1fr_7rem_7rem_7rem_2rem] gap-2 px-1
                            text-[11px] uppercase tracking-wide text-muted-foreground">
              <span>Product</span>
              <span className="text-right">System</span>
              <span className="text-right">{entryLabel}</span>
              <span className="text-right">Difference</span>
              <span />
            </div>
          )}

          {lines.map(l => {
            const row = stockOf(l.stockKey);
            const err = lineError(l);
            const d = deltaOf(l);
            return (
              <div key={l.key}
                   className="grid grid-cols-1 sm:grid-cols-[1fr_7rem_7rem_7rem_2rem] gap-2 items-start">
                <Select value={l.stockKey}
                        onValueChange={v => setLine(l.key, { stockKey: v, entered: '' })}>
                  <SelectTrigger>
                    <SelectValue placeholder="Choose a product">
                      {row ? row.product_name : undefined}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {stock.map(r => {
                      const k = rowKey(r);
                      const taken = lines.some(x => x.stockKey === k && x.key !== l.key);
                      return (
                        <SelectItem key={k} value={k} disabled={taken}>
                          <span className="flex flex-col">
                            <span>{r.product_name}{r.variant_name ? ` · ${r.variant_name}` : ''}</span>
                            <span className="text-xs text-muted-foreground">
                              {formatBaseQty(r.on_hand, r.unit)} on hand
                              {r.batch_number ? ` · ${r.batch_number}` : ''}
                              {taken ? ' · already added' : ''}
                            </span>
                          </span>
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>

                <div className="sm:contents">
                  <div className="text-sm text-muted-foreground sm:text-right sm:pt-2 tabular-nums">
                    {row ? formatBaseQty(row.on_hand, row.unit) : '—'}
                  </div>
                  <Input value={l.entered} inputMode="decimal" disabled={!row}
                         className={err ? 'border-destructive' : ''}
                         onChange={e => setLine(l.key, { entered: e.target.value })}
                         placeholder={row ? (isWeightUnit(row.unit) ? 'KG' : 'pcs') : ''} />
                  <div className={`text-sm sm:text-right sm:pt-2 tabular-nums ${
                    d === null || d === 0 ? 'text-muted-foreground'
                      : d > 0 ? 'text-green-600 dark:text-green-400'
                      : 'text-destructive'}`}>
                    {row && d !== null && d !== 0
                      ? `${d > 0 ? '+' : '−'}${formatBaseQty(Math.abs(d), row.unit)}`
                      : '—'}
                  </div>
                  <Button type="button" variant="ghost" size="icon"
                          className="h-9 w-9 justify-self-end"
                          onClick={() => dropLine(l.key)} aria-label="Remove this line">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>

                {err && <p className="text-xs text-destructive sm:col-span-5 sm:pl-1">{err}</p>}
              </div>
            );
          })}

          {(totals.incWeight || totals.decWeight || totals.incCount || totals.decCount) ? (
            <div className="flex flex-wrap gap-x-5 gap-y-1 justify-end pt-1 text-sm">
              {(totals.incWeight > 0 || totals.incCount > 0) && (
                <span className="text-green-600 dark:text-green-400">
                  Adding {[totals.incWeight && formatBaseQty(totals.incWeight, 'g'),
                           totals.incCount && `${totals.incCount} pcs`]
                            .filter(Boolean).join(' + ')}
                </span>
              )}
              {(totals.decWeight > 0 || totals.decCount > 0) && (
                <span className="text-destructive">
                  Removing {[totals.decWeight && formatBaseQty(totals.decWeight, 'g'),
                             totals.decCount && `${totals.decCount} pcs`]
                              .filter(Boolean).join(' + ')}
                </span>
              )}
            </div>
          ) : null}
        </div>

        {/* ---------------- evidence ---------------- */}
        <div className="space-y-2">
          <Label className="block">
            Photographs{needsEvidence && <span className="text-destructive"> *</span>}
          </Label>
          {needsEvidence && files.length === 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5" />
              A reason of &ldquo;{reason?.label}&rdquo; cannot be submitted without one.
            </p>
          )}
          <input ref={fileRef} type="file" accept="image/*,application/pdf" multiple
                 className="hidden"
                 onChange={e => {
                   setFiles(f => [...f, ...Array.from(e.target.files ?? [])]);
                   if (fileRef.current) fileRef.current.value = '';
                 }} />
          <Button type="button" size="sm" variant="outline"
                  onClick={() => fileRef.current?.click()}>
            <Paperclip className="h-3.5 w-3.5 mr-1" />Attach a file
          </Button>
          {files.map((f, i) => (
            <div key={`${f.name}-${i}`}
                 className="flex items-center justify-between gap-2 text-sm rounded border px-2 py-1">
              <span className="truncate">{f.name}</span>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7"
                      onClick={() => setFiles(x => x.filter((_, j) => j !== i))}
                      aria-label={`Remove ${f.name}`}>
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!ready || saving}>
            {saving && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
            Send for approval
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
