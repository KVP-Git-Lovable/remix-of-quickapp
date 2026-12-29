// Sales report builder for the copilot's "report"/"pdf" requests.
//
// The edge function cannot hand the browser a binary file over the chat's
// SSE text stream, so it builds the report as structured JSON instead and
// embeds it in the assistant message inside a fenced ```copilot-report```
// block. The client (src/modules/copilot/report/) renders that block as a
// report card with a "Download PDF" button and draws the PDF itself. Because
// the JSON is persisted with the message, the download still works when the
// conversation is reopened later.
//
// Every figure comes from RLS-scoped queries made with the caller's own JWT,
// further narrowed to the user ids resolveScope() allows (self, team, or —
// for a System Administrator only — everyone). No LLM is involved, so the
// numbers can't be invented.
import { createClient } from "npm:@supabase/supabase-js@2";
import { subDays, subMonths, startOfMonth, endOfMonth, format, parseISO } from "npm:date-fns@3.6.0";
import { backfillNames, resolveScope } from "./scopeResolver.ts";
import { istNow, resolveDatePreset, type DatePreset } from "./datePresets.ts";

type SupabaseClient = ReturnType<typeof createClient>;

export const REPORT_FENCE = "copilot-report";

// ---------------------------------------------------------------------------
// Report JSON shape. Mirrored in src/modules/copilot/report/types.ts — keep
// the two in step (bump `version` on a breaking change).
// ---------------------------------------------------------------------------
export type Tone = "good" | "bad" | "warn" | "muted" | "neutral";

export interface ReportCell {
  t: string;
  sub?: string;
  tone?: Tone;
  pill?: boolean;
  bold?: boolean;
  /** 0..1 bar length drawn above the value (current period). */
  bar?: number;
  /** 0..1 second, grey bar (baseline). */
  bar2?: number;
}

export interface ReportColumn {
  label: string;
  align?: "left" | "right";
  /** Relative width weight; defaults to 1. */
  w?: number;
}

export interface ReportTable {
  heading?: string;
  intro?: string;
  columns: ReportColumn[];
  rows: ReportCell[][];
}

export interface ReportCallout {
  tone: "good" | "bad" | "warn";
  title: string;
  lines: string[];
}

export interface ReportSection {
  title: string;
  intro?: string;
  tables: ReportTable[];
  callout?: ReportCallout;
}

export interface ReportKpi {
  value: string;
  label: string;
  note: string;
  tone: Tone;
}

export interface SalesReport {
  kind: "sales_report";
  version: 1;
  company: string | null;
  title: string;
  subtitle: string;
  scopeLabel: string;
  sourceLine: string;
  periodLine: string;
  baselineLine: string;
  generatedAt: string;
  fileName: string;
  kpis: ReportKpi[];
  callouts: ReportCallout[];
  sections: ReportSection[];
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

/** True for "sales report", "weekly review", "... as pdf", "download report". */
export function isReportRequest(message: string): boolean {
  const m = message.toLowerCase();
  if (/\bpdf\b/.test(m)) return true;
  if (/\b(report|review|summary)\b/.test(m) &&
    /\b(sales|sale|revenue|business|performance|weekly|monthly|daily|week|month|team|my)\b/.test(m)) {
    return true;
  }
  return false;
}

/** Reports default to a period that is complete, unless one is named. */
export function reportPresetFor(message: string, extracted: DatePreset | null): DatePreset {
  if (extracted) return extracted;
  const m = message.toLowerCase();
  if (/\b(daily|day)\b/.test(m)) return "yesterday";
  if (/\b(weekly|week)\b/.test(m)) return "last_week";
  return "last_month";
}

// ---------------------------------------------------------------------------
// Period + baseline
// ---------------------------------------------------------------------------

export interface ReportPeriod {
  preset: DatePreset;
  kind: "day" | "week" | "month";
  from: string;
  to: string;
  baseFrom: string;
  baseTo: string;
  /** Number of prior periods averaged into the baseline. */
  baseCount: number;
  inProgress: boolean;
  label: string;
  baselineLabel: string;
}

const d = (s: string) => parseISO(`${s}T00:00:00Z`);
const iso = (x: Date) => x.toISOString().slice(0, 10);
const nice = (s: string) => format(d(s), "EEE d MMM yyyy");
const short = (s: string) => format(d(s), "d MMM");

export function resolveReportPeriod(preset: DatePreset, now: Date = istNow()): ReportPeriod {
  const { from, to } = resolveDatePreset(preset, now);
  const today = iso(now);
  const inProgress = to >= today && preset !== "yesterday";
  if (preset === "today" || preset === "yesterday") {
    const baseFrom = iso(subDays(d(from), 7));
    const baseTo = iso(subDays(d(from), 1));
    return {
      preset, kind: "day", from, to, baseFrom, baseTo, baseCount: 7, inProgress,
      label: nice(from),
      baselineLabel: `avg of the 7 previous days, ${short(baseFrom)} – ${short(baseTo)}`,
    };
  }
  if (preset === "current_week" || preset === "last_week") {
    const baseFrom = iso(subDays(d(from), 28));
    const baseTo = iso(subDays(d(from), 1));
    return {
      preset, kind: "week", from, to, baseFrom, baseTo, baseCount: 4, inProgress,
      label: `${format(d(from), "EEE d MMM")} – ${format(d(to), "EEE d MMM yyyy")}`,
      baselineLabel: `avg of 4 completed weeks, ${short(baseFrom)} – ${format(d(baseTo), "d MMM yyyy")}`,
    };
  }
  const baseFrom = iso(startOfMonth(subMonths(d(from), 3)));
  const baseTo = iso(endOfMonth(subMonths(d(from), 1)));
  return {
    preset, kind: "month", from, to, baseFrom, baseTo, baseCount: 3, inProgress,
    label: `${format(d(from), "d MMM")} – ${format(d(to), "d MMM yyyy")}`,
    baselineLabel: `avg of 3 completed months, ${format(d(baseFrom), "MMM")} – ${format(d(baseTo), "MMM yyyy")}`,
  };
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export function inr(n: number): string {
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}

/** ₹6.67L / ₹1.2Cr style for KPI tiles. */
export function inrShort(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e7) return `₹${(n / 1e7).toFixed(2)}Cr`;
  if (a >= 1e5) return `₹${(n / 1e5).toFixed(2)}L`;
  return inr(n);
}

function num(n: number, digits = 0): string {
  return n.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Percent change vs baseline, or null when the baseline is zero. */
export function pctChange(current: number, base: number): number | null {
  if (!base) return null;
  return ((current - base) / base) * 100;
}

function signedPct(p: number): string {
  const r = Math.round(p);
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r)}%`;
}

function deltaCell(current: number, base: number): ReportCell {
  const p = pctChange(current, base);
  if (p === null) return current ? { t: "new", tone: "muted" } : { t: "—", tone: "muted" };
  return { t: signedPct(p), tone: p >= 0 ? "good" : "bad" };
}

function pctTone(p: number, goodHigh: boolean): Tone {
  const v = goodHigh ? p : 100 - p;
  return v >= 60 ? "good" : v >= 30 ? "warn" : "bad";
}

const toNum = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** Normalises an order line to kg when its unit is a weight; null otherwise. */
export function kgOf(quantity: unknown, unit: unknown): number | null {
  const u = String(unit ?? "").trim().toLowerCase();
  const q = toNum(quantity);
  if (u === "kg" || u === "kgs" || u === "kilogram" || u === "kilograms") return q;
  if (u === "g" || u === "gm" || u === "gms" || u === "gram" || u === "grams") return q / 1000;
  return null;
}

/** What the retailer still owes on one order. */
export function uncollectedOf(o: {
  payment_status?: string | null;
  total_amount?: unknown;
  credit_pending_amount?: unknown;
  credit_paid_amount?: unknown;
  amount_collected?: unknown;
}): number {
  const status = String(o.payment_status ?? "").toLowerCase();
  if (status === "paid") return 0;
  const pending = toNum(o.credit_pending_amount);
  if (pending > 0) return pending;
  return Math.max(0, toNum(o.total_amount) - toNum(o.credit_paid_amount) - toNum(o.amount_collected));
}

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------

const PAGE = 1000;
const ID_CHUNK = 120;

function chunks<T>(list: T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Runs a paginated select, once per chunk of user ids (or once with no
 * user filter for an admin's "all" scope). */
async function fetchAll<T>(
  userIds: string[] | null,
  build: (ids: string[] | null) => any,
): Promise<T[]> {
  const out: T[] = [];
  const groups = userIds ? chunks(userIds) : [null];
  for (const ids of groups) {
    let offset = 0;
    while (true) {
      const { data, error } = await build(ids).range(offset, offset + PAGE - 1);
      if (error) throw error;
      if (!data?.length) break;
      out.push(...(data as T[]));
      if (data.length < PAGE) break;
      offset += PAGE;
    }
  }
  return out;
}

interface OrderRow {
  id: string;
  user_id: string;
  retailer_id: string | null;
  retailer_name: string | null;
  beat_id: string | null;
  order_date: string;
  total_amount: number;
  payment_status: string | null;
  credit_pending_amount: number | null;
  credit_paid_amount: number | null;
  amount_collected: number | null;
  order_items: Array<{ product_name: string | null; quantity: number; unit: string | null; total: number | null }> | null;
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

interface Agg {
  orders: number;
  revenue: number;
  kg: number;
  baseOrders: number;
  baseRevenue: number;
  baseKg: number;
  billed: number;
  uncollected: number;
  unpaidOrders: number;
  visits: number;
  productive: number;
  newShops: number;
  newShopOrders: number;
  newShopReorders: number;
  points: number;
  pointsByAction: Map<string, { awards: number; points: number }>;
  daysPresent: number;
  hours: number;
  checkIns: number[];
  checkOuts: number[];
  onceInBase: number;
  cameBack: number;
  beats: Map<string, { cur: number; base: number }>;
  debt60: number;
  debt60Orders: number;
}

function emptyAgg(): Agg {
  return {
    orders: 0, revenue: 0, kg: 0, baseOrders: 0, baseRevenue: 0, baseKg: 0,
    billed: 0, uncollected: 0, unpaidOrders: 0, visits: 0, productive: 0,
    newShops: 0, newShopOrders: 0, newShopReorders: 0, points: 0, pointsByAction: new Map(),
    daysPresent: 0, hours: 0, checkIns: [], checkOuts: [], onceInBase: 0, cameBack: 0,
    beats: new Map(), debt60: 0, debt60Orders: 0,
  };
}

/** Minutes after IST midnight for a timestamp, or null. */
function istMinutes(ts: unknown): number | null {
  if (!ts) return null;
  const t = new Date(String(ts));
  if (Number.isNaN(t.getTime())) return null;
  const ist = new Date(t.getTime() + 5.5 * 3600 * 1000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

function clock(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  const h12 = ((h + 11) % 12) + 1;
  return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);

export interface BuildReportArgs {
  supabase: SupabaseClient;
  userId: string;
  userName: string | null;
  preset: DatePreset;
  scope: "self" | "team" | "all";
  /** True when the user didn't name a scope; suppresses the "no team" note. */
  scopeWasDefaulted: boolean;
}

export interface BuiltReport {
  report: SalesReport;
  /** Short markdown summary shown above the report card in the chat. */
  summary: string;
}

export async function buildSalesReport(args: BuildReportArgs): Promise<BuiltReport> {
  const { supabase, userId, preset } = args;
  const period = resolveReportPeriod(preset);
  const resolved = await resolveScope(supabase, userId, args.scope);
  const ids = resolved.userIds;
  const selfName = args.userName?.trim() || "You";
  resolved.nameById.set(userId, selfName);

  const today = iso(istNow());
  const debtCutoff = iso(subDays(d(today), 60));

  // --- Orders: baseline window through period end, in one pass ------------
  const orders = await fetchAll<OrderRow>(ids, (chunk) => {
    let q = supabase
      .from("orders")
      .select(
        "id, user_id, retailer_id, retailer_name, beat_id, order_date, total_amount, payment_status, " +
          "credit_pending_amount, credit_paid_amount, amount_collected, " +
          "order_items(product_name, quantity, unit, total)",
      )
      .eq("status", "confirmed")
      .gte("order_date", period.baseFrom)
      .lte("order_date", period.to)
      .order("order_date", { ascending: true });
    if (chunk) q = q.in("user_id", chunk);
    return q;
  });

  const [visits, attendance, points, debtOrders, companyRes] = await Promise.all([
    fetchAll<any>(ids, (chunk) => {
      let q = supabase
        .from("visits")
        .select("user_id, status, check_in_time")
        .gte("planned_date", period.from)
        .lte("planned_date", period.to);
      if (chunk) q = q.in("user_id", chunk);
      return q;
    }),
    fetchAll<any>(ids, (chunk) => {
      let q = supabase
        .from("attendance")
        .select("user_id, date, status, check_in_time, check_out_time, total_hours")
        .gte("date", period.from)
        .lte("date", period.to);
      if (chunk) q = q.in("user_id", chunk);
      return q;
    }),
    fetchAll<any>(ids, (chunk) => {
      let q = supabase
        .from("gamification_points")
        .select("user_id, points, action_id, earned_at")
        .gte("earned_at", `${period.baseFrom}T00:00:00+05:30`)
        .lte("earned_at", `${period.to}T23:59:59+05:30`);
      if (chunk) q = q.in("user_id", chunk);
      return q;
    }).catch((e) => {
      console.error("[copilot-agent] report: gamification points unavailable", e);
      return [] as any[];
    }),
    fetchAll<any>(ids, (chunk) => {
      let q = supabase
        .from("orders")
        .select("user_id, payment_status, total_amount, credit_pending_amount, credit_paid_amount, amount_collected")
        .eq("status", "confirmed")
        .in("payment_status", ["pending", "partial"])
        .lte("order_date", debtCutoff);
      if (chunk) q = q.in("user_id", chunk);
      return q;
    }),
    supabase.from("companies").select("name, header_name").limit(1).maybeSingle(),
  ]);

  const company: string | null =
    (companyRes as any)?.data?.header_name || (companyRes as any)?.data?.name || null;

  // --- Aggregate ------------------------------------------------------------
  const agg = new Map<string, Agg>();
  const get = (uid: string) => {
    let a = agg.get(uid);
    if (!a) agg.set(uid, (a = emptyAgg()));
    return a;
  };
  if (resolved.userIds) resolved.userIds.forEach((uid) => get(uid));

  const cur = orders.filter((o) => o.order_date >= period.from);
  const base = orders.filter((o) => o.order_date < period.from);
  const B = period.baseCount;

  const products = new Map<string, { kg: number; revenue: number; lines: number }>();
  const retailers = new Map<string, { name: string; orders: number; revenue: number; uid: string }>();

  for (const o of cur) {
    const a = get(o.user_id);
    const amt = toNum(o.total_amount);
    a.orders += 1;
    a.revenue += amt;
    a.billed += amt;
    const unc = uncollectedOf(o);
    a.uncollected += unc;
    if (unc > 0) a.unpaidOrders += 1;
    for (const it of o.order_items ?? []) {
      const kg = kgOf(it.quantity, it.unit);
      if (kg !== null) a.kg += kg;
      const pname = (it.product_name ?? "").trim() || "Unnamed product";
      const p = products.get(pname) ?? { kg: 0, revenue: 0, lines: 0 };
      p.kg += kg ?? 0;
      p.revenue += toNum(it.total);
      p.lines += 1;
      products.set(pname, p);
    }
    if (o.beat_id) {
      const bt = a.beats.get(o.beat_id) ?? { cur: 0, base: 0 };
      bt.cur += 1;
      a.beats.set(o.beat_id, bt);
    }
    if (o.retailer_id) {
      const r = retailers.get(o.retailer_id) ?? { name: o.retailer_name || "Retailer", orders: 0, revenue: 0, uid: o.user_id };
      r.orders += 1;
      r.revenue += amt;
      retailers.set(o.retailer_id, r);
    }
  }
  for (const o of base) {
    const a = get(o.user_id);
    a.baseOrders += 1;
    a.baseRevenue += toNum(o.total_amount);
    for (const it of o.order_items ?? []) {
      const kg = kgOf(it.quantity, it.unit);
      if (kg !== null) a.baseKg += kg;
    }
    if (o.beat_id) {
      const bt = a.beats.get(o.beat_id) ?? { cur: 0, base: 0 };
      bt.base += 1;
      a.beats.set(o.beat_id, bt);
    }
  }

  // New shops: retailers whose first confirmed order (that this user can
  // see) falls inside the period.
  const firstSeen = new Map<string, { date: string; uid: string }>();
  for (const o of orders) {
    if (!o.retailer_id) continue;
    const f = firstSeen.get(o.retailer_id);
    if (!f || o.order_date < f.date) firstSeen.set(o.retailer_id, { date: o.order_date, uid: o.user_id });
  }
  const candidates = [...firstSeen.entries()].filter(([, f]) => f.date >= period.from).map(([rid]) => rid);
  const olderBuyers = new Set<string>();
  for (const group of chunks(candidates)) {
    const rows = await fetchAll<any>(null, () =>
      supabase.from("orders").select("retailer_id").eq("status", "confirmed").lt("order_date", period.baseFrom).in("retailer_id", group)
    );
    rows.forEach((r) => olderBuyers.add(r.retailer_id));
  }
  const newShopIds = new Set(candidates.filter((rid) => !olderBuyers.has(rid)));
  for (const rid of newShopIds) {
    const owner = firstSeen.get(rid)!.uid;
    const a = get(owner);
    a.newShops += 1;
    const n = cur.filter((o) => o.retailer_id === rid).length;
    a.newShopOrders += n;
    if (n > 1) a.newShopReorders += 1;
  }

  // Repeat business: shops that ordered exactly once in the baseline window.
  const baseCountByShop = new Map<string, { n: number; uid: string }>();
  for (const o of base) {
    if (!o.retailer_id) continue;
    const e = baseCountByShop.get(o.retailer_id) ?? { n: 0, uid: o.user_id };
    e.n += 1;
    baseCountByShop.set(o.retailer_id, e);
  }
  const curShops = new Set(cur.map((o) => o.retailer_id).filter(Boolean) as string[]);
  for (const [rid, e] of baseCountByShop) {
    if (e.n !== 1) continue;
    const a = get(e.uid);
    a.onceInBase += 1;
    if (curShops.has(rid)) a.cameBack += 1;
  }

  for (const v of visits) {
    const a = get(v.user_id);
    const status = String(v.status ?? "").toLowerCase();
    if (status === "productive" || status === "unproductive" || v.check_in_time) a.visits += 1;
    if (status === "productive") a.productive += 1;
  }

  for (const r of attendance) {
    const a = get(r.user_id);
    if (r.check_in_time || /present|late|half/i.test(r.status ?? "")) a.daysPresent += 1;
    a.hours += toNum(r.total_hours);
    const ci = istMinutes(r.check_in_time);
    const co = istMinutes(r.check_out_time);
    if (ci !== null) a.checkIns.push(ci);
    if (co !== null) a.checkOuts.push(co);
  }

  // Gamification: period points per action, and baseline total for the KPI.
  const actionIds = [...new Set(points.map((p: any) => p.action_id).filter(Boolean))] as string[];
  const actionName = new Map<string, string>();
  for (const group of chunks(actionIds)) {
    const { data } = await supabase.from("gamification_actions").select("id, action_name").in("id", group);
    (data ?? []).forEach((r: any) => actionName.set(r.id, r.action_name));
  }
  let basePoints = 0;
  for (const p of points) {
    const day = iso(new Date(new Date(String(p.earned_at)).getTime() + 5.5 * 3600 * 1000));
    if (day < period.from) {
      basePoints += toNum(p.points);
      continue;
    }
    const a = get(p.user_id);
    a.points += toNum(p.points);
    const name = actionName.get(p.action_id) ?? "Other";
    const e = a.pointsByAction.get(name) ?? { awards: 0, points: 0 };
    e.awards += 1;
    e.points += toNum(p.points);
    a.pointsByAction.set(name, e);
  }

  for (const o of debtOrders) {
    const a = get(o.user_id);
    const unc = uncollectedOf(o);
    if (unc > 0) {
      a.debt60 += unc;
      a.debt60Orders += 1;
    }
  }

  await backfillNames(supabase, resolved.nameById, agg.keys());
  const nameOf = (uid: string) => resolved.nameById.get(uid) ?? "Unknown";
  const people = [...agg.entries()].map(([uid, a]) => ({ uid, name: nameOf(uid), a }));
  const isGroup = resolved.effectiveScope !== "self";

  // --- Totals ---------------------------------------------------------------
  const sum = (f: (a: Agg) => number) => people.reduce((s, p) => s + f(p.a), 0);
  const T = {
    orders: sum((a) => a.orders),
    revenue: sum((a) => a.revenue),
    kg: sum((a) => a.kg),
    baseOrders: sum((a) => a.baseOrders) / B,
    baseRevenue: sum((a) => a.baseRevenue) / B,
    baseKg: sum((a) => a.baseKg) / B,
    newShops: sum((a) => a.newShops),
    visits: sum((a) => a.visits),
    productive: sum((a) => a.productive),
    uncollected: sum((a) => a.uncollected),
    billed: sum((a) => a.billed),
    points: sum((a) => a.points),
    basePoints: basePoints / B,
    onceInBase: sum((a) => a.onceInBase),
    cameBack: sum((a) => a.cameBack),
  };
  const periodDays = Math.round((d(period.to).getTime() - d(period.from).getTime()) / 86400000) + 1;
  const goodAttendance = Math.max(1, Math.ceil(periodDays * 0.85));
  const repsWithGoodAttendance = people.filter((p) => p.a.daysPresent >= goodAttendance).length;
  const activeReps = people.filter((p) => p.a.daysPresent > 0 || p.a.orders > 0).length;

  const vsAvg = (curV: number, baseV: number, fmt: (n: number) => string): { note: string; tone: Tone } => {
    const p = pctChange(curV, baseV);
    if (p === null) return { note: "no baseline yet", tone: "muted" };
    return { note: `${signedPct(p)} · avg ${fmt(baseV)}`, tone: p >= 0 ? "good" : "bad" };
  };

  const kgNote = vsAvg(T.kg, T.baseKg, (n) => `${num(n, 1)} KG`);
  const revNote = vsAvg(T.revenue, T.baseRevenue, inrShort);
  const ordNote = vsAvg(T.orders, T.baseOrders, (n) => num(n, n % 1 ? 1 : 0));
  const ptsNote = vsAvg(T.points, T.basePoints, (n) => num(n, 1));
  const uncPct = T.billed ? (T.uncollected / T.billed) * 100 : 0;
  const strike = T.visits ? (T.productive / T.visits) * 100 : 0;

  const kpis: ReportKpi[] = [
    { value: `${num(T.kg, 1)} KG`, label: "Volume", ...kgNote },
    { value: inrShort(T.revenue), label: "Revenue", ...revNote },
    { value: num(T.orders), label: "Orders", ...ordNote },
    { value: num(T.newShops), label: "New shops", note: "first order ever in this period", tone: "muted" },
    { value: num(T.points), label: "Gamification points", ...ptsNote },
    {
      value: num(T.visits),
      label: "Visits logged",
      note: T.visits ? `${num(T.productive)} productive (${Math.round(strike)}%)` : "no visits logged",
      tone: "muted",
    },
    {
      value: inrShort(T.uncollected),
      label: "Not yet collected",
      note: T.billed ? `${Math.round(uncPct)}% of this period's billing` : "no billing this period",
      tone: uncPct >= 40 ? "bad" : uncPct >= 15 ? "warn" : "good",
    },
    isGroup
      ? {
        value: num(repsWithGoodAttendance),
        label: `Reps at ${goodAttendance}+ attendance days`,
        note: `of ${activeReps} active, ${periodDays} possible`,
        tone: "warn",
      }
      : {
        value: `${num(people[0]?.a.daysPresent ?? 0)} / ${periodDays}`,
        label: "Days present",
        note: `${num(people[0]?.a.hours ?? 0, 1)} market hours`,
        tone: "warn",
      },
  ];

  // --- Callouts (rule-based, from the numbers above) -------------------------
  const good: string[] = [];
  const bad: string[] = [];
  const pRev = pctChange(T.revenue, T.baseRevenue);
  const pOrd = pctChange(T.orders, T.baseOrders);
  const pKg = pctChange(T.kg, T.baseKg);
  const pPts = pctChange(T.points, T.basePoints);
  const up = [["revenue", pRev], ["orders", pOrd], ["volume", pKg]].filter(([, p]) => p !== null && (p as number) >= 5) as [string, number][];
  const down = [["revenue", pRev], ["orders", pOrd], ["volume", pKg]].filter(([, p]) => p !== null && (p as number) <= -5) as [string, number][];
  if (up.length) {
    good.push(`**Sales are up against the baseline** — ${up.map(([k, p]) => `${k} ${signedPct(p)}`).join(", ")}.`);
  }
  if (T.newShops > 0) {
    const top = people.filter((p) => p.a.newShops > 0).sort((x, y) => y.a.newShops - x.a.newShops);
    good.push(
      `**${num(T.newShops)} new shop${T.newShops === 1 ? "" : "s"}** placed their first order this period` +
        (isGroup && top.length ? ` — led by ${top.slice(0, 2).map((p) => `${p.name} (${p.a.newShops})`).join(" and ")}.` : "."),
    );
  }
  if (pPts !== null && pPts >= 10) {
    good.push(`**Gamification points are up ${signedPct(pPts)}** against the baseline (${num(T.points)} vs ${num(T.basePoints, 1)}).`);
  }
  if (T.visits >= 10 && strike >= 60) good.push(`**Strike rate is strong at ${Math.round(strike)}%** — ${num(T.productive)} of ${num(T.visits)} visits converted.`);
  if (down.length) {
    bad.push(`**Headline sales measures are down against the baseline** — ${down.map(([k, p]) => `${k} ${signedPct(p)}`).join(", ")}.`);
  }
  if (T.billed && uncPct >= 30) {
    const worst = people.filter((p) => p.a.billed > 0).sort((x, y) => y.a.uncollected - x.a.uncollected).slice(0, 2);
    bad.push(
      `**Collection needs attention.** ${Math.round(uncPct)}% of this period's billing (${inrShort(T.uncollected)} of ${inrShort(T.billed)}) is not yet collected` +
        (isGroup && worst.length ? ` — the largest open balances are ${worst.map((p) => `${p.name} (${inrShort(p.a.uncollected)})`).join(" and ")}.` : "."),
    );
  }
  if (T.onceInBase >= 10) {
    const lost = T.onceInBase - T.cameBack;
    const lp = (lost / T.onceInBase) * 100;
    if (lp >= 60) bad.push(`**${num(lost)} of ${num(T.onceInBase)} one-time shops (${Math.round(lp)}%)** from the baseline window did not order again this period.`);
  }
  if (T.visits >= 10 && strike < 35) bad.push(`**Strike rate is low at ${Math.round(strike)}%** — only ${num(T.productive)} of ${num(T.visits)} visits produced an order.`);
  if (pPts !== null && pRev !== null && pPts >= 10 && pRev < 0) {
    bad.push(`Points are up ${signedPct(pPts)} while revenue is ${signedPct(pRev)} — points are being earned faster than the business is growing.`);
  }
  const callouts: ReportCallout[] = [];
  if (good.length) callouts.push({ tone: "good", title: "What this period says", lines: good });
  if (bad.length) callouts.push({ tone: "bad", title: "Read carefully", lines: bad });
  if (!good.length && !bad.length) {
    callouts.push({
      tone: "warn",
      title: "What this period says",
      lines: [T.orders ? "Performance is broadly in line with the baseline — no measure moved by 5% or more." : "No confirmed orders were recorded in this period."],
    });
  }

  // --- Sections -------------------------------------------------------------
  const sections: ReportSection[] = [];
  const nameCell = (n: string): ReportCell => ({ t: n, bold: true });

  // 1. Volume & revenue by salesperson
  {
    const rows = people
      .filter((p) => p.a.orders || p.a.baseOrders || p.a.visits)
      .sort((x, y) => y.a.revenue - x.a.revenue);
    const maxKg = Math.max(1, ...rows.map((p) => Math.max(p.a.kg, p.a.baseKg / B)));
    const maxRev = Math.max(1, ...rows.map((p) => Math.max(p.a.revenue, p.a.baseRevenue / B)));
    if (rows.length) {
      sections.push({
        title: isGroup ? "Volume & Revenue by Salesperson" : "Volume & Revenue",
        intro: `KG and confirmed order value, this period vs the baseline (${period.baselineLabel}). Sorted by revenue.`,
        tables: [{
          columns: [
            { label: "Salesperson", w: 1.5 },
            { label: "Orders", align: "right", w: 0.6 },
            { label: "KG", align: "right", w: 1.3 },
            { label: "Δ", align: "right", w: 0.6 },
            { label: "Revenue", align: "right", w: 1.5 },
            { label: "Δ", align: "right", w: 0.6 },
            { label: "Productive visits", align: "right", w: 0.8 },
          ],
          rows: rows.map((p) => {
            const bk = p.a.baseKg / B;
            const br = p.a.baseRevenue / B;
            return [
              nameCell(p.name),
              { t: num(p.a.orders) },
              { t: "", sub: bk ? `${num(p.a.kg, 1)} vs ${num(bk, 1)}` : `${num(p.a.kg, 1)} · new`, bar: p.a.kg / maxKg, bar2: bk / maxKg, tone: (p.a.kg >= bk ? "good" : "bad") },
              deltaCell(p.a.kg, bk),
              { t: "", sub: br ? `${inr(p.a.revenue)} vs ${inr(br)}` : `${inr(p.a.revenue)} · new`, bar: p.a.revenue / maxRev, bar2: br / maxRev, tone: (p.a.revenue >= br ? "good" : "bad") },
              deltaCell(p.a.revenue, br),
              { t: num(p.a.productive) },
            ];
          }),
        }],
      });
    }
  }

  // 2. New shops
  {
    const rows = people.filter((p) => p.a.newShops > 0).sort((x, y) => y.a.newShops - x.a.newShops);
    if (rows.length) {
      const max = Math.max(...rows.map((p) => p.a.newShops));
      const top2 = rows.slice(0, 2);
      const share = T.newShops ? (top2.reduce((s, p) => s + p.a.newShops, 0) / T.newShops) * 100 : 0;
      const section: ReportSection = {
        title: "New Shops Added",
        intro: `${num(T.newShops)} new shop${T.newShops === 1 ? "" : "s"} — each one's very first confirmed order fell inside this period.`,
        tables: [{
          columns: [
            { label: "Salesperson", w: 2 },
            { label: "New shops", align: "right", w: 1 },
            { label: "Orders from new shops", align: "right", w: 1.5 },
          ],
          rows: rows.map((p) => [
            nameCell(p.name),
            { t: num(p.a.newShops), bar: p.a.newShops / max },
            { t: num(p.a.newShopOrders), sub: p.a.newShopReorders ? `(${p.a.newShopReorders} reordered)` : undefined },
          ]),
        }],
      };
      if (isGroup && rows.length >= 4 && share >= 35) {
        const coll = top2.map((p) => `${p.name} ${p.a.billed ? Math.round(100 - (p.a.uncollected / p.a.billed) * 100) : 0}%`).join(", ");
        section.callout = {
          tone: "warn",
          title: "Read carefully",
          lines: [
            `${top2.map((p) => `${p.name} (${p.a.newShops})`).join(" and ")} alone account for **${Math.round(share)}% of all new shops** — collected share of their own billing: ${coll}.`,
          ],
        };
      }
      sections.push(section);
    }
  }

  // 3. Gamification
  {
    const rows = people.filter((p) => p.a.points > 0).sort((x, y) => y.a.points - x.a.points);
    if (rows.length) {
      const max = Math.max(...rows.map((p) => p.a.points));
      const byAction = new Map<string, { awards: number; points: number; earners: number }>();
      rows.forEach((p) =>
        p.a.pointsByAction.forEach((v, k) => {
          const e = byAction.get(k) ?? { awards: 0, points: 0, earners: 0 };
          e.awards += v.awards;
          e.points += v.points;
          e.earners += 1;
          byAction.set(k, e);
        })
      );
      const econ = [...byAction.entries()].sort((a, b) => b[1].points - a[1].points);
      const totalAwards = econ.reduce((s, [, v]) => s + v.awards, 0);
      const section: ReportSection = {
        title: "Gamification — Points by Salesperson and Game",
        intro: `All points earned in the period. ${num(T.points)} total` +
          (T.basePoints ? ` (${signedPct(pctChange(T.points, T.basePoints)!)} vs the baseline average of ${num(T.basePoints, 1)})` : "") +
          `, from ${num(totalAwards)} awards.`,
        tables: [
          {
            columns: [
              { label: "Salesperson", w: 1.4 },
              { label: "By game (awards × pts)", w: 2.2 },
              { label: "Total", align: "right", w: 0.9 },
            ],
            rows: rows.map((p) => [
              nameCell(p.name),
              { t: [...p.a.pointsByAction.entries()].sort((a, b) => b[1].points - a[1].points).map(([k, v]) => `${k} ${v.awards}×`).join(", "), tone: "muted" },
              { t: num(p.a.points), bar: p.a.points / max },
            ]),
          },
          {
            heading: "Award Economics",
            intro: `Where the ${num(T.points)} points came from, by game.`,
            columns: [
              { label: "Game", w: 1.6 },
              { label: "Awards", align: "right" },
              { label: "Points", align: "right" },
              { label: "Share of points", align: "right", w: 1.2 },
              { label: "Earners", align: "right" },
              { label: "Points / award", align: "right", w: 1.1 },
            ],
            rows: econ.map(([k, v]) => [
              nameCell(k),
              { t: num(v.awards) },
              { t: num(v.points) },
              { t: `${T.points ? Math.round((v.points / T.points) * 100) : 0}%` },
              { t: num(v.earners) },
              { t: num(v.awards ? v.points / v.awards : 0, 1) },
            ]),
          },
        ],
      };
      const topGame = econ[0];
      if (econ.length > 1 && topGame && T.points && topGame[1].points / T.points >= 0.75) {
        section.callout = {
          tone: "warn",
          title: "Read carefully",
          lines: [`**${Math.round((topGame[1].points / T.points) * 100)}% of all points come from ${topGame[0]}** (${num(topGame[1].awards)} awards, ${num(topGame[1].points)} pts) — the other games carry little weight in what reps actually earn.`],
        };
      }
      sections.push(section);
    }
  }

  // 4. Repeat business
  {
    const rows = people.filter((p) => p.a.onceInBase > 0).sort((x, y) => (y.a.onceInBase - y.a.cameBack) - (x.a.onceInBase - x.a.cameBack));
    if (rows.length) {
      const lost = T.onceInBase - T.cameBack;
      const lp = T.onceInBase ? Math.round((lost / T.onceInBase) * 100) : 0;
      sections.push({
        title: "Repeat Business — Where the Book Leaks",
        intro: "Shops that ordered exactly once in the baseline window — did they order again this period?",
        tables: [{
          columns: [
            { label: "Salesperson", w: 1.6 },
            { label: "Ordered once in baseline", align: "right", w: 1.3 },
            { label: "Came back this period", align: "right", w: 1.2 },
            { label: "Never came back", align: "right", w: 1.1 },
          ],
          rows: rows.map((p) => {
            const l = p.a.onceInBase - p.a.cameBack;
            return [
              nameCell(p.name),
              { t: num(p.a.onceInBase) },
              { t: num(p.a.cameBack) },
              { t: num(l), sub: `(${Math.round((l / p.a.onceInBase) * 100)}%)` },
            ];
          }),
        }],
        callout: T.onceInBase >= 5
          ? {
            tone: lp >= 60 ? "bad" : "warn",
            title: "The leak, in one line",
            lines: [`**${num(lost)} of ${num(T.onceInBase)} shops (${lp}%) that ordered exactly once in the baseline window did not order again this period.**`],
          }
          : undefined,
      });
    }
  }

  // 5. Beat growth
  {
    const rows = people
      .map((p) => {
        let worked = 0, growing = 0, shrinking = 0, fresh = 0;
        p.a.beats.forEach((b) => {
          if (b.cur > 0) worked += 1;
          const bAvg = b.base / B;
          if (b.cur > 0 && b.base === 0) fresh += 1;
          else if (b.cur > bAvg) growing += 1;
          else if (b.cur < bAvg) shrinking += 1;
        });
        return { p, worked, growing, shrinking, fresh };
      })
      .filter((r) => r.worked > 0)
      .sort((x, y) => y.p.a.orders - x.p.a.orders);
    if (rows.length) {
      sections.push({
        title: isGroup ? "Beat Growth by Salesperson" : "Beat Growth",
        intro: "Orders per beat, this period vs the baseline average. Sorted by orders.",
        tables: [{
          columns: [
            { label: "Salesperson", w: 1.6 },
            { label: "Beats worked", align: "right" },
            { label: "Growing", align: "right" },
            { label: "Shrinking", align: "right" },
            { label: "New beats", align: "right" },
            { label: "Orders", align: "right" },
          ],
          rows: rows.map((r) => [
            nameCell(r.p.name),
            { t: num(r.worked) },
            { t: num(r.growing), tone: "good" },
            { t: num(r.shrinking), tone: "bad" },
            { t: num(r.fresh) },
            { t: num(r.p.a.orders) },
          ]),
        }],
      });
    }
  }

  // 6. Strike rate and basket size
  {
    const rows = people.filter((p) => p.a.visits > 0 || p.a.orders > 0).sort((x, y) => y.a.visits - x.a.visits);
    if (rows.length) {
      sections.push({
        title: "Strike Rate and Basket Size",
        intro: "How much of each visit converts, and what each order is worth. Basket size = revenue ÷ orders.",
        tables: [{
          columns: [
            { label: "Salesperson", w: 1.6 },
            { label: "Visits", align: "right" },
            { label: "Productive", align: "right" },
            { label: "Strike rate", align: "right" },
            { label: "₹ / order", align: "right" },
          ],
          rows: rows.map((p) => {
            const sr = p.a.visits ? (p.a.productive / p.a.visits) * 100 : 0;
            return [
              nameCell(p.name),
              { t: num(p.a.visits) },
              { t: num(p.a.productive) },
              p.a.visits ? { t: `${Math.round(sr)}%`, pill: true, tone: pctTone(sr, true) } : { t: "—", tone: "muted" },
              { t: p.a.orders ? inr(p.a.revenue / p.a.orders) : "—" },
            ];
          }),
        }],
      });
    }
  }

  // 7. Credit & collection
  {
    const rows = people.filter((p) => p.a.billed > 0).sort((x, y) => y.a.billed - x.a.billed);
    const debtRows = people.filter((p) => p.a.debt60 > 0).sort((x, y) => y.a.debt60 - x.a.debt60).slice(0, 10);
    if (rows.length || debtRows.length) {
      const tables: ReportTable[] = [];
      if (rows.length) {
        tables.push({
          columns: [
            { label: "Salesperson", w: 1.6 },
            { label: "Billed", align: "right" },
            { label: "Not collected", align: "right" },
            { label: "% uncollected", align: "right" },
            { label: "Orders unpaid", align: "right" },
          ],
          rows: rows.map((p) => {
            const pc = (p.a.uncollected / p.a.billed) * 100;
            return [
              nameCell(p.name),
              { t: inr(p.a.billed) },
              { t: inr(p.a.uncollected) },
              { t: `${pc > 0 && pc < 1 ? pc.toFixed(1) : Math.round(pc)}%`, pill: true, tone: pctTone(pc, false) },
              { t: num(p.a.unpaidOrders) },
            ];
          }),
        });
      }
      if (debtRows.length) {
        const max = Math.max(...debtRows.map((p) => p.a.debt60));
        tables.push({
          heading: "Debt over 60 days old",
          intro: `Point-in-time as of today (${format(d(today), "d MMM")}) — orders dated on or before ${format(d(debtCutoff), "d MMM")}, still pending or partially paid. Top ${debtRows.length} by amount.`,
          columns: [
            { label: "Salesperson", w: 2 },
            { label: "Debt > 60 days", align: "right", w: 1.4 },
            { label: "Orders", align: "right", w: 0.8 },
          ],
          rows: debtRows.map((p) => [
            nameCell(p.name),
            { t: inr(p.a.debt60), bar: p.a.debt60 / max, tone: "bad" },
            { t: num(p.a.debt60Orders) },
          ]),
        });
      }
      sections.push({
        title: "Credit, Settlement & Pending Collection",
        intro: "This period's own billing only, by payment status.",
        tables,
      });
    }
  }

  // 8. Top retailers and products
  {
    const topRetailers = [...retailers.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 15);
    const topProducts = [...products.entries()].sort((a, b) => b[1].revenue - a[1].revenue).slice(0, 15);
    const tables: ReportTable[] = [];
    if (topRetailers.length) {
      const max = topRetailers[0].revenue || 1;
      tables.push({
        heading: "Top retailers",
        columns: [
          { label: "Retailer", w: 2 },
          ...(isGroup ? [{ label: "Salesperson", w: 1.4 }] : []),
          { label: "Orders", align: "right" as const, w: 0.7 },
          { label: "Revenue", align: "right" as const, w: 1.2 },
        ],
        rows: topRetailers.map((r) => [
          nameCell(r.name),
          ...(isGroup ? [{ t: nameOf(r.uid), tone: "muted" as Tone }] : []),
          { t: num(r.orders) },
          { t: inr(r.revenue), bar: r.revenue / max },
        ]),
      });
    }
    if (topProducts.length) {
      const max = topProducts[0][1].revenue || 1;
      tables.push({
        heading: "Top products",
        columns: [
          { label: "Product", w: 2.4 },
          { label: "Order lines", align: "right", w: 0.8 },
          { label: "KG", align: "right", w: 0.8 },
          { label: "Revenue", align: "right", w: 1.2 },
        ],
        rows: topProducts.map(([n, p]) => [
          nameCell(n),
          { t: num(p.lines) },
          { t: p.kg ? num(p.kg, 1) : "—" },
          { t: inr(p.revenue), bar: p.revenue / max },
        ]),
      });
    }
    if (tables.length) {
      sections.push({ title: "Top Retailers and Products", intro: "Ranked by confirmed order value this period.", tables });
    }
  }

  // 9. Attendance
  {
    const rows = people.filter((p) => p.a.daysPresent > 0).sort((x, y) => y.a.daysPresent - x.a.daysPresent || y.a.hours - x.a.hours);
    if (rows.length) {
      sections.push({
        title: "Attendance",
        intro: `Per salesperson, this period. Market hours = check-out minus check-in. Times in IST.`,
        tables: [{
          columns: [
            { label: "Salesperson", w: 1.6 },
            { label: "Days present", align: "right" },
            { label: "Total market hours", align: "right", w: 1.2 },
            { label: "Avg check-in", align: "right" },
            { label: "Avg check-out", align: "right" },
          ],
          rows: rows.map((p) => [
            nameCell(p.name),
            { t: `${p.a.daysPresent} / ${periodDays}` },
            { t: num(p.a.hours, 1) },
            { t: p.a.checkIns.length ? clock(avg(p.a.checkIns)) : "—" },
            { t: p.a.checkOuts.length ? clock(avg(p.a.checkOuts)) : "—" },
          ]),
        }],
      });
    }
  }

  // --- Header ---------------------------------------------------------------
  const kindWord = period.kind === "day" ? "Daily" : period.kind === "week" ? "Weekly" : "Monthly";
  const titleWhen = period.kind === "month"
    ? format(d(period.from), "MMMM yyyy")
    : period.kind === "week"
    ? `Week of ${format(d(period.from), "d MMM yyyy")}`
    : format(d(period.from), "d MMM yyyy");
  const scopeLabel = resolved.effectiveScope === "all"
    ? "All salespeople"
    : resolved.effectiveScope === "team"
    ? (people.length > 1 ? `${selfName}'s team (${people.length} people)` : selfName)
    : selfName;
  const baselineWord = period.kind === "month" ? "3-month" : period.kind === "week" ? "4-week" : "7-day";
  const subtitle = isGroup && people.length > 1
    ? `Every salesperson against their own trailing ${baselineWord} average.`
    : `${selfName} against your own trailing ${baselineWord} average.`;

  const report: SalesReport = {
    kind: "sales_report",
    version: 1,
    company,
    title: `${kindWord} Sales Review — ${titleWhen}`,
    subtitle: period.inProgress ? `${subtitle} This period is still in progress, so figures are to date.` : subtitle,
    scopeLabel,
    sourceLine: "Source: live app data (your permitted view) · confirmed orders only",
    periodLine: `Period: ${period.label}`,
    baselineLine: `Baseline: ${period.baselineLabel}`,
    generatedAt: new Date().toISOString(),
    fileName: `${kindWord}-Sales-Review-${period.from}${period.to !== period.from ? `-to-${period.to}` : ""}.pdf`,
    kpis,
    callouts,
    sections,
  };

  // --- Chat summary ---------------------------------------------------------
  const note = resolved.note && !(args.scopeWasDefaulted && /no subordinates/.test(resolved.note))
    ? `${resolved.note.trim()}\n\n`
    : "";
  const summary = [
    `${note}Here's your **${report.title}** for ${scopeLabel} (${period.label}). Tap **Download PDF** below for the full report.`,
    "",
    `- **Revenue:** ${inr(T.revenue)} (${revNote.note})`,
    `- **Orders:** ${num(T.orders)} · **Volume:** ${num(T.kg, 1)} KG`,
    `- **New shops:** ${num(T.newShops)} · **Not yet collected:** ${inr(T.uncollected)}`,
  ].join("\n");

  return { report, summary };
}

/** Assistant message body: markdown summary + the fenced report JSON. */
export function reportMessage(built: BuiltReport): string {
  return `${built.summary}\n\n\`\`\`${REPORT_FENCE}\n${JSON.stringify(built.report)}\n\`\`\``;
}

/** Replaces embedded report JSON with a one-line marker, so earlier reports
 * in a conversation don't flood the LLM's context window. */
export function stripReportBlocks(content: string): string {
  return content.replace(
    new RegExp("```" + REPORT_FENCE + "\\n[\\s\\S]*?\\n```", "g"),
    "[A sales report PDF was generated and offered for download here.]",
  );
}

