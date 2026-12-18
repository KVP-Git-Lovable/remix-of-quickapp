/**
 * The GST state list, in one place.
 *
 * `state` was a free-text box on every form that feeds an invoice, so the same
 * place arrived as "Kerala", "kerala", "KL" and "Kerela" and nothing could be
 * matched or totalled on it. Worse, the GST state code -- the first two digits
 * of a GSTIN, and what decides CGST+SGST vs IGST -- was being re-derived from
 * that free text in `primaryInvoiceDocument.ts` against a private copy of this
 * table. One list, one code, used by the picker and the invoice alike.
 */

export interface IndianState {
  /** Official name, as it should be stored. */
  name: string;
  /** Two-digit GST state code. */
  code: string;
}

/** All 36 GST jurisdictions, in code order. */
export const INDIAN_STATES: IndianState[] = [
  { name: "Jammu and Kashmir", code: "01" },
  { name: "Himachal Pradesh", code: "02" },
  { name: "Punjab", code: "03" },
  { name: "Chandigarh", code: "04" },
  { name: "Uttarakhand", code: "05" },
  { name: "Haryana", code: "06" },
  { name: "Delhi", code: "07" },
  { name: "Rajasthan", code: "08" },
  { name: "Uttar Pradesh", code: "09" },
  { name: "Bihar", code: "10" },
  { name: "Sikkim", code: "11" },
  { name: "Arunachal Pradesh", code: "12" },
  { name: "Nagaland", code: "13" },
  { name: "Manipur", code: "14" },
  { name: "Mizoram", code: "15" },
  { name: "Tripura", code: "16" },
  { name: "Meghalaya", code: "17" },
  { name: "Assam", code: "18" },
  { name: "West Bengal", code: "19" },
  { name: "Jharkhand", code: "20" },
  { name: "Odisha", code: "21" },
  { name: "Chhattisgarh", code: "22" },
  { name: "Madhya Pradesh", code: "23" },
  { name: "Gujarat", code: "24" },
  { name: "Dadra and Nagar Haveli and Daman and Diu", code: "26" },
  { name: "Maharashtra", code: "27" },
  { name: "Karnataka", code: "29" },
  { name: "Goa", code: "30" },
  { name: "Lakshadweep", code: "31" },
  { name: "Kerala", code: "32" },
  { name: "Tamil Nadu", code: "33" },
  { name: "Puducherry", code: "34" },
  { name: "Andaman and Nicobar Islands", code: "35" },
  { name: "Telangana", code: "36" },
  { name: "Andhra Pradesh", code: "37" },
  { name: "Ladakh", code: "38" },
];

/** Spellings seen in live data, plus the pre-2020 codes that still appear on
 *  old GSTINs (25 Daman & Diu and 26 Dadra & Nagar Haveli merged into 26). */
const ALIASES: Record<string, string> = {
  "orissa": "Odisha",
  "pondicherry": "Puducherry",
  "nct of delhi": "Delhi",
  "new delhi": "Delhi",
  "delhi nct": "Delhi",
  "uttaranchal": "Uttarakhand",
  "daman and diu": "Dadra and Nagar Haveli and Daman and Diu",
  "dadra and nagar haveli": "Dadra and Nagar Haveli and Daman and Diu",
  // pincode_master spells it with a leading "The", which matched nothing.
  "the dadra and nagar haveli and daman and diu":
    "Dadra and Nagar Haveli and Daman and Diu",
  "andaman and nicobar": "Andaman and Nicobar Islands",
  "jammu kashmir": "Jammu and Kashmir",
  "tamilnadu": "Tamil Nadu",
  "kerela": "Kerala",
};

const LEGACY_CODES: Record<string, string> = {
  "25": "Dadra and Nagar Haveli and Daman and Diu",
};

const norm = (s: string) =>
  s.toLowerCase().replace(/&/g, "and").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();

const BY_NAME = new Map<string, IndianState>();
for (const s of INDIAN_STATES) BY_NAME.set(norm(s.name), s);

const BY_CODE = new Map<string, IndianState>();
for (const s of INDIAN_STATES) BY_CODE.set(s.code, s);

/** Does this look like a GSTIN? Two digits, then five letters. */
const looksLikeGstin = (s: string) => /^\d{2}[A-Za-z]{5}/.test(s.trim());

/** Resolve a state name, a two-digit code or a GSTIN to the canonical entry. */
export function resolveState(input?: string | null): IndianState | null {
  if (!input) return null;
  const raw = String(input).trim();
  if (!raw) return null;

  if (looksLikeGstin(raw)) {
    const code = raw.slice(0, 2);
    return BY_CODE.get(code) ?? (LEGACY_CODES[code] ? BY_NAME.get(norm(LEGACY_CODES[code]))! : null);
  }
  if (/^\d{1,2}$/.test(raw)) {
    const code = raw.padStart(2, "0");
    return BY_CODE.get(code) ?? (LEGACY_CODES[code] ? BY_NAME.get(norm(LEGACY_CODES[code]))! : null);
  }

  const key = norm(raw);
  const direct = BY_NAME.get(key);
  if (direct) return direct;
  const alias = ALIASES[key];
  return alias ? BY_NAME.get(norm(alias)) ?? null : null;
}

/** Two-digit GST code for a state name, code or GSTIN. Null when unknown. */
export function stateCodeOf(input?: string | null): string | null {
  return resolveState(input)?.code ?? null;
}

/** Canonical state name for a state name, code or GSTIN. Null when unknown. */
export function stateNameOf(input?: string | null): string | null {
  return resolveState(input)?.name ?? null;
}

/**
 * How a state reads on screen and on an invoice: "Kerala (32)".
 * Falls back to the GSTIN for the code when the state itself is blank or
 * unrecognised, which is how most rows in the field actually look.
 */
export function stateLabel(state?: string | null, gstin?: string | null): string {
  const fromState = resolveState(state);
  if (fromState) return `${fromState.name} (${fromState.code})`;
  const fromGstin = resolveState(gstin);
  if (fromGstin) return `${fromGstin.name} (${fromGstin.code})`;
  const raw = (state || "").trim();
  return raw || "—";
}

/** True when seller and buyer sit in different states, so the sale is IGST. */
export function isInterstate(
  sellerStateOrGstin?: string | null,
  buyerStateOrGstin?: string | null,
): boolean | null {
  const a = stateCodeOf(sellerStateOrGstin);
  const b = stateCodeOf(buyerStateOrGstin);
  if (!a || !b) return null;
  return a !== b;
}
