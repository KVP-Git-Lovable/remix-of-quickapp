import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  Package, Truck, ChevronDown, ChevronRight, RefreshCw, AlertTriangle, Boxes,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Link } from 'react-router-dom';

/**
 * Van stock, for the distributor whose vans they are.
 *
 * This existed only in the company admin panel, which meant the person who
 * actually loads the van each morning could not see what was on it. The data
 * is unchanged; RLS scopes van_stock and van_stock_items through
 * vans.distributor_id.
 *
 * Scoped through the VAN, deliberately, not through van_stock.distributor_id:
 * that column is populated on a minority of rows, so keying on it would show a
 * distributor a fraction of its own stock and look like missing data.
 */

interface Item {
  id: string;
  product_name: string | null;
  unit: string | null;
  start_qty: number | null;
  ordered_qty: number | null;
  returned_qty: number | null;
  left_qty: number | null;
  counted_qty: number | null;
}

interface Day {
  id: string;
  van_id: string;
  stock_date: string;
  status: string | null;
  user_id: string | null;
  start_km: number | null;
  end_km: number | null;
  variance_reason: string | null;
  registration: string;
  make_model: string | null;
  rep_name: string | null;
  items: Item[];
}

const PERIODS = [
  { value: '30', label: 'Last 30 days', days: 30 },
  { value: '90', label: 'Last 90 days', days: 90 },
  { value: 'all', label: 'All time', days: null as number | null },
];

const n = (v: number | null | undefined) => Number(v ?? 0);

const fmt = (v: number | null | undefined) =>
  n(v).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** Quantity with the unit it was recorded in, which is the only honest form. */
const qty = (v: number | null | undefined, unit: string | null) =>
  `${fmt(v)}${unit ? ` ${unit}` : ''}`;

/** A van-day is still open until it has been closed and settled. */
const isOpen = (d: Day) => (d.status ?? '').toLowerCase() !== 'closed'
                        && (d.status ?? '').toLowerCase() !== 'settled';

const statusLabel = (s: string | null) => {
  const v = (s ?? '').toLowerCase();
  if (v === 'closed') return 'Closed';
  if (v === 'settled') return 'Settled';
  if (v === 'active' || v === 'open') return 'Out on the road';
  return s ? s.replace(/_/g, ' ') : 'Unknown';
};

const VanStockPortal = () => {
  const distributorId = localStorage.getItem('distributor_id');
  const [days, setDays] = useState<Day[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState('30');
  const [vanFilter, setVanFilter] = useState('all');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!distributorId) { setLoading(false); return; }
    setLoading(true);
    setError(null);

    const p = PERIODS.find((x) => x.value === period);
    const from = p?.days == null
      ? null
      : new Date(Date.now() - p.days * 86400000).toISOString().slice(0, 10);

    /* vans is embedded rather than filtered client-side so that the
       registration number arrives with the row; the FK van_stock.van_id ->
       vans makes the embed resolvable. RLS already restricts this to our own
       vans, and !inner drops any row whose van we cannot see. */
    let q = supabase
      .from('van_stock')
      .select('id, van_id, stock_date, status, user_id, start_km, end_km, variance_reason, vans!inner(registration_number, make_model, distributor_id), van_stock_items(id, product_name, unit, start_qty, ordered_qty, returned_qty, left_qty, counted_qty)')
      .eq('vans.distributor_id', distributorId)
      .order('stock_date', { ascending: false })
      .limit(500);

    if (from) q = q.gte('stock_date', from);

    const { data, error: e } = await q;
    if (e) { setError(e.message); setDays([]); setLoading(false); return; }

    const rows = (data ?? []) as any[];

    /* There is no FK from van_stock.user_id to profiles, so the rep's name
       cannot be embedded and is looked up separately. */
    const repIds = [...new Set(rows.map((r) => r.user_id).filter(Boolean))];
    const names: Record<string, string> = {};
    if (repIds.length > 0) {
      const { data: profs } = await supabase
        .from('profiles').select('id, full_name').in('id', repIds);
      (profs ?? []).forEach((p: any) => { names[p.id] = p.full_name; });
    }

    setDays(rows.map((r) => ({
      id: r.id,
      van_id: r.van_id,
      stock_date: r.stock_date,
      status: r.status,
      user_id: r.user_id,
      start_km: r.start_km,
      end_km: r.end_km,
      variance_reason: r.variance_reason,
      registration: r.vans?.registration_number ?? '—',
      make_model: r.vans?.make_model ?? null,
      rep_name: r.user_id ? (names[r.user_id] ?? null) : null,
      items: (r.van_stock_items ?? []) as Item[],
    })));
    setLoading(false);
  }, [distributorId, period]);

  useEffect(() => { load(); }, [load]);

  const vanOptions = useMemo(() => {
    const m = new Map<string, string>();
    days.forEach((d) => m.set(d.van_id, d.registration));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [days]);

  const visible = useMemo(
    () => days.filter((d) => vanFilter === 'all' || d.van_id === vanFilter),
    [days, vanFilter]);

  type Metric = 'start_qty' | 'ordered_qty' | 'returned_qty' | 'left_qty';

  /**
   * A day's quantity for one metric, totalled WITHIN each unit.
   *
   * Adding kilos to packs gives a number that means nothing, so the lines are
   * grouped by their own unit: a single-unit day reads "94 pack", a mixed one
   * reads "40 kg · 54 pack". Nothing is ever collapsed across units.
   */
  const byUnit = (d: Day, k: Metric): [string, number][] => {
    const m = new Map<string, number>();
    d.items.forEach((it) => {
      const u = (it.unit ?? '').trim() || 'units';
      m.set(u, (m.get(u) ?? 0) + n(it[k]));
    });
    return [...m.entries()].filter(([, v]) => v !== 0).sort((a, b) => a[0].localeCompare(b[0]));
  };

  const total = (d: Day, k: Metric) => {
    const parts = byUnit(d, k);
    if (parts.length === 0) return <>0</>;
    return <>{parts.map(([u, v]) => `${fmt(v)} ${u}`).join(' · ')}</>;
  };

  /** Only used for the count of lines and the highlight, never shown as a sum. */
  const leftTotal = (d: Day) => d.items.reduce((a, it) => a + n(it.left_qty), 0);

  const kpi = useMemo(() => {
    const open = visible.filter(isOpen);
    /* Lines, not a quantity: the stock still sitting on open vans is in
       whatever unit each product uses, so one summed figure would be fiction. */
    const stillOn = open.reduce(
      (a, d) => a + d.items.filter((it) => n(it.left_qty) > 0).length, 0);
    return {
      vanDays: visible.length,
      open: open.length,
      stillOn,
      vans: new Set(visible.map((d) => d.van_id)).size,
    };
  }, [visible]);

  const toggle = (id: string) => setExpanded((s) => {
    const next = new Set(s);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  if (!distributorId) {
    return (
      <Card><CardContent className="py-12 text-center">
        <Package className="h-10 w-10 mx-auto text-muted-foreground mb-3" />
        <p className="font-medium">No distributor in this session</p>
        <p className="text-sm text-muted-foreground mt-1">Sign out and sign in again.</p>
      </CardContent></Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="dms-page-header flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Package className="h-6 w-6 text-primary" /> Van Stock
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            What went out on each van, what sold, and what came back.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={vanFilter} onValueChange={setVanFilter}>
            <SelectTrigger className="w-[180px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All my vans</SelectItem>
              {vanOptions.map(([id, reg]) => (
                <SelectItem key={id} value={id}>{reg}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={period} onValueChange={setPeriod}>
            <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              {PERIODS.map((p) => (
                <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="icon" onClick={load} disabled={loading}>
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Vans with stock', value: kpi.vans, icon: Truck },
          { label: 'Van-days', value: kpi.vanDays, icon: Boxes },
          { label: 'Not yet closed', value: kpi.open, icon: AlertTriangle,
            warn: kpi.open > 0 },
          { label: 'Lines still on vans', value: kpi.stillOn, icon: Package },
        ].map((t) => (
          <Card key={t.label}>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs text-muted-foreground">{t.label}</p>
                <t.icon className={cn('h-4 w-4',
                  t.warn ? 'text-amber-600' : 'text-muted-foreground')} />
              </div>
              <p className={cn('text-2xl font-bold mt-1',
                t.warn && 'text-amber-700 dark:text-amber-400')}>{t.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {kpi.open > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
          <p className="text-sm">
            <b>{kpi.open}</b> van-{kpi.open === 1 ? 'day has' : 'days have'} not been closed, so the
            stock on them is still counted as out. Closing them is what empties the van and puts the
            balance back. Quantities stay in each product's own unit, so they are never added up.{' '}
            <Link to="/distributor-portal/van-reconciliation"
              className="text-primary hover:underline">Open Van Reconciliation</Link>
          </p>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
          {error}
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-12 text-center text-sm text-muted-foreground">Loading van stock…</div>
          ) : visible.length === 0 ? (
            <div className="py-12 text-center">
              <Package className="h-10 w-10 mx-auto text-muted-foreground mb-3" />
              <p className="font-medium">No van stock in this period</p>
              <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">
                Either no van was loaded, or your vans are not on the fleet yet. Check{' '}
                <Link to="/distributor-portal/vans" className="text-primary hover:underline">
                  Van Database
                </Link>{' '}
                and widen the period.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8" />
                    <TableHead>Date</TableHead>
                    <TableHead>Van</TableHead>
                    <TableHead>Salesman</TableHead>
                    <TableHead className="text-right">Lines</TableHead>
                    <TableHead className="text-right">Loaded</TableHead>
                    <TableHead className="text-right">Sold</TableHead>
                    <TableHead className="text-right">Returned</TableHead>
                    <TableHead className="text-right">Left on van</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((d) => {
                    const isExp = expanded.has(d.id);
                    return [
                      <TableRow key={d.id} onClick={() => toggle(d.id)}
                        className="cursor-pointer">
                        <TableCell>
                          {isExp ? <ChevronDown className="h-4 w-4" />
                                 : <ChevronRight className="h-4 w-4" />}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{d.stock_date}</TableCell>
                        <TableCell>
                          <div className="font-medium">{d.registration}</div>
                          {d.make_model && (
                            <div className="text-xs text-muted-foreground">{d.make_model}</div>
                          )}
                        </TableCell>
                        <TableCell className="text-sm">
                          {d.rep_name ?? <span className="text-muted-foreground text-xs">—</span>}
                        </TableCell>
                        <TableCell className="text-right text-sm">{d.items.length}</TableCell>
                        <TableCell className="text-right text-sm whitespace-nowrap">
                          {total(d, 'start_qty')}
                        </TableCell>
                        <TableCell className="text-right text-sm whitespace-nowrap">
                          {total(d, 'ordered_qty')}
                        </TableCell>
                        <TableCell className="text-right text-sm whitespace-nowrap">
                          {total(d, 'returned_qty')}
                        </TableCell>
                        <TableCell className={cn('text-right text-sm font-medium whitespace-nowrap',
                          leftTotal(d) > 0 && isOpen(d) && 'text-amber-700 dark:text-amber-400')}>
                          {total(d, 'left_qty')}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className={cn('whitespace-nowrap',
                            isOpen(d)
                              ? 'border-amber-500/50 text-amber-700 dark:text-amber-400'
                              : 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400')}>
                            {statusLabel(d.status)}
                          </Badge>
                        </TableCell>
                      </TableRow>,
                      isExp && (
                        <TableRow key={`${d.id}-items`} className="bg-muted/30 hover:bg-muted/30">
                          <TableCell colSpan={10} className="p-0">
                            <div className="p-4">
                              {d.items.length === 0 ? (
                                <p className="text-sm text-muted-foreground">
                                  This van-day has no lines — the van was opened but nothing was
                                  loaded onto it.
                                </p>
                              ) : (
                                <>
                                  {/* Each line keeps its own unit. Quantities in
                                      different units are never added into one
                                      figure here, because that number would be
                                      meaningless. */}
                                  <div className="overflow-x-auto">
                                    <Table>
                                      <TableHeader>
                                        <TableRow>
                                          <TableHead>Product</TableHead>
                                          <TableHead className="text-right">Loaded</TableHead>
                                          <TableHead className="text-right">Sold</TableHead>
                                          <TableHead className="text-right">Returned</TableHead>
                                          <TableHead className="text-right">Counted</TableHead>
                                          <TableHead className="text-right">Left</TableHead>
                                        </TableRow>
                                      </TableHeader>
                                      <TableBody>
                                        {d.items.map((it) => (
                                          <TableRow key={it.id}>
                                            <TableCell className="text-sm">
                                              {it.product_name ?? '—'}
                                            </TableCell>
                                            <TableCell className="text-right text-sm">
                                              {qty(it.start_qty, it.unit)}
                                            </TableCell>
                                            <TableCell className="text-right text-sm">
                                              {qty(it.ordered_qty, it.unit)}
                                            </TableCell>
                                            <TableCell className="text-right text-sm">
                                              {qty(it.returned_qty, it.unit)}
                                            </TableCell>
                                            <TableCell className="text-right text-sm">
                                              {it.counted_qty === null
                                                ? <span className="text-muted-foreground text-xs">
                                                    not counted
                                                  </span>
                                                : qty(it.counted_qty, it.unit)}
                                            </TableCell>
                                            <TableCell className="text-right text-sm font-medium">
                                              {qty(it.left_qty, it.unit)}
                                            </TableCell>
                                          </TableRow>
                                        ))}
                                      </TableBody>
                                    </Table>
                                  </div>
                                  {(d.start_km != null || d.end_km != null) && (
                                    <p className="text-xs text-muted-foreground mt-3">
                                      Odometer {fmt(d.start_km)} → {fmt(d.end_km)}
                                      {d.start_km != null && d.end_km != null
                                        && ` (${fmt(n(d.end_km) - n(d.start_km))} km)`}
                                    </p>
                                  )}
                                  {d.variance_reason && (
                                    <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                                      Variance noted: {d.variance_reason}
                                    </p>
                                  )}
                                </>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      ),
                    ];
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default VanStockPortal;
