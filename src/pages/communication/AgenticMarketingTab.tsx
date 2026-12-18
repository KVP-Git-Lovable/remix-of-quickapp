import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Copy, ListChecks, Loader2, Paperclip, Plus, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { planPrompt, saveAgentSettings } from "@/lib/agenticMarketing/client";
import { countMatching, nameKeyFor, sampleMatching } from "@/lib/agenticMarketing/preview";
import { RETAILER_FIELDS } from "@/lib/agenticMarketing/retailerFields";
import { DISTRIBUTOR_FIELDS } from "@/lib/agenticMarketing/distributorFields";
import { EVENT_LEAD_FIELDS } from "@/lib/agenticMarketing/eventLeadFields";
import { LEAD_FIELDS } from "@/lib/agenticMarketing/leadFields";
import {
  DEFAULT_AGENT_SETTINGS, OBJECT_LABELS,
  type AgentCondition, type AgentFieldDef, type AgentObjectKey, type AgentSettings,
} from "@/lib/agenticMarketing/types";

const COMPOSE_DRAFT_KEY = "agenticMarketingComposeDraft";

const NO_VALUE_OPS = new Set(["is_empty", "is_not_empty"]);

const FIELDS_BY_OBJECT: Record<AgentObjectKey, AgentFieldDef[]> = {
  retailers: RETAILER_FIELDS,
  distributors: DISTRIBUTOR_FIELDS,
  event_leads: EVENT_LEAD_FIELDS,
  leads: LEAD_FIELDS,
};

const EXAMPLES: Record<AgentObjectKey, { label: string; text: string }[]> = {
  retailers: [
    { label: "Welcome offer", text: "Send 'welcome_offer' to Retailers in category 'Pharmacy', starting tomorrow at 10am" },
    { label: "Draft new template", text: "Create a new WhatsApp template called 'staging_quickapp_welcome' with the message 'Dear customer, welcome to QuickApp. Your default login is your phone number and the password is 123456.'" },
  ],
  distributors: [
    { label: "Festive greeting", text: "Send 'festive_greeting' to Distributors in state 'Karnataka', starting next Monday" },
  ],
  event_leads: [
    { label: "Follow-up", text: "Send 'event_followup' to Event leads, starting tomorrow" },
  ],
  leads: [
    { label: "New lead nudge", text: "Send 'lead_welcome' to Leads with lead_status 'New', starting tomorrow at 10am" },
  ],
};

const num = (n: number) => Math.round(n).toLocaleString("en-IN");

/* ------------------------------ filter row ------------------------------ */

function FilterRow({ fields, c, onChange, onRemove }: {
  fields: AgentFieldDef[]; c: AgentCondition; onChange: (n: AgentCondition) => void; onRemove: () => void;
}) {
  const def = fields.find((f) => f.key === c.field) ?? fields[0];
  const needsValue = !NO_VALUE_OPS.has(c.operator);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={c.field} onValueChange={(f) => { const d = fields.find((x) => x.key === f); onChange({ field: f, operator: d?.operators[0] ?? "equals", value: "" }); }}>
        <SelectTrigger className="h-8 w-[160px]" aria-label="Field"><SelectValue /></SelectTrigger>
        <SelectContent>{fields.map((f) => <SelectItem key={f.key} value={f.key}>{f.label}</SelectItem>)}</SelectContent>
      </Select>
      <Select value={c.operator} onValueChange={(op) => onChange({ ...c, operator: op, values: undefined })}>
        <SelectTrigger className="h-8 w-[150px]" aria-label="Operator"><SelectValue /></SelectTrigger>
        <SelectContent>{def.operators.map((o) => <SelectItem key={o} value={o}>{o.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
      </Select>
      {needsValue && (
        c.operator === "is_any_of" ? (
          <Input className="h-8 w-[200px]" aria-label="Values" placeholder="Value1, Value2" value={(c.values ?? []).join(", ")}
            onChange={(e) => onChange({ ...c, values: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })} />
        ) : (
          <Input className="h-8 w-[150px]" aria-label="Value" type={def.type === "date" ? "date" : def.type === "number" ? "number" : "text"}
            value={c.value ?? ""} onChange={(e) => onChange({ ...c, value: e.target.value })} />
        )
      )}
      {c.operator === "between" && (
        <Input className="h-8 w-[150px]" aria-label="To" type={def.type === "date" ? "date" : "number"} value={c.value2 ?? ""} onChange={(e) => onChange({ ...c, value2: e.target.value })} />
      )}
      <Button size="icon" variant="ghost" className="h-8 w-8" onClick={onRemove} aria-label="Remove filter"><X className="h-4 w-4" /></Button>
    </div>
  );
}

/* ---------------------------- template picker ----------------------------- */

type TemplateOption = { id: string; name: string; category: string; status: string; twilio_content_sid: string | null };

/** Approved, Twilio-synced WhatsApp templates, so the exact name can be pasted into the prompt. */
function TemplatePicker() {
  const [open, setOpen] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ["agentic-marketing-templates"],
    enabled: open,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_templates")
        .select("id, name, category, status, twilio_content_sid")
        .eq("status", "approved")
        .order("name");
      if (error) throw error;
      return ((data ?? []) as TemplateOption[]).filter((t) => !!t.twilio_content_sid);
    },
  });

  const copy = async (name: string) => {
    try {
      await navigator.clipboard.writeText(name);
      toast.success(`Copied ${name}`);
    } catch {
      toast.error("Could not copy. Select the name and copy it by hand.");
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className="h-7 gap-1.5"><ListChecks className="h-3.5 w-3.5" /> Templates</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(92vw,380px)] p-0">
        <div className="border-b px-3 py-2">
          <p className="text-sm font-medium">Approved, Twilio-synced templates</p>
          <p className="text-xs text-muted-foreground">Copy a name and paste it into your prompt.</p>
        </div>
        <div className="max-h-[60vh] overflow-y-auto p-1">
          {isLoading ? (
            <div className="space-y-2 p-2"><Skeleton className="h-8" /><Skeleton className="h-8" /></div>
          ) : error ? (
            <p className="p-3 text-sm text-destructive">Could not load templates: {(error as Error).message}</p>
          ) : !data?.length ? (
            <p className="p-3 text-sm text-muted-foreground">No approved, Twilio-synced templates yet. Create and sync one on the WhatsApp tab first.</p>
          ) : data.map((t) => (
            <div key={t.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/60">
              <code className="min-w-0 flex-1 select-all break-all text-xs">{t.name}</code>
              <Badge variant="outline" className="shrink-0 text-[10px] font-normal">{t.category?.toLowerCase()}</Badge>
              <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0" onClick={() => copy(t.name)} aria-label={`Copy ${t.name}`}><Copy className="h-3.5 w-3.5" /></Button>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/* ------------------------------- run history ------------------------------ */

type RunRow = {
  id: string; prompt: string; status: string; created_at: string; journey_id: string | null; created_by: string | null;
  plan: { kind?: string; object?: string; matching?: number } | null;
};

function RunHistory() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["agentic-marketing-runs"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("agentic_marketing_runs")
        .select("id, prompt, status, created_at, journey_id, created_by, plan")
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return (data ?? []) as unknown as RunRow[];
    },
  });

  const creatorIds = useMemo(() => Array.from(new Set((data ?? []).map((r) => r.created_by).filter(Boolean))) as string[], [data]);
  const { data: creatorProfiles = [] } = useQuery({
    queryKey: ["agentic-marketing-run-creators", creatorIds.join(",")],
    queryFn: async () => {
      if (creatorIds.length === 0) return [];
      const { data, error } = await supabase.from("profiles").select("id, full_name").in("id", creatorIds);
      if (error) throw error;
      return data as Array<{ id: string; full_name: string | null }>;
    },
    enabled: creatorIds.length > 0,
  });
  const creatorName = (id: string | null) => (id && creatorProfiles.find((p) => p.id === id)?.full_name) || "Unknown";

  if (isLoading) return <Skeleton className="h-24" />;
  if (error) return <p className="text-sm text-destructive">Could not load runs: {(error as Error).message}</p>;
  if (!data?.length) return <p className="text-sm text-muted-foreground">No plans yet. Describe a campaign on the Compose tab.</p>;
  const tone: Record<string, string> = { approved: "bg-success/10 text-success", planned: "bg-primary/10 text-primary", rejected: "bg-destructive/10 text-destructive", failed: "bg-destructive/10 text-destructive" };
  return (
    <div className="space-y-2">
      {data.map((r) => (
        <Card key={r.id}>
          <CardContent className="space-y-1.5 py-3">
            <p className="text-sm">"{r.prompt}"</p>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge className={tone[r.status] ?? ""} variant="outline">{r.status === "approved" ? "Draft created" : r.status === "planned" ? "Planned" : r.status}</Badge>
              <span>{r.plan?.object ? OBJECT_LABELS[r.plan.object as AgentObjectKey] ?? r.plan.object : "—"}</span>
              <span>{format(new Date(r.created_at), "d MMM yyyy, h:mm a")}</span>
              <span>by {creatorName(r.created_by)}</span>
              {typeof r.plan?.matching === "number" && <span>{num(r.plan.matching)} recipients</span>}
              {r.journey_id && <Link className="text-primary hover:underline" to={`/communication-center?tab=journey-builder&journey=${r.journey_id}`}>Open journey</Link>}
              <Link className="text-primary hover:underline" to={`/agentic-marketing-plan?run=${r.id}`}>View plan</Link>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/* -------------------------------- guardrails ------------------------------ */

function Guardrails() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["agentic-marketing-settings"],
    queryFn: async () => {
      const { data } = await supabase.from("agentic_marketing_settings").select("*").limit(1).maybeSingle();
      return { ...DEFAULT_AGENT_SETTINGS, ...(data ?? {}) } as AgentSettings;
    },
  });
  const [draft, setDraft] = useState<Partial<AgentSettings>>({});
  const value = { ...DEFAULT_AGENT_SETTINGS, ...data, ...draft } as AgentSettings;
  const save = useMutation({
    mutationFn: () => saveAgentSettings(value),
    onSuccess: () => { toast.success("Guardrails saved"); setDraft({}); qc.invalidateQueries({ queryKey: ["agentic-marketing-settings"] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const field = (k: keyof AgentSettings, label: string, hint: string, step = "1") => (
    <div className="flex flex-col gap-1 border-b py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between">
      <div><Label htmlFor={`g-${k}`}>{label}</Label><p className="text-xs text-muted-foreground">{hint}</p></div>
      <Input id={`g-${k}`} className="w-28" type="number" step={step} value={value[k]} onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })} />
    </div>
  );
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle className="text-base">Limits</CardTitle></CardHeader>
        <CardContent>
          {field("audience_cap", "Maximum audience per run", "Larger audiences need a second confirmation.")}
          {field("send_window_start", "Send window starts (hour, IST)", "Messages can only be scheduled at or after this hour.")}
          {field("send_window_end", "Send window ends (hour, IST)", "Messages can only be scheduled before this hour.")}
          {field("ad_spend_cap", "Daily ad spend cap (₹)", "Reserved for a future Meta-ads arm; unused today.")}
          {field("cost_per_message", "Estimated cost per message (₹)", "Used only for the estimate on a plan.", "0.05")}
          <div className="pt-3"><Button onClick={() => save.mutate()} disabled={save.isPending || Object.keys(draft).length === 0}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button></div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Always on</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p><b>Drafts only.</b> The agent creates a draft journey. It never activates, publishes or sends.</p>
          <p><b>Another set of eyes.</b> A draft journey still goes through Submit for Approval, then Approve and Publish, in Journey Builder.</p>
          <p><b>No WhatsApp opt-out list exists yet</b> for Retailers, Distributors, Event leads or Leads — nobody is excluded on that basis today.</p>
          <p><b>Only approved, Twilio-synced WhatsApp templates</b> can be used.</p>
          <p><b>Meta/Facebook ads are not supported yet</b> — only WhatsApp journeys.</p>
          <p><b>Who can use it:</b> system administrators only.</p>
        </CardContent>
      </Card>
    </div>
  );
}

/* --------------------------------- page ---------------------------------- */

export default function AgenticMarketingTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [object, setObject] = useState<AgentObjectKey>("retailers");
  const [filters, setFilters] = useState<AgentCondition[]>([]);
  const [prompt, setPrompt] = useState("");
  const [limit, setLimit] = useState(10);
  const [attachmentUrl, setAttachmentUrl] = useState<string | null>(null);
  const [attachmentName, setAttachmentName] = useState<string | null>(null);
  const [attachmentMimeType, setAttachmentMimeType] = useState<string>("");
  const [attachmentUploading, setAttachmentUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Hydrate from a stashed draft if we were sent back here via "Edit prompt" on the
  // full-page plan review, so the admin doesn't lose what they'd already filled in.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(COMPOSE_DRAFT_KEY);
      if (!raw) return;
      sessionStorage.removeItem(COMPOSE_DRAFT_KEY);
      const draft = JSON.parse(raw) as {
        object?: AgentObjectKey; prompt?: string; filters?: AgentCondition[];
        attachmentUrl?: string | null; attachmentName?: string | null; attachmentMimeType?: string;
      };
      if (draft.object) setObject(draft.object);
      if (draft.prompt) setPrompt(draft.prompt);
      if (draft.filters) setFilters(draft.filters);
      if (draft.attachmentUrl) {
        setAttachmentUrl(draft.attachmentUrl);
        setAttachmentName(draft.attachmentName ?? null);
        setAttachmentMimeType(draft.attachmentMimeType ?? "");
      }
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Same upload pattern as WhatsAppTemplatesPanel's own header-media uploader —
  // same bucket, so a template drafted here shows up with working media exactly
  // the same way a manually-created one would.
  const handleAttachmentUpload = async (file: File) => {
    if (file.size > 16 * 1024 * 1024) {
      toast.error("File too large (max 16 MB)");
      return;
    }
    setAttachmentUploading(true);
    try {
      const { data: { user: authUser } } = await supabase.auth.getUser();
      if (!authUser) throw new Error("Not signed in");
      const ext = file.name.split(".").pop() || "bin";
      const path = `${authUser.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { error: upErr } = await supabase.storage.from("whatsapp-media").upload(path, file, {
        contentType: file.type, cacheControl: "3600",
      });
      if (upErr) throw upErr;
      const { data: pub } = supabase.storage.from("whatsapp-media").getPublicUrl(path);
      setAttachmentUrl(pub.publicUrl);
      setAttachmentName(file.name);
      setAttachmentMimeType(file.type);
      toast.success("File uploaded");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setAttachmentUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };
  const clearAttachment = () => { setAttachmentUrl(null); setAttachmentName(null); setAttachmentMimeType(""); };

  const fields = FIELDS_BY_OBJECT[object];
  const nameKey = nameKeyFor(object);

  const selectObject = (o: AgentObjectKey) => {
    setObject(o);
    setFilters([]);
    setLimit(10);
  };

  const validFilters = useMemo(() => filters.filter((c) => c.field && c.operator), [filters]);

  const { data: matchingCount, isLoading: countLoading } = useQuery({
    queryKey: ["agentic-marketing-count", object, JSON.stringify(validFilters)],
    queryFn: () => countMatching(object, validFilters),
  });
  const { data: sample = [], isLoading: sampleLoading } = useQuery({
    queryKey: ["agentic-marketing-sample", object, JSON.stringify(validFilters), limit],
    queryFn: () => sampleMatching(object, validFilters, limit),
  });

  const plan = useMutation({
    mutationFn: () => planPrompt(object, prompt.trim(), validFilters, attachmentUrl ? { url: attachmentUrl, mimeType: attachmentMimeType } : undefined),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["agentic-marketing-runs"] });
      try {
        sessionStorage.setItem(COMPOSE_DRAFT_KEY, JSON.stringify({
          object, prompt, filters, attachmentUrl, attachmentName, attachmentMimeType,
        }));
      } catch { /* best-effort */ }
      navigate("/agentic-marketing-plan", { state: { runId: r.run_id, plan: r.plan, toolCalls: r.tool_calls } });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const addFilter = () => setFilters([...filters, { field: fields[0].key, operator: fields[0].operators[0], value: "" }]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-lg font-bold tracking-tight md:text-2xl"><Sparkles className="h-6 w-6 text-primary" /> Agentic Marketing</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Choose who to reach, filter them, then describe the campaign in plain words — or ask the agent to draft a brand-new WhatsApp template.
          You approve before anything is created. A draft journey still needs the usual Submit for Approval → Approve → Publish steps before it can run,
          and a drafted template is immediately submitted to WhatsApp for its own separate approval.
        </p>
      </div>

      <Tabs defaultValue="compose">
        <TabsList>
          <TabsTrigger value="compose">Compose</TabsTrigger>
          <TabsTrigger value="runs">Run history</TabsTrigger>
          <TabsTrigger value="rules">Guardrails</TabsTrigger>
        </TabsList>

        <TabsContent value="compose" className="mt-4">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <div className="min-w-0 space-y-4">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">1. Object</CardTitle></CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  {(Object.keys(OBJECT_LABELS) as AgentObjectKey[]).map((o) => (
                    <button
                      key={o}
                      type="button"
                      aria-pressed={object === o}
                      onClick={() => selectObject(o)}
                      className={`min-w-[140px] flex-1 rounded-lg border px-3 py-2 text-left transition-colors ${
                        object === o ? "border-primary bg-primary/10" : "hover:border-primary/50"
                      }`}
                    >
                      <b className="block text-sm">{OBJECT_LABELS[o]}</b>
                      <span className="text-xs text-muted-foreground">{object === o && !countLoading ? `${num(matchingCount ?? 0)} matching` : "Select"}</span>
                    </button>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">2. Filter</CardTitle></CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-4" aria-live="polite">
                    <div className="rounded-lg bg-muted/50 px-3 py-2"><div className="text-[11px] text-muted-foreground">Matching</div><div className="text-lg font-semibold tabular-nums">{countLoading ? "…" : num(matchingCount ?? 0)}</div></div>
                  </div>
                  <div className="space-y-2">
                    {filters.length === 0 && <p className="text-xs text-muted-foreground">No filters: every {OBJECT_LABELS[object].toLowerCase()} record with a phone number is included.</p>}
                    {filters.map((c, i) => (
                      <FilterRow key={i} fields={fields} c={c} onChange={(n) => setFilters(filters.map((x, j) => (j === i ? n : x)))} onRemove={() => setFilters(filters.filter((_, j) => j !== i))} />
                    ))}
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={addFilter}><Plus className="mr-1 h-3.5 w-3.5" /> Add filter</Button>
                      {filters.length > 0 && <Button size="sm" variant="ghost" onClick={() => setFilters([])}>Clear</Button>}
                    </div>
                  </div>
                  <div className="overflow-x-auto rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow><TableHead>Name</TableHead><TableHead>Phone</TableHead></TableRow>
                      </TableHeader>
                      <TableBody>
                        {sampleLoading ? (
                          <TableRow><TableCell colSpan={2}><Skeleton className="h-6" /></TableCell></TableRow>
                        ) : sample.length === 0 ? (
                          <TableRow><TableCell colSpan={2} className="text-muted-foreground">No records match these filters.</TableCell></TableRow>
                        ) : sample.map((r, i) => (
                          <TableRow key={String(r.id ?? i)}>
                            <TableCell className="whitespace-nowrap">{String(r[nameKey] ?? "—")}</TableCell>
                            <TableCell>{String(r.phone ?? "—")}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground">
                    <span>Showing up to {limit} of {num(matchingCount ?? 0)}</span>
                    {(matchingCount ?? 0) > limit && <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 15)}>Show more</Button>}
                  </div>
                </CardContent>
              </Card>
            </div>

            <div className="min-w-0 space-y-4">
              <Card>
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-base">3. Tell the agent what to do</CardTitle>
                    <div className="flex flex-wrap items-center gap-2">
                      <TemplatePicker />
                      <Badge variant="outline">{OBJECT_LABELS[object]}: {countLoading ? "…" : num(matchingCount ?? 0)} selected</Badge>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <Label htmlFor="agent-prompt" className="text-xs text-muted-foreground">The agent works on the {OBJECT_LABELS[object].toLowerCase()} matching your filters, plus anything you say here. You can also ask it to draft a brand-new WhatsApp template.</Label>
                  <Textarea id="agent-prompt" rows={5} maxLength={1500} value={prompt} onChange={(e) => setPrompt(e.target.value)}
                    placeholder={`e.g. Send 'template_name' to ${OBJECT_LABELS[object]}, starting tomorrow at 10am`} />
                  <div className="flex flex-wrap gap-1.5">
                    {EXAMPLES[object].map((e) => <button key={e.label} type="button" className="rounded-full border bg-muted/50 px-2.5 py-1 text-xs hover:border-primary" onClick={() => setPrompt(e.text)}>{e.label}</button>)}
                  </div>
                  <input
                    ref={fileInputRef} type="file" accept="image/*,video/*,application/pdf" className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) handleAttachmentUpload(f); }}
                  />
                  {attachmentUrl ? (
                    <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-1.5 text-xs">
                      <Paperclip className="h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{attachmentName}</span>
                      <Button size="icon" variant="ghost" className="h-6 w-6 shrink-0" onClick={clearAttachment} aria-label="Remove attachment"><X className="h-3.5 w-3.5" /></Button>
                    </div>
                  ) : (
                    <Button type="button" size="sm" variant="outline" disabled={attachmentUploading} onClick={() => fileInputRef.current?.click()}>
                      {attachmentUploading ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Paperclip className="mr-2 h-3.5 w-3.5" />}
                      {attachmentUploading ? "Uploading…" : "Attach image / video (for a new template)"}
                    </Button>
                  )}
                  <Button onClick={() => plan.mutate()} disabled={plan.isPending || prompt.trim().length < 5}>
                    {plan.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
                    {plan.isPending ? "Planning…" : "Plan with agent"}
                  </Button>
                </CardContent>
              </Card>

              {plan.isPending && (
                <Card>
                  <CardContent className="py-3">
                    <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Reading your prompt and checking it against your data…</p>
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="runs" className="mt-4"><RunHistory /></TabsContent>
        <TabsContent value="rules" className="mt-4"><Guardrails /></TabsContent>
      </Tabs>
    </div>
  );
}
