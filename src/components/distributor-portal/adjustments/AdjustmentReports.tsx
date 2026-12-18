/**
 * What the adjustments add up to.
 *
 * Two decisions worth knowing about when reading these numbers.
 *
 * A reversed write-off and its reversal are BOTH counted, so they net to
 * nothing. Counting only one half -- which is what happens if you filter on
 * status 'posted', since reversing a document flips the original to
 * 'reversed' -- reports the correction without the loss it corrects, and a
 * mistake that was properly undone reads as stock appearing from nowhere.
 *
 * Value is kept apart from quantity and carries its own warning, because only
 * a minority of stock rows have a unit cost. Showing a rupee total built from
 * the lines that happen to have one, beside a quantity total built from all of
 * them, invites a comparison that is not true.
 */
import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AlertTriangle, Download, Clock } from 'lucide-react';
import { toast } from 'sonner';

type Row = Record<string, any>;
type Report = {
  by_reason: Row[]; by_product: Row[]; by_warehouse: Row[]; by_month: Row[];
  by_person: Row[]; pending_ageing: Row[];
  reversals: { reversed_documents: number; reversal_documents: number };
  totals: { documents: number; lines: number; lines_without_cost: number;
            value_is_partial: boolean };
};

const num = (v: any, dp = 2) =>
  Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: dp });

const money = (v: any) =>
  '₹' + Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

export default function AdjustmentReports({
  distributorId, warehouseId,
}: { distributorId: string; warehouseId?: string | null }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [data, setData] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!distributorId) return;
    let cancelled = false;
    (async () => {
      setLoading(true); setError(null);
      const { data: d, error: e } = await supabase.rpc('stock_adjustment_report', {
        p_distributor_id: distributorId,
        p_from: from || null, p_to: to || null,
        p_warehouse_id: warehouseId || null,
      });
      if (cancelled) return;
      if (e) setError(e.message); else setData(d as Report);
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [distributorId, warehouseId, from, to]);

  const exportCsv = () => {
    if (!data) return;
    const esc = (s: unknown) => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const lines: string[] = [];
    const section = (title: string, rows: Row[], cols: [string, string][]) => {
      if (!rows?.length) return;
      lines.push(esc(title));
      lines.push(cols.map(([h]) => esc(h)).join(','));
      rows.forEach((r) => lines.push(cols.map(([, k]) => esc(r[k])).join(',')));
      lines.push('');
    };
    section('By reason', data.by_reason, [
      ['Reason','reason_label'],['Unit family','unit_category'],['Unit','display_unit'],
      ['Documents','documents'],['Out','qty_out'],['In','qty_in'],['Net out','net_out'],
      ['Value','value']]);
    section('By product', data.by_product, [
      ['Product','product_name'],['Unit','display_unit'],['Documents','documents'],
      ['Out','qty_out'],['In','qty_in'],['Net out','net_out'],['Value','value']]);
    section('By warehouse', data.by_warehouse, [
      ['Warehouse','warehouse_name'],['Unit','display_unit'],['Documents','documents'],
      ['Out','qty_out'],['Net out','net_out']]);
    section('By month', data.by_month, [
      ['Month','month'],['Unit','display_unit'],['Documents','documents'],
      ['Net out','net_out'],['Value','value']]);
    section('Who raised and who approved', data.by_person, [
      ['Name','name'],['Raised','raised'],['Approved','approved']]);
    section('Waiting for approval', data.pending_ageing, [
      ['Document','adjustment_number'],['Status','status'],
      ['Needs','required_level'],['Days waiting','days_waiting']]);

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `stock-adjustment-report-${new Date().toISOString().slice(0,10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast.success('Report exported');
  };

  if (loading) {
    return <div className="space-y-3">{[0,1,2].map(i => <Skeleton key={i} className="h-28" />)}</div>;
  }
  if (error) {
    return <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700
                            dark:border-red-900 dark:bg-red-950 dark:text-red-300">
      Could not build the report: {error}
    </div>;
  }
  if (!data || data.totals.documents === 0) {
    return <Empty>No adjustment has been posted in this period, so there is nothing to report yet.</Empty>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs text-muted-foreground mb-1">From</label>
          <Input type="date" className="w-[160px]" value={from}
                 onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="block text-xs text-muted-foreground mb-1">To</label>
          <Input type="date" className="w-[160px]" value={to}
                 onChange={(e) => setTo(e.target.value)} />
        </div>
        <div className="flex-1" />
        <Button variant="outline" size="sm" onClick={exportCsv}>
          <Download className="h-3.5 w-3.5 mr-1.5" /> Export
        </Button>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        <Badge variant="outline">{data.totals.documents} posted</Badge>
        <Badge variant="outline">{data.totals.lines} lines</Badge>
        {data.reversals.reversed_documents > 0 && (
          <Badge variant="outline" className="text-amber-600">
            {data.reversals.reversed_documents} later reversed
          </Badge>
        )}
      </div>

      {data.totals.value_is_partial && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2
                        dark:border-amber-900 dark:bg-amber-950">
          <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              <b>{data.totals.lines_without_cost}</b> of {data.totals.lines} lines have no unit
              cost recorded, so every value below counts only part of what moved. The quantities
              are complete; the rupee figures are not.
            </span>
          </div>
        </div>
      )}

      {data.pending_ageing.length > 0 && (
        <Section title="Waiting for approval" icon={<Clock className="h-3.5 w-3.5" />}>
          <Table head={['Document','Status','Needs','Waiting']}>
            {data.pending_ageing.map((r, i) => (
              <tr key={i} className="border-b last:border-0">
                <Td>{r.adjustment_number}</Td>
                <Td className="capitalize">{String(r.status).replace('_',' ')}</Td>
                <Td className="capitalize">{r.required_level}</Td>
                <Td className={Number(r.days_waiting) >= 3 ? 'text-amber-600 font-medium' : ''}>
                  {r.days_waiting} day{Number(r.days_waiting) === 1 ? '' : 's'}
                </Td>
              </tr>
            ))}
          </Table>
        </Section>
      )}

      <Section title="Why stock was adjusted">
        <Table head={['Reason','Unit family','Out','In','Net out','Value','Documents']}>
          {data.by_reason.map((r, i) => (
            <tr key={i} className="border-b last:border-0">
              <Td className="font-medium">{r.reason_label || r.reason_code}</Td>
              <Td>{r.unit_category}</Td>
              <Td num>{num(r.qty_out, r.decimals)} <U>{r.display_unit}</U></Td>
              <Td num>{num(r.qty_in, r.decimals)} <U>{r.display_unit}</U></Td>
              <Td num className={Number(r.net_out) > 0 ? 'text-red-600 font-medium' : ''}>
                {num(r.net_out, r.decimals)} <U>{r.display_unit}</U>
              </Td>
              <Td num>{money(r.value)}</Td>
              <Td num>{r.documents}</Td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section title="Which products" hint="Biggest net loss first">
        <Table head={['Product','Out','In','Net out','Value','Documents']}>
          {data.by_product.slice(0, 15).map((r, i) => (
            <tr key={i} className="border-b last:border-0">
              <Td className="font-medium">{r.product_name}</Td>
              <Td num>{num(r.qty_out, r.decimals)} <U>{r.display_unit}</U></Td>
              <Td num>{num(r.qty_in, r.decimals)} <U>{r.display_unit}</U></Td>
              <Td num className={Number(r.net_out) > 0 ? 'text-red-600 font-medium' : ''}>
                {num(r.net_out, r.decimals)} <U>{r.display_unit}</U>
              </Td>
              <Td num>{money(r.value)}</Td>
              <Td num>{r.documents}</Td>
            </tr>
          ))}
        </Table>
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="By warehouse">
          <Table head={['Warehouse','Net out','Documents']}>
            {data.by_warehouse.map((r, i) => (
              <tr key={i} className="border-b last:border-0">
                <Td className="font-medium">{r.warehouse_name || '—'}</Td>
                <Td num>{num(r.net_out, r.decimals)} <U>{r.display_unit}</U></Td>
                <Td num>{r.documents}</Td>
              </tr>
            ))}
          </Table>
        </Section>

        <Section title="Month by month">
          <Table head={['Month','Net out','Value','Documents']}>
            {data.by_month.map((r, i) => (
              <tr key={i} className="border-b last:border-0">
                <Td className="font-medium">{r.month}</Td>
                <Td num>{num(r.net_out, r.decimals)} <U>{r.display_unit}</U></Td>
                <Td num>{money(r.value)}</Td>
                <Td num>{r.documents}</Td>
              </tr>
            ))}
          </Table>
        </Section>
      </div>

      <Section title="Who raised them, and who approved them"
               hint="Separation of duties is only real if somebody can see it">
        <Table head={['Name','Raised','Approved']}>
          {data.by_person.map((r, i) => (
            <tr key={i} className="border-b last:border-0">
              <Td className="font-medium">{r.name || 'Unknown'}</Td>
              <Td num>{r.raised}</Td>
              <Td num>{r.approved}</Td>
            </tr>
          ))}
        </Table>
      </Section>
    </div>
  );
}

/* -- presentational helpers -------------------------------------------- */
const Section = ({ title, hint, icon, children }: any) => (
  <Card className="p-3 min-w-0 overflow-hidden">
    <div className="flex items-center gap-2 mb-2">
      {icon}
      <h3 className="text-sm font-medium">{title}</h3>
      {hint && <span className="text-[11px] text-muted-foreground">— {hint}</span>}
    </div>
    {children}
  </Card>
);
const Table = ({ head, children }: any) => (
  <div className="overflow-x-auto max-w-full">
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b text-xs text-muted-foreground">
          {head.map((h: string, i: number) => (
            <th key={h} className={`py-1.5 pr-3 font-medium ${i === 0 ? 'text-left' : 'text-right'}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);
const Td = ({ children, num: isNum, className = '' }: any) => (
  <td className={`py-2 pr-3 ${isNum ? 'text-right tabular-nums whitespace-nowrap' : ''} ${className}`}>
    {children}
  </td>
);
const U = ({ children }: any) => (
  <span className="text-[11px] text-muted-foreground">{children}</span>
);
const Empty = ({ children }: any) => (
  <div className="rounded-md border border-dashed px-4 py-8 text-center text-xs text-muted-foreground">
    {children}
  </div>
);
