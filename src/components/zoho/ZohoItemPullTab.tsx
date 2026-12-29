import React, { useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Download, Loader2, CheckCircle2 } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { useZohoItemPull, type ZohoPullAction } from '@/hooks/useZohoItemPull';

const ACTION_LABEL: Record<ZohoPullAction, string> = {
  update: 'Price will update',
  link: 'Will link',
  no_change: 'Up to date',
  unmatched: 'No matching product',
  ambiguous: 'Several possible matches',
  conflict: 'Duplicate in Zoho',
  inactive_in_zoho: 'Inactive in Zoho',
};

const actionBadge = (a: ZohoPullAction) => {
  if (a === 'update' || a === 'link') return <Badge>{ACTION_LABEL[a]}</Badge>;
  if (a === 'no_change') return <Badge variant="secondary">{ACTION_LABEL[a]}</Badge>;
  if (a === 'inactive_in_zoho') return <Badge variant="outline">{ACTION_LABEL[a]}</Badge>;
  return <Badge variant="destructive">{ACTION_LABEL[a]}</Badge>;
};

const money = (n: number | null) =>
  n === null ? '—' : `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const ZohoItemPullTab: React.FC = () => {
  const { preview, loading, applying, loadPreview, apply } = useZohoItemPull();
  const [filter, setFilter] = useState<'all' | 'changes' | 'review'>('all');
  const [search, setSearch] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const pending = (preview?.summary.update ?? 0) + (preview?.summary.link ?? 0);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (preview?.rows ?? []).filter((r) => {
      if (filter === 'changes' && r.action !== 'update' && r.action !== 'link') return false;
      if (filter === 'review' && !['unmatched', 'ambiguous', 'conflict'].includes(r.action)) return false;
      if (q && !`${r.zoho_name} ${r.product_name ?? ''} ${r.zoho_sku ?? ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [preview, filter, search]);

  const handlePreview = async () => {
    try {
      const p = await loadPreview();
      toast({ title: 'Zoho items loaded', description: `${p.summary.total} item(s) read from ${p.organization.name}. Nothing changed yet.` });
    } catch (e) {
      toast({ title: 'Could not read Zoho items', description: e instanceof Error ? e.message : 'Unknown error', variant: 'destructive' });
    }
  };

  const handleApply = async () => {
    try {
      const r = await apply();
      toast({ title: 'Products updated from Zoho', description: `${r.applied} updated, ${r.failed} failed.` });
    } catch (e) {
      toast({ title: 'Update failed', description: e instanceof Error ? e.message : 'Unknown error', variant: 'destructive' });
    }
  };

  const cards = preview
    ? [
        { label: 'Zoho items', value: preview.summary.total },
        { label: 'Price updates', value: preview.summary.update },
        { label: 'New links', value: preview.summary.link },
        { label: 'Up to date', value: preview.summary.no_change },
        { label: 'Need review', value: preview.summary.unmatched + preview.summary.ambiguous + preview.summary.conflict },
      ]
    : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Pull items from Zoho into your products. Items are matched by Zoho link, then SKU, then exact name. Matched
          products get the Zoho selling price. Nothing is created or sent to Zoho.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={handlePreview} disabled={loading || applying}>
            {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
            Check Zoho items
          </Button>
          <Button onClick={() => setConfirmOpen(true)} disabled={!preview || pending === 0 || loading || applying}>
            {applying ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}
            Apply {pending} change{pending === 1 ? '' : 's'}
          </Button>
        </div>
      </div>

      {preview && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {cards.map((c) => (
              <Card key={c.label}>
                <CardContent className="p-4">
                  <p className="text-xs uppercase tracking-wide text-muted-foreground">{c.label}</p>
                  <p className="mt-1 text-2xl font-semibold">{c.value}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <Input placeholder="Search item or product…" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-xs" />
            <Select value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
              <SelectTrigger className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All items</SelectItem>
                <SelectItem value="changes">Will change</SelectItem>
                <SelectItem value="review">Need review</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Card>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Zoho item</TableHead>
                      <TableHead>Matched product</TableHead>
                      <TableHead>Matched by</TableHead>
                      <TableHead className="text-right">Current price</TableHead>
                      <TableHead className="text-right">Zoho price</TableHead>
                      <TableHead>Result</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="py-10 text-center text-sm text-muted-foreground">
                          No items match this filter.
                        </TableCell>
                      </TableRow>
                    ) : (
                      rows.map((r) => (
                        <TableRow key={r.zoho_item_id}>
                          <TableCell>
                            <div className="font-medium">{r.zoho_name}</div>
                            <div className="text-xs text-muted-foreground">
                              {[r.zoho_sku && `SKU ${r.zoho_sku}`, r.zoho_unit].filter(Boolean).join(' · ') || '—'}
                            </div>
                          </TableCell>
                          <TableCell>{r.product_name ?? '—'}</TableCell>
                          <TableCell className="text-xs capitalize">{r.match ?? '—'}</TableCell>
                          <TableCell className="text-right">{money(r.current_rate)}</TableCell>
                          <TableCell className="text-right">{money(r.zoho_rate)}</TableCell>
                          <TableCell>
                            {actionBadge(r.action)}
                            {r.note && <div className="mt-1 text-xs text-muted-foreground">{r.note}</div>}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </>
      )}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Update products from Zoho?</AlertDialogTitle>
            <AlertDialogDescription>
              {preview?.summary.update ?? 0} product price(s) will change to the Zoho price and {pending} product(s) will be
              linked to their Zoho item. Unmatched items are left alone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleApply}>Apply changes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
