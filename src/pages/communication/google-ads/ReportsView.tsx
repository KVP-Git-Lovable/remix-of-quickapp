import { useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { downloadCsv, fmtInt, fmtMoney, fmtNum, fmtPct, okData, type CampaignRow, type Metrics, type Range } from "./lib";
import { Note, QueryState, RangeFilter, rangeReady, useReports } from "./ui";

type Kind = "campaign" | "daily" | "search_terms";
interface Data { range: { from: string; to: string }; currency: string | null; kind: Kind; rows: any[] }
const KINDS: { value: Kind; label: string }[] = [{ value: "campaign", label: "Campaign performance" }, { value: "daily", label: "Daily performance" }, { value: "search_terms", label: "Search terms" }];

const metricHeaders = ["Impressions", "Clicks", "CTR", "Spend", "Conversions", "Avg. CPC"];
const metricRow = (m: Metrics | null, currency: string | null) => m ? [m.impressions, m.clicks, m.ctr, m.cost, m.conversions, m.average_cpc] : [null, null, null, null, null, null];

export default function ReportsView() {
  const [range, setRange] = useState<Range>({ preset: "LAST_30_DAYS" });
  const [kind, setKind] = useState<Kind>("campaign");
  const q = useReports<Data>("report", { action: "report", report: kind, range }, rangeReady(range));

  const exportCsv = (d: Data) => {
    const lead = kind === "campaign" ? ["Campaign", "Type", "Status"] : kind === "daily" ? ["Date"] : ["Search term", "Campaign", "Ad group"];
    const rows = d.rows.map((r: any) => [
      ...(kind === "campaign" ? [r.name, r.type_label, r.status] : kind === "daily" ? [r.date] : [r.term, r.campaign, r.ad_group]),
      ...metricRow(kind === "campaign" ? r.metrics : r, d.currency),
    ]);
    downloadCsv(`google-ads-${kind}-${d.range.from}-to-${d.range.to}.csv`, [...lead, ...metricHeaders], rows);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Reports</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={kind} onValueChange={(v) => setKind(v as Kind)}>
            <SelectTrigger className="w-52 h-9"><SelectValue /></SelectTrigger>
            <SelectContent>{KINDS.map(k => <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>)}</SelectContent>
          </Select>
          <RangeFilter value={range} onChange={setRange} />
          <Button variant="outline" size="sm" className="h-9" onClick={() => q.refetch()} disabled={q.isFetching}><RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${q.isFetching ? "animate-spin" : ""}`} />Refresh</Button>
          {okData(q.data) && <Button variant="outline" size="sm" className="h-9" onClick={() => exportCsv(okData(q.data))}><Download className="h-3.5 w-3.5 mr-1.5" />CSV</Button>}
        </div>
      </div>
      <QueryState query={q}>
        {(d) => (
          <>
            <p className="text-xs text-muted-foreground">{d.range.from} to {d.range.to} (account time zone)</p>
            <Card><CardContent className="p-0 overflow-x-auto">
              {d.rows.length === 0 ? <p className="text-sm text-muted-foreground p-6 text-center">Google returned no rows for this report and period.</p> : (
                <Table>
                  <TableHeader><TableRow>
                    {kind === "campaign" && <><TableHead>Campaign</TableHead><TableHead>Type</TableHead></>}
                    {kind === "daily" && <TableHead>Date</TableHead>}
                    {kind === "search_terms" && <><TableHead>Search term</TableHead><TableHead>Campaign</TableHead></>}
                    {["Impr.", "Clicks", "CTR", "Spend", "Conv.", "Avg. CPC"].map(h => <TableHead key={h} className="text-right">{h}</TableHead>)}
                  </TableRow></TableHeader>
                  <TableBody>
                    {d.rows.map((r: CampaignRow & any, i: number) => {
                      const m: Metrics | null = kind === "campaign" ? r.metrics : r;
                      return (
                        <TableRow key={i}>
                          {kind === "campaign" && <><TableCell className="font-medium">{r.name}</TableCell><TableCell>{r.type_label}</TableCell></>}
                          {kind === "daily" && <TableCell className="font-medium">{r.date}</TableCell>}
                          {kind === "search_terms" && <><TableCell className="font-medium">{r.term}</TableCell><TableCell>{r.campaign}</TableCell></>}
                          <TableCell className="text-right tabular-nums">{m ? fmtInt(m.impressions) : "—"}</TableCell>
                          <TableCell className="text-right tabular-nums">{m ? fmtInt(m.clicks) : "—"}</TableCell>
                          <TableCell className="text-right tabular-nums">{m ? fmtPct(m.ctr) : "—"}</TableCell>
                          <TableCell className="text-right tabular-nums">{m ? fmtMoney(m.cost, d.currency) : "—"}</TableCell>
                          <TableCell className="text-right tabular-nums">{m ? fmtNum(m.conversions) : "—"}</TableCell>
                          <TableCell className="text-right tabular-nums">{m ? fmtMoney(m.average_cpc, d.currency) : "—"}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent></Card>
            {kind === "search_terms" && <Note>Search terms show the first 200 by impressions.</Note>}
          </>
        )}
      </QueryState>
    </div>
  );
}
