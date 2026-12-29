import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { resolveState } from '@/lib/indianStates';

export type PincodePlace = {
  pincode: string;
  /** Canonical GST state name, or null when the master's spelling is unknown. */
  state: string | null;
  district: string | null;
  taluka: string | null;
  country: string;
  /** 'ambiguous' when the pincode straddles a border -- 52 of 19,586 do. */
  confidence: 'exact' | 'ambiguous';
  otherStates: string[];
};

const CLEAN = (s: string) => (s || '').replace(/\D/g, '');

/* A pincode never changes, so a resolved one is worth keeping for the session:
   a rep adding ten shops on one street looks the same pincode up ten times. */
const cache = new Map<string, PincodePlace | null>();

/**
 * Looks a 6-digit Indian pincode up in pincode_master and hands back the state
 * it belongs to. Returns null -- never a guess -- for a pincode the master does
 * not hold, which is 100 of them plus anything outside India.
 */
export function usePincodeLookup(pincode: string | null | undefined) {
  const [place, setPlace] = useState<PincodePlace | null>(null);
  const [loading, setLoading] = useState(false);
  // Guards against an older, slower lookup landing after a newer one.
  const latest = useRef(0);

  useEffect(() => {
    const pin = CLEAN(pincode ?? '');
    if (pin.length !== 6) { setPlace(null); setLoading(false); return; }

    if (cache.has(pin)) { setPlace(cache.get(pin) ?? null); setLoading(false); return; }

    const seq = ++latest.current;
    setLoading(true);
    let cancelled = false;

    // Debounced: the field is typed into digit by digit, and only the sixth
    // keystroke can produce a hit.
    const timer = setTimeout(async () => {
      try {
        const { data, error } = await (supabase as any)
          .rpc('lookup_pincode', { p_pincode: pin });
        if (error) throw error;
        const row = Array.isArray(data) ? data[0] : data;
        const found: PincodePlace | null = row
          ? {
              pincode: pin,
              // The master's spelling goes through the same resolver the state
              // picker uses, so what we set always matches one of its options.
              state: resolveState(row.state)?.name ?? null,
              district: row.district ?? null,
              taluka: row.taluka ?? null,
              country: row.country ?? 'India',
              confidence: row.confidence === 'ambiguous' ? 'ambiguous' : 'exact',
              otherStates: row.other_states ?? [],
            }
          : null;
        cache.set(pin, found);
        if (!cancelled && seq === latest.current) setPlace(found);
      } catch {
        // A lookup failure must never block typing an address by hand.
        if (!cancelled && seq === latest.current) setPlace(null);
      } finally {
        if (!cancelled && seq === latest.current) setLoading(false);
      }
    }, 250);

    return () => { cancelled = true; clearTimeout(timer); };
  }, [pincode]);

  return { place, loading };
}
