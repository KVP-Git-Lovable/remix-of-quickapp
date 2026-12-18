import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  ArrowUpRight, ArrowDownLeft, AlertTriangle, Info, Clock, Percent,
} from 'lucide-react';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';

/**
 * Where this distributor stands, on the page they open first.
 *
 * The home screen used to show two "this month" tiles. For Bharath Beverages
 * that read "Secondary Sales 0" while 66 lakh sat uncollected, every rupee of
 * it more than 30 days old. A distributor opening their portal should see
 * their position, not only what has happened since the 1st.
 *
 * Both sides come from distributor_business_position(), which reads receivables
 * from each order's payment status rather than from credit_pending_amount --
 * that column is written only by the credit reconciler and holds a fraction of
 * the real figure.
 */

interface Position {
  payable: {
    orders: number; bought_total: number; paid: number; outstanding: number;
    overdue: number; next_due_on: string | null; terms: string | null;
  };
  receivable: {
    orders: number; sold_total: number; settled: number; outstanding: number;
    open_orders: number; partial_orders: number;
    age_0_30: number; age_31_60: number; age_60_plus: number;
    oldest_open: string | null;
  };
  margin: { available: boolean; reason: string };
  linkage: { products_bought: number; products_sold: number };
}

const n = (v: any) => Number(v ?? 0);

/** Rupees the way they are spoken here: lakhs and crores, not millions. */
const money = (v: any): string => {
  const x = n(v);
  const sign = x < 0 ? '-' : '';
  const a = Math.abs(x);
  if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(a >= 1e8 ? 0 : 2)}Cr`;
  if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(a >= 1e6 ? 1 : 2)}L`;
  if (a >= 1000) return `${sign}₹${(a / 1000).toFixed(1)}K`;
  return `${sign}₹${Math.round(a).toLocaleString('en-IN')}`;
};

const exact = (v: any) => '₹' + Math.round(n(v)).toLocaleString('en-IN');

const Figure = ({ label, value, tone }: { label: string; value: any; tone?: string }) => (
  <div className="min-w-0">
    <p className="text-[11px] text-muted-foreground">{label}</p>
    <Tooltip>
      <TooltipTrigger asChild>
        <p className={cn('text-lg font-bold tabular-nums cursor-help', tone)}>{money(value)}</p>
      </TooltipTrigger>
      <TooltipContent>{exact(value)}</TooltipContent>
    </Tooltip>
  </div>
);

export const BusinessPosition = ({ distributorId }: { distributorId?: string }) => {
  const [data, setData] = useState<Position | null>(null);
  const [loading, setLoading] = useState(true);

  const id = distributorId || localStorage.getItem('distributor_id') || '';

  const load = useCallback(async () => {
    if (!id) { setLoading(false); return; }
    setLoading(true);
    const { data: res, error } = await supabase.rpc(
      'distributor_business_position' as any, { p_distributor_id: id });
    if (error) { console.error('business position failed', error); setData(null); }
    else setData((res as unknown as Position) ?? null);
    setLoading(false);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  if (loading) {
    return (
      <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
        Working out where you stand…
      </CardContent></Card>
    );
  }
  if (!data) return null;

  const { payable: p, receivable: r, margin, linkage } = data;

  const agedTotal = n(r.age_0_30) + n(r.age_31_60) + n(r.age_60_plus);
  const pct = (v: number) => (agedTotal > 0 ? (100 * n(v)) / agedTotal : 0);
  /* Anything past 60 days is the number that decides whether this business is
     healthy, so it leads the receivable panel rather than hiding in a chart. */
  const stale = pct(r.age_60_plus);

  return (
    <TooltipProvider delayDuration={200}>
      <div className="grid gap-4 lg:grid-cols-2">

        {/* ── What we owe upstream ─────────────────────────────── */}
        <Card className="border-l-4 border-l-amber-500">
          <CardContent className="p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300">
                  <ArrowUpRight className="h-4 w-4" />
                </span>
                <div>
                  <p className="font-semibold text-sm">You owe the company</p>
                  <p className="text-[11px] text-muted-foreground">
                    {p.orders} primary order{p.orders === 1 ? '' : 's'} till date
                  </p>
                </div>
              </div>
              {p.terms && (
                <Badge variant="outline" className="text-[10px] whitespace-nowrap">
                  {p.terms.replace(/_/g, ' ')}
                </Badge>
              )}
            </div>

            <div className="mt-3 grid grid-cols-3 gap-3">
              <Figure label="Bought" value={p.bought_total} />
              <Figure label="Paid" value={p.paid} tone="text-emerald-700 dark:text-emerald-400" />
              <Figure label="Still to pay" value={p.outstanding}
                tone={n(p.outstanding) > 0 ? 'text-amber-700 dark:text-amber-400' : undefined} />
            </div>

            <div className="mt-3 rounded-lg bg-muted/50 px-3 py-2 text-xs">
              {n(p.overdue) > 0 ? (
                <span className="flex items-start gap-1.5 text-destructive font-medium">
                  <AlertTriangle className="h-3.5 w-3.5 mt-px shrink-0" />
                  {exact(p.overdue)} is past its due date.
                </span>
              ) : p.next_due_on ? (
                <span className="flex items-start gap-1.5 text-muted-foreground">
                  <Clock className="h-3.5 w-3.5 mt-px shrink-0" />
                  Next payment due {format(new Date(p.next_due_on), 'd MMM yyyy')}
                  {p.terms ? ` on ${p.terms.replace(/_/g, ' ')} terms` : ''}.
                </span>
              ) : (
                <span className="text-muted-foreground">Nothing outstanding to the company.</span>
              )}
            </div>

            <Link to="/distributor-portal/primary-ledger"
              className="mt-3 inline-block text-xs font-medium text-primary hover:underline">
              Open primary ledger →
            </Link>
          </CardContent>
        </Card>

        {/* ── What our retailers owe us ────────────────────────── */}
        <Card className="border-l-4 border-l-blue-500">
          <CardContent className="p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                  <ArrowDownLeft className="h-4 w-4" />
                </span>
                <div>
                  <p className="font-semibold text-sm">Retailers owe you</p>
                  <p className="text-[11px] text-muted-foreground">
                    {r.orders} secondary order{r.orders === 1 ? '' : 's'} till date
                  </p>
                </div>
              </div>
              {stale >= 50 && (
                <Badge variant="outline"
                  className="text-[10px] whitespace-nowrap border-destructive/50 text-destructive">
                  {Math.round(stale)}% over 60 days
                </Badge>
              )}
            </div>

            <div className="mt-3 grid grid-cols-3 gap-3">
              <Figure label="Sold" value={r.sold_total} />
              <Figure label="Collected" value={r.settled} tone="text-emerald-700 dark:text-emerald-400" />
              <Figure label="To collect" value={r.outstanding}
                tone={n(r.outstanding) > 0 ? 'text-blue-700 dark:text-blue-400' : undefined} />
            </div>

            {/* How old the money is. Width is each bucket's share. */}
            {agedTotal > 0 && (
              <>
                <div className="mt-3 flex h-2 overflow-hidden rounded-full">
                  <span style={{ width: `${pct(r.age_0_30)}%` }} className="bg-emerald-500" />
                  <span style={{ width: `${pct(r.age_31_60)}%` }} className="bg-amber-500" />
                  <span style={{ width: `${pct(r.age_60_plus)}%` }} className="bg-destructive" />
                </div>
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                  <span><b className="text-emerald-700 dark:text-emerald-400">●</b> 0–30d {money(r.age_0_30)}</span>
                  <span><b className="text-amber-600">●</b> 31–60d {money(r.age_31_60)}</span>
                  <span><b className="text-destructive">●</b> 60d+ {money(r.age_60_plus)}</span>
                </div>
              </>
            )}

            <div className="mt-3 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              {r.open_orders} order{r.open_orders === 1 ? '' : 's'} still unpaid
              {r.oldest_open && `, the oldest from ${format(new Date(r.oldest_open), 'd MMM yyyy')}`}.
              {r.partial_orders > 0 && (
                <> {r.partial_orders} part-paid order{r.partial_orders === 1 ? ' is' : 's are'} counted
                at full value.</>
              )}
            </div>

            <Link to="/distributor-portal/retailer-ledger"
              className="mt-3 inline-block text-xs font-medium text-primary hover:underline">
              Open retailer ledger →
            </Link>
          </CardContent>
        </Card>
      </div>

      {/* Margin, and whether the purchase chain is joined up at all. */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="flex items-start gap-2 rounded-lg border bg-muted/30 px-3 py-2.5 text-xs">
          <Percent className="mt-px h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="text-muted-foreground">
            <b className="text-foreground">Profit not shown.</b> {margin.reason}
          </span>
        </div>

        {linkage.products_sold > 0
          && linkage.products_bought < linkage.products_sold / 2 && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs">
            <Info className="mt-px h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span>
              <b>{linkage.products_sold} products sold, {linkage.products_bought} bought
              on a primary order.</b> Most of what you sell did not come through a purchase
              order, so purchases and sales cannot be matched.
            </span>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
};

export default BusinessPosition;
