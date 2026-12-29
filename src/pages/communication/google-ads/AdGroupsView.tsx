import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type Metrics, type Range } from "./lib";
import { Note, QueryState, RangeFilter, StatusBadge, metricCells, rangeReady, useReports } from "./ui";

interface Data { currency: string | null; truncated: boolean; ad_groups: { id: string; name: string; status: string; type: string; campaign_id: string; campaign_name: string; metrics: Metrics | null }[] }

export default function AdGroupsView({ onOpenCampaign }: { onOpenCampaign: (id: string) => void }) {
  const [range, setRange] = useState<Range>({ preset: "LAST_30_DAYS" });
  const q = useReports<Data>("ad_groups", { action: "ad_groups", range }, rangeReady(range));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Ad groups</h2>
        <div className="flex items-center gap-2">
          <RangeFilter value={range} onChange={setRange} />
          <Button variant="outline" size="sm" className="h-9" onClick={() => q.refetch()} disabled={q.isFetching}><RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${q.isFetching ? "animate-spin" : ""}`} />Refresh</Button>
        </div>
      </div>
      <QueryState query={q}>
        {(d) => (
          <Card><CardContent className="p-0 overflow-x-auto">
            {d.ad_groups.length === 0 ? <p className="text-sm text-muted-foreground p-6 text-center">No ad groups in this Google Ads account.</p> : (
              <Table>
                <TableHeader><TableRow><TableHead>Ad group</TableHead><TableHead>Campaign</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Impr.</TableHead><TableHead className="text-right">Clicks</TableHead><TableHead className="text-right">CTR</TableHead><TableHead className="text-right">Spend</TableHead><TableHead className="text-right">Conv.</TableHead></TableRow></TableHeader>
                <TableBody>
                  {d.ad_groups.map(g => (
                    <TableRow key={g.id}>
                      <TableCell className="font-medium">{g.name}</TableCell>
                      <TableCell><button type="button" className="hover:underline text-left" onClick={() => onOpenCampaign(g.campaign_id)}>{g.campaign_name}</button></TableCell>
                      <TableCell><StatusBadge status={g.status} /></TableCell>
                      {metricCells(g.metrics, d.currency).map((v, i) => <TableCell key={i} className="text-right tabular-nums">{v}</TableCell>)}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent></Card>
        )}
      </QueryState>
      <QueryState query={q}>{(d) => (d.truncated ? <Note>Only the first results are shown.</Note> : null)}</QueryState>
    </div>
  );
}
