// Change the pictures and text of a Demand Gen campaign that already exists in Google Ads. Admins only.
// Nothing is edited in place: a NEW ad with the new content is created in the same ad group and the OLD ad is PAUSED (never deleted),
// in one request. "Check with Google" asks Google first and changes nothing. Replacing needs the campaign name typed exactly.
// The server repeats every rule (admin, picture checks, kept pictures must belong to the live ad, typed name).
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, CheckCircle2, ImagePlus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CALLS_TO_ACTION, IMAGE_ROLES, MAX_IMAGE_BYTES, roleLabel, validateAdContent } from "../../../../supabase/functions/_shared/google-ads-demandgen";
import { ImageTile } from "./DemandGenWizard";
import { Field, TextList } from "./SearchCampaignWizard";
import { fileToBase64, type ImageRef, type ImageRole } from "./demandGenForm";
import { callCampaigns, isFail, okData, type ApiFail, type ApiResult } from "./lib";
import { DataNotice, Note } from "./ui";

interface LiveAsset { asset: string; role: ImageRole; url: string | null; width: number | null; height: number | null }
interface LiveAd { campaign: { id: string; name: string; status: string }; ad: { ad_id: string; final_url: string; business_name: string; headlines: string[]; descriptions: string[]; call_to_action: string; assets: LiveAsset[] } }
type Check = { valid: boolean; replaced?: boolean; stage: string; errors: { field: string; message: string }[]; warnings: string[]; message?: string };
const ROLE_NAMES: Record<ImageRole, string> = { landscape: "Landscape", square: "Square", portrait: "Portrait", logo: "Logo" };

export default function DemandGenAdEditor({ campaignId, onBack, onDone }: { campaignId: string; onBack: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const live = useQuery<ApiResult<LiveAd>>({ queryKey: ["gads", "ad", campaignId], queryFn: () => callCampaigns<LiveAd>({ action: "ad_get", campaign_id: campaignId }), refetchOnWindowFocus: false, retry: false });
  const data = okData(live.data);

  const [finalUrl, setFinalUrl] = useState(""); const [business, setBusiness] = useState("");
  const [headlines, setHeadlines] = useState<string[]>([""]); const [descriptions, setDescriptions] = useState<string[]>([""]);
  const [cta, setCta] = useState(""); const [kept, setKept] = useState<LiveAsset[]>([]);
  const [images, setImages] = useState<ImageRef[]>([]); const [previews, setPreviews] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"" | "upload" | "check" | "replace">(""); const [notes, setNotes] = useState<string[]>([]);
  const [problem, setProblem] = useState<ApiFail | null>(null); const [check, setCheck] = useState<Check | null>(null);
  const [typed, setTyped] = useState(""); const [confirmOpen, setConfirmOpen] = useState(false); const [done, setDone] = useState<Check | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!data) return;
    setFinalUrl(data.ad.final_url); setBusiness(data.ad.business_name); setHeadlines(data.ad.headlines.length ? data.ad.headlines : [""]);
    setDescriptions(data.ad.descriptions.length ? data.ad.descriptions : [""]); setCta(data.ad.call_to_action); setKept(data.ad.assets);
  }, [data?.ad.ad_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const content = useMemo(() => ({
    final_url: finalUrl, business_name: business, headlines, descriptions, call_to_action: cta,
    kept: kept.map(k => ({ asset: k.asset, role: k.role })), images,
  }), [finalUrl, business, headlines, descriptions, cta, kept, images]);
  const validation = useMemo(() => validateAdContent(content, { customerId: (kept[0]?.asset.match(/^customers\/(\d+)\//)?.[1]) ?? "0000000000", currentAssets: null }), [content, kept]);
  const err = (field: string) => (showErrors ? validation.errors.find(e => e.field === field || e.field.startsWith(`${field}[`))?.message : undefined);
  const changed = !!data && (finalUrl !== data.ad.final_url || business !== data.ad.business_name || cta !== data.ad.call_to_action
    || JSON.stringify(headlines) !== JSON.stringify(data.ad.headlines) || JSON.stringify(descriptions) !== JSON.stringify(data.ad.descriptions)
    || kept.length !== data.ad.assets.length || images.length > 0);

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy("upload"); setProblem(null); const out: string[] = [];
    for (const file of Array.from(files)) {
      if (!/^image\/(png|jpeg|gif)$/.test(file.type)) { out.push(`${file.name}: only PNG, JPEG or GIF pictures can be used`); continue; }
      if (file.size > MAX_IMAGE_BYTES) { out.push(`${file.name}: larger than ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB`); continue; }
      try {
        const res = await callCampaigns<{ path: string; mime: string; width: number; height: number; bytes: number; suggested_role: ImageRole | null }>({ action: "creative_upload", file_name: file.name, data_base64: await fileToBase64(file) });
        if (isFail(res)) { out.push(`${file.name}: ${res.message}`); continue; }
        const d = res.data;
        if (typeof URL.createObjectURL === "function") setPreviews(p => ({ ...p, [d.path]: URL.createObjectURL(file) }));
        setImages(list => [...list, { path: d.path, name: file.name, role: d.suggested_role ?? "landscape", width: d.width, height: d.height, bytes: d.bytes, mime: d.mime }]); setCheck(null);
      } catch { out.push(`${file.name}: could not be read`); }
    }
    setNotes(out); setBusy(""); if (fileInput.current) fileInput.current.value = "";
  };

  const send = async (validateOnly: boolean) => {
    setProblem(null);
    const res = await callCampaigns<Check>({ action: "ad_replace", campaign_id: campaignId, validate_only: validateOnly, confirm_name: validateOnly ? undefined : typed, content });
    return res;
  };
  const checkWithGoogle = async () => {
    setShowErrors(true); if (!validation.valid) return;
    setBusy("check"); const res = await send(true); setBusy("");
    if (isFail(res)) { setProblem(res); return; }
    setCheck(res.data); if (res.data.valid) toast.success("Google accepted the new content. Nothing was changed.");
  };
  const replace = async () => {
    setBusy("replace"); const res = await send(false); setBusy(""); setConfirmOpen(false); setTyped("");
    qc.invalidateQueries({ queryKey: ["gads"] });
    if (isFail(res)) { setProblem(res); return; }
    if (!res.data.valid) { setShowErrors(true); setCheck(res.data); return; }
    setDone(res.data); onDone();
  };

  if (live.isLoading) return <p className="text-sm text-muted-foreground">Reading the live ad from Google Ads…</p>;
  if (isFail(live.data) || !data) return (
    <div className="space-y-3"><Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
      <DataNotice result={isFail(live.data) ? live.data : { ok: false, code: "network", message: "Could not read the live ad." }} title="Cannot edit this campaign here" /></div>
  );
  if (done) return (
    <Card><CardContent className="p-6 space-y-3">
      <div className="flex items-center gap-2 text-green-700"><CheckCircle2 className="h-5 w-5" /><h2 className="text-lg font-semibold">Ad content replaced</h2></div>
      <p className="text-sm">{done.message ?? "A new ad with the new content was created and the old ad was paused. The old ad was not deleted."} You can switch the old ad back on in Google Ads if needed. Google may review the new ad before it shows.</p>
      <Button onClick={onBack}>Back to the campaign</Button>
    </CardContent></Card>
  );

  const liveRunning = data.campaign.status === "ENABLED";
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2"><Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button></div>
      <div>
        <h2 className="text-lg font-semibold">Edit ad content: {data.campaign.name}</h2>
        <p className="text-sm text-muted-foreground">The pictures and text are replaced by creating a new ad and pausing the old one. Budget, targeting and the campaign status do not change.</p>
      </div>
      {liveRunning && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>This campaign is running</AlertTitle><AlertDescription>The new ad starts showing (after Google's review) as soon as you replace it.</AlertDescription></Alert>}
      {problem && <DataNotice result={problem} title="Not done" />}

      <Card><CardContent className="p-4 space-y-4">
        <Field label="Landing page address" htmlFor="ed-url" error={err("final_url")}><Input id="ed-url" value={finalUrl} onChange={(e) => { setFinalUrl(e.target.value); setCheck(null); }} /></Field>
        <Field label="Business name" htmlFor="ed-business" error={err("business_name")} hint="Up to 25 characters."><Input id="ed-business" className="max-w-xs" maxLength={25} value={business} onChange={(e) => { setBusiness(e.target.value); setCheck(null); }} /></Field>
        <Field label="Headlines" error={err("headlines")}><TextList id="ed-headline" items={headlines} onChange={(v) => { setHeadlines(v); setCheck(null); }} min={1} max={5} maxLen={40} placeholder="Headline" /></Field>
        <Field label="Descriptions" error={err("descriptions")}><TextList id="ed-description" items={descriptions} onChange={(v) => { setDescriptions(v); setCheck(null); }} min={1} max={5} maxLen={90} placeholder="Description" /></Field>
        <Field label="Button on the ad" error={err("call_to_action")}>
          <Select value={cta === "" ? "__auto" : cta} onValueChange={(v) => { setCta(v === "__auto" ? "" : v); setCheck(null); }}>
            <SelectTrigger className="max-w-xs" aria-label="Button on the ad"><SelectValue /></SelectTrigger>
            <SelectContent>{CALLS_TO_ACTION.map(c => <SelectItem key={c || "__auto"} value={c || "__auto"}>{c || "Automatic"}</SelectItem>)}</SelectContent>
          </Select>
        </Field>

        <div className="space-y-2">
          <p className="text-sm font-medium">Pictures</p>
          {err("images") && <p className="text-xs text-destructive">{err("images")}</p>}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {kept.map(k => (
              <div key={k.asset} className="rounded border p-2 space-y-2">
                <div className="aspect-video bg-muted rounded overflow-hidden flex items-center justify-center">{k.url ? <img src={k.url} alt={`${ROLE_NAMES[k.role]} picture in the live ad`} className="max-h-full max-w-full object-contain" /> : <ImagePlus className="h-6 w-6 text-muted-foreground" />}</div>
                <p className="text-xs text-muted-foreground">{ROLE_NAMES[k.role]}{k.width && k.height ? ` · ${k.width} × ${k.height}` : ""} · in the live ad</p>
                <Button type="button" variant="ghost" size="sm" className="h-7 px-2" aria-label={`Remove ${ROLE_NAMES[k.role]} picture from the new ad`} onClick={() => { setKept(list => list.filter(x => x.asset !== k.asset)); setCheck(null); }}><Trash2 className="h-3.5 w-3.5 mr-1" />Remove from new ad</Button>
              </div>
            ))}
            {images.map(im => (
              <ImageTile key={im.path} image={im} preview={previews[im.path]} locked={false}
                onRole={(r) => { setImages(list => list.map(x => (x.path === im.path ? { ...x, role: r } : x))); setCheck(null); }}
                onRemove={() => { setImages(list => list.filter(x => x.path !== im.path)); setCheck(null); }} />
            ))}
          </div>
          <div className="flex items-center gap-3">
            <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/gif" multiple className="hidden" aria-label="Choose new pictures" onChange={(e) => upload(e.target.files)} disabled={busy !== ""} />
            <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()} disabled={busy !== ""}><ImagePlus className="h-4 w-4 mr-1.5" />{busy === "upload" ? "Uploading…" : "Add new pictures"}</Button>
            <span className="text-xs text-muted-foreground">{IMAGE_ROLES.map(r => roleLabel(r).split(" (")[0]).join(", ")} · PNG, JPEG or GIF up to {Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB</span>
          </div>
          {notes.length > 0 && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Some pictures were not added</AlertTitle><AlertDescription><ul className="list-disc pl-5">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul></AlertDescription></Alert>}
        </div>

        {validation.warnings.map((w, i) => <Note key={i}>{w}</Note>)}
        {showErrors && !validation.valid && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Fix these first</AlertTitle><AlertDescription><ul className="list-disc pl-5">{validation.errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul></AlertDescription></Alert>}
        {check && (check.valid
          ? <Alert><CheckCircle2 className="h-4 w-4" /><AlertTitle>Google accepted the new content</AlertTitle><AlertDescription>Checked without changing anything.</AlertDescription></Alert>
          : <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>{check.stage === "google" ? "Google did not accept this" : "Fix these first"}</AlertTitle><AlertDescription><ul className="list-disc pl-5">{check.errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul></AlertDescription></Alert>)}
      </CardContent></Card>

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={checkWithGoogle} disabled={busy !== "" || !changed}>{busy === "check" ? "Checking…" : "Check with Google"}</Button>
        <Button onClick={() => { setShowErrors(true); if (validation.valid) setConfirmOpen(true); }} disabled={busy !== "" || !changed || (!!showErrors && !validation.valid)}>Replace ad…</Button>
        {!changed && <span className="text-xs text-muted-foreground self-center">Change something to enable these buttons.</span>}
      </div>

      <Dialog open={confirmOpen} onOpenChange={(o) => { if (!o && busy !== "replace") { setConfirmOpen(false); setTyped(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Replace the ad in Google Ads?</DialogTitle><DialogDescription>A new ad is created and the old one is paused, not deleted.</DialogDescription></DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="ed-typed">Type the campaign name to confirm</Label>
            <Input id="ed-typed" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={data.campaign.name} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setConfirmOpen(false); setTyped(""); }} disabled={busy === "replace"}>Cancel</Button>
            <Button onClick={replace} disabled={busy === "replace" || typed.trim() !== data.campaign.name}>{busy === "replace" ? "Replacing…" : "Replace ad"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
