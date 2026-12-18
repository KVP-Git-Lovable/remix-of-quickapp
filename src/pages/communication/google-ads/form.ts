// Pure helpers (no database client): formatting, status styles, keyword notation and the form <-> payload conversion.
import { MATCH_TYPES, type MatchType } from "../../../../supabase/functions/_shared/google-ads-search";

export interface SearchForm {
  name: string; daily_budget: string; bidding_strategy: string; max_cpc: string; search_partners: boolean;
  locations: { id: string; name: string }[]; languages: { id: string; name: string }[];
  keywordsText: string; negativesText: string; final_url: string; headlines: string[]; descriptions: string[]; path1: string; path2: string;
}

// ── formatting ───────────────────────────────────────────────────────────────
export const fmtMoney = (amount: number | null | undefined, currency?: string | null) => {
  if (amount == null || !Number.isFinite(amount)) return "—";
  try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: currency || "INR", maximumFractionDigits: 2 }).format(amount); }
  catch { return amount.toFixed(2); }
};
export const fmtInt = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "—" : new Intl.NumberFormat("en-IN").format(Math.round(n)));
export const fmtNum = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "—" : new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(n));
export const fmtPct = (ctr: number | null | undefined) => (ctr == null || !Number.isFinite(ctr) ? "—" : `${(ctr * 100).toFixed(2)}%`);
export const fmtDateTime = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
};

export const STATUS_STYLES: Record<string, string> = {
  ENABLED: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
  PAUSED: "bg-muted text-muted-foreground",
  REMOVED: "bg-destructive/10 text-destructive",
  draft: "bg-muted text-muted-foreground",
  validated: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
  publishing: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
  published: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
  failed: "bg-destructive/10 text-destructive",
};
export const statusLabel = (s: string) => ({ ENABLED: "Enabled", PAUSED: "Paused", REMOVED: "Removed", draft: "Draft", validated: "Checked with Google", publishing: "Publishing…", published: "Created (paused)", failed: "Failed" } as Record<string, string>)[s] ?? s;

export const RANGE_PRESETS: { value: string; label: string }[] = [
  { value: "TODAY", label: "Today" }, { value: "YESTERDAY", label: "Yesterday" }, { value: "LAST_7_DAYS", label: "Last 7 days" },
  { value: "LAST_30_DAYS", label: "Last 30 days" }, { value: "THIS_MONTH", label: "This month" }, { value: "LAST_MONTH", label: "Last month" }, { value: "CUSTOM", label: "Custom range" },
];

// ── keyword text <-> structured list (Google's own notation: [exact], "phrase", plain = broad) ──
export function parseKeywordLines(text: string): { text: string; match_type: MatchType }[] {
  const out: { text: string; match_type: MatchType }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("[") && line.endsWith("]") && line.length > 2) out.push({ text: line.slice(1, -1), match_type: "EXACT" });
    else if (line.startsWith('"') && line.endsWith('"') && line.length > 2) out.push({ text: line.slice(1, -1), match_type: "PHRASE" });
    else out.push({ text: line, match_type: "BROAD" });
  }
  return out;
}
export function keywordsToText(list: { text: string; match_type: string }[] | undefined): string {
  return (list ?? []).map(k => (k.match_type === "EXACT" ? `[${k.text}]` : k.match_type === "PHRASE" ? `"${k.text}"` : k.text)).join("\n");
}
export const KNOWN_MATCH_TYPES = MATCH_TYPES;

export const emptySearchForm = (): SearchForm => ({
  name: "", daily_budget: "", bidding_strategy: "MAXIMIZE_CLICKS", max_cpc: "", search_partners: false,
  locations: [], languages: [], keywordsText: "", negativesText: "", final_url: "",
  headlines: ["", "", ""], descriptions: ["", ""], path1: "", path2: "",
});

/** The form as the backend expects it. */
export function formToPayload(f: SearchForm) {
  return {
    name: f.name, daily_budget: f.daily_budget === "" ? null : Number(f.daily_budget), bidding_strategy: f.bidding_strategy,
    max_cpc: f.max_cpc === "" ? null : Number(f.max_cpc), search_partners: f.search_partners, locations: f.locations, languages: f.languages,
    keywords: parseKeywordLines(f.keywordsText), negative_keywords: parseKeywordLines(f.negativesText), final_url: f.final_url,
    headlines: f.headlines, descriptions: f.descriptions, path1: f.path1, path2: f.path2,
  };
}
export function payloadToForm(p: any): SearchForm {
  const base = emptySearchForm();
  if (!p || typeof p !== "object") return base;
  return {
    ...base, name: p.name ?? "", daily_budget: p.daily_budget == null ? "" : String(p.daily_budget), bidding_strategy: p.bidding_strategy ?? base.bidding_strategy,
    max_cpc: p.max_cpc == null ? "" : String(p.max_cpc), search_partners: p.search_partners === true,
    locations: Array.isArray(p.locations) ? p.locations : [], languages: Array.isArray(p.languages) ? p.languages : [],
    keywordsText: keywordsToText(p.keywords), negativesText: keywordsToText(p.negative_keywords), final_url: p.final_url ?? "",
    headlines: Array.isArray(p.headlines) && p.headlines.length ? p.headlines : base.headlines,
    descriptions: Array.isArray(p.descriptions) && p.descriptions.length ? p.descriptions : base.descriptions,
    path1: p.path1 ?? "", path2: p.path2 ?? "",
  };
}

// ── CSV download (plain browser download in the app) ─────────────────────────
export function downloadCsv(filename: string, header: string[], rows: (string | number | null)[][]) {
  const esc = (v: string | number | null) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [header, ...rows].map(r => r.map(esc).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}
