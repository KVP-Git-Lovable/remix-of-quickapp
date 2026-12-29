// Create Campaign for admins. Step 1: "Choose your objective" (same options as Google Ads). Step 2: the campaign type, with the best fit
// for the objective marked as recommended. Step 3: the type's own form. Every campaign is created paused.
import { useState } from "react";
import { ArrowLeft, Lock } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { CAMPAIGN_TYPES, type CampaignTypeId } from "./campaignTypes";
import DemandGenWizard from "./DemandGenWizard";
import DisplayWizard from "./DisplayWizard";
import PlannedCampaignOutline from "./PlannedCampaignOutline";
import SearchCampaignWizard from "./SearchCampaignWizard";
import YouTubeWizard from "./YouTubeWizard";
import { OBJECTIVES, objectiveById, type ObjectiveId } from "./objectives";
import { okData } from "./lib";
import { Note, useAccount } from "./ui";

export default function CreateCampaignView({ draftId, draftType, onOpenCampaign, onDone }: { draftId?: string | null; draftType?: string | null; onOpenCampaign: (id: string) => void; onDone: () => void }) {
  const [type, setType] = useState<CampaignTypeId | null>(draftId ? ((draftType as CampaignTypeId) || "SEARCH") : null);
  const [objective, setObjective] = useState<ObjectiveId | null>(null);
  const account = useAccount();
  const acc = okData(account.data);

  if (acc && !acc.capabilities.can_manage) {
    return <Alert><Lock className="h-4 w-4" /><AlertTitle>Admins only</AlertTitle><AlertDescription>Only system administrators can create campaigns.</AlertDescription></Alert>;
  }

  if (type) {
    const back = () => (draftId ? onDone() : setType(null));
    // "Create a campaign without guidance" means no goal is stored on the draft.
    const common = { draftId, objective: objective === "NO_GUIDANCE" ? null : objective, onBack: back, onOpenCampaign };
    if (type === "SEARCH") return <SearchCampaignWizard {...common} />;
    if (type === "DEMAND_GEN") return <DemandGenWizard {...common} />;
    if (type === "DISPLAY") return <DisplayWizard {...common} />;
    if (type === "YOUTUBE") return <YouTubeWizard {...common} />;
    return <PlannedCampaignOutline type={CAMPAIGN_TYPES.find(t => t.id === type)!} onBack={() => setType(null)} />;
  }

  // Step 1: the objective
  if (!objective) {
    return (
      <div className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Choose your objective</h2>
          <p className="text-sm text-muted-foreground">Select an objective to tailor your experience to the goals and settings that will work best for your campaign. Every campaign is created paused, and enabling it is a separate confirmed step.</p>
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {OBJECTIVES.map(o => (
            <button key={o.id} type="button" disabled={!o.available} onClick={() => setObjective(o.id)} className="text-left disabled:cursor-not-allowed" aria-label={o.label}>
              <Card className={cn("h-full transition-shadow", o.available ? "hover:shadow-md" : "opacity-60")}>
                <CardContent className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-medium">{o.label}</p>
                    {!o.available && <Badge variant="outline" className="shrink-0">Not available yet</Badge>}
                  </div>
                  <p className="text-sm text-muted-foreground">{o.description}</p>
                  {!o.available && <p className="text-xs text-muted-foreground">{o.unavailableReason}</p>}
                </CardContent>
              </Card>
            </button>
          ))}
        </div>
      </div>
    );
  }

  // Step 2: the campaign type
  const chosen = objectiveById(objective)!;
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => setObjective(null)}><ArrowLeft className="h-4 w-4 mr-1" />Change objective</Button>
      <div>
        <h2 className="text-lg font-semibold">Choose a campaign type</h2>
        <p className="text-sm text-muted-foreground">Your objective: <strong>{chosen.label}</strong>{chosen.recommended.length ? ". The types that fit it best are marked." : "."}</p>
      </div>
      {chosen.note && <Note>{chosen.note}</Note>}
      <div className="grid sm:grid-cols-2 gap-3">
        {CAMPAIGN_TYPES.map(t => (
          <button key={t.id} type="button" onClick={() => setType(t.id)} className="text-left">
            <Card className={cn("h-full transition-shadow hover:shadow-md", !t.available && "opacity-80")}>
              <CardContent className="p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-medium">{t.label}</p>
                  <div className="flex gap-1.5">
                    {chosen.recommended.includes(t.id) && <Badge className="bg-green-100 text-green-800 hover:bg-green-100 border-transparent">Recommended</Badge>}
                    <Badge variant={t.available ? "default" : "outline"}>{t.available ? "Available" : t.phase}</Badge>
                  </div>
                </div>
                <p className="text-sm text-muted-foreground">{t.tagline}</p>
                <p className="text-xs text-muted-foreground">{t.steps.length} steps: {t.steps.map(s => s.label).join(" › ")}</p>
              </CardContent>
            </Card>
          </button>
        ))}
      </div>
    </div>
  );
}
