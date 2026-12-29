import { useState, useEffect, useCallback } from 'react';
import { useOutletContext } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Users, TrendingUp } from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';

interface OutletContext {
  distributorId: string;
}

type Rep = {
  user_id: string | null; rep: string; retailers: number; orders: number;
  invoiced: number; collected_on_own_sales: number; outstanding: number;
  aged_30_plus: number; cash_credited: number; receipts: number;
  last_collection: string | null; efficiency_pct: number | null;
};

const money = (n: number) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');

const SecondaryCollections = () => {
  const { distributorId } = useOutletContext<OutletContext>();
  const db = supabase as any;
  const [reps, setReps] = useState<Rep[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!distributorId) return;
    setLoading(true);
    try {
      const { data, error } = await db.rpc('distributor_collections_by_rep', {
        p_distributor_id: distributorId,
      });
      if (error) throw error;
      setReps((data ?? []) as Rep[]);
    } catch (err) {
      console.error(err);
      toast.error('Could not load collections');
    } finally {
      setLoading(false);
    }
  }, [db, distributorId]);

  useEffect(() => { load(); }, [load]);

  const sum = (k: keyof Rep) =>
    reps.reduce((s, r) => s + (Number(r[k]) || 0), 0);

  const totalInvoiced = sum('invoiced');
  const totalCollected = sum('collected_on_own_sales');
  const overall = totalInvoiced > 0 ? (100 * totalCollected) / totalInvoiced : 0;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Collections by Rep</h1>
        <p className="text-sm text-muted-foreground">
          Who is carrying the outstanding, and who is bringing the cash back
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardContent className="p-4">
          <p className="text-xs text-muted-foreground">Billed</p>
          <p className="text-2xl font-semibold tabular-nums">{money(totalInvoiced)}</p>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <p className="text-xs text-muted-foreground">Collected</p>
          <p className="text-2xl font-semibold tabular-nums text-emerald-600">{money(totalCollected)}</p>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <p className="text-xs text-muted-foreground">Outstanding</p>
          <p className="text-2xl font-semibold tabular-nums text-rose-600">{money(sum('outstanding'))}</p>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <p className="text-xs text-muted-foreground">Collection efficiency</p>
          <p className="text-2xl font-semibold tabular-nums">{overall.toFixed(1)}%</p>
          <Progress value={Math.min(100, overall)} className="h-1.5 mt-2" />
        </CardContent></Card>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <p className="p-8 text-center text-sm text-muted-foreground">Loading…</p>
          ) : reps.length === 0 ? (
            <div className="p-12 text-center">
              <Users className="h-10 w-10 mx-auto text-muted-foreground/40" />
              <p className="mt-2 text-muted-foreground">No reps have sold to these retailers yet</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b bg-muted/20">
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Rep</th>
                    <th className="px-3 py-2 font-medium text-right">Shops</th>
                    <th className="px-3 py-2 font-medium text-right">Billed</th>
                    <th className="px-3 py-2 font-medium text-right">Collected</th>
                    <th className="px-3 py-2 font-medium text-right">Outstanding</th>
                    <th className="px-3 py-2 font-medium text-right">Over 30d</th>
                    {/* Cash credited answers a different question from Collected:
                        what this person brought in, whoever made the sale. */}
                    <th className="px-3 py-2 font-medium text-right">Cash brought in</th>
                    <th className="px-3 py-2 font-medium">Last receipt</th>
                    <th className="px-3 py-2 font-medium w-[120px]">Efficiency</th>
                  </tr>
                </thead>
                <tbody>
                  {reps.map((r) => (
                    <tr key={r.user_id ?? r.rep} className="border-b last:border-0 hover:bg-muted/30">
                      <td className="px-3 py-2 font-medium">{r.rep}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{r.retailers}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(r.invoiced)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-emerald-600">
                        {money(r.collected_on_own_sales)}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums font-medium">
                        {money(r.outstanding)}
                      </td>
                      <td className={`px-3 py-2 text-right tabular-nums ${
                        Number(r.aged_30_plus) > 0 ? 'text-rose-600' : 'text-muted-foreground'
                      }`}>
                        {Number(r.aged_30_plus) > 0 ? money(r.aged_30_plus) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {money(r.cash_credited)}
                        <span className="block text-[11px] text-muted-foreground">
                          {r.receipts} receipt{r.receipts === 1 ? '' : 's'}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {r.last_collection ? format(new Date(r.last_collection), 'dd MMM yy') : '—'}
                      </td>
                      <td className="px-3 py-2">
                        {r.efficiency_pct == null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <div className="flex items-center gap-2">
                            <Progress value={Math.min(100, Number(r.efficiency_pct))} className="h-1.5 flex-1" />
                            <span className="tabular-nums text-xs w-10 text-right">
                              {r.efficiency_pct}%
                            </span>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground flex items-start gap-1.5">
        <TrendingUp className="h-3.5 w-3.5 mt-0.5 shrink-0" />
        Collected counts money recovered against orders that rep booked. Cash brought in
        counts receipts credited to them, whoever made the sale — the two differ when one
        rep collects on another's invoice. Age is measured from the invoice date; once
        payment terms are configured it becomes true overdue.
      </p>
    </div>
  );
};

export default SecondaryCollections;
