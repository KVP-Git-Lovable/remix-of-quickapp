// Screen structure for the ad types that are not built yet. It shows the planned steps and fields only.
// There are no inputs, no sample data and no publish button: nothing here can create a campaign.
import { ArrowLeft, Lock } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Stepper } from "./WizardShell";
import { type CampaignTypeInfo } from "./campaignTypes";

export default function PlannedCampaignOutline({ type, onBack }: { type: CampaignTypeInfo; onBack: () => void }) {
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" />Choose another type</Button>
      <div>
        <h2 className="text-lg font-semibold">{type.label}</h2>
        <p className="text-sm text-muted-foreground">{type.tagline}</p>
      </div>
      <Alert>
        <Lock className="h-4 w-4" />
        <AlertTitle>Not available yet ({type.phase})</AlertTitle>
        <AlertDescription className="space-y-1">
          <p>This is the planned flow. Creating {type.label} from QuickApp is built in a later phase, so nothing on this page can be filled in or published.</p>
          {type.notes.map((n, i) => <p key={i}>{n}</p>)}
        </AlertDescription>
      </Alert>
      <Stepper steps={type.steps} current={-1} />
      <div className="grid sm:grid-cols-2 gap-3">
        {type.steps.map((s, i) => (
          <Card key={s.id} className="opacity-80">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">Step {i + 1}</p>
              <p className="font-medium">{s.label}</p>
              <ul className="mt-1 list-disc pl-5 text-sm text-muted-foreground">{s.fields.map(f => <li key={f}>{f}</li>)}</ul>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
