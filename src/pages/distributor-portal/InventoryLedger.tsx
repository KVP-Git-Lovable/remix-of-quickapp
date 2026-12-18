/**
 * The distributor's inventory ledger.
 *
 * Three things this screen now gets right that it did not before.
 *
 * Filtering, paging and totals happen in the database. It used to pull 2,000
 * rows and work everything out here, which is correct only while a distributor
 * has fewer than 2,000 movements. Past that the list lost its tail and the
 * totals above it were computed over the truncated set, under-reporting in
 * silence. The list now pages by keyset and the totals are an aggregate over
 * the whole filtered range, so page 500 costs what page 1 costs and the
 * figures mean what they say.
 *
 * "Stock in" and "stock out" follow what the movement DID, not its sign.
 * Marking goods damaged, reserving them or correcting the unit they are
 * recorded in moves nothing in or out of the warehouse. Counting those by sign
 * reported 616 KG of receipts for this distributor against 14.7 KG that
 * actually arrived -- the rest was unit corrections.
 *
 * Quantities are grouped by unit family and never added across families, and
 * the family is resolved from the product rather than from the row's own unit
 * text, because 105 opening-stock rows claim 'pcs' for goods held in grams.
 */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, subDays } from 'date-fns';
import {
  ArrowLeft, BookOpen, Download, Search, TrendingUp, TrendingDown,
  Layers, Scale, AlertTriangle, X, Loader2, RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import {
  useInventoryLedger, EMPTY_FILTERS, EFFECT_LABEL, EFFECT_TONE,
  toDisplay, type LedgerRow,
} from '@/hooks/useInventoryLedger';

const PRESETS = [
  { value: '7',   label: 'Last 7 days' },
  { value: '30',  label: 'Last 30 days' },
  { value: '90',  label: 'Last 90 days' },
  { value: '365', label: 'Last 12 months' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom range' },
];

const ALL = '__all__';

const InventoryLedger = () => {
  const navigate = useNavigate();
  const distributorId = localStorage.getItem('distributor_id');
  const [preset, setPreset] = useState('30');
  const [exporting, setExporting] = useState(false);

  const {
    filters, setFilters, rows, summary, options, totals,
    loading, loadingMore, hasMore, error, loadMore, reload,
    fetchAllForExport, activeFilterCount,
  } = useInventoryLedger(distributorId);

  const applyPreset = (v: string) => {
    setPreset(v);
    if (v === 'custom') return;                       // let them pick the dates
    setFilters((f) => ({
      ...f,
      from: v === 'all' ? null : format(subDays(new Date(), Number(v)), 'yyyy-MM-dd'),
      to: null,
    }));
  };

  const set = <K extends keyof typeof filters>(k: K, v: (typeof filters)[K]) =>
    setFilters((f) => ({ ...f, [k]: v }));

  const clearAll = () => { setPreset('30'); setFilters({
    ...EMPTY_FILTERS, from: format(subDays(new Date(), 30), 'yyyy-MM-dd') }); };

  const handleExport = async () => {
    setExporting(true);
    try {
      const { rows: all, truncated } = await fetchAllForExport();
      if (all.length === 0) { toast.info('Nothing to export in this range'); return; }
      const head = [
        'Date', 'Time', 'Product', 'Warehouse', 'What happened', 'Effect',
        'Movement', 'Unit', 'Balance after', 'Reference', 'Batch', 'Expiry',
        'Entered by', 'Note',
      ];
      const esc = (s: unknown) => `"${String(s ?? '').replace(/"/g, '""')}"`;
      const body = all.map((r) => [
        format(new Date(r.created_at), 'yyyy-MM-dd'),
        format(new Date(r.created_at), 'HH:mm'),
        r.product_name, r.warehouse_name, r.type_label, EFFECT_LABEL[r.effect] ?? r.effect,
        // Exported in the unit a person reads, with the unit in its own column
        // so a spreadsheet can still total it.
        toDisplay(r.movement, r.per_display, r.decimals),
        r.display_unit,
        toDisplay(r.running_balance, r.per_display, r.decimals),
        r.reference_number, r.batch_number, r.expiry_date,
        r.created_by_name, r.notes,
      ].map(esc).join(','));
      const blob = new Blob([[head.map(esc).join(','), ...body].join('\n')],
        { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `inventory-ledger-${format(new Date(), 'yyyy-MM-dd')}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast.success(
        truncated
          ? `Exported the first ${all.length.toLocaleString('en-IN')} entries — narrow the range for the rest`
          : `Exported ${all.length.toLocaleString('en-IN')} entries`);
    } catch (e: any) {
      toast.error(e?.message || 'Could not export');
    } finally {
      setExporting(false);
    }
  };

  /* One tile per unit family. A distributor holding powder in KG and bottles
     in pieces has two separate answers, not one blended number. */
  const tiles = useMemo(() => summary.map((s) => ({
    key: s.unit_category,
    unit: s.display_unit,
    stockIn: Number(s.stock_in || 0),
    stockOut: Number(s.stock_out || 0),
    internal: Number(s.internal || 0),
    net: Number(s.net || 0),
    dp: s.decimals,
  })), [summary]);

  const n = (v: number, dp: number) => v.toLocaleString('en-IN', { maximumFractionDigits: dp });

  return (
    <div className="space-y-4 pb-12">
      <div className="dms-page-header flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <Button variant="ghost" size="icon" onClick={() => navigate(-1)}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <BookOpen className="h-6 w-6 text-primary" /> Inventory Ledger
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              Every movement in and out of your stock, newest first.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={preset} onValueChange={applyPreset}>
            <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              {PRESETS.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="ghost" size="icon" onClick={reload} title="Refresh">
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
          </Button>
          <Button variant="outline" onClick={handleExport} disabled={exporting || totals.entries === 0}>
            {exporting
              ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
              : <Download className="h-4 w-4 mr-1.5" />}
            Export
          </Button>
        </div>
      </div>

      {preset === 'custom' && (
        <Card><CardContent className="p-3 flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-xs text-muted-foreground mb-1">From</label>
            <Input type="date" className="w-[170px]" value={filters.from ?? ''}
                   onChange={(e) => set('from', e.target.value || null)} />
          </div>
          <div>
            <label className="block text-xs text-muted-foreground mb-1">To</label>
            <Input type="date" className="w-[170px]" value={filters.to ?? ''}
                   onChange={(e) => set('to', e.target.value || null)} />
          </div>
          <p className="text-xs text-muted-foreground pb-2">
            Both ends are included. Leave either blank for open-ended.
          </p>
        </CardContent></Card>
      )}

      {error && (
        <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700
                        dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          Could not load the ledger: {error}
        </div>
      )}

      {/* Totals over the whole filtered range, not just the rows on screen. */}
      {loading && tiles.length === 0 ? (
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
          {[0,1,2,3].map(i => <Skeleton key={i} className="h-24" />)}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {tiles.map((t) => (
            <Card key={t.key}>
              <CardContent className="p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">{t.key}</span>
                  <Badge variant="outline" className="text-[10px]">{t.unit}</Badge>
                </div>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <p className="text-xs text-muted-foreground flex items-center gap-1">
                      <TrendingUp className="h-3.5 w-3.5 text-emerald-600" /> Came in
                    </p>
                    <p className="text-lg font-bold tabular-nums">{n(t.stockIn, t.dp)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground flex items-center gap-1">
                      <TrendingDown className="h-3.5 w-3.5 text-blue-600" /> Went out
                    </p>
                    <p className="text-lg font-bold tabular-nums">{n(t.stockOut, t.dp)}</p>
                  </div>
                </div>
                <div className="pt-2 border-t flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">Net change</span>
                  <span className={cn('tabular-nums font-medium',
                    t.net > 0 ? 'text-emerald-600' : t.net < 0 ? 'text-blue-600' : '')}>
                    {t.net > 0 ? '+' : ''}{n(t.net, t.dp)} {t.unit}
                  </span>
                </div>
                {t.internal > 0 && (
                  /* Stock that stayed put and only changed state. Shown apart
                     so it can never be mistaken for a receipt or an issue. */
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">Changed state only</span>
                    <span className="tabular-nums">{n(t.internal, t.dp)} {t.unit}</span>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
          <Card>
            <CardContent className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <Scale className="h-3.5 w-3.5" /> Entries
                </span>
                <span className="text-lg font-bold tabular-nums">
                  {totals.entries.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5" /> Products moved
                </span>
                <span className="text-lg font-bold tabular-nums">{totals.products}</span>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {(totals.unclassified > 0 || totals.missing > 0) && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
          <p className="text-sm">
            {totals.unclassified > 0 && (
              <><b>{totals.unclassified}</b> entr{totals.unclassified === 1 ? 'y carries' : 'ies carry'} a
                movement type this system has not been taught, so {totals.unclassified === 1 ? 'it is' : 'they are'} classified
                by the sign of the quantity alone. </>
            )}
            {totals.missing > 0 && (
              <><b>{totals.missing}</b> entr{totals.missing === 1 ? 'y has' : 'ies have'} no
                quantity recorded at all. </>
            )}
            Worth raising with your company contact.
          </p>
        </div>
      )}

      <Card>
        <CardContent className="p-3 space-y-2">
          <div className="flex flex-col lg:flex-row gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9" placeholder="Search product, reference, batch or note…"
                     value={filters.search}
                     onChange={(e) => set('search', e.target.value)} />
            </div>
            <Select value={filters.effect ?? ALL}
                    onValueChange={(v) => set('effect', v === ALL ? null : v as any)}>
              <SelectTrigger className="w-full lg:w-[170px]"><SelectValue placeholder="All movements" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All movements</SelectItem>
                <SelectItem value="in">Came in</SelectItem>
                <SelectItem value="out">Went out</SelectItem>
                <SelectItem value="internal">Changed state</SelectItem>
              </SelectContent>
            </Select>
            <Select value={filters.warehouseId ?? ALL}
                    onValueChange={(v) => set('warehouseId', v === ALL ? null : v)}>
              <SelectTrigger className="w-full lg:w-[180px]"><SelectValue placeholder="All warehouses" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All warehouses</SelectItem>
                {(options.warehouses || []).map((w: any) => (
                  <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={filters.productId ?? ALL}
                    onValueChange={(v) => set('productId', v === ALL ? null : v)}>
              <SelectTrigger className="w-full lg:w-[190px]"><SelectValue placeholder="All products" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All products</SelectItem>
                {(options.products || []).map((p: any) => (
                  <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {(options.batches || []).length > 0 && (
              <Select value={filters.batch ?? ALL}
                      onValueChange={(v) => set('batch', v === ALL ? null : v)}>
                <SelectTrigger className="w-full lg:w-[180px]"><SelectValue placeholder="All batches" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All batches</SelectItem>
                  {(options.batches || []).map((b: string) => (
                    <SelectItem key={b} value={b}>{b}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {activeFilterCount > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {activeFilterCount} filter{activeFilterCount === 1 ? '' : 's'} applied
              </span>
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={clearAll}>
                <X className="h-3 w-3 mr-1" /> Clear
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto max-w-full">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  <th className="text-left font-medium py-2.5 px-3">When</th>
                  <th className="text-left font-medium py-2.5 px-3">Product</th>
                  <th className="text-left font-medium py-2.5 px-3">What happened</th>
                  <th className="text-right font-medium py-2.5 px-3">Movement</th>
                  <th className="text-right font-medium py-2.5 px-3">Balance after</th>
                  <th className="text-left font-medium py-2.5 px-3">Reference</th>
                  <th className="text-left font-medium py-2.5 px-3">Batch</th>
                  <th className="text-left font-medium py-2.5 px-3">Note</th>
                </tr>
              </thead>
              <tbody>
                {loading && rows.length === 0 ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <tr key={i} className="border-b last:border-0">
                      <td colSpan={8} className="px-3 py-3"><Skeleton className="h-5 w-full" /></td>
                    </tr>
                  ))
                ) : rows.length === 0 ? (
                  <tr><td colSpan={8} className="px-3 py-10 text-center text-sm text-muted-foreground">
                    No movements match these filters.
                  </td></tr>
                ) : rows.map((r: LedgerRow) => (
                  <tr key={r.id} className="border-b last:border-0 align-top hover:bg-muted/40">
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div>{format(new Date(r.created_at), 'dd MMM yyyy')}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {format(new Date(r.created_at), 'HH:mm')}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium">{r.product_name || '—'}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {r.warehouse_name || 'No warehouse'}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge variant="outline" className={cn('text-[11px]', EFFECT_TONE[r.effect])}>
                        {r.type_label}
                      </Badge>
                      {!r.type_known && (
                        <div className="text-[11px] text-amber-600 mt-0.5">not recognised</div>
                      )}
                    </td>
                    <td className={cn('px-3 py-2.5 text-right tabular-nums whitespace-nowrap',
                                      EFFECT_TONE[r.effect])}>
                      {r.movement === null ? '—' : (
                        <>
                          {Number(r.movement) > 0 ? '+' : ''}
                          {toDisplay(r.movement, r.per_display, r.decimals)}{' '}
                          <span className="text-[11px] text-muted-foreground">{r.display_unit}</span>
                        </>
                      )}
                      {/* State changes move nothing; saying so stops the column
                          reading as stock that left the building. */}
                      {r.effect === 'internal' && (
                        <div className="text-[10px] text-muted-foreground">state only</div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                      {r.running_balance === null ? '—'
                        : <>{toDisplay(r.running_balance, r.per_display, r.decimals)}{' '}
                            <span className="text-[11px] text-muted-foreground">{r.display_unit}</span></>}
                    </td>
                    <td className="px-3 py-2.5 text-xs">{r.reference_number || '—'}</td>
                    <td className="px-3 py-2.5 text-xs">
                      {r.batch_number || '—'}
                      {r.expiry_date && (
                        <div className="text-[11px] text-muted-foreground">
                          exp {format(new Date(r.expiry_date), 'dd MMM yy')}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-muted-foreground max-w-[260px]">
                      {r.notes || '—'}
                      {r.created_by_name && (
                        <div className="text-[11px] mt-0.5">by {r.created_by_name}</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {hasMore && (
            <div className="p-3 border-t flex justify-center">
              <Button variant="outline" size="sm" onClick={loadMore} disabled={loadingMore}>
                {loadingMore && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                Load more
              </Button>
            </div>
          )}
          {!hasMore && rows.length > 0 && (
            <div className="p-3 border-t text-center text-xs text-muted-foreground">
              {/* Only claim to be showing everything when the count agrees.
                  "Showing all 6 of 42" is the kind of line that teaches people
                  to stop trusting the screen. */}
              {rows.length >= totals.entries
                ? <>Showing all {totals.entries.toLocaleString('en-IN')} entries in this range.</>
                : <>Showing {rows.length.toLocaleString('en-IN')} of{' '}
                   {totals.entries.toLocaleString('en-IN')} entries in this range.</>}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default InventoryLedger;
