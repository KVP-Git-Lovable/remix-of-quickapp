// Connection, selected account, the daily budget limit and the audit log. System administrators only.
// The Google login itself is managed in Lovable (the existing Google Ads connector); QuickApp stores no Google credentials.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Lock, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { callCampaigns, callReports, fmtDateTime, fmtMoney, isFail, okData, type AccountInfo, type ApiFail, type ApiResult } from "./lib";
import { DataNotice, Note, useAccount } from "./ui";

interface Detected { accessible: number; accounts: { customer_id: string; name?: string | null; currency_code?: string | null; time_zone?: string | null; manager?: boolean; status?: string | null; error?: string }[] }
interface AuditEntry { id: string; created_at: string; action: string; result: string; google_campaign_id: string | null; details: Record<string, any> | null; error: string | null }

const summarize = (e: AuditEntry) => {
  const d = e.details ?? {};
  if (d.max_daily_budget) return `Daily limit ${d.max_daily_budget.from ?? "not set"} → ${d.max_daily_budget.to ?? "not set"}`;
  if (d.customer_id) return `Account ${d.customer_id.from ?? "none"} → ${d.customer_id.to}`;
  if (d.from != null && d.to != null) return `${d.name ? `${d.name}: ` : ""}${d.from} → ${d.to}`;
  if (d.name) return `${d.name}${d.daily_budget != null ? ` · budget ${d.daily_budget}` : ""}`;
  if (d.reason) return String(d.reason).replace(/_/g, " ");
  return e.error ?? "";
};

export default function SettingsView() {
  const qc = useQueryClient();
  const account = useAccount();
  const acc = okData(account.data);
  const [live, setLive] = useState<AccountInfo["live"] | null>(null);
  const [checking, setChecking] = useState(false);
  const [detected, setDetected] = useState<Detected | null>(null);
  const [problem, setProblem] = useState<ApiFail | null>(null);
  const [limit, setLimit] = useState("");
  const [manager, setManager] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const audit = useQuery<ApiResult<{ entries: AuditEntry[] }>>({
    queryKey: ["gads", "audit"], queryFn: () => callCampaigns<{ entries: AuditEntry[] }>({ action: "audit_list" }), enabled: acc?.capabilities.can_manage === true, refetchOnWindowFocus: false, retry: false,
  });

  if (!acc) return account.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : <DataNotice result={isFail(account.data) ? account.data : { ok: false, code: "network", message: "Could not load the settings." }} />;
  if (!acc.capabilities.can_manage) return <Alert><Lock className="h-4 w-4" /><AlertTitle>Admins only</AlertTitle><AlertDescription>Only system administrators can see and change the Google Ads settings.</AlertDescription></Alert>;

  const refresh = () => qc.invalidateQueries({ queryKey: ["gads"] });
  const currency = acc.account?.currency_code ?? null;

  const checkNow = async () => {
    setChecking(true);
    const res = await callReports<AccountInfo>({ action: "account", live: true });
    setChecking(false);
    if (isFail(res)) setProblem(res); else setLive(res.data.live ?? null);
  };
  const detect = async () => {
    setProblem(null); setDetected(null); setBusy(true);
    const res = await callCampaigns<Detected>({ action: "detect_account" });
    setBusy(false);
    if (isFail(res)) setProblem(res); else setDetected(res.data);
  };
  const useAccountId = async (customerId: string) => {
    setBusy(true); setProblem(null);
    const res = await callCampaigns({ action: "settings_save", customer_id: customerId });
    setBusy(false);
    if (isFail(res)) { setProblem(res); return; }
    toast.success("Account selected"); setDetected(null); refresh();
  };
  const saveManager = async (value: string | null) => {
    setBusy(true); setProblem(null);
    const res = await callCampaigns({ action: "settings_save", login_customer_id: value });
    setBusy(false);
    if (isFail(res)) { setProblem(res); return; }
    toast.success(value ? "Manager account saved. Refresh the Dashboard to try again." : "Manager account cleared"); setManager(null); refresh();
  };
  const saveLimit = async () => {
    setBusy(true); setProblem(null);
    const res = await callCampaigns({ action: "settings_save", max_daily_budget: limit === "" ? null : Number(limit) });
    setBusy(false);
    if (isFail(res)) { setProblem(res); return; }
    toast.success(limit === "" ? "Daily budget limit cleared (publishing and enabling are blocked)" : "Daily budget limit saved"); setLimit(""); refresh();
  };

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Settings</h2>
      {problem && <DataNotice result={problem} title="Not done" />}

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Connection</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className={acc.connector.secrets_present ? "border-transparent bg-green-100 text-green-800" : "border-transparent bg-destructive/10 text-destructive"}>
              {acc.connector.secrets_present ? "Connector secrets present" : `Connector not set up (missing ${acc.connector.missing.join(", ")})`}
            </Badge>
            <Button size="sm" variant="outline" onClick={checkNow} disabled={checking}><RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${checking ? "animate-spin" : ""}`} />Check connection now</Button>
          </div>
          {live && (live.ok
            ? <Alert><CheckCircle2 className="h-4 w-4" /><AlertTitle>Google Ads answered</AlertTitle><AlertDescription>{live.name ?? "(unnamed account)"} · {live.currency_code} · {live.time_zone} · {live.manager ? "manager account" : "regular account"} · {live.status}</AlertDescription></Alert>
            : <DataNotice result={{ ok: false, code: live.code ?? "error", message: live.message ?? "No answer from Google Ads.", details: live.details, hint: live.hint }} title="Google Ads did not answer" />)}
          <Note>The Google login is managed in Lovable by the existing Google Ads connector. To reconnect or change it, use the connector settings in Lovable. QuickApp never stores Google credentials.</Note>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Google Ads account</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {acc.account ? (
            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1">
              <p><span className="text-muted-foreground">Name:</span> {acc.account.name ?? "—"}</p>
              <p><span className="text-muted-foreground">Customer ID:</span> {acc.account.customer_id}</p>
              <p><span className="text-muted-foreground">Currency:</span> {acc.account.currency_code ?? "—"}</p>
              <p><span className="text-muted-foreground">Time zone:</span> {acc.account.time_zone ?? "—"}</p>
              <p><span className="text-muted-foreground">Last checked with Google:</span> {fmtDateTime(acc.account.last_verified_at)}</p>
            </div>
          ) : <p className="text-muted-foreground">No account selected yet.</p>}
          <Button size="sm" variant="outline" onClick={detect} disabled={busy}>Find accounts the connection can use</Button>
          {detected && (
            <div className="rounded border divide-y">
              {detected.accounts.length === 0 && <p className="p-3 text-muted-foreground">The connection can reach no Google Ads accounts.</p>}
              {detected.accounts.map(a => (
                <div key={a.customer_id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div>
                    <p className="font-medium">{a.name ?? "(name unavailable)"} <span className="font-normal text-muted-foreground">· {a.customer_id}</span></p>
                    <p className="text-xs text-muted-foreground">{a.error ?? `${a.currency_code ?? "—"} · ${a.time_zone ?? "—"}${a.manager ? " · manager account" : ""}`}</p>
                  </div>
                  <Button size="sm" disabled={busy || !!a.error || a.customer_id === acc.account?.customer_id} onClick={() => useAccountId(a.customer_id)}>{a.customer_id === acc.account?.customer_id ? "Selected" : "Use this account"}</Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Manager account (only if needed)</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>Current manager account: <strong>{acc.account?.login_customer_id ? acc.account.login_customer_id : "none"}</strong></p>
          <Note>Use this only if Google says "User doesn't have permission to access customer … the manager's customer id must be set". It means the selected account sits under a manager (MCC) account. Enter the manager account's 10-digit ID. It must be one of the accounts shown by "Find accounts the connection can use" above.</Note>
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="gads-manager">Manager account ID</Label>
              <Input id="gads-manager" className="w-48" inputMode="numeric" placeholder="1234567890" value={manager ?? ""} onChange={(e) => setManager(e.target.value)} />
            </div>
            <Button onClick={() => saveManager((manager ?? "").trim())} disabled={busy || !(manager ?? "").trim()}>Save manager account</Button>
            {acc.account?.login_customer_id && <Button variant="outline" onClick={() => saveManager(null)} disabled={busy}>Clear</Button>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Daily budget limit</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>Current limit: <strong>{acc.daily_budget_limit == null ? "not set" : `${fmtMoney(acc.daily_budget_limit, currency)} per day`}</strong></p>
          <Note>The server rejects any campaign or budget change above this amount, and blocks creating or enabling campaigns until a limit is set. Only system administrators can change it, and each change is written to the audit log below.</Note>
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="gads-limit">New limit ({currency ?? "account currency"} per day)</Label>
              <Input id="gads-limit" type="number" min="0" step="0.01" className="w-48" value={limit} onChange={(e) => setLimit(e.target.value)} />
            </div>
            <Button onClick={saveLimit} disabled={busy}>{limit === "" ? "Clear limit" : "Save limit"}</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Audit log</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          {audit.isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
            : !audit.data ? <div className="p-4"><DataNotice result={{ ok: false, code: "network", message: "Could not load the audit log." }} /></div>
            : isFail(audit.data) ? <div className="p-4"><DataNotice result={audit.data} /></div>
            : okData(audit.data).entries.length === 0 ? <p className="p-4 text-sm text-muted-foreground">Nothing has been logged yet. Every draft, publish, pause, enable and budget change appears here.</p>
            : (
              <Table>
                <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Action</TableHead><TableHead>Result</TableHead><TableHead>Details</TableHead></TableRow></TableHeader>
                <TableBody>
                  {okData(audit.data).entries.map(e => (
                    <TableRow key={e.id}>
                      <TableCell className="text-xs whitespace-nowrap">{fmtDateTime(e.created_at)}</TableCell>
                      <TableCell>{e.action.replace(/_/g, " ")}</TableCell>
                      <TableCell><Badge variant="outline" className={e.result === "success" ? "border-transparent bg-green-100 text-green-800" : e.result === "blocked" ? "border-transparent bg-amber-100 text-amber-800" : "border-transparent bg-destructive/10 text-destructive"}>{e.result}</Badge></TableCell>
                      <TableCell className="text-xs max-w-md">{summarize(e)}{e.google_campaign_id ? ` · campaign ${e.google_campaign_id}` : ""}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
        </CardContent>
      </Card>
    </div>
  );
}
