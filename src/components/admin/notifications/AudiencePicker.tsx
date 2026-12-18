import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ChevronDown, Search } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Who a banner reaches, in the words the business uses.
 *
 * Shared by the announcement builder and the spotlight builder so the two
 * cannot drift: "this beat" has to mean the same thing on both screens.
 *
 * Which dimensions are offered depends on which apps the banner is going to,
 * because they do not all mean something everywhere. A distributor means
 * nothing to a rep, and a rep's profile means nothing to a shop. Picking an
 * app the chosen dimension cannot reach is the mistake this is built to stop.
 */

export type AudienceType = 'all' | 'role' | 'user' | 'territory' | 'beat' | 'distributor' | 'retailer';

interface Dimension {
  id: AudienceType;
  label: string;
  /** The apps where this dimension can actually resolve to somebody. */
  portals: string[];
  help: string;
}

export const AUDIENCE_DIMENSIONS: Dimension[] = [
  { id: 'all', label: 'Everyone in the chosen apps', portals: ['field_sales_app', 'distributor_portal', 'customer_portal'],
    help: 'No filter at all.' },
  { id: 'role', label: 'By profile', portals: ['field_sales_app'],
    help: 'Everyone whose profile is one of these. Field sales app only.' },
  { id: 'user', label: 'Named people', portals: ['field_sales_app'],
    help: 'Only the people you pick.' },
  { id: 'territory', label: 'By territory', portals: ['field_sales_app', 'distributor_portal', 'customer_portal'],
    help: 'Reps who run a beat in it, distributors placed in it, and shops inside it.' },
  { id: 'beat', label: 'By beat', portals: ['field_sales_app', 'customer_portal'],
    help: 'The rep who runs the beat, and in the customer portal every shop on it.' },
  { id: 'distributor', label: 'By distributor', portals: ['field_sales_app', 'distributor_portal', 'customer_portal'],
    help: 'That distributor, their shops, and reps working their beats.' },
  { id: 'retailer', label: 'Named shops', portals: ['customer_portal'],
    help: 'Only these retailers, in the customer portal.' },
];

/** The dimensions that make sense for every app this banner is going to. */
export function dimensionsFor(portals: string[]): Dimension[] {
  if (portals.length === 0) return AUDIENCE_DIMENSIONS.filter(d => d.id === 'all');
  return AUDIENCE_DIMENSIONS.filter(d => portals.some(p => d.portals.includes(p)));
}

export interface Choice { id: string; label: string; hint?: string }

/** The lists the pickers choose from, in one place so they cannot disagree. */
export type ChoiceSource = 'role' | 'user' | 'territory' | 'beat' | 'distributor' | 'retailer';

export async function fetchChoices(source: ChoiceSource): Promise<Choice[]> {
  /* Every branch throws on error rather than falling back to an empty list.
     Swallowing it is what made a query against the wrong table look like
     "there is nothing to choose from here yet". */
  if (source === 'role') {
    // security_profiles holds the profiles; `profiles` is the people.
    const { data, error } = await supabase.from('security_profiles')
      .select('id, name').order('name').limit(500);
    if (error) throw error;
    return ((data as any[]) ?? []).map(r => ({ id: r.id, label: r.name }));
  }
  if (source === 'user') {
    const { data, error } = await supabase.from('profiles')
      .select('id, full_name, username').eq('user_status', 'active').limit(1000);
    if (error) throw error;
    return ((data as any[]) ?? [])
      .map(r => ({ id: r.id, label: r.full_name || r.username || 'Unknown' }));
  }
  if (source === 'territory') {
    const { data, error } = await supabase.from('territories')
      .select('id, name').order('name').limit(500);
    if (error) throw error;
    return ((data as any[]) ?? []).map(r => ({ id: r.id, label: r.name }));
  }
  if (source === 'beat') {
    const { data, error } = await supabase.from('beats')
      .select('id, beat_name, beat_id').eq('is_active', true).limit(1000);
    if (error) throw error;
    return ((data as any[]) ?? []).map(r => ({ id: r.id, label: r.beat_name || r.beat_id }));
  }
  if (source === 'distributor') {
    const { data, error } = await supabase.from('distributors')
      .select('id, name').order('name').limit(500);
    if (error) throw error;
    return ((data as any[]) ?? []).map(r => ({ id: r.id, label: r.name }));
  }
  const { data, error } = await supabase.from('retailers')
    .select('id, name, beat_name').order('name').limit(2000);
  if (error) throw error;
  return ((data as any[]) ?? [])
    .map(r => ({ id: r.id, label: r.name, hint: r.beat_name ?? undefined }));
}

/**
 * A searchable tick-list of one of those sources.
 *
 * Used for who sees a banner, who is ranked on a board, and who is left off
 * it -- three questions that would otherwise each grow their own list and
 * drift apart.
 */
export function ChoiceList({
  source, selected, onToggle, emptyNote,
}: {
  source: ChoiceSource;
  selected: string[];
  onToggle: (id: string) => void;
  emptyNote?: string;
}) {
  const [q, setQ] = useState('');
  /* Collapsed unless something needs choosing. Four of these open at once --
     scope, exclusions, audience -- turned the builder into a column of
     scrolling lists you had to scroll PAST to reach the next question.
     Open by default only when nothing is picked yet, because then the list
     is the question. */
  const [open, setOpen] = useState(selected.length === 0);
  const { data: choices = [], isLoading, error } = useQuery({
    queryKey: ['audience-choices', source],
    staleTime: 5 * 60 * 1000,
    queryFn: () => fetchChoices(source),
  });

  // Names, not just a count: "2 picked" says nothing you can check.
  const chosenLabels = useMemo(
    () => choices.filter(c => selected.includes(c.id)).map(c => c.label),
    [choices, selected],
  );

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const list = t
      ? choices.filter(c => c.label?.toLowerCase().includes(t) || c.hint?.toLowerCase().includes(t))
      : choices;
    // Chosen ones first, so a long list never hides what is already picked.
    return [...list].sort((a, b) =>
      Number(selected.includes(b.id)) - Number(selected.includes(a.id)));
  }, [choices, q, selected]);

  const summary = selected.length === 0
    ? 'Nobody picked yet'
    : chosenLabels.length === 0
      ? `${selected.length} picked`
      : chosenLabels.slice(0, 3).join(', ')
        + (chosenLabels.length > 3 ? ` and ${chosenLabels.length - 3} more` : '');

  return (
    <div className="rounded-md border">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left text-sm hover:bg-muted/50"
      >
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs font-medium">
          {selected.length}
        </span>
        <span className={cn('min-w-0 flex-1 truncate',
                            selected.length === 0 && 'text-muted-foreground')}>
          {summary}
        </span>
        <ChevronDown size={15}
                     className={cn('shrink-0 text-muted-foreground transition-transform',
                                   open && 'rotate-180')} />
      </button>

      {open && (
      <div className="space-y-2 border-t p-2">
      <div className="relative">
        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <Input className="h-8 pl-8 text-sm" value={q} placeholder="Search…"
               onChange={e => setQ(e.target.value)} />
      </div>
      <ScrollArea className="h-[150px]">
        {isLoading ? (
          <p className="py-6 text-center text-xs text-muted-foreground">Loading…</p>
        ) : error ? (
          <p className="py-6 text-center text-xs text-destructive">
            That list could not be loaded. {(error as any)?.message}
          </p>
        ) : shown.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            {choices.length === 0 ? (emptyNote ?? 'There is nothing to choose from here yet.') : 'No match.'}
          </p>
        ) : (
          <div className="space-y-0.5 pr-2">
            {shown.slice(0, 300).map(c => (
              <label key={c.id}
                     className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted/60">
                <Checkbox checked={selected.includes(c.id)} onCheckedChange={() => onToggle(c.id)} />
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                {c.hint && (
                  <Badge variant="secondary" className="shrink-0 text-[10px] font-normal">{c.hint}</Badge>
                )}
              </label>
            ))}
            {shown.length > 300 && (
              <p className="px-1.5 py-1 text-xs text-muted-foreground">
                Showing the first 300. Search to narrow it down.
              </p>
            )}
          </div>
        )}
      </ScrollArea>
      </div>
      )}
    </div>
  );
}

export function AudiencePicker({
  portals, audienceType, audienceIds, onChange,
}: {
  portals: string[];
  audienceType: AudienceType;
  audienceIds: string[];
  onChange: (type: AudienceType, ids: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const available = dimensionsFor(portals);
  const current = available.find(d => d.id === audienceType) ?? available[0];

  /* Everything the picker can offer, fetched only for the dimension in use so
     a banner aimed at one beat does not pull five thousand retailers. */
  const { data: choices = [], isLoading, error } = useQuery({
    queryKey: ['audience-choices', audienceType],
    enabled: audienceType !== 'all',
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<Choice[]> => {
      /* Every branch throws on error rather than falling back to an empty
         list. Swallowing it is what made a query against the wrong table look
         like "there is nothing to choose from here yet", which is a far harder
         thing to notice than a message saying the list could not be loaded. */
      if (audienceType === 'role') {
        // security_profiles holds the profiles; `profiles` is the people.
        const { data, error } = await supabase.from('security_profiles')
          .select('id, name').order('name').limit(500);
        if (error) throw error;
        return ((data as any[]) ?? []).map(r => ({ id: r.id, label: r.name }));
      }
      if (audienceType === 'user') {
        const { data, error } = await supabase.from('profiles')
          .select('id, full_name, username')
          .eq('user_status', 'active').limit(1000);
        if (error) throw error;
        return ((data as any[]) ?? [])
          .map(r => ({ id: r.id, label: r.full_name || r.username || 'Unknown' }));
      }
      if (audienceType === 'territory') {
        const { data, error } = await supabase.from('territories')
          .select('id, name').order('name').limit(500);
        if (error) throw error;
        return ((data as any[]) ?? []).map(r => ({ id: r.id, label: r.name }));
      }
      if (audienceType === 'beat') {
        const { data, error } = await supabase.from('beats')
          .select('id, beat_name, beat_id').eq('is_active', true).limit(1000);
        if (error) throw error;
        return ((data as any[]) ?? [])
          .map(r => ({ id: r.id, label: r.beat_name || r.beat_id }));
      }
      if (audienceType === 'distributor') {
        const { data, error } = await supabase.from('distributors')
          .select('id, name').order('name').limit(500);
        if (error) throw error;
        return ((data as any[]) ?? []).map(r => ({ id: r.id, label: r.name }));
      }
      if (audienceType === 'retailer') {
        const { data, error } = await supabase.from('retailers')
          .select('id, name, beat_name').order('name').limit(2000);
        if (error) throw error;
        return ((data as any[]) ?? [])
          .map(r => ({ id: r.id, label: r.name, hint: r.beat_name ?? undefined }));
      }
      return [];
    },
  });

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? choices.filter(c => c.label?.toLowerCase().includes(q) || c.hint?.toLowerCase().includes(q))
      : choices;
    // Chosen ones first, so a long list never hides what is already picked.
    return [...list].sort((a, b) =>
      Number(audienceIds.includes(b.id)) - Number(audienceIds.includes(a.id)));
  }, [choices, search, audienceIds]);

  const toggle = (id: string) =>
    onChange(audienceType,
      audienceIds.includes(id) ? audienceIds.filter(x => x !== id) : [...audienceIds, id]);

  return (
    <div className="space-y-1.5">
      <Label>Who sees it</Label>
      <Select
        value={audienceType}
        // Changing the dimension clears the picks: an id from one list never
        // means the same thing in another.
        onValueChange={v => { onChange(v as AudienceType, []); setSearch(''); }}
      >
        <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
        <SelectContent>
          {available.map(d => <SelectItem key={d.id} value={d.id}>{d.label}</SelectItem>)}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{current?.help}</p>

      {audienceType !== 'all' && (
        <div className="space-y-2 rounded-md border p-2">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-8 pl-8 text-sm" value={search}
              placeholder={`Search ${current?.label.toLowerCase() ?? ''}…`}
              onChange={e => setSearch(e.target.value)}
            />
          </div>

          {audienceIds.length > 0 && (
            <p className="text-xs text-muted-foreground">
              <b className="text-foreground">{audienceIds.length}</b> picked
            </p>
          )}

          <ScrollArea className="h-[168px]">
            {isLoading ? (
              <p className="py-6 text-center text-xs text-muted-foreground">Loading…</p>
            ) : error ? (
              <p className="py-6 text-center text-xs text-destructive">
                That list could not be loaded. {(error as any)?.message}
              </p>
            ) : shown.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                {choices.length === 0 ? 'There is nothing to choose from here yet.' : 'No match.'}
              </p>
            ) : (
              <div className="space-y-0.5 pr-2">
                {shown.slice(0, 300).map(c => (
                  <label
                    key={c.id}
                    className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted/60"
                  >
                    <Checkbox checked={audienceIds.includes(c.id)} onCheckedChange={() => toggle(c.id)} />
                    <span className="min-w-0 flex-1 truncate">{c.label}</span>
                    {c.hint && (
                      <Badge variant="secondary" className="shrink-0 text-[10px] font-normal">{c.hint}</Badge>
                    )}
                  </label>
                ))}
                {shown.length > 300 && (
                  <p className="px-1.5 py-1 text-xs text-muted-foreground">
                    Showing the first 300. Search to narrow it down.
                  </p>
                )}
              </div>
            )}
          </ScrollArea>
        </div>
      )}
    </div>
  );
}
