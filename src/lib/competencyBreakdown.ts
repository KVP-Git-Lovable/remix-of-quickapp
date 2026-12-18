/** Reads the stored score breakdown (raw_metrics.components) for display. */
export interface BreakdownComponent {
  key: string;
  label: string;
  how: string;
  value: string;
  earned: number;
  max: number;
  applicable: boolean;
}

export interface BreakdownAnalysis {
  hasBreakdown: boolean;
  noData: boolean;
  note?: string;
  counted: BreakdownComponent[];
  notCounted: BreakdownComponent[];
  earned: number;
  available: number;
  /** Counted components ordered by points lost, biggest first. */
  losingMost: (BreakdownComponent & { lost: number; percent: number })[];
  period?: { start: string; end: string; baseline_start: string; baseline_end: string };
  headline: [string, number | string][];
}

const INTERNAL = new Set(["components", "no_data", "note", "error", "period", "scoring_version", "code"]);

export function analyzeBreakdown(raw: Record<string, any> | null | undefined): BreakdownAnalysis {
  const r = raw ?? {};
  const all: BreakdownComponent[] = Array.isArray(r.components) ? r.components : [];
  const counted = all.filter((c) => c.applicable);
  const notCounted = all.filter((c) => !c.applicable);
  const earned = Math.round(counted.reduce((s, c) => s + Number(c.earned || 0), 0) * 100) / 100;
  const available = counted.reduce((s, c) => s + Number(c.max || 0), 0);
  const losingMost = counted
    .map((c) => ({ ...c, lost: Math.round((c.max - c.earned) * 100) / 100, percent: c.max > 0 ? Math.round((c.earned / c.max) * 100) : 0 }))
    .filter((c) => c.lost > 0.009)
    .sort((a, b) => b.lost - a.lost);
  const headline = Object.entries(r).filter(([k, v]) => !INTERNAL.has(k) && (typeof v === "number" || typeof v === "string")) as [string, number | string][];
  return {
    hasBreakdown: all.length > 0,
    noData: r.no_data === true,
    note: typeof r.note === "string" ? r.note : typeof r.error === "string" ? r.error : undefined,
    counted, notCounted, earned, available, losingMost,
    period: r.period,
    headline,
  };
}
