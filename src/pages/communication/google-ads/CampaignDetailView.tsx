import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CampaignActionDialog, type ActionTarget } from "./CampaignActions";
import DemandGenAdEditor from "./DemandGenAdEditor";
import { fmtInt, fmtMoney, okData, type CampaignRow, type Metrics, type Range } from "./lib";
import { DataNotice, MetricTiles, QueryState, RangeFilter, StatusBadge, metricCells, rangeReady, useAccount, useReports } from "./ui";

type Part<T> = { ok: boolean; data?: T; error?: string };
interface Detail {
  range: { from: string; to: string }; currency: string | null; campaign: CampaignRow;
  metrics: Part<Metrics>; daily: Part<(Metrics & { date: string })[]>;
  ad_groups: Part<{ id: string; name: string; status: string; metrics: Metrics | null }[]>;
  ads: Part<{ id: string; status: string; strength: string | null; approval: string | null; final_urls: string[]; headlines: string[]; descriptions: string[]; ad_group: string }[]>;
  keywords: Part<{ text: string; match_type: string; negative: boolean; status: string; ad_group: string }[]>;
  targeting: Part<{ locations: { resource: string; name: string | null }[]; languages: string[]; negative_keywords: { text: string; match_type: string }[] }>;
}

const Unavailable = ({ error, title }: { error: string; title: string }) => <DataNotice result={{ ok: false, error }} title={title} />;

export default function CampaignDetailView({ campaignId, onBack }: { campaignId: string; onBack: () => void }) {
  const qc = useQueryClient();
  const [range, setRange] = useState<Range>({ preset: "LAST_30_DAYS" });
  const [action, setAction] = useState<ActionTarget | null>(null);
  const [editingAd, setEditingAd] = useState(false);
  const account = useAccount();
  const acc = okData(account.data);
  const canManage = acc?.capabilities.can_manage === true;
  const q = useReports<Detail>("campaign", { action: "campaign", campaign_id: campaignId, range }, rangeReady(range));

  if (editingAd) return <DemandGenAdEditor campaignId={campaignId} onBack={() => setEditingAd(false)} onDone={() => qc.invalidateQueries({ queryKey: ["gads"] })} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" />Campaigns</Button>
        <div className="flex items-center gap-2">
          <RangeFilter value={range} onChange={setRange} />
          <Button variant="outline" size="sm" className="h-9" onClick={() => q.refetch()} disabled={q.isFetching}><RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${q.isFetching ? "animate-spin" : ""}`} />Refresh</Button>
        </div>
      </div>

      <QueryState query={q}>
        {(d) => (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">{d.campaign.name}</h2>
                <div className="flex flex-wrap items-center gap-2 mt-1 text-sm text-muted-foreground">
                  <StatusBadge status={d.campaign.status} /><span>{d.campaign.type_label}</span>
                  <span>· Daily budget {fmtMoney(d.campaign.daily_budget, d.currency)}{d.campaign.budget_shared ? " (shared budget)" : ""}</span>
                  {d.campaign.bidding && <span>· {d.campaign.bidding.replace(/_/g, " ").toLowerCase()}</span>}
                </div>
              </div>
              {canManage && d.campaign.status !== "REMOVED" && (
                <div className="flex gap-2">
                  {d.campaign.status === "PAUSED" && <Button size="sm" variant="destructive" onClick={() => setAction({ mode: "enable", campaign: d.campaign })}>Enable…</Button>}
                  {d.campaign.status === "ENABLED" && <Button size="sm" variant="outline" onClick={() => setAction({ mode: "pause", campaign: d.campaign })}>Pause</Button>}
                  {!d.campaign.budget_shared && <Button size="sm" variant="outline" onClick={() => setAction({ mode: "budget", campaign: d.campaign })}>Change budget…</Button>}
                  {d.campaign.type === "DEMAND_GEN" && <Button size="sm" variant="outline" onClick={() => setEditingAd(true)}>Edit ad content…</Button>}
                </div>
              )}
            </div>

            {d.metrics.ok ? <MetricTiles m={d.metrics.data} currency={d.currency} /> : <Unavailable error={d.metrics.error} title="Performance unavailable" />}

            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Clicks and spend by day</CardTitle></CardHeader>
              <CardContent>
                {!d.daily.ok ? <Unavailable error={d.daily.error} title="Daily trend unavailable" />
                  : d.daily.data.length === 0 ? <p className="text-sm text-muted-foreground py-4 text-center">No daily data for this period.</p>
                  : (
                    <div className="h-56 w-full">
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
              <CardHeader className="pb-2"><CardTitle className="text-sm">Ad groups</CardTitle></CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                {!d.ad_groups.ok ? <div className="p-4"><Unavailable error={d.ad_groups.error} title="Ad groups unavailable" /></div> : d.ad_groups.data.length === 0 ? <p className="text-sm text-muted-foreground p-4">No ad groups.</p> : (
                  <Table>
                    <TableHeader><TableRow><TableHead>Ad group</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Impr.</TableHead><TableHead className="text-right">Clicks</TableHead><TableHead className="text-right">CTR</TableHead><TableHead className="text-right">Spend</TableHead><TableHead className="text-right">Conv.</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {d.ad_groups.data.map(g => (
                        <TableRow key={g.id}><TableCell className="font-medium">{g.name}</TableCell><TableCell><StatusBadge status={g.status} /></TableCell>
                          {metricCells(g.metrics, d.currency).map((v, i) => <TableCell key={i} className="text-right tabular-nums">{v}</TableCell>)}</TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Ads</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                {!d.ads.ok ? <Unavailable error={d.ads.error} title="Ads unavailable" /> : d.ads.data.length === 0 ? <p className="text-sm text-muted-foreground">No ads.</p> : d.ads.data.map(ad => (
                  <div key={ad.id} className="rounded border p-3 space-y-1 text-sm">
                    <div className="flex flex-wrap items-center gap-2"><StatusBadge status={ad.status} />{ad.approval && <Badge variant="outline">{ad.approval.replace(/_/g, " ").toLowerCase()}</Badge>}{ad.strength && <Badge variant="outline">strength: {ad.strength.replace(/_/g, " ").toLowerCase()}</Badge>}<span className="text-xs text-muted-foreground">{ad.ad_group}</span></div>
                    <p className="font-medium">{ad.headlines.join(" · ") || "(no headlines returned)"}</p>
                    <p className="text-muted-foreground">{ad.descriptions.join(" ")}</p>
                    {ad.final_urls[0] && <p className="text-xs text-primary break-all">{ad.final_urls[0]}</p>}
                  </div>
                ))}
              </CardContent>
            </Card>

            <div className="grid md:grid-cols-2 gap-4">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Keywords</CardTitle></CardHeader>
                <CardContent className="space-y-1 text-sm">
                  {!d.keywords.ok ? <Unavailable error={d.keywords.error} title="Keywords unavailable" /> : d.keywords.data.length === 0 ? <p className="text-muted-foreground">No keywords.</p> : d.keywords.data.map((k, i) => (
                    <div key={i} className="flex items-center justify-between gap-2"><span className={k.negative ? "text-destructive" : ""}>{k.negative ? "− " : ""}{k.text}</span><span className="text-xs text-muted-foreground">{k.match_type?.toLowerCase()}</span></div>
                  ))}
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Targeting</CardTitle></CardHeader>
                <CardContent className="space-y-2 text-sm">
                  {!d.targeting.ok ? <Unavailable error={d.targeting.error} title="Targeting unavailable" /> : (
                    <>
                      <div><p className="text-xs uppercase text-muted-foreground">Locations</p>{d.targeting.data.locations.length === 0 ? <p className="text-muted-foreground">None set</p> : d.targeting.data.locations.map((l, i) => <p key={i}>{l.name ?? l.resource}</p>)}</div>
                      <div><p className="text-xs uppercase text-muted-foreground">Languages</p>{d.targeting.data.languages.length === 0 ? <p className="text-muted-foreground">None set</p> : d.targeting.data.languages.map((l, i) => <p key={i}>{l}</p>)}</div>
                      {d.targeting.data.negative_keywords.length > 0 && <div><p className="text-xs uppercase text-muted-foreground">Campaign negative keywords</p>{d.targeting.data.negative_keywords.map((k, i) => <p key={i}>− {k.text} <span className="text-xs text-muted-foreground">{k.match_type?.toLowerCase()}</span></p>)}</div>}
                    </>
                  )}
                </CardContent>
              </Card>
            </div>

            <CampaignActionDialog target={action} onClose={() => setAction(null)} currency={d.currency} limit={acc?.daily_budget_limit ?? null}
              onDone={() => { qc.invalidateQueries({ queryKey: ["gads"] }); }} />
          </div>
        )}
      </QueryState>
    </div>
  );
}
