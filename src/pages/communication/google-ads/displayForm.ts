// Pure helpers for the Display form: screen fields on one side, the payload the server stores on the other.
import type { ImageRef } from "./demandGenForm";

export interface DisplayForm {
  name: string; daily_budget: string; bidding_strategy: string; max_cpc: string;
  locations: { id: string; name: string }[]; languages: { id: string; name: string }[];
  final_url: string; business_name: string; headlines: string[]; long_headline: string; descriptions: string[]; call_to_action: string;
  images: ImageRef[];
}

export const emptyDisplayForm = (): DisplayForm => ({
  name: "", daily_budget: "", bidding_strategy: "MAXIMIZE_CLICKS", max_cpc: "", locations: [], languages: [],
  final_url: "", business_name: "", headlines: ["", ""], long_headline: "", descriptions: [""], call_to_action: "", images: [],
});

export const displayFormToPayload = (f: DisplayForm) => ({
  name: f.name, daily_budget: f.daily_budget === "" ? null : Number(f.daily_budget), bidding_strategy: f.bidding_strategy,
  max_cpc: f.bidding_strategy === "MAXIMIZE_CLICKS" && f.max_cpc !== "" ? Number(f.max_cpc) : null,
  locations: f.locations, languages: f.languages, final_url: f.final_url, business_name: f.business_name,
  headlines: f.headlines, long_headline: f.long_headline, descriptions: f.descriptions, call_to_action: f.call_to_action, images: f.images,
});

export function payloadToDisplayForm(payload: any): DisplayForm {
  const e = emptyDisplayForm(); const p = payload ?? {};
  const list = (v: unknown, fallback: string[]) => (Array.isArray(v) && v.length ? v.map(String) : fallback);
  return {
    name: String(p.name ?? ""), daily_budget: p.daily_budget == null ? "" : String(p.daily_budget), bidding_strategy: String(p.bidding_strategy ?? e.bidding_strategy),
    max_cpc: p.max_cpc == null ? "" : String(p.max_cpc), locations: Array.isArray(p.locations) ? p.locations : [], languages: Array.isArray(p.languages) ? p.languages : [],
    final_url: String(p.final_url ?? ""), business_name: String(p.business_name ?? ""), headlines: list(p.headlines, e.headlines),
    long_headline: String(p.long_headline ?? ""), descriptions: list(p.descriptions, e.descriptions), call_to_action: String(p.call_to_action ?? ""),
    images: Array.isArray(p.images) ? p.images : [],
  };
}
