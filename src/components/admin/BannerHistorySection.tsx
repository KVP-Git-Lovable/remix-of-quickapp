import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Download, Eye, History, Sparkles, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { format, startOfWeek, endOfWeek, startOfMonth, endOfMonth, subWeeks, subMonths, getWeek } from 'date-fns';
import { LeaderboardBanner } from '@/components/notifications/LeaderboardBanner';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Trophy } from 'lucide-react';
import { toast } from 'sonner';

interface SnapshotRow {
  /* No id: leaderboard_snapshots has no primary key and no id column. A
     podium is identified by its period, which is what the delete keys on. */
  period_type: string;
  period_start: string;
  period_end: string;
  period_label: string;
  user_id: string;
  rank: number;
  total_points: number;
  full_name: string | null;
  profile_picture_url: string | null;
  captured_at: string;
}

interface GroupedSnapshot {
  key: string;
  period_type: string;
  period_start: string;
  period_end: string;
  period_label: string;
  captured_at: string;
  performers: SnapshotRow[];
}

/* Two filters, not one.
   They were merged into a single dropdown, which read more simply but could
   only ever answer one question at a time -- there was no way to ask for the
   weekly snapshots inside last month. Kind and When are independent, so they
   are two controls again, side by side rather than stacked over two rows.
   Daily is still deliberately absent: the snapshot job only ever writes
   'weekly' and 'monthly', so a Daily choice could never match a row. */
type KindFilter = 'all' | 'weekly' | 'monthly';
type WhenFilter = 'all' | 'this_week' | 'last_week' | 'this_month' | 'last_month' | 'custom';

const KINDS: Array<{ value: KindFilter; label: string }> = [
  { value: 'all', label: 'All kinds' },
  { value: 'weekly', label: 'Weekly only' },
  { value: 'monthly', label: 'Monthly only' },
];

const WHENS: Array<{ value: WhenFilter; label: string }> = [
  { value: 'all', label: 'Any time' },
  { value: 'this_week', label: 'This week' },
  { value: 'last_week', label: 'Last week' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'custom', label: 'Custom range' },
];

export function BannerHistorySection() {
  const [kind, setKind] = useState<KindFilter>('all');
  const [when, setWhen] = useState<WhenFilter>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [preview, setPreview] = useState<GroupedSnapshot | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<GroupedSnapshot | null>(null);
  const qc = useQueryClient();

  /* A podium is one row per performer, so removing one means removing the
     whole group -- by its own row ids rather than by period, so a second
     capture of the same period is not taken with it. */
  const removeSnapshot = async () => {
    if (!confirmDelete) return;
    /* Keyed on the period, because the table has no id column at all -- the
       first version of this deleted on `id` and PostgREST answered "column
       leaderboard_snapshots.id does not exist". Type plus start identifies a
       capture: the six in staging are distinct on that pair.

       Cast the builder: the two repos' generated types differ for this table
       and the production one sends tsc into an "excessively deep" union. */
    /* .select() on the delete, not { count: 'exact' }. A delete that returns
       no representation gives back a NULL count rather than a number, so the
       previous version reported "nothing was deleted" on deletes that had in
       fact worked -- and then returned early, leaving the removed rows on
       screen because the refetch never ran. The returned rows are the honest
       count, and still empty when RLS refuses. */
    const { data: removed, error } = await (supabase as any)
      .from('leaderboard_snapshots')
      .delete()
      .eq('period_type', confirmDelete.period_type)
      .eq('period_start', confirmDelete.period_start)
      .select();
    if (error) { toast.error(error.message); return; }
    if (!removed || removed.length === 0) {
      // RLS filters a refused delete into a silent success, so say so.
      toast.error('Nothing was deleted — your profile may not have permission.');
      setConfirmDelete(null);
      return;
    }
    /* The rows that came back ARE the undo: a capture cannot be rebuilt from
       the app once it is gone, so the only way back is to put the same rows
       in again. They are held just long enough for the toast to offer it. */
    const label = confirmDelete.period_label;
    setConfirmDelete(null);
    qc.invalidateQueries({ queryKey: ['leaderboard-snapshots-history'] });
    qc.invalidateQueries({ queryKey: ['leaderboard-banner-notif-counts'] });
    toast.success(`Removed ${label}.`, {
      duration: 12000,
      action: {
        label: 'Undo',
        onClick: async () => {
          const { data: back, error: undoErr } = await (supabase as any)
            .from('leaderboard_snapshots')
            .insert(removed)
            .select();
          if (undoErr) { toast.error(undoErr.message); return; }
          if (!back || back.length === 0) {
            toast.error('Could not put it back — your profile may not have permission.');
            return;
          }
          toast.success(`${label} is back.`);
          qc.invalidateQueries({ queryKey: ['leaderboard-snapshots-history'] });
          qc.invalidateQueries({ queryKey: ['leaderboard-banner-notif-counts'] });
        },
      },
    });
  };

  // Ad-hoc preview state
  const today = new Date();
  const [adhocOpen, setAdhocOpen] = useState(false);
  const [adhocType, setAdhocType] = useState<'weekly' | 'monthly'>('weekly');
  const [adhocFrom, setAdhocFrom] = useState(format(startOfWeek(today, { weekStartsOn: 1 }), 'yyyy-MM-dd'));
  const [adhocTo, setAdhocTo] = useState(format(endOfWeek(today, { weekStartsOn: 1 }), 'yyyy-MM-dd'));
  const [adhocLoading, setAdhocLoading] = useState(false);
  const [adhocResult, setAdhocResult] = useState<null | { top3: any[]; label: string; type: 'weekly' | 'monthly' }>(null);

  const handleAdhocTypeChange = (t: 'weekly' | 'monthly') => {
    setAdhocType(t);
    setAdhocResult(null);
    if (t === 'weekly') {
      setAdhocFrom(format(startOfWeek(today, { weekStartsOn: 1 }), 'yyyy-MM-dd'));
      setAdhocTo(format(endOfWeek(today, { weekStartsOn: 1 }), 'yyyy-MM-dd'));
    } else {
      setAdhocFrom(format(startOfMonth(today), 'yyyy-MM-dd'));
      setAdhocTo(format(endOfMonth(today), 'yyyy-MM-dd'));
    }
  };

  const generateAdhocPreview = async () => {
    if (!adhocFrom || !adhocTo) {
      toast.error('Please select both dates');
      return;
    }
    setAdhocLoading(true);
    setAdhocResult(null);
    try {
      const fromIso = new Date(adhocFrom + 'T00:00:00').toISOString();
      const toIso = new Date(adhocTo + 'T23:59:59').toISOString();
      const { data, error } = await supabase
        .from('gamification_points')
        .select('user_id, points')
        .gte('earned_at', fromIso)
        .lte('earned_at', toIso)
        .limit(10000);
      if (error) throw error;
      const agg = new Map<string, { user_id: string; total: number }>();
      for (const r of (data as any[]) ?? []) {
        const cur = agg.get(r.user_id) ?? { user_id: r.user_id, total: 0 };
        cur.total += Number(r.points) || 0;
        agg.set(r.user_id, cur);
      }
      const topAgg = Array.from(agg.values())
        .sort((a, b) => b.total - a.total)
        .slice(0, 3);
      let profilesMap = new Map<string, { full_name: string; profile_picture_url: string }>();
      if (topAgg.length > 0) {
        const { data: profs, error: pErr } = await supabase
          .from('profiles')
          .select('id, full_name, profile_picture_url')
          .in('id', topAgg.map((r) => r.user_id));
        if (pErr) throw pErr;
        profilesMap = new Map(
          (profs ?? []).map((p: any) => [
            p.id,
            { full_name: p.full_name ?? 'Unknown', profile_picture_url: p.profile_picture_url ?? '' },
          ]),
        );
      }
      const top3 = topAgg.map((r, i) => ({
        rank: i + 1,
        full_name: profilesMap.get(r.user_id)?.full_name ?? 'Unknown',
        profile_picture_url: profilesMap.get(r.user_id)?.profile_picture_url ?? '',
        total_points: r.total,
      }));
      const from = new Date(adhocFrom);
      const to = new Date(adhocTo);
      const label =
        adhocType === 'weekly'
          ? `Week ${getWeek(from, { weekStartsOn: 1 })} · ${format(from, 'MMM d')}–${format(to, 'MMM d, yyyy')}`
          : format(from, 'MMMM yyyy');
      setAdhocResult({ top3, label, type: adhocType });
    } catch (e: any) {
      toast.error(e.message || 'Failed to load preview');
    } finally {
      setAdhocLoading(false);
    }
  };

  const { data: snapshots = [], isLoading } = useQuery({
    queryKey: ['leaderboard-snapshots-history'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('leaderboard_snapshots')
        .select('*')
        .order('captured_at', { ascending: false })
        .limit(1000);
      if (error) throw error;
      return (data ?? []) as SnapshotRow[];
    },
  });

  const grouped = useMemo<GroupedSnapshot[]>(() => {
    const map = new Map<string, GroupedSnapshot>();
    for (const row of snapshots) {
      const key = `${row.period_type}|${row.period_start}|${row.period_end}|${row.period_label}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          period_type: row.period_type,
          period_start: row.period_start,
          period_end: row.period_end,
          period_label: row.period_label,
          captured_at: row.captured_at,
          performers: [],
        });
      }
      map.get(key)!.performers.push(row);
    }
    return Array.from(map.values())
      .map(g => ({ ...g, performers: g.performers.sort((a, b) => a.rank - b.rank) }))
      .sort((a, b) => new Date(b.captured_at).getTime() - new Date(a.captured_at).getTime());
  }, [snapshots]);

  const { data: notifCounts = {} } = useQuery({
    queryKey: ['leaderboard-banner-notif-counts', grouped.map(g => g.key).join(',')],
    enabled: grouped.length > 0,
    queryFn: async () => {
      const minStart = grouped.reduce((m, g) => (g.period_start < m ? g.period_start : m), grouped[0].period_start);
      const { data, error } = await supabase
        .from('notifications')
        .select('user_id, created_at')
        .eq('type', 'leaderboard_banner')
        .gte('created_at', minStart)
        .limit(10000);
      if (error) throw error;
      const result: Record<string, number> = {};
      for (const g of grouped) {
        const users = new Set<string>();
        for (const n of data ?? []) {
          if (n.created_at >= g.period_start && n.created_at <= g.period_end) {
            users.add((n as any).user_id);
          }
        }
        result[g.key] = users.size;
      }
      return result;
    },
  });

  const filtered = useMemo(() => {
    return grouped.filter(g => {
      if (kind !== 'all' && g.period_type.toLowerCase() !== kind) return false;
      if (when === 'all') return true;
      const start = new Date(g.period_start);
      const end = new Date(g.period_end);
      const now = new Date();
      /* Weeks start on Monday here, as they do everywhere else in this file --
         the ad-hoc preview already used weekStartsOn: 1, so without it "This
         week" was asking about a Sunday-based week the snapshots never use. */
      const wk = { weekStartsOn: 1 } as const;
      let rangeStart: Date, rangeEnd: Date;
      switch (when) {
        case 'this_week': rangeStart = startOfWeek(now, wk); rangeEnd = endOfWeek(now, wk); break;
        case 'last_week': rangeStart = startOfWeek(subWeeks(now, 1), wk); rangeEnd = endOfWeek(subWeeks(now, 1), wk); break;
        case 'this_month': rangeStart = startOfMonth(now); rangeEnd = endOfMonth(now); break;
        case 'last_month': rangeStart = startOfMonth(subMonths(now, 1)); rangeEnd = endOfMonth(subMonths(now, 1)); break;
        case 'custom':
          if (!customFrom || !customTo) return true;
          rangeStart = new Date(customFrom); rangeEnd = new Date(customTo); break;
        default: return true;
      }
      return end >= rangeStart && start <= rangeEnd;
    });
  }, [grouped, kind, when, customFrom, customTo]);

  /* Exports what is on screen, not the whole table: the filter is the point.
     One line per performer, so the file can be sorted and totalled rather
     than just read. */
  const exportCsv = () => {
    if (filtered.length === 0) {
      toast.error('Nothing to export with this filter.');
      return;
    }
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['Period', 'Kind', 'Starts', 'Ends', 'Rank', 'Name', 'Points', 'Sent to', 'Captured'];
    const lines = [header.map(cell).join(',')];
    for (const g of filtered) {
      for (const p of g.performers) {
        lines.push([
          g.period_label,
          g.period_type.toLowerCase() === 'weekly' ? 'Weekly' : 'Monthly',
          format(new Date(g.period_start), 'yyyy-MM-dd'),
          format(new Date(g.period_end), 'yyyy-MM-dd'),
          p.rank,
          p.full_name ?? 'Unknown',
          Number(p.total_points),
          notifCounts[g.key] ?? 0,
          format(new Date(g.captured_at), 'yyyy-MM-dd HH:mm'),
        ].map(cell).join(','));
      }
    }
    // The BOM keeps Excel from mangling names that are not plain ASCII.
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `banner-history-${format(new Date(), 'yyyy-MM-dd')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${lines.length - 1} rows.`);
  };

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <CardTitle className="flex items-center gap-2 text-lg">
              <History size={18} /> Banner history ({filtered.length})
            </CardTitle>
            <Button variant="outline" size="sm" onClick={() => setAdhocOpen(true)} className="gap-1">
              <Sparkles size={14} /> Ad hoc preview
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Kind and When, independent, with the export of whatever they leave. */}
          <div className="flex flex-wrap items-center gap-2 border-b pb-3">
            <Select value={kind} onValueChange={v => setKind(v as KindFilter)}>
              <SelectTrigger className="h-9 w-[150px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                {KINDS.map(k => <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>)}
              </SelectContent>
            </Select>

            <Select value={when} onValueChange={v => setWhen(v as WhenFilter)}>
              <SelectTrigger className="h-9 w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                {WHENS.map(w => <SelectItem key={w.value} value={w.value}>{w.label}</SelectItem>)}
              </SelectContent>
            </Select>

            {when === 'custom' && (
              <>
                <Input type="date" value={customFrom}
                       onChange={(e) => setCustomFrom(e.target.value)} className="h-9 w-40" />
                <span className="text-xs text-muted-foreground">to</span>
                <Input type="date" value={customTo}
                       onChange={(e) => setCustomTo(e.target.value)} className="h-9 w-40" />
              </>
            )}

            <Button variant="outline" size="sm" onClick={exportCsv}
                    disabled={filtered.length === 0} className="ml-auto gap-1.5">
              <Download size={14} /> Export
            </Button>
          </div>

          {/* List */}
          {isLoading ? (
            <div className="flex justify-center py-8">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-10 text-muted-foreground">
              <History className="mx-auto h-10 w-10 mb-2 opacity-30" />
              <p className="text-sm">No banner snapshots found</p>
            </div>
          ) : (
            <div className="-mx-6 overflow-x-auto px-6">
              <Table>
                <TableHeader>
                  <TableRow className="border-b hover:bg-transparent">
                    <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Period</TableHead>
                    <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Kind</TableHead>
                    <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Sent to</TableHead>
                    <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Captured</TableHead>
                    <TableHead className="text-right text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((g) => {
                    const isWeekly = g.period_type.toLowerCase() === 'weekly';
                    const sentCount = notifCounts[g.key] ?? 0;
                    return (
                      <TableRow key={g.key} className="group border-b last:border-0">
                        <TableCell className="py-3">
                          <div className="flex items-center gap-3">
                            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500/10 to-violet-500/10 text-indigo-600">
                              <Trophy size={15} />
                            </div>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">{g.period_label}</p>
                              <p className="truncate text-[11px] text-muted-foreground">
                                {format(new Date(g.period_start), 'MMM d')} – {format(new Date(g.period_end), 'MMM d, yyyy')}
                              </p>
                            </div>
                          </div>
                        </TableCell>

                        <TableCell>
                          <span className={
                            isWeekly
                              ? 'inline-flex items-center rounded-full border border-purple-100 bg-purple-50 px-2 py-0.5 text-[11px] font-medium text-purple-700'
                              : 'inline-flex items-center rounded-full border border-green-100 bg-green-50 px-2 py-0.5 text-[11px] font-medium text-green-700'
                          }>
                            {isWeekly ? 'Weekly' : 'Monthly'}
                          </span>
                        </TableCell>

                        <TableCell>
                          {/* Zero is the interesting case here -- it means the
                              podium was captured but never delivered. */}
                          <span className={cn('text-sm', sentCount === 0 && 'text-muted-foreground')}>
                            {sentCount} user{sentCount === 1 ? '' : 's'}
                          </span>
                        </TableCell>

                        <TableCell className="whitespace-nowrap text-[12px] text-muted-foreground">
                          {format(new Date(g.captured_at), 'dd/MM/yyyy')}
                          <span className="block text-[11px]">
                            {format(new Date(g.captured_at), 'HH:mm')}
                          </span>
                        </TableCell>

                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Button variant="ghost" size="sm" className="gap-1"
                                    onClick={() => setPreview(g)}>
                              <Eye size={14} /> View
                            </Button>
                            <Button variant="ghost" size="sm" title="Remove this capture"
                                    onClick={() => setConfirmDelete(g)}>
                              <Trash2 size={14} className="text-destructive" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={!!confirmDelete} onOpenChange={v => { if (!v) setConfirmDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this capture?</AlertDialogTitle>
            <AlertDialogDescription>
              "{confirmDelete?.period_label}" and its {confirmDelete?.performers.length} ranked
              {(confirmDelete?.performers.length ?? 0) === 1 ? ' entry' : ' entries'} will be
              deleted. The podium is a record of a period that has closed, so this cannot be
              rebuilt from the app.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={removeSnapshot}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {preview && (
        <div
          style={{
            background: 'rgba(0,0,0,0.6)',
            minHeight: 600,
            padding: 24,
            marginTop: 16,
            borderRadius: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div style={{ width: '100%', maxWidth: 460 }}>
            <LeaderboardBanner
              isPreview
              onClosePreview={() => setPreview(null)}
              previewData={{
                period_label: preview.period_label,
                period_type: preview.period_type.toLowerCase() === 'weekly' ? 'weekly' : 'monthly',
                top3: preview.performers.slice(0, 3).map((p) => ({
                  rank: p.rank,
                  full_name: p.full_name ?? 'Unknown',
                  profile_picture_url: p.profile_picture_url ?? '',
                  total_points: Number(p.total_points),
                })),
              }}
            />
          </div>
        </div>
      )}

      <Dialog open={adhocOpen} onOpenChange={(o) => { setAdhocOpen(o); if (!o) setAdhocResult(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles size={16} /> Ad hoc banner preview
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Type</label>
              <div className="inline-flex items-center gap-1 p-1 border rounded-lg bg-muted/30">
                {(['weekly', 'monthly'] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => handleAdhocTypeChange(t)}
                    className={`px-3 py-1.5 text-sm rounded-md transition-colors capitalize ${
                      adhocType === t ? 'bg-background shadow-sm font-medium' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1.5 block">From</label>
                <Input type="date" value={adhocFrom} onChange={(e) => { setAdhocFrom(e.target.value); setAdhocResult(null); }} />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1.5 block">To</label>
                <Input type="date" value={adhocTo} onChange={(e) => { setAdhocTo(e.target.value); setAdhocResult(null); }} />
              </div>
            </div>

            <Button onClick={generateAdhocPreview} disabled={adhocLoading} className="w-full">
              {adhocLoading ? 'Generating…' : 'Generate preview'}
            </Button>

            {adhocResult && (
              adhocResult.top3.length === 0 ? (
                <div className="text-center py-8 text-sm text-muted-foreground border rounded-lg">
                  No points data found for this date range.
                </div>
              ) : (
                <div
                  style={{
                    background: 'rgba(0,0,0,0.6)',
                    padding: 16,
                    borderRadius: 12,
                    display: 'flex',
                    justifyContent: 'center',
                  }}
                >
                  <div style={{ width: '100%', maxWidth: 420 }}>
                    <LeaderboardBanner
                      isPreview
                      onClosePreview={() => setAdhocResult(null)}
                      previewData={{
                        period_label: adhocResult.label,
                        period_type: adhocResult.type,
                        top3: adhocResult.top3,
                      }}
                    />
                  </div>
                </div>
              )
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
