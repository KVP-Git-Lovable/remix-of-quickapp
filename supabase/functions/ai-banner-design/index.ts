const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

/**
 * Drafts an announcement banner from a one-line brief.
 *
 * Returns three variations rather than one, because the first draft of a
 * headline is rarely the one you ship, and picking beats re-prompting. Every
 * field it returns is editable afterwards -- this writes a starting point, not
 * a finished banner.
 */

type SourceKind = "static" | "top_performer" | "new_schemes" | "target_achievers";

interface Payload {
  brief: string;
  sourceKind?: SourceKind;
  /** Live context so a dynamic banner's copy mentions the real thing. */
  context?: { topPerformer?: string; schemeNames?: string[]; achievers?: string[] };
}

const THEMES = ["indigo", "emerald", "amber", "sky", "rose", "slate"];

/** The tokens each source fills in, so the model only offers real ones. */
const TOKENS: Record<SourceKind, string> = {
  static: "none — write the words out in full",
  top_performer: "{name} = the leader, {points} = their score",
  new_schemes: "{count} = how many, {name} = their names",
  target_achievers: "{count} = how many, {name} = their names",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const apiKey = Deno.env.get("LOVABLE_API_KEY");
    if (!apiKey) throw new Error("LOVABLE_API_KEY not configured");

    const p = (await req.json()) as Payload;
    if (!p?.brief || !p.brief.trim()) {
      return new Response(JSON.stringify({ error: "brief required" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const source = (p.sourceKind ?? "static") as SourceKind;
    const ctx = p.context ?? {};
    const contextLines = [
      ctx.topPerformer ? `Current leader: ${ctx.topPerformer}` : null,
      ctx.schemeNames?.length ? `Schemes running: ${ctx.schemeNames.join(", ")}` : null,
      ctx.achievers?.length ? `Target achievers: ${ctx.achievers.join(", ")}` : null,
    ].filter(Boolean).join("\n") || "none supplied";

    const prompt = `You write short in-app announcement banners for a field-sales team at an
Indian FMCG distributor. The readers are salesmen and distributors on a phone.

What the banner is about: ${p.brief.trim()}

How the words are filled in: ${source}
Placeholders available: ${TOKENS[source]}
Live context: ${contextLines}

Rules:
- Headline: at most 6 words. Specific, not slogan-like. No exclamation marks.
- Detail: one sentence, at most 18 words, saying what it means for the reader.
- If placeholders are available, USE them rather than writing a name or number
  that will go stale. If the source is "static", never use placeholders.
- Button label at most 3 words, or null when no action fits.
- Link must be an in-app path such as /schemes, /leaderboard, /orders, or null.
- theme is one of: ${THEMES.join(", ")}.
- displayMode "popup" only when the reader must act or would regret missing it;
  otherwise "inline".
- placement "home" for a popup, "everywhere" for a strip, unless the brief says
  otherwise.
- Plain English. No marketing filler, no emoji.

Give THREE distinct options: one plain and factual, one warmer, one urgent.

Return STRICT JSON only:
{"options":[{"headline":"...","detail":"...","ctaLabel":"..."|null,
"ctaLink":"..."|null,"theme":"...","displayMode":"inline"|"popup",
"placement":"home"|"everywhere","why":"one short sentence on when to use this one"}]}`;

    const resp = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        messages: [
          { role: "system", content: "Return strict JSON only." },
          { role: "user", content: prompt },
        ],
        response_format: { type: "json_object" },
      }),
    });

    if (!resp.ok) {
      const text = await resp.text();
      console.error("ai gateway error", resp.status, text);
      return new Response(
        JSON.stringify({ error: `AI gateway returned ${resp.status}` }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const json = await resp.json();
    const raw = json?.choices?.[0]?.message?.content ?? "{}";
    let parsed: any = {};
    try { parsed = JSON.parse(raw); } catch { parsed = {}; }

    /* The model is asked for strict JSON but is not trusted to obey the value
       rules, so every field is clamped before it reaches the form. */
    const options = (Array.isArray(parsed.options) ? parsed.options : [])
      .slice(0, 3)
      .map((o: any) => ({
        headline: String(o?.headline ?? "").slice(0, 80),
        detail: String(o?.detail ?? "").slice(0, 200),
        ctaLabel: o?.ctaLabel ? String(o.ctaLabel).slice(0, 24) : null,
        ctaLink: o?.ctaLink ? String(o.ctaLink).slice(0, 120) : null,
        theme: THEMES.includes(String(o?.theme)) ? String(o.theme) : "indigo",
        displayMode: o?.displayMode === "popup" ? "popup" : "inline",
        placement: o?.placement === "home" ? "home" : "everywhere",
        why: String(o?.why ?? "").slice(0, 120),
      }))
      .filter((o: any) => o.headline);

    if (options.length === 0) {
      return new Response(JSON.stringify({ error: "No usable suggestion came back" }), {
        status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ options }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("ai-banner-design failed", e);
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
