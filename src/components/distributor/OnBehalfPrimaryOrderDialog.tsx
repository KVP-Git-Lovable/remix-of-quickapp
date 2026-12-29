import { useEffect, useMemo, useState } from 'react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Plus, Search, Trash2, AlertTriangle } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { fetchAllPaginated } from '@/utils/fetchAllPaginated';
import { OPEN_CATALOGUE, applyCatalogue, loadOrderCatalogue, type OrderCatalogue } from '@/lib/orderCatalogue';
import { PriceBookNotice } from '@/components/pricebooks/PriceBookNotice';

/**
 * Primary sales entered by a coordinator while standing in front of the
 * distributor.
 *
 * Everything that matters is decided server side by
 * create_primary_order_on_behalf: the permission, the distributor assignment,
 * the open checked-in visit, the credit and advance rules, and the totals. The
 * figures below are a preview computed with the same formula so the screen and
 * the saved order agree; they are not what gets stored.
 */

interface Product {
  id: string;
  name: string;
  sku: string | null;
  rate: number;
  unit: string | null;
  gst_percentage: number;
}

interface Line {
  key: string;
  product_id: string;
  product_name: string;
  sku: string | null;
  unit: string;
  quantity: number;
  unit_price: number;
  discount_percent: number;
  gst_percent: number;
}

const money = (n: number) =>
  `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Deliberately identical to the arithmetic inside the RPC. */
const lineTotal = (l: Line) => {
  const gross = l.quantity * l.unit_price;
  const taxable = gross - gross * (l.discount_percent / 100);
  return Math.round((taxable + (taxable * l.gst_percent) / 100) * 100) / 100;
};

export function OnBehalfPrimaryOrderDialog({
  open, onOpenChange, distributorId, distributorName, visitId, onPlaced,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  distributorId: string;
  distributorName: string;
  visitId: string;
  onPlaced?: () => void;
}) {
  const [products, setProducts] = useState<Product[]>([]);
  const [book, setBook] = useState<OrderCatalogue>(OPEN_CATALOGUE);
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState('');
  const [expected, setExpected] = useState('');
  const [paymentTerm, setPaymentTerm] = useState('immediate');
  const [paymentMode, setPaymentMode] = useState('cash');
  const [advance, setAdvance] = useState('0');
  const [terms, setTerms] = useState<string[]>(['immediate', 'net_7', 'net_15', 'net_30']);
  const [modes, setModes] = useState<string[]>(['cash', 'upi', 'cheque', 'bank_transfer']);
  const [creditLimit, setCreditLimit] = useState(0);
  const [outstanding, setOutstanding] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLines([]); setSearch(''); setNotes(''); setExpected(''); setAdvance('0');

    let cancelled = false;
    (async () => {
      const [master, uomRes, book, cfgRes, snapRes] = await Promise.all([
        fetchAllPaginated<any>((from, to) =>
          (supabase as any)
            .from('products')
            .select('id, name, sku, rate, unit, gst_percentage, price_basis_uom_id')
            .eq('is_active', true)
            .order('name')
            .range(from, to)).catch(() => {
              toast.error('The product list could not be loaded. Close this and try again.');
              return [] as any[];
            }),
        (supabase as any).from('uom_master').select('id, code'),
        loadOrderCatalogue({ distributorId }),
        (supabase as any)
          .from('distributor_payment_config')
          .select('*')
          .eq('distributor_id', distributorId)
          .maybeSingle(),
        (supabase as any).rpc('get_distributor_financial_snapshot', { p_distributor_id: distributorId }),
      ]);

      if (cancelled) return;

      setBook(book);
      const unitCode = new Map<string, string>(((uomRes.data ?? []) as any[]).map((u) => [u.id, u.code]));
      setProducts(
        applyCatalogue(master, book).filter((p: any) => !p.variants_only).map((p: any) => ({
          id: p.id,
          name: p.name,
          sku: p.sku ?? null,
          rate: Number(p.rate ?? 0),
          // A book price is quoted in the product's price unit, so the line is too.
          unit: (book.strict && unitCode.get(p.price_basis_uom_id)) || p.unit || null,
          gst_percentage: Number(p.gst_percentage ?? 0),
        })),
      );

      const cfg = cfgRes.data;
      if (cfg) {
        if (Array.isArray(cfg.allowed_payment_terms) && cfg.allowed_payment_terms.length) {
          setTerms(cfg.allowed_payment_terms);
        }
        if (Array.isArray(cfg.allowed_payment_modes) && cfg.allowed_payment_modes.length) {
          setModes(cfg.allowed_payment_modes);
        }
        setPaymentTerm(cfg.default_payment_term ?? 'immediate');
        setPaymentMode(cfg.default_payment_mode ?? 'cash');
        setCreditLimit(Number(cfg.credit_limit ?? 0));
      }
      const snap = Array.isArray(snapRes.data) ? snapRes.data[0] : snapRes.data;
      if (snap?.outstanding != null) setOutstanding(Number(snap.outstanding));
    })();
    return () => { cancelled = true; };
  }, [open, distributorId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products.slice(0, 25);
    return products
      .filter((p) => p.name.toLowerCase().includes(q) || (p.sku ?? '').toLowerCase().includes(q))
      .slice(0, 25);
  }, [products, search]);

  const totals = useMemo(() => {
    let subtotal = 0, discount = 0, tax = 0, total = 0;
    for (const l of lines) {
      const gross = l.quantity * l.unit_price;
      const d = gross * (l.discount_percent / 100);
      const taxable = gross - d;
      subtotal += gross; discount += d;
      tax += (taxable * l.gst_percent) / 100;
      total += lineTotal(l);
    }
    return { subtotal, discount, tax, total };
  }, [lines]);

  const advanceNum = Number(advance) || 0;
  const projected = outstanding + Math.max(0, totals.total - advanceNum);
  const overLimit = paymentTerm !== 'immediate' && creditLimit > 0 && projected > creditLimit;

  const addProduct = (p: Product) => {
    if (lines.some((l) => l.product_id === p.id)) {
      toast.info(`${p.name} is already on this order.`);
      return;
    }
    setLines((prev) => [...prev, {
      key: crypto.randomUUID(),
      product_id: p.id,
      product_name: p.name,
      sku: p.sku,
      unit: p.unit ?? 'pieces',
      quantity: 1,
      unit_price: p.rate,
      discount_percent: 0,
      gst_percent: p.gst_percentage,
    }]);
    setSearch('');
  };

  const patch = (key: string, field: keyof Line, raw: string) => {
    const n = Number(raw);
    setLines((prev) => prev.map((l) =>
      l.key === key ? { ...l, [field]: Number.isFinite(n) ? n : 0 } : l));
  };

  const submit = async () => {
    if (!lines.length) { toast.error('Add at least one product.'); return; }
    if (lines.some((l) => l.quantity <= 0)) {
      toast.error('Every line needs a quantity above zero.');
      return;
    }

    setSaving(true);
    try {
      const { data, error } = await (supabase as any).rpc('create_primary_order_on_behalf', {
        p_distributor_id: distributorId,
        p_visit_id: visitId,
        p_items: lines.map((l) => ({
          product_id: l.product_id,
          product_name: l.product_name,
          sku: l.sku,
          quantity: l.quantity,
          unit: l.unit,
          unit_price: l.unit_price,
          discount_percent: l.discount_percent,
          gst_percent: l.gst_percent,
        })),
        p_notes: notes || null,
        p_expected_delivery_date: expected || null,
        p_payment_term: paymentTerm,
        p_payment_mode: paymentMode,
        p_advance_amount: advanceNum,
      });

      // The function raises with a message written for the person reading it
      // (credit limit, advance shortfall, visit not checked in), so it is shown
      // as it comes rather than replaced with something generic.
      if (error) throw new Error(error.message || 'The order could not be placed.');

      toast.success(
        `${data?.order_number ?? 'Order'} submitted for ${distributorName}`,
        { description: `${money(Number(data?.total_amount ?? 0))} · awaiting the distributor's review` },
      );
      onPlaced?.();
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e?.message ?? 'The order could not be placed.', { duration: 8000 });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="max-w-[95vw] sm:max-w-3xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Primary sales for {distributorName}</DialogTitle>
          <DialogDescription>
            Entered on today's visit. It is submitted straight away and flagged for the
            distributor to review.
          </DialogDescription>
        </DialogHeader>

        <PriceBookNotice message={book.message} />

        <div className="min-w-0 space-y-4">
          <div>
            <Label className="text-xs">Add a product</Label>
            <div className="relative mt-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="pl-8"
                placeholder="Search by name or SKU"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {search.trim() && (
              <div className="mt-1 max-h-48 overflow-y-auto rounded-md border divide-y">
                {filtered.length === 0 && (
                  <p className="p-3 text-sm text-muted-foreground">
                    {book.strict ? "No product in this distributor's price book matches that." : 'No product matches that.'}
                  </p>
                )}
                {filtered.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => addProduct(p)}
                    className="flex w-full items-center justify-between gap-2 p-2 text-left text-sm hover:bg-muted"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{p.name}</span>
                      {p.sku && <span className="text-xs text-muted-foreground">{p.sku}</span>}
                    </span>
                    <span className="flex items-center gap-2 whitespace-nowrap">
                      <span className="tabular-nums text-muted-foreground">{money(p.rate)}</span>
                      <Plus className="h-4 w-4" />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {lines.length > 0 && (
            <div className="min-w-0 max-w-full overflow-x-auto rounded-md border">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="p-2 text-left font-medium">Product</th>
                    <th className="p-2 text-right font-medium">Qty</th>
                    <th className="p-2 text-right font-medium">Rate</th>
                    <th className="p-2 text-right font-medium">Disc %</th>
                    <th className="p-2 text-right font-medium">GST %</th>
                    <th className="p-2 text-right font-medium">Line total</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {lines.map((l) => (
                    <tr key={l.key}>
                      <td className="p-2">
                        <span className="block font-medium">{l.product_name}</span>
                        <span className="text-xs text-muted-foreground">{l.unit}</span>
                      </td>
                      {([
                        ['quantity', l.quantity],
                        ['unit_price', l.unit_price],
                        ['discount_percent', l.discount_percent],
                        ['gst_percent', l.gst_percent],
                      ] as [keyof Line, number][]).map(([field, value]) => (
                        <td key={String(field)} className="p-2">
                          <Input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            value={value}
                            disabled={field === 'unit_price' && book.strict}
                            onChange={(e) => patch(l.key, field, e.target.value)}
                            className="h-8 w-20 text-right tabular-nums"
                          />
                        </td>
                      ))}
                      <td className="p-2 text-right tabular-nums font-medium">
                        {money(lineTotal(l))}
                      </td>
                      <td className="p-2">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}
                          aria-label={`Remove ${l.product_name}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label className="text-xs">Payment term</Label>
              <Select value={paymentTerm} onValueChange={setPaymentTerm}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {terms.map((t) => (
                    <SelectItem key={t} value={t}>{t.replace(/_/g, ' ')}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Payment mode</Label>
              <Select value={paymentMode} onValueChange={setPaymentMode}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {modes.map((m) => (
                    <SelectItem key={m} value={m}>{m.replace(/_/g, ' ')}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Advance collected</Label>
              <Input
                className="mt-1 tabular-nums"
                type="number"
                inputMode="decimal"
                min={0}
                value={advance}
                onChange={(e) => setAdvance(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-xs">Expected delivery</Label>
              <Input
                className="mt-1"
                type="date"
                value={expected}
                onChange={(e) => setExpected(e.target.value)}
              />
            </div>
          </div>

          <div>
            <Label className="text-xs">Notes</Label>
            <Input
              className="mt-1"
              placeholder="Anything the office should know"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          {lines.length > 0 && (
            <div className="rounded-md border bg-muted/30 p-3 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span className="tabular-nums">{money(totals.subtotal)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Discount</span><span className="tabular-nums">−{money(totals.discount)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">GST</span><span className="tabular-nums">{money(totals.tax)}</span></div>
              <div className="mt-1 flex justify-between border-t pt-1 font-semibold">
                <span>Total</span><span className="tabular-nums">{money(totals.total)}</span>
              </div>
              {creditLimit > 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Credit limit {money(creditLimit)} · outstanding {money(outstanding)} · this order
                  takes it to {money(projected)}
                </p>
              )}
              {overLimit && (
                <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-500">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  This goes past the credit limit. Whether it is allowed depends on this
                  distributor's payment settings, and the server decides.
                </p>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Badge variant="outline" className="mr-auto hidden sm:inline-flex">
            {lines.length} {lines.length === 1 ? 'line' : 'lines'}
          </Badge>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving || !lines.length}>
            {saving ? 'Submitting…' : 'Submit order'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
