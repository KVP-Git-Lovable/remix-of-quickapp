/**
 * Raise an indent: the receiving warehouse asks another warehouse for stock.
 *
 * Quantities are typed in the unit the storekeeper thinks in (KG for weight
 * goods, pieces otherwise) and converted to base units on submit. The engine
 * only ever sees base units.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { Plus, Trash2, ArrowRight, Loader2, PackageSearch } from 'lucide-react';
import {
  createIndent, formatBaseQty, isWeightUnit, toBaseQty, type IndentLineInput,
} from '@/hooks/useStockTransfers';

interface WarehouseOption { id: string; name: string; code?: string | null }

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  distributorId: string;
  warehouses: WarehouseOption[];
  allowDirect: boolean;
  onSuccess: () => void;
}

interface SourceStockRow {
  product_id: string;
  variant_id: string | null;
  product_name: string;
  variant_name: string | null;
  sku: string | null;
  unit: string | null;
  quantity: number;
  reserved_quantity: number;
  batch_number: string | null;
  expiry_date: string | null;
}

interface DraftLine {
  key: string;
  stockKey: string;   // product_id::variant_id, picked from the source warehouse
  entered: string;    // what the user typed, in display units
}

const newLine = (): DraftLine => ({
  key: Math.random().toString(36).slice(2),
  stockKey: '',
  entered: '',
});

const stockKeyOf = (r: SourceStockRow) => `${r.product_id}::${r.variant_id ?? ''}`;

const CreateIndentDialog = ({
  open, onOpenChange, distributorId, warehouses, allowDirect, onSuccess,
}: Props) => {
  const [sourceId, setSourceId] = useState('');
  const [destId, setDestId] = useState('');
  const [priority, setPriority] = useState('normal');
  const [requiredBy, setRequiredBy] = useState('');
  const [notes, setNotes] = useState('');
  const [direct, setDirect] = useState(false);
  const [lines, setLines] = useState<DraftLine[]>([newLine()]);
  const [stock, setStock] = useState<SourceStockRow[]>([]);
  const [loadingStock, setLoadingStock] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSourceId('');
    setDestId('');
    setPriority('normal');
    setRequiredBy('');
    setNotes('');
    setDirect(false);
    setLines([newLine()]);
    setStock([]);
  }, [open]);

  // What the sending warehouse actually holds. Without this the indent is
  // guesswork and only fails at dispatch.
  useEffect(() => {
    if (!open || !sourceId) { setStock([]); return; }
    let cancelled = false;
    setLoadingStock(true);
    void (async () => {
      const { data, error } = await supabase
        .from('distributor_inventory')
        .select('product_id, variant_id, product_name, variant_name, sku, unit, quantity, reserved_quantity, batch_number, expiry_date')
        .eq('distributor_id', distributorId)
        .eq('warehouse_id', sourceId)
        .gt('quantity', 0)
        .order('product_name');
      if (cancelled) return;
      if (error) {
        toast.error(`Could not read the sending warehouse's stock: ${error.message}`);
        setStock([]);
      } else {
        setStock((data as SourceStockRow[]) || []);
      }
      setLoadingStock(false);
    })();
    return () => { cancelled = true; };
  }, [open, sourceId, distributorId]);

  const stockByKey = useMemo(() => {
    const m = new Map<string, SourceStockRow>();
    for (const r of stock) m.set(stockKeyOf(r), r);
    return m;
  }, [stock]);

  const destOptions = warehouses.filter(w => w.id !== sourceId);
  const sourceOptions = warehouses.filter(w => w.id !== destId);

  const availableOf = (r: SourceStockRow) => r.quantity - (r.reserved_quantity || 0);

  const lineError = (l: DraftLine): string | null => {
    if (!l.stockKey) return null;
    const row = stockByKey.get(l.stockKey);
    if (!row) return null;
    const n = Number(l.entered);
    if (!l.entered.trim()) return null;
    if (!Number.isFinite(n) || n <= 0) return 'Enter a quantity above zero';
    // Checking each line on its own would let the same product be asked for
    // twice -- 30 KG and 30 KG out of 50 -- and the indent would only fail
    // later, at dispatch. Judge the total asked for instead.
    const asked = lines.reduce((sum, x) => {
      if (x.stockKey !== l.stockKey) return sum;
      const q = Number(x.entered);
      return Number.isFinite(q) && q > 0 ? sum + toBaseQty(q, row.unit) : sum;
    }, 0);
    if (asked > availableOf(row)) {
      return `Only ${formatBaseQty(availableOf(row), row.unit)} unreserved`;
    }
    return null;
  };

  /** What the indent adds up to, kept apart by unit family. */
  const totals = useMemo(() => {
    let kg = 0, pieces = 0;
    for (const l of lines) {
      const row = l.stockKey ? stockByKey.get(l.stockKey) : undefined;
      const q = Number(l.entered);
      if (!row || !Number.isFinite(q) || q <= 0) continue;
      if (isWeightUnit(row.unit)) kg += q; else pieces += q;
    }
    return { kg, pieces };
  }, [lines, stockByKey]);

  const usableLines = lines.filter(l => l.stockKey && Number(l.entered) > 0);
  const anyError = lines.some(l => lineError(l) !== null);

  const handleSubmit = async () => {
    if (!sourceId || !destId) {
      toast.error('Choose both the sending and the receiving warehouse');
      return;
    }
    if (sourceId === destId) {
      toast.error('The two warehouses must be different');
      return;
    }
    if (usableLines.length === 0) {
      toast.error('Add at least one product with a quantity');
      return;
    }
    if (anyError) {
      toast.error('Fix the highlighted quantities first');
      return;
    }

    const items: IndentLineInput[] = usableLines.map(l => {
      const row = stockByKey.get(l.stockKey)!;
      return {
        product_id: row.product_id,
        variant_id: row.variant_id,
        product_name: row.product_name,
        variant_name: row.variant_name,
        sku: row.sku,
        unit: row.unit || 'g',
        requested_qty: toBaseQty(Number(l.entered), row.unit),
        batch_number: row.batch_number,
        expiry_date: row.expiry_date,
      };
    });

    setSubmitting(true);
    try {
      const res = await createIndent({
        distributorId,
        sourceWarehouseId: sourceId,
        destWarehouseId: destId,
        items,
        requiredBy: requiredBy || null,
        priority,
        notes: notes.trim() || null,
        direct,
      });
      toast.success(
        `${res.transfer_number} raised` +
        (res.status === 'approved' ? ' and approved, ready to dispatch' : ', awaiting approval'),
      );
      onOpenChange(false);
      onSuccess();
    } catch (e: any) {
      toast.error(e?.message || 'Could not raise the indent');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New stock indent</DialogTitle>
          <DialogDescription>
            Request stock from one of your other warehouses. Nothing moves until it is
            approved and dispatched.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
            <div className="space-y-1.5">
              <Label>Stock required from</Label>
              <Select value={sourceId} onValueChange={setSourceId}>
                <SelectTrigger><SelectValue placeholder="Sending warehouse" /></SelectTrigger>
                <SelectContent>
                  {sourceOptions.map(w => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}{w.code ? ` (${w.code})` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <ArrowRight className="hidden sm:block h-4 w-4 mb-3 text-muted-foreground" />
            <div className="space-y-1.5">
              <Label>Requesting warehouse</Label>
              <Select value={destId} onValueChange={setDestId}>
                <SelectTrigger><SelectValue placeholder="Receiving warehouse" /></SelectTrigger>
                <SelectContent>
                  {destOptions.map(w => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}{w.code ? ` (${w.code})` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Priority</Label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">Low</SelectItem>
                  <SelectItem value="normal">Normal</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="urgent">Urgent</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Required by</Label>
              <Input type="date" value={requiredBy} onChange={e => setRequiredBy(e.target.value)} />
            </div>
          </div>

          {/* ---------------- products ---------------- */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Products requested</Label>
              {loadingStock && (
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" /> reading stock
                </span>
              )}
            </div>

            {!sourceId ? (
              <div className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
                <PackageSearch className="h-5 w-5 mx-auto mb-2 opacity-60" />
                Choose the sending warehouse to see what it holds.
              </div>
            ) : stock.length === 0 && !loadingStock ? (
              <div className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
                That warehouse is holding no stock.
              </div>
            ) : (
              <div className="rounded-md border overflow-hidden">
                {/* Column headings, on anything wider than a phone. */}
                <div className="hidden sm:grid grid-cols-[1fr_110px_132px_40px] gap-2 px-3 py-2
                                bg-muted/50 text-[11px] font-medium uppercase tracking-wide
                                text-muted-foreground">
                  <span>Product</span>
                  <span className="text-right">Available</span>
                  <span className="text-right">Send</span>
                  <span />
                </div>

                <div className="divide-y">
                  {lines.map(l => {
                    const row = l.stockKey ? stockByKey.get(l.stockKey) : undefined;
                    const err = lineError(l);
                    // A product already on another line is not offered again:
                    // one line per product keeps the document readable.
                    const takenElsewhere = new Set(
                      lines.filter(x => x.key !== l.key && x.stockKey).map(x => x.stockKey));
                    return (
                      <div key={l.key} className="px-3 py-2">
                        <div className="grid gap-2 sm:grid-cols-[1fr_110px_132px_40px] sm:items-center">
                          <div className="min-w-0">
                            <Select
                              value={l.stockKey}
                              onValueChange={v => setLines(ls =>
                                ls.map(x => (x.key === l.key ? { ...x, stockKey: v } : x)))}
                            >
                              <SelectTrigger className="border-0 shadow-none px-0 h-9
                                                        focus:ring-0 font-medium">
                                {/* Children override the item's own label, so the
                                    closed trigger shows the name alone. */}
                                <SelectValue placeholder="Pick a product">
                                  {row
                                    ? `${row.product_name}${row.variant_name ? ` - ${row.variant_name}` : ''}`
                                    : undefined}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectContent>
                                {stock.map(r => {
                                  const k = stockKeyOf(r);
                                  const free = availableOf(r);
                                  return (
                                    <SelectItem
                                      key={k}
                                      value={k}
                                      disabled={free <= 0 || takenElsewhere.has(k)}
                                    >
                                      <span className="flex items-baseline gap-2">
                                        <span>
                                          {r.product_name}
                                          {r.variant_name ? ` - ${r.variant_name}` : ''}
                                        </span>
                                        <span className="text-xs text-muted-foreground">
                                          {free <= 0
                                            ? 'none left'
                                            : takenElsewhere.has(k)
                                              ? 'already added'
                                              : `${formatBaseQty(free, r.unit)} free`}
                                        </span>
                                      </span>
                                    </SelectItem>
                                  );
                                })}
                              </SelectContent>
                            </Select>
                          </div>

                          <div className="text-sm tabular-nums sm:text-right text-muted-foreground">
                            {row ? (
                              <>
                                <span className="sm:hidden text-xs">Available </span>
                                {formatBaseQty(availableOf(row), row.unit)}
                                {row.reserved_quantity > 0 && (
                                  <span className="block text-[11px]">
                                    {formatBaseQty(row.reserved_quantity, row.unit)} reserved
                                  </span>
                                )}
                              </>
                            ) : <span className="hidden sm:inline">&mdash;</span>}
                          </div>

                          {/* On a phone the quantity and the bin share a row;
                              `sm:contents` dissolves this wrapper so the grid
                              columns still line up on a wider screen. */}
                          <div className="flex items-center gap-2 sm:contents">
                          <div className="relative flex-1">
                            <Input
                              type="number" min="0" step="any" placeholder="0"
                              value={l.entered}
                              disabled={!l.stockKey}
                              onChange={e => setLines(ls =>
                                ls.map(x => (x.key === l.key ? { ...x, entered: e.target.value } : x)))}
                              className={`text-right tabular-nums pr-11 h-9 ${err ? 'border-destructive' : ''}`}
                            />
                            <span className="absolute right-2.5 top-1/2 -translate-y-1/2
                                             text-xs text-muted-foreground pointer-events-none">
                              {row ? (isWeightUnit(row.unit) ? 'KG' : row.unit || '') : ''}
                            </span>
                          </div>

                          <Button
                            type="button" variant="ghost" size="icon" className="h-9 w-9 justify-self-end"
                            onClick={() => setLines(ls =>
                              (ls.length === 1 ? [newLine()] : ls.filter(x => x.key !== l.key)))}
                            aria-label="Remove this product"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                          </div>
                        </div>
                        {err && <p className="text-xs text-destructive mt-1 sm:text-right">{err}</p>}
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-muted/30">
                  <Button
                    type="button" variant="outline" size="sm"
                    disabled={lines.length >= stock.length}
                    onClick={() => setLines(ls => [...ls, newLine()])}
                  >
                    <Plus className="h-4 w-4 mr-1" /> Add product
                  </Button>
                  {(totals.kg > 0 || totals.pieces > 0) && (
                    <span className="text-sm text-muted-foreground">
                      Total{' '}
                      <span className="font-medium text-foreground tabular-nums">
                        {[totals.kg > 0 ? `${+totals.kg.toFixed(3)} KG` : null,
                          totals.pieces > 0 ? `${totals.pieces} pcs` : null]
                          .filter(Boolean).join(' + ')}
                      </span>
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label>Remarks</Label>
            <Textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2}
                      placeholder="Why this stock is needed" />
          </div>

          {allowDirect && (
            <div className="flex items-start gap-3 rounded-md border p-3">
              <Switch id="direct" checked={direct} onCheckedChange={setDirect} />
              <div className="space-y-0.5">
                <Label htmlFor="direct" className="cursor-pointer">Direct transfer</Label>
                <p className="text-xs text-muted-foreground">
                  Approves itself the moment it is raised, so it goes straight to
                  <span className="font-medium"> To dispatch</span> instead of waiting
                  for someone. Nothing moves yet &mdash; you still dispatch it, and that
                  is when the stock leaves. Use it for a push from the sending
                  warehouse; every step is still recorded.
                </p>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={submitting || anyError}>
            {submitting && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
            {direct ? 'Raise and approve' : 'Raise indent'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default CreateIndentDialog;
