import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Truck, Calendar, ClipboardCheck, Search, PackageCheck, ArrowRight,
  AlertTriangle, CheckCircle2, RotateCcw, FileText, Clock,
} from 'lucide-react';
import { toast } from 'sonner';
import { format, differenceInCalendarDays } from 'date-fns';
import { cn } from '@/lib/utils';

/**
 * Goods Receipt — the step that closes a primary order.
 *
 * Two halves: what is still waiting to be checked in, and what has already
 * been received. The page used to show only the first, so a distributor could
 * raise a receipt and never see it again — no way to answer "did we ever book
 * that delivery, and was anything short?"
 */

interface PendingOrder {
  id: string;
  order_number: string;
  order_date: string;
  status: string;
  total_amount: number;
  total_items: number;
  dispatched_at?: string;
}

interface PastReceipt {
  id: string;
  grn_number: string;
  receipt_type: string | null;
  received_at: string;
  order_number: string | null;
  lines: number;
  ordered: number;
  received: number;
  returned: number;
  damaged: number;
  lines_without_batch: number;
}

const n = (v: any) => Number(v ?? 0);

const GoodsReceiptList = () => {
  const navigate = useNavigate();
  const [orders, setOrders] = useState<PendingOrder[]>([]);
  const [history, setHistory] = useState<PastReceipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const distributorId = localStorage.getItem('distributor_id');

  const load = useCallback(async () => {
    if (!distributorId) { navigate('/distributor-portal/login'); return; }
    setLoading(true);
    try {
      /* The old filter asked for status 'dispatched' or 'in_transit'. Neither
         value is ever written: a primary order goes submitted -> allocated ->
         delivered / partially_delivered. So this page reported nothing waiting,
         permanently, for every distributor.

         Awaiting receipt means the company has set the stock aside or sent it,
         and no GRN exists yet. 'delivered' with no GRN belongs here too — the
         goods arrived and nobody checked them in. */
      const { data, error } = await supabase
        .from('primary_orders')
        .select('id, order_number, order_date, status, total_amount, dispatched_at')
        .eq('distributor_id', distributorId)
        .in('status', ['allocated', 'dispatched', 'in_transit', 'delivered', 'partially_delivered'])
        .order('order_date', { ascending: false });
      if (error) throw error;

      /* Anything already received drops off. Done here because PostgREST
         cannot express "has no row in that table". */
      const ids = (data || []).map((o) => o.id);
      const received = new Set<string>();
      if (ids.length > 0) {
        const { data: grns } = await supabase
          .from('goods_receipt_notes').select('order_id').in('order_id', ids);
        (grns || []).forEach((g: any) => g.order_id && received.add(g.order_id));
      }
      const pending = (data || []).filter((o) => !received.has(o.id));

      const withCounts = await Promise.all(pending.map(async (order) => {
        const { count } = await supabase
          .from('primary_order_items')
          .select('*', { count: 'exact', head: true })
          .eq('order_id', order.id);
        return { ...order, total_items: count || 0 };
      }));
      setOrders(withCounts);

      // ── Everything already received ───────────────────────────
      const { data: past } = await supabase
        .from('goods_receipt_notes')
        .select('id, grn_number, receipt_type, received_at, order_id, primary_orders(order_number)')
        .eq('distributor_id', distributorId)
        .order('received_at', { ascending: false })
        .limit(100);

      const byGrn = new Map<string, PastReceipt>();
      (past || []).forEach((g: any) => byGrn.set(g.id, {
        id: g.id, grn_number: g.grn_number, receipt_type: g.receipt_type,
        received_at: g.received_at,
        order_number: g.primary_orders?.order_number ?? null,
        lines: 0, ordered: 0, received: 0, returned: 0, damaged: 0,
        lines_without_batch: 0,
      }));

      const grnIds = [...byGrn.keys()];
      if (grnIds.length > 0) {
        const { data: items } = await supabase
          .from('grn_items')
          .select('grn_id, ordered_quantity, received_quantity, returned_quantity, damaged_quantity, batch_number')
          .in('grn_id', grnIds);
        (items || []).forEach((i: any) => {
          const row = byGrn.get(i.grn_id);
          if (!row) return;
          row.lines += 1;
          row.ordered += n(i.ordered_quantity);
          row.received += n(i.received_quantity);
          row.returned += n(i.returned_quantity);
          row.damaged += n(i.damaged_quantity);
          if (!i.batch_number) row.lines_without_batch += 1;
        });
      }
      setHistory([...byGrn.values()]);
    } catch (e: any) {
      console.error('Error loading goods receipt', e);
      toast.error('Could not load goods receipts');
    } finally {
      setLoading(false);
    }
  }, [distributorId, navigate]);

  useEffect(() => { load(); }, [load]);

  const needle = searchQuery.trim().toLowerCase();
  const filteredOrders = useMemo(
    () => orders.filter((o) => o.order_number.toLowerCase().includes(needle)),
    [orders, needle]);
  const filteredHistory = useMemo(
    () => history.filter((h) =>
      (h.grn_number ?? '').toLowerCase().includes(needle)
      || (h.order_number ?? '').toLowerCase().includes(needle)),
    [history, needle]);

  /** What the status means to the person receiving the goods. */
  const statusLabel = (status: string) => {
    switch (status) {
      case 'allocated': return 'Stock set aside for you';
      case 'dispatched':
      case 'in_transit': return 'On the way';
      case 'delivered': return 'Delivered — not checked in';
      case 'partially_delivered': return 'Part delivered — not checked in';
      default: return status.replace(/_/g, ' ');
    }
  };
  const statusTone = (status: string) => {
    switch (status) {
      case 'allocated': return 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300';
      case 'dispatched':
      case 'in_transit': return 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300';
      // Arrived and never checked in — the case worth chasing.
      default: return 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300';
    }
  };

  const waitingLongest = orders.reduce(
    (max, o) => Math.max(max, differenceInCalendarDays(new Date(), new Date(o.order_date))), 0);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-12">
      <div className="dms-page-header">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <ClipboardCheck className="w-6 h-6 text-primary" /> Goods Receipt
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Check in what arrived against the order you placed.
        </p>
      </div>

      {/* How the document works, in the order it happens. */}
      <div className="grid gap-2 sm:grid-cols-3">
        {[
          { n: '1', t: 'You order', d: 'A primary order goes to the company.' },
          { n: '2', t: 'They send it', d: 'Stock is set aside, then dispatched to you.' },
          { n: '3', t: 'You check it in', d: 'Count what arrived. The receipt adds it to your stock.' },
        ].map((s) => (
          <div key={s.n} className="flex items-start gap-2.5 rounded-lg border bg-muted/30 px-3 py-2.5">
            <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">
              {s.n}
            </span>
            <p className="text-xs leading-relaxed">
              <b className="text-foreground">{s.t}.</b>{' '}
              <span className="text-muted-foreground">{s.d}</span>
            </p>
          </div>
        ))}
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <Input
          placeholder="Search by order or GRN number…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pl-10"
        />
      </div>

      <Tabs defaultValue="pending">
        <TabsList>
          <TabsTrigger value="pending">To receive ({orders.length})</TabsTrigger>
          <TabsTrigger value="history">Received ({history.length})</TabsTrigger>
        </TabsList>

        {/* ── Waiting to be checked in ─────────────────────────── */}
        <TabsContent value="pending" className="mt-4 space-y-3">
          <div className="grid grid-cols-3 gap-3">
            {[
              { label: 'Waiting', value: String(orders.length), icon: Clock, warn: false },
              { label: 'Lines to count',
                value: String(orders.reduce((s, o) => s + o.total_items, 0)),
                icon: PackageCheck, warn: false },
              { label: 'Oldest waiting',
                value: orders.length ? `${waitingLongest}d` : '—',
                icon: AlertTriangle, warn: waitingLongest > 30 },
            ].map((t) => (
              <Card key={t.label}><CardContent className="p-3.5">
                <p className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                  <t.icon className={cn('h-3.5 w-3.5', t.warn && 'text-amber-600')} /> {t.label}
                </p>
                <p className={cn('text-xl font-bold mt-1 tabular-nums',
                  t.warn && 'text-amber-700 dark:text-amber-400')}>{t.value}</p>
              </CardContent></Card>
            ))}
          </div>

          {filteredOrders.length === 0 ? (
            <Card><CardContent className="p-10 text-center">
              <PackageCheck className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
              <h3 className="font-medium mb-1">Nothing to receive</h3>
              <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                {searchQuery
                  ? 'No order matches your search.'
                  : 'An order appears here once the company sets stock aside or dispatches it. Orders still being approved are not shown.'}
              </p>
            </CardContent></Card>
          ) : filteredOrders.map((order) => (
            <Card key={order.id}
              className="cursor-pointer transition-colors hover:border-primary/50 hover:bg-muted/30"
              onClick={() => navigate(`/distributor-portal/goods-receipt/${order.id}`)}>
              <CardContent className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold">{order.order_number}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1.5">
                        <Calendar className="w-3 h-3" />
                        Ordered {format(new Date(order.order_date), 'd MMM yyyy')}
                      </span>
                      {order.dispatched_at && (
                        <span className="flex items-center gap-1.5">
                          <Truck className="w-3 h-3" />
                          Dispatched {format(new Date(order.dispatched_at), 'd MMM yyyy')}
                        </span>
                      )}
                      <span>{order.total_items} line{order.total_items === 1 ? '' : 's'}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <Badge className={cn('font-normal text-[11px]', statusTone(order.status))}>
                        {statusLabel(order.status)}
                      </Badge>
                      <p className="mt-1 text-sm font-semibold tabular-nums">
                        ₹{Number(order.total_amount || 0).toLocaleString('en-IN')}
                      </p>
                    </div>
                    <Button size="sm" className="shrink-0">
                      Check in <ArrowRight className="ml-1 h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </TabsContent>

        {/* ── Already received ─────────────────────────────────── */}
        <TabsContent value="history" className="mt-4 space-y-3">
          {filteredHistory.length === 0 ? (
            <Card><CardContent className="p-10 text-center">
              <FileText className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
              <h3 className="font-medium mb-1">No receipts yet</h3>
              <p className="text-sm text-muted-foreground">
                {searchQuery ? 'Nothing matches your search.'
                  : 'Every delivery you check in is kept here as a record.'}
              </p>
            </CardContent></Card>
          ) : filteredHistory.map((g) => {
            const short = g.ordered > 0 && g.received < g.ordered;
            const clean = !short && g.returned === 0 && g.damaged === 0
              && g.lines_without_batch === 0;
            return (
              <Card key={g.id}>
                <CardContent className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold">{g.grn_number}</p>
                        <Badge variant="outline" className="text-[10px] font-normal capitalize">
                          {g.receipt_type ?? 'receipt'}
                        </Badge>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1.5">
                          <Calendar className="w-3 h-3" />
                          {format(new Date(g.received_at), 'd MMM yyyy')}
                        </span>
                        {g.order_number && <span>against {g.order_number}</span>}
                        <span>{g.lines} line{g.lines === 1 ? '' : 's'}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-right">
                      <div>
                        <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Ordered</p>
                        <p className="text-sm font-semibold tabular-nums">{g.ordered}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Received</p>
                        <p className={cn('text-sm font-semibold tabular-nums',
                          short && 'text-amber-700 dark:text-amber-400')}>{g.received}</p>
                      </div>
                    </div>
                  </div>

                  {/* Only what went wrong gets a line of its own. */}
                  {!clean && (
                    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 border-t pt-2.5 text-[11px]">
                      {short && (
                        <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                          <AlertTriangle className="h-3 w-3" />
                          {g.ordered - g.received} short of what was ordered
                        </span>
                      )}
                      {g.returned > 0 && (
                        <span className="flex items-center gap-1.5 text-blue-700 dark:text-blue-400">
                          <RotateCcw className="h-3 w-3" /> {g.returned} sent back
                        </span>
                      )}
                      {g.damaged > 0 && (
                        <span className="flex items-center gap-1.5 text-destructive">
                          <AlertTriangle className="h-3 w-3" /> {g.damaged} damaged
                        </span>
                      )}
                      {g.lines_without_batch > 0 && (
                        <span className="flex items-center gap-1.5 text-muted-foreground">
                          <FileText className="h-3 w-3" />
                          {g.lines_without_batch} line{g.lines_without_batch === 1 ? '' : 's'} with
                          no batch or expiry
                        </span>
                      )}
                    </div>
                  )}

                  {clean && (
                    <p className="mt-3 flex items-center gap-1.5 border-t pt-2.5 text-[11px] text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" /> Received in full, nothing short or damaged.
                    </p>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </TabsContent>
      </Tabs>

      <p className="text-xs text-muted-foreground">
        A receipt cannot be edited once confirmed — that is what makes it a record. Correct a
        mistake with a stock adjustment, which keeps both the original receipt and the correction.
      </p>
    </div>
  );
};

export default GoodsReceiptList;
