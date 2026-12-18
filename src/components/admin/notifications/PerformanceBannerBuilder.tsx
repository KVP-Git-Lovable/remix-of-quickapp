import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useQueryClient } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { useCompanyData } from '@/hooks/useCompanyData';
import { BANNER_THEMES, themeClasses } from '@/components/notifications/AnnouncementBanners';
import { PORTALS } from './BannerBuilder';
import { AudiencePicker, ChoiceList, dimensionsFor, type AudienceType } from './AudiencePicker';
import { SchedulePicker, EMPTY_SCHEDULE, type ScheduleValue } from './SchedulePicker';
import { MODULE_LINKS } from '@/lib/banners/moduleLinks';
import { METRICS, PERIODS, metricLabel, periodLabel, boardSizeLabel, formatValue } from '@/lib/banners/performanceMetrics';
import { splitBoard } from '@/lib/banners/boardRows';
import { Textarea } from '@/components/ui/textarea';
import { Sparkles, Trophy } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { ordinal } from '@/components/notifications/PerformanceBanners';

/**
 * Configures a spotlight.
 *
 * There is no wording to write beyond a title: the body of this banner is a
 * ranking, and the whole form is about which ranking, over what period, and
 * how much of it to show.
 */

interface Draft {
  id?: string;
  title: string;
  subtitle: string;
  metric: string;
  period: string;
  board_size: number;
  show_my_rank: boolean;
  theme: string;
  /** Who is RANKED, which is a different question from who can see it. */
  scope: 'everyone' | 'territory' | 'distributor';
  scope_ids: string[];
  exclude_user_ids: string[];
  exclude_profile_ids: string[];
  /** 'inline' strip, or 'popup' that must be closed. */
  display_mode: string;
  /** 'home' only, or 'everywhere'. */
  placement: string;
  /** Optional button, and where it goes. */
  cta_label: string;
  cta_link: string;
  /** The company logo from the company profile, and the banner's own date. */
  show_logo: boolean;
  show_date: boolean;
  portals: string[];
  audience_type: AudienceType;
  audience_ids: string[];
  /** When it is up, inside the start/end window. */
  schedule: ScheduleValue;
  /** The dates the campaign runs between. Empty "from" means start now. */
  starts_at: string;
  ends_at: string;
  is_active: boolean;
  priority: number;
}

const EMPTY: Draft = {
  title: '', subtitle: '', metric: 'gamification_points', period: 'this_month',
  board_size: 5, show_my_rank: true, theme: 'indigo',
  scope: 'everyone', scope_ids: [], exclude_user_ids: [], exclude_profile_ids: [],
  /* A popup by default. A spotlight exists to be noticed, and a strip at the
     top of a busy home screen is not noticed -- every board made so far came
     out inline because this default was never changed. */
  display_mode: 'popup', placement: 'home',
  cta_label: '', cta_link: '', show_logo: true, show_date: false,
  portals: ['field_sales_app'], audience_type: 'all', audience_ids: [],
  schedule: EMPTY_SCHEDULE, starts_at: '', ends_at: '',
  is_active: true, priority: 0,
};

/** Button labels are capped so the footer row stays on one line. */
const CTA_MAX = 15;

/* The builder used to be thirteen controls in one flat two-column grid: the
   metric sat beside the title, the audience under the apps, and nothing said
   where one decision ended and the next began. Same controls, read in the
   order the decisions are actually made. */
function Section({
  step, title, hint, children,
}: {
  step: string;
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border bg-card">
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b bg-muted/30 px-4 py-2.5">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
          {step}
        </span>
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </header>
      <div className="grid gap-x-6 gap-y-4 p-4 lg:grid-cols-2 [&>*]:min-w-0">
        {children}
      </div>
    </section>
  );
}

export function PerformanceBannerBuilder({
  open, onOpenChange, editing, actorUserId,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  editing?: any | null;
  actorUserId: string;
}) {
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [brief, setBrief] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [pickedExcludeMode, setPickedExcludeMode] = useState<'none' | 'role' | 'user'>('none');
  /* A blank title ships a board headed "Your title goes here", so one is
     written from what the board ranks and kept in step with it until somebody
     types their own. */
  const [titleTouched, setTitleTouched] = useState(false);
  const { company, headerLogo } = useCompanyData();
  const logoUrl = headerLogo ?? company?.logo_url ?? null;

  const suggestedTitle = (metric: string, period: string) => {
    const p = periodLabel(period).toLowerCase();
    switch (metric) {
      case 'gamification_points':  return `Top on points ${p}`;
      case 'target_achievement':   return `Closest to target ${p}`;
      case 'new_retailers':        return `Most new retailers ${p}`;
      case 'orders_placed':        return `Most orders ${p}`;
      case 'order_value':          return `Biggest order value ${p}`;
      case 'collection_value':     return `Most collected ${p}`;
      default:                     return `Top performers ${p}`;
    }
  };
  /* Excluding by profile and by name at once reads as one setting but is two,
     so it is a choice rather than two lists stacked on top of each other. The
     list only appears once a kind is chosen. */
  const excludeMode: 'none' | 'role' | 'user' =
    d.exclude_profile_ids.length > 0 ? 'role'
      : d.exclude_user_ids.length > 0 ? 'user'
        : pickedExcludeMode;
  const [ideas, setIdeas] = useState<Array<{ headline: string; detail: string; theme: string }>>([]);

  /* The preview is the real ranking, not a mock-up: the whole risk with a
     board built from data is that the figures turn out to say something you
     did not expect. It asks for the unsaved metric and period directly, so it
     works before there is anything to save. */
  const { data: rows = [], isFetching: previewBusy } = useQuery({
    queryKey: ['config-banner-preview', d.metric, d.period, d.scope,
      d.scope_ids.join(','), d.exclude_user_ids.join(','), d.exclude_profile_ids.join(',')],
    enabled: open,
    staleTime: 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('performance_banner_preview' as any, {
        p_metric: d.metric,
        p_period: d.period,
        p_scope: d.scope,
        p_scope_ids: d.scope === 'everyone' ? [] : d.scope_ids,
        p_exclude_users: d.exclude_user_ids,
        p_exclude_profiles: d.exclude_profile_ids,
      });
      if (error) throw error;
      return ((data as any[]) ?? []) as Array<{
        rank: number; user_id: string; full_name: string;
        profile_picture_url: string | null; value: number; is_me: boolean; total_people: number;
      }>;
    },
  });

  const askAi = async () => {
    setAiBusy(true);
    setIdeas([]);
    try {
      const { data, error } = await supabase.functions.invoke('ai-banner-design', {
        body: {
          // The model is told what the board actually ranks, so the wording
          // fits the figures rather than being generic encouragement.
          brief: `A spotlight banner celebrating the top people by ${metricLabel(d.metric).toLowerCase()} over ${periodLabel(d.period).toLowerCase()}.`
            + (brief.trim() ? ` ${brief.trim()}` : ''),
          sourceKind: 'static',
        },
      });
      if (error) throw error;
      const opts = (data?.options ?? []) as Array<any>;
      if (opts.length === 0) throw new Error('Nothing usable came back');
      setIdeas(opts.map(o => ({
        headline: String(o.headline ?? ''),
        detail: String(o.detail ?? ''),
        theme: String(o.theme ?? 'indigo'),
      })));
    } catch (e: any) {
      toast.error(e.message ?? 'Could not reach the design helper');
    } finally {
      setAiBusy(false);
    }
  };

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD(p => ({ ...p, [k]: v }));

  useEffect(() => {
    if (!open) return;
    setTitleTouched(!!editing?.title);
    setD(editing ? {
      id: editing.id,
      title: editing.title ?? '',
      subtitle: editing.subtitle ?? '',
      metric: editing.metric ?? 'gamification_points',
      period: editing.period ?? 'this_month',
      board_size: Number(editing.board_size ?? 5),
      show_my_rank: editing.show_my_rank !== false,
      theme: editing.theme ?? 'indigo',
      scope: (editing.scope ?? 'everyone') as Draft['scope'],
      scope_ids: editing.scope_ids ?? [],
      exclude_user_ids: editing.exclude_user_ids ?? [],
      exclude_profile_ids: editing.exclude_profile_ids ?? [],
      display_mode: editing.display_mode ?? 'inline',
      placement: editing.placement ?? 'everywhere',
      cta_label: editing.cta_label ?? '',
      cta_link: editing.cta_link ?? '',
      show_logo: editing.show_logo !== false,
      show_date: editing.show_date === true,
      portals: editing.portals?.length ? editing.portals : ['field_sales_app'],
      audience_type: (editing.audience_type ?? 'all') as AudienceType,
      audience_ids: editing.audience_ids ?? [],
      schedule: {
        recurrence: editing.recurrence ?? 'always',
        days_of_week: editing.days_of_week ?? [],
        days_of_month: editing.days_of_month ?? [],
        // time columns come back as HH:MM:SS; the input wants HH:MM.
        time_from: (editing.time_from ?? '').slice(0, 5),
        time_to: (editing.time_to ?? '').slice(0, 5),
        daily_times: (editing.daily_times ?? []).map((t: string) => String(t).slice(0, 5)),
        slot_minutes: Number(editing.slot_minutes ?? 90),
      },
      // datetime-local wants 'YYYY-MM-DDTHH:MM', not an ISO string with a zone.
      starts_at: editing.starts_at ? String(editing.starts_at).slice(0, 16).replace(' ', 'T') : '',
      ends_at: editing.ends_at ? String(editing.ends_at).slice(0, 16).replace(' ', 'T') : '',
      is_active: editing.is_active !== false,
      priority: Number(editing.priority ?? 0),
    } : { ...EMPTY, title: suggestedTitle(EMPTY.metric, EMPTY.period) });
  }, [open, editing]);

  /* Ticking a different app can leave the chosen dimension meaningless --
     "named shops" aimed at the field sales app reaches nobody. */
  const stranded = d.audience_type !== 'all'
    && !dimensionsFor(d.portals).some(x => x.id === d.audience_type);

  const problem =
    !d.title.trim() ? 'Give the spotlight a title.'
      : d.portals.length === 0 ? 'Pick at least one app to show it in.'
        : d.schedule.recurrence === 'weekly' && d.schedule.days_of_week.length === 0
          ? 'Pick at least one day of the week, or it will never appear.'
        : d.schedule.recurrence === 'monthly' && d.schedule.days_of_month.length === 0
          ? 'Pick at least one date of the month, or it will never appear.'
        : d.schedule.daily_times.length > 0 && d.schedule.daily_times.some(t => !t)
          ? 'Fill in every time, or reduce how many times a day.'
        : stranded ? 'That audience does not reach any of the apps you ticked.'
        : d.audience_type !== 'all' && d.audience_ids.length === 0 ? 'Pick who should see it.'
        : d.board_size < 0 ? 'How many to show cannot be negative.'
        : d.cta_label.trim() && !d.cta_link.trim() ? 'The button needs somewhere to go.'
        : d.scope !== 'everyone' && d.scope_ids.length === 0
          ? 'Pick at least one, or the board would rank nobody.'
        : d.starts_at && d.ends_at && new Date(d.ends_at) <= new Date(d.starts_at)
          ? 'The end has to come after the start.'
          : null;

  const save = async () => {
    if (problem) { toast.error(problem); return; }
    setSaving(true);
    try {
      const payload = {
        title: d.title.trim(),
        subtitle: d.subtitle.trim() || null,
        metric: d.metric,
        period: d.period,
        board_size: Number(d.board_size) || 0,
        show_my_rank: d.show_my_rank,
        theme: d.theme,
        scope: d.scope,
        scope_ids: d.scope === 'everyone' ? [] : d.scope_ids,
        exclude_user_ids: d.exclude_user_ids,
        exclude_profile_ids: d.exclude_profile_ids,
        display_mode: d.display_mode,
        placement: d.placement,
        cta_label: d.cta_label.trim() || null,
        cta_link: d.cta_link.trim() || null,
        show_logo: d.show_logo,
        show_date: d.show_date,
        portals: d.portals,
        audience_type: d.audience_type,
        audience_ids: d.audience_type === 'all' ? [] : d.audience_ids,
        starts_at: d.starts_at ? new Date(d.starts_at).toISOString() : new Date().toISOString(),
        ends_at: d.ends_at ? new Date(d.ends_at).toISOString() : null,
        recurrence: d.schedule.recurrence,
        days_of_week: d.schedule.recurrence === 'weekly' ? d.schedule.days_of_week : [],
        days_of_month: d.schedule.recurrence === 'monthly' ? d.schedule.days_of_month : [],
        time_from: d.schedule.recurrence === 'always' ? null : (d.schedule.time_from || null),
        time_to: d.schedule.recurrence === 'always' ? null : (d.schedule.time_to || null),
        // Set times win over the window, so only one of the two is stored.
        daily_times: d.schedule.recurrence === 'always'
          ? [] : d.schedule.daily_times.filter(Boolean),
        slot_minutes: Number(d.schedule.slot_minutes) || 90,
        is_active: d.is_active,
        priority: Number(d.priority) || 0,
      };
      const { error } = d.id
        ? await supabase.from('performance_banners' as any).update(payload).eq('id', d.id)
        : await supabase.from('performance_banners' as any)
            .insert({ ...payload, created_by: actorUserId });
      if (error) throw error;
      toast.success(d.id ? 'Spotlight updated' : 'Spotlight created');
      qc.invalidateQueries({ queryKey: ['performance-banners'] });
      qc.invalidateQueries({ queryKey: ['performance-banner-feed'] });
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e.message ?? 'Could not save it');
    } finally {
      setSaving(false);
    }
  };

  const metric = METRICS.find(m => m.id === d.metric);
  // The same split the rep's board uses, so the preview cannot flatter it.
  const { podium, listed, me } =
    splitBoard(rows, d.board_size, d.show_my_rank !== false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] w-[96vw] max-w-7xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{d.id ? 'Edit spotlight' : 'New spotlight'}</DialogTitle>
          <DialogDescription>
            Celebrates whoever is ahead, worked out from your data. Nobody writes the
            names — they come from whatever the figures say when someone opens the app.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6">
        <div className="space-y-4">
          <Section step="1" title="The board" hint="What it is called, and what it ranks.">
          {/* The subtitle sits directly under the title, in one cell:
              they are two halves of the same sentence. */}
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Title</Label>
              <Input
                className="h-9" value={d.title} placeholder="Most new retailers this month"
                onChange={e => { setTitleTouched(true); set('title', e.target.value); }}
              />
              {!titleTouched && (
                <p className="text-xs text-muted-foreground">
                  Written from what the board ranks. Type your own and it stops changing.
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label>Subtitle</Label>
              <Input className="h-9" value={d.subtitle}
                     placeholder={`${metricLabel(d.metric)} · ${periodLabel(d.period)}`}
                     onChange={e => set('subtitle', e.target.value)} />
              <p className="text-xs text-muted-foreground">
                Left empty, it says what it ranks and over what period.
              </p>
            </div>
          </div>

          {/* What it is a board of, first: everything else depends on it. */}
          <div className="space-y-1.5">
            <Label>What it ranks</Label>
            <Select
              value={d.metric}
              onValueChange={v => setD(prev => ({
                ...prev, metric: v,
                title: titleTouched ? prev.title : suggestedTitle(v, prev.period),
              }))}
            >
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                {METRICS.map(m => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{metric?.help}</p>
          </div>
          <div className="flex gap-2">
            <div className="flex-1 space-y-1.5">
              <Label>Over what period</Label>
              <Select
                value={d.period}
                onValueChange={v => setD(prev => ({
                  ...prev, period: v,
                  title: titleTouched ? prev.title : suggestedTitle(prev.metric, v),
                }))}
              >
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PERIODS.map(p => <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="flex-1 space-y-1.5">
              <Label>How many to show</Label>
              <Input type="number" min={0} className="h-9" value={d.board_size}
                     placeholder="5"
                     onChange={e => set('board_size', Number(e.target.value))} />
              <p className={cn('text-xs', Number(d.board_size) === 0
                ? 'font-medium text-amber-600' : 'text-muted-foreground')}>
                {Number(d.board_size) === 0
                  ? 'Everyone will be listed — on a big team that fills the screen.'
                  : `${boardSizeLabel(d.board_size)} · type 0 to list everyone`}
              </p>
            </div>
          </div>
          <div className="lg:col-span-2">
            {/* The tick that was buried among the switches: it belongs next to
                the limit, because the two together are what a reader sees. */}
            <label className="flex cursor-pointer items-start gap-2 rounded-md border p-2.5 text-sm">
              <Checkbox className="mt-0.5" checked={d.show_my_rank}
                        onCheckedChange={v => set('show_my_rank', v === true)} />
              <span>
                Show the reader their own position
                <span className="block text-xs text-muted-foreground">
                  Pins their row underneath when they fall outside the visible run — so someone
                  ranked 21st of 120 still finds themselves.
                </span>
              </span>
            </label>
          </div>
          </Section>
          <Section step="2" title="Who is on it" hint="Who gets ranked. Separate from who can see it.">
          <div className="lg:col-span-2">
            <div className="space-y-1.5">
              <Label>Who is ranked</Label>
              <Select value={d.scope}
                      onValueChange={v => { set('scope', v as Draft['scope']); set('scope_ids', []); }}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="everyone">Everyone in the company</SelectItem>
                  <SelectItem value="territory">Only these territories</SelectItem>
                  <SelectItem value="distributor">Only these distributors' salespeople</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Who is ON the board, which is separate from who can see it. Everyone active is
                ranked, including people on nil.
              </p>
              {d.scope !== 'everyone' && (
                <ChoiceList
                  source={d.scope === 'territory' ? 'territory' : 'distributor'}
                  selected={d.scope_ids}
                  onToggle={id => set('scope_ids', d.scope_ids.includes(id)
                    ? d.scope_ids.filter(x => x !== id) : [...d.scope_ids, id])}
                />
              )}
            </div>
          </div>
          <div className="lg:col-span-2">
            <div className="space-y-2">
              <Label>Leave people off</Label>
              <RadioGroup
                value={excludeMode}
                onValueChange={v => {
                  const mode = v as 'none' | 'role' | 'user';
                  setPickedExcludeMode(mode);
                  // Switching kind clears the other, so nobody is excluded by a
                  // list that is no longer on screen.
                  if (mode !== 'role') set('exclude_profile_ids', []);
                  if (mode !== 'user') set('exclude_user_ids', []);
                }}
                className="gap-1.5"
              >
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <RadioGroupItem value="none" /> Nobody — rank everyone
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <RadioGroupItem value="role" /> By profile
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <RadioGroupItem value="user" /> Named people
                </label>
              </RadioGroup>

              {excludeMode === 'role' && (
                <>
                  <p className="text-xs text-muted-foreground">
                    Usually what you want — back office and admins do not compete.
                  </p>
                  <ChoiceList
                    source="role"
                    selected={d.exclude_profile_ids}
                    onToggle={id => set('exclude_profile_ids', d.exclude_profile_ids.includes(id)
                      ? d.exclude_profile_ids.filter(x => x !== id) : [...d.exclude_profile_ids, id])}
                  />
                </>
              )}

              {excludeMode === 'user' && (
                <ChoiceList
                  source="user"
                  selected={d.exclude_user_ids}
                  onToggle={id => set('exclude_user_ids', d.exclude_user_ids.includes(id)
                    ? d.exclude_user_ids.filter(x => x !== id) : [...d.exclude_user_ids, id])}
                />
              )}
            </div>
          </div>
          </Section>
          <Section step="3" title="Where it shows" hint="Which apps it reaches, how it appears, and who sees it.">
          <div className="space-y-1.5">
            <Label>Which apps</Label>
            <div className="flex flex-wrap gap-3 rounded-md border px-3 py-2">
              {PORTALS.map(pt => (
                <label key={pt.id} className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox checked={d.portals.includes(pt.id)}
                    onCheckedChange={v => set('portals',
                      v ? [...d.portals, pt.id] : d.portals.filter(x => x !== pt.id))} />
                  {pt.label}
                </label>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Where</Label>
            <Select value={d.placement} onValueChange={v => set('placement', v)}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="everywhere">Every screen</SelectItem>
                <SelectItem value="home">The home screen only</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>How it appears</Label>
            <Select value={d.display_mode} onValueChange={v => set('display_mode', v)}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="inline">A strip at the top</SelectItem>
                <SelectItem value="popup">A popup they must close</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              A popup interrupts, so keep it for a board worth stopping for.
            </p>
          </div>
          <div className="lg:col-span-2">
            <AudiencePicker
              portals={d.portals}
              audienceType={d.audience_type}
              audienceIds={d.audience_ids}
              onChange={(t, ids) => { set('audience_type', t); set('audience_ids', ids); }}
            />
          </div>
          </Section>
          <Section step="4" title="Button" hint="The one thing you want them to tap. Optional.">
          <div className="space-y-1.5">
            <Label>Button</Label>
            <div className="flex gap-2">
              <Input
                className="h-9 flex-1" value={d.cta_label} placeholder="See the board"
                /* Capped: a long label wraps in the footer and squeezes Got it
                   off the end of the row on a phone. */
                maxLength={CTA_MAX}
                onChange={e => set('cta_label', e.target.value.slice(0, CTA_MAX))}
              />
              <Select
                value={MODULE_LINKS.some(m => m.path === d.cta_link) ? d.cta_link : 'custom'}
                onValueChange={v => { if (v !== 'custom') set('cta_link', v); }}
              >
                <SelectTrigger className="h-9 w-[170px]"><SelectValue placeholder="Goes to" /></SelectTrigger>
                <SelectContent>
                  {MODULE_LINKS.map(m => (
                    <SelectItem key={m.path} value={m.path}>{m.label}</SelectItem>
                  ))}
                  <SelectItem value="custom">Somewhere else…</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Input className="h-9" value={d.cta_link} placeholder="/leaderboard"
                   onChange={e => set('cta_link', e.target.value)} />
            <p className="text-xs text-muted-foreground">
              Leave both empty for a board with no button. A path like /leaderboard opens
              inside the app. Label is capped at {CTA_MAX} characters
              {d.cta_label.length > 0 && ` — ${CTA_MAX - d.cta_label.length} left`}.
            </p>
          </div>
          </Section>
          <Section step="5" title="When it runs" hint="The dates it runs between, and how often it comes back.">
          <div className="lg:col-span-2">
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <Label className="text-xs">Shows from</Label>
                <Input type="datetime-local" className="h-9 text-xs"
                       value={d.starts_at} onChange={e => set('starts_at', e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Until</Label>
                <Input type="datetime-local" className="h-9 text-xs"
                       value={d.ends_at} onChange={e => set('ends_at', e.target.value)} />
              </div>
            </div>
            <p className="-mt-1 text-xs text-muted-foreground">
              Leave "from" empty to start now, and "until" empty to run until you switch it off.
              These are the dates the campaign runs between.
            </p>
          </div>
          <div className="lg:col-span-2">
            <SchedulePicker value={d.schedule} onChange={v => set('schedule', v)} />
          </div>
          <div className="lg:col-span-2">
            <div className="space-y-2 rounded-md border p-3">
              <label className="flex items-center justify-between text-sm">
                <span>Live</span>
                <Switch checked={d.is_active} onCheckedChange={v => set('is_active', v)} />
              </label>
              <div className="flex items-center justify-between text-sm">
                <span>Order</span>
                <Input type="number" className="h-8 w-20" value={d.priority}
                       onChange={e => set('priority', Number(e.target.value))} />
              </div>
            </div>
          </div>
          </Section>

          {problem && <p className="text-xs text-destructive">{problem}</p>}
        </div>

        {/* The board as it will appear, with today's real figures, and the
            design helper beside it -- both below the settings so a suggestion
            can be judged against the thing it changes. */}
        <div className="grid gap-5 border-t pt-5 lg:grid-cols-[1.15fr_1fr]">
        <div className="space-y-3">
          <p className="text-sm font-medium">
            Preview
            <span className="ml-2 font-normal text-xs text-muted-foreground">
              at phone width, which is where it is read
            </span>
          </p>
          {/* Boxed to a phone's width rather than stretched across the dialog:
              a board that looks balanced at 600px can be a wall of text on the
              375px screen a rep actually holds. */}
          <div className="mx-auto w-full max-w-[380px] overflow-hidden rounded-xl border shadow-sm">
            <div className={cn('bg-gradient-to-br px-4 pb-5 pt-4 text-center text-white',
                                themeClasses(d.theme))}>
              {d.show_logo && logoUrl && (
                <img src={logoUrl} alt=""
                     className="mx-auto mb-2 h-9 w-9 rounded-md bg-white/90 object-contain p-1" />
              )}
              <p className="flex items-center justify-center gap-2 text-base font-semibold">
                <Trophy size={17} className="text-[#F5C518]" />
                {d.title.trim() || 'Your title goes here'}
              </p>
              <p className="mt-0.5 text-xs text-white/75">
                {d.subtitle.trim() || `${metricLabel(d.metric)} · ${periodLabel(d.period)}`}
              </p>
              {d.show_date && (
                <p className="mt-0.5 text-[11px] text-white/70">
                  {new Date(d.starts_at || Date.now()).toLocaleDateString('en-IN',
                    { day: '2-digit', month: 'short', year: 'numeric' })}
                </p>
              )}
              {podium.length > 0 && Number(podium[0].value) > 0 && (
                <div className="mt-5 flex items-end justify-center gap-4">
                  {([2, 1, 3] as const).map(place => {
                    const r = podium.find(x => x.rank === place);
                    if (!r) return null;
                    const first = place === 1;
                    return (
                      <div key={place} className="flex flex-col items-center justify-end">
                        {first && <span className="mb-1 text-xl leading-none">👑</span>}
                        <Avatar className={cn('border-2', first ? 'h-14 w-14 border-[#F5C518]' : 'h-10 w-10 border-white/30')}>
                          <AvatarImage src={r.profile_picture_url ?? undefined} alt="" />
                          <AvatarFallback className="bg-white/10 text-xs text-white">
                            {r.full_name.split(' ').map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase()}
                          </AvatarFallback>
                        </Avatar>
                        <p className="mt-1.5 max-w-[80px] truncate text-center text-xs text-white">{r.full_name}</p>
                        <p className={cn('text-xs font-semibold', first ? 'text-[#F5C518]' : 'text-white/70')}>
                          {formatValue(d.metric, r.value)}
                        </p>
                        <div className={cn('mt-1.5 w-12 rounded-t bg-white/15',
                                           first ? 'h-9' : place === 2 ? 'h-6' : 'h-4')} />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="max-h-[220px] divide-y overflow-y-auto bg-background">
              {previewBusy && rows.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">Working out the ranking…</p>
              ) : listed.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  Nobody has a figure for this yet, so the board would be empty.
                </p>
              ) : listed.map(r => (
                <div key={r.user_id} className={cn('flex items-center gap-3 px-3 py-2', r.is_me && 'bg-primary/5')}>
                  <span className="w-5 shrink-0 text-xs font-medium text-muted-foreground">{r.rank}</span>
                  <Avatar className="h-7 w-7 shrink-0">
                    <AvatarImage src={r.profile_picture_url ?? undefined} alt="" />
                    <AvatarFallback className="text-[10px]">
                      {r.full_name.split(' ').map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">
                    {r.full_name}
                    {r.is_me && <span className="ml-1.5 text-[10px] font-semibold text-primary">YOU</span>}
                  </span>
                  <span className="shrink-0 text-xs font-semibold text-primary">
                    {formatValue(d.metric, r.value)}
                  </span>
                </div>
              ))}
            </div>

            {me && d.show_my_rank && (
              <p className="border-t bg-muted/20 py-2 text-center text-xs text-muted-foreground">
                You are {ordinal(me.rank)} of {me.total_people}
              </p>
            )}
          </div>

          {rows.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Real figures, worked out just now. {rows.length} active people are on this board.
            </p>
          )}

          {/* Everything that changes how the banner LOOKS sits with the
              preview: a switch several hundred pixels from the only thing
              that shows its effect may as well not be there. */}
          <div className="space-y-2 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-3 text-sm">
              <div className="flex min-w-0 items-center gap-2">
                {/* The actual logo, so there is no guessing which one it is. */}
                {logoUrl ? (
                  <img src={logoUrl} alt=""
                       className="h-8 w-8 shrink-0 rounded border bg-white object-contain p-0.5" />
                ) : (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded border bg-muted text-[10px] text-muted-foreground">
                    none
                  </div>
                )}
                <div className="min-w-0">
                  <p>Show the company logo</p>
                  <button
                    type="button"
                    onClick={() => window.open('/company-profile', '_blank', 'noopener')}
                    className="text-xs text-primary underline-offset-2 hover:underline"
                  >
                    {logoUrl ? 'Change it in the company profile' : 'Add one in the company profile'}
                  </button>
                </div>
              </div>
              <Switch checked={d.show_logo} onCheckedChange={v => set('show_logo', v)} />
            </div>
            <label className="flex cursor-pointer items-center justify-between text-sm">
              <span>Show the date</span>
              <Switch checked={d.show_date} onCheckedChange={v => set('show_date', v)} />
            </label>
          </div>

          <div className="space-y-1.5 pt-1">
            <Label>Colour</Label>
            <div className="flex flex-wrap gap-2">
              {BANNER_THEMES.map(t => (
                <button key={t.id} type="button" onClick={() => set('theme', t.id)}
                        aria-label={t.id}
                        className={cn('h-7 w-11 rounded-md bg-gradient-to-r ring-offset-background transition-all',
                          t.classes, d.theme === t.id && 'ring-2 ring-primary ring-offset-2')} />
              ))}
            </div>
          </div>
        </div>

        {/* The design helper, beside the preview rather than under it. */}
        <div className="space-y-2 self-start rounded-lg border bg-muted/20 p-3">
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <Sparkles size={14} className="text-violet-600" /> Ask AI for a design
            </p>
            <Textarea
              rows={2} value={brief} className="text-sm"
              placeholder="Anything to steer it — the occasion, the tone, who it is for. Optional."
              onChange={e => setBrief(e.target.value)}
            />
            <Button type="button" variant="outline" size="sm" className="gap-1.5"
                    onClick={askAi} disabled={aiBusy}>
              <Sparkles size={14} /> {aiBusy ? 'Thinking…' : 'Suggest wording and colour'}
            </Button>

            {ideas.length > 0 && (
              <div className="space-y-2 pt-1">
                {ideas.map((o, i) => (
                  <div key={i} className="rounded-md border bg-background p-2.5">
                    <p className="text-sm font-medium">{o.headline}</p>
                    <p className="text-xs text-muted-foreground">{o.detail}</p>
                    <Button
                      type="button" variant="ghost" size="sm" className="mt-1.5 h-7 text-xs"
                      onClick={() => {
                        // Applied into the form, not saved: every word stays editable.
                        set('title', o.headline);
                        set('subtitle', o.detail);
                        if (BANNER_THEMES.some(t => t.id === o.theme)) set('theme', o.theme);
                        toast.success('Applied — edit anything you like.');
                      }}
                    >
                      Use this
                    </Button>
                  </div>
                ))}
            <p className="text-xs text-muted-foreground">
              Suggestions only. Nothing is saved until you press the button below.
            </p>
          </div>
        )}
        </div>
        </div>
        </div>

        <div className="flex justify-end gap-2 border-t pt-3">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={saving || !!problem}>
            {saving ? 'Saving…' : d.id ? 'Save changes' : 'Create spotlight'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
