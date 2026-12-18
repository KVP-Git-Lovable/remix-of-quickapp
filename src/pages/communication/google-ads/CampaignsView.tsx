import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { CampaignActionDialog, type ActionTarget } from "./CampaignActions";
import { callCampaigns, fmtDateTime, fmtMoney, isFail, okData, type ApiResult, type CampaignRow, type DraftRow, type Range } from "./lib";
import { DataNotice, QueryState, RangeFilter, StatusBadge, metricCells, rangeReady, useAccount, useReports } from "./ui";

interface CampaignsData { range: { from: string; to: string }; currency: string | null; campaigns: CampaignRow[] }

export default function CampaignsView({ onOpenCampaign, onCreate, onEditDraft }: { onOpenCampaign: (id: string) => void; onCreate: () => void; onEditDraft: (id: string, type: string) => void }) {
  const qc = useQueryClient();
  const [range, setRange] = useState<Range>({ preset: "LAST_30_DAYS" });
  const [status, setStatus] = useState("ALL");
  const [type, setType] = useState("ALL");
  const [search, setSearch] = useState("");
  const [action, setAction] = useState<ActionTarget | null>(null);
  const [deleteDraft, setDeleteDraft] = useState<DraftRow | null>(null);

  const account = useAccount();
  const acc = okData(account.data);
  const canManage = acc?.capabilities.can_manage === true;
  const q = useReports<CampaignsData>("campaigns", { action: "campaigns", range, status: status === "ALL" ? "ALL" : status }, rangeReady(range));

  const drafts = useQuery<ApiResult<{ drafts: DraftRow[] }>>({
    queryKey: ["gads", "drafts"], queryFn: () => callCampaigns<{ drafts: DraftRow[] }>({ action: "draft_list" }), enabled: canManage, refetchOnWindowFocus: false, retry: false,
  });
  const refreshAll = () => { qc.invalidateQueries({ queryKey: ["gads"] }); };

  const removeDraft = async () => {
    if (!deleteDraft) return;
    const res = await callCampaigns({ action: "draft_delete", draft_id: deleteDraft.id });
    if (isFail(res)) toast.error(res.message); else { toast.success("Draft deleted"); qc.invalidateQueries({ queryKey: ["gads", "drafts"] }); }
    setDeleteDraft(null);
  };

  const filtered = useMemo(() => {
    if (!q.data || !q.data.ok) return [];
    const needle = search.trim().toLowerCase();
    return q.data.data.campaigns.filter(c => (type === "ALL" || c.type === type) && (!needle || c.name.toLowerCase().includes(needle)));
  }, [q.data, type, search]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Campaigns</h2>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="h-9" onClick={refreshAll} disabled={q.isFetching}><RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${q.isFetching ? "animate-spin" : ""}`} />Refresh</Button>
          {canManage && <Button size="sm" className="h-9" onClick={onCreate}><Plus className="h-4 w-4 mr-1" />New campaign</Button>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <RangeFilter value={range} onChange={setRange} />
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-36 h-9"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="ALL">All statuses</SelectItem><SelectItem value="ENABLED">Enabled</SelectItem><SelectItem value="PAUSED">Paused</SelectItem></SelectContent>
        </Select>
        <Select value={type} onValueChange={setType}>
          <SelectTrigger className="w-36 h-9"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="ALL">All types</SelectItem><SelectItem value="SEARCH">Search</SelectItem><SelectItem value="VIDEO">YouTube</SelectItem><SelectItem value="DISPLAY">Display</SelectItem><SelectItem value="DEMAND_GEN">Demand Gen</SelectItem></SelectContent>
        </Select>
        <Input className="h-9 w-48" placeholder="Search by name" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search campaigns by name" />
      </div>

      <QueryState query={q}>
        {(d) => (
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              {filtered.length === 0 ? (
                <p className="text-sm text-muted-foreground p-6 text-center">{d.campaigns.length === 0 ? "This Google Ads account has no campaigns yet." : "No campaigns match these filters."}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Campaign</TableHead><TableHead>Type</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Daily budget</TableHead>
                      <TableHead className="text-right">Impr.</TableHead><TableHead className="text-right">Clicks</TableHead><TableHead className="text-right">CTR</TableHead>
                      <TableHead className="text-right">Spend</TableHead><TableHead className="text-right">Conv.</TableHead>{canManage && <TableHead className="w-10" />}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map(c => {
                      const cells = metricCells(c.metrics, d.currency);
                      return (
                        <TableRow key={c.id}>
                          <TableCell className="font-medium"><button type="button" className="text-left hover:underline" onClick={() => onOpenCampaign(c.id)}>{c.name}</button></TableCell>
                          <TableCell>{c.type_label}</TableCell>
                          <TableCell><StatusBadge status={c.status} /></TableCell>
                          <TableCell className="text-right tabular-nums">{fmtMoney(c.daily_budget, d.currency)}</TableCell>
                          {cells.map((v, i) => <TableCell key={i} className="text-right tabular-nums">{v}</TableCell>)}
                          {canManage && (
                            <TableCell>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Campaign actions"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  {c.status === "PAUSED" && <DropdownMenuItem onClick={() => setAction({ mode: "enable", campaign: c })}>Enable…</DropdownMenuItem>}
                                  {c.status === "ENABLED" && <DropdownMenuItem onClick={() => setAction({ mode: "pause", campaign: c })}>Pause</DropdownMenuItem>}
                                  {!c.budget_shared && c.status !== "REMOVED" && <DropdownMenuItem onClick={() => setAction({ mode: "budget", campaign: c })}>Change daily budget…</DropdownMenuItem>}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        )}
      </QueryState>

      {canManage && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Drafts and publish status</CardTitle></CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            {drafts.isLoading ? <p className="text-sm text-muted-foreground p-4">Loading drafts…</p>
              : !drafts.data ? <div className="p-4"><DataNotice result={{ ok: false, code: "network", message: "Could not load drafts." }} /></div>
              : isFail(drafts.data) ? <div className="p-4"><DataNotice result={drafts.data} /></div>
              : okData(drafts.data).drafts.length === 0 ? <p className="text-sm text-muted-foreground p-4">No drafts yet. Start one with “New campaign”.</p>
              : (
                <Table>
                  <TableHeader><TableRow><TableHead>Draft</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Daily budget</TableHead><TableHead>Updated</TableHead><TableHead className="w-24" /></TableRow></TableHeader>
                  <TableBody>
                    {okData(drafts.data).drafts.map(dr => (
                      <TableRow key={dr.id}>
                        <TableCell className="font-medium">{dr.name}{dr.last_error && <p className="text-xs font-normal text-destructive mt-0.5 max-w-md">{dr.last_error}</p>}</TableCell>
                        <TableCell><StatusBadge status={dr.status} /></TableCell>
                        <TableCell className="text-right tabular-nums">{fmtMoney(dr.daily_budget, acc?.account?.currency_code)}</TableCell>
                        <TableCell className="text-xs">{fmtDateTime(dr.updated_at)}</TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            {dr.google_campaign_id && <Button variant="ghost" size="sm" onClick={() => onOpenCampaign(dr.google_campaign_id!)}>Open</Button>}
                            {["draft", "validated", "failed"].includes(dr.status) && (
                              <>
                                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Edit draft" onClick={() => onEditDraft(dr.id, dr.campaign_type)}><Pencil className="h-4 w-4" /></Button>
                                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Delete draft" onClick={() => setDeleteDraft(dr)}><Trash2 className="h-4 w-4" /></Button>
                              </>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
          </CardContent>
        </Card>
      )}

      <CampaignActionDialog target={action} onClose={() => setAction(null)} currency={acc?.account?.currency_code ?? null} limit={acc?.daily_budget_limit ?? null} onDone={refreshAll} />
      <DeleteConfirmDialog open={!!deleteDraft} onOpenChange={(o) => !o && setDeleteDraft(null)} onConfirm={removeDraft} title="Delete this draft?" description={deleteDraft ? `“${deleteDraft.name}” will be removed. Nothing exists in Google Ads for a draft.` : ""} />
    </div>
  );
}
