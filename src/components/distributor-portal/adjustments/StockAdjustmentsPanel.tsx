/**
 * Stock adjustments: overview, the approval queue, and the history.
 *
 * Totals only ever count POSTED documents. Counting a draft would show a loss
 * the company has not agreed to and that no stock has moved for.
 */
import { useMemo, useState } from 'react';
import {
  Card, CardContent, CardHeader, CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import AdjustmentReports from './AdjustmentReports';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { Plus, Eye, Loader2, Undo2, Paperclip } from 'lucide-react';
import { formatBaseQty } from '@/hooks/useStockTransfers';
import {
  useStockAdjustments, approveAdjustment, rejectAdjustment, cancelAdjustment,
  postAdjustment, reverseAdjustment, submitAdjustment,
  ADJ_STATUS_CLASS, ADJ_STATUS_LABELS,
  type AdjustmentRegisterRow, type AdjustmentStatus,
} from '@/hooks/useStockAdjustments';
import CreateAdjustmentDialog from './CreateAdjustmentDialog';
import AdjustmentDetailDialog from './AdjustmentDetailDialog';

interface WarehouseOption { id: string; name: string; code?: string | null }

interface Props {
  distributorId: string;
  warehouses: WarehouseOption[];
}

const day = (v?: string | null) =>
  v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—';

export default function StockAdjustmentsPanel({ distributorId, warehouses }: Props) {
  const [warehouseId, setWarehouseId] = useState<string>('all');
  const [reasonCode, setReasonCode] = useState<string>('all');

  const { loading, rows, summary, reasons, queues, refresh } = useStockAdjustments(
    distributorId,
    {
      warehouseId: warehouseId === 'all' ? null : warehouseId,
      reasonCode: reasonCode === 'all' ? null : reasonCode,
    },
  );

  const [creating, setCreating] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  /** A free-text prompt: reject and reverse both need a reason in writing. */
  const [prompt, setPrompt] = useState<
    { row: AdjustmentRegisterRow; kind: 'reject' | 'reverse' } | null>(null);
  const [promptText, setPromptText] = useState('');

  const run = async (id: string, fn: () => Promise<any>, ok: string) => {
    setBusyId(id);
    try { await fn(); toast.success(ok); await refresh(); }
    catch (e: any) { toast.error(e?.message || 'That did not work'); }
    finally { setBusyId(null); }
  };

  const submitPrompt = async () => {
    if (!prompt) return;
    const text = promptText.trim();
    if (!text) { toast.error('Say why'); return; }
    const { row, kind } = prompt;
    setPrompt(null); setPromptText('');
    await run(row.adjustment_id,
      () => (kind === 'reject'
        ? rejectAdjustment(row.adjustment_id, text)
        : reverseAdjustment(row.adjustment_id, text)),
      kind === 'reject' ? 'Rejected' : 'Reversed');
  };

  const tiles = useMemo(() => ([
    { label: 'Adjustments', value: summary?.total_adjustments ?? 0, hint: 'In this period' },
    { label: 'Awaiting approval', value: summary?.pending_approval ?? 0, hint: 'Need a decision' },
    {
      label: 'Stock added',
      value: formatBaseQty(Number(summary?.increase_qty_base ?? 0), 'g'),
      hint: 'Posted only',
    },
    {
      label: 'Stock removed',
      value: formatBaseQty(Number(summary?.decrease_qty_base ?? 0), 'g'),
      hint: 'Posted only',
    },
  ]), [summary]);

  const RowTools = ({ r }: { r: AdjustmentRegisterRow }) => (
    <Button size="icon" variant="ghost" className="h-8 w-8"
            onClick={() => setDetailId(r.adjustment_id)}
            aria-label="View the adjustment" title="View the adjustment">
      <Eye className="h-4 w-4" />
    </Button>
  );

  const Queue = ({ list, empty, action }: {
    list: AdjustmentRegisterRow[];
    empty: string;
    action?: (r: AdjustmentRegisterRow) => React.ReactNode;
  }) => (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Document</TableHead>
            <TableHead>Reason</TableHead>
            <TableHead className="text-right">Change</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Action</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                {empty}
              </TableCell>
            </TableRow>
          )}
          {list.map(r => (
            <TableRow key={r.adjustment_id}>
              <TableCell className="whitespace-nowrap">
                <span className="font-medium">{r.adjustment_number}</span>
                <span className="block text-xs text-muted-foreground">
                  {day(r.adjustment_date)} · {r.total_lines} line{r.total_lines === 1 ? '' : 's'}
                  {r.warehouse_name ? ` · ${r.warehouse_name}` : ''}
                  {r.attachments > 0 && (
                    <Paperclip className="h-3 w-3 inline ml-1 align-[-1px]" />
                  )}
                </span>
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {r.reason_label}
                {r.required_level === 'owner' && (
                  <span className="block text-xs text-amber-700 dark:text-amber-400">
                    Needs an owner
                  </span>
                )}
              </TableCell>
              <TableCell className="text-right whitespace-nowrap tabular-nums">
                {Number(r.increase_qty_base) > 0 && (
                  <span className="text-green-600 dark:text-green-400">
                    +{formatBaseQty(Number(r.increase_qty_base), 'g')}
                  </span>
                )}
                {Number(r.increase_qty_base) > 0 && Number(r.decrease_qty_base) > 0 && ' / '}
                {Number(r.decrease_qty_base) > 0 && (
                  <span className="text-destructive">
                    −{formatBaseQty(Number(r.decrease_qty_base), 'g')}
                  </span>
                )}
              </TableCell>
              <TableCell>
                <Badge variant="secondary" className={ADJ_STATUS_CLASS[r.status]}>
                  {ADJ_STATUS_LABELS[r.status]}
                </Badge>
              </TableCell>
              <TableCell className="text-right whitespace-nowrap">
                <div className="flex justify-end items-center gap-0.5">
                  <RowTools r={r} />
                  {action?.(r)}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold">Stock adjustments</h2>
          <p className="text-sm text-muted-foreground">
            Correct the system against what is really in the warehouse, with a reason
            and an approval behind every change.
          </p>
        </div>
        <Button onClick={() => setCreating(true)}>
          <Plus className="h-4 w-4 mr-1.5" />New adjustment
        </Button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {tiles.map(t => (
          <Card key={t.label}>
            <CardHeader className="pb-1.5">
              <CardTitle className="text-xs font-medium text-muted-foreground">
                {t.label}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xl font-semibold tabular-nums">{t.value}</p>
              <p className="text-xs text-muted-foreground">{t.hint}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {summary?.value_incomplete && (
        <p className="text-xs text-muted-foreground">
          Some posted lines carry no unit cost, so any value figure understates the total.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Select value={warehouseId} onValueChange={setWarehouseId}>
          <SelectTrigger className="w-[200px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All warehouses</SelectItem>
            {warehouses.map(w => (
              <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={reasonCode} onValueChange={setReasonCode}>
          <SelectTrigger className="w-[200px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All reasons</SelectItem>
            {reasons.map(r => (
              <SelectItem key={r.code} value={r.code}>{r.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground flex items-center gap-2 py-8">
          <Loader2 className="h-4 w-4 animate-spin" />Loading…
        </p>
      ) : (
        <Tabs defaultValue="awaiting">
          <TabsList>
            <TabsTrigger value="awaiting">
              Awaiting approval
              {queues.awaiting.length > 0 && (
                <Badge variant="secondary" className="ml-1.5">{queues.awaiting.length}</Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="drafts">
              Drafts
              {queues.drafts.length > 0 && (
                <Badge variant="secondary" className="ml-1.5">{queues.drafts.length}</Badge>
              )}
            </TabsTrigger>
            {queues.toPost.length > 0 && (
              <TabsTrigger value="topost">
                To post<Badge variant="secondary" className="ml-1.5">{queues.toPost.length}</Badge>
              </TabsTrigger>
            )}
            <TabsTrigger value="history">History</TabsTrigger>
            <TabsTrigger value="reports">Reports</TabsTrigger>
          </TabsList>

          <TabsContent value="awaiting" className="mt-4">
            <Queue list={queues.awaiting} empty="Nothing is waiting for approval."
                   action={r => (
                     <>
                       <Button size="sm" variant="outline" className="ml-1"
                               disabled={busyId === r.adjustment_id}
                               onClick={() => { setPrompt({ row: r, kind: 'reject' }); setPromptText(''); }}>
                         Reject
                       </Button>
                       <Button size="sm" className="ml-1"
                               disabled={busyId === r.adjustment_id}
                               onClick={() => run(r.adjustment_id,
                                 () => approveAdjustment(r.adjustment_id), 'Approved')}>
                         Approve
                       </Button>
                     </>
                   )} />
          </TabsContent>

          <TabsContent value="drafts" className="mt-4">
            <Queue list={queues.drafts} empty="No drafts."
                   action={r => (
                     <>
                       <Button size="sm" variant="outline" className="ml-1"
                               disabled={busyId === r.adjustment_id}
                               onClick={() => run(r.adjustment_id,
                                 () => cancelAdjustment(r.adjustment_id, 'Discarded'), 'Discarded')}>
                         Discard
                       </Button>
                       <Button size="sm" className="ml-1"
                               disabled={busyId === r.adjustment_id}
                               onClick={() => run(r.adjustment_id,
                                 () => submitAdjustment(r.adjustment_id), 'Sent for approval')}>
                         Submit
                       </Button>
                     </>
                   )} />
          </TabsContent>

          <TabsContent value="topost" className="mt-4">
            <Queue list={queues.toPost} empty="Nothing approved is waiting to post."
                   action={r => (
                     <Button size="sm" className="ml-1"
                             disabled={busyId === r.adjustment_id}
                             onClick={() => run(r.adjustment_id,
                               () => postAdjustment(r.adjustment_id), 'Posted to stock')}>
                       Post
                     </Button>
                   )} />
          </TabsContent>

          <TabsContent value="history" className="mt-4">
            <Queue list={queues.history} empty="Nothing posted yet."
                   action={r => (
                     r.status === 'posted' && !r.reversed_at ? (
                       <Button size="sm" variant="outline" className="ml-1"
                               disabled={busyId === r.adjustment_id}
                               onClick={() => { setPrompt({ row: r, kind: 'reverse' }); setPromptText(''); }}>
                         <Undo2 className="h-3.5 w-3.5 mr-1" />Reverse
                       </Button>
                     ) : null
                   )} />
          </TabsContent>

          <TabsContent value="reports" className="mt-4">
            <AdjustmentReports distributorId={distributorId} />
          </TabsContent>
        </Tabs>
      )}

      <CreateAdjustmentDialog
        open={creating} onOpenChange={setCreating}
        distributorId={distributorId} warehouses={warehouses}
        reasons={reasons} onSuccess={refresh} />

      <AdjustmentDetailDialog adjustmentId={detailId}
                              onOpenChange={o => { if (!o) setDetailId(null); }} />

      <Dialog open={!!prompt} onOpenChange={o => { if (!o) setPrompt(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {prompt?.kind === 'reject' ? 'Reject' : 'Reverse'} {prompt?.row.adjustment_number}
            </DialogTitle>
            <DialogDescription>
              {prompt?.kind === 'reject'
                ? 'The person who raised it will see this.'
                : 'A posted adjustment is never edited. This raises an equal and opposite document that points back at it, and both stay on the record.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label>Reason</Label>
            <Textarea rows={3} value={promptText}
                      onChange={e => setPromptText(e.target.value)}
                      placeholder="Why?" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPrompt(null)}>Cancel</Button>
            <Button onClick={submitPrompt}
                    variant={prompt?.kind === 'reject' ? 'destructive' : 'default'}>
              {prompt?.kind === 'reject' ? 'Reject' : 'Reverse'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
