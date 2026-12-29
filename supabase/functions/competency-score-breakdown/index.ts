import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { databaseForCaller, type DbOptions } from "../_shared/organizationDb.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3.23.8";
import { canViewCompetency, getCaller } from "../_shared/competencyAccess.ts";

/**
 * Explains how a stored competency score was calculated, from the saved breakdown.
 * No AI is used so the explanation always matches the real calculation.
 */
const Body = z.object({
  userId: z.string().uuid(),
  competencyId: z.string().uuid(),
  monthYear: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
}).passthrough();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const parsed = Body.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
    const { userId, competencyId } = parsed.data;
    const monthYear = `${parsed.data.monthYear.slice(0, 7)}-01`;

    const db = await databaseForCaller(req, (o?: DbOptions) => createClient(
      Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, o,
    ), corsHeaders);
    if (db instanceof Response) return db;
    const caller = await getCaller(db, req);
    if (!caller) return json({ error: "Please sign in again" }, 401);
    if (!(await canViewCompetency(db, caller, userId))) return json({ error: "You can only view your own or your team's scores" }, 403);

    const { data: row } = await db.from("user_competency_monthly_scores")
      .select("score, raw_metrics, competency_templates(competency_name, weightage)")
      .eq("user_id", userId).eq("competency_template_id", competencyId).eq("month_year", monthYear).maybeSingle();
    if (!row) return json({ error: "No score for this competency in this month" }, 404);

    const raw = (row as any).raw_metrics ?? {};
    const tpl = (row as any).competency_templates ?? {};
    const comps: any[] = Array.isArray(raw.components) ? raw.components : [];
    const lines: string[] = [];

    if (!comps.length) {
      lines.push(`${tpl.competency_name}: ${Math.round(Number(row.score))}%.`);
      lines.push("This score comes from an older calculation without a detailed breakdown. The full breakdown appears after the next monthly calculation on the 1st.");
    } else if (raw.no_data) {
      lines.push(`${tpl.competency_name}: no score this month — ${raw.note ?? "no activity recorded"}. It is left out of your overall score.`);
    } else {
      const counted = comps.filter((c) => c.applicable);
      const earned = Math.round(counted.reduce((s, c) => s + c.earned, 0) * 100) / 100;
      const max = counted.reduce((s, c) => s + c.max, 0);
      lines.push(`${tpl.competency_name}: ${earned} of ${max} points = ${Math.round(Number(row.score))}%.`);
      lines.push("");
      for (const c of counted) lines.push(`• ${c.label}: ${c.earned}/${c.max} points — ${c.value}. ${c.how}`);
      for (const c of comps.filter((x) => !x.applicable)) lines.push(`• ${c.label}: not counted (no data this month).`);
      lines.push("");
      lines.push(`This competency carries ${tpl.weightage}% weight in your overall score.`);
    }

    return json({ success: true, breakdown: lines.join("\n") });
  } catch (e) {
    console.error("[competency-score-breakdown]", e);
    return json({ error: (e as Error)?.message ?? "Failed to load breakdown" }, 500);
  }
});
