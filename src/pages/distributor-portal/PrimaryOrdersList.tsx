import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { 
  Plus, 
  Search, 
  Filter, 
  ArrowLeft, 
  Package,
  Calendar,
  Truck,
  Clock,
  ClipboardCheck,
  ChevronRight,
  Wallet
} from 'lucide-react';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import { useTableQuery, type TableColumn } from '@/lib/tableKit';
import { TableToolbar } from '@/components/table/TableToolbar';
import { SortableHead } from '@/components/table/SortableHead';
import { ColumnFilterButton } from '@/components/table/ColumnFilterButton';

const PrimaryOrdersList = () => {
  const navigate = useNavigate();
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const distributorId = localStorage.getItem('distributor_id');

  useEffect(() => {
    if (!distributorId) {
      navigate('/distributor-portal/login');
      return;
    }
    loadOrders();
  }, [distributorId, navigate]);

  const loadOrders = async () => {
    try {
      const { data, error } = await supabase
        .from('primary_orders')
        .select('id, order_number, order_date, expected_delivery_date, status, total_amount, created_at, primary_order_items(count)')
        .eq('distributor_id', distributorId)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setOrders(data || []);
    } catch (error) {
      console.error('Error loading orders:', error);
      toast.error('Failed to load orders');
    } finally {
      setLoading(false);
    }
  };

  const getStatusColor = (status: string) => {
    const colors: Record<string, string> = {
      draft: 'bg-muted text-muted-foreground',
      submitted: 'bg-blue-100 text-blue-700',
      confirmed: 'bg-indigo-100 text-indigo-700',
      processing: 'bg-yellow-100 text-yellow-700',
      dispatched: 'bg-purple-100 text-purple-700',
      in_transit: 'bg-orange-100 text-orange-700',
      delivered: 'bg-green-100 text-green-700',
      partially_delivered: 'bg-amber-100 text-amber-700',
      cancelled: 'bg-red-100 text-red-700',
    };
    return colors[status] || 'bg-muted text-muted-foreground';
  };

  const getStatusIcon = (status: string) => {
    if (['draft', 'submitted'].includes(status)) return <Clock className="w-4 h-4" />;
    if (['confirmed', 'processing'].includes(status)) return <Package className="w-4 h-4" />;
    if (['dispatched', 'in_transit'].includes(status)) return <Truck className="w-4 h-4" />;
    return <Package className="w-4 h-4" />;
  };

  const filteredOrders = orders.filter(order => {
    const matchesSearch = order.order_number?.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = statusFilter === 'all' || order.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  /** Raw statuses are stored lowercase with underscores; nobody writes
   *  "partially_delivered" in a sentence. */
  const label = (s: string) =>
    String(s || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

  const money = (n: number) => '₹' + Math.round(Number(n || 0)).toLocaleString('en-IN');
  const itemsOf = (o: any) => o.primary_order_items?.[0]?.count ?? 0;

  /** What is still owed to the distributor, and what has landed. */
  const stats = useMemo(() => {
    const open = orders.filter((o) =>
      !['delivered', 'cancelled'].includes(String(o.status)));
    const delivered = orders.filter((o) => o.status === 'delivered');
    const sum = (rows: any[]) => rows.reduce((t, o) => t + Number(o.total_amount || 0), 0);
    const nextDue = open
      .map((o) => o.expected_delivery_date)
      .filter(Boolean)
      .sort()[0] ?? null;
    return {
      total: sum(orders), open: open.length, openValue: sum(open),
      delivered: delivered.length, deliveredValue: sum(delivered), nextDue,
    };
  }, [orders]);

  const columns: TableColumn<any>[] = useMemo(() => [
    { key: 'order_number', header: 'Order', type: 'text', value: (o) => o.order_number ?? '' },
    { key: 'order_date', header: 'Placed', type: 'date', value: (o) => o.order_date,
      format: (o) => (o.order_date ? format(new Date(o.order_date), 'd MMM yyyy') : '—') },
    { key: 'expected', header: 'Expected', type: 'date', value: (o) => o.expected_delivery_date,
      format: (o) => (o.expected_delivery_date
        ? format(new Date(o.expected_delivery_date), 'd MMM yyyy') : '—') },
    { key: 'items', header: 'Items', type: 'number', align: 'right', value: itemsOf },
    { key: 'total_amount', header: 'Value', type: 'number', align: 'right',
      value: (o) => Number(o.total_amount || 0), format: (o) => money(o.total_amount) },
    { key: 'status', header: 'Status', type: 'enum', value: (o) => label(o.status) },
  ], []);

  const tq = useTableQuery(filteredOrders, columns,
    { initialSort: { key: 'order_date', dir: 'desc' } });

  const PAGE = 12;
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(tq.view.length / PAGE));
  useEffect(() => { setPage(1); },
    [tq.view.length, tq.search, tq.sort, tq.activeFilterCount, statusFilter, searchTerm]);
  const rows = tq.view.slice((page - 1) * PAGE, page * PAGE);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="dms-page-header flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold leading-tight">Primary Orders</h1>
          <p className="text-sm text-muted-foreground">
            What you have bought from the company
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline"
            onClick={() => navigate('/distributor-portal/primary-ledger')}>
            <Wallet className="w-4 h-4 mr-2" /> Ledger
          </Button>
          <Button onClick={() => navigate('/distributor-portal/create-primary-order')}>
            <Plus className="w-4 h-4 mr-2" /> New Order
          </Button>
        </div>
      </div>

      {/* The three numbers worth knowing before reading any row. */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Ordered all time', value: money(stats.total),
            sub: `${orders.length} order${orders.length === 1 ? '' : 's'}` },
          { label: 'Still on the way', value: money(stats.openValue),
            sub: `${stats.open} open`, tone: stats.open > 0 ? 'text-amber-600' : '' },
          { label: 'Delivered', value: money(stats.deliveredValue),
            sub: `${stats.delivered} received` },
          { label: 'Next delivery due', sub: 'earliest expected date',
            value: stats.nextDue ? format(new Date(stats.nextDue), 'd MMM yyyy') : '—' },
        ].map((t) => (
          <Card key={t.label}>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{t.label}</p>
              <p className={cn('text-xl font-semibold tabular-nums mt-1', (t as any).tone)}>
                {t.value}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">{t.sub}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            placeholder="Search by order number…"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-10"
          />
        </div>
        <TableToolbar
          className="shrink-0"
          showSearch={false}
          showFilter={false}
          columns={columns}
          rows={tq.view}
          search={tq.search}
          onSearch={tq.setSearch}
          filters={tq.filters}
          onFilter={tq.setFilter}
          onClearFilters={tq.clearFilters}
          activeFilterCount={tq.activeFilterCount}
          total={orders.length}
          shown={tq.view.length}
          exportName="primary-orders"
          exportTitle="Primary orders"
        />
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 [&>th]:px-3 [&>th]:py-2.5 [&>th]:text-[11px] [&>th]:uppercase [&>th]:tracking-wide [&>th]:text-muted-foreground [&>th]:font-semibold">
                {columns.map((c) => (
                  <th key={c.key} className="whitespace-nowrap">
                    <span className="group/head flex items-center gap-0.5">
                      <SortableHead label={c.header} sortKey={c.key} sort={tq.sort}
                        onToggle={tq.toggleSort} align={c.align ?? 'left'} />
                      <ColumnFilterButton column={c} rows={filteredOrders}
                        filter={tq.filters[c.key]}
                        onChange={(patch) => tq.setFilter(c.key, patch)} />
                    </span>
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((o) => (
                <tr key={o.id}
                  onClick={() => navigate(`/distributor-portal/primary-orders/${o.id}`)}
                  className="cursor-pointer hover:bg-muted/40 transition-colors">
                  <td className="px-3 py-2.5 font-medium whitespace-nowrap">{o.order_number}</td>
                  <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap tabular-nums">
                    {o.order_date ? format(new Date(o.order_date), 'd MMM yyyy') : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap tabular-nums">
                    {o.expected_delivery_date
                      ? format(new Date(o.expected_delivery_date), 'd MMM yyyy') : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{itemsOf(o)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums font-semibold">
                    {money(o.total_amount)}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={cn(
                      'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5',
                      'text-[11px] font-medium whitespace-nowrap',
                      getStatusColor(o.status))}>
                      {getStatusIcon(o.status)}
                      {label(o.status)}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right text-muted-foreground">
                    <ChevronRight className="h-4 w-4 inline" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 && (
            <div className="px-3 py-14 text-center">
              <Package className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
              <p className="text-sm text-muted-foreground">
                {orders.length === 0
                  ? 'No primary orders yet. Start one with New Order.'
                  : 'No order matches these filters.'}
              </p>
            </div>
          )}
        </div>
      </Card>

      {tq.view.length > PAGE && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground tabular-nums">
            Showing {(page - 1) * PAGE + 1}–{Math.min(page * PAGE, tq.view.length)} of {tq.view.length}
          </span>
          <div className="ml-auto flex items-center gap-1">
            <Button variant="outline" size="sm" disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
            <span className="px-2 text-xs text-muted-foreground tabular-nums">
              Page {page} of {pageCount}
            </span>
            <Button variant="outline" size="sm" disabled={page >= pageCount}
              onClick={() => setPage((p) => Math.min(pageCount, p + 1))}>Next</Button>
          </div>
        </div>
      )}
    </div>
  );
};

export default PrimaryOrdersList;
