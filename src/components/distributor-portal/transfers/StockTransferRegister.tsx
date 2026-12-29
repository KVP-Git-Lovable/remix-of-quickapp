/**
 * Stock Transfer Register.
 *
 * One row per movement: From warehouse -> To warehouse, what was dispatched,
 * what was received, and the difference. This is the view that replaces
 * comparing two warehouse ledgers by hand.
 */
import { useMemo } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  ArrowRight, Download, RotateCcw, AlertTriangle, Loader2, Inbox,
} from 'lucide-react';
import { downloadCsv } from '@/lib/banners/exportCsv';
import {
  TRANSFER_STATUS_LABELS, TRANSFER_STATUS_CLASS,
  type TransferFilters, type TransferRegisterRow, type TransferSummary,
  type AgeingRow, type TransferStatus,
} from '@/hooks/useStockTransfers';

interface WarehouseOption { id: string; name: string }

interface Props {
  rows: TransferRegisterRow[];
  summary: TransferSummary | null;
  ageing: AgeingRow[];
  loading: boolean;
  error: string | null;
  filters: TransferFilters;
  updateFilters: (patch: Partial<TransferFilters>) => void;
  resetFilters: () => void;
  warehouses: WarehouseOption[];
  products: { id: string; name: string }[];
  onOpenTransfer: (row: TransferRegisterRow) => void;
  /** View / download buttons, so the register is not a dead end. */
  rowTools?: (row: TransferRegisterRow) => React.ReactNode;
}

const kg = (n: number) => `${Number(n.toFixed(3))} KG`;
const date = (ts?: string | null) =>
  ts ? new Date(ts).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' }) : '-';

const StockTransferRegister = ({
  rows, summary, ageing, loading, error,
  filters, updateFilters, resetFilters,
  warehouses, products, onOpenTransfer, rowTools,
}: Props) => {
  const tiles = useMemo(() => ([
    { label: 'Total transferred', value: kg(summary?.transferred_kg ?? 0), tone: '' },
    { label: 'Currently in transit', value: kg(summary?.in_transit_kg ?? 0), tone: 'text-indigo-600' },
    { label: 'Received', value: kg(summary?.received_kg ?? 0), tone: 'text-green-600' },
    {
      label: 'Short / damaged',
      value: kg((summary?.shortage_kg ?? 0) + (summary?.damaged_kg ?? 0)),
      tone: (summary?.shortage_kg ?? 0) + (summary?.damaged_kg ?? 0) > 0 ? 'text-destructive' : '',
    },
  ]), [summary]);

  const exportCsv = () => {
    downloadCsv(
      'stock-transfer-register',
      ['Indent', 'Status', 'Raised', 'From', 'To', 'Dispatched (KG)', 'Received (KG)',
       'Damaged (KG)', 'Short (KG)', 'In transit (KG)', 'Dispatched', 'Received on',
       'Raised by', 'Dispatched by', 'Received by', 'Reference', 'Vehicle', 'Transporter',
       'Transit days'],
      rows.map(r => [
        r.transfer_number,
        TRANSFER_STATUS_LABELS[r.status] ?? r.status,
        date(r.raised_at), r.source_warehouse, r.dest_warehouse,
        r.dispatched_kg, r.received_kg, r.damaged_kg, r.shortage_kg, r.in_transit_kg,
        date(r.dispatched_at), date(r.received_at),
        r.raised_by_name ?? '', r.dispatched_by_name ?? '', r.received_by_name ?? '',
        r.dispatch_reference ?? '', r.vehicle_number ?? '', r.transporter_name ?? '',
        r.transit_days ?? '',
      ]),
    );
  };

  return (
    <div className="space-y-4">
      {/* ---------- headline figures ---------- */}
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        {tiles.map(t => (
          <Card key={t.label}>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{t.label}</p>
              <p className={`text-xl font-semibold mt-1 tabular-nums ${t.tone}`}>{t.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* ---------- in-transit ageing ---------- */}
      {(summary?.open_transfers ?? 0) > 0 && (
        <Card>
          <CardContent className="p-4">
            <p className="text-sm font-medium mb-3">Stock in transit, by age</p>
            <div className="grid gap-3 sm:grid-cols-3">
              {ageing.map(a => (
                <div key={a.bucket}
                     className={`rounded-md border p-3 ${
                       a.bucket === 'Over 5 days' && a.transfers > 0
                         ? 'border-destructive/50 bg-destructive/5' : ''}`}>
                  <p className="text-xs text-muted-foreground">{a.bucket}</p>
                  <p className="text-lg font-semibold tabular-nums">{kg(a.in_transit_kg)}</p>
                  <p className="text-xs text-muted-foreground">
                    {a.transfers} transfer{a.transfers === 1 ? '' : 's'}
                    {a.oldest_days > 0 && ` · oldest ${a.oldest_days}d`}
                  </p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ---------- filters ---------- */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label className="text-xs">From date</Label>
              <Input type="date" value={filters.from ?? ''}
                     onChange={e => updateFilters({ from: e.target.value || null })} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">To date</Label>
              <Input type="date" value={filters.to ?? ''}
                     onChange={e => updateFilters({ to: e.target.value || null })} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">From warehouse</Label>
              <Select value={filters.sourceWarehouseId}
                      onValueChange={v => updateFilters({ sourceWarehouseId: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All warehouses</SelectItem>
                  {warehouses.map(w => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">To warehouse</Label>
              <Select value={filters.destWarehouseId}
                      onValueChange={v => updateFilters({ destWarehouseId: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All warehouses</SelectItem>
                  {warehouses.map(w => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Status</Label>
              <Select value={filters.status} onValueChange={v => updateFilters({ status: v as any })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Any status</SelectItem>
                  {(Object.keys(TRANSFER_STATUS_LABELS) as TransferStatus[]).map(s => (
                    <SelectItem key={s} value={s}>{TRANSFER_STATUS_LABELS[s]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Product</Label>
              <Select value={filters.productId} onValueChange={v => updateFilters({ productId: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All products</SelectItem>
                  {products.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Batch</Label>
              <Input value={filters.batch} placeholder="Batch number"
                     onChange={e => updateFilters({ batch: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Indent number</Label>
              <Input value={filters.number} placeholder="IND-2026-..."
                     onChange={e => updateFilters({ number: e.target.value })} />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={resetFilters}>
              <RotateCcw className="h-3.5 w-3.5 mr-1" /> Clear filters
            </Button>
            <Button variant="outline" size="sm" onClick={exportCsv} disabled={rows.length === 0}>
              <Download className="h-3.5 w-3.5 mr-1" /> Export to Excel
            </Button>
            <span className="text-xs text-muted-foreground self-center ml-auto">
              {rows.length} movement{rows.length === 1 ? '' : 's'}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* ---------- the register ---------- */}
      <Card>
        <CardContent className="p-0">
          {error ? (
            <div className="p-6 text-sm text-destructive">{error}</div>
          ) : loading ? (
            <div className="p-10 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></div>
          ) : rows.length === 0 ? (
            <div className="p-10 text-center text-sm text-muted-foreground">
              <Inbox className="h-6 w-6 mx-auto mb-2 opacity-60" />
              No stock movements match these filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Indent</TableHead>
                    <TableHead>From &rarr; To</TableHead>
                    <TableHead className="text-right">Dispatched</TableHead>
                    <TableHead className="text-right">Received</TableHead>
                    <TableHead className="text-right">Difference</TableHead>
                    <TableHead>Status</TableHead>
                    {rowTools && <TableHead className="text-right">Actions</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map(r => {
                    const diff = r.received_kg - r.dispatched_kg;
                    return (
                      <TableRow key={r.transfer_id}
                                className="cursor-pointer hover:bg-muted/50"
                                onClick={() => onOpenTransfer(r)}>
                        <TableCell className="whitespace-nowrap">
                          <div className="font-medium">{r.transfer_number}</div>
                          <div className="text-xs text-muted-foreground">
                            {date(r.raised_at)}
                            {r.is_direct && ' · direct'}
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <span className="flex items-center gap-1.5 text-sm">
                            {r.source_warehouse}
                            <ArrowRight className="h-3 w-3 text-muted-foreground shrink-0" />
                            {r.dest_warehouse}
                          </span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums whitespace-nowrap">{kg(r.dispatched_kg)}</TableCell>
                        <TableCell className="text-right tabular-nums whitespace-nowrap text-green-600">
                          {kg(r.received_kg)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums whitespace-nowrap">
                          {r.in_transit_kg > 0 ? (
                            <span className="text-indigo-600">{kg(r.in_transit_kg)} in transit</span>
                          ) : diff === 0 ? (
                            <span className="text-muted-foreground">0</span>
                          ) : (
                            <span className="text-destructive inline-flex items-center gap-1">
                              <AlertTriangle className="h-3 w-3" />{kg(diff)}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge variant="secondary" className={TRANSFER_STATUS_CLASS[r.status]}>
                            {TRANSFER_STATUS_LABELS[r.status] ?? r.status}
                          </Badge>
                        </TableCell>
                        {rowTools && (
                          <TableCell className="text-right whitespace-nowrap">
                            <div className="flex justify-end items-center gap-0.5">
                              {rowTools(r)}
                            </div>
                          </TableCell>
                        )}
                      </TableRow>
                    );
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

export default StockTransferRegister;
