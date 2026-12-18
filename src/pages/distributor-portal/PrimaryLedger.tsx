import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ArrowLeft, Loader2, AlertTriangle, Wallet } from 'lucide-react';
import { format, differenceInCalendarDays } from 'date-fns';
import { cn } from '@/lib/utils';
import { useTableQuery, type TableColumn } from '@/lib/tableKit';
import { TableToolbar } from '@/components/table/TableToolbar';
import { SortableHead } from '@/components/table/SortableHead';

/**
 * What this distributor owes the company, and by when.
 *
 * The mirror of Retailer Ledger, which is the secondary side: there the
 * distributor is owed, here it owes. Built from primary_invoices, whose
 * due_date is stamped at invoice time from the order's payment term.
 *
 * One thing this page cannot show: nothing in the database records a payment
 * made by a distributor TO the company. distributor_payments is the other
 * direction -- every row carries a retailer_id. So an invoice is outstanding
 * in full until that is recorded somewhere, and the page says so rather than
 * implying the whole book is unpaid.
 */

interface InvoiceRow {
  id: string;
  invoice_number: string;
  order_id: string | null;
  invoice_date: string;
  due_date: string | null;
  subtotal: number;
  tax_amount: number;
  total_amount: number;
  status: string;
  order_number?: string | null;
  payment_term?: string | null;
}

/** Days past due; negative means it is not due yet. */
const overdueBy = (r: InvoiceRow) =>
  r.due_date ? differenceInCalendarDays(new Date(), new Date(r.due_date)) : null;

const bucketOf = (r: InvoiceRow): string => {
  const d = overdueBy(r);
  if (d == null) return 'No due date';
  if (d < 0) return 'Not yet due';
  if (d === 0) return 'Due today';
  if (d <= 30) return '1–30 days over';
  if (d <= 60) return '31–60 days over';
  return '60+ days over';
};

const BUCKET_TONE: Record<string, string> = {
  'Not yet due': 'bg-muted text-muted-foreground',
  'Due today': 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-200',
  '1–30 days over': 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-200',
  '31–60 days over': 'bg-orange-100 text-orange-900 dark:bg-orange-900 dark:text-orange-200',
  '60+ days over': 'bg-destructive/15 text-destructive',
  'No due date': 'bg-muted text-muted-foreground',
};

const money = (n: number) =>
  '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

export default function PrimaryLedger() {
  const navigate = useNavigate();
  const distributorId = localStorage.getItem('distributor_id');

  const [rows, setRows] = useState<InvoiceRow[]>([]);
  const [term, setTerm] = useState<string | null>(null);
  const [creditLimit, setCreditLimit] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!distributorId) { setLoading(false); return; }
    (async () => {
      setLoading(true);
      const [invRes, cfgRes] = await Promise.all([
        supabase
          .from('primary_invoices')
          .select('id, invoice_number, order_id, invoice_date, due_date, subtotal, tax_amount, total_amount, status')
          .eq('distributor_id', distributorId)
          .order('invoice_date', { ascending: false }),
        supabase
          .from('distributor_payment_config')
          .select('default_payment_term, credit_limit, credit_allowed')
          .eq('distributor_id', distributorId)
          .maybeSingle(),
      ]);

      const invoices = (invRes.data as InvoiceRow[]) || [];

      // Order numbers and the term each invoice was actually dated from,
      // fetched for the invoices on screen only.
      const orderIds = Array.from(new Set(invoices.map(i => i.order_id).filter(Boolean))) as string[];
      let byOrder = new Map<string, { number: string | null; term: string | null }>();
      if (orderIds.length) {
        const { data } = await supabase
          .from('primary_orders')
          .select('id, order_number, payment_terms, payment_term')
          .in('id', orderIds);
        byOrder = new Map(((data as any[]) || []).map(o =>
          [o.id, { number: o.order_number ?? null, term: o.payment_terms ?? o.payment_term ?? null }]));
      }

      setRows(invoices.map(i => ({
        ...i,
        order_number: i.order_id ? byOrder.get(i.order_id)?.number ?? null : null,
        payment_term: i.order_id ? byOrder.get(i.order_id)?.term ?? null : null,
      })));
      setTerm((cfgRes.data as any)?.default_payment_term ?? null);
      setCreditLimit((cfgRes.data as any)?.credit_limit ?? null);
      setLoading(false);
    })();
  }, [distributorId]);

  const columns: TableColumn<InvoiceRow>[] = useMemo(() => [
    { key: 'invoice_number', header: 'Invoice', type: 'text', value: r => r.invoice_number },
    { key: 'order_number', header: 'Order', type: 'text', value: r => r.order_number ?? '—' },
    { key: 'invoice_date', header: 'Invoice date', type: 'date',
      value: r => r.invoice_date,
      format: r => r.invoice_date ? format(new Date(r.invoice_date), 'd MMM yyyy') : '—' },
    { key: 'payment_term', header: 'Term', type: 'enum',
      value: r => (r.payment_term ?? '—').replace(/_/g, ' ') },
    { key: 'due_date', header: 'Payment due by', type: 'date',
      value: r => r.due_date,
      format: r => r.due_date ? format(new Date(r.due_date), 'd MMM yyyy') : '—' },
    { key: 'overdue', header: 'Days', type: 'number', align: 'right',
      value: r => overdueBy(r) ?? 0,
      format: r => {
        const d = overdueBy(r);
        if (d == null) return '—';
        if (d < 0) return `${Math.abs(d)} left`;
        if (d === 0) return 'today';
        return `${d} over`;
      } },
    { key: 'bucket', header: 'Status', type: 'enum', value: bucketOf },
    { key: 'subtotal', header: 'Taxable', type: 'number', align: 'right', exportOnly: true,
      value: r => Number(r.subtotal || 0) },
    { key: 'tax_amount', header: 'GST', type: 'number', align: 'right', exportOnly: true,
      value: r => Number(r.tax_amount || 0) },
    { key: 'total_amount', header: 'Amount', type: 'number', align: 'right',
      value: r => Number(r.total_amount || 0), format: r => money(r.total_amount) },
  ], []);

  const tq = useTableQuery(rows, columns, { initialSort: { key: 'due_date', dir: 'asc' } });
  const visible = columns.filter(c => !c.exportOnly);

  const totals = useMemo(() => {
    const t = { all: 0, overdue: 0, dueSoon: 0, notDue: 0, oldest: null as number | null };
    rows.forEach(r => {
      const amt = Number(r.total_amount || 0);
      const d = overdueBy(r);
      t.all += amt;
      if (d == null) return;
      if (d > 0) { t.overdue += amt; t.oldest = Math.max(t.oldest ?? 0, d); }
      else if (d >= -7) t.dueSoon += amt;
      else t.notDue += amt;
    });
    return t;
  }, [rows]);

  if (!distributorId) {
    return <div className="p-6 text-sm text-muted-foreground">Not signed in as a distributor.</div>;
  }

  return (
    <div className="w-full px-4 sm:px-6 py-6 pb-24">
      <div className="dms-page-header flex items-center gap-3 mb-5">
        <Button variant="ghost" size="icon" onClick={() => navigate(-1)}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0">
          <h1 className="text-2xl font-bold leading-tight flex items-center gap-2">
            <Wallet className="h-5 w-5 text-muted-foreground" />
            Primary Ledger
          </h1>
          <p className="text-sm text-muted-foreground">
            What you owe the company, and the last day to pay each invoice
            {term && <> · your terms are <b>{term.replace(/_/g, ' ')}</b></>}
            {creditLimit ? <> · credit limit {money(creditLimit)}</> : null}
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 mb-5">
        {[
          { label: 'Open book', value: money(totals.all), sub: `${rows.length} invoice${rows.length === 1 ? '' : 's'}`, tone: '' },
          { label: 'Overdue', value: money(totals.overdue), sub: totals.oldest ? `oldest ${totals.oldest} days past due` : 'nothing past due', tone: totals.overdue > 0 ? 'text-destructive' : '' },
          { label: 'Due within 7 days', value: money(totals.dueSoon), sub: 'pay these next', tone: totals.dueSoon > 0 ? 'text-amber-600' : '' },
          { label: 'Not yet due', value: money(totals.notDue), sub: 'more than a week away', tone: '' },
        ].map(t => (
          <Card key={t.label}>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{t.label}</p>
              <p className={cn('text-2xl font-semibold tabular-nums mt-1', t.tone)}>{t.value}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">{t.sub}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Said plainly rather than left for someone to discover by reconciling
          against their own bank statement. */}
      <div className="mb-5 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs dark:border-amber-800 dark:bg-amber-950/50">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-px" />
        <span>
          Payments you have made against these invoices are not recorded in the system yet,
          so every invoice is shown at its full value. Treat this as the invoices raised and
          their due dates, not as a settled balance.
        </span>
      </div>

      <TableToolbar
        className="mb-4"
        columns={columns}
        rows={tq.view}
        search={tq.search}
        onSearch={tq.setSearch}
        filters={tq.filters}
        onFilter={tq.setFilter}
        onClearFilters={tq.clearFilters}
        activeFilterCount={tq.activeFilterCount}
        total={rows.length}
        shown={tq.view.length}
        exportName="primary-ledger"
        exportTitle="Primary ledger"
      />

      {loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50 text-[10px] uppercase tracking-wider text-muted-foreground">
                  {visible.map(c => (
                    <th key={c.key} className="px-3 py-2.5 font-semibold whitespace-nowrap">
                      <SortableHead
                        label={c.header} sortKey={c.key} sort={tq.sort}
                        onToggle={tq.toggleSort} align={c.align ?? 'left'}
                      />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {tq.view.map(r => {
                  const bucket = bucketOf(r);
                  const late = (overdueBy(r) ?? -1) > 0;
                  return (
                    <tr key={r.id} className={cn('hover:bg-muted/40 transition-colors',
                      late && 'bg-destructive/[0.03]')}>
                      <td className="px-3 py-2.5 font-medium whitespace-nowrap">{r.invoice_number}</td>
                      <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap">
                        {r.order_number ? (
                          <button className="hover:underline"
                            onClick={() => r.order_id && navigate(`/distributor-portal/primary-orders/${r.order_id}`)}>
                            {r.order_number}
                          </button>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap tabular-nums">
                        {r.invoice_date ? format(new Date(r.invoice_date), 'd MMM yyyy') : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap">
                        {(r.payment_term ?? '—').replace(/_/g, ' ')}
                      </td>
                      <td className={cn('px-3 py-2.5 whitespace-nowrap tabular-nums font-medium',
                        late ? 'text-destructive' : 'text-foreground')}>
                        {r.due_date ? format(new Date(r.due_date), 'd MMM yyyy') : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground whitespace-nowrap">
                        {(() => {
                          const d = overdueBy(r);
                          if (d == null) return '—';
                          if (d < 0) return `${Math.abs(d)} left`;
                          if (d === 0) return 'today';
                          return `${d} over`;
                        })()}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <Badge className={cn('text-[10px] hover:bg-inherit', BUCKET_TONE[bucket])}>
                          {bucket}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-semibold whitespace-nowrap">
                        {money(r.total_amount)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {tq.view.length === 0 && (
              <div className="px-3 py-12 text-center">
                <p className="text-sm text-muted-foreground">
                  {rows.length === 0
                    ? 'No primary invoices yet. One is raised when a primary order is packed and invoiced.'
                    : 'No invoice matches these filters.'}
                </p>
                {rows.length > 0 && (
                  <Button variant="outline" size="sm" className="mt-3" onClick={tq.clearFilters}>
                    Clear filters
                  </Button>
                )}
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
