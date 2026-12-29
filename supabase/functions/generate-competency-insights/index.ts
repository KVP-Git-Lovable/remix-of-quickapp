import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { databaseForCaller, type DbOptions } from "../_shared/organizationDb.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3.23.8";
import { canViewCompetency, GatewayError, generateJson, getCaller } from "../_shared/competencyAccess.ts";

const Body = z.object({ userId: z.string().uuid(), monthYear: z.string().regex(/^\d{4}-\d{2}-\d{2}/) });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

interface Insights {
  summary: string;
  strengths: { competency: string; insight: string; keepDoing: string }[];
  improvementAreas: { competency: string; currentScore: number; targetScore: number; specificActions: string[]; timeline: string }[];
  weeklyFocus: { week1: string; week2: string; week3: string; week4: string };
  motivationalNote: string;
}

const str = { type: "string" };
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "strengths", "improvementAreas", "weeklyFocus", "motivationalNote"],
  properties: {
    summary: str,
    strengths: { type: "array", items: { type: "object", additionalProperties: false, required: ["competency", "insight", "keepDoing"], properties: { competency: str, insight: str, keepDoing: str } } },
    improvementAreas: { type: "array", items: { type: "object", additionalProperties: false, required: ["competency", "currentScore", "targetScore", "specificActions", "timeline"], properties: { competency: str, currentScore: { type: "number" }, targetScore: { type: "number" }, specificActions: { type: "array", items: str }, timeline: str } } },
    weeklyFocus: { type: "object", additionalProperties: false, required: ["week1", "week2", "week3", "week4"], properties: { week1: str, week2: str, week3: str, week4: str } },
    motivationalNote: str,
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const parsed = Body.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
    const { userId } = parsed.data;
    const monthYear = `${parsed.data.monthYear.slice(0, 7)}-01`;

    const db = await databaseForCaller(req, (o?: DbOptions) => createClient(
      Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, o,
    ), corsHeaders);
    if (db instanceof Response) return db;
    const caller = await getCaller(db, req);
    if (!caller) return json({ error: "Please sign in again" }, 401);
    if (!(await canViewCompetency(db, caller, userId))) return json({ error: "You can only view insights for yourself or your team" }, 403);

    const apiKey = Deno.env.get("LOVABLE_API_KEY");
    if (!apiKey) return json({ error: "AI is not configured for this app" }, 500);

    const [{ data: profile }, { data: scores, error: scoresError }, { data: scorecard }] = await Promise.all([
      db.from("profiles").select("full_name").eq("id", userId).maybeSingle(),
      db.from("user_competency_monthly_scores").select("score, trend, previous_month_score, raw_metrics, competency_templates(competency_name, weightage)").eq("user_id", userId).eq("month_year", monthYear),
      db.from("user_monthly_scorecards").select("overall_score, performance_band, role_type").eq("user_id", userId).eq("month_year", monthYear).maybeSingle(),
    ]);
    if (scoresError) throw scoresError;

    const scored = (scores ?? []).filter((s: any) => !s.raw_metrics?.no_data && !s.raw_metrics?.error);
    if (!scored.length || !scorecard) return json({ error: "No competency scores for this month yet" }, 404);

    const facts = scored.map((s: any) => ({
      competency: s.competency_templates?.competency_name,
      score: Math.round(Number(s.score)),
      previous: s.previous_month_score === null ? null : Math.round(Number(s.previous_month_score)),
      weight: s.competency_templates?.weightage,
      parts: (s.raw_metrics?.components ?? []).filter((c: any) => c.applicable).map((c: any) => ({
        part: c.label, result: c.value, points: `${c.earned}/${c.max}`,
      })),
    }));

    const system = `You are a practical FMCG field sales coach in India writing a monthly scorecard review.
Rules:
- Use ONLY the facts given. Quote numbers exactly as given; never invent figures, stores, products or targets beyond the given score range.
- Strengths: the 2 competencies with the highest scores. Improvement areas: the 2 with the lowest scores, focusing on the parts that lost the most points.
- Actions must be concrete things a field rep can do on their beat this month (e.g. "Check out of every visit before leaving the store"), 3 per area, each under 20 words.
- targetScore = a realistic next-month goal, at most 15 points above currentScore and never above 100.
- Summary: 2 sentences. Keep the tone warm, direct and simple. No markdown.`;

    const insights = await generateJson<Insights>({
      apiKey,
      system,
      user: `Person: ${profile?.full_name ?? "Sales Executive"} (${scorecard.role_type === "field_manager" ? "Field Sales Manager" : "Field Sales Executive"})
Month: ${monthYear.slice(0, 7)}
Overall score: ${Math.round(Number(scorecard.overall_score))}% (${String(scorecard.performance_band).replace("_", " ")})
Competencies (json): ${JSON.stringify(facts)}`,
      name: "competency_insights",
      schema: SCHEMA,
      signal: req.signal,
    });

    const { error: updateError } = await db.from("user_monthly_scorecards").update({
      ai_summary: insights.summary,
      ai_strengths: insights.strengths,
      ai_improvement_areas: insights.improvementAreas,
      ai_action_plan: { weeklyFocus: insights.weeklyFocus, motivationalNote: insights.motivationalNote },
      updated_at: new Date().toISOString(),
    }).eq("user_id", userId).eq("month_year", monthYear);
    if (updateError) throw updateError;

    return json({ success: true, insights });
  } catch (e) {
    if (e instanceof GatewayError) return json({ error: e.message }, e.status === 401 ? 500 : e.status);
    console.error("[generate-competency-insights]", e);
    return json({ error: (e as Error)?.message ?? "Failed to generate insights" }, 500);
  }
});
