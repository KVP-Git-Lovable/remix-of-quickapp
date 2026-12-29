// "Choose your objective": the first step of Create Campaign, with the same options Google Ads shows.
// The objective is a guide: it suggests campaign types and a bidding strategy. Spending is still governed by the daily budget limit.
// App promotion and Local store visits need campaign kinds QuickApp does not have yet, so they are shown but cannot be chosen.
import type { CampaignTypeId } from "./campaignTypes";

export type ObjectiveId = "SALES" | "LEADS" | "WEBSITE_TRAFFIC" | "APP_PROMOTION" | "YOUTUBE_REACH" | "LOCAL_STORE" | "NO_GUIDANCE";
export type Bidding = "MAXIMIZE_CLICKS" | "MAXIMIZE_CONVERSIONS";

export interface ObjectiveInfo {
  id: ObjectiveId; label: string; description: string; available: boolean; unavailableReason?: string;
  recommended: CampaignTypeId[]; bidding: Bidding | null; note?: string;
}

const CONVERSIONS_NOTE = "This goal works best with conversion tracking set up in Google Ads. Without it, Google has little to learn from.";

export const OBJECTIVES: ObjectiveInfo[] = [
  { id: "SALES", label: "Sales", description: "Drive sales online, in app, by phone, or in store", available: true, recommended: ["SEARCH", "DEMAND_GEN", "DISPLAY"], bidding: "MAXIMIZE_CONVERSIONS", note: CONVERSIONS_NOTE },
  { id: "LEADS", label: "Leads", description: "Get leads and other conversions by encouraging customers to take action", available: true, recommended: ["SEARCH", "DEMAND_GEN", "DISPLAY"], bidding: "MAXIMIZE_CONVERSIONS", note: CONVERSIONS_NOTE },
  { id: "WEBSITE_TRAFFIC", label: "Website traffic", description: "Get the right people to visit your website", available: true, recommended: ["SEARCH", "DEMAND_GEN", "DISPLAY"], bidding: "MAXIMIZE_CLICKS" },
  { id: "APP_PROMOTION", label: "App promotion", description: "Get more installs, engagement and pre-registration for your app", available: false, unavailableReason: "App campaigns are not built in QuickApp yet.", recommended: [], bidding: null },
  { id: "YOUTUBE_REACH", label: "YouTube reach, views, and engagements", description: "Drive awareness and consideration of your product or brand", available: true, recommended: ["YOUTUBE"], bidding: "MAXIMIZE_CONVERSIONS",
    note: "QuickApp creates a YouTube video campaign aimed at actions on your website. Pure reach and view-count campaigns are not built yet." },
  { id: "LOCAL_STORE", label: "Local store visits and promotions", description: "Drive visits to local stores, including restaurants and dealerships.", available: false, unavailableReason: "Store-visit campaigns need your store locations linked to Google. That is not built yet.", recommended: [], bidding: null },
  { id: "NO_GUIDANCE", label: "Create a campaign without guidance", description: "You'll choose a campaign next", available: true, recommended: [], bidding: null },
];

export const objectiveById = (id: string | null | undefined) => OBJECTIVES.find(o => o.id === id) ?? null;
/** The bidding strategy an objective suggests, or null to keep the form's own default. */
export const defaultBidding = (id: ObjectiveId | null | undefined): Bidding | null => objectiveById(id)?.bidding ?? null;
/** Adds the chosen objective to a draft payload (it is only a note on the draft; Google's request does not use it). */
export const withObjective = <T extends object>(payload: T, objective: ObjectiveId | null): T & { objective?: ObjectiveId } => (objective ? { ...payload, objective } : payload);
export const objectiveLabel = (id: string | null | undefined) => objectiveById(id)?.label ?? null;
