import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { databaseForCaller, type DbOptions, forEachOrganization } from "../_shared/organizationDb.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3.23.8";
import * as P from "./period.ts";
import * as S from "./scoring.ts";

/**
 * Monthly competency scoring.
 *
 * - mode "monthly": run by the schedule on the 1st (India time) for the month that just
 *   ended. Single-flight via competency_calculation_runs, bounded per run, resumable.
 *   Admins may pass force=true (on the 1st only) to recalculate everyone.
 * - mode "user": recalculate one person, signed in as that person, their manager or an
 *   admin — also only on the 1st and only for the month that just ended.
 */

const Body = z.object({
  mode: z.enum(["user", "monthly"]).optional(),
  calculateAll: z.boolean().optional(),
  userId: z.string().uuid().optional(),
  monthYear: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
  force: z.boolean().optional(),
});

const LEASE_SECONDS = 300;
const MAX_USERS_PER_RUN = 80;
const TIME_BUDGET_MS = 110_000;
const WINDOW_MESSAGE = "Competency scores are calculated once a month, on the 1st, for the month that just ended.";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

type DB = SupabaseClient<any, any, any>;

async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

async function fetchInChunks<T>(ids: string[], build: (chunk: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    out.push(...(await fetchAll<T>((f, t) => build(chunk, f, t))));
  }
  return out;
}

function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const end = `${month.slice(0, 7)}-${String(last).padStart(2, "0")}`;
  const baselineStart = P.monthKey(y, m - 1 - 3);
  const prevMonth = P.monthKey(y, m - 2);
  const bEndDate = new Date(Date.UTC(y, m - 1, 0));
  const baselineEnd = bEndDate.toISOString().slice(0, 10);
  return { start: month, end, baselineStart, baselineEnd, prevMonth };
}

async function isAdmin(db: DB, userId: string) {
  const [a, b] = await Promise.all([
    db.rpc("is_system_admin", { _user_id: userId }),
    db.rpc("has_role", { _user_id: userId, _role: "admin" }),
  ]);
  return a.data === true || b.data === true;
}

async function subordinatesOf(db: DB, userId: string): Promise<string[]> {
  const { data } = await db.rpc("get_subordinate_users", { user_id_param: userId });
  return [...new Set(((data ?? []) as any[]).map((s) => s.subordinate_user_id).filter((id) => id && id !== userId))];
}

const VISIT_COLS = "id, retailer_id, check_in_time, check_out_time, check_in_photo_url, status, planned_date";
const ORDER_COLS = "id, visit_id, retailer_id, total_amount, status, is_credit_order, credit_pending_amount, credit_paid_amount, order_date";

async function executiveContext(db: DB, userId: string, month: string): Promise<S.ExecutiveContext> {
  const r = monthRange(month);
  const [visits, baselineVisits, orders, baselineOrders, attendance, beatPlans, retailers] = await Promise.all([
    fetchAll<S.VisitRow>((f, t) => db.from("visits").select(VISIT_COLS).eq("user_id", userId).gte("planned_date", r.start).lte("planned_date", r.end).order("id").range(f, t)),
    fetchAll<S.VisitRow>((f, t) => db.from("visits").select(VISIT_COLS).eq("user_id", userId).gte("planned_date", r.baselineStart).lte("planned_date", r.baselineEnd).order("id").range(f, t)),
    fetchAll<S.OrderRow>((f, t) => db.from("orders").select(ORDER_COLS).eq("user_id", userId).gte("order_date", r.start).lte("order_date", r.end).order("id").range(f, t)),
    fetchAll<S.OrderRow>((f, t) => db.from("orders").select(ORDER_COLS).eq("user_id", userId).gte("order_date", r.baselineStart).lte("order_date", r.baselineEnd).order("id").range(f, t)),
    fetchAll<S.AttendanceRow>((f, t) => db.from("attendance").select("date, check_in_time, check_out_time").eq("user_id", userId).gte("date", r.start).lte("date", r.end).order("date").range(f, t)),
    fetchAll<{ beat_id: string | null; plan_date: string }>((f, t) => db.from("beat_plans").select("beat_id, plan_date").eq("user_id", userId).gte("plan_date", r.start).lte("plan_date", r.end).order("plan_date").range(f, t)),
    fetchAll<{ id: string; beat_id: string | null; status: string | null }>((f, t) => db.from("retailers").select("id, beat_id, status").eq("user_id", userId).order("id").range(f, t)),
  ]);
  return { visits, baselineVisits, orders, baselineOrders, attendance, beatPlans, retailers, workingDays: S.workingDaysInMonth(month) };
}

async function teamContext(db: DB, managerId: string, subs: string[], month: string): Promise<S.TeamContext> {
  const r = monthRange(month);
  const [visits, orders, scorecards, previousScorecards, coachingNotes, beatPlans, retailers] = await Promise.all([
    fetchInChunks<S.VisitRow>(subs, (c, f, t) => db.from("visits").select(VISIT_COLS).in("user_id", c).gte("planned_date", r.start).lte("planned_date", r.end).order("id").range(f, t)),
    fetchInChunks<S.OrderRow>(subs, (c, f, t) => db.from("orders").select(ORDER_COLS).in("user_id", c).gte("order_date", r.start).lte("order_date", r.end).order("id").range(f, t)),
    fetchInChunks<any>(subs, (c, f, t) => db.from("user_monthly_scorecards").select("user_id, overall_score, performance_band").in("user_id", c).eq("month_year", r.start).order("user_id").range(f, t)),
    fetchInChunks<any>(subs, (c, f, t) => db.from("user_monthly_scorecards").select("user_id, overall_score").in("user_id", c).eq("month_year", r.prevMonth).order("user_id").range(f, t)),
    fetchAll<any>((f, t) => db.from("competency_coaching_notes").select("user_id, is_acknowledged").eq("manager_id", managerId).gte("created_at", `${r.start}T00:00:00+05:30`).lte("created_at", `${r.end}T23:59:59+05:30`).order("id").range(f, t)),
    fetchInChunks<any>(subs, (c, f, t) => db.from("beat_plans").select("id").in("user_id", c).gte("plan_date", r.start).lte("plan_date", r.end).order("id").range(f, t)),
    fetchInChunks<any>(subs, (c, f, t) => db.from("retailers").select("id, status").in("user_id", c).order("id").range(f, t)),
  ]);
  return {
    teamSize: subs.length, visits, orders, scorecards, previousScorecards, coachingNotes,
    beatPlansCreated: beatPlans.length,
    activeRetailers: retailers.filter((x: any) => !x.status || x.status === "active").length,
    workingDays: S.workingDaysInMonth(month),
  };
}

async function calculateForUser(db: DB, userId: string, month: string) {
  const r = monthRange(month);
  const subs = await subordinatesOf(db, userId);
  const { data: managerTemplates } = await db.from("competency_templates").select("id").eq("role_type", "field_manager").eq("is_active", true).limit(1);
  const roleType = subs.length > 0 && (managerTemplates?.length ?? 0) > 0 ? "field_manager" : "field_executive";

  const { data: templates, error: tErr } = await db.from("competency_templates").select("*").eq("role_type", roleType).eq("is_active", true).order("sort_order");
  if (tErr) throw tErr;
  if (!templates?.length) throw new Error(`No active competencies set up for ${roleType.replace("_", " ")}`);

  const { data: prevRows } = await db.from("user_competency_monthly_scores").select("competency_template_id, score, raw_metrics").eq("user_id", userId).eq("month_year", r.prevMonth);
  const prev = new Map((prevRows ?? []).filter((p: any) => !p.raw_metrics?.no_data).map((p: any) => [p.competency_template_id, Number(p.score)]));

  const exec = roleType === "field_executive" ? await executiveContext(db, userId, month) : null;
  const teamCtx = roleType === "field_manager" ? await teamContext(db, userId, subs, month) : null;

  const results = templates.map((t: any) => {
    const code = S.resolveCode(t.competency_code);
    const targets = (t.calculation_formula && typeof t.calculation_formula === "object" ? t.calculation_formula.targets : undefined) ?? undefined;
    let res: S.CompetencyResult;
    if (exec && S.EXECUTIVE_SCORERS[code]) res = S.EXECUTIVE_SCORERS[code]({ ...exec, targets });
    else if (teamCtx && S.MANAGER_SCORERS[code]) res = S.MANAGER_SCORERS[code](teamCtx);
    else res = { score: null, metrics: {}, components: [], note: `No scoring rule is set up for "${t.competency_name}" yet` };
    return { template: t, res };
  });

  const overall = S.overallScore(results.map(({ template, res }) => ({ score: res.score, weight: Number(template.weightage) || 0 })));
  if (overall === null) return { userId, monthYear: month, skipped: "no_activity" as const, roleType };

  const now = new Date().toISOString();
  const rows = results.map(({ template, res }) => {
    const previous = prev.get(template.id) ?? null;
    return {
      user_id: userId,
      competency_template_id: template.id,
      month_year: month,
      score: res.score ?? 0,
      raw_metrics: {
        ...res.metrics,
        components: res.components,
        no_data: res.score === null,
        ...(res.note ? { note: res.note } : {}),
        period: { start: r.start, end: r.end, baseline_start: r.baselineStart, baseline_end: r.baselineEnd },
        scoring_version: 2,
      },
      trend: S.trendFor(res.score, previous),
      previous_month_score: previous,
      calculated_at: now,
    };
  });

  const { error: upErr } = await db.from("user_competency_monthly_scores").upsert(rows, { onConflict: "user_id,competency_template_id,month_year" });
  if (upErr) throw upErr;

  // Remove rows for competencies that are no longer part of this person's set.
  const keep = templates.map((t: any) => t.id);
  await db.from("user_competency_monthly_scores").delete().eq("user_id", userId).eq("month_year", month).not("competency_template_id", "in", `(${keep.join(",")})`);

  const band = S.performanceBand(overall);
  const { error: scErr } = await db.from("user_monthly_scorecards").upsert({
    user_id: userId, month_year: month, role_type: roleType,
    overall_score: overall, weighted_score: overall, performance_band: band, updated_at: now,
  }, { onConflict: "user_id,month_year" });
  if (scErr) throw scErr;

  return { userId, monthYear: month, roleType, overallScore: overall, performanceBand: band, scores: rows.map((x, i) => ({ competency_name: results[i].template.competency_name, score: results[i].res.score })) };
}

async function callerId(db: DB, req: Request): Promise<string | null> {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data } = await db.auth.getUser(token);
  return data?.user?.id ?? null;
}

async function runMonthly(db: DB, req: Request, force: boolean, started: number) {
  if (Date.now() - started > TIME_BUDGET_MS) return json({ skipped: "no_time_left" });
  const now = new Date();
  if (!P.isCalculationDay(now)) return json({ skipped: "not_calculation_day", message: WINDOW_MESSAGE });
  const month = P.previousMonthKey(now);

  let source = "schedule";
  if (force) {
    const caller = await callerId(db, req);
    if (!caller || !(await isAdmin(db, caller))) return json({ error: "Only admins can recalculate everyone" }, 403);
    source = "admin";
  }

  const { data: claimed, error: claimErr } = await db.rpc("claim_competency_run", { p_month: month, p_lease_seconds: LEASE_SECONDS, p_source: source, p_force: force });
  if (claimErr) throw claimErr;
  const run = (claimed as any[])?.[0];
  if (!run) {
    const { data: existing } = await db.from("competency_calculation_runs").select("status, total_users, processed_user_ids").eq("month_year", month).maybeSingle();
    return json({ skipped: existing?.status === "completed" ? "already_completed" : "already_running", monthYear: month, run: existing });
  }

  const processed = new Set<string>(run.processed_user_ids ?? []);
  const failed: any[] = Array.isArray(run.failed_users) ? [...run.failed_users] : [];
  try {
    const users = await fetchAll<{ id: string }>((f, t) => db.from("profiles").select("id").eq("is_active", true).eq("user_status", "active").order("id").range(f, t));
    // Executives first so manager scores can use their team's fresh scores.
    const withRole = await Promise.all(users.map(async (u) => ({ id: u.id, manager: (await subordinatesOf(db, u.id)).length > 0 })));
    const ordered = [...withRole.filter((u) => !u.manager), ...withRole.filter((u) => u.manager)];
    const pending = ordered.filter((u) => !processed.has(u.id));

    let done = 0;
    for (const u of pending) {
      if (done >= MAX_USERS_PER_RUN || Date.now() - started > TIME_BUDGET_MS) break;
      try {
        await calculateForUser(db, u.id, month);
      } catch (e) {
        failed.push({ user_id: u.id, error: String((e as Error)?.message ?? e).slice(0, 300) });
      }
      processed.add(u.id);
      done++;
      await db.from("competency_calculation_runs").update({ processed_user_ids: [...processed], failed_users: failed, total_users: ordered.length }).eq("month_year", month);
    }

    const remaining = ordered.filter((u) => !processed.has(u.id)).length;
    await db.from("competency_calculation_runs").update({
      status: remaining === 0 ? "completed" : "running",
      finished_at: remaining === 0 ? new Date().toISOString() : null,
      locked_until: null,
      total_users: ordered.length,
    }).eq("month_year", month);

    return json({ success: true, monthYear: month, processed: done, remaining, failed: failed.length });
  } catch (e) {
    await db.from("competency_calculation_runs").update({ status: "failed", locked_until: null, failed_users: [...failed, { error: String((e as Error)?.message ?? e).slice(0, 300) }] }).eq("month_year", month);
    throw e;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const parsed = Body.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
    const body = parsed.data;
    const make = (o?: DbOptions) => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, o);

    if (body.mode === "monthly" || body.calculateAll) {
      // All organizations share the time of one call. What is left over is done in the next one.
      const started = Date.now();
      return await forEachOrganization(req, make, corsHeaders, (db, request) => runMonthly(db, request, body.force === true, started));
    }
    const db = await databaseForCaller(req, make, corsHeaders);
    if (db instanceof Response) return db;

    if (!body.userId || !body.monthYear) return json({ error: "userId and monthYear are required" }, 400);
    const caller = await callerId(db, req);
    if (!caller) return json({ error: "Please sign in again" }, 401);

    const month = `${body.monthYear.slice(0, 7)}-01`;
    if (!P.canCalculateMonth(month)) return json({ error: WINDOW_MESSAGE, code: "outside_calculation_window" }, 400);

    if (caller !== body.userId && !(await isAdmin(db, caller))) {
      const { data: subs } = await db.rpc("get_all_subordinates", { manager_user_id: caller });
      const allowed = ((subs ?? []) as any[]).some((s) => s.subordinate_user_id === body.userId);
      if (!allowed) return json({ error: "You can only calculate scores for yourself or your team" }, 403);
    }

    const out = await calculateForUser(db, body.userId, month);
    if ("skipped" in out) return json({ success: true, ...out, message: "No field activity was recorded for this month, so no score was created." });
    return json({ success: true, ...out });
  } catch (e) {
    console.error("[calculate-competency-scores]", e);
    return json({ error: (e as Error)?.message ?? "Calculation failed" }, 500);
  }
});
