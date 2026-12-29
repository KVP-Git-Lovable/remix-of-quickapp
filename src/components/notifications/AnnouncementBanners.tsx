import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { customerPortalSupabase } from '@/integrations/supabase/portal-client';
import { useAuth } from '@/hooks/useAuth';
import { useCompanyData } from '@/hooks/useCompanyData';
import { Button } from '@/components/ui/button';
import { X, ChevronLeft, ChevronRight, Megaphone } from 'lucide-react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/**
 * The announcement banners an admin pinned into the app.
 *
 * Renders nothing at all when none are live, which is the normal case — it
 * sits in the Layout so a banner can reach every screen without each page
 * having to know banners exist. Row-level security already limits the rows to
 * the ones aimed at this person and inside their live window, so there is no
 * audience logic here.
 */

export const BANNER_THEMES: Array<{ id: string; label: string; classes: string }> = [
  { id: 'indigo', label: 'Indigo', classes: 'from-indigo-600 via-indigo-500 to-violet-600' },
  { id: 'emerald', label: 'Green', classes: 'from-emerald-600 via-emerald-500 to-teal-500' },
  { id: 'amber', label: 'Sunset', classes: 'from-amber-500 via-orange-500 to-rose-500' },
  { id: 'sky', label: 'Sky', classes: 'from-sky-600 via-cyan-500 to-blue-500' },
  { id: 'rose', label: 'Berry', classes: 'from-rose-600 via-pink-500 to-fuchsia-600' },
  { id: 'slate', label: 'Charcoal', classes: 'from-slate-700 via-slate-600 to-slate-800' },
];

export const themeClasses = (id?: string | null) =>
  BANNER_THEMES.find(t => t.id === id)?.classes ?? BANNER_THEMES[0].classes;

export interface BannerRow {
  id: string;
  title: string;
  body: string | null;
  cta_label: string | null;
  cta_link: string | null;
  theme: string;
  dismissible: boolean;
  priority: number;
  /** 'inline' sits at the top of the page; 'popup' interrupts. */
  display_mode?: string;
  /** 'home' shows only on the home screen; 'everywhere' on all of them. */
  placement?: string;
  source_kind?: string;
  /** Whether to draw the company logo and the banner's own date. */
  show_logo?: boolean;
  show_date?: boolean;
  starts_at?: string | null;
}

/** The app's home screen; a banner placed on "home" appears only here. */
const HOME_PATHS = new Set([
  '/dashboard', '/',
  '/customer-portal/home',
  // The distributor portal has its own home, so a banner placed on "home"
  // lands there too rather than only in the field sales app.
  '/distributor-portal/dashboard',
]);

/** Which app this copy of the renderer is running in. */
export type BannerPortal = 'field_sales_app' | 'distributor_portal' | 'customer_portal';

/**
 * Who the reader is, for the apps that cannot say it with auth.uid().
 *
 * The field sales app and the distributor portal are signed in, so the feed
 * works their beats and their distributor out for itself. The customer portal
 * signs in by phone and keeps the retailer client-side, so it has to say who
 * it is. That makes customer-portal targeting a matter of showing the right
 * thing rather than a security boundary -- fine for an announcement, never for
 * anything confidential.
 */
export interface ReaderContext {
  retailerId?: string | null;
  beatCode?: string | null;
  territoryId?: string | null;
  distributorId?: string | null;
}

export function AnnouncementBanners(
  { portal = 'field_sales_app', reader }:
  { portal?: BannerPortal; reader?: ReaderContext } = {},
) {
  const { user } = useAuth();
  const { company, headerLogo } = useCompanyData();
  const logoUrl = headerLogo ?? company?.logo_url ?? null;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [index, setIndex] = useState(0);

  const { data: banners = [] } = useQuery({
    queryKey: ['live-announcement-banners', user?.id, portal, reader?.retailerId ?? null],
    /* The customer portal has no auth user, so waiting for one there would
       mean never asking at all. A reader context is just as good a reason to
       run. */
    enabled: !!user?.id || !!reader?.retailerId,
    /* A banner that is up from 09:00 has to appear at 09:00 on a screen that
       is already open. Without a poll the app only notices at the next
       navigation, which for a rep standing in a shop may be an hour. Asking
       once a minute is cheap -- the feed is a single indexed read -- and it
       also takes the banner away again when its slot ends. */
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      const [live, dismissed] = await Promise.all([
        /* banner_feed() rather than the table: it fills {name}, {points} and
           {count} from live data, drops a dynamic banner that resolves to
           nothing, and re-applies the live window -- which the table alone does
           not do for an admin, whose read-everything policy would otherwise
           show them switched-off and finished banners in the real app. */
        (portal === 'customer_portal' ? customerPortalSupabase : supabase).rpc('banner_feed' as any, {
          p_portal: portal,
          p_retailer_id: reader?.retailerId ?? null,
          p_beat_code: reader?.beatCode ?? null,
          p_territory_id: reader?.territoryId ?? null,
          p_distributor_id: reader?.distributorId ?? null,
        }),
        // Dismissals are per auth user; a phone-only reader has none to read.
        user?.id
          ? supabase.from('notification_banner_dismissals').select('banner_id').eq('user_id', user.id)
          : Promise.resolve({ data: [] as any[], error: null }),
      ]);
      if (live.error) throw live.error;
      const hidden = new Set((dismissed.data || []).map((d: any) => d.banner_id));
      return (((live.data as any[]) || []) as BannerRow[]).filter(b => !hidden.has(b.id));
    },
  });

  const { pathname } = useLocation();
  const onHome = HOME_PATHS.has(pathname);

  /* A banner placed on "home" is for the moment someone opens the app, so it
     stays off every other screen. */
  const forHere = useMemo(
    () => banners.filter(b => (b.placement ?? 'everywhere') !== 'home' || onHome),
    [banners, onHome]);

  const inlineBanners = useMemo(
    () => forHere.filter(b => (b.display_mode ?? 'inline') !== 'popup'),
    [forHere]);
  /* Popups interrupt, so only ever one at a time: the highest priority. The
     feed is already ordered, so that is the first one. */
  const popup = useMemo(
    () => forHere.find(b => b.display_mode === 'popup') ?? null,
    [forHere]);
  const [popupOpen, setPopupOpen] = useState(true);
  useEffect(() => { setPopupOpen(true); }, [popup?.id]);

  const current = inlineBanners[Math.min(index, Math.max(0, inlineBanners.length - 1))];

  // Several announcements take turns rather than stacking down the page.
  useEffect(() => {
    if (inlineBanners.length < 2) return;
    const t = setInterval(() => setIndex(i => (i + 1) % inlineBanners.length), 7000);
    return () => clearInterval(t);
  }, [inlineBanners.length]);

  const dismiss = async (id: string) => {
    if (!user?.id) {
      // No auth user to record it against, so it closes for this session only.
      qc.setQueryData(['live-announcement-banners', undefined, portal, reader?.retailerId ?? null],
        (prev: BannerRow[] = []) => prev.filter(b => b.id !== id));
      setIndex(0);
      return;
    }
    // Hide it straight away; the row is only there so it stays hidden later.
    qc.setQueryData(['live-announcement-banners', user.id, portal, reader?.retailerId ?? null],
      (prev: BannerRow[] = []) =>
      prev.filter(b => b.id !== id));
    setIndex(0);
    /* Upsert, not insert: the row is keyed on (banner_id, user_id), so a
       banner that appears at set times is dismissed again at the next
       appearance and a plain insert would fail on the duplicate key. The
       timestamp is what the feed compares against the running slot. */
    await supabase.from('notification_banner_dismissals').upsert(
      { banner_id: id, user_id: user.id, dismissed_at: new Date().toISOString() },
      { onConflict: 'banner_id,user_id' },
    );
  };

  const gradient = useMemo(() => themeClasses(current?.theme), [current?.theme]);
  const popupGradient = useMemo(() => themeClasses(popup?.theme), [popup?.theme]);

  const follow = (link: string) => {
    if (/^https?:\/\//i.test(link)) window.open(link, '_blank', 'noopener,noreferrer');
    else navigate(link);
  };

  /* The popup is rendered even when there is no inline banner, so the early
     return has to come after it. */
  const popupNode = popup ? (
    <Dialog
      open={popupOpen}
      onOpenChange={(open) => {
        if (open) return;
        setPopupOpen(false);
        // Closing a popup is dismissing it: it should not reappear on every
        // screen change for the rest of the day.
        if (popup.dismissible) dismiss(popup.id);
      }}
    >
      <DialogContent className="max-w-md overflow-hidden p-0">
        <div className={cn('bg-gradient-to-br p-6 text-white', popupGradient)}>
          <Megaphone className="mb-3 h-7 w-7 opacity-90" />
          <h2 className="text-xl font-bold leading-snug">{popup.title}</h2>
          {popup.body && (
            <p className="mt-2 text-sm leading-relaxed text-white/90">{popup.body}</p>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 px-5 py-4">
          <Button variant="ghost" onClick={() => {
            setPopupOpen(false);
            if (popup.dismissible) dismiss(popup.id);
          }}>
            {popup.dismissible ? 'Got it' : 'Close'}
          </Button>
          {popup.cta_label && popup.cta_link && (
            <Button onClick={() => {
              setPopupOpen(false);
              if (popup.dismissible) dismiss(popup.id);
              follow(popup.cta_link!);
            }}>
              {popup.cta_label}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  ) : null;

  if (!current) return popupNode;

  return (
    <>
    {popupNode}
    <div className="px-3 pt-3 sm:px-4">
      <div className={cn('relative overflow-hidden rounded-xl bg-gradient-to-r p-3.5 text-white shadow-sm sm:p-4', gradient)}>
        <div className="flex items-start gap-3">
          {/* The logo is the company's own, read from the company profile
              rather than stored on the banner, so changing it there changes
              every banner at once. */}
          {current.show_logo !== false && logoUrl && (
            <img
              src={logoUrl} alt=""
              className="h-9 w-9 shrink-0 rounded-md bg-white/90 object-contain p-1"
            />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-semibold leading-snug sm:text-[15px]">{current.title}</p>
            {current.show_date && current.starts_at && (
              <p className="mt-0.5 text-[11px] text-white/70">
                {new Date(current.starts_at).toLocaleDateString('en-IN',
                  { day: '2-digit', month: 'short', year: 'numeric' })}
              </p>
            )}
            {current.body && (
              <p className="mt-0.5 text-[12.5px] leading-snug text-white/85">{current.body}</p>
            )}
            {current.cta_label && current.cta_link && (
              <Button
                size="sm"
                variant="secondary"
                className="mt-2.5 h-7 bg-white/95 text-[12px] text-slate-900 hover:bg-white"
                onClick={() => {
                  const link = current.cta_link!;
                  if (/^https?:\/\//i.test(link)) window.open(link, '_blank', 'noopener,noreferrer');
                  else navigate(link);
                }}
              >
                {current.cta_label}
              </Button>
            )}
          </div>

          {current.dismissible && (
            <button
              type="button"
              onClick={() => dismiss(current.id)}
              aria-label="Dismiss this announcement"
              className="shrink-0 rounded-full p-1 text-white/80 transition-colors hover:bg-white/15 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {inlineBanners.length > 1 && (
          <div className="mt-2.5 flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Previous announcement"
              onClick={() => setIndex(i => (i - 1 + inlineBanners.length) % inlineBanners.length)}
              className="rounded-full p-0.5 text-white/70 hover:text-white"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            {inlineBanners.map((b, i) => (
              <button
                key={b.id}
                type="button"
                aria-label={`Show announcement ${i + 1}`}
                onClick={() => setIndex(i)}
                className={cn(
                  'h-1.5 rounded-full transition-all',
                  i === index ? 'w-4 bg-white' : 'w-1.5 bg-white/45',
                )}
              />
            ))}
            <button
              type="button"
              aria-label="Next announcement"
              onClick={() => setIndex(i => (i + 1) % inlineBanners.length)}
              className="rounded-full p-0.5 text-white/70 hover:text-white"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
    </>
  );
}
