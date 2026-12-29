import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtInt, fmtMoney, okData, type CampaignRow, type Metrics, type Range } from "./lib";
import { DataNotice, MetricTiles, Note, QueryState, RangeFilter, StatusBadge, rangeReady, useAccount, useReports } from "./ui";

type Section<T> = { ok: boolean; data?: T; error?: string; details?: string[] };
interface DashboardData {
  range: { preset: string; from: string; to: string };
  currency: string | null;
  totals: Section<Metrics>;
  daily: Section<(Metrics & { date: string })[]>;
  campaigns: Section<{ counts: { total: number; enabled: number; paused: number }; top: CampaignRow[] }>;
}

export default function DashboardView({ onOpenCampaign, onGoto }: { onOpenCampaign: (id: string) => void; onGoto: (section: string) => void }) {
  const [range, setRange] = useState<Range>({ preset: "LAST_30_DAYS" });
  const account = useAccount();
  const dash = useReports<DashboardData>("dashboard", { action: "dashboard", range }, rangeReady(range));

  const acc = okData(account.data);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Dashboard</h2>
          <p className="text-sm text-muted-foreground">
            {acc?.account ? <>Account <span className="font-medium text-foreground">{acc.account.name ?? "(unnamed)"}</span> · {acc.account.currency_code ?? "—"} · {acc.account.time_zone ?? "—"}</> : "Live data from your Google Ads account"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <RangeFilter value={range} onChange={setRange} />
          <Button variant="outline" size="sm" className="h-9" onClick={() => dash.refetch()} disabled={dash.isFetching}>
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${dash.isFetching ? "animate-spin" : ""}`} />Refresh
          </Button>
        </div>
      </div>

      {acc && !acc.configured && (
        <DataNotice result={{ ok: false, code: "account_not_set", message: "No Google Ads account is selected yet. An admin can choose it in Settings." }} title="Account not selected" />
      )}

      <QueryState query={dash}>
        {(d) => (
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">Showing {d.range.from} to {d.range.to} (account time zone). Figures come straight from Google Ads.</p>

            {d.totals.ok ? (
              <>
                <MetricTiles m={d.totals.data} currency={d.currency} />
                {d.totals.data.impressions === 0 && d.totals.data.clicks === 0 && (
                  <Note>No impressions or clicks were recorded in this period. If billing is not active on the Google Ads account, ads cannot run, so this is expected until it is.</Note>
                )}
              </>
            ) : <DataNotice result={{ ok: false, error: d.totals.error, details: d.totals.details }} title="Performance totals unavailable" />}

            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Clicks and spend by day</CardTitle></CardHeader>
              <CardContent>
                {!d.daily.ok ? <DataNotice result={{ ok: false, error: d.daily.error, details: d.daily.details }} title="Daily trend unavailable" />
                  : d.daily.data.length === 0 ? <p className="text-sm text-muted-foreground py-6 text-center">Google returned no daily data for this period.</p>
                  : (
                    <div className="h-64 w-full">
                      <ResponsiveContainer>
                        <LineChart data={d.daily.data} margin={{ top: 5, right: 12, bottom: 5, left: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                          <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(v: string) => v.slice(5)} />
                          <YAxis yAxisId="left" tick={{ fontSize: 11 }} allowDecimals={false} />
                          <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11 }} />
                          <Tooltip formatter={(value: number, name: string) => (name === "Spend" ? fmtMoney(value, d.currency) : fmtInt(value))} />
                          <Legend wrapperStyle={{ fontSize: 12 }} />
                          <Line yAxisId="left" type="monotone" dataKey="clicks" name="Clicks" stroke="hsl(var(--primary))" strokeWidth={2} dot={false} />
                          <Line yAxisId="right" type="monotone" dataKey="cost" name="Spend" stroke="hsl(var(--accent-foreground))" strokeWidth={2} dot={false} />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
                <CardTitle className="text-sm">Campaigns</CardTitle>
                <Button variant="ghost" size="sm" onClick={() => onGoto("campaigns")}>See all</Button>
              </CardHeader>
              <CardContent className="space-y-3">
                {!d.campaigns.ok ? <DataNotice result={{ ok: false, error: d.campaigns.error, details: d.campaigns.details }} title="Campaigns unavailable" /> : (
                  <>
                    <div className="flex flex-wrap gap-2 text-xs">
                      <Badge variant="outline">{d.campaigns.data.counts.total} total</Badge>
                      <Badge variant="outline" className="border-transparent bg-green-100 text-green-800">{d.campaigns.data.counts.enabled} enabled</Badge>
                      <Badge variant="outline" className="border-transparent bg-muted text-muted-foreground">{d.campaigns.data.counts.paused} paused</Badge>
                    </div>
                    {d.campaigns.data.counts.total === 0 ? (
                      <p className="text-sm text-muted-foreground">This Google Ads account has no campaigns yet. Create one from “Create Campaign”.</p>
                    ) : d.campaigns.data.top.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No campaign has spend data in this period.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <Table>
                          <TableHeader><TableRow><TableHead>Top campaigns by spend</TableHead><TableHead>Type</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Clicks</TableHead><TableHead className="text-right">Spend</TableHead></TableRow></TableHeader>
                          <TableBody>
                            {d.campaigns.data.top.map(c => (
                              <TableRow key={c.id} className="cursor-pointer" onClick={() => onOpenCampaign(c.id)}>
                                <TableCell className="font-medium">{c.name}</TableCell>
                                <TableCell>{c.type_label}</TableCell>
                                <TableCell><StatusBadge status={c.status} /></TableCell>
                                <TableCell className="text-right tabular-nums">{fmtInt(c.metrics?.clicks)}</TableCell>
                                <TableCell className="text-right tabular-nums">{fmtMoney(c.metrics?.cost, d.currency)}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        )}
      </QueryState>
    </div>
  );
}
