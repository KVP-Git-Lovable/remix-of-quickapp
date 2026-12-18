// YouTube video ad creation for admins: Basics > Targeting > Video > Ad > Review.
// The video must ALREADY be on YouTube: QuickApp only takes the link. There is no video upload.
// Same safety as the other types: draft, "Check with Google" (creates nothing), then "Create paused campaign". The server re-checks everything.
// This is the type Google is most likely to refuse on the first try (for example if the video's YouTube channel is not linked to the
// Google Ads account); the exact reason is shown, never hidden.
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { parseYouTubeVideoId, validateYouTubePayload } from "../../../../supabase/functions/_shared/google-ads-youtube";
import { Field, LanguagePicker, LocationPicker } from "./SearchCampaignWizard";
import { Stepper } from "./WizardShell";
import { objectiveLabel, withObjective, type ObjectiveId } from "./objectives";
import { callCampaigns, fmtMoney, isFail, okData, statusLabel, type ApiFail } from "./lib";
import { DataNotice, Note, useAccount } from "./ui";
import { emptyYouTubeForm, payloadToYouTubeForm, youTubeFormToPayload, youTubeThumbnail, type YouTubeForm } from "./youTubeForm";

const STEPS = [{ id: "basics", label: "Basics" }, { id: "targeting", label: "Targeting" }, { id: "video", label: "Video" }, { id: "ad", label: "Ad" }, { id: "review", label: "Review" }];

interface Props { draftId?: string | null; objective?: ObjectiveId | null; onBack: () => void; onOpenCampaign: (campaignId: string) => void }

export default function YouTubeWizard({ draftId: initialDraftId, objective: initialObjective, onBack, onOpenCampaign }: Props) {
  const qc = useQueryClient();
  const account = useAccount();
  const acc = okData(account.data);
  const limit = acc?.daily_budget_limit ?? null;
  const currency = acc?.account?.currency_code ?? null;

  const [objective, setObjective] = useState<ObjectiveId | null>(initialObjective ?? null);
  const [form, setForm] = useState<YouTubeForm>(emptyYouTubeForm());
  const [draftId, setDraftId] = useState<string | null>(initialDraftId ?? null);
  const [draftStatus, setDraftStatus] = useState("draft");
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
      if (isFail(res)) setProblem(res); else { setForm(payloadToYouTubeForm(res.data.draft.payload)); setObjective(((res.data.draft.payload as { objective?: ObjectiveId } | null)?.objective) ?? null); setDraftStatus(res.data.draft.status); }
      setLoading(false);
    })();
  }, [initialDraftId]);

  const set = <K extends keyof YouTubeForm>(key: K, value: YouTubeForm[K]) => { setForm(f => ({ ...f, [key]: value })); setGoogle(null); };
  const validation = useMemo(() => validateYouTubePayload(youTubeFormToPayload(form), { maxDailyBudget: limit }), [form, limit]);
  const errorFor = (field: string) => (showErrors ? validation.errors.find(e => e.field === field)?.message : undefined);
  const locked = draftStatus === "publishing" || draftStatus === "published";
  const busyAny = busy !== "";
  const videoId = parseYouTubeVideoId(form.video_url);
  const thumb = youTubeThumbnail(form.video_url);

  const save = async (): Promise<string | null> => {
    setBusy("save"); setProblem(null);
    const res = await callCampaigns<{ draft_id: string; status: string }>({ action: "draft_save", draft_id: draftId, campaign_type: "YOUTUBE", payload: withObjective(youTubeFormToPayload(form), objective) });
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
        <h2 className="text-lg font-semibold">YouTube video campaign</h2>
        <p className="text-sm text-muted-foreground">A video ad on YouTube. The video must already be on YouTube. It is created paused, so nothing runs until you enable it.</p>
      </div>
      <Stepper steps={STEPS} current={step} onStep={setStep} />
      {locked && <Alert><AlertTitle>This draft cannot be edited</AlertTitle><AlertDescription>It is being published or was already created in Google Ads.</AlertDescription></Alert>}
      {problem && <DataNotice result={problem} title="Not done" />}

      <Card><CardContent className="p-4 space-y-4">
        {step === 0 && (
          <>
            <Field label="Campaign name" htmlFor="yt-name" error={errorFor("name")} hint="Shown only inside Google Ads. It must be unique in the account.">
              <Input id="yt-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={100} disabled={locked} />
            </Field>
            <Field label={`Daily budget (${currency ?? "account currency"})`} htmlFor="yt-budget" error={errorFor("daily_budget")}
              hint={limit == null ? undefined : `Allowed limit: ${fmtMoney(limit, currency)} per day. The server rejects anything above it.`}>
              <Input id="yt-budget" type="number" min="0" step="0.01" value={form.daily_budget} onChange={(e) => set("daily_budget", e.target.value)} disabled={locked} />
            </Field>
            {limit == null && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>No daily budget limit is set</AlertTitle><AlertDescription>You can save drafts, but nothing can be checked or created until an admin sets the limit in Google Ads &gt; Settings.</AlertDescription></Alert>}
            <Note>Bidding is "Maximize conversions". It needs conversion tracking set up in Google Ads to work well.</Note>
          </>
        )}

        {step === 1 && (
          <>
            <Field label="Locations" error={errorFor("locations")} hint="People located in these places can see the ad."><LocationPicker value={form.locations} onChange={(v) => set("locations", v)} /></Field>
            <Field label="Languages" error={errorFor("languages")} hint="The language your customers use in Google."><LanguagePicker value={form.languages} onChange={(v) => set("languages", v)} /></Field>
            <Note>Audience targeting by age, gender or interest is not part of YouTube ads in this version.</Note>
          </>
        )}

        {step === 2 && (
          <>
            <Field label="YouTube video link" htmlFor="yt-video" error={errorFor("video_url")} hint="Paste the link of a video that is already on YouTube, for example https://www.youtube.com/watch?v=… or https://youtu.be/…">
              <Input id="yt-video" value={form.video_url} onChange={(e) => set("video_url", e.target.value)} placeholder="https://www.youtube.com/watch?v=…" disabled={locked} />
            </Field>
            {videoId && thumb && (
              <div className="flex items-center gap-3">
                <img src={thumb} alt="YouTube video thumbnail" className="h-20 rounded border" />
                <p className="text-sm text-muted-foreground">Video found: <span className="font-mono">{videoId}</span></p>
              </div>
            )}
            {form.video_url.trim() && !videoId && <p className="text-sm text-destructive">That is not a YouTube video link.</p>}
            <Note>Videos cannot be uploaded here. Upload the video to YouTube first. Google may also require the video's YouTube channel to be linked to your Google Ads account. If it is not, "Check with Google" says so.</Note>
          </>
        )}

        {step === 3 && (
          <>
            <Field label="Landing page address" htmlFor="yt-url" error={errorFor("final_url")} hint="Where people go when they click the ad.">
              <Input id="yt-url" value={form.final_url} onChange={(e) => set("final_url", e.target.value)} placeholder="https://example.com/page" disabled={locked} />
            </Field>
            <Field label="Headline" htmlFor="yt-headline" error={errorFor("headline")} hint="Short, up to 30 characters. Google may ask for a shorter one.">
              <Input id="yt-headline" value={form.headline} onChange={(e) => set("headline", e.target.value)} maxLength={30} disabled={locked} />
            </Field>
            <Field label="Long headline" htmlFor="yt-long" error={errorFor("long_headline")} hint="Up to 90 characters.">
              <Input id="yt-long" value={form.long_headline} onChange={(e) => set("long_headline", e.target.value)} maxLength={90} disabled={locked} />
            </Field>
            <Field label="Description" htmlFor="yt-description" error={errorFor("description")} hint="Up to 90 characters.">
              <Input id="yt-description" value={form.description} onChange={(e) => set("description", e.target.value)} maxLength={90} disabled={locked} />
            </Field>
          </>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
              <p><span className="text-muted-foreground">Name:</span> {form.name || "—"}</p>
              <p><span className="text-muted-foreground">Daily budget:</span> {form.daily_budget ? fmtMoney(Number(form.daily_budget), currency) : "—"}</p>
              {objectiveLabel(objective) && <p><span className="text-muted-foreground">Goal:</span> {objectiveLabel(objective)}</p>}
              <p><span className="text-muted-foreground">Video:</span> {videoId ?? "—"}</p>
              <p><span className="text-muted-foreground">Landing page:</span> {form.final_url || "—"}</p>
              <p className="sm:col-span-2"><span className="text-muted-foreground">Locations:</span> {form.locations.map(l => l.name).join("; ") || "—"}</p>
              <p className="sm:col-span-2"><span className="text-muted-foreground">Languages:</span> {form.languages.map(l => l.name).join("; ") || "—"}</p>
              <p className="sm:col-span-2"><span className="text-muted-foreground">Text:</span> {[form.headline, form.long_headline, form.description].filter(Boolean).join(" · ") || "—"}</p>
            </div>
            {thumb && <img src={thumb} alt="YouTube video thumbnail" className="h-24 rounded border" />}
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
