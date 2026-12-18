import { format, parseISO } from "date-fns";
import { AlertTriangle, Calculator, CircleSlash, TrendingDown } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { analyzeBreakdown } from "@/lib/competencyBreakdown";

interface Props {
  rawMetrics: Record<string, any> | null | undefined;
  score: number;
  weightage: number;
}

const fmtDate = (d?: string) => (d ? format(parseISO(d), "d MMM yyyy") : "");
const fmtMonth = (d?: string) => (d ? format(parseISO(d), "MMM yyyy") : "");
const label = (k: string) => k.replace(/_/g, " ");

export function CompetencyMetricsOverview({ rawMetrics, score, weightage }: Props) {
  const a = analyzeBreakdown(rawMetrics);

  if (!a.hasBreakdown) {
    return (
      <div className="space-y-3">
        {a.note && (
          <p className="text-sm text-muted-foreground flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            {a.note === "Unknown competency code"
              ? "This score was a placeholder from an older calculation. The detailed breakdown will appear after the next monthly calculation."
              : a.note}
          </p>
        )}
        {a.headline.length > 0 && (
          <div className="grid grid-cols-2 gap-2">
            {a.headline.map(([k, v]) => (
              <div key={k} className="rounded-lg bg-muted p-3">
                <p className="text-xs text-muted-foreground capitalize">{label(k)}</p>
                <p className="text-base font-semibold">{typeof v === "number" ? v.toLocaleString("en-IN") : v}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const weakest = a.losingMost[0];

  return (
    <div className="space-y-5">
      {/* Headline metrics */}
      {a.headline.length > 0 && (
        <div>
          <h4 className="font-semibold mb-2">Your month at a glance</h4>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {a.headline.slice(0, 6).map(([k, v]) => (
              <div key={k} className="rounded-lg bg-muted p-3">
                <p className="text-xs text-muted-foreground capitalize">{label(k)}</p>
                <p className="text-base font-semibold">
                  {typeof v === "number" ? v.toLocaleString("en-IN") : v}
                  {/rate|coverage/.test(k) && typeof v === "number" ? "%" : ""}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Most failing */}
      {a.noData ? (
        <div className="rounded-lg border p-3 text-sm text-muted-foreground flex items-start gap-2">
          <CircleSlash className="h-4 w-4 mt-0.5 shrink-0" />
          {a.note || "No activity recorded this month"} — this competency is left out of your overall score.
        </div>
      ) : weakest ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-destructive">
            <TrendingDown className="h-4 w-4" />
            Where you're losing the most points
          </div>
          <div className="space-y-1.5">
            {a.losingMost.slice(0, 3).map((c, i) => (
              <div key={c.key} className="text-sm">
                <div className="flex justify-between gap-2">
                  <span className={i === 0 ? "font-medium" : ""}>{c.label}</span>
                  <span className="text-muted-foreground whitespace-nowrap">−{c.lost} pts</span>
                </div>
                <p className="text-xs text-muted-foreground">{c.value}</p>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="rounded-lg border p-3 text-sm">Full marks on every part of this competency this month.</div>
      )}

      {/* Score calculation */}
      <div>
        <h4 className="font-semibold mb-2 flex items-center gap-2">
          <Calculator className="h-4 w-4" />
          How your score is calculated
        </h4>
        <div className="space-y-3">
          {a.counted.map((c) => (
            <div key={c.key} className="rounded-lg border p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{c.label}</span>
                <span className="text-sm font-semibold whitespace-nowrap">{c.earned} / {c.max} pts</span>
              </div>
              <Progress value={c.max ? (c.earned / c.max) * 100 : 0} className="h-1.5" />
              <p className="text-xs">{c.value}</p>
              <p className="text-xs text-muted-foreground">{c.how}</p>
            </div>
          ))}
          {a.notCounted.map((c) => (
            <div key={c.key} className="rounded-lg border border-dashed p-3 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-muted-foreground">{c.label}</span>
                <Badge variant="outline" className="text-xs">Not counted</Badge>
              </div>
              <p className="text-xs text-muted-foreground">No data this month, so these {c.max} points were left out rather than counted against you. {c.how}</p>
            </div>
          ))}
        </div>

        {!a.noData && (
          <div className="mt-3 rounded-lg bg-muted p-3 text-sm space-y-1">
            <p>
              <span className="font-medium">Score</span> = points earned ÷ points available = {a.earned} ÷ {a.available} ={" "}
              <span className="font-semibold">{Math.round(score)}%</span>
            </p>
            <p className="text-xs text-muted-foreground">
              This competency carries {weightage}% weight in your overall score.
            </p>
          </div>
        )}
        {a.period && (
          <p className="mt-2 text-xs text-muted-foreground">
            Based on activity from {fmtDate(a.period.start)} to {fmtDate(a.period.end)}. "Your 3-month average" uses{" "}
            {fmtMonth(a.period.baseline_start)} – {fmtMonth(a.period.baseline_end)}.
          </p>
        )}
      </div>
    </div>
  );
}
