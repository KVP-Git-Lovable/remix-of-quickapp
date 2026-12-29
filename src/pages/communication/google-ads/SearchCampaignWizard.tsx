// Search campaign creation for admins: Basics > Targeting > Keywords > Ads > Review.
// A draft is saved in QuickApp. "Check with Google" asks Google to validate without creating anything.
// "Create paused campaign" creates it in Google Ads as PAUSED. Enabling is a separate, confirmed action on the Campaigns screen.
// All rules are checked again on the server; this screen only helps the admin see problems early.
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, CheckCircle2, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { validateSearchPayload } from "../../../../supabase/functions/_shared/google-ads-search";
import SearchAdPreview from "./SearchAdPreview";
import { Stepper } from "./WizardShell";
import { defaultBidding, objectiveLabel, withObjective, type ObjectiveId } from "./objectives";
import { callCampaigns, emptySearchForm, formToPayload, fmtMoney, isFail, okData, parseKeywordLines, payloadToForm, statusLabel, type ApiFail, type SearchForm } from "./lib";
import { DataNotice, Note, useAccount, useReports } from "./ui";

const STEPS = [{ id: "basics", label: "Basics" }, { id: "targeting", label: "Targeting" }, { id: "keywords", label: "Keywords" }, { id: "ads", label: "Ads" }, { id: "review", label: "Review" }];
const BIDDING: { value: string; label: string; help: string }[] = [
  { value: "MAXIMIZE_CLICKS", label: "Maximize clicks", help: "Google tries to get the most clicks for your budget. You may set a ceiling per click." },
  { value: "MAXIMIZE_CONVERSIONS", label: "Maximize conversions", help: "Needs conversion tracking in Google Ads to work well." },
  { value: "MANUAL_CPC", label: "Manual CPC", help: "You set the bid per click yourself." },
];

export function Field({ label, htmlFor, error, hint, children }: { label: string; htmlFor?: string; error?: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && !error && <p className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function TextList({ id, items, onChange, min, max, maxLen, placeholder, error }: { id: string; items: string[]; onChange: (v: string[]) => void; min: number; max: number; maxLen: number; placeholder: string; error?: string }) {
  return (
    <div className="space-y-2">
      {items.map((v, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input id={`${id}-${i}`} value={v} onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} placeholder={`${placeholder} ${i + 1}`} aria-label={`${placeholder} ${i + 1}`} />
          <span className={`text-xs tabular-nums w-12 text-right ${v.length > maxLen ? "text-destructive" : "text-muted-foreground"}`}>{v.length}/{maxLen}</span>
          <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={items.length <= min} onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label={`Remove ${placeholder} ${i + 1}`}><Trash2 className="h-4 w-4" /></Button>
        </div>
      ))}
      <div className="flex items-center gap-3">
        <Button type="button" variant="outline" size="sm" disabled={items.length >= max} onClick={() => onChange([...items, ""])}><Plus className="h-3.5 w-3.5 mr-1" />Add</Button>
        <span className="text-xs text-muted-foreground">At least {min}, up to {max}</span>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function LocationPicker({ value, onChange, error }: { value: { id: string; name: string }[]; onChange: (v: { id: string; name: string }[]) => void; error?: string }) {
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 450);
  const res = useReports<{ locations: { id: string; name: string; canonical_name: string; target_type: string }[] }>("geo", { action: "geo_search", query: q }, q.length >= 2);
  return (
    <div className="space-y-2">
      <Input id="gads-location-search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search a city, state or country in India" aria-label="Search locations" />
      {q.length >= 2 && isFail(res.data) && <DataNotice result={res.data} title="Location search unavailable" />}
      {q.length >= 2 && okData(res.data) && (
        <div className="rounded border divide-y max-h-48 overflow-auto">
          {okData(res.data).locations.length === 0 && <p className="text-sm text-muted-foreground p-2">No matching places.</p>}
          {okData(res.data).locations.map(l => (
            <button key={l.id} type="button" className="flex w-full items-center justify-between gap-2 p-2 text-left text-sm hover:bg-muted"
              onClick={() => { if (!value.some(v => v.id === l.id)) onChange([...value, { id: l.id, name: l.canonical_name || l.name }]); setText(""); }}>
              <span>{l.canonical_name || l.name}</span><span className="text-xs text-muted-foreground">{l.target_type?.toLowerCase()}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {value.map(l => <Badge key={l.id} variant="secondary" className="gap-1">{l.name}<button type="button" aria-label={`Remove ${l.name}`} onClick={() => onChange(value.filter(v => v.id !== l.id))}><X className="h-3 w-3" /></button></Badge>)}
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function LanguagePicker({ value, onChange, error }: { value: { id: string; name: string }[]; onChange: (v: { id: string; name: string }[]) => void; error?: string }) {
  const [filter, setFilter] = useState("");
  const res = useReports<{ languages: { id: string; name: string; code: string }[] }>("languages", { action: "languages" });
  const all = okData(res.data)?.languages ?? [];
  const shown = all.filter(l => l.name?.toLowerCase().includes(filter.trim().toLowerCase())).slice(0, 12);
  return (
    <div className="space-y-2">
      {isFail(res.data) && <DataNotice result={res.data} title="Languages unavailable" />}
      {res.isLoading && <p className="text-sm text-muted-foreground">Loading languages from Google…</p>}
      {all.length > 0 && (
        <>
          <Input id="gads-language-search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search a language" aria-label="Search languages" />
          <div className="rounded border divide-y max-h-48 overflow-auto">
            {shown.map(l => {
              const on = value.some(v => v.id === l.id);
              return (
                <label key={l.id} className="flex items-center gap-2 p-2 text-sm cursor-pointer hover:bg-muted">
                  <Checkbox checked={on} onCheckedChange={(c) => onChange(c ? [...value, { id: l.id, name: l.name }] : value.filter(v => v.id !== l.id))} />{l.name}
                </label>
              );
            })}
          </div>
        </>
      )}
      <div className="flex flex-wrap gap-1.5">
        {value.map(l => <Badge key={l.id} variant="secondary" className="gap-1">{l.name}<button type="button" aria-label={`Remove ${l.name}`} onClick={() => onChange(value.filter(v => v.id !== l.id))}><X className="h-3 w-3" /></button></Badge>)}
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

interface Props { draftId?: string | null; objective?: ObjectiveId | null; onBack: () => void; onOpenCampaign: (campaignId: string) => void }

export default function SearchCampaignWizard({ draftId: initialDraftId, objective: initialObjective, onBack, onOpenCampaign }: Props) {
  const qc = useQueryClient();
  const account = useAccount();
  const acc = okData(account.data);
  const limit = acc?.daily_budget_limit ?? null;
  const currency = acc?.account?.currency_code ?? null;

  const [objective, setObjective] = useState<ObjectiveId | null>(initialObjective ?? null);
  const [form, setForm] = useState<SearchForm>(() => ({ ...emptySearchForm(), ...(defaultBidding(initialObjective) ? { bidding_strategy: defaultBidding(initialObjective)! } : {}) }));
  const [draftId, setDraftId] = useState<string | null>(initialDraftId ?? null);
  const [draftStatus, setDraftStatus] = useState<string>("draft");
  const [loading, setLoading] = useState(!!initialDraftId);
  const [step, setStep] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState<"" | "save" | "check" | "publish">("");
  const [google, setGoogle] = useState<{ valid: boolean; stage: string; errors: { field: string; message: string }[]; warnings: string[] } | null>(null);
  const [problem, setProblem] = useState<ApiFail | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [published, setPublished] = useState<{ campaignId: string } | null>(null);

  useEffect(() => {
    if (!initialDraftId) return;
    (async () => {
      const res = await callCampaigns<{ draft: { id: string; status: string; payload: unknown } }>({ action: "draft_get", draft_id: initialDraftId });
      if (isFail(res)) setProblem(res); else { setForm(payloadToForm(res.data.draft.payload)); setObjective(((res.data.draft.payload as { objective?: ObjectiveId } | null)?.objective) ?? null); setDraftStatus(res.data.draft.status); }
      setLoading(false);
    })();
  }, [initialDraftId]);

  const set = <K extends keyof SearchForm>(key: K, value: SearchForm[K]) => { setForm(f => ({ ...f, [key]: value })); setGoogle(null); };
  const validation = useMemo(() => validateSearchPayload(formToPayload(form), { maxDailyBudget: limit }), [form, limit]);
  const errorFor = (field: string) => (showErrors ? validation.errors.find(e => e.field === field || e.field.startsWith(`${field}[`))?.message : undefined);
  const locked = draftStatus === "publishing" || draftStatus === "published";
  const kwCount = parseKeywordLines(form.keywordsText).length;

  const save = async (): Promise<string | null> => {
    setBusy("save"); setProblem(null);
    const res = await callCampaigns<{ draft_id: string; status: string }>({ action: "draft_save", draft_id: draftId, campaign_type: "SEARCH", payload: withObjective(formToPayload(form), objective) });
    setBusy("");
    if (isFail(res)) { setProblem(res); return null; }
    setDraftId(res.data.draft_id); setDraftStatus(res.data.status);
    qc.invalidateQueries({ queryKey: ["gads", "drafts"] });
    return res.data.draft_id;
  };

  const saveClick = async () => { if (await save()) toast.success("Draft saved"); };

  const checkWithGoogle = async () => {
    setShowErrors(true);
    const id = await save(); if (!id) return;
    setBusy("check");
    const res = await callCampaigns<{ valid: boolean; stage: string; errors: { field: string; message: string }[]; warnings: string[] }>({ action: "draft_validate", draft_id: id });
    setBusy("");
    if (isFail(res)) { setProblem(res); return; }
    setGoogle(res.data);
    if (res.data.valid) { setDraftStatus("validated"); toast.success("Google accepted this campaign. Nothing was created."); }
  };

  const publish = async () => {
    setBusy("publish"); setProblem(null);
    const id = await save(); if (!id) { setBusy(""); setConfirmOpen(false); return; }
    setBusy("publish");
    const res = await callCampaigns<{ published: boolean; campaign_id?: string; errors?: { field: string; message: string }[] }>({ action: "publish", draft_id: id, confirm: true });
    setBusy(""); setConfirmOpen(false);
    qc.invalidateQueries({ queryKey: ["gads"] });
    if (isFail(res)) { setProblem(res); return; }
    if (!res.data.published) { setShowErrors(true); setGoogle({ valid: false, stage: "local", errors: res.data.errors ?? [], warnings: [] }); return; }
    setPublished({ campaignId: res.data.campaign_id! }); setDraftStatus("published");
  };

  if (loading) return <p className="text-sm text-muted-foreground">Loading draft…</p>;

  if (published) {
    return (
      <Card><CardContent className="p-6 space-y-3">
        <div className="flex items-center gap-2 text-green-700"><CheckCircle2 className="h-5 w-5" /><h2 className="text-lg font-semibold">Campaign created, paused</h2></div>
        <p className="text-sm">“{form.name}” now exists in Google Ads as <strong>PAUSED</strong>. Nothing is running and nothing is being spent. To start it, enable it from the Campaigns screen (it asks you to type the campaign name first).</p>
        <div className="flex gap-2"><Button onClick={() => onOpenCampaign(published.campaignId)}>Open campaign</Button><Button variant="outline" onClick={onBack}>Back</Button></div>
      </CardContent></Card>
    );
  }

  const next = () => { setShowErrors(true); setStep(s => Math.min(STEPS.length - 1, s + 1)); };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" />Choose another type</Button>
        <Badge variant="outline">{statusLabel(draftStatus)}</Badge>
      </div>
      <div>
        <h2 className="text-lg font-semibold">Search campaign</h2>
        <p className="text-sm text-muted-foreground">Text ads on Google Search. It is created paused, so nothing runs until you enable it.</p>
      </div>
      <Stepper steps={STEPS} current={step} onStep={setStep} />
      {locked && <Alert><AlertTitle>This draft cannot be edited</AlertTitle><AlertDescription>It is being published or was already created in Google Ads.</AlertDescription></Alert>}
      {problem && <DataNotice result={problem} title="Not done" />}

      <Card><CardContent className="p-4 space-y-4">
        {step === 0 && (
          <>
            <Field label="Campaign name" htmlFor="gads-name" error={errorFor("name")} hint="Shown only inside Google Ads. It must be unique in the account.">
              <Input id="gads-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={100} disabled={locked} />
            </Field>
            <Field label={`Daily budget (${currency ?? "account currency"})`} htmlFor="gads-budget" error={errorFor("daily_budget")}
              hint={limit == null ? undefined : `Allowed limit: ${fmtMoney(limit, currency)} per day. The server rejects anything above it.`}>
              <Input id="gads-budget" type="number" min="0" step="0.01" value={form.daily_budget} onChange={(e) => set("daily_budget", e.target.value)} disabled={locked} />
            </Field>
            {limit == null && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>No daily budget limit is set</AlertTitle><AlertDescription>You can save drafts, but nothing can be checked or created until an admin sets the limit in Google Ads &gt; Settings.</AlertDescription></Alert>}
            <Field label="Bidding strategy" error={errorFor("bidding_strategy")} hint={BIDDING.find(b => b.value === form.bidding_strategy)?.help}>
              <Select value={form.bidding_strategy} onValueChange={(v) => set("bidding_strategy", v)} disabled={locked}>
                <SelectTrigger className="max-w-xs"><SelectValue /></SelectTrigger>
                <SelectContent>{BIDDING.map(b => <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            {form.bidding_strategy !== "MAXIMIZE_CONVERSIONS" && (
              <Field label={form.bidding_strategy === "MANUAL_CPC" ? "Bid per click" : "Highest cost per click (optional)"} htmlFor="gads-cpc" error={errorFor("max_cpc")}>
                <Input id="gads-cpc" type="number" min="0" step="0.01" className="max-w-xs" value={form.max_cpc} onChange={(e) => set("max_cpc", e.target.value)} disabled={locked} />
              </Field>
            )}
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={form.search_partners} onCheckedChange={(c) => set("search_partners", c === true)} disabled={locked} />Also show on Google's search partner sites</label>
          </>
        )}

        {step === 1 && (
          <>
            <Field label="Locations" error={errorFor("locations")} hint="People located in these places can see the ad.">
              <LocationPicker value={form.locations} onChange={(v) => set("locations", v)} error={undefined} />
            </Field>
            <Field label="Languages" error={errorFor("languages")} hint="The language your customers use in Google.">
              <LanguagePicker value={form.languages} onChange={(v) => set("languages", v)} error={undefined} />
            </Field>
          </>
        )}

        {step === 2 && (
          <>
            <Field label="Keywords" htmlFor="gads-keywords" error={errorFor("keywords")} hint='One per line. Plain = broad match, "in quotes" = phrase match, [in brackets] = exact match.'>
              <Textarea id="gads-keywords" rows={8} value={form.keywordsText} onChange={(e) => set("keywordsText", e.target.value)} disabled={locked} placeholder={'spice powder\n"buy masala online"\n[garam masala]'} />
            </Field>
            <p className="text-xs text-muted-foreground">{kwCount} keyword{kwCount === 1 ? "" : "s"} understood.</p>
            <Field label="Negative keywords (optional)" htmlFor="gads-negatives" error={errorFor("negative_keywords")} hint="Searches containing these will not show your ad. Same notation as above.">
              <Textarea id="gads-negatives" rows={4} value={form.negativesText} onChange={(e) => set("negativesText", e.target.value)} disabled={locked} />
            </Field>
          </>
        )}

        {step === 3 && (
          <>
            <Field label="Landing page address" htmlFor="gads-url" error={errorFor("final_url")} hint="Where people go when they click the ad.">
              <Input id="gads-url" value={form.final_url} onChange={(e) => set("final_url", e.target.value)} placeholder="https://example.com/page" disabled={locked} />
            </Field>
            <Field label="Headlines" error={errorFor("headlines")} hint="Google mixes these. No exclamation marks.">
              <TextList id="gads-headline" items={form.headlines} onChange={(v) => set("headlines", v)} min={3} max={15} maxLen={30} placeholder="Headline" />
            </Field>
            <Field label="Descriptions" error={errorFor("descriptions")}>
              <TextList id="gads-description" items={form.descriptions} onChange={(v) => set("descriptions", v)} min={2} max={4} maxLen={90} placeholder="Description" />
            </Field>
            <div className="grid grid-cols-2 gap-3 max-w-md">
              <Field label="Display path 1 (optional)" htmlFor="gads-path1" error={errorFor("path1")}><Input id="gads-path1" value={form.path1} onChange={(e) => set("path1", e.target.value)} maxLength={15} disabled={locked} /></Field>
              <Field label="Display path 2 (optional)" htmlFor="gads-path2" error={errorFor("path2")}><Input id="gads-path2" value={form.path2} onChange={(e) => set("path2", e.target.value)} maxLength={15} disabled={locked} /></Field>
            </div>
            <SearchAdPreview finalUrl={form.final_url} headlines={form.headlines} descriptions={form.descriptions} path1={form.path1} path2={form.path2} />
          </>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
              <p><span className="text-muted-foreground">Name:</span> {form.name || "—"}</p>
              <p><span className="text-muted-foreground">Daily budget:</span> {form.daily_budget ? fmtMoney(Number(form.daily_budget), currency) : "—"}</p>
              {objectiveLabel(objective) && <p><span className="text-muted-foreground">Goal:</span> {objectiveLabel(objective)}</p>}
              <p><span className="text-muted-foreground">Bidding:</span> {BIDDING.find(b => b.value === form.bidding_strategy)?.label}</p>
              <p><span className="text-muted-foreground">Keywords:</span> {kwCount}</p>
              <p className="sm:col-span-2"><span className="text-muted-foreground">Locations:</span> {form.locations.map(l => l.name).join("; ") || "—"}</p>
              <p className="sm:col-span-2"><span className="text-muted-foreground">Languages:</span> {form.languages.map(l => l.name).join("; ") || "—"}</p>
            </div>
            <SearchAdPreview finalUrl={form.final_url} headlines={form.headlines} descriptions={form.descriptions} path1={form.path1} path2={form.path2} />
            {validation.warnings.map((w, i) => <Note key={i}>{w}</Note>)}
            {!validation.valid && (
              <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Fix these before creating the campaign</AlertTitle>
                <AlertDescription><ul className="list-disc pl-5">{validation.errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul></AlertDescription></Alert>
            )}
            {google && (
              google.valid
                ? <Alert><CheckCircle2 className="h-4 w-4" /><AlertTitle>Google accepted this campaign</AlertTitle><AlertDescription>Checked without creating anything.</AlertDescription></Alert>
                : <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>{google.stage === "google" ? "Google did not accept this" : "Fix these first"}</AlertTitle>
                    <AlertDescription><ul className="list-disc pl-5">{google.errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul></AlertDescription></Alert>
            )}
          </div>
        )}
      </CardContent></Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          <Button variant="outline" disabled={step === 0} onClick={() => setStep(s => s - 1)}>Back</Button>
          {step < STEPS.length - 1 && <Button onClick={next}>Next</Button>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={saveClick} disabled={locked || !form.name.trim() || busy !== ""}>{busy === "save" ? "Saving…" : "Save draft"}</Button>
          {step === STEPS.length - 1 && (
            <>
              <Button variant="outline" onClick={checkWithGoogle} disabled={locked || !validation.valid || busy !== ""}>{busy === "check" ? "Checking…" : "Check with Google"}</Button>
              <Button onClick={() => setConfirmOpen(true)} disabled={locked || !validation.valid || busy !== ""}>Create paused campaign…</Button>
            </>
          )}
        </div>
      </div>

      <Dialog open={confirmOpen} onOpenChange={(o) => { if (!o && busy !== "publish") setConfirmOpen(false); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create this campaign in Google Ads?</DialogTitle>
            <DialogDescription>“{form.name}” · {fmtMoney(Number(form.daily_budget), currency)} per day</DialogDescription>
          </DialogHeader>
          <p className="text-sm">The campaign is created <strong>paused</strong>. It will not show ads or spend money until you enable it later, which needs a separate confirmation.</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={busy === "publish"}>Cancel</Button>
            <Button onClick={publish} disabled={busy === "publish"}>{busy === "publish" ? "Creating…" : "Create paused campaign"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
