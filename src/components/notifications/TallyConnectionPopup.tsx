import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { format, isToday } from 'date-fns';
import { AlertTriangle, CheckCircle2, PauseCircle, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useAdminAccess } from '@/hooks/useAdminAccess';
import { useAuth } from '@/hooks/useAuth';
import { alertToShow, tallyTone, type TallyNotification, type TallyTone } from '@/lib/tallyConnection';
import { cn } from '@/lib/utils';

const DETAILS_PAGE = '/admin/connectors';
const DISMISSED_KEY = 'tally_connection_popup_dismissed';
const RESTORED_SHOWN_MS = 6_000;

const TONES: Record<TallyTone, { icon: typeof X; border: string; color: string }> = {
  bad: { icon: AlertTriangle, border: 'border-l-destructive', color: 'text-destructive' },
  warn: { icon: PauseCircle, border: 'border-l-amber-500', color: 'text-amber-600 dark:text-amber-400' },
  ok: { icon: CheckCircle2, border: 'border-l-green-600', color: 'text-green-600 dark:text-green-400' },
};

const readDismissed = () => { try { return localStorage.getItem(DISMISSED_KEY); } catch { return null; } };
const writeDismissed = (id: string) => { try { localStorage.setItem(DISMISSED_KEY, id); } catch { /* private window */ } };

function timeText(value: string) {
  const date = new Date(value);
  return format(date, isToday(date) ? 'h:mm a' : 'd MMM, h:mm a');
}

/**
 * Tells the people in tally_alert_recipients that the Tally connection was
 * interrupted or restored. It shows the newest "tally_connection" notification
 * of the signed-in user, so one alert replaces the one before. Closing it
 * leaves the notification in the bell.
 */
export function TallyConnectionPopup() {
  const { user } = useAuth();
  const { hasAdminAccess } = useAdminAccess();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const [alert, setAlert] = useState<TallyNotification | null>(null);
  const request = useRef(0);
  const userId = user?.id;

  const load = useCallback(async () => {
    if (!userId) return;
    const current = ++request.current;
    const { data, error } = await supabase
      .from('notifications')
      .select('id, title, message, is_read, created_at, metadata')
      .eq('user_id', userId)
      .eq('type', 'tally_connection')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    // Offline, or a newer answer is on its way: what is shown stays.
    if (error || current !== request.current) return;
    setAlert(alertToShow(data as TallyNotification | null, readDismissed(), Date.now()));
  }, [userId]);

  useEffect(() => {
    if (!userId) { request.current += 1; setAlert(null); return; }
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { clearTimeout(timer); timer = setTimeout(load, 300); };
    const whenVisible = () => { if (document.visibilityState === 'visible') soon(); };
    const channel = supabase
      .channel(`tally-connection-popup-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        (payload) => {
          if ((payload.new as { type?: string } | null)?.type !== 'tally_connection') return;
          soon();
          // The Tally Connector page, when it is open, must not say something else.
          queryClient.invalidateQueries({ queryKey: ['tally-connection-incidents'] });
        })
      // Also after a lost connection: something may have happened meanwhile.
      .subscribe((status) => { if (status === 'SUBSCRIBED') soon(); });
    document.addEventListener('visibilitychange', whenVisible);
    window.addEventListener('online', soon);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', whenVisible);
      window.removeEventListener('online', soon);
      supabase.removeChannel(channel);
    };
  }, [userId, load, queryClient]);

  const dismiss = useCallback(() => {
    if (alert) writeDismissed(alert.id);
    request.current += 1;
    setAlert(null);
  }, [alert]);

  // "Restored" leaves by itself, but only after someone could have seen it.
  const restored = alert?.metadata?.state === 'restored';
  useEffect(() => {
    if (!restored) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') timer = setTimeout(dismiss, RESTORED_SHOWN_MS);
    };
    run();
    document.addEventListener('visibilitychange', run);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', run); };
  }, [restored, dismiss]);

  if (!alert) return null;
  const showDetails = () => {
    dismiss();
    // Opening the page it is on already would make Back lead to the same page.
    if (pathname !== DETAILS_PAGE) navigate(DETAILS_PAGE);
  };
  const tone = TONES[tallyTone(alert.metadata?.state, alert.metadata?.reason)];
  const Icon = tone.icon;

  return (
    <div
      key={alert.id}
      role={restored ? 'status' : 'alert'}
      // A click here must not close a dialog that is open underneath.
      onPointerDown={(event) => event.stopPropagation()}
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 4.5rem)' }}
      className={cn(
        'pointer-events-auto fixed inset-x-3 z-[60] rounded-xl border border-l-4 bg-background p-4 text-foreground shadow-xl sm:left-auto sm:right-4 sm:w-96',
        'animate-in fade-in-0 slide-in-from-top-4 duration-200 motion-reduce:animate-none', tone.border,
      )}
    >
      <div className="flex items-start gap-3">
        <Icon className={cn('mt-0.5 h-5 w-5 shrink-0', tone.color)} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-sm font-semibold leading-tight">{alert.title}</p>
            <span className="shrink-0 text-xs text-muted-foreground">{timeText(alert.created_at)}</span>
          </div>
          <p className="mt-1 break-words text-sm text-muted-foreground">{alert.message}</p>
          {hasAdminAccess && !restored && (
            <Button size="sm" variant="outline" className="mt-3 h-8" onClick={showDetails}>
              View details
            </Button>
          )}
        </div>
        <button type="button" onClick={dismiss} aria-label="Close" className="-mr-1 -mt-1 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
