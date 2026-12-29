// Pure helpers for the YouTube form. The video is only ever a link to a video that is already on YouTube.
import { parseYouTubeVideoId } from "../../../../supabase/functions/_shared/google-ads-youtube";

export interface YouTubeForm {
  name: string; daily_budget: string;
  locations: { id: string; name: string }[]; languages: { id: string; name: string }[];
  final_url: string; video_url: string; headline: string; long_headline: string; description: string;
}

export const emptyYouTubeForm = (): YouTubeForm => ({ name: "", daily_budget: "", locations: [], languages: [], final_url: "", video_url: "", headline: "", long_headline: "", description: "" });

export const youTubeFormToPayload = (f: YouTubeForm) => ({
  name: f.name, daily_budget: f.daily_budget === "" ? null : Number(f.daily_budget), bidding_strategy: "MAXIMIZE_CONVERSIONS",
  locations: f.locations, languages: f.languages, final_url: f.final_url, video_url: f.video_url, headline: f.headline, long_headline: f.long_headline, description: f.description,
});

export function payloadToYouTubeForm(payload: any): YouTubeForm {
  const p = payload ?? {};
  return {
    name: String(p.name ?? ""), daily_budget: p.daily_budget == null ? "" : String(p.daily_budget),
    locations: Array.isArray(p.locations) ? p.locations : [], languages: Array.isArray(p.languages) ? p.languages : [],
    final_url: String(p.final_url ?? ""), video_url: String(p.video_url ?? ""), headline: String(p.headline ?? ""), long_headline: String(p.long_headline ?? ""), description: String(p.description ?? ""),
  };
}

/** The public thumbnail of a video, only used as a picture on the screen. */
export const youTubeThumbnail = (url: string) => { const id = parseYouTubeVideoId(url); return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : null; };
