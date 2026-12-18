import {
  buildSalesReport,
  isReportRequest,
  kgOf,
  reportMessage,
  reportPresetFor,
  resolveReportPeriod,
  stripReportBlocks,
  uncollectedOf,
} from "./services/salesReport.ts";

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

Deno.test("detects report and pdf requests", () => {
  for (const m of [
    "can you generate me last month sales report in the form of pdf",
    "weekly sales review for my team",
    "send my sales report",
    "export this as PDF",
  ]) assert(isReportRequest(m), `should match: ${m}`);
  for (const m of ["what is my leave balance?", "show pending collections", "total sales yesterday"]) {
    assert(!isReportRequest(m), `should not match: ${m}`);
  }
});

Deno.test("report period defaults and baselines", () => {
  assert(reportPresetFor("sales report", null) === "last_month", "default is last month");
  assert(reportPresetFor("weekly sales review", null) === "last_week", "weekly is last week");
  const now = new Date("2026-12-17T10:00:00Z");
  const m = resolveReportPeriod("last_month", now);
  assert(m.from === "2026-11-01" && m.to === "2026-11-30", `month ${m.from}..${m.to}`);
  assert(m.baseFrom === "2026-08-01" && m.baseTo === "2026-10-31" && m.baseCount === 3, `month base ${m.baseFrom}..${m.baseTo}`);
  const w = resolveReportPeriod("last_week", now);
  assert(w.baseCount === 4 && w.baseTo < w.from, "week baseline is the 4 weeks before");
});

Deno.test("units and collection helpers", () => {
  assert(kgOf(500, "grams") === 0.5 && kgOf(2, "KG") === 2 && kgOf(3, "PC") === null, "kgOf");
  assert(uncollectedOf({ payment_status: "paid", total_amount: 100 }) === 0, "paid");
  assert(uncollectedOf({ payment_status: "pending", total_amount: 100, credit_pending_amount: 40 }) === 40, "credit pending");
  assert(uncollectedOf({ payment_status: "pending", total_amount: 100, credit_paid_amount: 30 }) === 70, "derived");
});

Deno.test("history strips embedded report JSON", () => {
  const msg = reportMessage({ summary: "Here it is", report: { big: "x".repeat(5000) } as any });
  const stripped = stripReportBlocks(msg);
  assert(stripped.startsWith("Here it is") && !stripped.includes("xxxx"), stripped);
});

// --- Minimal PostgREST-style fake client for an end-to-end build ----------
function fakeClient(tables: Record<string, any[]>, subordinates: any[]) {
  return {
    rpc(name: string) {
      if (name === "get_all_subordinates") return Promise.resolve({ data: subordinates, error: null });
      if (name === "is_system_admin") return Promise.resolve({ data: false, error: null });
      return Promise.resolve({ data: null, error: null });
    },
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      let single = false;
      const b: any = {
        select: () => b,
        order: () => b,
        limit: () => b,
        eq: (c: string, v: any) => ((rows = rows.filter((r) => r[c] === v)), b),
        gte: (c: string, v: any) => ((rows = rows.filter((r) => String(r[c]) >= String(v).slice(0, 10))), b),
        lte: (c: string, v: any) => ((rows = rows.filter((r) => String(r[c]).slice(0, 10) <= String(v).slice(0, 10))), b),
        lt: (c: string, v: any) => ((rows = rows.filter((r) => String(r[c]) < String(v))), b),
        in: (c: string, v: any[]) => ((rows = rows.filter((r) => v.includes(r[c]))), b),
        range: (a: number, z: number) => ((rows = rows.slice(a, z + 1)), b),
        maybeSingle: () => ((single = true), b),
        then: (res: any, rej: any) =>
          Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(res, rej),
      };
      return b;
    },
  } as any;
}

Deno.test("builds a team report from scoped data only", async () => {
  const me = "u-mgr", rep = "u-rep", other = "u-other";
  const order = (id: string, user_id: string, retailer_id: string, order_date: string, total: number, pay = "paid") => ({
    id, user_id, retailer_id, retailer_name: `Shop ${retailer_id}`, beat_id: `b-${user_id}`, order_date, status: "confirmed",
    total_amount: total, payment_status: pay, credit_pending_amount: pay === "paid" ? 0 : total,
    credit_paid_amount: 0, amount_collected: 0,
    order_items: [{ product_name: "Tea 1kg", quantity: 2, unit: "KG", total }],
  });
  const tables = {
    orders: [
      order("o1", rep, "r1", "2026-11-05", 1000),
      order("o2", rep, "r2", "2026-11-12", 500, "pending"),
      order("o3", rep, "r1", "2026-09-10", 900),
      order("o4", rep, "r3", "2026-10-02", 300),
      order("o5", other, "r9", "2026-11-05", 99999), // not in the team: must not appear
    ],
    visits: [
      { user_id: rep, planned_date: "2026-11-05", status: "productive", check_in_time: "2026-11-05T04:00:00Z" },
      { user_id: rep, planned_date: "2026-11-06", status: "unproductive", check_in_time: "2026-11-06T04:00:00Z" },
    ],
    attendance: [
      { user_id: rep, date: "2026-11-05", status: "present", check_in_time: "2026-11-05T04:00:00Z", check_out_time: "2026-11-05T12:00:00Z", total_hours: 8 },
    ],
    gamification_points: [{ user_id: rep, points: 150, action_id: "a1", earned_at: "2026-11-05T06:00:00Z" }],
    gamification_actions: [{ id: "a1", action_name: "Target" }],
    companies: [{ name: "Acme Beverages", header_name: null }],
    profiles: [],
  };
  const subs = [
    { subordinate_user_id: me, level: 0, full_name: "Manager" },
    { subordinate_user_id: rep, level: 1, full_name: "Sunil" },
  ];
  // Freeze "now" so last_month is November 2026.
  const RealDate = Date;
  const fixed = new RealDate("2026-12-17T06:00:00Z").getTime();
  // deno-lint-ignore no-explicit-any
  (globalThis as any).Date = class extends RealDate {
    constructor(...a: any[]) { super(...(a.length ? a : [fixed]) as []); }
    static now() { return fixed; }
  };
  try {
    const { report, summary } = await buildSalesReport({
      supabase: fakeClient(tables, subs),
      userId: me,
      userName: "Manager",
      preset: "last_month",
      scope: "team",
      scopeWasDefaulted: true,
    });
    const json = JSON.stringify(report);
    assert(!json.includes("99999") && !json.includes("99,999"), "out-of-scope order leaked");
    assert(report.company === "Acme Beverages", "company");
    assert(report.title === "Monthly Sales Review — November 2026", report.title);
    assert(report.kpis[1].value === "₹1,500", `revenue ${report.kpis[1].value}`);
    assert(report.kpis[3].value === "1", `new shops ${report.kpis[3].value}`); // r2 is new, r1 is not
    assert(report.sections.some((s) => s.title.startsWith("Volume & Revenue")), "volume section");
    assert(summary.includes("Download PDF"), "summary");
    if (Deno.env.get("WRITE_REPORT_FIXTURE")) Deno.writeTextFileSync(Deno.env.get("WRITE_REPORT_FIXTURE")!, json);
  } finally {
    (globalThis as any).Date = RealDate;
  }
});
