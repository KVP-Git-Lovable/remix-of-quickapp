/**
 * Pure competency scoring rules (no database access) so they can be unit tested.
 *
 * Every competency is built from weighted components. Each component earns
 * points out of its maximum; the competency score is earned ÷ maximum of the
 * components that apply this month. Components without data (e.g. no credit
 * orders) are marked "not applicable" and left out instead of guessing.
 * A competency with no applicable component has no score (null) and is left out
 * of the overall score.
 */

export interface VisitRow {
  id: string;
  retailer_id: string | null;
  check_in_time: string | null;
  check_out_time: string | null;
  check_in_photo_url: string | null;
  status: string | null;
  planned_date: string | null;
}

export interface OrderRow {
  id: string;
  visit_id?: string | null;
  retailer_id?: string | null;
  total_amount: number | string | null;
  status: string | null;
  is_credit_order?: boolean | null;
  credit_pending_amount?: number | string | null;
  credit_paid_amount?: number | string | null;
  order_date?: string | null;
}

export interface AttendanceRow {
  date: string;
  check_in_time: string | null;
  check_out_time: string | null;
}

export interface ScoreComponent {
  key: string;
  label: string;
  /** How this component is calculated, in plain words. */
  how: string;
  /** The rep's actual figure, in plain words. */
  value: string;
  earned: number;
  max: number;
  applicable: boolean;
}

export interface CompetencyResult {
  score: number | null;
  metrics: Record<string, number | string>;
  components: ScoreComponent[];
  note?: string;
}

export interface Targets {
  minVisitMinutes: number;
  maxVisitMinutes: number;
  productiveCallsPerDay: number;
  callsPerDay: number;
  onTimeBy: string; // HH:MM India time
}

export const DEFAULT_TARGETS: Targets = {
  minVisitMinutes: 5,
  maxVisitMinutes: 45,
  productiveCallsPerDay: 8,
  callsPerDay: 15,
  onTimeBy: "09:30",
};

export interface ExecutiveContext {
  visits: VisitRow[];
  baselineVisits: VisitRow[];
  orders: OrderRow[];
  baselineOrders: OrderRow[];
  attendance: AttendanceRow[];
  beatPlans: { beat_id: string | null; plan_date?: string | null }[];
  retailers: { id: string; beat_id: string | null; status: string | null }[];
  workingDays: number;
  targets?: Partial<Targets>;
}

export interface TeamContext {
  teamSize: number;
  visits: VisitRow[];
  orders: OrderRow[];
  scorecards: { user_id: string; overall_score: number; performance_band: string | null }[];
  previousScorecards: { user_id: string; overall_score: number }[];
  coachingNotes: { user_id: string; is_acknowledged: boolean | null }[];
  beatPlansCreated: number;
  activeRetailers: number;
  workingDays: number;
}

// ---------- helpers ----------

const INVALID_ORDER = new Set(["cancelled", "canceled", "replaced", "pending", "draft", "rejected", "failed"]);
export const isValidOrder = (o: OrderRow) => !INVALID_ORDER.has(String(o.status ?? "").toLowerCase());
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : 0);
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

const isCompleted = (v: VisitRow) => v.status === "productive" || v.status === "unproductive";
const isCheckedIn = (v: VisitRow) => !!v.check_in_time || isCompleted(v);

/** Minutes of the day in India time for an ISO timestamp. */
export function istMinutes(ts: string): number {
  const d = new Date(new Date(ts).getTime() + 330 * 60 * 1000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** Working days (Monday–Saturday) in a month. `month` is 'YYYY-MM-01'. */
export function workingDaysInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let count = 0;
  for (let d = 1; d <= days; d++) if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 0) count++;
  return count;
}

function component(
  key: string, label: string, how: string, value: string, max: number, ratio: number | null,
): ScoreComponent {
  if (ratio === null) return { key, label, how, value, earned: 0, max, applicable: false };
  return { key, label, how, value, earned: round2(clamp01(ratio) * max), max, applicable: true };
}

/** Points for matching your own 3-month average: at average = 80% of max, 25% better = full points. */
function vsBaseline(current: number, baseline: number): number {
  if (baseline <= 0) return 0.8;
  return (current / baseline) * 0.8;
}

export function finalizeScore(components: ScoreComponent[]): number | null {
  const applicable = components.filter((c) => c.applicable);
  const max = applicable.reduce((s, c) => s + c.max, 0);
  if (max <= 0) return null;
  return round2((applicable.reduce((s, c) => s + c.earned, 0) / max) * 100);
}

function result(components: ScoreComponent[], metrics: Record<string, number | string>, note?: string): CompetencyResult {
  const score = finalizeScore(components);
  return { score, metrics, components, note: score === null ? (note ?? "No activity recorded this month") : note };
}

function orderVisitIds(orders: OrderRow[]) {
  return new Set(orders.filter(isValidOrder).map((o) => o.visit_id).filter(Boolean) as string[]);
}

function activeDays(ctx: ExecutiveContext) {
  const days = new Set<string>();
  ctx.visits.filter(isCheckedIn).forEach((v) => v.planned_date && days.add(v.planned_date.slice(0, 10)));
  ctx.attendance.filter((a) => a.check_in_time).forEach((a) => days.add(a.date.slice(0, 10)));
  return days;
}

// ---------- field executive competencies ----------

export function scoreVisitDiscipline(ctx: ExecutiveContext): CompetencyResult {
  const t = { ...DEFAULT_TARGETS, ...ctx.targets };
  const planned = ctx.visits.length;
  const completed = ctx.visits.filter(isCompleted).length;
  const checkedIn = ctx.visits.filter(isCheckedIn);
  const withCheckout = checkedIn.filter((v) => v.check_out_time).length;
  const withPhoto = checkedIn.filter((v) => v.check_in_photo_url).length;
  const timed = ctx.visits.filter((v) => v.check_in_time && v.check_out_time);
  const goodDuration = timed.filter((v) => {
    const mins = (new Date(v.check_out_time!).getTime() - new Date(v.check_in_time!).getTime()) / 60000;
    return mins >= t.minVisitMinutes && mins <= t.maxVisitMinutes;
  }).length;
  const n = checkedIn.length;

  return result([
    component("plan_completion", "Planned visits completed",
      "Visits marked productive or unproductive ÷ all visits planned in the month. Missed or auto-cancelled visits count against you.",
      `${completed} of ${planned} planned visits (${round1(pct(completed, planned))}%)`, 50, planned > 0 ? completed / planned : null),
    component("checkout", "Visits checked out",
      "Checked-in visits that were properly checked out ÷ checked-in visits.",
      `${withCheckout} of ${n} visits (${round1(pct(withCheckout, n))}%)`, 20, n > 0 ? withCheckout / n : null),
    component("photo", "Check-in photo taken",
      "Checked-in visits with a store photo ÷ checked-in visits.",
      `${withPhoto} of ${n} visits (${round1(pct(withPhoto, n))}%)`, 15, n > 0 ? withPhoto / n : null),
    component("time_in_store", "Healthy time in store",
      `Visits lasting ${t.minVisitMinutes}–${t.maxVisitMinutes} minutes ÷ visits with both check-in and check-out.`,
      `${goodDuration} of ${timed.length} visits (${round1(pct(goodDuration, timed.length))}%)`, 15, timed.length > 0 ? goodDuration / timed.length : null),
  ], {
    planned_visits: planned, completed_visits: completed, completion_rate: round1(pct(completed, planned)),
    checkout_rate: round1(pct(withCheckout, n)), photo_rate: round1(pct(withPhoto, n)),
  });
}

export function scoreOrderConversion(ctx: ExecutiveContext): CompetencyResult {
  const withOrder = orderVisitIds(ctx.orders);
  const completed = ctx.visits.filter(isCompleted);
  const productive = completed.filter((v) => v.status === "productive" || withOrder.has(v.id)).length;
  const rate = completed.length > 0 ? productive / completed.length : 0;

  const baseWithOrder = orderVisitIds(ctx.baselineOrders);
  const baseCompleted = ctx.baselineVisits.filter(isCompleted);
  const baseProductive = baseCompleted.filter((v) => v.status === "productive" || baseWithOrder.has(v.id)).length;
  const baseRate = baseCompleted.length > 0 ? baseProductive / baseCompleted.length : 0;

  const valid = ctx.orders.filter(isValidOrder);
  const avgOrder = valid.length ? valid.reduce((s, o) => s + num(o.total_amount), 0) / valid.length : 0;
  const baseValid = ctx.baselineOrders.filter(isValidOrder);
  const baseAvgOrder = baseValid.length ? baseValid.reduce((s, o) => s + num(o.total_amount), 0) / baseValid.length : 0;

  return result([
    component("conversion", "Visits converted to orders",
      "Productive visits (an order was taken) ÷ completed visits.",
      `${productive} of ${completed.length} visits (${round1(rate * 100)}%)`, 60, completed.length > 0 ? rate : null),
    component("conversion_vs_history", "Conversion vs your 3-month average",
      "Your conversion rate compared with your own average of the previous 3 months. Matching it earns 80% of these points; 25% better earns all of them.",
      baseCompleted.length > 0 ? `${round1(rate * 100)}% now vs ${round1(baseRate * 100)}% before` : "No earlier history — counted as on par",
      25, completed.length > 0 ? vsBaseline(rate, baseRate) : null),
    component("order_value", "Average order value vs your 3-month average",
      "Average value of your orders this month compared with your previous 3-month average.",
      baseValid.length > 0 ? `${inr(avgOrder)} now vs ${inr(baseAvgOrder)} before` : `${inr(avgOrder)} (no earlier history)`,
      15, valid.length > 0 ? vsBaseline(avgOrder, baseAvgOrder) : null),
  ], {
    completed_visits: completed.length, productive_visits: productive, conversion_rate: round1(rate * 100),
    baseline_conversion_rate: round1(baseRate * 100), orders: valid.length, avg_order_value: Math.round(avgOrder),
  });
}

export function scoreProductivity(ctx: ExecutiveContext): CompetencyResult {
  const t = { ...DEFAULT_TARGETS, ...ctx.targets };
  const days = activeDays(ctx);
  const d = days.size;
  const withOrder = orderVisitIds(ctx.orders);
  const productiveVisits = ctx.visits.filter((v) => v.status === "productive" || withOrder.has(v.id));
  const calls = ctx.visits.filter(isCheckedIn).length;
  const productiveDays = new Set(productiveVisits.map((v) => v.planned_date?.slice(0, 10)).filter(Boolean)).size;
  const prodPerDay = d > 0 ? productiveVisits.length / d : 0;
  const callsPerDay = d > 0 ? calls / d : 0;

  return result([
    component("productive_calls", "Productive calls per working day",
      `Visits with an order ÷ days you worked, compared with a target of ${t.productiveCallsPerDay} a day.`,
      `${round1(prodPerDay)} a day (${productiveVisits.length} over ${d} days)`, 50, d > 0 ? prodPerDay / t.productiveCallsPerDay : null),
    component("total_calls", "Store calls per working day",
      `Checked-in visits ÷ days you worked, compared with a target of ${t.callsPerDay} a day.`,
      `${round1(callsPerDay)} a day (${calls} over ${d} days)`, 30, d > 0 ? callsPerDay / t.callsPerDay : null),
    component("productive_days", "Days with at least one order",
      "Days on which you took at least one order ÷ days you worked.",
      `${productiveDays} of ${d} days (${round1(pct(productiveDays, d))}%)`, 20, d > 0 ? productiveDays / d : null),
  ], {
    active_days: d, productive_calls: productiveVisits.length, total_calls: calls,
    productive_calls_per_day: round1(prodPerDay), calls_per_day: round1(callsPerDay),
  });
}

export function scoreCoverage(ctx: ExecutiveContext): CompetencyResult {
  const active = ctx.retailers.filter((r) => !r.status || r.status === "active");
  const assigned = new Set(active.map((r) => r.id));
  const visited = new Set(ctx.visits.filter(isCheckedIn).map((v) => v.retailer_id).filter((id): id is string => !!id && assigned.has(id)));
  const beatOf = new Map(ctx.retailers.map((r) => [r.id, r.beat_id]));
  const planned = new Set(ctx.beatPlans.map((b) => b.beat_id).filter(Boolean) as string[]);
  const visitedBeats = new Set<string>();
  ctx.visits.filter(isCheckedIn).forEach((v) => {
    const b = v.retailer_id ? beatOf.get(v.retailer_id) : null;
    if (b && planned.has(b)) visitedBeats.add(b);
  });

  return result([
    component("retailer_coverage", "Your retailers visited",
      "Different active retailers assigned to you that you visited at least once ÷ all your active retailers.",
      `${visited.size} of ${assigned.size} retailers (${round1(pct(visited.size, assigned.size))}%)`, 70, assigned.size > 0 ? visited.size / assigned.size : null),
    component("beat_coverage", "Planned beats covered",
      "Planned beats where you visited at least one store ÷ beats in your beat plan.",
      `${visitedBeats.size} of ${planned.size} beats (${round1(pct(visitedBeats.size, planned.size))}%)`, 30, planned.size > 0 ? visitedBeats.size / planned.size : null),
  ], {
    assigned_retailers: assigned.size, retailers_visited: visited.size, retailer_coverage: round1(pct(visited.size, assigned.size)),
    beats_planned: planned.size, beats_visited: visitedBeats.size,
  });
}

export function scoreAttendance(ctx: ExecutiveContext): CompetencyResult {
  const t = { ...DEFAULT_TARGETS, ...ctx.targets };
  const [h, m] = t.onTimeBy.split(":").map(Number);
  const cutoff = h * 60 + m;
  const byDay = new Map<string, AttendanceRow>();
  ctx.attendance.filter((a) => a.check_in_time).forEach((a) => byDay.set(a.date.slice(0, 10), a));
  const present = byDay.size;
  const onTime = [...byDay.values()].filter((a) => istMinutes(a.check_in_time!) <= cutoff).length;
  const closed = [...byDay.values()].filter((a) => a.check_out_time).length;
  const wd = ctx.workingDays;

  return result([
    component("presence", "Working days present",
      "Days you started your day ÷ working days in the month (Monday to Saturday).",
      `${present} of ${wd} days (${round1(pct(present, wd))}%)`, 60, wd > 0 ? present / wd : null),
    component("on_time", "On-time start",
      `Days you started by ${t.onTimeBy} (India time) ÷ days present.`,
      `${onTime} of ${present} days (${round1(pct(onTime, present))}%)`, 25, present > 0 ? onTime / present : null),
    component("day_closed", "Day ended properly",
      "Days you ended with a check-out ÷ days present.",
      `${closed} of ${present} days (${round1(pct(closed, present))}%)`, 15, present > 0 ? closed / present : null),
  ], {
    working_days: wd, days_present: present, attendance_rate: round1(pct(present, wd)),
    on_time_days: onTime, on_time_rate: round1(pct(onTime, present)),
  });
}

export function scoreCollection(ctx: ExecutiveContext): CompetencyResult {
  const valid = ctx.orders.filter(isValidOrder);
  const credit = valid.filter((o) => o.is_credit_order === true);
  const creditValue = credit.reduce((s, o) => s + num(o.total_amount), 0);
  const collected = credit.reduce((s, o) => s + num(o.credit_paid_amount), 0);
  const upfront = valid.length - credit.length;

  return result([
    component("credit_collected", "Credit collected",
      "Amount collected on this month's credit orders ÷ total value of those credit orders.",
      credit.length ? `${inr(collected)} of ${inr(creditValue)} (${round1(pct(collected, creditValue))}%)` : "No credit orders this month",
      60, credit.length && creditValue > 0 ? collected / creditValue : null),
    component("upfront_orders", "Orders paid upfront",
      "Orders that were not on credit ÷ all your orders.",
      `${upfront} of ${valid.length} orders (${round1(pct(upfront, valid.length))}%)`, 40, valid.length > 0 ? upfront / valid.length : null),
  ], {
    orders: valid.length, credit_orders: credit.length, credit_value: Math.round(creditValue),
    collected: Math.round(collected), collection_rate: round1(pct(collected, creditValue)),
  }, "No orders this month");
}

// ---------- field manager competencies ----------

function team(ctx: TeamContext, build: () => CompetencyResult): CompetencyResult {
  if (ctx.teamSize === 0) return { score: null, metrics: { team_size: 0 }, components: [], note: "No team members found" };
  return build();
}

export const scoreTeamAchievement = (ctx: TeamContext) => team(ctx, () => {
  const avg = ctx.scorecards.length ? ctx.scorecards.reduce((s, c) => s + num(c.overall_score), 0) / ctx.scorecards.length : 0;
  return result([
    component("team_average", "Team average competency score",
      "Average of your team members' overall competency scores for the month.",
      `${round1(avg)}% across ${ctx.scorecards.length} of ${ctx.teamSize} members`, 100, ctx.scorecards.length ? avg / 100 : null),
  ], { team_size: ctx.teamSize, scored_members: ctx.scorecards.length, avg_team_score: round1(avg) }, "Team members have no scores yet");
});

export const scoreTeamProductivity = (ctx: TeamContext) => team(ctx, () => {
  const withOrder = orderVisitIds(ctx.orders);
  const completed = ctx.visits.filter(isCompleted);
  const productive = completed.filter((v) => v.status === "productive" || withOrder.has(v.id)).length;
  return result([
    component("team_conversion", "Team visits converted to orders",
      "Productive visits ÷ completed visits across your whole team.",
      `${productive} of ${completed.length} visits (${round1(pct(productive, completed.length))}%)`, 100, completed.length ? productive / completed.length : null),
  ], { team_size: ctx.teamSize, team_completed_visits: completed.length, team_productive_visits: productive });
});

export const scoreCoaching = (ctx: TeamContext) => team(ctx, () => {
  const coached = new Set(ctx.coachingNotes.map((n) => n.user_id)).size;
  const acked = ctx.coachingNotes.filter((n) => n.is_acknowledged).length;
  return result([
    component("coaching_coverage", "Team members coached",
      "Team members who received at least one coaching note this month ÷ team size.",
      `${coached} of ${ctx.teamSize} members`, 50, coached / ctx.teamSize),
    component("acknowledged", "Coaching notes acknowledged",
      "Coaching notes acknowledged by the team member ÷ notes written.",
      `${acked} of ${ctx.coachingNotes.length} notes`, 50, ctx.coachingNotes.length ? acked / ctx.coachingNotes.length : 0),
  ], { team_size: ctx.teamSize, coaching_notes: ctx.coachingNotes.length, members_coached: coached, notes_acknowledged: acked });
});

export const scorePlanning = (ctx: TeamContext) => team(ctx, () => {
  const expected = ctx.teamSize * ctx.workingDays;
  const executed = ctx.visits.filter(isCheckedIn).length;
  const plannedVisits = ctx.visits.length;
  return result([
    component("plans_created", "Beat plans in place",
      "Beat plans created for your team ÷ team members × working days.",
      `${ctx.beatPlansCreated} of ${expected} plan-days`, 50, expected ? ctx.beatPlansCreated / expected : null),
    component("plan_execution", "Planned visits executed",
      "Team visits checked in ÷ team visits planned.",
      `${executed} of ${plannedVisits} visits (${round1(pct(executed, plannedVisits))}%)`, 50, plannedVisits ? executed / plannedVisits : null),
  ], { team_size: ctx.teamSize, plans_created: ctx.beatPlansCreated, expected_plan_days: expected, visits_executed: executed });
});

export const scoreTalent = (ctx: TeamContext) => team(ctx, () => {
  const prev = new Map(ctx.previousScorecards.map((s) => [s.user_id, num(s.overall_score)]));
  const pairs = ctx.scorecards.filter((s) => prev.has(s.user_id));
  const avgGrowth = pairs.length ? pairs.reduce((s, c) => s + (num(c.overall_score) - prev.get(c.user_id)!), 0) / pairs.length : 0;
  const growing = pairs.filter((c) => num(c.overall_score) - prev.get(c.user_id)! > 5).length;
  return result([
    component("score_growth", "Team score growth",
      "Average change in team members' overall score vs last month. No change earns 50%; +10 points or more earns full points.",
      pairs.length ? `${avgGrowth >= 0 ? "+" : ""}${round1(avgGrowth)} points on average (${growing} improving)` : "No previous month to compare",
      100, pairs.length ? (50 + avgGrowth * 5) / 100 : null),
  ], { team_size: ctx.teamSize, compared_members: pairs.length, members_growing: growing, avg_growth: round1(avgGrowth) }, "No previous month to compare");
});

export const scoreTeamCoverage = (ctx: TeamContext) => team(ctx, () => {
  const visited = new Set(ctx.visits.filter(isCheckedIn).map((v) => v.retailer_id).filter(Boolean)).size;
  return result([
    component("team_retailer_coverage", "Team retailers visited",
      "Different retailers your team visited ÷ the team's active retailers.",
      `${visited} of ${ctx.activeRetailers} retailers (${round1(pct(visited, ctx.activeRetailers))}%)`, 100, ctx.activeRetailers ? visited / ctx.activeRetailers : null),
  ], { team_size: ctx.teamSize, active_retailers: ctx.activeRetailers, retailers_visited: visited });
});

// ---------- registry ----------

export const EXECUTIVE_SCORERS: Record<string, (ctx: ExecutiveContext) => CompetencyResult> = {
  visit_discipline: scoreVisitDiscipline,
  order_conversion: scoreOrderConversion,
  productivity: scoreProductivity,
  coverage: scoreCoverage,
  attendance: scoreAttendance,
  collection_efficiency: scoreCollection,
};

export const MANAGER_SCORERS: Record<string, (ctx: TeamContext) => CompetencyResult> = {
  FSM_TEAM_ACHIEVEMENT: scoreTeamAchievement,
  FSM_TEAM_PRODUCTIVITY: scoreTeamProductivity,
  FSM_COACHING: scoreCoaching,
  FSM_PLANNING: scorePlanning,
  FSM_TALENT: scoreTalent,
  FSM_COVERAGE: scoreTeamCoverage,
};

/** Older template codes that map onto the current rules. */
export const CODE_ALIASES: Record<string, string> = {
  FSE_DISCIPLINE: "visit_discipline",
  FSE_PRODUCTIVITY: "order_conversion",
  FSE_TERRITORY_COVERAGE: "coverage",
  FSE_COLLECTION: "collection_efficiency",
  VISIT_DISCIPLINE: "visit_discipline",
  ORDER_CONVERSION: "order_conversion",
  PRODUCTIVITY: "productivity",
  COVERAGE: "coverage",
  ATTENDANCE: "attendance",
  COLLECTION_EFFICIENCY: "collection_efficiency",
};

export function resolveCode(code: string): string {
  if (EXECUTIVE_SCORERS[code] || MANAGER_SCORERS[code]) return code;
  return CODE_ALIASES[code] ?? CODE_ALIASES[code.toUpperCase()] ?? code;
}

/** Weighted overall score over competencies that have a score. */
export function overallScore(items: { score: number | null; weight: number }[]): number | null {
  const scored = items.filter((i) => i.score !== null && i.weight > 0);
  const w = scored.reduce((s, i) => s + i.weight, 0);
  if (w <= 0) return null;
  return round2(scored.reduce((s, i) => s + (i.score as number) * i.weight, 0) / w);
}

export function performanceBand(score: number): "exceptional" | "strong" | "developing" | "needs_improvement" {
  if (score >= 85) return "exceptional";
  if (score >= 70) return "strong";
  if (score >= 55) return "developing";
  return "needs_improvement";
}

export function trendFor(score: number | null, previous: number | null): "improving" | "declining" | "stable" | "new" {
  if (score === null || previous === null) return "new";
  if (score > previous + 5) return "improving";
  if (score < previous - 5) return "declining";
  return "stable";
}
