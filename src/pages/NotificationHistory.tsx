import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow, format } from 'date-fns';
import { ArrowLeft, Bell, Download, Eye, History, Loader2, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Layout } from '@/components/Layout';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useNotificationHistory } from '@/hooks/useNotifications';
import {
  NotificationDateFilter,
  isWithinRange,
  type RangePreset,
  type CustomRange,
} from '@/components/notifications/NotificationDateFilter';
import { NotificationPagination } from '@/components/notifications/NotificationPagination';
import { ReportNotificationDialog } from '@/components/notifications/ReportNotificationDialog';
import { SpotlightReplayDialog } from '@/components/notifications/PerformanceBanners';
import { downloadReportFile, getReportMeta } from '@/lib/reportFile';
import { KINDS, kindOf, kindLabel, kindTone } from '@/lib/notifications/kinds';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 100;

export default function NotificationHistory() {
  const navigate = useNavigate();
  const { history, isLoading, remove, clearAll } = useNotificationHistory();
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [preset, setPreset] = useState<RangePreset>('all');
  const [custom, setCustom] = useState<CustomRange>({ from: '', to: '' });
  const [page, setPage] = useState(1);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [openReport, setOpenReport] = useState<any | null>(null);
  const [replayId, setReplayId] = useState<string | null>(null);

  const handleDownload = async (n: any) => {
    setDownloadingId(n.id);
    try {
      await downloadReportFile(n);
    } catch (e) {
      console.error(e);
      toast.error("Couldn't download the report — please try again.");
    } finally {
      setDownloadingId(null);
    }
  };

  /* Grouped, not raw. The chips used to read RECORD_CREATED and
     beat_coverage_alert -- the engine's words, in the engine's casing -- and
     a rep had seven of them to scroll through. Only the kinds actually
     present are offered, so the row stays short. */
  const kindsPresent = useMemo(() => {
    const seen = new Set(history.map(n => kindOf(n.type)));
    return [...KINDS.filter(k => seen.has(k.id)).map(k => k.id),
            ...(seen.has('other') ? ['other'] : [])];
  }, [history]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return history.filter(n => {
      const matchesType = typeFilter === 'all' || kindOf(n.type) === typeFilter;
      const matchesRead = !unreadOnly || !n.is_read;
      const matchesQuery =
        !q ||
        n.title?.toLowerCase().includes(q) ||
        n.message?.toLowerCase().includes(q);
      return matchesType && matchesRead && matchesQuery && isWithinRange(n.created_at, preset, custom);
    });
  }, [history, search, typeFilter, unreadOnly, preset, custom]);

  const unreadCount = useMemo(() => history.filter(n => !n.is_read).length, [history]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paged = useMemo(
    () => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    [filtered, page]
  );

  useEffect(() => { setPage(1); }, [search, typeFilter, unreadOnly, preset, custom.from, custom.to]);
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);

  return (
    <Layout>
      <div className="min-h-screen bg-gradient-subtle p-4">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="icon" onClick={() => navigate(-1)}>
              <ArrowLeft size={18} />
            </Button>
            <div className="flex-1">
              <h1 className="text-xl font-bold flex items-center gap-2">
                <History size={18} /> Notification History
              </h1>
              <p className="text-xs text-muted-foreground">
                {history.length} notification{history.length === 1 ? '' : 's'}
                {unreadCount > 0 && <> · <span className="font-medium text-foreground">{unreadCount} unread</span></>}
              </p>
            </div>
            {/* Only the read ones go: clearing the page must not silently
                throw away notifications nobody has opened yet. */}
            {history.some(n => n.is_read) && (
              <Button variant="outline" size="sm" className="gap-1" onClick={clearAll}>
                <Trash2 className="h-3.5 w-3.5" /> Clear read
              </Button>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search notifications..."
                className="pl-8"
              />
            </div>
            <Button
              type="button"
              variant={unreadOnly ? 'default' : 'outline'}
              size="sm"
              className="shrink-0 gap-1.5"
              onClick={() => setUnreadOnly(v => !v)}
            >
              <span className={cn('h-2 w-2 rounded-full', unreadOnly ? 'bg-background' : 'bg-primary')} />
              Unread{unreadCount > 0 ? ` (${unreadCount})` : ''}
            </Button>
            {kindsPresent.length > 0 && (
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <button
                  type="button"
                  onClick={() => setTypeFilter('all')}
                  className={cn(
                    'shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                    typeFilter === 'all'
                      ? 'border-foreground bg-foreground text-background'
                      : 'bg-background text-muted-foreground hover:text-foreground',
                  )}
                >
                  All
                </button>
                {kindsPresent.map(id => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTypeFilter(id)}
                    className={cn(
                      'shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                      /* The chosen one keeps its colour and gains a ring, so
                         the row still reads as a set of kinds rather than
                         going flat black on selection. */
                      kindTone(id),
                      typeFilter === id && 'ring-2 ring-foreground/40',
                    )}
                  >
                    {kindLabel(id)}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* The fetch is capped. Say so rather than let the oldest rows
              vanish without explanation -- a few heavy accounts are past it. */}
          {history.length >= 2000 && (
            <p className="text-[11px] text-muted-foreground">
              Showing the newest 2,000 notifications. Older ones are not loaded.
            </p>
          )}

          <NotificationDateFilter
            preset={preset}
            onPresetChange={setPreset}
            custom={custom}
            onCustomChange={setCustom}
          />

          {isLoading ? (
            <p className="text-sm text-muted-foreground py-10 text-center">Loading...</p>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
              <Bell className="h-10 w-10 mb-2 opacity-30" />
              <p className="text-sm">No notifications in history</p>
            </div>
          ) : (
            <div className="grid gap-2 xl:grid-cols-2">
              {paged.map(n => {
                const report = getReportMeta(n);
                const showReportActions = n.type === 'report_delivery' && report.hasFile;
                /* Closing a spotlight files it here on purpose; the row is
                   the way back to the board. */
                const canReplay = n.type === 'spotlight' && !!n.related_id;
                return (
                <Card
                  key={n.id}
                  className={cn(
                    'p-3',
                    /* An unread row is the reason someone opened this page;
                       it should be findable without reading every date. */
                    !n.is_read && 'border-l-4 border-l-primary bg-primary/[0.03]',
                    canReplay && 'cursor-pointer hover:bg-muted/40',
                  )}
                  onClick={canReplay ? () => setReplayId(n.related_id!) : undefined}
                >
                  <div className="flex items-start gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className={cn('text-sm', n.is_read ? 'font-medium' : 'font-semibold')}>{n.title}</p>
                        {!n.is_read && (
                          <Badge className="h-4 px-1.5 text-[9px] font-semibold uppercase tracking-wide">New</Badge>
                        )}
                        {n.type && (
                          <Badge
                            variant="outline"
                            className={cn('text-[10px] font-medium', kindTone(kindOf(n.type)))}
                          >
                            {kindLabel(kindOf(n.type))}
                          </Badge>
                        )}
                      </div>
                      {n.message && (
                        <p className="text-xs text-muted-foreground mt-0.5">{n.message}</p>
                      )}
                      <p className="text-[10px] text-muted-foreground mt-1">
                        Received {formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}
                        {n.is_read
                          ? n.read_at && ` · Read on ${format(new Date(n.read_at), 'dd MMM yyyy, HH:mm')}`
                          : ' · Not read yet'}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1" onClick={e => e.stopPropagation()}>
                      {canReplay && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-violet-600"
                          aria-label={`View ${n.title ?? 'spotlight'}`}
                          title="View this spotlight"
                          onClick={() => setReplayId(n.related_id!)}
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {showReportActions && (
                        <>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground"
                            aria-label={`View ${n.title ?? 'report'}`}
                            title="View report"
                            onClick={() => setOpenReport(n)}
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground"
                            aria-label={`Download ${n.title ?? 'report'}`}
                            title="Download report"
                            disabled={downloadingId === n.id}
                            onClick={() => handleDownload(n)}
                          >
                            {downloadingId === n.id
                              ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              : <Download className="h-3.5 w-3.5" />}
                          </Button>
                        </>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground"
                        aria-label="Delete notification"
                        onClick={() => remove(n.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </Card>
                );
              })}
              <div className="xl:col-span-2">
              <NotificationPagination
                page={page}
                pageCount={pageCount}
                total={filtered.length}
                pageSize={PAGE_SIZE}
                onPageChange={setPage}
              />
              </div>
            </div>
          )}
        </div>
      </div>
      <ReportNotificationDialog
        notification={openReport}
        onClose={() => setOpenReport(null)}
      />
      <SpotlightReplayDialog bannerId={replayId} onClose={() => setReplayId(null)} />
    </Layout>
  );
}
