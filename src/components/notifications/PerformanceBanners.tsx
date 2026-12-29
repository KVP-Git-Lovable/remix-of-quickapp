import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useCompanyData } from '@/hooks/useCompanyData';
import { useNavigate, useLocation } from 'react-router-dom';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useState } from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Trophy } from 'lucide-react';
import { cn } from '@/lib/utils';
import { themeClasses } from '@/components/notifications/AnnouncementBanners';
import { formatValue, metricLabel, periodLabel } from '@/lib/banners/performanceMetrics';
import { splitBoard } from '@/lib/banners/boardRows';
import type { BannerPortal, ReaderContext } from '@/components/notifications/AnnouncementBanners';

/**
 * Spotlights, as a reader sees them.
 *
 * Deliberately NOT part of AnnouncementBanners: an announcement is a sentence
 * someone wrote, this is a ranking worked out from the data on every read.
 * Sharing a renderer is what made the two look like one feature.
 *
 * The reader's own row is pinned under the list when they fall outside the
 * visible run, because a board is only motivating if you can find yourself on
 * it.
 */

interface Standing {
  rank: number;
  user_id: string;
  full_name: string;
  profile_picture_url: string | null;
  value: number;
  is_me: boolean;
  total_people: number;
}

/** The app's home screens; a board placed on "home" appears only here. */
const HOME_PATHS = new Set([
  '/dashboard', '/',
  '/distributor-portal/dashboard',
  '/customer-portal/home',
]);

const initials = (name: string) =>
  name.split(' ').map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();

/** 1st, 2nd, 3rd, 4th -- and 11th/12th/13th, which the naive rule gets wrong. */
export function ordinal(n: number): string {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  const rem10 = n % 10;
  return `${n}${rem10 === 1 ? 'st' : rem10 === 2 ? 'nd' : rem10 === 3 ? 'rd' : 'th'}`;
}

const rankColor = (rank: number) =>
  rank === 1 ? '#F5C518' : rank === 2 ? '#C0C0C0' : rank === 3 ? '#CD7F32' : '#9CA3AF';

/** One person on the podium. The winner stands taller and wears the crown. */
/* Tapping a face opens it. The board is full of people a rep half-recognises
   -- a 36px avatar is not enough to tell two Vermas apart -- so the photo is
   worth a look on its own. Deliberately uses the SAME src the avatar already
   renders: if the thumbnail loaded, this one will too. */
function PhotoViewer({
  person, metric, onClose,
}: {
  person: Standing | null;
  metric: string;
  onClose: () => void;
}) {
  if (!person) return null;
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="w-[88vw] max-w-sm overflow-hidden rounded-2xl p-0">
        <img
          src={person.profile_picture_url ?? undefined}
          alt={person.full_name}
          className="max-h-[70vh] w-full bg-muted object-contain"
        />
        <div className="flex items-center gap-3 px-4 pb-4 pt-1">
          <span
            style={{ background: rankColor(person.rank) }}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-black"
          >
            {person.rank}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">
            {person.full_name}
          </span>
          <span className="shrink-0 text-sm font-semibold text-primary">
            {formatValue(metric, person.value)}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Podium({ r, metric, place, onPhoto }: {
  r: Standing; metric: string; place: 1 | 2 | 3; onPhoto: (r: Standing) => void;
}) {
  const first = place === 1;
  const hasPhoto = !!r.profile_picture_url;
  return (
    <div className="flex flex-col items-center justify-end">
      {first && <span className="mb-1 text-xl leading-none">👑</span>}
      <div className="relative">
        <Avatar
          role={hasPhoto ? 'button' : undefined}
          tabIndex={hasPhoto ? 0 : undefined}
          aria-label={hasPhoto ? `View ${r.full_name}'s photo` : undefined}
          onClick={hasPhoto ? (e: React.MouseEvent) => { e.stopPropagation(); onPhoto(r); } : undefined}
          onKeyDown={hasPhoto ? (e: React.KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPhoto(r); }
          } : undefined}
          className={cn('border-2', first ? 'h-16 w-16 border-[#F5C518]' : 'h-12 w-12 border-white/30',
                        hasPhoto && 'cursor-pointer transition hover:brightness-110 focus:outline-none focus:ring-2 focus:ring-white/70')}>
          <AvatarImage src={r.profile_picture_url ?? undefined} alt="" />
          <AvatarFallback className={cn('bg-white/10 text-white', first ? 'text-lg' : 'text-sm')}>
            {initials(r.full_name)}
          </AvatarFallback>
        </Avatar>
        <span
          style={{ background: rankColor(r.rank) }}
          className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold text-black"
        >
          {r.rank}
        </span>
      </div>
      <p className={cn('mt-1.5 max-w-[88px] truncate text-center text-white',
                       first ? 'text-sm font-semibold' : 'text-xs')}>
        {r.full_name}
      </p>
      <p className={cn('text-xs font-semibold', first ? 'text-[#F5C518]' : 'text-white/70')}>
        {formatValue(metric, r.value)}
      </p>
      {/* The block under each name is the podium itself: first stands tallest. */}
      <div className={cn('mt-1.5 w-14 rounded-t bg-white/15',
                         first ? 'h-10' : place === 2 ? 'h-7' : 'h-5')} />
    </div>
  );
}

function ConfigBanner({ banner, inPopup }: { banner: any; inPopup?: boolean }) {
  const navigate = useNavigate();
  // Which face is open, if any. Nested inside the popup's own Dialog, which
  // Radix handles -- closing the photo leaves the board where it was.
  const [photo, setPhoto] = useState<Standing | null>(null);
  // The logo comes from the company profile, not the banner.
  const { company, headerLogo } = useCompanyData();
  const logoUrl = headerLogo ?? company?.logo_url ?? null;
  const { data: rows = [] } = useQuery({
    queryKey: ['performance-standings', banner.id],
    staleTime: 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase
        .rpc('performance_banner_standings' as any, { p_banner_id: banner.id });
      if (error) throw error;
      return ((data as any[]) ?? []) as Standing[];
    },
  });

  if (rows.length === 0) return null;

  const { podium, hasPodium, listed, me, pinned } =
    splitBoard<Standing>(rows, banner.board_size, banner.show_my_rank !== false);
  const order: Array<1 | 2 | 3> = [2, 1, 3];

  const row = (r: Standing, isPinned = false) => (
    <div
      key={(isPinned ? 'pin-' : '') + r.user_id}
      className={cn(
        'flex items-center gap-3 px-4 py-2.5',
        r.is_me && !isPinned && 'bg-primary/5',
        isPinned && 'rounded-lg border-2 border-primary/40 bg-primary/5',
      )}
    >
      <span className="w-6 shrink-0 text-sm font-medium text-muted-foreground">{r.rank}</span>
      <Avatar
        role={r.profile_picture_url ? 'button' : undefined}
        tabIndex={r.profile_picture_url ? 0 : undefined}
        aria-label={r.profile_picture_url ? `View ${r.full_name}'s photo` : undefined}
        onClick={r.profile_picture_url
          ? (e: React.MouseEvent) => { e.stopPropagation(); setPhoto(r); } : undefined}
        onKeyDown={r.profile_picture_url ? (e: React.KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPhoto(r); }
        } : undefined}
        className={cn('h-9 w-9 shrink-0',
          r.profile_picture_url &&
            'cursor-pointer transition hover:ring-2 hover:ring-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/60')}
      >
        <AvatarImage src={r.profile_picture_url ?? undefined} alt="" />
        <AvatarFallback className="text-xs">{initials(r.full_name)}</AvatarFallback>
      </Avatar>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">
        {r.full_name}
        {r.is_me && <span className="ml-1.5 text-xs font-semibold text-primary">YOU</span>}
      </span>
      <span className="shrink-0 text-sm font-semibold text-primary">
        {formatValue(banner.metric, r.value)}
      </span>
    </div>
  );

  return (
    <div className="overflow-hidden rounded-xl border">
      <div className={cn('bg-gradient-to-br px-4 text-center text-white',
                          inPopup ? 'pb-4 pt-3' : 'pb-5 pt-4',
                         themeClasses(banner.theme))}>
        {banner.show_logo !== false && logoUrl && (
          <img src={logoUrl} alt=""
               className="mx-auto mb-2 h-9 w-9 rounded-md bg-white/90 object-contain p-1" />
        )}
        <p className="flex items-center justify-center gap-2 text-base font-semibold">
          <Trophy size={17} className="text-[#F5C518]" /> {banner.title}
        </p>
        {banner.show_date && banner.starts_at && (
          <p className="mt-0.5 text-[11px] text-white/70">
            {new Date(banner.starts_at).toLocaleDateString('en-IN',
              { day: '2-digit', month: 'short', year: 'numeric' })}
          </p>
        )}
        <p className="mt-0.5 text-xs text-white/75">
          {banner.subtitle || `${metricLabel(banner.metric)} · ${periodLabel(banner.period)}`}
        </p>

        {hasPodium && (
          <div className={cn('flex items-end justify-center gap-4', inPopup ? 'mt-3' : 'mt-5')}>
            {order.map(place => {
              const r = podium.find(x => x.rank === place);
              return r ? <Podium key={place} r={r} metric={banner.metric} place={place}
                                 onPhoto={setPhoto} /> : null;
            })}
          </div>
        )}
      </div>

      {/* Capped so a board of everyone scrolls instead of swallowing the page.
          Gone entirely when the podium already covers everyone shown, rather
          than leaving an empty bordered strip under the three faces. */}
      {listed.length > 0 && (
        <div className={cn('divide-y bg-background',
                            inPopup ? '' : 'max-h-[320px] overflow-y-auto')}>
          {listed.map(r => row(r))}
        </div>
      )}

      {pinned && (
        <div className="border-t bg-muted/20 p-2">
          {row(pinned, true)}
        </div>
      )}

      {!inPopup && banner.cta_label && banner.cta_link && (
        <div className="border-t bg-background p-2">
          <button
            type="button"
            onClick={() => {
              // A path opens in the app; anything else is a real link out.
              if (String(banner.cta_link).startsWith('/')) navigate(banner.cta_link);
              else window.open(banner.cta_link, '_blank', 'noopener');
            }}
            className="w-full rounded-md bg-primary/10 py-2 text-sm font-medium text-primary hover:bg-primary/15"
          >
            {banner.cta_label}
          </button>
        </div>
      )}

      {me && banner.show_my_rank !== false && (
        <p className="border-t bg-muted/20 py-2 text-center text-xs text-muted-foreground">
          You are {ordinal(me.rank)} of {me.total_people}
        </p>
      )}

      <PhotoViewer person={photo} metric={banner.metric} onClose={() => setPhoto(null)} />
    </div>
  );
}

/* The same shell the announcement popup uses -- a Dialog, with the board in
   place of the typed message, so the two behave alike. Shared, because the
   live board and the one reopened from history must not drift apart. */
function SpotlightPopup({ banner, onClose }: { banner: any; onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      {/* Bounded, or a long board grows past the screen: it covered the app
          header, hid its own Got it button, and left no dimmed edge showing,
          so it read as a page rather than a popup. The board scrolls inside;
          the button stays put. */}
      <DialogContent
        /* Closing this board hides it for the REST OF THE DAY, so it may only
           be closed on purpose. A tap on the dimmed area beside it, or the
           Escape key, used to count -- and on a phone, with a second board
           queued behind the first, two stray taps silently spent both. The
           cross and Got it still close it. */
        onPointerDownOutside={e => e.preventDefault()}
        onInteractOutside={e => e.preventDefault()}
        onEscapeKeyDown={e => e.preventDefault()}
        className="flex max-h-[85vh] w-[92vw] max-w-md flex-col overflow-hidden rounded-3xl p-0 sm:rounded-3xl md:max-w-lg lg:max-w-2xl">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ConfigBanner banner={banner} inPopup />
        </div>

        {/* The board's own button lives down here with Got it, so neither is
            below a scroll. Burying the call to action under the list is how a
            banner gets read and then ignored. */}
        <div className="flex shrink-0 items-center gap-2 border-t bg-background px-4 py-3">
          {banner.cta_label && banner.cta_link && (
            <Button
              /* The soft tinted style the inline board already uses, not the
                 solid primary: a slab of black in a coloured card fights the
                 banner it belongs to. */
              variant="secondary"
              /* truncate + min-w-0: the cap only applies to labels typed from
                 now on, and a banner saved before it must not push the close
                 button off the row. */
              className="min-w-0 flex-1 truncate rounded-xl bg-primary/10 text-primary hover:bg-primary/15"
              onClick={() => {
                onClose();
                if (String(banner.cta_link).startsWith('/')) navigate(banner.cta_link);
                else window.open(banner.cta_link, '_blank', 'noopener');
              }}
            >
              {banner.cta_label}
            </Button>
          )}
          <Button variant="ghost" className="rounded-xl" onClick={onClose}>
            Got it
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Reopening a board from notification history.
 *
 * Closing a spotlight files it in the reader's history on purpose, so it has
 * to be openable again afterwards -- including after the board has stopped
 * being live, which the table's own read policy would refuse. The replay RPC
 * admits exactly the boards that were delivered to this reader.
 */
export function SpotlightReplayDialog(
  { bannerId, onClose }: { bannerId: string | null; onClose: () => void },
) {
  const { data: banner, isLoading } = useQuery({
    queryKey: ['performance-banner-replay', bannerId],
    enabled: !!bannerId,
    staleTime: 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase
        .rpc('performance_banner_replay' as any, { p_banner_id: bannerId });
      if (error) throw error;
      return ((data as any[]) ?? [])[0] ?? null;
    },
  });

  if (!bannerId || isLoading) return null;

  /* Deleted since, or never this reader's to see. Say so rather than let the
     tap do nothing, which reads as a broken row. */
  if (!banner) {
    return (
      <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
        <DialogContent className="w-[92vw] max-w-sm rounded-3xl">
          <p className="py-2 text-sm text-muted-foreground">
            This spotlight is no longer available.
          </p>
          <Button variant="secondary" className="rounded-xl" onClick={onClose}>
            Close
          </Button>
        </DialogContent>
      </Dialog>
    );
  }

  return <SpotlightPopup banner={banner} onClose={onClose} />;
}

export function PerformanceBanners(
  { portal = 'field_sales_app', reader }:
  { portal?: BannerPortal; reader?: ReaderContext } = {},
) {
  const { user } = useAuth();

  const { data: banners = [] } = useQuery({
    queryKey: ['performance-banner-feed', user?.id, portal, reader?.retailerId ?? null],
    enabled: !!user?.id,
    /* A banner that is up from 09:00 has to appear at 09:00 on a screen that
       is already open. Without a poll the app only notices at the next
       navigation, which for a rep standing in a shop may be an hour. Asking
       once a minute is cheap -- the feed is a single indexed read -- and it
       also takes the banner away again when its slot ends. */
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .rpc('performance_banner_feed' as any, {
          p_portal: portal,
          p_retailer_id: reader?.retailerId ?? null,
          p_beat_code: reader?.beatCode ?? null,
          p_territory_id: reader?.territoryId ?? null,
          p_distributor_id: reader?.distributorId ?? null,
        });
      if (error) throw error;
      return (data as any[]) ?? [];
    },
  });

  const { pathname } = useLocation();
  const qc = useQueryClient();
  const [closed, setClosed] = useState<string[]>([]);

  /* Closing it means "not again today", and files the board in the reader's
     own notification history so they can open it again from there. Kept out
     of the page's own state alone, or it would come back on the next
     navigation. */
  const dismiss = async (id: string) => {
    setClosed(c => [...c, id]);
    const { error } = await supabase.rpc('performance_banner_dismiss' as any, { p_banner_id: id });
    if (error) {
      // Put it back rather than pretending: the next load would show it anyway.
      setClosed(c => c.filter(x => x !== id));
      return;
    }
    qc.invalidateQueries({ queryKey: ['performance-banner-feed'] });
  };

  const onHome = HOME_PATHS.has(pathname);
  const showing = banners.filter(b =>
    !closed.includes(b.id) && (b.placement !== 'home' || onHome));

  if (showing.length === 0) return null;

  const popup = showing.find(b => b.display_mode === 'popup');
  const strips = showing.filter(b => b.display_mode !== 'popup');

  return (
    <>
      {popup && <SpotlightPopup banner={popup} onClose={() => dismiss(popup.id)} />}

      {strips.length > 0 && (
        <div className="space-y-3">
          {strips.map(b => <ConfigBanner key={b.id} banner={b} />)}
        </div>
      )}
    </>
  );
}
