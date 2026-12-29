// Small shared pieces: honest "unavailable" notices, status pills, the date filter and metric tiles.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Info } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { RANGE_PRESETS, STATUS_STYLES, callReports, fmtInt, fmtMoney, fmtNum, fmtPct, isFail, statusLabel, type AccountInfo, type ApiOk, type ApiResult, type Metrics, type Range } from "./lib";

/** Reads from google-ads-reports. Cached for a few minutes; the Refresh buttons call refetch. */
export function useReports<T>(key: string, body: Record<string, unknown>, enabled = true) {
  return useQuery<ApiResult<T>>({
    queryKey: ["gads", key, body],
    queryFn: () => callReports<T>(body),
    enabled,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
export const useAccount = () => useReports<AccountInfo>("account", { action: "account" });

const FRIENDLY: Record<string, string> = {
  connector_not_configured: "The Google Ads connection is not set up for this project yet.",
  account_not_set: "No Google Ads account is selected yet.",
  google_error: "Google Ads did not return this data.",
  forbidden: "You do not have permission to see this.",
  network: "Could not reach the server.",
};

/** Shows exactly why data is not available. Nothing is filled in with made-up numbers. */
/** Anything that describes a problem: our own failure envelope, or a section that came back unavailable. */
export interface NoticeInput { ok?: boolean; code?: string; message?: string; error?: string; missing?: string[]; details?: string[]; hint?: string }

export function DataNotice({ result, title }: { result: NoticeInput; title?: string }) {
  const fail = result;
  const message = fail.message ?? fail.error ?? "Data is unavailable.";
  const lead = fail.code ? FRIENDLY[fail.code] : undefined;
  return (
    <Alert variant="destructive" className="text-sm">
      <AlertTriangle className="h-4 w-4" />
      <AlertTitle>{title ?? "Data unavailable"}</AlertTitle>
      <AlertDescription className="space-y-1">
        {lead && lead !== message && <p>{lead}</p>}
        <p>{message}</p>
        {fail.missing && fail.missing.length > 0 && <p>Missing secret{fail.missing.length > 1 ? "s" : ""}: <span className="font-mono">{fail.missing.join(", ")}</span></p>}
        {fail.details && fail.details.length > 0 && <ul className="list-disc pl-5 text-xs">{fail.details.map((d, i) => <li key={i}>{d}</li>)}</ul>}
        {fail.hint && <p className="text-xs">{fail.hint}</p>}
      </AlertDescription>
    </Alert>
  );
}

export function Note({ children }: { children: React.ReactNode }) {
  return <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />{children}</p>;
}

export function QueryState<T>({ query, children, skeleton }: { query: { isLoading: boolean; isError: boolean; data?: ApiResult<T>; error?: unknown }; children: (data: T) => React.ReactNode; skeleton?: React.ReactNode }) {
  if (query.isLoading) return <>{skeleton ?? <div className="space-y-2"><Skeleton className="h-8 w-1/3" /><Skeleton className="h-32 w-full" /></div>}</>;
  if (query.isError || !query.data) return <DataNotice result={{ ok: false, code: "network", message: "Could not load this data. Try again." }} />;
  if (isFail(query.data)) return <DataNotice result={query.data} />;
  return <>{children((query.data as ApiOk<T>).data)}</>;
}

export function StatusBadge({ status }: { status: string }) {
  return <Badge variant="outline" className={cn("border-transparent font-medium", STATUS_STYLES[status])}>{statusLabel(status)}</Badge>;
}

export function RangeFilter({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={value.preset} onValueChange={(preset) => onChange({ ...value, preset })}>
        <SelectTrigger className="w-40 h-9"><SelectValue /></SelectTrigger>
        <SelectContent>{RANGE_PRESETS.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
      </Select>
      {value.preset === "CUSTOM" && (
        <>
          <Input type="date" className="h-9 w-40" value={value.from ?? ""} onChange={(e) => onChange({ ...value, from: e.target.value })} aria-label="From date" />
          <span className="text-xs text-muted-foreground">to</span>
          <Input type="date" className="h-9 w-40" value={value.to ?? ""} onChange={(e) => onChange({ ...value, to: e.target.value })} aria-label="To date" />
        </>
      )}
    </div>
  );
}

/** A range is only sent once a custom range has both dates. */
export const rangeReady = (r: Range) => r.preset !== "CUSTOM" || (!!r.from && !!r.to);

export function MetricTile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card>
      <CardContent className="p-3">
        <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="text-xl font-semibold mt-1 tabular-nums">{value}</p>
        {hint && <p className="text-[11px] text-muted-foreground mt-0.5">{hint}</p>}
      </CardContent>
    </Card>
  );
}

export function MetricTiles({ m, currency }: { m: Metrics; currency: string | null }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2">
      <MetricTile label="Impressions" value={fmtInt(m.impressions)} />
      <MetricTile label="Clicks" value={fmtInt(m.clicks)} />
      <MetricTile label="CTR" value={fmtPct(m.ctr)} />
      <MetricTile label="Spend" value={fmtMoney(m.cost, currency)} />
      <MetricTile label="Conversions" value={fmtNum(m.conversions)} />
      <MetricTile label="Avg. CPC" value={fmtMoney(m.average_cpc, currency)} />
    </div>
  );
}

export const metricCells = (m: Metrics | null, currency: string | null) =>
  m ? [fmtInt(m.impressions), fmtInt(m.clicks), fmtPct(m.ctr), fmtMoney(m.cost, currency), fmtNum(m.conversions)] : ["—", "—", "—", "—", "—"];
