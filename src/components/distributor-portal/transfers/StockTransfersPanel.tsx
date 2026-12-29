/**
 * Stock Transfers: the work queues, what is in transit, and the register.
 *
 * Queues are driven off the register RPC rather than a second query, so the
 * numbers on the tabs can never disagree with the report.
 */
import { useEffect, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import {
  Plus, ArrowRight, Truck, PackageCheck, ClipboardCheck, Loader2, Inbox, XCircle,
  Eye, Download,
} from 'lucide-react';
import {
  useStockTransfers, cancelTransfer, closeTransfer,
  TRANSFER_STATUS_LABELS, TRANSFER_STATUS_CLASS,
  type TransferRegisterRow,
} from '@/hooks/useStockTransfers';
import CreateIndentDialog from './CreateIndentDialog';
import {
  ApproveTransferDialog, DispatchTransferDialog, ReceiveTransferDialog,
} from './TransferWorkflowDialogs';
import TransferDetailDialog from './TransferDetailDialog';
import { downloadIndentNote } from '@/utils/indentNoteGenerator';
import { loadTransferDetail } from '@/hooks/useStockTransfers';
import StockTransferRegister from './StockTransferRegister';

interface Props {
  distributorId: string;
  warehouses: { id: string; name: string; code?: string | null }[];
  products: { id: string; name: string }[];
  /** Lets the inventory page refresh its stock figures after a move. */
  onStockChanged?: () => void;
}

const kg = (n: number) => `${Number(n.toFixed(3))} KG`;
const date = (ts?: string | null) =>
  ts ? new Date(ts).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '-';

const StockTransfersPanel = ({ distributorId, warehouses, products, onStockChanged }: Props) => {
  const st = useStockTransfers(distributorId);
  const [cfg, setCfg] = useState<{ enabled: boolean; allowDirect: boolean } | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [approveId, setApproveId] = useState<TransferRegisterRow | null>(null);
  const [dispatchId, setDispatchId] = useState<TransferRegisterRow | null>(null);
  const [receiveId, setReceiveId] = useState<TransferRegisterRow | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [printId, setPrintId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const { data, error } = await supabase
        .from('operations_config')
        .select('transfer_enabled, transfer_allow_direct')
        .eq('id', 1)
        .maybeSingle();
      if (error) { setCfg({ enabled: false, allowDirect: false }); return; }
      setCfg({
        enabled: !!(data as any)?.transfer_enabled,
        allowDirect: !!(data as any)?.transfer_allow_direct,
      });
    })();
  }, []);

  const afterChange = () => {
    void st.reload();
    onStockChanged?.();
  };

  const doCancel = async (row: TransferRegisterRow) => {
    const reason = window.prompt(`Why is ${row.transfer_number} being cancelled?`);
    if (!reason?.trim()) return;
    setBusyId(row.transfer_id);
    try {
      await cancelTransfer(row.transfer_id, reason.trim());
      toast.success(`${row.transfer_number} cancelled`);
      afterChange();
    } catch (e: any) {
      toast.error(e?.message || 'Could not cancel');
    } finally { setBusyId(null); }
  };

  const doClose = async (row: TransferRegisterRow) => {
    const reason = window.prompt(
      `Close ${row.transfer_number}? Anything still in transit (${kg(row.in_transit_kg)}) ` +
      `will be booked as a shortage.`,
    );
    if (reason === null) return;
    setBusyId(row.transfer_id);
    try {
      const res = await closeTransfer(row.transfer_id, reason.trim() || null);
      toast.success(`${row.transfer_number} closed, shortage ${res.total_shortage} base units`);
      afterChange();
    } catch (e: any) {
      toast.error(e?.message || 'Could not close');
    } finally { setBusyId(null); }
  };

  /**
   * Pull the note straight from a row. The register row has only a summary,
   * so the full document has to be fetched before it can be printed.
   */
  const doDownload = async (transferId: string) => {
    setPrintId(transferId);
    try {
      await downloadIndentNote(await loadTransferDetail(transferId));
    } catch (e: any) {
      toast.error(e?.message || 'Could not build the indent note');
    } finally { setPrintId(null); }
  };

  /** View and download, available at every stage and in the register. */
  const RowTools = ({ id }: { id: string }) => (
    <>
      <Button size="sm" variant="ghost" title="View this indent"
              aria-label="View this indent"
              onClick={() => setDetailId(id)}>
        <Eye className="h-3.5 w-3.5" />
      </Button>
      <Button size="sm" variant="ghost" title="Download the indent note"
              aria-label="Download the indent note"
              disabled={printId === id} onClick={() => doDownload(id)}>
        {printId === id
          ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
          : <Download className="h-3.5 w-3.5" />}
      </Button>
    </>
  );

  /** One queue table, reused by all three tabs. */
  const Queue = ({
    rows, empty, action,
  }: {
    rows: TransferRegisterRow[];
    empty: string;
    action: (r: TransferRegisterRow) => React.ReactNode;
  }) => (
    <Card>
      <CardContent className="p-0">
        {st.loading ? (
          <div className="p-10 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></div>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center text-sm text-muted-foreground">
            <Inbox className="h-6 w-6 mx-auto mb-2 opacity-60" />{empty}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Indent</TableHead>
                  <TableHead>From &rarr; To</TableHead>
                  <TableHead className="text-right">Quantity</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(r => (
                  <TableRow key={r.transfer_id}>
                    <TableCell className="whitespace-nowrap">
                      <button className="font-medium hover:underline text-left"
                              onClick={() => setDetailId(r.transfer_id)}>
                        {r.transfer_number}
                      </button>
                      <div className="text-xs text-muted-foreground">
                        {date(r.raised_at)} · {r.lines} line{r.lines === 1 ? '' : 's'}
                        {r.priority !== 'normal' && ` · ${r.priority}`}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <span className="flex items-center gap-1.5 text-sm">
                        {r.source_warehouse}
                        <ArrowRight className="h-3 w-3 text-muted-foreground shrink-0" />
                        {r.dest_warehouse}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      {r.status === 'pending_approval' || r.status === 'approved'
                        ? kg(r.requested_kg)
                        : kg(r.dispatched_kg)}
                      {r.in_transit_kg > 0 && (
                        <div className="text-xs text-indigo-600">{kg(r.in_transit_kg)} in transit</div>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge variant="secondary" className={TRANSFER_STATUS_CLASS[r.status]}>
                        {TRANSFER_STATUS_LABELS[r.status] ?? r.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <div className="flex justify-end items-center gap-0.5">
                        <RowTools id={r.transfer_id} />
                        {action(r)}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );

  if (cfg && !cfg.enabled) {
    return (
      <Card>
        <CardContent className="p-8 text-center">
          <Truck className="h-7 w-7 mx-auto mb-3 text-muted-foreground opacity-60" />
          <h3 className="font-semibold">Stock transfers are turned off</h3>
          <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">
            Someone with access to Operations Config can switch on inter-warehouse
            transfers for this company.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Stock transfers</h2>
          <p className="text-sm text-muted-foreground">
            Move stock between your warehouses under an indent, with a full audit trail.
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)} disabled={warehouses.length < 2}>
          <Plus className="h-4 w-4 mr-1" /> New indent
        </Button>
      </div>

      {warehouses.length < 2 && (
        <Card>
          <CardContent className="p-4 text-sm text-muted-foreground">
            A transfer needs at least two warehouses. Add another one under Warehouse
            Management above.
          </CardContent>
        </Card>
      )}

      <Tabs defaultValue="approval">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="approval">
            <ClipboardCheck className="h-3.5 w-3.5 mr-1.5" />
            Awaiting approval
            {st.pending.length > 0 && (
              <Badge variant="secondary" className="ml-1.5">{st.pending.length}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="dispatch">
            <Truck className="h-3.5 w-3.5 mr-1.5" />
            To dispatch
            {st.approved.length > 0 && (
              <Badge variant="secondary" className="ml-1.5">{st.approved.length}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="transit">
            <PackageCheck className="h-3.5 w-3.5 mr-1.5" />
            In transit
            {st.inTransit.length > 0 && (
              <Badge variant="secondary" className="ml-1.5">{st.inTransit.length}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="register">Register</TabsTrigger>
        </TabsList>

        <TabsContent value="approval" className="mt-4">
          <Queue
            rows={st.pending}
            empty="No indents are waiting for approval."
            action={r => (
              <>
                <Button size="sm" variant="ghost" title="Cancel this indent"
                        aria-label="Cancel this indent"
                        disabled={busyId === r.transfer_id} onClick={() => doCancel(r)}>
                  <XCircle className="h-3.5 w-3.5" />
                </Button>
                <Button size="sm" className="ml-1" onClick={() => setApproveId(r)}>Review</Button>
              </>
            )}
          />
        </TabsContent>

        <TabsContent value="dispatch" className="mt-4">
          <Queue
            rows={st.approved}
            empty="Nothing approved is waiting to go out."
            action={r => (
              <>
                <Button size="sm" variant="ghost" title="Cancel this indent"
                        aria-label="Cancel this indent"
                        disabled={busyId === r.transfer_id} onClick={() => doCancel(r)}>
                  <XCircle className="h-3.5 w-3.5" />
                </Button>
                <Button size="sm" className="ml-1" onClick={() => setDispatchId(r)}>Dispatch</Button>
              </>
            )}
          />
        </TabsContent>

        <TabsContent value="transit" className="mt-4">
          <Queue
            rows={st.inTransit}
            empty="No stock is in transit."
            action={r => (
              <>
                <Button size="sm" variant="outline" className="ml-1"
                        disabled={busyId === r.transfer_id} onClick={() => doClose(r)}>Close</Button>
                <Button size="sm" className="ml-1" onClick={() => setReceiveId(r)}>Receive</Button>
              </>
            )}
          />
        </TabsContent>

        <TabsContent value="register" className="mt-4">
          <StockTransferRegister
            rows={st.rows} summary={st.summary} ageing={st.ageing}
            loading={st.loading} error={st.error}
            filters={st.filters} updateFilters={st.updateFilters} resetFilters={st.resetFilters}
            warehouses={warehouses} products={products}
            onOpenTransfer={r => setDetailId(r.transfer_id)}
            rowTools={r => <RowTools id={r.transfer_id} />}
          />
        </TabsContent>
      </Tabs>

      <CreateIndentDialog
        open={createOpen} onOpenChange={setCreateOpen}
        distributorId={distributorId} warehouses={warehouses}
        allowDirect={!!cfg?.allowDirect} onSuccess={afterChange}
      />
      <ApproveTransferDialog
        open={!!approveId} onOpenChange={o => !o && setApproveId(null)}
        transferId={approveId?.transfer_id ?? null}
        transferNumber={approveId?.transfer_number} onSuccess={afterChange}
      />
      <DispatchTransferDialog
        open={!!dispatchId} onOpenChange={o => !o && setDispatchId(null)}
        transferId={dispatchId?.transfer_id ?? null}
        transferNumber={dispatchId?.transfer_number} onSuccess={afterChange}
      />
      <ReceiveTransferDialog
        open={!!receiveId} onOpenChange={o => !o && setReceiveId(null)}
        transferId={receiveId?.transfer_id ?? null}
        transferNumber={receiveId?.transfer_number} onSuccess={afterChange}
      />
      <TransferDetailDialog
        open={!!detailId} onOpenChange={o => !o && setDetailId(null)}
        transferId={detailId}
      />
    </div>
  );
};

export default StockTransfersPanel;
