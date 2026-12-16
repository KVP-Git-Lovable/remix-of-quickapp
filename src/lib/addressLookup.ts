/**
 * Address search for the retailer and distributor forms.
 *
 * Searching uses OpenStreetMap data (Photon for suggestions, Nominatim to fill
 * in a missing PIN code) because the project does not use Google Maps APIs.
 * Everything that turns a search result into form values is a pure function
 * here, so it can be tested without the network.
 */

export interface AddressRegion {
  pincode: string;
  state: string;
  country: string;
}

export interface AddressSuggestion extends AddressRegion {
  id: string;
  /** First line shown in the list: the place or street. */
  label: string;
  /** Second line shown in the list: area, city, state, PIN, country. */
  secondary: string;
  /** Full single-line address for the form's address box. */
  address: string;
  countryCode: string;
  lat: number | null;
  lon: number | null;
}

export const DEFAULT_COUNTRY = 'India';

export const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh',
  'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand',
  'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
  'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab',
  'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
  'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
  'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
];

export const COUNTRIES = [
  'India', 'Bangladesh', 'Bhutan', 'Nepal', 'Sri Lanka', 'Maldives',
  'Singapore', 'Malaysia', 'United Arab Emirates', 'Saudi Arabia', 'Qatar',
  'Oman', 'Kuwait', 'Bahrain', 'United Kingdom', 'United States', 'Canada',
  'Australia',
];

/** Other spellings map services and people use for the same state. */
const STATE_ALIASES: Record<string, string> = {
  'orissa': 'Odisha',
  'uttaranchal': 'Uttarakhand',
  'pondicherry': 'Puducherry',
  'nct of delhi': 'Delhi',
  'national capital territory of delhi': 'Delhi',
  'new delhi': 'Delhi',
  'andaman and nicobar': 'Andaman and Nicobar Islands',
  'dadra and nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu',
  'daman and diu': 'Dadra and Nagar Haveli and Daman and Diu',
  'jammu kashmir': 'Jammu and Kashmir',
  'chattisgarh': 'Chhattisgarh',
  'tamilnadu': 'Tamil Nadu',
  'telengana': 'Telangana',
};

const key = (raw: string) =>
  raw.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();

const STATE_BY_KEY = new Map(INDIAN_STATES.map((s) => [key(s), s]));

/** The state as the State picker lists it, or '' when it is not an Indian state. */
export function matchIndianState(raw: string | null | undefined): string {
  if (!raw) return '';
  const k = key(raw);
  if (!k) return '';
  return STATE_BY_KEY.get(k) ?? STATE_ALIASES[k] ?? '';
}

export function isIndia(country: string | null | undefined): boolean {
  const k = (country || '').trim().toLowerCase();
  return k === 'india' || k === 'in' || k === 'bharat';
}

/**
 * State to put in the form: for India the picker's spelling when the name is
 * recognised; anything else is kept as the map service wrote it.
 */
export function stateForForm(rawState: string | null | undefined, country: string | null | undefined): string {
  const raw = (rawState || '').trim();
  if (!raw) return '';
  if (isIndia(country) || !country) return matchIndianState(raw) || raw;
  return raw;
}

const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Join parts, dropping blanks and a part that repeats the one before it. */
function joinParts(parts: string[]): string {
  const out: string[] = [];
  for (const p of parts) {
    const v = p.trim();
    if (!v) continue;
    if (out.some((o) => o.toLowerCase() === v.toLowerCase())) continue;
    out.push(v);
  }
  return out.join(', ');
}

/** One Photon search result as form values. Null when it has nothing usable. */
export function suggestionFromPhoton(feature: any): AddressSuggestion | null {
  const p = feature?.properties;
  if (!p) return null;
  const name = clean(p.name);
  const street = joinParts([[clean(p.housenumber), clean(p.street)].filter(Boolean).join(' ')]);
  const city = clean(p.city) || clean(p.town) || clean(p.village) || clean(p.county);
  const country = clean(p.country);
  const state = stateForForm(clean(p.state), country);
  const pincode = clean(p.postcode);
  const label = name || street || city || state;
  if (!label) return null;

  const coords = feature?.geometry?.coordinates;
  const lon = Array.isArray(coords) && Number.isFinite(coords[0]) ? Number(coords[0]) : null;
  const lat = Array.isArray(coords) && Number.isFinite(coords[1]) ? Number(coords[1]) : null;

  const area = [clean(p.locality), clean(p.district), city];
  return {
    id: `${clean(p.osm_type)}${p.osm_id ?? ''}-${lat ?? ''}-${lon ?? ''}`,
    label,
    secondary: joinParts([...(label === street ? [] : [street]), ...area, state, pincode, country].filter((x) => x !== label)),
    address: joinParts([name, street, ...area, state, pincode]),
    pincode,
    state,
    country,
    countryCode: clean(p.countrycode).toUpperCase(),
    lat,
    lon,
  };
}

/** PIN code, state and country from a Nominatim reverse-lookup answer. */
export function regionFromNominatim(json: any): AddressRegion {
  const a = json?.address || {};
  const country = clean(a.country);
  return {
    pincode: clean(a.postcode),
    state: stateForForm(clean(a.state) || clean(a.state_district), country),
    country,
  };
}

/** Fill only the parts a suggestion is missing from a second lookup. */
export function mergeRegion(s: AddressSuggestion, extra: AddressRegion): AddressSuggestion {
  const pincode = s.pincode || extra.pincode;
  const merged = { ...s, pincode, state: s.state || extra.state, country: s.country || extra.country };
  if (pincode && !s.pincode && !merged.address.includes(pincode)) {
    merged.address = joinParts([merged.address, pincode]);
  }
  return merged;
}

const withTimeout = (signal: AbortSignal | undefined, ms: number) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  signal?.addEventListener('abort', () => ctrl.abort(), { once: true });
  return { signal: ctrl.signal, done: () => clearTimeout(timer) };
};

/** Address suggestions for what the user typed. Throws when the search cannot be reached. */
export async function searchAddresses(query: string, signal?: AbortSignal): Promise<AddressSuggestion[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const t = withTimeout(signal, 12000);
  try {
    // The bias point is the middle of India: Indian places come first, others still show.
    const url =
      `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6&lang=en` +
      `&lat=22.6&lon=79&zoom=4&location_bias_scale=0.2`;
    const res = await fetch(url, { signal: t.signal });
    if (!res.ok) throw new Error(`Address search answered ${res.status}`);
    const data = await res.json();
    const seen = new Set<string>();
    const out: AddressSuggestion[] = [];
    for (const f of data?.features || []) {
      const s = suggestionFromPhoton(f);
      if (!s) continue;
      const dedupe = `${s.label}|${s.secondary}`.toLowerCase();
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      out.push(s);
    }
    return out;
  } finally {
    t.done();
  }
}

/**
 * A selected suggestion with its PIN code, state and country completed where
 * the search result left one out. Never throws: what is known is returned.
 */
export async function completeSuggestion(s: AddressSuggestion, signal?: AbortSignal): Promise<AddressSuggestion> {
  if ((s.pincode && s.state && s.country) || s.lat == null || s.lon == null) return s;
  const t = withTimeout(signal, 10000);
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${s.lat}&lon=${s.lon}` +
        `&zoom=18&addressdetails=1&accept-language=en`,
      { signal: t.signal },
    );
    if (!res.ok) return s;
    return mergeRegion(s, regionFromNominatim(await res.json()));
  } catch {
    return s;
  } finally {
    t.done();
  }
}
