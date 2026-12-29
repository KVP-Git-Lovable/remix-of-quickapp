import { useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Sparkles } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

/**
 * When a banner is up, as opposed to which dates it exists between.
 *
 * Shared by the announcement builder and the spotlight builder. The start and
 * end dates bound the whole campaign; this says which days and hours inside
 * that it actually shows -- every morning, Mondays only, the 1st of the month.
 * Before this the only way to get a daily banner was to switch it on and off
 * by hand.
 */

export type Recurrence = 'always' | 'daily' | 'weekly' | 'monthly';

export interface ScheduleValue {
  recurrence: Recurrence;
  days_of_week: number[];
  days_of_month: number[];
  time_from: string;
  time_to: string;
  /** Set moments it appears. Empty means use the from/to window instead. */
  daily_times: string[];
  /** How long each appearance lasts. */
  slot_minutes: number;
}

export const EMPTY_SCHEDULE: ScheduleValue = {
  recurrence: 'always', days_of_week: [], days_of_month: [], time_from: '', time_to: '',
  daily_times: [], slot_minutes: 90,
};

const RECURRENCES: Array<{ id: Recurrence; label: string; help: string }> = [
  { id: 'always', label: 'Continuously', help: 'Up the whole time, between the dates below.' },
  { id: 'daily', label: 'Every day', help: 'Up every day, during the hours you set.' },
  { id: 'weekly', label: 'Certain days of the week', help: 'Only on the days you tick.' },
  { id: 'monthly', label: 'Certain dates of the month', help: 'Only on the dates you tick.' },
];

/* How long one showing stays up. "Until they close it" is the rest of the
   day: there is no such thing as forever here, because the next day's showing
   has to be able to start. */
const SLOT_LENGTHS: Array<{ minutes: number; label: string }> = [
  { minutes: 30, label: '30 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 120, label: '2 hours' },
  { minutes: 240, label: '4 hours' },
  { minutes: 480, label: '8 hours' },
  { minutes: 720, label: '12 hours' },
  { minutes: 1440, label: 'Until they close it' },
];

export const slotLengthLabel = (m: number) =>
  SLOT_LENGTHS.find(o => o.minutes === m)?.label ?? `${m} minutes`;

// ISO day numbers: Monday is 1, which is what extract(isodow) returns.
const DAYS = [
  { n: 1, label: 'Mon' }, { n: 2, label: 'Tue' }, { n: 3, label: 'Wed' },
  { n: 4, label: 'Thu' }, { n: 5, label: 'Fri' }, { n: 6, label: 'Sat' }, { n: 7, label: 'Sun' },
];

/** Plain English for what was configured, so nobody has to picture it. */
export function describeSchedule(v: ScheduleValue): string {
  if (v.recurrence !== 'always' && v.daily_times.length > 0) {
    const times = [...v.daily_times].filter(Boolean).sort();
    const when =
      v.recurrence === 'weekly'
        ? (v.days_of_week.length === 0
            ? 'Pick at least one day, or it will never appear.'
            : DAYS.filter(d => v.days_of_week.includes(d.n)).map(d => d.label).join(', '))
        : v.recurrence === 'monthly'
          ? (v.days_of_month.length === 0
              ? 'Pick at least one date, or it will never appear.'
              : `day ${[...v.days_of_month].sort((a, b) => a - b).join(', ')} of each month`)
          : 'Every day';
    if (when.endsWith('never appear.')) return when;
    if (times.length === 0) return 'Pick the times it should appear.';
    const lasts = v.slot_minutes === 1440
      ? 'each one up until they close it'
      : `each showing for ${slotLengthLabel(v.slot_minutes).toLowerCase()}`;
    return `${when}, ${times.length} time${times.length === 1 ? '' : 's'} a day `
      + `(${times.join(', ')}), ${lasts}.`;
  }

  const hours =
    v.time_from && v.time_to
      ? (v.time_from > v.time_to
          // A window ending before it starts runs through midnight.
          ? `${v.time_from} until ${v.time_to} the next morning`
          : `${v.time_from} to ${v.time_to}`)
      : v.time_from ? `from ${v.time_from} onwards`
      : v.time_to ? `until ${v.time_to}`
      : 'all day';

  if (v.recurrence === 'always') return 'Up continuously between the dates below.';
  if (v.recurrence === 'daily') return `Every day, ${hours}.`;
  if (v.recurrence === 'weekly') {
    const names = DAYS.filter(d => v.days_of_week.includes(d.n)).map(d => d.label);
    return names.length === 0
      ? 'Pick at least one day, or it will never appear.'
      : `${names.join(', ')}, ${hours}.`;
  }
  const dates = [...v.days_of_month].sort((a, b) => a - b);
  return dates.length === 0
    ? 'Pick at least one date, or it will never appear.'
    : `Day ${dates.join(', ')} of each month, ${hours}.`;
}

export function SchedulePicker({
  value, onChange,
}: {
  value: ScheduleValue;
  onChange: (v: ScheduleValue) => void;
}) {
  const set = <K extends keyof ScheduleValue>(k: K, v: ScheduleValue[K]) =>
    onChange({ ...value, [k]: v });

  const [busy, setBusy] = useState(false);
  const [hints, setHints] = useState<string[]>([]);

  /* Suggested times come from what the team actually does, not from a guess:
     the quietest working hours by order volume. In practice that lands on
     early morning before the round and the evening coming back from it, which
     is where a rep has a moment to read something. */
  const suggest = async () => {
    setBusy(true);
    setHints([]);
    try {
      const { data, error } = await supabase.rpc('banner_suggest_times' as any, {
        p_count: value.daily_times.length || 2,
      });
      if (error) throw error;
      const rows = (data as any[]) ?? [];
      if (rows.length === 0) {
        toast.error('Not enough order history yet to suggest times.');
        return;
      }
      onChange({ ...value, daily_times: rows.map(r => String(r.at_time).slice(0, 5)) });
      setHints(rows.map(r => `${String(r.at_time).slice(0, 5)} — ${r.why}`));
      if (rows.length < value.daily_times.length) {
        toast.message(`Only ${rows.length} quiet period${rows.length === 1 ? '' : 's'} found.`);
      }
    } catch (e: any) {
      toast.error(e.message ?? 'Could not work out the quiet hours');
    } finally {
      setBusy(false);
    }
  };

  const toggleDay = (n: number) =>
    set('days_of_week', value.days_of_week.includes(n)
      ? value.days_of_week.filter(x => x !== n)
      : [...value.days_of_week, n]);

  const toggleDate = (n: number) =>
    set('days_of_month', value.days_of_month.includes(n)
      ? value.days_of_month.filter(x => x !== n)
      : [...value.days_of_month, n]);

  const current = RECURRENCES.find(r => r.id === value.recurrence);

  return (
    <div className="space-y-2">
      <Label>How often it shows</Label>
      <Select
        value={value.recurrence}
        // Switching away from a pattern clears the picks it used, so a weekly
        // banner cannot keep stale days once it is daily.
        onValueChange={v => onChange({
          ...value,
          recurrence: v as Recurrence,
          days_of_week: v === 'weekly' ? value.days_of_week : [],
          days_of_month: v === 'monthly' ? value.days_of_month : [],
        })}
      >
        <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
        <SelectContent>
          {RECURRENCES.map(r => <SelectItem key={r.id} value={r.id}>{r.label}</SelectItem>)}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{current?.help}</p>

      {value.recurrence === 'weekly' && (
        <div className="flex flex-wrap gap-1.5">
          {DAYS.map(d => (
            <button
              key={d.n} type="button" onClick={() => toggleDay(d.n)}
              aria-pressed={value.days_of_week.includes(d.n)}
              className={cn(
                'rounded-full border px-2.5 py-1 text-xs transition-colors',
                value.days_of_week.includes(d.n)
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'bg-background text-muted-foreground hover:text-foreground',
              )}
            >
              {d.label}
            </button>
          ))}
        </div>
      )}

      {value.recurrence === 'monthly' && (
        <div className="flex flex-wrap gap-1">
          {Array.from({ length: 31 }, (_, i) => i + 1).map(n => (
            <button
              key={n} type="button" onClick={() => toggleDate(n)}
              aria-pressed={value.days_of_month.includes(n)}
              className={cn(
                'h-7 w-7 rounded border text-xs transition-colors',
                value.days_of_month.includes(n)
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'bg-background text-muted-foreground hover:text-foreground',
              )}
            >
              {n}
            </button>
          ))}
        </div>
      )}

      {value.recurrence !== 'always' && (
        <>
          <div className="space-y-1.5">
            <Label className="text-xs">How many times a day</Label>
            <Select
              value={String(value.daily_times.length)}
              onValueChange={n => {
                const count = Number(n);
                // Keep the times already chosen and pad or trim to the count,
                // so going 2 -> 3 does not wipe what was set.
                const next = Array.from({ length: count },
                  (_, i) => value.daily_times[i] ?? '');
                onChange({ ...value, daily_times: next });
              }}
            >
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="0">Keep it up for a stretch of hours</SelectItem>
                {[1, 2, 3, 4, 5, 6].map(n => (
                  <SelectItem key={n} value={String(n)}>
                    {n} time{n === 1 ? '' : 's'} a day
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {value.daily_times.length > 0 ? (
            <div className="space-y-2 rounded-md border p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {value.daily_times.map((t, i) => (
                  <Input
                    key={i} type="time" lang="en-GB" className="h-9 w-[120px]" value={t}
                    onChange={e => {
                      const next = [...value.daily_times];
                      next[i] = e.target.value;
                      onChange({ ...value, daily_times: next });
                    }}
                  />
                ))}
                <Button type="button" variant="outline" size="sm" className="gap-1.5"
                        onClick={suggest} disabled={busy}>
                  <Sparkles size={14} /> {busy ? 'Looking…' : 'Suggest times'}
                </Button>
              </div>

              {hints.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {hints.join(' · ')}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Label className="text-xs">Each showing lasts</Label>
                <Select
                  value={String(value.slot_minutes)}
                  onValueChange={v => onChange({ ...value, slot_minutes: Number(v) })}
                >
                  <SelectTrigger className="h-8 w-[210px] text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SLOT_LENGTHS.map(o => (
                      <SelectItem key={o.minutes} value={String(o.minutes)}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <p className="text-xs text-muted-foreground">
                Closing it hides that showing only — the next one comes back.
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-end gap-2">
                <div className="flex-1 space-y-1">
                  <Label className="text-xs">From</Label>
                  <Input type="time" lang="en-GB" className="h-9" value={value.time_from}
                         onChange={e => set('time_from', e.target.value)} />
                </div>
                <div className="flex-1 space-y-1">
                  <Label className="text-xs">Until</Label>
                  <Input type="time" lang="en-GB" className="h-9" value={value.time_to}
                         onChange={e => set('time_to', e.target.value)} />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Leave both empty for all day. India Standard Time.
              </p>
            </div>
          )}
        </>
      )}

      <p className="rounded-md bg-muted/40 px-2.5 py-1.5 text-xs">
        {describeSchedule(value)}
      </p>
    </div>
  );
}
