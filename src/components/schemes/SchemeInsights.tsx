import { useState, useEffect, useMemo } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Loader2, Target, Users, TrendingUp, AlertTriangle, CheckCircle2, Lightbulb, MapPin,
} from 'lucide-react';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import { useTableQuery, type TableColumn } from '@/lib/tableKit';
import { TableToolbar } from '@/components/table/TableToolbar';
import { SortableHead } from '@/components/table/SortableHead';
import { schemeTypeLabel } from '@/lib/schemes/schemeText';
import SchemeHistory from '@/components/schemes/SchemeHistory';

/**
 * What a scheme is actually doing, and who it suits.
 *
 * This is the whole analytics body, lifted out of the admin-only
 * SchemeAnalytics page so the distributor portal renders the SAME component
 * rather than a copy that drifts. Anything added here appears in both places.
 *
 * The three RPCs behind it are SECURITY INVOKER, so each caller sees it
 * through their own RLS: the company sees every retailer, a distributor sees
 * its own. The numbers are therefore already the right numbers for whoever is
 * looking, and no distributor filter has to be passed in or trusted.
 *
 * Grounded in orders only. Nothing in the database records that a scheme was
 * APPLIED to an order -- primary_order_schemes is empty and orders carry no
 * scheme column -- so this does not and cannot report take-up. What it reports
 * is reach and fit.
 */

export interface Fit {
  retailer_id: string;
  retailer_name: string;
  territory_name: string;
  beat_name: string;
  orders_count: number;
  total_kg: number;
  best_order_kg: number;
  revenue: number;
  qualifies: boolean;
  last_order: string | null;
}

export interface Score {
  scheme_id: string; scheme_name: string; scheme_type: string; applies_to: string;
  status: string; products_covered: number; retailers_reached: number;
  retailers_qualifying: number; qualify_rate: number; revenue: number;
  threshold: number; score: number; verdict: string;
  start_date: string | null; end_date: string | null;
}

export const money = (n: number) => '₹' + Math.round(Number(n || 0)).toLocaleString('en-IN');
export const num = (n: number) => Number(n || 0).toLocaleString('en-IN');

/**
 * The scheme, as a sentence.
 *
 * The configuration is spread over a dozen columns -- buy_quantity,
 * free_quantity, discount_percentage, a threshold that may live in either of
 * two fields -- and a list can only show fragments of it. This says what the
 * customer actually has to do and what they actually get.
 */
export function explain(s: Score, products: string[]): string {
  const where = products.length === 0
    ? 'any product'
    : products.length === 1
    ? products[0]
    : products.length <= 3
    ? products.join(', ')
    : `${products.slice(0, 2).join(', ')} and ${products.length - 2} other products`;

  const thr = Number(s.threshold || 0);
  const buy = thr > 0 ? `Buy ${num(thr)} KG of ${where}` : `Buy ${where}`;

  switch (s.scheme_type) {
    case 'buy_x_get_y_free':
      return `${buy} in a single order and get free stock on top.`;
    case 'percentage_discount':
      return `${buy} in a single order and the price drops by a percentage.`;
    case 'flat_discount':
      return `${buy} in a single order and a fixed amount comes off the bill.`;
    case 'category_wide_discount':
      return `Every product in the chosen category is discounted${thr > 0 ? ` once ${num(thr)} KG is ordered` : ''}.`;
    case 'bundle_combo':
      return 'Buy the bundle together and the set is cheaper than the parts.';
    default:
      return `${buy}. ${schemeTypeLabel(s.scheme_type)}.`;
  }
}

export const scoreTone = (s: number) =>
  s >= 70 ? 'text-emerald-600' : s >= 45 ? 'text-amber-600' : 'text-destructive';

/**
 * Who is reading.
 *
 * The same measurements mean different things to the two audiences. The
 * company can change a scheme, so its advice is about the design ("lower the
 * threshold"). A distributor cannot change anything, so the same finding has
 * to be turned into what they CAN act on ("these shops are close -- call
 * them"). Telling a distributor to edit a company scheme is noise.
 */
export type Audience = 'company' | 'distributor';

interface Props {
  schemeId: string;
  audience?: Audience;
  /** Shown above the insights; the page supplies its own heading otherwise. */
  heading?: React.ReactNode;
  defaultDays?: string;
}

export default function SchemeInsights({
  schemeId, audience = 'company', heading, defaultDays = '90',
}: Props) {
  const [days, setDays] = useState(defaultDays);
  const [fit, setFit] = useState<Fit[]>([]);
  const [score, setScore] = useState<Score | null>(null);
  const [products, setProducts] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const forDistributor = audience === 'distributor';
  /* What to call the buyers. Two forms, because one noun cannot sit in both
     slots: "excludes 2 your retailers" and "of the your retailers" are both
     wrong. `shopsOf` follows a count, `shopsBare` follows no article. */
  const shopsOf = forDistributor ? 'of your shops' : 'shops';
  const shopsBare = forDistributor ? 'your shops' : 'shops';

  useEffect(() => {
    if (!schemeId) return;
    (async () => {
      setLoading(true);
      const [fitRes, boardRes, prodRes] = await Promise.all([
        supabase.rpc('scheme_retailer_fit', { p_scheme_id: schemeId, p_days: Number(days) }),
        supabase.rpc('scheme_scoreboard', { p_days: Number(days) }),
        supabase.rpc('scheme_product_ids', { p_scheme_id: schemeId }),
      ]);
      setFit((fitRes.data as Fit[]) || []);
      setScore((((boardRes.data as Score[]) || []).find((s) => s.scheme_id === schemeId)) ?? null);

      const ids = (((prodRes.data as any[]) || []).map((r) => r.product_id)).filter(Boolean);
      if (ids.length) {
        const { data } = await supabase.from('products').select('name').in('id', ids.slice(0, 200));
        setProducts(((data as any[]) || []).map((p) => p.name));
      } else setProducts([]);
      setLoading(false);
    })();
  }, [schemeId, days]);

  const shortfall = useMemo(() => fit.filter((f) => !f.qualifies), [fit]);

  /** Shops that buy a lot but still miss the bar — the ones worth a call. */
  const nearMiss = useMemo(() => {
    const thr = Number(score?.threshold || 0);
    if (thr <= 0) return [];
    return shortfall
      .filter((f) => f.best_order_kg >= thr * 0.6)
      .sort((a, b) => b.best_order_kg - a.best_order_kg)
      .slice(0, 12);
  }, [shortfall, score]);

  const byTerritory = useMemo(() => {
    const m = new Map<string, { reach: number; qual: number; revenue: number }>();
    fit.forEach((f) => {
      const t = f.territory_name || '—';
      const e = m.get(t) ?? { reach: 0, qual: 0, revenue: 0 };
      e.reach += 1; if (f.qualifies) e.qual += 1; e.revenue += Number(f.revenue || 0);
      m.set(t, e);
    });
    return Array.from(m.entries())
      .map(([name, v]) => ({ name, ...v, rate: v.reach ? (100 * v.qual) / v.reach : 0 }))
      .sort((a, b) => b.revenue - a.revenue);
  }, [fit]);

  const columns: TableColumn<Fit>[] = useMemo(() => [
    { key: 'retailer_name', header: 'Retailer', type: 'text', value: (r) => r.retailer_name },
    { key: 'territory_name', header: 'Territory', type: 'enum', value: (r) => r.territory_name },
    { key: 'beat_name', header: 'Beat', type: 'enum', value: (r) => r.beat_name },
    { key: 'orders_count', header: 'Orders', type: 'number', align: 'right', value: (r) => r.orders_count },
    { key: 'total_kg', header: 'Total KG', type: 'number', align: 'right', value: (r) => r.total_kg },
    { key: 'best_order_kg', header: 'Best order KG', type: 'number', align: 'right', value: (r) => r.best_order_kg },
    { key: 'revenue', header: 'Revenue', type: 'number', align: 'right',
      value: (r) => r.revenue, format: (r) => money(r.revenue) },
    { key: 'qualifies', header: 'Qualifies', type: 'boolean', value: (r) => r.qualifies,
      format: (r) => (r.qualifies ? 'Yes' : 'No') },
    { key: 'last_order', header: 'Last order', type: 'date', value: (r) => r.last_order },
  ], []);

  const tq = useTableQuery(fit, columns, { initialSort: { key: 'revenue', dir: 'desc' } });

  if (loading) {
    return (
      <div className="flex justify-center py-24">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-start gap-3 mb-5 flex-wrap">
        <div className="min-w-0 flex-1">
          {heading}
          <p className="text-sm text-muted-foreground mt-1">
            {schemeTypeLabel(score?.scheme_type)}
            {score?.threshold ? ` · qualifies at ${num(score.threshold)} KG in one order` : ''}
            {products.length > 0 && ` · ${products.length} product${products.length === 1 ? '' : 's'}`}
          </p>
        </div>
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="w-[150px] shrink-0"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="30">Last 30 days</SelectItem>
            <SelectItem value="90">Last 90 days</SelectItem>
            <SelectItem value="180">Last 180 days</SelectItem>
            <SelectItem value="365">Last 365 days</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* What the scheme actually does, in a sentence, before any analysis. */}
      {score && (
        <Card className="mb-5 border-l-4 border-l-primary">
          <CardContent className="p-4">
            <h2 className="text-sm font-semibold mb-1.5">What this scheme does</h2>
            <p className="text-sm">{explain(score, products)}</p>
            <p className="text-xs text-muted-foreground mt-2">
              {score.applies_to === 'primary'
                ? (forDistributor
                    ? 'You earn it when you buy from the company.'
                    : 'It is earned when a distributor buys from the company.')
                : score.applies_to === 'secondary'
                ? (forDistributor
                    ? 'Your retailers earn it when they buy from you.'
                    : 'It is earned when a retailer buys from the distributor.')
                : (forDistributor
                    ? 'You earn it on what you buy, and your retailers earn it on what they buy from you.'
                    : 'It is earned on both primary and secondary orders.')}
              {score.start_date && score.end_date
                ? ` Runs ${format(new Date(score.start_date), 'd MMM yyyy')} to ${format(new Date(score.end_date), 'd MMM yyyy')}.`
                : score.start_date
                ? ` Runs from ${format(new Date(score.start_date), 'd MMM yyyy')} with no closing date.`
                : ''}
            </p>
          </CardContent>
        </Card>
      )}

      {/* What is measurable, said before any number is read. */}
      <div className="mb-5 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs dark:border-amber-800 dark:bg-amber-950/50">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-px" />
        <span>
          Nothing in the system records that a scheme was <b>applied</b> to an order, so none of
          this is take-up. It is reach and fit: who buys these products, and who already orders
          enough to qualify.
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5 mb-5">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1.5">
              <Target className="h-3.5 w-3.5" /> {forDistributor ? 'Fit with your shops' : 'Fit score'}
            </p>
            <p className={cn('text-3xl font-bold tabular-nums mt-1', scoreTone(score?.score ?? 0))}>
              {score?.score ?? 0}<span className="text-base text-muted-foreground">/100</span>
            </p>
            <p className="text-[11px] text-muted-foreground mt-0.5">{score?.verdict}</p>
          </CardContent>
        </Card>
        {[
          { icon: Users, label: `${forDistributor ? 'Your shops' : 'Shops'} buying these products`,
            value: num(score?.retailers_reached ?? 0), sub: `in the last ${days} days` },
          { icon: CheckCircle2, label: 'Already qualify',
            value: num(score?.retailers_qualifying ?? 0),
            sub: `${score?.qualify_rate ?? 0}% of those reached` },
          { icon: TrendingUp, label: 'Revenue on these products',
            value: money(score?.revenue ?? 0), sub: 'what the scheme would discount against' },
          { icon: AlertTriangle, label: 'Buy but fall short', value: num(shortfall.length),
            sub: nearMiss.length ? `${nearMiss.length} are close` : 'none are close' },
        ].map((t) => (
          <Card key={t.label}>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <t.icon className="h-3.5 w-3.5" /> {t.label}
              </p>
              <p className="text-2xl font-semibold tabular-nums mt-1">{t.value}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">{t.sub}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* ── the adviser ──────────────────────────────────────────── */}
      <Card className="mb-5 border-l-4 border-l-purple-500">
        <CardContent className="p-4">
          <h2 className="font-semibold flex items-center gap-2 mb-3">
            <Lightbulb className="h-4 w-4 text-purple-600" />
            {forDistributor ? 'How to work this scheme' : 'Scheme adviser'}
          </h2>
          <div className="space-y-3 text-sm">
            {score?.products_covered === 0 && (
              <p className="text-destructive">
                <b>This scheme covers no products.</b>{' '}
                {forDistributor
                  ? 'It cannot pay out anything as it stands — ask your company contact to attach a product before you promote it.'
                  : 'It can never fire. Attach a product or a category before activating it.'}
              </p>
            )}
            {score && score.products_covered > 0 && score.retailers_reached === 0 && (
              <p className="text-destructive">
                <b>Nobody bought these products in the last {days} days.</b>{' '}
                {forDistributor
                  ? 'None of your shops stock them yet, so there is nothing for the scheme to reward. Worth introducing the products first.'
                  : 'Either the products are wrong for the market or the scheme is aimed at something nobody stocks.'}
              </p>
            )}
            {score && score.retailers_reached > 0 && score.retailers_qualifying === 0 && (
              <p className="text-destructive">
                <b>Not one {forDistributor ? 'of your shops' : 'shop'} orders enough to qualify.</b>{' '}
                {num(score.retailers_reached)} buy these products, but the biggest single order is{' '}
                {num(Math.max(0, ...fit.map((f) => f.best_order_kg)))} KG against a{' '}
                {num(score.threshold)} KG bar.{' '}
                {forDistributor
                  ? 'Pushing a bigger single order is the only way anyone reaches it — ask your company contact if the bar can come down.'
                  : 'Lower the threshold or it will pay out nothing.'}
              </p>
            )}
            {score && score.qualify_rate > 0 && score.qualify_rate < 50 && (
              <p className="text-amber-700 dark:text-amber-400">
                <b>Only {score.qualify_rate}% of buyers clear the bar.</b> A threshold of{' '}
                {num(score.threshold)} KG excludes {num(shortfall.length)} {shopsOf} that already
                buy these products.
              </p>
            )}
            {score && score.qualify_rate >= 50 && (
              <p className="text-emerald-700 dark:text-emerald-400">
                <b>Well matched.</b> {score.qualify_rate}% of {shopsBare} buying these products
                already order enough to qualify, so the scheme rewards existing behaviour rather
                than asking for a jump.
              </p>
            )}

            {nearMiss.length > 0 && (
              <div>
                <p className="font-medium mb-1.5">Closest to qualifying — worth a call</p>
                <div className="flex flex-wrap gap-1.5">
                  {nearMiss.map((nm) => (
                    <Badge key={nm.retailer_id} variant="outline" className="text-[11px] font-normal">
                      {nm.retailer_name}
                      <span className="ml-1 text-muted-foreground tabular-nums">
                        {num(nm.best_order_kg)}/{num(score?.threshold ?? 0)} KG
                      </span>
                    </Badge>
                  ))}
                </div>
                <p className="text-[11px] text-muted-foreground mt-1.5">
                  Each already reaches at least 60% of the threshold in a single order.
                </p>
              </div>
            )}

            {byTerritory.length > 0 && (
              <div>
                <p className="font-medium mb-1.5 flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5" /> Where it suits best
                </p>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {byTerritory.map((t) => (
                    <div key={t.name} className="rounded-lg border px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium truncate">{t.name}</span>
                        <span className={cn('text-xs font-semibold tabular-nums',
                          t.rate >= 50 ? 'text-emerald-600'
                            : t.rate > 0 ? 'text-amber-600' : 'text-destructive')}>
                          {Math.round(t.rate)}%
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground tabular-nums">
                        {t.qual} of {t.reach} shops qualify · {money(t.revenue)}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* History lives here rather than on either page, so Scheme Management
          and the portal both show it and neither can drift. The company sees
          who made each change; a distributor sees only what changed. */}
      <SchemeHistory schemeId={schemeId} showActor={!forDistributor} />

      <h2 className="font-semibold mb-3">
        {forDistributor ? 'Your shops buying these products' : 'Every shop buying these products'}
      </h2>
      <TableToolbar
        className="mb-4"
        columns={columns} rows={tq.view}
        search={tq.search} onSearch={tq.setSearch}
        filters={tq.filters} onFilter={tq.setFilter} onClearFilters={tq.clearFilters}
        activeFilterCount={tq.activeFilterCount}
        total={fit.length} shown={tq.view.length}
        exportName={`scheme-${score?.scheme_name ?? 'analytics'}`}
        exportTitle={`${score?.scheme_name ?? 'Scheme'} — who it reaches`}
      />
      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-[10px] uppercase tracking-wider text-muted-foreground">
                {columns.map((c) => (
                  <th key={c.key} className="px-3 py-2.5 font-semibold whitespace-nowrap">
                    <SortableHead label={c.header} sortKey={c.key} sort={tq.sort}
                      onToggle={tq.toggleSort} align={c.align ?? 'left'} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {tq.view.map((r) => (
                <tr key={r.retailer_id} className={cn('hover:bg-muted/40',
                  r.qualifies && 'bg-emerald-500/[0.04]')}>
                  <td className="px-3 py-2.5 font-medium">{r.retailer_name}</td>
                  <td className="px-3 py-2.5 text-muted-foreground">{r.territory_name}</td>
                  <td className="px-3 py-2.5 text-muted-foreground">{r.beat_name}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{r.orders_count}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(r.total_kg)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(r.best_order_kg)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{money(r.revenue)}</td>
                  <td className="px-3 py-2.5">
                    {r.qualifies
                      ? <Badge className="text-[10px] bg-emerald-100 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-900 dark:text-emerald-300">Qualifies</Badge>
                      : <Badge variant="outline" className="text-[10px] text-muted-foreground">Falls short</Badge>}
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground tabular-nums whitespace-nowrap">
                    {r.last_order ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {tq.view.length === 0 && (
            <div className="px-3 py-12 text-center text-sm text-muted-foreground">
              No {forDistributor ? 'shop of yours' : 'shop'} bought these products in the last{' '}
              {days} days.
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
