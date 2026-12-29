import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Info, Search, Trophy, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { BANNER_THEMES, themeClasses } from '@/components/notifications/AnnouncementBanners';
import { AudiencePicker, dimensionsFor } from './AudiencePicker';
import { MODULE_LINKS } from '@/lib/banners/moduleLinks';
import { useCompanyData } from '@/hooks/useCompanyData';
import { SchedulePicker, EMPTY_SCHEDULE, describeSchedule, type ScheduleValue } from './SchedulePicker';

/**
 * Writes one announcement banner, with the real thing on screen while you type.
 *
 * A banner is the only kind of notification whose wording and colour are the
 * product, so the preview is not a nicety — it is the only way to tell whether
 * the message fits before several hundred people see it.
 */

import type { AudienceType as Audience } from './AudiencePicker';

export interface BannerDraft {
  id?: string;
  title: string;
  body: string;
  cta_label: string;
  cta_link: string;
  theme: string;
  audience_type: Audience;
  audience_ids: string[];
  starts_at: string;
  ends_at: string;
  dismissible: boolean;
  priority: number;
  is_active: boolean;
  /** 'inline' strip, or 'popup' that must be closed. */
  display_mode: string;
  /** Which apps show it. At least one — the column refuses an empty array. */
  portals: string[];
  /** The company logo from the company profile, and the banner's own date. */
  show_logo: boolean;
  show_date: boolean;
  /** When it is up, inside the start/end window. */
  schedule: ScheduleValue;
  /** 'home' only, or 'everywhere'. */
  placement: string;
  /** 'static' text, or a live source that fills {name}/{points}/{count}. */
  source_kind: string;
  /** How far back a live source looks, and how many names it lists. */
  source_days: number;
  source_limit: number;
  /** Target achievers only: the percentage that counts as achieved. */
  source_min_percent: number;
}

/** The live sources a banner can be written from. */
/** One AI-drafted banner. Every field is a starting point, not a decision. */
export interface AiOption {
  headline: string;
  detail: string;
  ctaLabel: string | null;
  ctaLink: string | null;
  theme: string;
  displayMode: string;
  placement: string;
  why: string;
}

/** The apps a banner can be sent to. Matches the column's CHECK. */
export const PORTALS: Array<{ id: string; label: string }> = [
  { id: 'field_sales_app', label: 'Field sales app' },
  { id: 'distributor_portal', label: 'Distributor portal' },
  { id: 'customer_portal', label: 'Customer portal' },
];

/**
 * What every control on this form means, behind the (i) in the header.
 *
 * The form is short on purpose, so the explanations live here rather than as
 * help text under each field, where fifteen paragraphs would bury the form
 * they describe.
 */
const HELP: Array<{ heading: string; items: Array<[string, string]> }> = [
  { heading: 'The words', items: [
    ['Headline', 'The line people read first. Keep it under about six words so it does not wrap on a phone.'],
    ['Detail', 'One sentence under the headline saying what it means for the reader. Optional.'],
    ['{name} {points} {count}', 'Placeholders. If "What it says" is a live source, these are swapped for real values each time someone opens the app, so the banner never goes stale. With "Just the text I typed" they are printed literally — do not use them there.'],
    ['Button / Goes to', 'Optional. A path like /leaderboard opens inside the app; a full https link opens a new tab. Leave both empty for a banner with no button.'],
    ['Colour', 'Six fixed themes. Amber and rose pull the eye; slate is the quiet one.'],
  ] },
  { heading: 'Where the words come from', items: [
    ['Just the text I typed', 'Static. It shows exactly what you wrote, until you switch it off.'],
    ['Whoever is topping the leaderboard', 'Fills {name} and {points} from gamification points earned inside the look-back window.'],
    ['Newly launched schemes', 'Fills {count} and {name} from schemes that are active and in date.'],
    ['Who hit their target', 'Fills {count} and {name} from people whose achievement reached the percentage you set.'],
    ['Hidden when empty', 'Any live source hides the whole banner when there is nothing to report — no leader, no schemes, nobody at target. Only a static banner is guaranteed to appear.'],
  ] },
  { heading: 'The numbers', items: [
    ['Look back (days)', 'How far back the live source counts. 30 is a month of points; 7 makes it a weekly race.'],
    ['Name at most', 'How many people or schemes get named before the list is cut.'],
    ['Counts as achieved at (%)', 'The line between "hit their target" and not. 100 is the real target; lower it to celebrate people who are close.'],
  ] },
  { heading: 'Who, where and when', items: [
    ['How it appears', 'A strip at the top sits above the page. A popup must be closed before carrying on — use it for something people would regret missing.'],
    ['Where', 'Every screen, or the home screen only.'],
    ['Which apps', 'The field sales app, the distributor portal, the customer portal. A banner only shows in the apps you tick, and at least one is required.'],
    ['Who sees it', 'Everyone, or only chosen profiles or named people.'],
    ['Shows from / Until', 'The dates the whole campaign runs between. Leave "from" empty to start now, and "until" empty to run until you switch it off. A finished banner stops showing but is kept.'],
    ['How often it shows', 'Inside those dates: continuously, every day between two times, certain weekdays, or certain dates of the month. Times are India Standard Time, and a window ending before it starts runs through midnight.'],
    ['People can dismiss it', 'On, a reader can close it and it stays closed for them alone. Off, it cannot be got rid of — use sparingly.'],
    ['Live', 'The on/off switch. Switched-off banners are kept, not deleted, and are hidden behind "Show switched off" in the list.'],
    ['Order', 'Higher numbers come first when more than one banner is live at once.'],
  ] },
];

export const BANNER_SOURCES: Array<{ id: string; label: string; help: string }> = [
  { id: 'static', label: 'Just the text I typed',
    help: 'The headline and detail appear exactly as written.' },
  { id: 'top_performer', label: 'Whoever is topping the leaderboard',
    help: 'Use {name} for the person and {points} for their score.' },
  { id: 'new_schemes', label: 'Schemes running right now',
    help: 'Use {count} for how many and {name} for their names.' },
  { id: 'target_achievers', label: 'People who hit their target',
    help: 'Use {count} for how many and {name} for their names.' },
];

const EMPTY: BannerDraft = {
  title: '', body: '', cta_label: '', cta_link: '', theme: 'indigo',
  audience_type: 'all', audience_ids: [],
  starts_at: '', ends_at: '', dismissible: true, priority: 0, is_active: true,
  display_mode: 'inline', placement: 'everywhere', source_kind: 'static',
  portals: ['field_sales_app'],
  show_logo: true, show_date: false,
  schedule: EMPTY_SCHEDULE,
  source_days: 30, source_limit: 3, source_min_percent: 100,
};

/** <input type="datetime-local"> wants local wall-clock with no zone. */
const toLocalInput = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function BannerBuilder({
  open, onOpenChange, editing, actorUserId,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  editing?: any | null;
  actorUserId: string;
}) {
  const qc = useQueryClient();
  const [d, setD] = useState<BannerDraft>(EMPTY);

  /* AI drafting. The suggestions are plain values that get written into the
     same draft state the form edits, so a suggestion is indistinguishable from
     something typed by hand once applied. */
  const [brief, setBrief] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<AiOption[]>([]);

  const askAI = async () => {
    if (!brief.trim() || aiBusy) return;
    setAiBusy(true); setAiError(null); setSuggestions([]);
    try {
      /* Live context so a dynamic banner's copy names the real thing rather
         than a placeholder the writer has to guess at. */
      const context: Record<string, unknown> = {};
      if (d.source_kind === 'top_performer') {
        const { data } = await supabase.rpc('banner_top_performer' as any, { p_days: 30 });
        const top = (data as any[])?.[0];
        if (top?.name) context.topPerformer = `${top.name} (${top.points} points)`;
      } else if (d.source_kind === 'new_schemes') {
        const { data } = await supabase
          .from('product_schemes').select('name').eq('is_active', true).limit(5);
        context.schemeNames = ((data as any[]) ?? []).map((x) => x.name).filter(Boolean);
      }

      const { data: res, error } = await supabase.functions.invoke('ai-banner-design', {
        body: { brief: brief.trim(), sourceKind: d.source_kind, context },
      });
      if (error) throw error;
      const opts = ((res as any)?.options ?? []) as AiOption[];
      if (opts.length === 0) throw new Error('No suggestion came back. Try rewording the brief.');
      setSuggestions(opts);
    } catch (e: any) {
      setAiError(e?.message ?? 'Could not reach the AI service.');
    } finally {
      setAiBusy(false);
    }
  };

  /** Writes a suggestion into the form. Every field stays editable after. */
  const applySuggestion = (o: AiOption) => {
    setD((prev) => ({
      ...prev,
      title: o.headline,
      body: o.detail,
      cta_label: o.ctaLabel ?? '',
      cta_link: o.ctaLink ?? '',
      theme: o.theme,
      display_mode: o.displayMode,
      placement: o.placement,
    }));
    toast.success('Applied — edit anything you like before saving');
  };
  const [search, setSearch] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  // The logo comes from the company profile; show which one, and the way there.
  const { company, headerLogo } = useCompanyData();
  const bannerLogoUrl = headerLogo ?? company?.logo_url ?? null;
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setD(editing
      ? {
          id: editing.id,
          title: editing.title ?? '',
          body: editing.body ?? '',
          cta_label: editing.cta_label ?? '',
          cta_link: editing.cta_link ?? '',
          theme: editing.theme ?? 'indigo',
          audience_type: (editing.audience_type ?? 'all') as Audience,
          display_mode: (editing as any).display_mode ?? 'inline',
          portals: (editing as any).portals?.length
            ? (editing as any).portals : ['field_sales_app'],
          show_logo: (editing as any).show_logo !== false,
          show_date: (editing as any).show_date === true,
          schedule: {
            recurrence: (editing as any).recurrence ?? 'always',
            days_of_week: (editing as any).days_of_week ?? [],
            days_of_month: (editing as any).days_of_month ?? [],
            // time columns come back as HH:MM:SS; the input wants HH:MM.
            time_from: ((editing as any).time_from ?? '').slice(0, 5),
            time_to: ((editing as any).time_to ?? '').slice(0, 5),
            daily_times: ((editing as any).daily_times ?? []).map((t: string) => String(t).slice(0, 5)),
            slot_minutes: Number((editing as any).slot_minutes ?? 90),
          },
          placement: (editing as any).placement ?? 'everywhere',
          source_kind: (editing as any).source_kind ?? 'static',
          source_days: Number((editing as any).source_config?.days ?? 30),
          source_limit: Number((editing as any).source_config?.limit ?? 3),
          source_min_percent: Number((editing as any).source_config?.min_percent ?? 100),
          audience_ids: editing.audience_ids ?? [],
          starts_at: toLocalInput(editing.starts_at),
          ends_at: toLocalInput(editing.ends_at),
          dismissible: editing.dismissible ?? true,
          priority: editing.priority ?? 0,
          is_active: editing.is_active ?? true,
        }
      : EMPTY);
  }, [open, editing]);

  const set = <K extends keyof BannerDraft>(k: K, v: BannerDraft[K]) => setD(p => ({ ...p, [k]: v }));

  const { data: roles = [] } = useQuery({
    queryKey: ['banner-roles'],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase.from('security_profiles').select('id, name').order('name');
      if (error) throw error;
      return data || [];
    },
  });

  const { data: people = [] } = useQuery({
    queryKey: ['banner-people'],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, full_name, username, user_status, is_active')
        .order('full_name');
      if (error) throw error;
      return (data || []).filter((p: any) => p.user_status === 'active' && p.is_active !== false);
    },
  });

  const targets = (d.audience_type === 'role' ? roles : people) as any[];
  const filteredTargets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return targets;
    return targets.filter(t => `${t.name || t.full_name || t.username || ''}`.toLowerCase().includes(q));
  }, [targets, search]);

  /* Ticking a different app can leave the chosen dimension meaningless --
     "named shops" aimed at the field sales app reaches nobody. Say so rather
     than saving something that silently shows to no one. */
  const stranded = d.audience_type !== 'all'
    && !dimensionsFor(d.portals).some(x => x.id === d.audience_type);

  const problem =
    !d.title.trim() ? 'Give the banner a title.'
      : d.portals.length === 0 ? 'Pick at least one app to show it in.'
      : d.schedule.recurrence === 'weekly' && d.schedule.days_of_week.length === 0
        ? 'Pick at least one day of the week, or it will never appear.'
      : d.schedule.recurrence === 'monthly' && d.schedule.days_of_month.length === 0
        ? 'Pick at least one date of the month, or it will never appear.'
      : d.schedule.daily_times.length > 0 && d.schedule.daily_times.some(t => !t)
        ? 'Fill in every time, or reduce how many times a day.'
      : stranded ? 'That audience does not reach any of the apps you ticked.'
        : d.audience_type !== 'all' && d.audience_ids.length === 0 ? 'Pick who should see it.'
        : d.cta_label.trim() && !d.cta_link.trim() ? 'The button needs somewhere to go.'
          : d.starts_at && d.ends_at && new Date(d.ends_at) <= new Date(d.starts_at)
            ? 'It cannot stop before it starts.'
            : null;

  const save = async () => {
    if (problem) { toast.error(problem); return; }
    setSaving(true);
    try {
      const payload = {
        title: d.title.trim(),
        body: d.body.trim() || null,
        cta_label: d.cta_label.trim() || null,
        cta_link: d.cta_link.trim() || null,
        theme: d.theme,
        audience_type: d.audience_type,
        audience_ids: d.audience_type === 'all' ? [] : d.audience_ids,
        starts_at: d.starts_at ? new Date(d.starts_at).toISOString() : new Date().toISOString(),
        ends_at: d.ends_at ? new Date(d.ends_at).toISOString() : null,
        dismissible: d.dismissible,
        priority: Number(d.priority) || 0,
        is_active: d.is_active,
        display_mode: d.display_mode,
        // Was never sent before, so every banner silently took the default and
        // could only ever reach the field sales app.
        portals: d.portals.length ? d.portals : ['field_sales_app'],
        show_logo: d.show_logo,
        show_date: d.show_date,
        recurrence: d.schedule.recurrence,
        days_of_week: d.schedule.recurrence === 'weekly' ? d.schedule.days_of_week : [],
        days_of_month: d.schedule.recurrence === 'monthly' ? d.schedule.days_of_month : [],
        time_from: d.schedule.recurrence === 'always' ? null : (d.schedule.time_from || null),
        time_to: d.schedule.recurrence === 'always' ? null : (d.schedule.time_to || null),
        // Set times win over the window, so only one of the two is stored.
        daily_times: d.schedule.recurrence === 'always'
          ? [] : d.schedule.daily_times.filter(Boolean),
        slot_minutes: Number(d.schedule.slot_minutes) || 90,
        placement: d.placement,
        source_kind: d.source_kind,
        // Only the keys the chosen source reads, so the row says what it uses.
        source_config: d.source_kind === 'static' ? {}
          : d.source_kind === 'top_performer' ? { days: Number(d.source_days) || 30 }
          : d.source_kind === 'new_schemes' ? { limit: Number(d.source_limit) || 3 }
          : { days: Number(d.source_days) || 45, limit: Number(d.source_limit) || 5,
              min_percent: Number(d.source_min_percent) || 100 },
      };
      const { error } = d.id
        ? await supabase.from('notification_banners').update(payload).eq('id', d.id)
        : await supabase.from('notification_banners').insert({ ...payload, created_by: actorUserId });
      if (error) throw error;
      toast.success(d.id ? 'Banner updated' : 'Banner created');
      qc.invalidateQueries({ queryKey: ['announcement-banners'] });
      qc.invalidateQueries({ queryKey: ['live-announcement-banners'] });
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e.message || 'Could not save the banner');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] w-[96vw] max-w-7xl overflow-y-auto">
        <DialogHeader>
          {/* The (i) sits beside the title, not floated right: the dialog
              renders its own close button at top-right, and a second button
              there would be hidden underneath it. */}
          <div className="flex items-center gap-1.5">
            <DialogTitle>{d.id ? 'Edit banner' : 'New banner'}</DialogTitle>
            <Button
              type="button" variant="ghost" size="icon"
              className="h-6 w-6 shrink-0 text-muted-foreground hover:text-foreground"
              aria-label={helpOpen ? 'Hide what each option does' : 'What does each option do?'}
              aria-expanded={helpOpen}
              onClick={() => setHelpOpen(o => !o)}
            >
              <Info size={15} />
            </Button>
          </div>
          <DialogDescription>
            A board pinned to the top of the app for as long as you want it there.
          </DialogDescription>
        </DialogHeader>

        {helpOpen && (
          <div className="rounded-lg border bg-muted/30 p-4">
            <p className="mb-3 text-sm font-medium">What each option does</p>
            <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
              {HELP.map(section => (
                <div key={section.heading} className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {section.heading}
                  </p>
                  <dl className="space-y-1.5">
                    {section.items.map(([term, says]) => (
                      <div key={term}>
                        <dt className="text-xs font-medium">{term}</dt>
                        <dd className="text-xs leading-relaxed text-muted-foreground">{says}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Preview.
            The markup is the live banner component's own, so this is what
            people get rather than an approximation drawn twice. It also
            reflects HOW it appears: a strip sits at the top of a page, a popup
            sits over a dimmed one, which is the part that is hard to picture
            from a dropdown. */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <Label className="text-xs">Preview</Label>
            <span className="text-[11px] text-muted-foreground">
              {d.display_mode === 'popup'
                ? `A popup on ${d.placement === 'home' ? 'the home screen' : 'any screen'}`
                : `A strip on ${d.placement === 'home' ? 'the home screen' : 'every screen'}`}
            </span>
          </div>

          <div className="overflow-hidden rounded-xl border bg-muted/40">
            {/* A stand-in app chrome so the banner is seen in place. */}
            <div className="flex items-center gap-1.5 border-b bg-background/80 px-3 py-1.5">
              <span className="h-2 w-2 rounded-full bg-muted-foreground/30" />
              <span className="h-2 w-2 rounded-full bg-muted-foreground/30" />
              <span className="h-2 w-2 rounded-full bg-muted-foreground/30" />
              <span className="ml-1.5 text-[10px] text-muted-foreground">
                {d.placement === 'home' ? 'Home' : 'Any screen'}
              </span>
            </div>

            <div className={cn('relative p-3',
              d.display_mode === 'popup' && 'grid place-items-center py-6')}>
              {/* The page underneath, so a popup reads as an interruption. */}
              {d.display_mode === 'popup' && (
                <div aria-hidden className="absolute inset-0 p-3 opacity-25">
                  <div className="h-2.5 w-1/3 rounded bg-muted-foreground/40" />
                  <div className="mt-2 h-2 w-3/4 rounded bg-muted-foreground/30" />
                  <div className="mt-1.5 h-2 w-2/3 rounded bg-muted-foreground/30" />
                  <div className="mt-3 h-10 w-full rounded bg-muted-foreground/20" />
                </div>
              )}

              <div className={cn(
                'relative bg-gradient-to-r text-white shadow-sm',
                themeClasses(d.theme),
                d.display_mode === 'popup'
                  ? 'w-full max-w-[280px] rounded-2xl p-4 shadow-xl'
                  : 'rounded-xl p-3.5',
              )}>
                {/* The preview is a separate copy of the banner's markup, so
                    it has to be told about the logo and the date too -- the
                    spotlight's preview silently omitted both for a day. */}
                {d.show_logo && bannerLogoUrl && (
                  <img src={bannerLogoUrl} alt=""
                       className="mb-2 h-8 w-8 rounded bg-white/90 object-contain p-0.5" />
                )}
                <p className={cn('font-semibold leading-snug',
                  d.display_mode === 'popup' ? 'text-[16px]' : 'text-[15px]')}>
                  {d.title.trim() || 'Your headline goes here'}
                </p>
                {d.show_date && (
                  <p className="mt-0.5 text-[11px] text-white/70">
                    {new Date(d.starts_at || Date.now()).toLocaleDateString('en-IN',
                      { day: '2-digit', month: 'short', year: 'numeric' })}
                  </p>
                )}
                {(d.body.trim() || !d.title.trim()) && (
                  <p className="mt-0.5 text-[12.5px] leading-snug text-white/85">
                    {d.body.trim() || 'And a line of detail underneath it.'}
                  </p>
                )}
                {d.cta_label.trim() && (
                  <span className="mt-2.5 inline-block rounded-md bg-white/95 px-2.5 py-1 text-[12px] font-medium text-slate-900">
                    {d.cta_label.trim()}
                  </span>
                )}
                {d.dismissible && (
                  <span className="absolute right-2.5 top-2.5 text-[13px] leading-none text-white/70">
                    ×
                  </span>
                )}
              </div>
            </div>
          </div>

          {d.source_kind !== 'static' && (
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              {'{name}'}, {'{points}'} and {'{count}'} are filled in when someone reads it,
              so the preview still shows them as written.
            </p>
          )}
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="bn-title">Headline</Label>
              <Input id="bn-title" value={d.title} maxLength={80}
                     onChange={e => set('title', e.target.value)}
                     placeholder="Festive scheme is live" />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="bn-body">Detail</Label>
              <Textarea id="bn-body" rows={2} value={d.body} maxLength={180}
                        onChange={e => set('body', e.target.value)}
                        placeholder="10% extra margin on every case until 30 November." />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="bn-cta">Button</Label>
                <Input
                  id="bn-cta" value={d.cta_label} placeholder="See schemes"
                  /* 15, not 24: a longer label wraps in the banner's footer
                     and squeezes the close button off the row on a phone. */
                  maxLength={15}
                  onChange={e => set('cta_label', e.target.value.slice(0, 15))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bn-link">Goes to</Label>
                <Input id="bn-link" value={d.cta_link}
                       onChange={e => set('cta_link', e.target.value)} placeholder="/schemes" />
              </div>
            </div>
            {/* The destinations a banner actually points at, so the path does
                not have to be remembered and typed. */}
            <div className="flex flex-wrap gap-1.5">
              {MODULE_LINKS.map(m => (
                <button
                  key={m.path} type="button" title={m.hint}
                  onClick={() => set('cta_link', m.path as never)}
                  className={cn(
                    'rounded-full border px-2.5 py-1 text-[11px] transition-colors',
                    d.cta_link === m.path
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:text-foreground',
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="-mt-1 text-[11px] text-muted-foreground">
              A path like <code>/schemes</code> opens inside the app; a full https link opens a new tab.
              Leave both empty for a banner with no button.
            </p>

            <div className="space-y-1.5">
              <Label>Colour</Label>
              <div className="flex flex-wrap gap-1.5">
                {BANNER_THEMES.map(t => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => set('theme', t.id)}
                    aria-pressed={d.theme === t.id}
                    title={t.label}
                    className={cn(
                      'h-7 w-11 rounded-md bg-gradient-to-r ring-offset-background transition-all',
                      t.classes,
                      d.theme === t.id && 'ring-2 ring-primary ring-offset-2',
                    )}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-3">
            {/* Where the words come from, before who sees them: a banner
                written from a live source reads differently. */}
            <div className="space-y-1.5">
              <Label>What it says</Label>
              <Select value={d.source_kind} onValueChange={v => set('source_kind', v)}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {BANNER_SOURCES.map(src => (
                    <SelectItem key={src.id} value={src.id}>{src.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {BANNER_SOURCES.find(x => x.id === d.source_kind)?.help}
                {d.source_kind !== 'static' &&
                  ' It is hidden automatically when there is nothing to report.'}
              </p>
            </div>

            {d.source_kind !== 'static' && (
              <div className="flex gap-2">
                {d.source_kind !== 'new_schemes' && (
                  <div className="space-y-1.5 flex-1">
                    <Label className="text-xs">Look back (days)</Label>
                    <Input type="number" min={1} className="h-9" value={d.source_days}
                           onChange={e => set('source_days', Number(e.target.value))} />
                  </div>
                )}
                {d.source_kind !== 'top_performer' && (
                  <div className="space-y-1.5 flex-1">
                    <Label className="text-xs">Name at most</Label>
                    <Input type="number" min={1} className="h-9" value={d.source_limit}
                           onChange={e => set('source_limit', Number(e.target.value))} />
                  </div>
                )}
                {d.source_kind === 'target_achievers' && (
                  <div className="space-y-1.5 flex-1">
                    <Label className="text-xs">Counts as achieved at (%)</Label>
                    <Input type="number" min={1} max={999} className="h-9" value={d.source_min_percent}
                           onChange={e => set('source_min_percent', Number(e.target.value))} />
                  </div>
                )}
              </div>
            )}

            <div className="flex gap-2">
              <div className="space-y-1.5 flex-1">
                <Label>How it appears</Label>
                <Select value={d.display_mode} onValueChange={v => set('display_mode', v)}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="inline">A strip at the top</SelectItem>
                    <SelectItem value="popup">A popup they must close</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5 flex-1">
                <Label>Where</Label>
                <Select value={d.placement} onValueChange={v => set('placement', v)}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="home">Home screen only</SelectItem>
                    <SelectItem value="everywhere">Every screen</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {d.display_mode === 'popup' && (
              <p className="text-xs text-muted-foreground">
                Only one popup shows at a time — the highest Order wins. Closing it counts as
                dismissing it, so it will not come back.
              </p>
            )}

            <div className="space-y-1.5">
              <Label>Which apps</Label>
              <div className="flex flex-wrap gap-3 rounded-md border px-3 py-2">
                {PORTALS.map(pt => (
                  <label key={pt.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox
                      checked={d.portals.includes(pt.id)}
                      onCheckedChange={v => set('portals',
                        (v ? [...d.portals, pt.id] : d.portals.filter(x => x !== pt.id)) as never)}
                    />
                    {pt.label}
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                A banner only shows in the apps you tick here.
              </p>
            </div>

            <AudiencePicker
              portals={d.portals}
              audienceType={d.audience_type}
              audienceIds={d.audience_ids}
              onChange={(t, ids) => { set('audience_type', t); set('audience_ids', ids as never); }}
            />

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="bn-from" className="text-[12px]">Shows from</Label>
                <Input id="bn-from" type="datetime-local" className="h-9 text-[12px]"
                       value={d.starts_at} onChange={e => set('starts_at', e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bn-to" className="text-[12px]">Until</Label>
                <Input id="bn-to" type="datetime-local" className="h-9 text-[12px]"
                       value={d.ends_at} onChange={e => set('ends_at', e.target.value)} />
              </div>
            </div>
            <p className="-mt-1 text-[11px] text-muted-foreground">
              Leave "from" empty to start now, and "until" empty to run until you switch it off.
              These are the dates the campaign runs between.
            </p>

            <SchedulePicker
              value={d.schedule}
              onChange={v => set('schedule', v as never)}
            />

            <div className="space-y-2 rounded-lg border p-3">
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2 text-[13px]">
                  {bannerLogoUrl ? (
                    <img src={bannerLogoUrl} alt=""
                         className="h-8 w-8 shrink-0 rounded border bg-white object-contain p-0.5" />
                  ) : (
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded border bg-muted text-[10px] text-muted-foreground">
                      none
                    </span>
                  )}
                  <span className="min-w-0">
                    Show the company logo
                    <button
                      type="button"
                      onClick={e => { e.preventDefault(); window.open('/company-profile', '_blank', 'noopener'); }}
                      className="block text-[11px] text-primary underline-offset-2 hover:underline"
                    >
                      {bannerLogoUrl ? 'Change it in the company profile' : 'Add one in the company profile'}
                    </button>
                  </span>
                </span>
                <Switch checked={d.show_logo} onCheckedChange={v => set('show_logo', v as never)} />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <span className="text-[13px]">Show the date</span>
                <Switch checked={d.show_date} onCheckedChange={v => set('show_date', v as never)} />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <span className="text-[13px]">People can dismiss it</span>
                <Switch checked={d.dismissible} onCheckedChange={v => set('dismissible', v)} />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <span className="text-[13px]">Live</span>
                <Switch checked={d.is_active} onCheckedChange={v => set('is_active', v)} />
              </label>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="bn-pri" className="text-[13px] font-normal">Order</Label>
                <Input id="bn-pri" type="number" className="h-8 w-20 text-[12px]"
                       value={d.priority} onChange={e => set('priority', Number(e.target.value))} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                When several are live they take turns; the higher number goes first.
              </p>
            </div>
          </div>
        </div>

        {/* Ask for a draft, then edit it. Everything it returns lands in the
            fields below as ordinary values — nothing is locked. */}
        <div className="rounded-xl border border-dashed border-primary/40 bg-primary/[0.03] p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-primary" />
            <span className="text-sm font-medium">Let AI draft it</span>
            <span className="text-xs text-muted-foreground">
              Say what it is about; you can edit every word afterwards.
            </span>
          </div>
          <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
            <Input
              placeholder="e.g. festive scheme, 10% extra margin, ends 30 November"
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); askAI(); } }}
            />
            <Button type="button" variant="secondary" onClick={askAI}
              disabled={aiBusy || !brief.trim()} className="shrink-0">
              {aiBusy ? 'Thinking…' : 'Suggest 3 options'}
            </Button>
          </div>

          {aiError && <p className="mt-2 text-xs text-destructive">{aiError}</p>}

          {suggestions.length > 0 && (
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              {suggestions.map((o, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => applySuggestion(o)}
                  className="rounded-lg border bg-background p-2.5 text-left transition-colors hover:border-primary hover:bg-muted/50"
                >
                  <span className={cn('mb-1.5 block h-1.5 w-full rounded-full bg-gradient-to-r',
                    themeClasses(o.theme))} />
                  <p className="text-[12.5px] font-semibold leading-snug">{o.headline}</p>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground line-clamp-2">
                    {o.detail}
                  </p>
                  {o.why && (
                    <p className="mt-1.5 text-[10.5px] italic text-muted-foreground">{o.why}</p>
                  )}
                  <span className="mt-1.5 inline-block text-[10.5px] font-medium text-primary">
                    Use this →
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <p className="flex-1 text-[11.5px] text-muted-foreground">
            <Trophy size={11} className="mr-1 inline" />
            Leaderboard podiums are built on their own and are not configured here.
          </p>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={saving}>
            {saving ? 'Saving…' : d.id ? 'Save banner' : 'Create banner'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
