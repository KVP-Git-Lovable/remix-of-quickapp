import { useCallback, useEffect, useMemo, useState } from "react";
import { Layout } from "@/components/Layout";
import { supabase } from "@/integrations/supabase/client";
import { usePermissions } from "@/hooks/usePermissions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  ArrowLeft, Sparkles, MapPin, Route as RouteIcon, Loader2, ChevronDown, ChevronRight,
  Check, Undo2, Download, AlertTriangle, Wand2, ExternalLink, Gauge,
} from "lucide-react";
import { useNavigate } from "react-router-dom";

/* ------------------------------------------------------------------ types */
interface RepOption { id: string; full_name: string; retailers: number }
interface DesignBeat {
  id: string; seq: number;
  suggested_name: string; final_name: string | null; name_source: string | null;
  name_options: string[]; retailer_count: number;
  centre_lat: number | null; centre_lng: number | null;
  span_km: number | null; route_km: number | null;
  localities: { name: string; count: number }[];
  notes: string | null; existing_beat_id: string | null;
  existing_beats?: string[]; google_place?: string | null;
}
interface Stop {
  retailer_id: string; stop_no: number; leg_km: number | null;
  previous_beat_name: string | null; moved: boolean;
  retailers?: { name: string; phone: string | null; latitude: number | null; longitude: number | null };
}
interface Summary {
  retailers_on_book: number; duplicates_excluded: number; unique_shops: number;
  placed_on_map: number; no_gps: number; bad_gps?: number; beats: number;
  feasible: boolean; verdict: string; shortfall: number; add_per_beat_to_reach_min: number;
}

const num = (v: unknown, d = 0) => (v == null || Number.isNaN(Number(v)) ? d : Number(v));

/* ------------------------------------------------------------------ page */
export default function BeatDesigner() {
  const navigate = useNavigate();
  const { can, loading: permsLoading } = usePermissions();
  const mayUse = can("action_beat_designer", "read");
  const mayApply = can("action_beat_designer", "edit");

  const [reps, setReps] = useState<RepOption[]>([]);
  const [ownerId, setOwnerId] = useState<string>("");
  const [beatCount, setBeatCount] = useState(13);
  const [minPerBeat, setMinPerBeat] = useState(50);
  const [maxPerBeat, setMaxPerBeat] = useState(75);
  const [excludeDuplicates, setExcludeDuplicates] = useState(true);

  const [coverage, setCoverage] = useState<any>(null);
  const [checking, setChecking] = useState(false);

  const [planning, setPlanning] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<string>("draft");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [beats, setBeats] = useState<DesignBeat[]>([]);
  const [stopsByBeat, setStopsByBeat] = useState<Record<string, Stop[]>>({});
  const [openBeat, setOpenBeat] = useState<string | null>(null);
  const [noGps, setNoGps] = useState<any[]>([]);
  const [badGps, setBadGps] = useState<any[]>([]);

  const [confirm, setConfirm] = useState<any>(null);
  const [applying, setApplying] = useState(false);

  /* ---------- who can be planned ---------- */
  useEffect(() => {
    (async () => {
      const { data } = await supabase.rpc("beat_design_rep_options");
      if (data) setReps(data as RepOption[]);
    })();
  }, []);

  const repName = useMemo(
    () => reps.find((r) => r.id === ownerId)?.full_name ?? "",
    [reps, ownerId],
  );

  /* ---------- coverage check ---------- */
  const runCoverage = useCallback(async () => {
    if (!ownerId) { toast.error("Pick a salesman first."); return; }
    setChecking(true);
    try {
      const { data, error } = await supabase.rpc("beat_design_coverage", {
        p_owner: ownerId, p_target_beats: beatCount, p_min_per_beat: minPerBeat,
      });
      if (error) throw error;
      setCoverage(data);
    } catch (e: any) {
      toast.error(e.message ?? "Could not read the coverage.");
    } finally { setChecking(false); }
  }, [ownerId, beatCount, minPerBeat]);

  /* ---------- generate the plan ---------- */
  const generate = useCallback(async () => {
    if (!ownerId) { toast.error("Pick a salesman first."); return; }
    setPlanning(true);
    setBeats([]); setStopsByBeat({}); setRunId(null); setSummary(null);
    try {
      const { data, error } = await supabase.functions.invoke("beat-designer", {
        body: {
          action: "plan", ownerId, beatCount, minPerBeat, maxPerBeat,
          excludeDuplicates, scopeLabel: repName,
        },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setRunId(data.run_id);
      setRunStatus("draft");
      setSummary(data.summary);
      setBeats(data.beats ?? []);
      setNoGps(data.no_gps ?? []);
      setBadGps(data.bad_gps ?? []);
      toast.success(`${data.beats?.length ?? 0} beats drawn from the map.`);
    } catch (e: any) {
      toast.error(e.message ?? "Could not build the plan.");
    } finally { setPlanning(false); }
  }, [ownerId, beatCount, minPerBeat, maxPerBeat, excludeDuplicates, repName]);

  /* ---------- stops of one beat, loaded on demand ---------- */
  const toggleBeat = useCallback(async (b: DesignBeat) => {
    if (openBeat === b.id) { setOpenBeat(null); return; }
    setOpenBeat(b.id);
    if (stopsByBeat[b.id]) return;
    const { data, error } = await supabase
      .from("beat_design_stops")
      .select("retailer_id, stop_no, leg_km, previous_beat_name, moved, retailers(name, phone, latitude, longitude)")
      .eq("design_beat_id", b.id)
      .order("stop_no");
    if (error) { toast.error("Could not load the stops."); return; }
    setStopsByBeat((s) => ({ ...s, [b.id]: (data ?? []) as unknown as Stop[] }));
  }, [openBeat, stopsByBeat]);

  /* ---------- rename ---------- */
  const rename = useCallback(async (b: DesignBeat, name: string) => {
    setBeats((list) => list.map((x) => (x.id === b.id ? { ...x, final_name: name } : x)));
    const { error } = await supabase.from("beat_design_beats")
      .update({ final_name: name, name_source: "manual" }).eq("id", b.id);
    if (error) toast.error("Name not saved - " + error.message);
  }, []);

  /* ---------- apply ---------- */
  const preview = useCallback(async () => {
    if (!runId) return;
    const { data, error } = await supabase.rpc("beat_design_apply", { p_run_id: runId, p_dry_run: true });
    if (error) { toast.error(error.message); return; }
    setConfirm(data);
  }, [runId]);

  const apply = useCallback(async () => {
    if (!runId) return;
    setApplying(true);
    try {
      const { data, error } = await supabase.rpc("beat_design_apply", { p_run_id: runId, p_dry_run: false });
      if (error) throw error;
      setRunStatus("applied");
      setConfirm(null);
      toast.success(
        `Done - ${num((data as any).beats_created)} beats created, ` +
        `${num((data as any).beats_renamed)} renamed, ${num((data as any).retailers_placed)} shops placed.`,
      );
    } catch (e: any) {
      toast.error(e.message ?? "Could not apply the plan.");
    } finally { setApplying(false); }
  }, [runId]);

  const undo = useCallback(async () => {
    if (!runId) return;
    const { data, error } = await supabase.rpc("beat_design_undo_run", { p_run_id: runId });
    if (error) { toast.error(error.message); return; }
    setRunStatus("discarded");
    toast.success(`${num((data as any).retailers_restored)} shops put back where they were.`);
  }, [runId]);

  /* ---------- export ---------- */
  const exportCsv = useCallback(async () => {
    if (!runId) return;
    const { data, error } = await supabase
      .from("beat_design_stops")
      .select("stop_no, leg_km, previous_beat_name, moved, beat_design_beats(seq, final_name, suggested_name), retailers(name, phone, latitude, longitude, address)")
      .eq("run_id", runId)
      .order("stop_no");
    if (error || !data) { toast.error("Could not build the file."); return; }
    const rows = (data as any[])
      .map((s) => ({
        beat_no: s.beat_design_beats?.seq,
        beat: s.beat_design_beats?.final_name ?? s.beat_design_beats?.suggested_name,
        stop: s.stop_no, name: s.retailers?.name, phone: s.retailers?.phone ?? "",
        previous_beat: s.previous_beat_name ?? "(no beat)", moves: s.moved ? "MOVES" : "same group",
        lat: s.retailers?.latitude ?? "", lng: s.retailers?.longitude ?? "",
        km_from_previous: s.leg_km ?? "", address: (s.retailers?.address ?? "").replace(/[\r\n]+/g, " "),
      }))
      .sort((a, b) => (a.beat_no - b.beat_no) || (a.stop - b.stop));
    const head = Object.keys(rows[0] ?? { beat_no: "" });
    const csv = [head.join(","), ...rows.map((r) =>
      head.map((h) => `"${String((r as any)[h] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = `beat-plan-${repName || "territory"}.csv`; a.click();
    URL.revokeObjectURL(url);
  }, [runId, repName]);

  /* ---------- gates ---------- */
  if (permsLoading) {
    return <Layout><div className="flex h-64 items-center justify-center">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div></Layout>;
  }
  if (!mayUse) {
    return <Layout>
      <div className="mx-auto max-w-md p-8 text-center">
        <MapPin className="mx-auto mb-3 h-10 w-10 text-muted-foreground" />
        <h2 className="text-lg font-semibold">Beat Designer</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Your profile does not include access to the Beat Designer. Ask whoever looks after
          Security &amp; Access Control to switch on “Re-cut beats from the map”.
        </p>
      </div>
    </Layout>;
  }

  const t = coverage?.totals, tgt = coverage?.target;

  return (
    <Layout>
      <div className="mx-auto w-full max-w-6xl space-y-5 p-4 pb-24">
        {/* header */}
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate(-1)}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-semibold">
              <Sparkles className="h-5 w-5 text-primary" /> Beat Designer
            </h1>
            <p className="text-sm text-muted-foreground">
              Re-cut a salesman's shops into beats by where they actually sit on the map,
              put every beat into drive order, and let Google name them.
            </p>
          </div>
        </div>

        {/* settings */}
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base">What do you want to build?</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1.5 sm:col-span-2">
                <Label>Salesman</Label>
                <Select value={ownerId} onValueChange={(v) => { setOwnerId(v); setCoverage(null); }}>
                  <SelectTrigger><SelectValue placeholder="Pick whose territory to re-cut" /></SelectTrigger>
                  <SelectContent>
                    {reps.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.full_name} — {r.retailers} shops
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>How many beats</Label>
                <Input type="number" min={1} max={60} value={beatCount}
                  onChange={(e) => setBeatCount(Math.max(1, Math.min(60, num(e.target.value, 13))))} />
              </div>
              <div className="space-y-1.5">
                <Label>Fewest shops in a beat</Label>
                <Input type="number" min={1} value={minPerBeat}
                  onChange={(e) => setMinPerBeat(Math.max(1, num(e.target.value, 50)))} />
              </div>
              <div className="space-y-1.5">
                <Label>Most shops in a beat</Label>
                <Input type="number" min={minPerBeat} value={maxPerBeat}
                  onChange={(e) => setMaxPerBeat(Math.max(minPerBeat, num(e.target.value, 75)))} />
              </div>
              <div className="flex items-center gap-3 sm:col-span-2 lg:col-span-3">
                <Switch id="dups" checked={excludeDuplicates} onCheckedChange={setExcludeDuplicates} />
                <Label htmlFor="dups" className="cursor-pointer font-normal">
                  Leave duplicate shop records out of the counts and off the map
                </Label>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={runCoverage} disabled={checking || !ownerId}>
                {checking ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Gauge className="mr-2 h-4 w-4" />}
                Check what I have
              </Button>
              <Button onClick={generate} disabled={planning || !ownerId}>
                {planning ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Wand2 className="mr-2 h-4 w-4" />}
                {planning ? "Drawing the beats…" : "Build the plan"}
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* coverage */}
        {coverage && (
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">What {repName} has today</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {[
                  ["Shops", t?.retailers],
                  ["On the map", t?.with_gps],
                  ["No GPS", t?.no_gps],
                  ["In a beat", t?.in_a_beat],
                  ["In no beat", t?.not_in_any_beat],
                ].map(([k, v]) => (
                  <div key={k as string} className="rounded-lg border bg-muted/30 p-3">
                    <div className="text-xs text-muted-foreground">{k}</div>
                    <div className="text-xl font-semibold">{num(v)}</div>
                  </div>
                ))}
              </div>
              <div className={`rounded-lg border p-3 text-sm ${
                num(tgt?.headroom) < 0 ? "border-amber-300 bg-amber-50 text-amber-900" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
                {tgt?.verdict}
              </div>
              {Array.isArray(coverage.gaps) && coverage.gaps.length > 0 && (
                <div className="space-y-2">
                  <div className="text-sm font-medium">Beats that are short today</div>
                  {coverage.gaps.map((g: any) => (
                    <div key={g.beat_uuid} className="rounded-lg border p-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">{g.beat_name}</span>
                        <Badge variant="outline">{g.retailers} shops · add {g.short_by}</Badge>
                      </div>
                      {Array.isArray(g.nearest_unplaced) && g.nearest_unplaced.length > 0 && (
                        <div className="mt-2 text-xs text-muted-foreground">
                          Nearest shops not in any beat:{" "}
                          {g.nearest_unplaced.slice(0, 6).map((u: any) => `${u.name} (${u.km} km)`).join(" · ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* plan summary */}
        {summary && (
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
              <CardTitle className="text-base">The plan</CardTitle>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={exportCsv}>
                  <Download className="mr-2 h-4 w-4" /> Export
                </Button>
                {runStatus === "draft" && mayApply && (
                  <Button size="sm" onClick={preview}>
                    <Check className="mr-2 h-4 w-4" /> Apply to live beats
                  </Button>
                )}
                {runStatus === "applied" && mayApply && (
                  <Button size="sm" variant="outline" onClick={undo}>
                    <Undo2 className="mr-2 h-4 w-4" /> Undo
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {[
                  ["On the book", summary.retailers_on_book],
                  ["Duplicates left out", summary.duplicates_excluded],
                  ["Unique shops", summary.unique_shops],
                  ["Placed on the map", summary.placed_on_map],
                  ["Beats drawn", summary.beats],
                ].map(([k, v]) => (
                  <div key={k as string} className="rounded-lg border bg-muted/30 p-3">
                    <div className="text-xs text-muted-foreground">{k}</div>
                    <div className="text-xl font-semibold">{num(v)}</div>
                  </div>
                ))}
              </div>
              <div className={`rounded-lg border p-3 text-sm ${
                summary.feasible ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                                 : "border-amber-300 bg-amber-50 text-amber-900"}`}>
                {summary.verdict}
                {!summary.feasible && summary.add_per_beat_to_reach_min > 0 && (
                  <div className="mt-1 font-medium">
                    Add about {summary.add_per_beat_to_reach_min} more shops to each beat to reach your minimum.
                  </div>
                )}
              </div>
              {runStatus === "applied" && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
                  This plan is live. Undo puts every shop back in the beat it came from.
                </div>
              )}
              {(badGps.length > 0 || noGps.length > 0) && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {badGps.length > 0 && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                      <div className="flex items-center gap-2 font-medium">
                        <AlertTriangle className="h-4 w-4" /> {badGps.length} shops sit far outside the territory
                      </div>
                      <div className="mt-1 text-xs">
                        Their GPS looks wrong, so they were kept out of the beats:{" "}
                        {badGps.slice(0, 5).map((r) => r.name).join(", ")}
                        {badGps.length > 5 ? ` and ${badGps.length - 5} more` : ""}.
                      </div>
                    </div>
                  )}
                  {noGps.length > 0 && (
                    <div className="rounded-lg border p-3 text-sm">
                      <div className="font-medium">{noGps.length} shops have no GPS</div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        They are not in any beat above - capture their location on the next visit, then run this again.
                      </div>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* the beats */}
        {beats.map((b) => {
          const name = b.final_name ?? b.suggested_name;
          const open = openBeat === b.id;
          const stops = stopsByBeat[b.id] ?? [];
          return (
            <Card key={b.id}>
              <CardContent className="space-y-3 p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">
                    {b.seq}
                  </div>
                  <div className="min-w-0 flex-1 basis-[14rem] space-y-2">
                    <Input value={name} onChange={(e) => rename(b, e.target.value)}
                      className="h-9 font-medium" aria-label={`Name for beat ${b.seq}`} />
                    {b.name_options?.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {b.name_options.filter((o) => o && o !== name).map((o) => (
                          <button key={o} type="button" onClick={() => rename(b, o)}
                            className="rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground hover:bg-muted">
                            {o}
                          </button>
                        ))}
                      </div>
                    )}
                    {b.notes && <p className="text-xs text-muted-foreground">{b.notes}</p>}
                  </div>
                  <div className="flex w-full shrink-0 flex-wrap items-center gap-1.5 sm:w-auto">
                    <Badge variant="secondary">{b.retailer_count} shops</Badge>
                    {b.span_km != null && (
                      <Badge variant="outline" className={num(b.span_km) > 60 ? "border-amber-400 text-amber-700" : ""}>
                        {b.span_km} km wide
                      </Badge>
                    )}
                    {b.route_km != null && (
                      <Badge variant="outline"><RouteIcon className="mr-1 h-3 w-3" />{b.route_km} km</Badge>
                    )}
                  </div>
                </div>

                {b.existing_beats && b.existing_beats.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Comes from: {b.existing_beats.join(", ")}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={() => toggleBeat(b)}>
                    {open ? <ChevronDown className="mr-1 h-4 w-4" /> : <ChevronRight className="mr-1 h-4 w-4" />}
                    {open ? "Hide the drive order" : "Show the drive order"}
                  </Button>
                  {b.centre_lat != null && (
                    <a className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                       href={`https://www.google.com/maps?q=${b.centre_lat},${b.centre_lng}`}
                       target="_blank" rel="noreferrer">
                      <ExternalLink className="h-3 w-3" /> Centre on Maps
                    </a>
                  )}
                </div>

                {open && (
                  <div className="overflow-x-auto rounded-lg border">
                    <table className="w-full text-sm">
                      <thead className="bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 text-left">Stop</th>
                          <th className="px-3 py-2 text-left">Shop</th>
                          <th className="px-3 py-2 text-left">Was in</th>
                          <th className="px-3 py-2 text-right">km</th>
                          <th className="px-3 py-2 text-left">Map</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stops.length === 0 && (
                          <tr><td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">
                            <Loader2 className="mx-auto h-4 w-4 animate-spin" /></td></tr>
                        )}
                        {stops.map((s) => (
                          <tr key={s.retailer_id} className="border-t">
                            <td className="px-3 py-2 text-muted-foreground">{s.stop_no}</td>
                            <td className="px-3 py-2">{s.retailers?.name}</td>
                            <td className="px-3 py-2">
                              <span className={s.moved ? "font-medium text-amber-700" : "text-muted-foreground"}>
                                {s.previous_beat_name ?? "(no beat)"}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right text-muted-foreground">{s.leg_km ?? "—"}</td>
                            <td className="px-3 py-2">
                              {s.retailers?.latitude != null && (
                                <a className="text-primary hover:underline"
                                   href={`https://www.google.com/maps?q=${s.retailers.latitude},${s.retailers.longitude}`}
                                   target="_blank" rel="noreferrer">View</a>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}

        {/* apply confirmation */}
        <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
          <DialogContent className="max-h-[85vh] w-[95%] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>Apply this plan to the live beats?</DialogTitle>
              <DialogDescription>
                {num(confirm?.beats_created)} new beats will be created,{" "}
                {num(confirm?.beats_renamed)} existing ones renamed, and{" "}
                {num(confirm?.retailers_placed)} shops moved into their new beat and drive order.
                Everything is saved first, so Undo puts it all back.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5 text-sm">
              {(confirm?.beats ?? []).map((b: any) => (
                <div key={b.seq} className="flex items-center justify-between rounded border px-3 py-1.5">
                  <span className="truncate">{b.seq}. {b.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{b.retailers} shops · {b.action}</span>
                </div>
              ))}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirm(null)}>Not yet</Button>
              <Button onClick={apply} disabled={applying}>
                {applying && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Yes, apply it
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </Layout>
  );
}
