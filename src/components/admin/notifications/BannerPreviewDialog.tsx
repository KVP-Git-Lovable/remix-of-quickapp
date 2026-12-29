import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { AlertTriangle, CheckCircle2, X, UserX } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';
import { themeClasses } from '@/components/notifications/AnnouncementBanners';

/**
 * The banner as a reader will actually receive it.
 *
 * The builder's own preview shows what you typed, placeholders and all, which
 * is the right thing while writing. Once it is saved the useful question is a
 * different one: what does {name} resolve to today, and would anybody see this
 * right now? A live source hides the whole banner when it has nothing to
 * report, so a banner can be switched on, in date, aimed at everyone -- and
 * still show nobody anything. That is the case this answers.
 *
 * It renders. It does not send.
 */

interface Resolved {
  title: string;
  body: string | null;
  cta_label: string | null;
  cta_link: string | null;
  theme: string;
  dismissible: boolean;
  display_mode: string;
  placement: string;
  source_kind: string;
  portals: string[];
  would_show_now: boolean;
  blocked_reason: string | null;
}

const PORTAL_LABEL: Record<string, string> = {
  field_sales_app: 'Field sales app',
  distributor_portal: 'Distributor portal',
  customer_portal: 'Customer portal',
};

interface Dismissal {
  user_id: string;
  full_name: string;
  profile_picture_url: string | null;
  dismissed_at: string;
}

export function BannerPreviewDialog({ banner, onClose }: { banner: any | null; onClose: () => void }) {
  const { data, isLoading } = useQuery({
    queryKey: ['banner-preview', banner?.id],
    enabled: !!banner?.id,
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('banner_preview' as any, { p_banner_id: banner.id });
      if (error) throw error;
      return ((data as any[]) ?? [])[0] as Resolved | undefined;
    },
  });

  /* Who has closed it. The dismissals table is readable only by its owner, so
     this goes through a gated function -- a straight select would have shown
     the administrator their own row and nothing else. */
  const { data: closedBy = [] } = useQuery({
    queryKey: ['banner-dismissals', banner?.id],
    enabled: !!banner?.id,
    staleTime: 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase
        .rpc('banner_dismissal_history' as any, { p_banner_id: banner.id });
      if (error) throw error;
      return ((data as any[]) ?? []) as Dismissal[];
    },
  });

  return (
    <Dialog open={!!banner} onOpenChange={v => { if (!v) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>How this looks to a reader</DialogTitle>
          <DialogDescription>
            The real wording, with today's figures filled in. Nothing is sent.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Working it out…</div>
        ) : !data ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            This banner could not be read back.
          </div>
        ) : (
          <div className="space-y-4">
            {/* The banner itself, in the live component's own markup. */}
            <div className="rounded-lg border p-3">
              <div className={cn('relative rounded-md bg-gradient-to-r p-4 text-white', themeClasses(data.theme))}>
                {data.dismissible && <X size={14} className="absolute right-3 top-3 opacity-70" />}
                <p className="pr-6 font-semibold">{data.title}</p>
                {data.body && <p className="mt-0.5 pr-6 text-sm opacity-90">{data.body}</p>}
                {data.cta_label && (
                  <span className="mt-2.5 inline-block rounded bg-white/20 px-2.5 py-1 text-xs font-medium">
                    {data.cta_label}
                  </span>
                )}
              </div>
            </div>

            {/* Whether anyone would actually get it, and if not, why not. */}
            {data.would_show_now ? (
              <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
                <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
                <span>A reader opening the app now would see this.</span>
              </div>
            ) : (
              <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                <span>Nobody is seeing this right now. {data.blocked_reason}</span>
              </div>
            )}

            {data.source_kind !== 'static' && (
              <p className="text-xs text-muted-foreground">
                The wording above is built from a live source, so it is rebuilt every time
                someone opens the app and will change as the figures do.
              </p>
            )}

            {/* Only worth a panel once somebody has actually closed it. */}
            {closedBy.length > 0 && (
              <div className="rounded-md border">
                <p className="flex items-center gap-1.5 border-b px-3 py-2 text-xs font-medium">
                  <UserX size={13} className="text-muted-foreground" />
                  Closed by {closedBy.length} {closedBy.length === 1 ? 'person' : 'people'}
                </p>
                <div className="max-h-[132px] divide-y overflow-y-auto">
                  {closedBy.map(c => (
                    <div key={c.user_id} className="flex items-center gap-2 px-3 py-1.5">
                      <Avatar className="h-6 w-6">
                        <AvatarImage src={c.profile_picture_url ?? undefined} alt="" />
                        <AvatarFallback className="text-[10px]">
                          {c.full_name.split(' ').map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <span className="min-w-0 flex-1 truncate text-xs">{c.full_name}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {new Date(c.dismissed_at).toLocaleString('en-IN', {
                          day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
                          hour12: false,
                        })}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              <Badge variant="secondary" className="font-normal">
                {data.display_mode === 'popup' ? 'Popup' : 'Strip at the top'}
              </Badge>
              <Badge variant="secondary" className="font-normal">
                {data.placement === 'home' ? 'Home screen only' : 'Every screen'}
              </Badge>
              {(data.portals ?? []).map(p => (
                <Badge key={p} variant="outline" className="font-normal">
                  {PORTAL_LABEL[p] ?? p}
                </Badge>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
