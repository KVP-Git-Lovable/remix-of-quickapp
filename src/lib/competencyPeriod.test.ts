import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { canCalculateMonth, completedMonthKeys, isCalculationDay, previousMonthKey } from "./competencyPeriod";

// India time is UTC+5:30.
const ist = (iso: string) => new Date(`${iso}+05:30`);

describe("competency scoring period", () => {
  it("allows calculating only on the 1st, for the month that just ended", () => {
    expect(canCalculateMonth("2026-10-01", ist("2026-11-01T09:00:00"))).toBe(true);
    expect(canCalculateMonth("2026-10-01", ist("2026-11-02T09:00:00"))).toBe(false);
    expect(canCalculateMonth("2026-11-01", ist("2026-11-01T09:00:00"))).toBe(false);
    expect(canCalculateMonth("2026-09-01", ist("2026-11-01T09:00:00"))).toBe(false);
  });

  it("uses India time for the 1st", () => {
    // 31 Oct 19:00 UTC is already 1 Nov 00:30 in India.
    expect(isCalculationDay(new Date("2026-10-31T19:00:00Z"))).toBe(true);
    expect(previousMonthKey(new Date("2026-10-31T19:00:00Z"))).toBe("2026-10-01");
  });

  it("never offers the running month; the just-ended month appears from the 1st", () => {
    expect(completedMonthKeys(ist("2026-10-31T23:00:00"), 2)).toEqual(["2026-09-01", "2026-08-01"]);
    expect(completedMonthKeys(ist("2026-11-01T00:10:00"), 2)).toEqual(["2026-10-01", "2026-09-01"]);
  });

  it("handles the January rollover", () => {
    expect(previousMonthKey(ist("2027-01-01T10:00:00"))).toBe("2026-12-01");
  });

  it("server copy of the period rules is identical", () => {
    const a = readFileSync(resolve(__dirname, "competencyPeriod.ts"), "utf8");
    const b = readFileSync(resolve(__dirname, "../../supabase/functions/calculate-competency-scores/period.ts"), "utf8");
    expect(b).toBe(a);
  });
});
