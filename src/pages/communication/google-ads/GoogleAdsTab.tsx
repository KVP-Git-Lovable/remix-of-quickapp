// Google Ads section of the Communication Center. One tab with seven sections.
// Everything is live data from the connected Google Ads account; nothing on these screens is sample data.
// Hiding a section is only a convenience: every function checks the caller's role on the server.
import { useState } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import AdGroupsView from "./AdGroupsView";
import AdsView from "./AdsView";
import CampaignDetailView from "./CampaignDetailView";
import CampaignsView from "./CampaignsView";
import CreateCampaignView from "./CreateCampaignView";
import DashboardView from "./DashboardView";
import ReportsView from "./ReportsView";
import SettingsView from "./SettingsView";
import { okData } from "./lib";
import { useAccount } from "./ui";

const SECTIONS = [
  { id: "dashboard", label: "Dashboard", adminOnly: false },
  { id: "campaigns", label: "Campaigns", adminOnly: false },
  { id: "create", label: "Create Campaign", adminOnly: true },
  { id: "ad-groups", label: "Ad Groups", adminOnly: false },
  { id: "ads", label: "Ads & Creatives", adminOnly: false },
  { id: "reports", label: "Reports", adminOnly: false },
  { id: "settings", label: "Settings", adminOnly: true },
] as const;
type SectionId = typeof SECTIONS[number]["id"];

export default function GoogleAdsTab() {
  const [section, setSection] = useState<SectionId>("dashboard");
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftType, setDraftType] = useState<string | null>(null);
  const account = useAccount();
  const canManage = okData(account.data)?.capabilities.can_manage === true;
  const sections = SECTIONS.filter(s => !s.adminOnly || canManage);

  const go = (id: string) => { setCampaignId(null); setDraftId(null); setDraftType(null); setSection(id as SectionId); };
  const openCampaign = (id: string) => { setCampaignId(id); setSection("campaigns"); };

  return (
    <div className="space-y-4">
      <Tabs value={section} onValueChange={go}>
        <div className="overflow-x-auto">
          <TabsList className="h-auto flex-wrap justify-start">
            {sections.map(s => <TabsTrigger key={s.id} value={s.id}>{s.label}</TabsTrigger>)}
          </TabsList>
        </div>
      </Tabs>

      {section === "dashboard" && <DashboardView onOpenCampaign={openCampaign} onGoto={go} />}
      {section === "campaigns" && (campaignId
        ? <CampaignDetailView campaignId={campaignId} onBack={() => setCampaignId(null)} />
        : <CampaignsView onOpenCampaign={openCampaign} onCreate={() => go("create")} onEditDraft={(id, type) => { setDraftId(id); setDraftType(type); setSection("create"); }} />)}
      {section === "create" && <CreateCampaignView key={draftId ?? "new"} draftId={draftId} draftType={draftType} onOpenCampaign={openCampaign} onDone={() => go("campaigns")} />}
      {section === "ad-groups" && <AdGroupsView onOpenCampaign={openCampaign} />}
      {section === "ads" && <AdsView onOpenCampaign={openCampaign} />}
      {section === "reports" && <ReportsView />}
      {section === "settings" && <SettingsView />}
    </div>
  );
}
