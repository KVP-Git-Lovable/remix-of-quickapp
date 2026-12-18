// Who sees a Demand Gen ad besides place and language: age groups, genders and interests.
// Everything ticked (the default) means no restriction. Anything unticked is excluded by Google. Interests narrow the ad to people interested in them.
// The server and Google's own check repeat every rule; this screen only helps the admin see the choices.
import { useState } from "react";
import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { AGE_RANGES, GENDERS, allAudience, type AudiencePayload } from "../../../../supabase/functions/_shared/google-ads-demandgen";
import { callCampaigns, isFail, okData } from "./lib";
import { DataNotice, Note } from "./ui";
import { useQuery } from "@tanstack/react-query";
import type { ApiResult } from "./lib";

interface Interest { id: string; name: string; type: string }

function InterestPicker({ value, onChange, disabled }: { value: { id: string; name: string }[]; onChange: (v: { id: string; name: string }[]) => void; disabled?: boolean }) {
  const [filter, setFilter] = useState("");
  const q = useQuery<ApiResult<{ interests: Interest[] }>>({
    queryKey: ["gads", "interests"], queryFn: () => callCampaigns<{ interests: Interest[] }>({ action: "interests_list" }), refetchOnWindowFocus: false, retry: false, staleTime: 3600_000,
  });
  const all = okData(q.data)?.interests ?? [];
  const f = filter.trim().toLowerCase();
  const shown = f.length >= 2 ? all.filter(i => i.name.toLowerCase().includes(f)).slice(0, 15) : [];
  return (
    <div className="space-y-2">
      {isFail(q.data) && <DataNotice result={q.data} title="Interest list unavailable" />}
      {q.isLoading && <p className="text-sm text-muted-foreground">Loading interests from Google…</p>}
      {all.length > 0 && <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search an interest, for example cooking or travel" aria-label="Search interests" disabled={disabled} />}
      {shown.length > 0 && (
        <div className="rounded border divide-y max-h-48 overflow-auto">
          {shown.map(i => (
            <button key={i.id} type="button" className="flex w-full items-center justify-between gap-2 p-2 text-left text-sm hover:bg-muted" disabled={disabled}
              onClick={() => { if (!value.some(v => v.id === i.id)) onChange([...value, { id: i.id, name: i.name }]); setFilter(""); }}>
              <span>{i.name}</span><span className="text-xs text-muted-foreground">{i.type === "IN_MARKET" ? "ready to buy" : "long-term interest"}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {value.map(i => <Badge key={i.id} variant="secondary" className="gap-1">{i.name}<button type="button" aria-label={`Remove ${i.name}`} onClick={() => onChange(value.filter(v => v.id !== i.id))} disabled={disabled}><X className="h-3 w-3" /></button></Badge>)}
      </div>
    </div>
  );
}

export default function AudiencePicker({ value, onChange, disabled, error }: { value: AudiencePayload; onChange: (v: AudiencePayload) => void; disabled?: boolean; error?: (field: string) => string | undefined }) {
  const toggle = (list: string[], item: string, on: boolean) => (on ? [...list, item] : list.filter(x => x !== item));
  const narrowed = value.ages.length < AGE_RANGES.length || value.genders.length < GENDERS.length || value.interests.length > 0;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <p className="text-sm font-medium">Age groups</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {AGE_RANGES.map(([id, label]) => (
            <label key={id} className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={value.ages.includes(id)} disabled={disabled} aria-label={`Age ${label}`} onCheckedChange={(on) => onChange({ ...value, ages: AGE_RANGES.map(a => a[0]).filter(a => (a === id ? on === true : value.ages.includes(a))) })} />{label}
            </label>
          ))}
        </div>
        {error?.("audience.ages") && <p className="text-xs text-destructive">{error("audience.ages")}</p>}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">Gender</p>
        <div className="flex flex-wrap gap-4">
          {GENDERS.map(([id, label]) => (
            <label key={id} className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={value.genders.includes(id)} disabled={disabled} aria-label={`Gender ${label}`} onCheckedChange={(on) => onChange({ ...value, genders: GENDERS.map(g => g[0]).filter(g => (g === id ? on === true : value.genders.includes(g))) })} />{label}
            </label>
          ))}
        </div>
        {error?.("audience.genders") && <p className="text-xs text-destructive">{error("audience.genders")}</p>}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">Interests (optional)</p>
        <InterestPicker value={value.interests} onChange={(v) => onChange({ ...value, interests: v })} disabled={disabled} />
        {error?.("audience.interests") && <p className="text-xs text-destructive">{error("audience.interests")}</p>}
      </div>
      <Note>{narrowed ? "This narrows who can see the ad. Google's check on the Review step confirms it accepts these choices." : "Everything is selected, so the ad is not narrowed by age, gender or interest."}</Note>
      {narrowed && <button type="button" className="text-xs underline text-muted-foreground" disabled={disabled} onClick={() => onChange(allAudience())}>Reset to everyone</button>}
    </div>
  );
}
