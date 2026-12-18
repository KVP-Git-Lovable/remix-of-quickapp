import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  Scale, Search, Download, AlertTriangle, ArrowRight, Info,
  ChevronLeft, ChevronRight, ChevronDown, Warehouse as WarehouseIcon, X,
} from 'lucide-react';
import { toast } from 'sonner';
import { format, subDays, startOfWeek, endOfWeek, startOfMonth, endOfMonth } from 'date-fns';
import { cn } from '@/lib/utils';
import { normaliseUnit } from '@/lib/inventory/ledgerTypes';
import { useWarehouses } from '@/hooks/useWarehouses';

/**
 * Opening stock, what moved, closing stock.
 *
 * The portal could show today's position (Stock Overview) and every individual
 * ledger entry (Inventory Ledger), but nothing in between -- no way to ask
 * "what did I start the day with, what moved, what did I end with". That is
 * the question an inventory module exists to answer, and it is the same
 * question for a day, a week, a month or any date in the past.
 *
 * Opening and closing come from the ledger's running balance rather than from
 * adding movements up, so they agree with the position screen. The running
 * balance is kept per (product, warehouse), so both ends are read at that
 * grain and summed -- reading the last row per product instead would print
 * one warehouse's balance as though it were the whole stock.
 *
 * Nine movement columns side by side looked like a spreadsheet dump: on a
 * normal day almost every cell is a dash, and the few figures that matter are
 * lost among them. So the table answers the headline question in five columns
 * -- opened with, came in, went out, ended with -- and a row opens to show
 * which kinds of movement made up its in and out, listing only the ones that
 * actually happened. Everything is still there for anyone who wants the full
 * grid; it is a toggle rather than the default.
 *
 * Filtering, searching and paging are the server's job here. A distributor
 * with a few thousand SKUs should not be sent every one of them so that the
 * browser can hide most of them again, and the period totals should cover the
 * whole result rather than the rows that happen to be on screen.
 */

interface Row {
  product_id: string;
  product_name: string;
  unit: string | null;
  opening: number;
  received: number;
  dispatched: number;
  transfer_in: number;
  transfer_out: number;
  to_van: number;
  from_van: number;
  written_off: number;
  adjusted: number;
  closing: number;
  rebased: number;
  entries: number;
  unit_changed: boolean;
  warehouses: number;
  total_rows: number;
}

interface Part { label: string; qty: number }

interface UnitTotal {
  unit: string;
  opening: number;
  closing: number;
  in: number;
  out: number;
  products: number;
  entries: number;
  in_parts: Part[];
  out_parts: Part[];
}

interface Totals {
  products: number;
  entries: number;
  units: UnitTotal[];
  flags: { negative: number; rebased: number; unit_changed: number };
}

const PAGE_SIZE = 100;

/** The movement kinds, in the order a person reads a ledger. */
const BUCKETS: { key: keyof Row; label: string; tone: string }[] = [
  { key: 'received',     label: 'Received',      tone: 'text-emerald-700 dark:text-emerald-400' },
  { key: 'dispatched',   label: 'Dispatched',    tone: 'text-blue-700 dark:text-blue-400' },
  { key: 'transfer_in',  label: 'Transfer in',   tone: 'text-sky-700 dark:text-sky-400' },
  { key: 'transfer_out', label: 'Transfer out',  tone: 'text-sky-700 dark:text-sky-400' },
  { key: 'to_van',       label: 'To van',        tone: 'text-violet-700 dark:text-violet-400' },
  { key: 'from_van',     label: 'Back from van', tone: 'text-violet-700 dark:text-violet-400' },
  { key: 'written_off',  label: 'Written off',   tone: 'text-destructive' },
  { key: 'adjusted',     label: 'Adjusted',      tone: 'text-amber-700 dark:text-amber-400' },
  { key: 'rebased',      label: 'Re-based',      tone: 'text-muted-foreground' },
];

const n = (v: any) => Number(v ?? 0);
const fmt = (v: any) => n(v).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** Grams are how stock is kept; kilos are how people talk about it. */
const kg = (v: any, unit: string | null) =>
  // Keeps the sign: "-4,000" with "4 kg" under it reads as a different number.
  normaliseUnit(unit) === 'g' && Math.abs(n(v)) >= 1000
    ? `${(n(v) / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 })} kg`
    : null;

/** What came in and what went out, from the buckets that make them up. */
const inOut = (r: Row) => {
  let into = 0, out = 0;
  BUCKETS.forEach((b) => {
    if (b.key === 'rebased') return; // not a movement; it is the correction
    const v = n(r[b.key]);
    if (v > 0) into += v; else out += Math.abs(v);
  });
  return { into, out };
};

const today = () => new Date();

/** The periods a distributor actually asks about. */
function periodRange(key: string): { from: Date; to: Date } | null {
  const d = today();
  switch (key) {
    case 'today': return { from: d, to: d };
    case 'yesterday': { const y = subDays(d, 1); return { from: y, to: y }; }
    case 'this_week': return { from: startOfWeek(d, { weekStartsOn: 1 }), to: d };
    case 'last_week': {
      const s = startOfWeek(subDays(d, 7), { weekStartsOn: 1 });
      return { from: s, to: endOfWeek(s, { weekStartsOn: 1 }) };
    }
    case 'this_month': return { from: startOfMonth(d), to: d };
    case 'last_month': {
      const s = startOfMonth(subDays(startOfMonth(d), 1));
      return { from: s, to: endOfMonth(s) };
    }
    case 'last_30': return { from: subDays(d, 29), to: d };
    default: return null; // custom
  }
}

const PERIODS = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'this_week', label: 'This week' },
  { value: 'last_week', label: 'Last week' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'last_30', label: 'Last 30 days' },
  { value: 'custom', label: 'Custom dates' },
];

const ALL_WAREHOUSES = '__all__';

const StockMovement = () => {
  const distributorId = localStorage.getItem('distributor_id');
  const { warehouses } = useWarehouses(distributorId);

  const [rows, setRows] = useState<Row[]>([]);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [period, setPeriod] = useState('today');
  const [from, setFrom] = useState(format(today(), 'yyyy-MM-dd'));
  const [to, setTo] = useState(format(today(), 'yyyy-MM-dd'));
  const [warehouseId, setWarehouseId] = useState<string>(ALL_WAREHOUSES);
  const [onlyMoved, setOnlyMoved] = useState(false);
  const [page, setPage] = useState(0);
  const [detailed, setDetailed] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  /* Typed straight away, sent to the server a moment later. Searching is a
     round trip now, so firing one per keystroke would be a request per
     letter. */
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  /* A preset drives the dates; "Custom dates" leaves them to the person. */
  useEffect(() => {
    const r = periodRange(period);
    if (r) {
      setFrom(format(r.from, 'yyyy-MM-dd'));
      setTo(format(r.to, 'yyyy-MM-dd'));
    }
  }, [period]);

  /* Any change of filter puts you back on the first page: page 4 of the old
     result is not page 4 of the new one. An open row belonged to the old
     result too. */
  useEffect(() => {
    setPage(0);
    setExpanded(new Set());
  }, [from, to, warehouseId, onlyMoved, debouncedSearch]);

  /** The arguments every call shares, so the table, the totals and the export
   *  can never be looking at different things. */
  const args = useMemo(() => ({
    p_distributor_id: distributorId,
    p_from: from,
    p_to: to,
    p_warehouse_id: warehouseId === ALL_WAREHOUSES ? null : warehouseId,
    p_search: debouncedSearch || null,
    p_only_moved: onlyMoved,
  }), [distributorId, from, to, warehouseId, debouncedSearch, onlyMoved]);

  const load = useCallback(async () => {
    if (!distributorId) { setLoading(false); return; }
    if (from > to) { setError('The start date is after the end date.'); setRows([]); return; }
    setLoading(true); setError(null);

    const [page_, totals_] = await Promise.all([
      supabase.rpc('distributor_stock_movement' as any, {
        ...args, p_limit: PAGE_SIZE, p_offset: page * PAGE_SIZE,
      }),
      supabase.rpc('distributor_stock_movement_totals' as any, args),
    ]);

    if (page_.error || totals_.error) {
      setError((page_.error ?? totals_.error)!.message);
      setRows([]); setTotals(null); setLoading(false); return;
    }
    setRows(((page_.data as any[]) ?? []) as Row[]);
    setTotals((totals_.data as any) ?? null);
    setLoading(false);
  }, [distributorId, from, to, args, page]);

  useEffect(() => { load(); }, [load]);

  const totalRows = totals?.products ?? 0;
  const pageCount = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
  const firstShown = totalRows === 0 ? 0 : page * PAGE_SIZE + 1;
  const lastShown = Math.min(totalRows, page * PAGE_SIZE + rows.length);
  const flags = totals?.flags ?? { negative: 0, rebased: 0, unit_changed: 0 };
  const warehouseName = warehouses.find((w) => w.id === warehouseId)?.name ?? null;

  const toggleRow = (id: string) => setExpanded((prev) => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  /** Exports the whole result, not the page you happen to be looking at, and
   *  always the full breakdown whichever view is on screen. */
  const handleExport = async () => {
    setExporting(true);
    const { data, error: e } = await supabase.rpc('distributor_stock_movement' as any, {
      ...args, p_limit: 100000, p_offset: 0,
    });
    setExporting(false);
    if (e) { toast.error(e.message); return; }
    const all = ((data as any[]) ?? []) as Row[];
    if (all.length === 0) { toast.error('Nothing to export'); return; }

    const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [
      ['From', 'To', 'Warehouse', 'Product', 'Unit', 'Opening',
       ...BUCKETS.map((b) => b.label), 'Closing', 'Entries', 'Warehouses'].join(','),
      ...all.map((r) => [
        from, to, esc(warehouseName ?? 'All warehouses'),
        esc(r.product_name), esc(normaliseUnit(r.unit)), n(r.opening),
        ...BUCKETS.map((b) => n(r[b.key])),
        n(r.closing), n(r.entries), n(r.warehouses),
      ].join(',')),
    ].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `stock-movement-${from}-to-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${all.length} products`);
  };

  if (!distributorId) {
    return (
      <Card><CardContent className="py-12 text-center">
        <Scale className="h-10 w-10 mx-auto text-muted-foreground mb-3" />
        <p className="font-medium">No distributor in this session</p>
      </CardContent></Card>
    );
  }

  /** A figure with its kilo reading under it, for the detailed grid. */
  const cell = (v: any, unit: string | null, tone?: string) => {
    const k = kg(v, unit);
    return (
      <TableCell className={cn('text-xs text-right tabular-nums whitespace-nowrap', tone)}>
        {n(v) === 0 ? <span className="text-muted-foreground">—</span> : fmt(v)}
        {k && n(v) !== 0 && (
          <div className="text-[10px] font-normal text-muted-foreground">{k}</div>
        )}
      </TableCell>
    );
  };

  /** The product cell, shared by both views. */
  const productCell = (r: Row) => (
    <>
      <div className="font-medium flex items-center gap-1.5">
        {r.product_name}
        {r.unit_changed && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span><Info className="h-3 w-3 text-amber-600" /></span>
            </TooltipTrigger>
            <TooltipContent className="max-w-[250px]">
              This product changed unit during the period, so opening and closing
              are not measured in the same unit.
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      <div className="text-muted-foreground">
        {normaliseUnit(r.unit) || '—'}
        {n(r.entries) === 0
          ? ' · no movement'
          : ` · ${r.entries} ${r.entries === 1 ? 'entry' : 'entries'}`}
        {n(r.warehouses) > 1 && ` · ${r.warehouses} warehouses`}
      </div>
    </>
  );

  const emptyState = (cols: number) => (
    <TableRow><TableCell colSpan={cols} className="text-center py-12">
      <Scale className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
      <p className="font-medium text-sm">Nothing to show for these dates</p>
      <p className="text-xs text-muted-foreground mt-1">
        {onlyMoved
          ? 'Nothing moved. Turn off “Only what moved” to see standing balances.'
          : 'Try a wider date range.'}
      </p>
    </TableCell></TableRow>
  );

  const loadingState = (cols: number) => (
    <TableRow><TableCell colSpan={cols}
      className="text-center py-12 text-sm text-muted-foreground">
      Working out opening and closing…
    </TableCell></TableRow>
  );

  return (
    <TooltipProvider delayDuration={200}>
      <div className="space-y-4 pb-12">
        <div className="dms-page-header flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Scale className="h-6 w-6 text-primary" /> Stock Movement
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              What you started with, what moved, what you ended with — for any day, week or month.
            </p>
          </div>
          <Button variant="outline" onClick={handleExport} disabled={exporting || totalRows === 0}>
            <Download className="h-4 w-4 mr-1.5" />
            {exporting ? 'Preparing…' : 'Export'}
          </Button>
        </div>

        {/* Two groups of controls, two homes. These set WHICH FIGURES EXIST --
            the dates and the warehouse -- so they sit at the top and govern the
            summary cards too. The ones that only sift the table (search, only
            what moved, all columns) now sit on the table itself, directly above
            the columns they act on. */}
        <Card>
          <CardContent className="p-3 space-y-2">
            <div className="flex flex-col lg:flex-row lg:items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground shrink-0 lg:w-16">
                Period
              </span>
              <Select value={period} onValueChange={setPeriod}>
                <SelectTrigger className="w-full lg:w-[170px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PERIODS.map((p) => (
                    <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {/* The dates stay visible and editable even on a preset, so it is
                  always obvious which days the figures cover. */}
              <div className="flex items-center gap-2">
                <Input type="date" value={from} className="w-[150px]"
                  onChange={(e) => { setPeriod('custom'); setFrom(e.target.value); }} />
                <span className="text-xs text-muted-foreground">to</span>
                <Input type="date" value={to} className="w-[150px]"
                  onChange={(e) => { setPeriod('custom'); setTo(e.target.value); }} />
              </div>
              <Select value={warehouseId} onValueChange={setWarehouseId}>
                <SelectTrigger className="w-full lg:w-[200px]">
                  <WarehouseIcon className="h-3.5 w-3.5 mr-1 shrink-0 text-muted-foreground" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_WAREHOUSES}>All warehouses</SelectItem>
                  {warehouses.map((w) => (
                    <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {/* Which warehouse you are reading is a fact about the figures, so
                it is stated beside them rather than only inside a dropdown. */}
            {warehouseName && (
              <div className="flex items-center gap-2 pt-0.5">
                <Badge variant="secondary" className="gap-1.5 font-normal">
                  <WarehouseIcon className="h-3 w-3" />
                  {warehouseName} only
                  <button onClick={() => setWarehouseId(ALL_WAREHOUSES)}
                    aria-label="Show all warehouses"
                    className="ml-0.5 rounded-sm hover:bg-background/60">
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
                <span className="text-xs text-muted-foreground">
                  Every figure below counts this warehouse alone.
                </span>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="grid gap-3 sm:grid-cols-2 items-stretch">
          {!totals || totals.units.length === 0 ? (
            <Card className="sm:col-span-2"><CardContent className="p-4">
              <p className="text-xs text-muted-foreground">No stock in this period.</p>
            </CardContent></Card>
          ) : totals.units.map((t) => {
            const net = n(t.closing) - n(t.opening);
            const moved = n(t.in) !== 0 || n(t.out) !== 0;
            /* Both bars are drawn against the same yardstick, so the longer
               one really is the bigger movement. Scaled to their own values
               they would always look equal. */
            const scale = Math.max(n(t.in), n(t.out)) || 1;

            /* One grid, three columns: label, figure, reading. In and Out
               then line up as columns instead of each starting wherever its
               own text happens to end. */
            const flow = (
              label: 'In' | 'Out', value: number, parts: Part[],
              tone: string, bar: string,
            ) => (
              <div className="grid grid-cols-[2.25rem_1fr_auto] items-baseline gap-x-2 gap-y-1">
                <span className={cn('text-[11px]', tone)}>{label}</span>
                <span className={cn('text-base font-semibold tabular-nums', tone)}>
                  {label === 'In' ? '+' : '−'}{fmt(value)}
                </span>
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  {kg(value, t.unit) ?? ''}
                </span>
                <div className="col-start-2 col-span-2 h-1.5 rounded-full bg-muted overflow-hidden">
                  <div className={cn('h-full rounded-full', bar)}
                    style={{ width: `${Math.max(2, (value / scale) * 100)}%` }} />
                </div>
                {parts.length > 0 && (
                  /* Nine thousand in is a delivery or a shunt from your own
                     other warehouse, and those are not the same news. */
                  <p className="col-start-2 col-span-2 text-[11px] text-muted-foreground leading-relaxed">
                    {parts.map((pt, i) => (
                      <span key={pt.label}>
                        {i > 0 && <span className="opacity-50"> · </span>}
                        {pt.label} <span className="font-medium text-foreground/80 tabular-nums">
                          {fmt(pt.qty)}
                        </span>
                      </span>
                    ))}
                  </p>
                )}
              </div>
            );

            return (
              /* h-full + a flex column: the two cards end level even when one
                 has a breakdown line the other does not. Each band is the same
                 band in both cards, so the eye can compare across them. */
              <Card key={t.unit} className="overflow-hidden h-full">
                <CardContent className="p-0 h-full flex flex-col">
                  <div className="flex items-start justify-between gap-3 border-b bg-muted/30 px-4 py-2.5">
                    <p className="text-xs text-muted-foreground min-w-0">
                      Everything measured in <b className="text-foreground">{t.unit}</b>
                      <span className="opacity-70">
                        {' · '}{t.products} {t.products === 1 ? 'product' : 'products'}
                        {n(t.entries) > 0 && ` · ${t.entries} ${t.entries === 1 ? 'entry' : 'entries'}`}
                      </span>
                    </p>
                    <div className="text-right shrink-0 leading-tight">
                      {net === 0 ? (
                        <span className="text-xs text-muted-foreground">no net change</span>
                      ) : (
                        <>
                          <p className={cn('text-sm font-bold tabular-nums',
                            net > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive')}>
                            {net > 0 ? '+' : '−'}{fmt(Math.abs(net))}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {kg(Math.abs(net), t.unit) ?? 'on the period'}
                          </p>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Fixed three columns rather than a flex row: Opening sits at
                      the same x in every card, and so does Closing. */}
                  <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Opening</p>
                      <p className="text-2xl font-bold tabular-nums leading-tight">{fmt(t.opening)}</p>
                      <p className="text-[10px] text-muted-foreground h-3.5">
                        {kg(t.opening, t.unit) ?? ''}
                      </p>
                    </div>
                    <ArrowRight className="h-5 w-5 text-muted-foreground/50 shrink-0" />
                    <div className="min-w-0 text-right">
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Closing</p>
                      <p className="text-2xl font-bold tabular-nums leading-tight">{fmt(t.closing)}</p>
                      <p className="text-[10px] text-muted-foreground h-3.5">
                        {kg(t.closing, t.unit) ?? ''}
                      </p>
                    </div>
                  </div>

                  {/* "+0 −0" was two figures saying nothing. Say the nothing. */}
                  {!moved ? (
                    <div className="border-t px-4 py-3 flex-1 flex items-center">
                      <p className="text-xs text-muted-foreground">
                        Nothing moved in this period — closing is the opening balance.
                      </p>
                    </div>
                  ) : (
                    <div className="border-t px-4 py-3 flex-1 space-y-3">
                      {flow('In', n(t.in), t.in_parts ?? [],
                        'text-emerald-700 dark:text-emerald-400', 'bg-emerald-600/70')}
                      {flow('Out', n(t.out), t.out_parts ?? [],
                        'text-blue-700 dark:text-blue-400', 'bg-blue-600/70')}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>

        {(flags.negative > 0 || flags.rebased > 0 || flags.unit_changed > 0) && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
            <p className="text-sm">
              {flags.negative > 0 && (
                <><b>{flags.negative}</b> product{flags.negative === 1 ? '' : 's'} close below
                  zero, which should not be possible. </>
              )}
              {flags.rebased > 0 && (
                <><b>{flags.rebased}</b> ended on a balance the movements alone do not explain —
                  open the row to see the <i>Re-based</i> figure. </>
              )}
              {flags.unit_changed > 0 && (
                <><b>{flags.unit_changed}</b> changed unit inside this period, so opening and
                  closing are not in the same unit. </>
              )}
            </p>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
            {error}
          </div>
        )}

        <Card className="overflow-hidden">
          {/* The table's own controls, on the table. The search sits at the left
              edge, over the Product column it filters; the two view switches sit
              at the right, over the figures they change. */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 border-b bg-muted/30 px-3 py-2.5">
            <div className="relative flex-1 min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9 h-9 bg-background" placeholder="Search a product…"
                value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {totalRows > 0 && (
                <span className="hidden md:inline text-xs text-muted-foreground tabular-nums mr-1">
                  {totalRows} {totalRows === 1 ? 'product' : 'products'}
                </span>
              )}
              <Button size="sm" className="h-9 whitespace-nowrap"
                variant={onlyMoved ? 'default' : 'outline'}
                onClick={() => setOnlyMoved((v) => !v)}>
                Only what moved
              </Button>
              {/* The full grid is a choice, not the thing you are given first. */}
              <Button size="sm" className="h-9 whitespace-nowrap"
                variant={detailed ? 'default' : 'outline'}
                onClick={() => setDetailed((v) => !v)}>
                All columns
              </Button>
            </div>
          </div>
          <div className="overflow-x-auto">
            {detailed ? (
              /* ---------------- every column, for anyone who wants the grid ---- */
              <Table>
                <TableHeader>
                  {/* Two tiers: the movement columns are one idea, not nine. */}
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-[10px] uppercase tracking-wider text-muted-foreground/70 border-b-0 pb-0" />
                    <TableHead className="text-[10px] uppercase tracking-wider text-muted-foreground/70 border-b-0 pb-0 text-right">
                      Started
                    </TableHead>
                    <TableHead colSpan={BUCKETS.length}
                      className="text-[10px] uppercase tracking-wider text-muted-foreground/70 border-b-0 pb-0 text-center">
                      What moved
                    </TableHead>
                    <TableHead className="text-[10px] uppercase tracking-wider text-muted-foreground/70 border-b-0 pb-0 text-right">
                      Ended
                    </TableHead>
                  </TableRow>
                  <TableRow>
                    <TableHead className="text-xs sticky left-0 bg-background z-10">Product</TableHead>
                    <TableHead className="text-xs text-right">Opening</TableHead>
                    {BUCKETS.map((b) => (
                      <TableHead key={String(b.key)} className="text-xs text-right whitespace-nowrap">
                        {b.key === 'rebased' ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="inline-flex items-center gap-1 cursor-help">
                                Re-based <Info className="h-3 w-3" />
                              </span>
                            </TooltipTrigger>
                            <TooltipContent className="max-w-[280px]">
                              The part of the closing balance the movements do not account for —
                              a unit correction that re-set the number, or a write-off that was
                              recorded without changing what you own.
                            </TooltipContent>
                          </Tooltip>
                        ) : b.label}
                      </TableHead>
                    ))}
                    <TableHead className="text-xs text-right">Closing</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? loadingState(BUCKETS.length + 3)
                    : rows.length === 0 ? emptyState(BUCKETS.length + 3)
                    : rows.map((r) => (
                      <TableRow key={r.product_id}
                        className={cn(n(r.entries) === 0 && 'opacity-60')}>
                        <TableCell className="text-xs sticky left-0 bg-background z-10">
                          {productCell(r)}
                        </TableCell>
                        {cell(r.opening, r.unit, 'font-medium')}
                        {BUCKETS.map((b) => (
                          <Fragment key={String(b.key)}>{cell(r[b.key], r.unit, b.tone)}</Fragment>
                        ))}
                        <TableCell className={cn(
                          'text-xs text-right tabular-nums font-bold whitespace-nowrap',
                          n(r.closing) < 0 && 'text-destructive')}>
                          {fmt(r.closing)}
                          {kg(r.closing, r.unit) && (
                            <div className="text-[10px] font-normal text-muted-foreground">
                              {kg(r.closing, r.unit)}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            ) : (
              /* ---------------- the question, in five columns ------------------ */
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs w-8" />
                    <TableHead className="text-xs">Product</TableHead>
                    <TableHead className="text-xs text-right">Opening</TableHead>
                    <TableHead className="text-xs text-right">In</TableHead>
                    <TableHead className="text-xs text-right">Out</TableHead>
                    <TableHead className="text-xs text-right">Closing</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? loadingState(6)
                    : rows.length === 0 ? emptyState(6)
                    : rows.map((r) => {
                      const { into, out } = inOut(r);
                      const moved = n(r.entries) > 0;
                      const net = n(r.closing) - n(r.opening);
                      const open = expanded.has(r.product_id);
                      const parts = BUCKETS.filter((b) => n(r[b.key]) !== 0);
                      return (
                        <Fragment key={r.product_id}>
                          <TableRow
                            onClick={() => moved && toggleRow(r.product_id)}
                            className={cn(
                              !moved && 'opacity-60',
                              moved && 'cursor-pointer',
                              open && 'bg-muted/40 border-b-0')}>
                            <TableCell className="pr-0">
                              {moved && (
                                <ChevronDown className={cn(
                                  'h-4 w-4 text-muted-foreground transition-transform',
                                  !open && '-rotate-90')} />
                              )}
                            </TableCell>
                            <TableCell className="text-xs">{productCell(r)}</TableCell>
                            <TableCell className="text-sm text-right tabular-nums font-medium whitespace-nowrap">
                              {fmt(r.opening)}
                              {kg(r.opening, r.unit) && (
                                <div className="text-[10px] font-normal text-muted-foreground">
                                  {kg(r.opening, r.unit)}
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="text-sm text-right tabular-nums whitespace-nowrap text-emerald-700 dark:text-emerald-400">
                              {into === 0 ? <span className="text-muted-foreground">—</span> : `+${fmt(into)}`}
                            </TableCell>
                            <TableCell className="text-sm text-right tabular-nums whitespace-nowrap text-blue-700 dark:text-blue-400">
                              {out === 0 ? <span className="text-muted-foreground">—</span> : `−${fmt(out)}`}
                            </TableCell>
                            <TableCell className={cn(
                              'text-sm text-right tabular-nums font-bold whitespace-nowrap',
                              n(r.closing) < 0 && 'text-destructive')}>
                              {fmt(r.closing)}
                              {kg(r.closing, r.unit) && (
                                <div className="text-[10px] font-normal text-muted-foreground">
                                  {kg(r.closing, r.unit)}
                                </div>
                              )}
                              {net !== 0 && (
                                <div className={cn('text-[10px] font-semibold',
                                  net > 0 ? 'text-emerald-700 dark:text-emerald-400'
                                          : 'text-destructive')}>
                                  {net > 0 ? '+' : '−'}{fmt(Math.abs(net))} on the period
                                </div>
                              )}
                            </TableCell>
                          </TableRow>
                          {open && (
                            <TableRow className="bg-muted/40 hover:bg-muted/40">
                              <TableCell />
                              <TableCell colSpan={5} className="pt-0 pb-4">
                                {/* Only the kinds that actually happened. A dash
                                    in every other column was never information. */}
                                <div className="flex flex-wrap gap-x-6 gap-y-2">
                                  {parts.map((b) => (
                                    <div key={String(b.key)}>
                                      <p className="text-[11px] text-muted-foreground">{b.label}</p>
                                      <p className={cn('text-sm font-semibold tabular-nums', b.tone)}>
                                        {fmt(r[b.key])}
                                        {kg(r[b.key], r.unit) && (
                                          <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                                            {kg(r[b.key], r.unit)}
                                          </span>
                                        )}
                                      </p>
                                    </div>
                                  ))}
                                </div>
                              </TableCell>
                            </TableRow>
                          )}
                        </Fragment>
                      );
                    })}
                </TableBody>
              </Table>
            )}
          </div>
        </Card>

        {totalRows > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              Showing <b>{firstShown}–{lastShown}</b> of <b>{totalRows}</b> products
              {!detailed && <> · open a row to see what moved</>}
            </p>
            {pageCount > 1 && (
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={page === 0 || loading}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}>
                  <ChevronLeft className="h-4 w-4 mr-1" /> Previous
                </Button>
                <span className="text-xs text-muted-foreground tabular-nums">
                  Page {page + 1} of {pageCount}
                </span>
                <Button variant="outline" size="sm"
                  disabled={page + 1 >= pageCount || loading}
                  onClick={() => setPage((p) => p + 1)}>
                  Next <ChevronRight className="h-4 w-4 ml-1" />
                </Button>
              </div>
            )}
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          In and Out add up the movements behind them, and every movement is in one of them.
          Opening and closing are read from the stock ledger at warehouse level and summed, so
          they agree with Stock Overview — which is why a row can end on a figure In and Out alone
          do not explain, and the difference is shown as <i>Re-based</i>. Totals and the export
          cover every product that matches the filters, not only the page on screen.
        </p>
      </div>
    </TooltipProvider>
  );
};

export default StockMovement;
