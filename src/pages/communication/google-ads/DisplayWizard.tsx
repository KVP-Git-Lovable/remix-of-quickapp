// Display campaign creation for admins: Basics > Targeting > Creative > Review. Responsive picture ads across websites and apps.
// Same safety as the other types: a draft is saved, "Check with Google" validates without creating anything, "Create paused campaign"
// creates it PAUSED. Enabling is a separate, confirmed action on the Campaigns screen. The server re-checks every rule and every picture.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, CheckCircle2, ImagePlus } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CALLS_TO_ACTION, MAX_IMAGE_BYTES } from "../../../../supabase/functions/_shared/google-ads-demandgen";
import { validateDisplayPayload } from "../../../../supabase/functions/_shared/google-ads-display";
import { ImageTile } from "./DemandGenWizard";
import { Field, LanguagePicker, LocationPicker, TextList } from "./SearchCampaignWizard";
import { Stepper } from "./WizardShell";
import { defaultBidding, objectiveLabel, withObjective, type ObjectiveId } from "./objectives";
import { fileToBase64, type ImageRole } from "./demandGenForm";
import { displayFormToPayload, emptyDisplayForm, payloadToDisplayForm, type DisplayForm } from "./displayForm";
import { callCampaigns, fmtMoney, isFail, okData, statusLabel, type ApiFail } from "./lib";
import { DataNotice, Note, useAccount } from "./ui";

const STEPS = [{ id: "basics", label: "Basics" }, { id: "targeting", label: "Targeting" }, { id: "creative", label: "Creative" }, { id: "review", label: "Review" }];
const BIDDING = [
  { value: "MAXIMIZE_CLICKS", label: "Maximize clicks", help: "Google tries to get the most clicks for your budget. You may set a ceiling per click." },
  { value: "MAXIMIZE_CONVERSIONS", label: "Maximize conversions", help: "Needs conversion tracking in Google Ads to work well." },
];

/** A simple picture of how the ad may look, built only from what was typed and uploaded. */
function DisplayPreview({ form, previews }: { form: DisplayForm; previews: Record<string, string> }) {
  const hero = form.images.find(i => i.role === "landscape");
  const logo = form.images.find(i => i.role === "logo");
  return (
    <div className="max-w-sm rounded-lg border overflow-hidden bg-background" aria-label="Ad preview">
      <div className="aspect-[1.91/1] bg-muted flex items-center justify-center text-xs text-muted-foreground">
        {hero && previews[hero.path] ? <img src={previews[hero.path]} alt="" className="w-full h-full object-cover" /> : hero ? "Picture preview shows after upload in this session" : "Add a landscape picture"}
      </div>
      <div className="p-3 space-y-1">
        <p className="text-sm font-medium">{form.long_headline || form.headlines.find(h => h.trim()) || "Headline"}</p>
        <p className="text-xs text-muted-foreground">{form.descriptions.find(d => d.trim()) || "Description"}</p>
        <div className="flex items-center gap-2 pt-1">
          <div className="h-5 w-5 rounded bg-muted overflow-hidden shrink-0">{logo && previews[logo.path] && <img src={previews[logo.path]} alt="" className="h-full w-full object-cover" />}</div>
          <p className="text-xs text-muted-foreground truncate">{form.business_name || "Business name"} · Ad</p>
          <span className="ml-auto rounded border px-2 py-0.5 text-xs">{form.call_to_action || "Learn more"}</span>
        </div>
      </div>
    </div>
  );
}

interface Props { draftId?: string | null; objective?: ObjectiveId | null; onBack: () => void; onOpenCampaign: (campaignId: string) => void }

export default function DisplayWizard({ draftId: initialDraftId, objective: initialObjective, onBack, onOpenCampaign }: Props) {
  const qc = useQueryClient();
  const account = useAccount();
  const acc = okData(account.data);
  const limit = acc?.daily_budget_limit ?? null;
  const currency = acc?.account?.currency_code ?? null;

  const [objective, setObjective] = useState<ObjectiveId | null>(initialObjective ?? null);
  const [form, setForm] = useState<DisplayForm>(() => ({ ...emptyDisplayForm(), ...(defaultBidding(initialObjective) ? { bidding_strategy: defaultBidding(initialObjective)! } : {}) }));
  const [draftId, setDraftId] = useState<string | null>(initialDraftId ?? null);
  const [draftStatus, setDraftStatus] = useState("draft");
  const [loading, setLoading] = useState(!!initialDraftId);
  const [step, setStep] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState<"" | "save" | "check" | "publish" | "upload">("");
  const [google, setGoogle] = useState<{ valid: boolean; stage: string; errors: { field: string; message: string }[]; warnings: string[] } | null>(null);
  const [problem, setProblem] = useState<ApiFail | null>(null);
  const [uploadNotes, setUploadNotes] = useState<string[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [published, setPublished] = useState<{ campaignId: string } | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!initialDraftId) return;
    (async () => {
      const res = await callCampaigns<{ draft: { id: string; status: string; payload: unknown } }>({ action: "draft_get", draft_id: initialDraftId });
      if (isFail(res)) setProblem(res); else { setForm(payloadToDisplayForm(res.data.draft.payload)); setObjective(((res.data.draft.payload as { objective?: ObjectiveId } | null)?.objective) ?? null); setDraftStatus(res.data.draft.status); }
      setLoading(false);
    })();
  }, [initialDraftId]);

  const set = <K extends keyof DisplayForm>(key: K, value: DisplayForm[K]) => { setForm(f => ({ ...f, [key]: value })); setGoogle(null); };
  const validation = useMemo(() => validateDisplayPayload(displayFormToPayload(form), { maxDailyBudget: limit }), [form, limit]);
  const errorFor = (field: string) => (showErrors ? validation.errors.find(e => e.field === field || e.field.startsWith(`${field}[`))?.message : undefined);
  const locked = draftStatus === "publishing" || draftStatus === "published";
  const count = (r: ImageRole) => form.images.filter(i => i.role === r).length;
  const busyAny = busy !== "";

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy("upload"); setProblem(null);
    const notes: string[] = [];
    for (const file of Array.from(files)) {
      if (!/^image\/(png|jpeg|gif)$/.test(file.type)) { notes.push(`${file.name}: only PNG, JPEG or GIF pictures can be used`); continue; }
      if (file.size > MAX_IMAGE_BYTES) { notes.push(`${file.name}: larger than ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB`); continue; }
      try {
        const res = await callCampaigns<{ path: string; mime: string; width: number; height: number; bytes: number; suggested_role: ImageRole | null }>({ action: "creative_upload", file_name: file.name, data_base64: await fileToBase64(file) });
        if (isFail(res)) { notes.push(`${file.name}: ${res.message}`); continue; }
        const d = res.data;
        if (typeof URL.createObjectURL === "function") setPreviews(p => ({ ...p, [d.path]: URL.createObjectURL(file) }));
        setForm(f => ({ ...f, images: [...f.images, { path: d.path, name: file.name, role: d.suggested_role === "portrait" ? "landscape" : (d.suggested_role ?? "landscape"), width: d.width, height: d.height, bytes: d.bytes, mime: d.mime }] }));
        setGoogle(null);
      } catch { notes.push(`${file.name}: could not be read`); }
    }
    setUploadNotes(notes); setBusy("");
    if (fileInput.current) fileInput.current.value = "";
  };

  const save = async (): Promise<string | null> => {
    setBusy("save"); setProblem(null);
    const res = await callCampaigns<{ draft_id: string; status: string }>({ action: "draft_save", draft_id: draftId, campaign_type: "DISPLAY", payload: withObjective(displayFormToPayload(form), objective) });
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
        <h2 className="text-lg font-semibold">Display campaign</h2>
        <p className="text-sm text-muted-foreground">Picture ads across websites and apps in Google's network. It is created paused, so nothing runs until you enable it.</p>
      </div>
      <Stepper steps={STEPS} current={step} onStep={setStep} />
      {locked && <Alert><AlertTitle>This draft cannot be edited</AlertTitle><AlertDescription>It is being published or was already created in Google Ads.</AlertDescription></Alert>}
      {problem && <DataNotice result={problem} title="Not done" />}

      <Card><CardContent className="p-4 space-y-4">
        {step === 0 && (
          <>
            <Field label="Campaign name" htmlFor="dp-name" error={errorFor("name")} hint="Shown only inside Google Ads. It must be unique in the account.">
              <Input id="dp-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={100} disabled={locked} />
            </Field>
            <Field label={`Daily budget (${currency ?? "account currency"})`} htmlFor="dp-budget" error={errorFor("daily_budget")}
              hint={limit == null ? undefined : `Allowed limit: ${fmtMoney(limit, currency)} per day. The server rejects anything above it.`}>
              <Input id="dp-budget" type="number" min="0" step="0.01" value={form.daily_budget} onChange={(e) => set("daily_budget", e.target.value)} disabled={locked} />
            </Field>
            {limit == null && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>No daily budget limit is set</AlertTitle><AlertDescription>You can save drafts, but nothing can be checked or created until an admin sets the limit in Google Ads &gt; Settings.</AlertDescription></Alert>}
            <Field label="Bidding strategy" error={errorFor("bidding_strategy")} hint={BIDDING.find(b => b.value === form.bidding_strategy)?.help}>
              <Select value={form.bidding_strategy} onValueChange={(v) => set("bidding_strategy", v)} disabled={locked}>
                <SelectTrigger className="max-w-xs"><SelectValue /></SelectTrigger>
                <SelectContent>{BIDDING.map(b => <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            {form.bidding_strategy === "MAXIMIZE_CLICKS" && (
              <Field label="Highest cost per click (optional)" htmlFor="dp-cpc" error={errorFor("max_cpc")}>
                <Input id="dp-cpc" type="number" min="0" step="0.01" className="max-w-xs" value={form.max_cpc} onChange={(e) => set("max_cpc", e.target.value)} disabled={locked} />
              </Field>
            )}
          </>
        )}

        {step === 1 && (
          <>
            <Field label="Locations" error={errorFor("locations")} hint="People located in these places can see the ad."><LocationPicker value={form.locations} onChange={(v) => set("locations", v)} /></Field>
            <Field label="Languages" error={errorFor("languages")} hint="The language your customers use in Google."><LanguagePicker value={form.languages} onChange={(v) => set("languages", v)} /></Field>
            <Note>Audience targeting by age, gender or interest is not part of Display in this version.</Note>
          </>
        )}

        {step === 2 && (
          <>
            <Field label="Landing page address" htmlFor="dp-url" error={errorFor("final_url")} hint="Where people go when they click the ad.">
              <Input id="dp-url" value={form.final_url} onChange={(e) => set("final_url", e.target.value)} placeholder="https://example.com/page" disabled={locked} />
            </Field>
            <Field label="Business name" htmlFor="dp-business" error={errorFor("business_name")} hint="Shown on the ad. Up to 25 characters.">
              <Input id="dp-business" value={form.business_name} onChange={(e) => set("business_name", e.target.value)} maxLength={25} className="max-w-xs" disabled={locked} />
            </Field>
            <Field label="Headlines" error={errorFor("headlines")} hint="Short headlines, up to 5, 30 characters each. Google mixes them.">
              <TextList id="dp-headline" items={form.headlines} onChange={(v) => set("headlines", v)} min={1} max={5} maxLen={30} placeholder="Headline" />
            </Field>
            <Field label="Long headline" htmlFor="dp-long" error={errorFor("long_headline")} hint="One longer headline, up to 90 characters.">
              <Input id="dp-long" value={form.long_headline} onChange={(e) => set("long_headline", e.target.value)} maxLength={90} disabled={locked} />
            </Field>
            <Field label="Descriptions" error={errorFor("descriptions")}>
              <TextList id="dp-description" items={form.descriptions} onChange={(v) => set("descriptions", v)} min={1} max={5} maxLen={90} placeholder="Description" />
            </Field>
            <Field label="Button on the ad" error={errorFor("call_to_action")} hint="Automatic lets Google choose.">
              <Select value={form.call_to_action === "" ? "__auto" : form.call_to_action} onValueChange={(v) => set("call_to_action", v === "__auto" ? "" : v)} disabled={locked}>
                <SelectTrigger className="max-w-xs" aria-label="Button on the ad"><SelectValue /></SelectTrigger>
                <SelectContent>{CALLS_TO_ACTION.map(c => <SelectItem key={c || "__auto"} value={c || "__auto"}>{c || "Automatic"}</SelectItem>)}</SelectContent>
              </Select>
            </Field>

            <div className="space-y-2">
              <p className="text-sm font-medium">Pictures</p>
              <ul className="text-xs text-muted-foreground list-disc pl-5 space-y-0.5">
                <li>Landscape picture (1.91:1, at least 600 x 314), at least one</li>
                <li>Square picture (1:1, at least 300 x 300), at least one</li>
                <li>Square logo (1:1, at least 128 x 128), recommended</li>
                <li>PNG, JPEG or GIF, each up to {Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB.</li>
              </ul>
              <div className="flex items-center gap-3">
                <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/gif" multiple className="hidden" aria-label="Choose pictures" onChange={(e) => upload(e.target.files)} disabled={locked || busyAny} />
                <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()} disabled={locked || busyAny}><ImagePlus className="h-4 w-4 mr-1.5" />{busy === "upload" ? "Uploading…" : "Add pictures"}</Button>
                <span className="text-xs text-muted-foreground">{count("landscape")} landscape · {count("square")} square · {count("logo")} logo</span>
              </div>
              {uploadNotes.length > 0 && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Some pictures were not added</AlertTitle><AlertDescription><ul className="list-disc pl-5">{uploadNotes.map((n, i) => <li key={i}>{n}</li>)}</ul></AlertDescription></Alert>}
              {errorFor("images") && <p className="text-xs text-destructive">{errorFor("images")}</p>}
              {form.images.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                  {form.images.map(im => (
                    <ImageTile key={im.path} image={im} preview={previews[im.path]} locked={locked}
                      onRole={(r) => set("images", form.images.map(x => (x.path === im.path ? { ...x, role: r } : x)))}
                      onRemove={() => set("images", form.images.filter(x => x.path !== im.path))} />
                  ))}
                </div>
              )}
            </div>
            <DisplayPreview form={form} previews={previews} />
          </>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
              <p><span className="text-muted-foreground">Name:</span> {form.name || "—"}</p>
              <p><span className="text-muted-foreground">Daily budget:</span> {form.daily_budget ? fmtMoney(Number(form.daily_budget), currency) : "—"}</p>
              {objectiveLabel(objective) && <p><span className="text-muted-foreground">Goal:</span> {objectiveLabel(objective)}</p>}
              <p><span className="text-muted-foreground">Bidding:</span> {BIDDING.find(b => b.value === form.bidding_strategy)?.label}</p>
              <p><span className="text-muted-foreground">Pictures:</span> {form.images.length}</p>
              <p className="sm:col-span-2"><span className="text-muted-foreground">Locations:</span> {form.locations.map(l => l.name).join("; ") || "—"}</p>
              <p className="sm:col-span-2"><span className="text-muted-foreground">Languages:</span> {form.languages.map(l => l.name).join("; ") || "—"}</p>
            </div>
            <DisplayPreview form={form} previews={previews} />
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
          <Button variant="outline" onClick={saveClick} disabled={locked || !form.name.trim() || busyAny}>{busy === "save" ? "Saving…" : "Save draft"}</Button>
          {step === STEPS.length - 1 && (
            <>
              <Button variant="outline" onClick={checkWithGoogle} disabled={locked || !validation.valid || busyAny}>{busy === "check" ? "Checking…" : "Check with Google"}</Button>
              <Button onClick={() => setConfirmOpen(true)} disabled={locked || !validation.valid || busyAny}>Create paused campaign…</Button>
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
