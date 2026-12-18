import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";
import { AlertTriangle, ArrowRight, Check, Loader2, MapPin, Merge, RefreshCw } from "lucide-react";

/** One shop record inside a duplicate group. Shape of get_retailer_duplicate_groups(). */
interface DupRow {
  group_key: string;
  match_on: string;
  signals: number | null;
  retailer_id: string;
  retailer_name: string;
  beat_name: string | null;
  phone: string | null;
  orders: number | null;
  pending: number | null;
  has_gps: boolean | null;
  created_on: string | null;
  suggest_keep: boolean | null;
}

interface PreviewResult {
  allowed: string | boolean;
  why: string | null;
  rows_to_move: number;
  tables: { table: string; rows: number }[];
  fields_to_carry: Record<string, string>;
  pending_after: number;
  source: { id: string; name: string; pending: number };
  target: { id: string; name: string; pending: number };
}

interface Props {
  /** Whose shops to scan. Omit for the signed-in user. */
  userId?: string | null;
  /** False hides every merge control and leaves it a read-only list. */
  canMerge: boolean;
  /** Reported after each load so the caller's counter shows the same number. */
  onCounts?: (c: { groups: number; records: number; mergeAway: number }) => void;
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

const FIELD_LABELS: Record<string, string> = {
  phone: "Phone", address: "Address", latitude: "GPS latitude", longitude: "GPS longitude",
  gst_number: "GST number", contact_name: "Contact name", contact_title: "Contact title",
  alternate_phone: "Alternate phone", photo_url: "Shop photo", territory_id: "Territory",
  location_tag: "Location tag", notes: "Notes",
};

export function RetailerDuplicatesPanel({ userId, canMerge, onCounts }: Props) {
  const [rows, setRows] = useState<DupRow[]>([]);
  const [loading, setLoading] = useState(true);
  /** group_key -> the retailer_id chosen to survive. Seeded from suggest_keep. */
  const [keepByGroup, setKeepByGroup] = useState<Record<string, string>>({});
  const [pendingPair, setPendingPair] = useState<{ source: DupRow; target: DupRow } | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await (supabase as any).rpc("get_retailer_duplicate_groups", {
        ...(userId ? { p_user_id: userId } : {}),
      });
      if (error) throw error;
      const list = (data as DupRow[]) ?? [];
      setRows(list);
      const seed: Record<string, string> = {};
      list.forEach(r => { if (r.suggest_keep) seed[r.group_key] = r.retailer_id; });
      setKeepByGroup(seed);
      const groupCount = new Set(list.map(r => r.group_key)).size;
      onCounts?.({
        groups: groupCount,
        records: list.length,
        mergeAway: list.filter(r => !r.suggest_keep).length,
      });
    } catch (e: any) {
      console.error("[RetailerDuplicatesPanel] load failed", e);
      toast({ title: "Could not load duplicates", description: e?.message, variant: "destructive" });
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [userId, onCounts]);

  useEffect(() => { load(); }, [load]);

  const groups = useMemo(() => {
    const m = new Map<string, DupRow[]>();
    rows.forEach(r => {
      if (!m.has(r.group_key)) m.set(r.group_key, []);
      m.get(r.group_key)!.push(r);
    });
    return Array.from(m.entries());
  }, [rows]);

  /* Nothing is merged from the list itself. Choosing a pair only fetches the
     preview; the merge needs a second, explicit confirmation once the rep has
     seen what moves. */
  const askPreview = async (source: DupRow, target: DupRow) => {
    setPendingPair({ source, target });
    setPreview(null);
    setReason("");
    setPreviewing(true);
    try {
      const { data, error } = await (supabase as any).rpc("preview_retailer_merge", {
        p_source: source.retailer_id,
        p_target: target.retailer_id,
      });
      if (error) throw error;
      setPreview(data as PreviewResult);
    } catch (e: any) {
      console.error("[RetailerDuplicatesPanel] preview failed", e);
      toast({ title: "Could not work out what would move", description: e?.message, variant: "destructive" });
      setPendingPair(null);
    } finally {
      setPreviewing(false);
    }
  };

  const doMerge = async () => {
    if (!pendingPair) return;
    setMerging(true);
    try {
      const { data, error } = await (supabase as any).rpc("merge_retailers", {
        p_source: pendingPair.source.retailer_id,
        p_target: pendingPair.target.retailer_id,
        p_reason: reason || null,
      });
      if (error) throw error;
      const res = (data as any) || {};
      const carried = Object.keys(res.fields_carried || {}).length;
      toast({
        title: "Merged",
        description:
          `${res.total_rows_moved ?? 0} record(s) moved to "${res.target_name}"` +
          (carried ? `, and ${carried} field(s) carried over` : "") + ".",
      });
      setPendingPair(null);
      setPreview(null);
      load();
    } catch (e: any) {
      console.error("[RetailerDuplicatesPanel] merge failed", e);
      toast({ title: "Merge failed", description: e?.message || "Unknown error", variant: "destructive" });
    } finally {
      setMerging(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Looking for duplicates
      </div>
    );
  }

  if (groups.length === 0) {
    return (
      <Card>
        <CardContent className="p-10 text-center">
          <Check className="mx-auto mb-3 h-10 w-10 text-success" />
          <p className="font-medium">No duplicates found</p>
          <p className="mt-1 text-sm text-muted-foreground">
            No two of these shops share a real phone number or an identical name.
          </p>
        </CardContent>
      </Card>
    );
  }

  const toMergeAway = rows.filter(r => keepByGroup[r.group_key] !== r.retailer_id).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm">
          <span className="font-medium">{groups.length}</span> possible duplicate
          {groups.length === 1 ? "" : "s"}, <span className="font-medium">{rows.length}</span> shop records
          {" · "}<span className="text-muted-foreground">{toMergeAway} would be merged away</span>
        </div>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={load}>
          <RefreshCw className="h-4 w-4" /> Refresh
        </Button>
      </div>

      {!canMerge && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <span>
            You can see the duplicates but not merge them. Ask for the
            "action_retailer_merge" permission to be turned on for your profile.
          </span>
        </div>
      )}

      {groups.map(([key, items]) => {
        const keepId = keepByGroup[key] ?? items[0].retailer_id;
        const keeper = items.find(i => i.retailer_id === keepId) ?? items[0];
        return (
          <Card key={key}>
            <CardContent className="space-y-2 p-3">
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <Badge variant="outline" className="h-5 font-normal">{items[0].match_on}</Badge>
                <Badge
                  variant="outline"
                  className={`h-5 font-normal ${
                    (items[0].signals ?? 0) >= 3 ? "border-success/50 text-success" : ""}`}
                >
                  {items[0].signals ?? 2} of 3 signals
                </Badge>
                <span>{items.length} records</span>
              </div>

              {items.map(it => {
                const isKeeper = it.retailer_id === keepId;
                return (
                  <div
                    key={it.retailer_id}
                    className={`flex flex-wrap items-center gap-2 rounded-md border p-2 ${
                      isKeeper ? "border-success/40 bg-success/5" : "bg-muted/30"}`}
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                      <input
                        type="radio"
                        className="mt-1"
                        name={`keep-${key}`}
                        checked={isKeeper}
                        onChange={() => setKeepByGroup(p => ({ ...p, [key]: it.retailer_id }))}
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{it.retailer_name}</span>
                        <span className="block text-[11px] text-muted-foreground">
                          {it.beat_name} · {it.phone || "no phone"} · {it.orders ?? 0} order
                          {(it.orders ?? 0) === 1 ? "" : "s"}
                          {Number(it.pending ?? 0) > 0 && ` · ${rupees(Number(it.pending))} due`}
                          {it.created_on && ` · added ${it.created_on}`}
                        </span>
                      </span>
                    </label>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {it.has_gps ? (
                        <Badge variant="outline" className="h-5 gap-1 text-[10px] font-normal">
                          <MapPin className="h-3 w-3" /> GPS
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="h-5 text-[10px] font-normal text-muted-foreground">
                          no GPS
                        </Badge>
                      )}
                      {isKeeper ? (
                        <Badge className="h-5 bg-success text-[10px] text-success-foreground">Keep</Badge>
                      ) : canMerge ? (
                        <Button size="sm" variant="outline" className="h-7 gap-1 text-xs"
                                onClick={() => askPreview(it, keeper)}>
                          <Merge className="h-3 w-3" /> Merge into keeper
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        );
      })}

      {/* Preview, then confirm. Never merges straight off the list. */}
      <Dialog open={!!pendingPair} onOpenChange={v => { if (!v) { setPendingPair(null); setPreview(null); } }}>
        <DialogContent className="flex max-h-[90vh] w-[95%] flex-col gap-0 overflow-hidden rounded-lg p-0 sm:max-w-lg">
          <DialogHeader className="shrink-0 border-b bg-background px-5 py-4 pr-12">
            <DialogTitle className="text-left">Merge these two shops?</DialogTitle>
            <DialogDescription className="text-left">
              This cannot be undone from here.
            </DialogDescription>
          </DialogHeader>

          <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
            {previewing || !preview ? (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Working out what would move
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate rounded-md bg-destructive/10 px-2 py-1.5">
                    {preview.source.name}
                  </span>
                  <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate rounded-md bg-success/10 px-2 py-1.5 font-medium">
                    {preview.target.name}
                  </span>
                </div>

                <div>
                  <p className="mb-1 text-xs font-medium">
                    {preview.rows_to_move} record{preview.rows_to_move === 1 ? "" : "s"} move across
                  </p>
                  {preview.tables?.length ? (
                    <div className="space-y-0.5 rounded-md border p-2">
                      {preview.tables.map(t => (
                        <div key={t.table} className="flex justify-between text-[11px]">
                          <span className="text-muted-foreground">{t.table.replace(/_/g, " ")}</span>
                          <span className="tabular-nums">{t.rows}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      Nothing is attached to the duplicate — it is an empty record.
                    </p>
                  )}
                </div>

                {Object.keys(preview.fields_to_carry || {}).length > 0 && (
                  <div>
                    <p className="mb-1 text-xs font-medium">
                      Details the kept shop is missing, carried over
                    </p>
                    <div className="space-y-0.5 rounded-md border border-success/30 bg-success/5 p-2">
                      {Object.entries(preview.fields_to_carry).map(([k, v]) => (
                        <div key={k} className="flex justify-between gap-2 text-[11px]">
                          <span className="text-muted-foreground">{FIELD_LABELS[k] ?? k}</span>
                          <span className="truncate">{String(v)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="rounded-md bg-muted/50 p-2 text-[11px]">
                  Outstanding after the merge:{" "}
                  <span className="font-medium">{rupees(Number(preview.pending_after || 0))}</span>
                </div>

                <div>
                  <p className="mb-1 text-xs font-medium">Why (optional)</p>
                  <Textarea rows={2} value={reason} onChange={e => setReason(e.target.value)}
                            placeholder="e.g. same shop entered twice during the Feb upload" />
                </div>

                <p className="text-[11px] text-muted-foreground">
                  The duplicate is not deleted — it is marked inactive and linked to the shop you keep.
                </p>
              </>
            )}
          </div>

          <DialogFooter className="shrink-0 gap-2 border-t bg-background px-5 py-3">
            <Button variant="ghost" onClick={() => { setPendingPair(null); setPreview(null); }} disabled={merging}>
              Cancel
            </Button>
            <Button onClick={doMerge} disabled={merging || previewing || !preview}>
              {merging ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Merging</> : "Merge"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
