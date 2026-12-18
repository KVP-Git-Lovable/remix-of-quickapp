import { RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Note, QueryState, StatusBadge, useReports } from "./ui";

interface Data { truncated: boolean; ads: { id: string; type: string; status: string; strength: string | null; approval: string | null; final_urls: string[]; headlines: string[]; descriptions: string[]; ad_group: string; campaign_id: string; campaign_name: string }[] }

export default function AdsView({ onOpenCampaign }: { onOpenCampaign: (id: string) => void }) {
  const q = useReports<Data>("ads", { action: "ads" });
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Ads &amp; creatives</h2>
          <p className="text-sm text-muted-foreground">The ads that exist in your Google Ads account, as Google returns them.</p>
        </div>
        <Button variant="outline" size="sm" className="h-9" onClick={() => q.refetch()} disabled={q.isFetching}><RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${q.isFetching ? "animate-spin" : ""}`} />Refresh</Button>
      </div>
      <QueryState query={q}>
        {(d) => d.ads.length === 0 ? (
          <Card><CardContent className="p-6 text-sm text-muted-foreground text-center">There are no ads in this Google Ads account yet.</CardContent></Card>
        ) : (
          <div className="grid lg:grid-cols-2 gap-3">
            {d.ads.map(ad => (
              <Card key={ad.id}><CardContent className="p-4 space-y-1.5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={ad.status} />
                  <Badge variant="outline">{(ad.type ?? "AD").replace(/_/g, " ").toLowerCase()}</Badge>
                  {ad.approval && <Badge variant="outline">{ad.approval.replace(/_/g, " ").toLowerCase()}</Badge>}
                  {ad.strength && <Badge variant="outline">strength: {ad.strength.replace(/_/g, " ").toLowerCase()}</Badge>}
                </div>
                <p className="font-medium">{ad.headlines.length ? ad.headlines.join(" · ") : "No text headlines (image or video creative)"}</p>
                {ad.descriptions.length > 0 && <p className="text-muted-foreground">{ad.descriptions.join(" ")}</p>}
                {ad.final_urls[0] && <p className="text-xs text-primary break-all">{ad.final_urls[0]}</p>}
                <p className="text-xs text-muted-foreground"><button type="button" className="hover:underline" onClick={() => onOpenCampaign(ad.campaign_id)}>{ad.campaign_name}</button> › {ad.ad_group}</p>
              </CardContent></Card>
            ))}
          </div>
        )}
      </QueryState>
      <QueryState query={q}>{(d) => (d.truncated ? <Note>Only the first results are shown.</Note> : null)}</QueryState>
      <Note>Image and video creatives for Display, Demand Gen and YouTube will appear here once those ad types are built.</Note>
    </div>
  );
}
