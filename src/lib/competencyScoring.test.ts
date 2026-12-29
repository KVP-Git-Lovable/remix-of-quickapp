import { describe, it, expect } from "vitest";
import {
  overallScore, resolveCode, scoreAttendance, scoreCollection, scoreOrderConversion, scoreVisitDiscipline,
  workingDaysInMonth, EXECUTIVE_SCORERS, type ExecutiveContext, type VisitRow,
} from "../../supabase/functions/calculate-competency-scores/scoring";
import { analyzeBreakdown } from "./competencyBreakdown";

const visit = (id: string, status: string, extra: Partial<VisitRow> = {}): VisitRow => ({
  id, retailer_id: `r-${id}`, status, planned_date: "2026-10-05",
  check_in_time: status === "cancelled" || status === "planned" ? null : "2026-10-05T05:00:00Z",
  check_out_time: null, check_in_photo_url: null, ...extra,
});

const empty: ExecutiveContext = {
  visits: [], baselineVisits: [], orders: [], baselineOrders: [], attendance: [],
  beatPlans: [], retailers: [], workingDays: 27,
};

describe("competency scoring", () => {
  it("scores every live template code (no 'unknown code' placeholders)", () => {
    for (const code of ["visit_discipline", "order_conversion", "productivity", "coverage", "attendance", "collection_efficiency"]) {
      expect(EXECUTIVE_SCORERS[resolveCode(code)]).toBeTypeOf("function");
    }
    expect(resolveCode("FSE_DISCIPLINE")).toBe("visit_discipline");
  });

  it("visit discipline: 3 of 4 planned completed, all checked out with photo and 10-minute visits", () => {
    const done = { check_out_time: "2026-10-05T05:10:00Z", check_in_photo_url: "x" };
    const r = scoreVisitDiscipline({
      ...empty,
      visits: [visit("a", "productive", done), visit("b", "productive", done), visit("c", "unproductive", done), visit("d", "cancelled")],
    });
    // 0.75*50 + 20 + 15 + 15 = 87.5 of 100
    expect(r.score).toBe(87.5);
  });

  it("order conversion with no earlier history counts as on par", () => {
    const r = scoreOrderConversion({
      ...empty,
      visits: [visit("a", "productive"), visit("b", "unproductive")],
      orders: [{ id: "o1", visit_id: "a", total_amount: 1000, status: "confirmed" }],
    });
    // conversion 0.5*60=30, vs history 0.8*25=20, order value 0.8*15=12 → 62
    expect(r.score).toBe(62);
  });

  it("cancelled orders are ignored", () => {
    const r = scoreCollection({ ...empty, orders: [{ id: "o", total_amount: 500, status: "cancelled" }] });
    expect(r.score).toBeNull();
  });

  it("collection: parts without data are left out instead of counted as 0 or 50", () => {
    const r = scoreCollection({ ...empty, orders: [{ id: "o", total_amount: 500, status: "confirmed", is_credit_order: false }] });
    expect(r.components.find((c) => c.key === "credit_collected")?.applicable).toBe(false);
    expect(r.score).toBe(100);
  });

  it("attendance: on-time means started by 09:30 India time", () => {
    const r = scoreAttendance({
      ...empty, workingDays: 2,
      attendance: [
        { date: "2026-10-05", check_in_time: "2026-10-05T03:55:00Z", check_out_time: "2026-10-05T12:00:00Z" }, // 09:25 IST
        { date: "2026-10-06", check_in_time: "2026-10-06T04:30:00Z", check_out_time: null }, // 10:00 IST
      ],
    });
    expect(r.metrics.on_time_days).toBe(1);
    // presence 60 + on-time 12.5 + closed 7.5 = 80
    expect(r.score).toBe(80);
  });

  it("October 2026 has 27 working days (Mon–Sat)", () => {
    expect(workingDaysInMonth("2026-10-01")).toBe(27);
  });

  it("overall score is weighted over competencies that have a score", () => {
    expect(overallScore([{ score: 80, weight: 20 }, { score: 60, weight: 20 }, { score: null, weight: 15 }])).toBe(70);
    expect(overallScore([{ score: null, weight: 20 }])).toBeNull();
  });

  it("detail page names the part losing the most points first", () => {
    const r = scoreVisitDiscipline({ ...empty, visits: [visit("a", "productive"), visit("b", "cancelled")] });
    const a = analyzeBreakdown({ components: r.components });
    expect(a.losingMost[0].key).toBe("plan_completion");
  });
});
