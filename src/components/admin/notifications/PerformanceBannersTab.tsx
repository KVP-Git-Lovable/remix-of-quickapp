import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Plus, Pencil, Trash2, Trophy, Download, GripVertical } from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { themeClasses } from '@/components/notifications/AnnouncementBanners';
import { PerformanceBannerBuilder } from './PerformanceBannerBuilder';
import { PORTALS } from './BannerBuilder';
import { metricLabel, periodLabel, boardSizeLabel } from '@/lib/banners/performanceMetrics';
import { downloadCsv } from '@/lib/banners/exportCsv';

/**
 * Spotlights, kept on their own screen.
 *
 * These and announcements used to share a tab, which is why nobody could tell
 * which one they were looking at. An announcement is words somebody typed; a
 * spotlight is a ranking out of the database. They have nothing in common
 * except where they end up.
 */

const portalLabel = (id: string) => PORTALS.find(p => p.id === id)?.label ?? id;

export function PerformanceBannersTab({ actorUserId, newSignal }: { actorUserId: string; newSignal?: number }) {
  const qc = useQueryClient();
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<any | null>(null);
  const [showOff, setShowOff] = useState(false);

  // "New notification -> Spotlight" lands here and should open the builder
  // rather than leave the person hunting for the button.
  useEffect(() => {
    if (newSignal) { setEditing(null); setBuilderOpen(true); }
  }, [newSignal]);

  const { data: boards = [], isLoading } = useQuery({
    queryKey: ['performance-banners'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('performance_banners' as any)
        .select('*')
        .order('priority', { ascending: false })
        .order('created_at', { ascending: false });
      if (error) throw error;
      return (data as any[]) ?? [];
    },
  });

  const activeCount = boards.filter((b: any) => b.is_active).length;
  const offCount = boards.length - activeCount;
  const visible = showOff ? boards : boards.filter((b: any) => b.is_active);

  /* Reordering writes priority, which is what decides who comes first when
     several are live at once. The dragged index lives in a REF: React batches
     state, and a drag fires often enough that reading it back from state gives
     you the previous index and drops the card in the wrong place. */
  const dragFrom = useRef<number | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  const reorder = useMutation({
    mutationFn: async (ordered: any[]) => {
      // Highest priority first, so the visible order top-to-bottom is the
      // order readers get. Spaced by 10 to leave room to nudge one later.
      const updates = ordered.map((b, i) => ({ id: b.id, priority: (ordered.length - i) * 10 }));
      for (const u of updates) {
        const { error } = await supabase
          .from('performance_banners' as any).update({ priority: u.priority }).eq('id', u.id);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['performance-banners'] });
      qc.invalidateQueries({ queryKey: ['performance-banner-feed'] });
      toast.success('Order saved');
    },
    onError: (e: any) => {
      qc.invalidateQueries({ queryKey: ['performance-banners'] });
      toast.error(e.message ?? 'Could not save the new order');
    },
  });

  const move = (from: number, to: number) => {
    if (from === to) return;
    const next = [...visible];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    // Show it immediately; the write follows and re-fetches either way.
    qc.setQueryData(['performance-banners'], (prev: any[] = []) => {
      const rest = prev.filter(b => !next.some(n => n.id === b.id));
      return [...next, ...rest];
    });
    reorder.mutate(next);
  };

  const toggle = useMutation({
    mutationFn: async ({ id, is_active }: { id: string; is_active: boolean }) => {
      const { error } = await supabase
        .from('performance_banners' as any).update({ is_active }).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['performance-banners'] }),
    onError: (e: any) => toast.error(e.message ?? 'Could not switch it'),
  });

  const remove = async () => {
    const { error } = await supabase
      .from('performance_banners' as any).delete().eq('id', confirmDelete.id);
    if (error) { toast.error(error.message); return; }
    toast.success('Spotlight deleted');
    setConfirmDelete(null);
    qc.invalidateQueries({ queryKey: ['performance-banners'] });
  };

  const exportCsv = () => {
    if (boards.length === 0) { toast.error('There is nothing to export yet.'); return; }
    downloadCsv(
      'spotlight',
      ['Title', 'Ranks', 'Period', 'Shows', 'Own position', 'Apps', 'Live', 'Order'],
      boards.map((b: any) => [
        b.title,
        metricLabel(b.metric),
        periodLabel(b.period),
        boardSizeLabel(Number(b.board_size)),
        b.show_my_rank !== false ? 'Yes' : 'No',
        (b.portals ?? []).map(portalLabel).join(' + '),
        b.is_active ? 'Yes' : 'No',
        b.priority,
      ]),
    );
    toast.success(`Exported ${boards.length} spotlights.`);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Trophy size={17} className="text-muted-foreground" /> Spotlight
          </h2>
          <p className="text-sm text-muted-foreground">
            Puts your people in front of the team — who collected the most, who added the
            most retailers, who is topping the points. Built from your data, so nobody
            writes the names.
          </p>
          {visible.length > 1 && (
            <p className="text-xs text-muted-foreground">
              Drag a card to change which one shows first.
            </p>
          )}
          {boards.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="text-xs text-muted-foreground">
                <b className="text-foreground">{activeCount}</b> on
                {offCount > 0 && <> · <b className="text-foreground">{offCount}</b> switched off</>}
              </span>
              {offCount > 0 && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <Switch checked={showOff} onCheckedChange={setShowOff}
                          aria-label="Show switched-off spotlights" />
                  Show switched off
                </label>
              )}
            </div>
          )}
        </div>
        {/* No New spotlight here: the page header already carries it, and
            the announcements tab has never had its own. The empty state keeps
            one, because there is nothing else to click when the list is
            empty. */}
        <Button variant="outline" size="sm" className="gap-1.5"
                onClick={exportCsv} disabled={boards.length === 0}>
          <Download size={14} /> Export
        </Button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-10">
          <div className="h-7 w-7 animate-spin rounded-full border-b-2 border-primary" />
        </div>
      ) : visible.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-muted-foreground">
            <Trophy className="mx-auto mb-3 h-10 w-10 opacity-25" />
            <p className="text-sm">
              {boards.length === 0 ? 'No spotlights yet' : 'Nothing is switched on'}
            </p>
            <p className="mt-1 text-xs">
              {boards.length === 0
                ? 'Build one to put a ranking in front of the team — points, targets, new retailers.'
                : `All ${boards.length} are switched off. Turn on "Show switched off" to bring them back.`}
            </p>
            <Button size="sm" className="mt-3 gap-2"
                    onClick={() => { setEditing(null); setBuilderOpen(true); }}>
              <Plus size={15} /> New spotlight
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div
          /* Four across, filling the width. The tiles grew with it rather
             than being held narrow, so a wide screen gets four big cards
             instead of four small ones in the left-hand third. */
          className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
        >
          {visible.map((b: any, i: number) => (
            <Card
              key={b.id}
              draggable
              onDragStart={e => {
                dragFrom.current = i;
                setDragging(i);
                e.dataTransfer.effectAllowed = 'move';
                // Firefox refuses to start a drag until something is on the
                // dataTransfer, so give it the index it is already carrying.
                try { e.dataTransfer.setData('text/plain', String(i)); } catch { /* ignore */ }
              }}
              onDragOver={e => { e.preventDefault(); setDragOver(i); }}
              onDragLeave={() => setDragOver(v => (v === i ? null : v))}
              onDrop={e => {
                e.preventDefault();
                const from = dragFrom.current ?? Number(e.dataTransfer.getData('text/plain'));
                if (Number.isInteger(from)) move(from as number, i);
                dragFrom.current = null; setDragging(null); setDragOver(null);
              }}
              onDragEnd={() => { dragFrom.current = null; setDragging(null); setDragOver(null); }}
              className={cn(
                /* A portrait tile, not a wide strip: the settings read down
                   the card one per line instead of wrapping into a row of
                   badges that says nothing about which value is which. */
                'flex min-h-[460px] flex-col overflow-hidden transition-colors',
                !b.is_active && 'opacity-60',
                dragging === i && 'opacity-40',
                dragOver === i && dragging !== null && dragging !== i && 'ring-2 ring-primary',
              )}
            >
              <div className={cn('relative bg-gradient-to-br px-5 pb-6 pt-5 text-white',
                                  themeClasses(b.theme))}>
                <GripVertical size={15}
                              className="absolute right-2.5 top-2.5 cursor-grab opacity-50" />
                <Trophy size={26} className="mb-3 opacity-90" />
                <p className="pr-5 text-lg font-semibold leading-snug">{b.title}</p>
                <p className="mt-1.5 text-sm leading-snug opacity-90">
                  {b.subtitle || `${metricLabel(b.metric)} · ${periodLabel(b.period)}`}
                </p>
              </div>

              {/* One fact per line. The old row of unlabelled badges could not
                  say whether "Everyone" meant who is ranked or who can see
                  it, and never showed popup vs strip at all -- the setting
                  that decides what the board looks like on the phone. */}
              <CardContent className="flex-1 space-y-2.5 p-5 text-sm">
                {[
                  ['Ranks', metricLabel(b.metric)],
                  ['Period', periodLabel(b.period)],
                  ['Shows', boardSizeLabel(Number(b.board_size))],
                  ['Appears as', b.display_mode === 'popup' ? 'Popup' : 'Strip at the top'],
                  ['Where', b.placement === 'home' ? 'Home screen' : 'Every screen'],
                  ['Your position', b.show_my_rank !== false ? 'Shown' : 'Hidden'],
                ].map(([label, value]) => (
                  <div key={label} className="flex items-baseline justify-between gap-4">
                    <span className="shrink-0 text-muted-foreground">{label}</span>
                    <span className="min-w-0 truncate text-right font-medium">{value}</span>
                  </div>
                ))}
              </CardContent>

              <div className="flex items-center justify-between border-t px-4 py-3">
                <Switch checked={b.is_active}
                        onCheckedChange={v => toggle.mutate({ id: b.id, is_active: v })}
                        aria-label="Switch this spotlight on or off" />
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="sm" title="Edit this spotlight"
                          onClick={() => { setEditing(b); setBuilderOpen(true); }}>
                    <Pencil size={13} />
                  </Button>
                  <Button variant="ghost" size="sm" title="Delete this spotlight"
                          onClick={() => setConfirmDelete(b)}>
                    <Trash2 size={13} className="text-destructive" />
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <PerformanceBannerBuilder
        open={builderOpen} onOpenChange={setBuilderOpen}
        editing={editing} actorUserId={actorUserId}
      />

      <AlertDialog open={!!confirmDelete} onOpenChange={v => { if (!v) setConfirmDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this spotlight?</AlertDialogTitle>
            <AlertDialogDescription>
              "{confirmDelete?.title}" will be removed for good. Switching it off instead keeps
              it for later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
