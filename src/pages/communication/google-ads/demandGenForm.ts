// Pure helpers for the Demand Gen form: the screen's text fields on one side, the payload the server stores on the other.
import { AGE_RANGES, CHANNELS, GENDERS, allAudience, emptyChannels, type AudiencePayload, type Channel, type ImageRef, type ImageRole } from "../../../../supabase/functions/_shared/google-ads-demandgen";

export type { AudiencePayload, Channel, ImageRef, ImageRole };
export interface DemandGenForm {
  name: string; daily_budget: string; bidding_strategy: string; max_cpc: string;
  locations: { id: string; name: string }[]; languages: { id: string; name: string }[];
  channels: Record<Channel, boolean>;
  final_url: string; business_name: string; headlines: string[]; descriptions: string[]; call_to_action: string;
  images: ImageRef[];
  audience: AudiencePayload;
}

export const emptyDemandGenForm = (): DemandGenForm => ({
  name: "", daily_budget: "", bidding_strategy: "MAXIMIZE_CLICKS", max_cpc: "", locations: [], languages: [], channels: emptyChannels(),
  final_url: "", business_name: "", headlines: ["", ""], descriptions: [""], call_to_action: "", images: [], audience: allAudience(),
});

export const dgFormToPayload = (f: DemandGenForm) => ({
  name: f.name, daily_budget: f.daily_budget === "" ? null : Number(f.daily_budget), bidding_strategy: f.bidding_strategy,
  max_cpc: f.bidding_strategy === "MAXIMIZE_CLICKS" && f.max_cpc !== "" ? Number(f.max_cpc) : null,
  locations: f.locations, languages: f.languages, channels: f.channels, final_url: f.final_url, business_name: f.business_name,
  headlines: f.headlines, descriptions: f.descriptions, call_to_action: f.call_to_action, images: f.images, audience: f.audience,
});

export function payloadToDgForm(payload: any): DemandGenForm {
  const e = emptyDemandGenForm();
  const p = payload ?? {};
  const channels = emptyChannels();
  for (const c of CHANNELS) channels[c] = p.channels?.[c] === undefined ? true : p.channels[c] === true;
  const list = (v: unknown, fallback: string[]) => (Array.isArray(v) && v.length ? v.map(String) : fallback);
  return {
    name: String(p.name ?? ""), daily_budget: p.daily_budget == null ? "" : String(p.daily_budget),
    bidding_strategy: String(p.bidding_strategy ?? e.bidding_strategy), max_cpc: p.max_cpc == null ? "" : String(p.max_cpc),
    locations: Array.isArray(p.locations) ? p.locations : [], languages: Array.isArray(p.languages) ? p.languages : [], channels,
    final_url: String(p.final_url ?? ""), business_name: String(p.business_name ?? ""),
    headlines: list(p.headlines, e.headlines), descriptions: list(p.descriptions, e.descriptions),
    call_to_action: String(p.call_to_action ?? ""), images: Array.isArray(p.images) ? p.images : [],
    audience: {
      ages: Array.isArray(p.audience?.ages) ? p.audience.ages.map(String) : AGE_RANGES.map(a => a[0]),
      genders: Array.isArray(p.audience?.genders) ? p.audience.genders.map(String) : GENDERS.map(g => g[0]),
      interests: Array.isArray(p.audience?.interests) ? p.audience.interests : [],
    },
  };
}

/** A picture file read in the browser as plain base64 (no "data:" prefix), ready for the upload call. */
export const fileToBase64 = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
  r.onerror = () => reject(new Error("Could not read the file"));
  r.readAsDataURL(file);
});
