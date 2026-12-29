import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Info, Loader2, Sparkles, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Layout } from "@/components/Layout";
import { approveRun, rejectRun } from "@/lib/agenticMarketing/client";
import {
  OBJECT_LABELS, formatIstStart,
  type AgentCheck, type AgentPlan, type ApproveResponse, type JourneyPlan,
  type PlanResponse, type TemplatePlan, type ToolCallLogEntry,
} from "@/lib/agenticMarketing/types";

const STORAGE_KEY = "lastAgenticMarketingPlan";

const num = (n: number) => Math.round(n).toLocaleString("en-IN");
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

function checkIcon(level: AgentCheck["level"]) {
  if (level === "ok") return <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-success/15 text-success"><Check className="h-3 w-3" /></span>;
  if (level === "bad") return <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-destructive/15 text-destructive"><X className="h-3 w-3" /></span>;
  if (level === "warn") return <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-warning/15 text-warning"><TriangleAlert className="h-3 w-3" /></span>;
  return <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"><Info className="h-3 w-3" /></span>;
}

function FlowNode({ title, body, tone }: { title: string; body: string; tone?: "msg" }) {
  return (
    <div className={`min-w-0 rounded-lg border px-3 py-2 text-xs ${tone === "msg" ? "border-primary bg-primary/10" : "bg-muted/40"}`}>
      <div className="font-semibold">{title}</div>
      <div className="break-words text-muted-foreground">{body}</div>
    </div>
  );
}

function JourneyDetails({ plan }: { plan: JourneyPlan }) {
  return (
    <>
      <div>
        <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Journey to create</h3>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <FlowNode title="Audience" body={`${num(plan.matching)} ${OBJECT_LABELS[plan.object].toLowerCase()}`} />
          <FlowNode title="Starts" body={formatIstStart(plan.start_iso)} />
          <FlowNode title="WhatsApp" body={plan.template?.name ?? plan.template_name} tone="msg" />
          <FlowNode title="End" body="Journey completes" />
        </div>
      </div>
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">Name</dt><dd>{plan.journey_name}</dd>
        <dt className="text-muted-foreground">Audience</dt><dd>{plan.filters_text.join(" and ") || `All ${OBJECT_LABELS[plan.object].toLowerCase()}`}</dd>
        {plan.template && <><dt className="text-muted-foreground">Message</dt><dd>"{plan.template.body}"</dd></>}
        <dt className="text-muted-foreground">Estimated cost</dt><dd>{inr(plan.cost_estimate)} <span className="text-xs text-muted-foreground">(estimate)</span></dd>
        <dt className="text-muted-foreground">Sample</dt>
        <dd className="flex flex-wrap gap-1.5">{plan.sample.length ? plan.sample.map((s) => <span key={s} className="rounded bg-muted px-2 py-0.5 text-xs">{s}</span>) : "—"}</dd>
      </dl>
    </>
  );
}

function TemplateDetails({ plan }: { plan: TemplatePlan }) {
  return (
    <>
      <div>
        <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Template to create</h3>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <FlowNode title="Name" body={`bb_${plan.name}`} tone="msg" />
          <FlowNode title="Category" body={plan.category.charAt(0) + plan.category.slice(1).toLowerCase()} />
          <FlowNode title="Language" body={plan.language === "hi" ? "Hindi" : "English"} />
          <FlowNode title="Media" body={plan.content_type === "media" ? "Attached file" : "None"} />
        </div>
      </div>
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">Message</dt><dd className="whitespace-pre-wrap">"{plan.body}"</dd>
        {plan.content_type === "media" && plan.media_url && (
          <><dt className="text-muted-foreground">Attachment</dt><dd><a href={plan.media_url} target="_blank" rel="noreferrer" className="text-primary hover:underline">View file</a></dd></>
        )}
      </dl>
    </>
  );
}

type LocationState = { runId?: string; plan?: AgentPlan; toolCalls?: ToolCallLogEntry[] } | null;

export default function AgenticMarketingPlanReview() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const qc = useQueryClient();

  const [runId, setRunId] = useState<string | null>(null);
  const [plan, setPlan] = useState<AgentPlan | null>(null);
  const [toolCalls, setToolCalls] = useState<ToolCallLogEntry[]>([]);
  const [status, setStatus] = useState<string | null>(null); // null = freshly planned, still actionable
  const [loading, setLoading] = useState(false);
  const [confirmCap, setConfirmCap] = useState(false);
  const [created, setCreated] = useState<ApproveResponse | null>(null);

  useEffect(() => {
    const state = location.state as LocationState;
    if (state?.runId && state.plan) {
      setRunId(state.runId);
      setPlan(state.plan);
      setToolCalls(state.toolCalls ?? []);
      setStatus(null);
      try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* best-effort */ }
      return;
    }

    const runParam = searchParams.get("run");
    if (runParam) {
      setLoading(true);
      (async () => {
        const { data, error } = await supabase
          .from("agentic_marketing_runs")
          .select("id, status, plan, tool_calls")
          .eq("id", runParam)
          .maybeSingle();
        setLoading(false);
        if (error || !data) {
          toast.error("Could not load that plan");
          return;
        }
        setRunId(data.id);
        setPlan(data.plan as unknown as AgentPlan);
        setToolCalls((data.tool_calls as unknown as ToolCallLogEntry[]) ?? []);
        setStatus(data.status);
      })();
      return;
    }

    try {
      const cached = sessionStorage.getItem(STORAGE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as LocationState;
        if (parsed?.runId && parsed.plan) {
          setRunId(parsed.runId);
          setPlan(parsed.plan);
          setToolCalls(parsed.toolCalls ?? []);
          setStatus(null);
        }
      }
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const approve = useMutation({
    mutationFn: () => approveRun(runId!, confirmCap),
    onSuccess: (r) => { setCreated(r); qc.invalidateQueries({ queryKey: ["agentic-marketing-runs"] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const reject = useMutation({
    mutationFn: () => rejectRun(runId!),
    onSuccess: () => {
      toast.success("Plan discarded");
      qc.invalidateQueries({ queryKey: ["agentic-marketing-runs"] });
      navigate("/communication-center?tab=agentic-marketing");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const editPrompt = () => {
    navigate("/communication-center?tab=agentic-marketing");
  };

  if (loading) {
    return (
      <Layout>
        <div className="flex min-h-[60vh] items-center justify-center text-muted-foreground">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading plan…
        </div>
      </Layout>
    );
  }

  if (!plan) {
    return (
      <Layout>
        <div className="flex flex-col items-center justify-center gap-4 p-4" style={{ minHeight: "60vh" }}>
          <p className="text-muted-foreground">No plan data available</p>
          <Button onClick={() => navigate("/communication-center?tab=agentic-marketing")}>
            <ArrowLeft className="mr-2 h-4 w-4" /> Back to Agentic Marketing
          </Button>
        </div>
      </Layout>
    );
  }

  const isQuestion = plan.kind === "question";
  const blocked = !isQuestion && plan.blocked;
  const followups = !isQuestion ? plan.followups ?? [] : [];
  const needsCap = plan.kind === "journey" && plan.needs_second_confirmation;
  const busy = approve.isPending || reject.isPending;
  const isPast = status !== null; // loaded from history, not freshly planned
  const statusTone: Record<string, string> = {
    approved: "bg-success/10 text-success", planned: "bg-primary/10 text-primary",
    rejected: "bg-destructive/10 text-destructive", failed: "bg-destructive/10 text-destructive",
  };

  return (
    <Layout>
      <div className="min-h-screen bg-background pb-28">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b bg-card p-4">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="icon" onClick={() => navigate("/communication-center?tab=agentic-marketing")}>
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div>
              <h1 className="flex items-center gap-2 text-xl font-semibold"><Sparkles className="h-5 w-5 text-primary" /> Agent plan</h1>
              <p className="text-sm text-muted-foreground">What the agent understood from your prompt</p>
            </div>
          </div>
          {isPast && status && (
            <Badge className={statusTone[status] ?? ""} variant="outline">
              {status === "approved" ? "Draft created" : status === "planned" ? "Planned" : status}
            </Badge>
          )}
        </div>

        <div className="space-y-4 p-4">
          {isQuestion ? (
            <Card>
              <CardContent className="p-4 text-sm">{plan.question}</CardContent>
            </Card>
          ) : (
            <>
              <Card className={blocked ? "border-destructive" : "border-primary"}>
                <CardContent className="space-y-4 p-4">
                  {plan.kind === "template" ? <TemplateDetails plan={plan} /> : <JourneyDetails plan={plan} />}
                </CardContent>
              </Card>

              {followups.length > 0 && (
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-base">Next steps</CardTitle></CardHeader>
                  <CardContent className="space-y-2">
                    {followups.map((f, i) => (
                      <div key={i} className="flex items-start gap-2 rounded-lg bg-muted/40 p-3 text-sm">
                        <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                        <div>
                          <p>Once this is ready: {f}</p>
                          <p className="mt-1 text-xs text-muted-foreground">Not created automatically — set this up yourself from Journey Builder or Agentic Marketing once ready.</p>
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Checks</CardTitle></CardHeader>
                <CardContent>
                  <ul className="space-y-1.5">
                    {plan.checks.map((c, i) => <li key={i} className="flex items-start gap-2 text-sm">{checkIcon(c.level)}<span>{c.message}</span></li>)}
                  </ul>
                </CardContent>
              </Card>

              {toolCalls.length > 0 && !isPast && (
                <ul className="space-y-1 text-xs text-muted-foreground">
                  {toolCalls.map((t, i) => (
                    <li key={i}>Called <code className="rounded bg-muted px-1">{t.name}</code>{t.error ? <span className="text-destructive"> — {t.error}</span> : null}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>

        {!isQuestion && !created && !isPast && (
          <div className="fixed bottom-0 left-0 right-0 z-20 border-t bg-card p-3">
            {needsCap && !blocked && (
              <label className="mb-2 flex items-center gap-2 text-sm">
                <Checkbox checked={confirmCap} onCheckedChange={(v) => setConfirmCap(v === true)} /> I confirm sending to this larger audience
              </label>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => reject.mutate()}>Discard</Button>
              <Button variant="outline" disabled={busy} onClick={editPrompt}>Edit prompt</Button>
              <Button disabled={blocked || busy || (needsCap && !confirmCap)} onClick={() => approve.mutate()}>
                {approve.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {plan.kind === "template" ? "Create & submit template" : "Create draft journey"}
              </Button>
            </div>
          </div>
        )}

        {created && (
          <div className="fixed bottom-0 left-0 right-0 z-20 border-t bg-card p-3">
            {created.kind === "journey" ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">Draft journey created. Submit it for approval in Journey Builder.</p>
                <div className="flex gap-2">
                  <Button asChild size="sm"><Link to={`/communication-center?tab=journey-builder&journey=${created.journey_id}`}>Open journey</Link></Button>
                  <Button size="sm" variant="outline" onClick={() => navigate("/communication-center?tab=agentic-marketing")}>Start another</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">Template created and submitted to WhatsApp for approval.</p>
                <div className="flex gap-2">
                  <Button asChild size="sm"><Link to="/communication-center?tab=whatsapp">Open WhatsApp tab</Link></Button>
                  <Button size="sm" variant="outline" onClick={() => navigate("/communication-center?tab=agentic-marketing")}>Start another</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Layout>
  );
}
