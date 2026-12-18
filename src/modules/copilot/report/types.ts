// Report JSON produced by supabase/functions/copilot-agent/services/salesReport.ts
// and embedded in an assistant message as a fenced ```copilot-report``` block.
// Keep this file in step with the types there.
export type Tone = "good" | "bad" | "warn" | "muted" | "neutral";

export interface ReportCell {
  t: string;
  sub?: string;
  tone?: Tone;
  pill?: boolean;
  bold?: boolean;
  /** 0..1 bar length drawn above the value (current period). */
  bar?: number;
  /** 0..1 second, grey bar (baseline). */
  bar2?: number;
}

export interface ReportColumn {
  label: string;
  align?: "left" | "right";
  /** Relative width weight; defaults to 1. */
  w?: number;
}

export interface ReportTable {
  heading?: string;
  intro?: string;
  columns: ReportColumn[];
  rows: ReportCell[][];
}

export interface ReportCallout {
  tone: "good" | "bad" | "warn";
  title: string;
  lines: string[];
}

export interface ReportSection {
  title: string;
  intro?: string;
  tables: ReportTable[];
  callout?: ReportCallout;
}

export interface ReportKpi {
  value: string;
  label: string;
  note: string;
  tone: Tone;
}

export interface SalesReport {
  kind: "sales_report";
  version: 1;
  company: string | null;
  title: string;
  subtitle: string;
  scopeLabel: string;
  sourceLine: string;
  periodLine: string;
  baselineLine: string;
  generatedAt: string;
  fileName: string;
  kpis: ReportKpi[];
  callouts: ReportCallout[];
  sections: ReportSection[];
}
