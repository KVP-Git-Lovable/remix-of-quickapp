// The four ad types the Create Campaign screen offers. Search is built. The other three have their screen
// structure here so each can be implemented in a later phase without redesigning the flow.
export type CampaignTypeId = "SEARCH" | "YOUTUBE" | "DISPLAY" | "DEMAND_GEN";

export interface PlannedStep { id: string; label: string; fields: string[] }
export interface CampaignTypeInfo {
  id: CampaignTypeId; label: string; tagline: string; available: boolean; phase: string; steps: PlannedStep[]; notes: string[];
}

export const CAMPAIGN_TYPES: CampaignTypeInfo[] = [
  {
    id: "SEARCH", label: "Search Ads", tagline: "Text ads on Google Search when people look for what you sell.", available: true, phase: "Available now",
    steps: [
      { id: "basics", label: "Basics", fields: ["Campaign name", "Daily budget", "Bidding strategy"] },
      { id: "targeting", label: "Targeting", fields: ["Locations", "Languages"] },
      { id: "keywords", label: "Keywords", fields: ["Keywords", "Negative keywords"] },
      { id: "ads", label: "Ads", fields: ["Landing page", "Headlines", "Descriptions"] },
      { id: "review", label: "Review", fields: ["Preview", "Check with Google", "Create paused"] },
    ],
    notes: [],
  },
  {
    id: "YOUTUBE", label: "YouTube Ads", tagline: "Video ads on YouTube.", available: true, phase: "Available now",
    steps: [
      { id: "basics", label: "Basics", fields: ["Campaign name", "Daily budget", "Bidding strategy"] },
      { id: "targeting", label: "Targeting", fields: ["Locations", "Languages", "Audiences"] },
      { id: "video", label: "Video", fields: ["YouTube video link"] },
      { id: "ad", label: "Ad", fields: ["Headline", "Description", "Call to action", "Landing page"] },
      { id: "review", label: "Review", fields: ["Preview", "Check with Google", "Create paused"] },
    ],
    notes: ["The video must already be on YouTube. Google Ads cannot take an MP4 file directly, and QuickApp will not upload videos."],
  },
  {
    id: "DISPLAY", label: "Display Ads", tagline: "Image ads across websites and apps in Google's network.", available: true, phase: "Available now",
    steps: [
      { id: "basics", label: "Basics", fields: ["Campaign name", "Daily budget", "Bidding strategy"] },
      { id: "targeting", label: "Targeting", fields: ["Locations", "Languages", "Audiences"] },
      { id: "creative", label: "Creative", fields: ["Marketing images", "Logo", "Business name", "Headlines", "Descriptions", "Landing page"] },
      { id: "review", label: "Review", fields: ["Preview", "Check with Google", "Create paused"] },
    ],
    notes: ["Images must meet Google's size and ratio rules; the screen will check them before upload."],
  },
  {
    id: "DEMAND_GEN", label: "Demand Gen Ads", tagline: "Image ads on Discover, YouTube, Gmail and other Google surfaces.", available: true, phase: "Available now",
    steps: [
      { id: "basics", label: "Basics", fields: ["Campaign name", "Daily budget", "Bidding strategy"] },
      { id: "targeting", label: "Targeting", fields: ["Locations", "Languages", "Audience signals"] },
      { id: "channels", label: "Channels", fields: ["Where ads can appear (all Google channels, or choose)"] },
      { id: "creative", label: "Creative", fields: ["Marketing images", "Logo", "Business name", "Headlines", "Descriptions", "Landing page"] },
      { id: "review", label: "Review", fields: ["Preview", "Check with Google", "Create paused"] },
    ],
    notes: ["Image ads only. YouTube video ads come later, and a video must be on YouTube first (no direct MP4 upload)."],
  },
];
