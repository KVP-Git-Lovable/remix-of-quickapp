// Admin-only actions on an existing campaign: pause, enable (with typed confirmation) and daily budget.
// The server repeats every check (admin, budget limit, exact name), so this dialog is a convenience, not the protection.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { callCampaigns, fmtMoney, isFail, type ApiFail } from "./lib";
import { DataNotice } from "./ui";

export interface ActionTarget { mode: "enable" | "pause" | "budget"; campaign: { id: string; name: string; status: string; daily_budget: number | null } }

export function CampaignActionDialog({ target, onClose, currency, limit, onDone }: {
  target: ActionTarget | null; onClose: () => void; currency: string | null; limit: number | null; onDone: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ApiFail | null>(null);

  useEffect(() => { setTyped(""); setAmount(target?.campaign.daily_budget != null ? String(target.campaign.daily_budget) : ""); setProblem(null); setBusy(false); }, [target]);
  if (!target) return null;
  const { mode, campaign } = target;

  const run = async () => {
    setBusy(true); setProblem(null);
    const res = mode === "budget"
      ? await callCampaigns({ action: "update_budget", campaign_id: campaign.id, daily_budget: Number(amount) })
      : await callCampaigns({ action: "set_status", campaign_id: campaign.id, status: mode === "enable" ? "ENABLED" : "PAUSED", confirm_enable: mode === "enable", confirm_name: typed });
    setBusy(false);
    if (isFail(res)) { setProblem(res); return; }
    toast.success(mode === "enable" ? "Campaign enabled" : mode === "pause" ? "Campaign paused" : "Daily budget updated");
    onDone(); onClose();
  };

  const nameMatches = typed.trim() === campaign.name;
  const amountOk = Number.isFinite(Number(amount)) && Number(amount) > 0;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "enable" ? "Enable campaign" : mode === "pause" ? "Pause campaign" : "Change daily budget"}</DialogTitle>
          <DialogDescription>{campaign.name}</DialogDescription>
        </DialogHeader>

        {mode === "enable" && (
          <div className="space-y-3 text-sm">
            <p><strong>Enabling lets Google show this ad and start spending money.</strong> It can spend up to {fmtMoney(campaign.daily_budget, currency)} a day.</p>
            <p className="text-muted-foreground">Allowed daily limit: {limit == null ? "not set (enabling is blocked until an admin sets it in Settings)" : fmtMoney(limit, currency)}.</p>
            <div className="space-y-1.5">
              <Label htmlFor="gads-confirm-name">Type the campaign name to confirm</Label>
              <Input id="gads-confirm-name" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={campaign.name} autoComplete="off" />
            </div>
          </div>
        )}
        {mode === "pause" && <p className="text-sm">Google will stop showing this campaign. You can enable it again later.</p>}
        {mode === "budget" && (
          <div className="space-y-2 text-sm">
            <Label htmlFor="gads-budget">New daily budget ({currency ?? "account currency"})</Label>
            <Input id="gads-budget" type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <p className="text-xs text-muted-foreground">Allowed daily limit: {limit == null ? "not set yet" : fmtMoney(limit, currency)}. The server rejects anything above it.</p>
          </div>
        )}
        {problem && <DataNotice result={problem} title="Not done" />}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={run} disabled={busy || (mode === "enable" && !nameMatches) || (mode === "budget" && !amountOk)} variant={mode === "enable" ? "destructive" : "default"}>
            {busy ? "Working…" : mode === "enable" ? "Enable campaign" : mode === "pause" ? "Pause campaign" : "Save budget"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
