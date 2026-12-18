// An approximate picture of how a Search ad can look. Google combines headlines and descriptions itself,
// so the real ad can differ. Nothing here is sent anywhere.
import { Card, CardContent } from "@/components/ui/card";

export default function SearchAdPreview({ finalUrl, headlines, descriptions, path1, path2 }: { finalUrl: string; headlines: string[]; descriptions: string[]; path1: string; path2: string }) {
  let host = "";
  try { host = new URL(finalUrl).hostname.replace(/^www\./, ""); } catch { /* not a full address yet */ }
  const heads = headlines.map(h => h.trim()).filter(Boolean).slice(0, 3);
  const descs = descriptions.map(d => d.trim()).filter(Boolean).slice(0, 2);
  const display = host ? [host, path1.trim(), path2.trim()].filter(Boolean).join(" › ") : "your-website.com";
  return (
    <Card>
      <CardContent className="p-4 space-y-1">
        <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Preview (approximate)</p>
        <p className="text-xs"><span className="font-semibold">Ad</span> · {display}</p>
        <p className="text-base text-blue-700 dark:text-blue-300 leading-snug">{heads.length ? heads.join(" | ") : "Your headlines appear here"}</p>
        <p className="text-sm text-muted-foreground">{descs.length ? descs.join(" ") : "Your descriptions appear here."}</p>
      </CardContent>
    </Card>
  );
}
