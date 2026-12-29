import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { FileText, Plus, Search, IndianRupee, AlertTriangle } from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';

interface OutletContext {
  user: { id: string; full_name: string; role: string; distributor_id: string };
  distributorId: string;
}

type Row = {
  order_id: string; invoice_number: string | null; invoice_date: string;
  retailer: string; rep_id: string | null; rep: string;
  amount: number; collected: number; balance: number;
  age_days: number; pay_status: 'paid' | 'partial' | 'unpaid'; total_rows: number;
};

type Overview = {
  orders: number; invoiced: number; collected: number; outstanding: number;
  retailers: number; reps: number; unpaid_count: number;
  efficiency_pct: number | null; unallocated: number;
  ageing_basis: string;
  ageing: { b0_7: number; b8_15: number; b16_30: number; b30p: number };
};

const money = (n: number) =>
  '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');

const PAGE = 50;

const SecondaryInvoiceList = () => {
  const navigate = useNavigate();
  const { distributorId } = useOutletContext<OutletContext>();
  const db = supabase as any;

  const [rows, setRows] = useState<Row[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<string>('all');
  const [rep, setRep] = useState<string>('all');
  const [reps, setReps] = useState<{ id: string; name: string }[]>([]);
  const [page, setPage] = useState(0);

  // The search box talks to the server, so it filters the whole book rather
  // than the page already on screen -- a client-side filter would quietly
  // search 50 of 373 invoices and look like it worked.
  const load = useCallback(async () => {
    if (!distributorId) return;
    setLoading(true);
    try {
      const [{ data: ov }, { data: list, error }] = await Promise.all([
        db.rpc('distributor_secondary_overview', { p_distributor_id: distributorId }),
        db.rpc('distributor_secondary_invoice_list', {
          p_distributor_id: distributorId,
          p_status: status === 'all' ? null : status,
          p_rep: rep === 'all' ? null : rep,
          p_search: search || null,
          p_limit: PAGE,
          p_offset: page * PAGE,
        }),
      ]);
      if (error) throw error;
      setOverview(ov ?? null);
      setRows((list ?? []) as Row[]);
    } catch (err) {
      console.error(err);
      toast.error('Could not load invoices');
    } finally {
      setLoading(false);
    }
  }, [db, distributorId, status, rep, search, page]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!distributorId) return;
    db.rpc('distributor_collections_by_rep', { p_distributor_id: distributorId })
      .then(({ data }: any) =>
        setReps((data ?? [])
          .filter((r: any) => r.user_id)
          .map((r: any) => ({ id: r.user_id, name: r.rep }))));
  }, [db, distributorId]);

  const total = rows[0]?.total_rows ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));

  const badge = (s: Row['pay_status']) => {
    const c = {
      paid:    'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
      partial: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
      unpaid:  'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
    }[s];
    return <Badge variant="outline" className={`border-0 ${c}`}>{s}</Badge>;
  };

  const kpi = (label: string, value: string, tone?: string, note?: string) => (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={`text-2xl font-semibold tabular-nums ${tone ?? ''}`}>{value}</p>
        {note && <p className="text-[11px] text-muted-foreground mt-0.5">{note}</p>}
      </CardContent>
    </Card>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold">Secondary Invoices</h1>
          <p className="text-sm text-muted-foreground">
            {overview ? `${overview.orders} invoices · ${overview.retailers} retailers · ${overview.reps} reps`
                      : 'Loading…'}
          </p>
        </div>
        <Button onClick={() => navigate('/distributor-portal/secondary-invoices/create')}>
          <Plus className="h-4 w-4 mr-1" /> New Invoice
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kpi('Total Invoiced', money(overview?.invoiced ?? 0))}
        {kpi('Collected', money(overview?.collected ?? 0), 'text-emerald-600',
             overview?.efficiency_pct != null ? `${overview.efficiency_pct}% of billed` : undefined)}
        {kpi('Outstanding', money(overview?.outstanding ?? 0), 'text-rose-600',
             overview ? `${overview.unpaid_count} invoices unpaid` : undefined)}
        {kpi('Over 30 days', money(overview?.ageing.b30p ?? 0), 'text-rose-600',
             overview?.ageing_basis)}
      </div>

      {/* Money received that is tied to no invoice. It is real cash, so it is
          surfaced rather than quietly left out of every total on the page. */}
      {overview && Number(overview.unallocated) > 0.5 && (
        <Card className="border-amber-300 bg-amber-50 dark:bg-amber-950/30">
          <CardContent className="p-3 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
            <p className="text-sm">
              <span className="font-medium">{money(overview.unallocated)}</span> collected
              but not yet applied to any invoice — it is counted in the ledger, not in
              Collected above.
            </p>
          </CardContent>
        </Card>
      )}

      <Card>
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 border-b bg-muted/30 px-3 py-2.5">
          <div className="relative flex-1 min-w-0">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search retailer or invoice number…"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(0); }}
              className="pl-8 h-9"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Select value={status} onValueChange={(v) => { setStatus(v); setPage(0); }}>
              <SelectTrigger className="h-9 w-[130px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All status</SelectItem>
                <SelectItem value="unpaid">Unpaid</SelectItem>
                <SelectItem value="partial">Partial</SelectItem>
                <SelectItem value="paid">Paid</SelectItem>
              </SelectContent>
            </Select>
            <Select value={rep} onValueChange={(v) => { setRep(v); setPage(0); }}>
              <SelectTrigger className="h-9 w-[150px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All reps</SelectItem>
                {reps.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>

        <CardContent className="p-0">
          {loading ? (
            <p className="p-8 text-center text-sm text-muted-foreground">Loading…</p>
          ) : rows.length === 0 ? (
            <div className="p-12 text-center">
              <FileText className="h-10 w-10 mx-auto text-muted-foreground/40" />
              <p className="mt-2 text-muted-foreground">No invoices match these filters</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b bg-muted/20">
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Invoice</th>
                    <th className="px-3 py-2 font-medium">Retailer</th>
                    <th className="px-3 py-2 font-medium">Rep</th>
                    <th className="px-3 py-2 font-medium text-right">Amount</th>
                    <th className="px-3 py-2 font-medium text-right">Collected</th>
                    <th className="px-3 py-2 font-medium text-right">Balance</th>
                    <th className="px-3 py-2 font-medium text-right">Age</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.order_id} className="border-b last:border-0 hover:bg-muted/30">
                      <td className="px-3 py-2">
                        <div className="font-medium">{r.invoice_number ?? '—'}</div>
                        <div className="text-xs text-muted-foreground">
                          {format(new Date(r.invoice_date), 'dd MMM yyyy')}
                        </div>
                      </td>
                      <td className="px-3 py-2">{r.retailer}</td>
                      <td className="px-3 py-2 text-muted-foreground">{r.rep}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(r.amount)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-emerald-600">
                        {Number(r.collected) > 0 ? money(r.collected) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums font-medium">
                        {Number(r.balance) > 0.009 ? money(r.balance) : '—'}
                      </td>
                      <td className={`px-3 py-2 text-right tabular-nums ${
                        r.age_days > 30 && Number(r.balance) > 0.009 ? 'text-rose-600 font-medium' : 'text-muted-foreground'
                      }`}>
                        {Number(r.balance) > 0.009 ? `${r.age_days}d` : '—'}
                      </td>
                      <td className="px-3 py-2">{badge(r.pay_status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>

        {pages > 1 && (
          <div className="flex items-center justify-between border-t px-3 py-2 text-sm">
            <span className="text-muted-foreground">
              {page * PAGE + 1}–{Math.min((page + 1) * PAGE, total)} of {total}
            </span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={page === 0}
                      onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button size="sm" variant="outline" disabled={page + 1 >= pages}
                      onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
};

export default SecondaryInvoiceList;
