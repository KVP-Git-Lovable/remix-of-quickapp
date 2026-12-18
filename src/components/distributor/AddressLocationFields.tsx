import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, MapPin } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { supabase } from '@/integrations/supabase/client';

/**
 * Country / state / city / pincode for a distributor address.
 *
 * Country and state are searchable pickers rather than free text, so the same
 * state can't arrive spelled four different ways. The state list is the real
 * one from `pincode_master` (37 states and union territories) rather than a
 * list hardcoded here, so it stays correct as that master changes.
 *
 * Typing a full 6-digit pincode looks it up and fills in state and city, which
 * is how most of these addresses will actually get entered.
 */

// Countries the business realistically ships to. India first because every
// distributor today is Indian; the rest are there so the field is honest.
export const COUNTRY_OPTIONS = [
  'India',
  'Bangladesh',
  'Bhutan',
  'Nepal',
  'Sri Lanka',
  'Maldives',
  'Singapore',
  'Malaysia',
  'United Arab Emirates',
  'Saudi Arabia',
  'Qatar',
  'Oman',
  'Kuwait',
  'Bahrain',
  'United Kingdom',
  'United States',
  'Canada',
  'Australia',
];

export const DEFAULT_COUNTRY = 'India';

// The pincode master stores names in capitals ("KARNATAKA", "BENGALURU URBAN").
// Store and show them the way the rest of the app already writes them, so a
// pincode lookup doesn't leave "KARNATAKA" next to a hand-typed "Karnataka".
const SMALL_WORDS = new Set(['and', 'of', 'the']);

export function toTitleCase(raw: string): string {
  return raw
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word, i) =>
      i > 0 && SMALL_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(' ');
}

/** Distinct states from the pincode master. Cached for the session. */
export function useIndianStates() {
  return useQuery({
    queryKey: ['pincode-master', 'states'],
    staleTime: 60 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    queryFn: async (): Promise<string[]> => {
      const { data, error } = await (supabase as any).rpc('get_distinct_states');
      if (error) throw error;
      const names = ((data as { statename: string }[]) || [])
        .map((d) => d?.statename)
        .filter((s): s is string => !!s && s.trim().toUpperCase() !== 'NA')
        .map(toTitleCase);
      return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b));
    },
  });
}

export interface AddressLocationValue {
  country: string;
  state: string;
  city: string;
  pincode: string;
}

interface Props {
  value: AddressLocationValue;
  onChange: (patch: Partial<AddressLocationValue>) => void;
  /** Prefix for input ids, so billing and delivery blocks don't collide. */
  idPrefix: string;
  disabled?: boolean;
}

export const AddressLocationFields: React.FC<Props> = ({
  value,
  onChange,
  idPrefix,
  disabled = false,
}) => {
  const { data: states = [], isLoading: statesLoading } = useIndianStates();
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupNote, setLookupNote] = useState<string | null>(null);

  const isIndia = (value.country || DEFAULT_COUNTRY) === 'India';

  // Only auto-fill from a pincode the user has actually just typed — never on
  // mount, or editing an existing distributor would silently rewrite a city
  // someone had corrected by hand.
  const lastLookedUp = useRef<string | null>(null);
  const touched = useRef(false);

  useEffect(() => {
    if (!touched.current || !isIndia || disabled) return;
    const pin = (value.pincode || '').trim();
    if (!/^\d{6}$/.test(pin) || pin === lastLookedUp.current) return;

    let cancelled = false;
    lastLookedUp.current = pin;
    setLookingUp(true);
    setLookupNote(null);

    (async () => {
      try {
        const { data, error } = await (supabase as any)
          .from('pincode_master')
          .select('statename, district, taluka')
          .eq('pincode', pin)
          .limit(1);
        if (cancelled) return;
        const row = !error && data && data.length > 0 ? data[0] : null;
        if (!row) {
          setLookupNote(`PIN ${pin} is not in the master — enter state and city by hand.`);
          return;
        }
        const patch: Partial<AddressLocationValue> = {};
        const stateName = row.statename ? toTitleCase(row.statename) : '';
        if (stateName) patch.state = stateName;
        // District is the closest thing the master has to a city. "Not available"
        // is a real value in the taluka column, so it must not become a city.
        const rawPlace = row.district || row.taluka || '';
        const place =
          rawPlace && rawPlace.trim().toLowerCase() !== 'not available'
            ? toTitleCase(rawPlace)
            : '';
        if (place && !value.city.trim()) patch.city = place;
        if (Object.keys(patch).length > 0) onChange(patch);
        setLookupNote(place ? `Matched ${place}, ${stateName}` : `Matched ${stateName}`);
      } catch {
        if (!cancelled) setLookupNote(null);
      } finally {
        if (!cancelled) setLookingUp(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.pincode, isIndia, disabled]);

  const stateOptions = useMemo(() => states, [states]);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}_country`} className="text-xs text-muted-foreground">
            Country
          </Label>
          <SearchableSelect
            value={value.country || DEFAULT_COUNTRY}
            onValueChange={(v) => {
              // Switching away from India makes the state list meaningless.
              onChange(v === 'India' ? { country: v } : { country: v, state: '' });
            }}
            options={COUNTRY_OPTIONS}
            placeholder="Select country"
            searchPlaceholder="Search country..."
            disabled={disabled}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}_state`} className="text-xs text-muted-foreground">
            State
          </Label>
          {isIndia ? (
            <SearchableSelect
              value={value.state}
              onValueChange={(v) => onChange({ state: v })}
              options={stateOptions}
              placeholder="Select state"
              searchPlaceholder="Search state..."
              disabled={disabled}
              loading={statesLoading}
            />
          ) : (
            <Input
              id={`${idPrefix}_state`}
              placeholder="State / province"
              value={value.state}
              disabled={disabled}
              onChange={(e) => onChange({ state: e.target.value })}
            />
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}_pincode`} className="text-xs text-muted-foreground">
            Pincode
          </Label>
          <div className="relative">
            <Input
              id={`${idPrefix}_pincode`}
              placeholder={isIndia ? '6 digits — fills state and city' : 'Postal code'}
              value={value.pincode}
              disabled={disabled}
              inputMode={isIndia ? 'numeric' : 'text'}
              maxLength={isIndia ? 6 : 12}
              onChange={(e) => {
                touched.current = true;
                const raw = e.target.value;
                onChange({ pincode: isIndia ? raw.replace(/\D/g, '').slice(0, 6) : raw });
              }}
            />
            {lookingUp && (
              <Loader2 className="absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
            )}
          </div>
        </div>

        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}_city`} className="text-xs text-muted-foreground">
            City
          </Label>
          <Input
            id={`${idPrefix}_city`}
            placeholder="City or town"
            value={value.city}
            disabled={disabled}
            onChange={(e) => onChange({ city: e.target.value })}
          />
        </div>
      </div>

      {lookupNote && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <MapPin className="h-3 w-3 shrink-0" />
          {lookupNote}
        </p>
      )}
    </div>
  );
};
