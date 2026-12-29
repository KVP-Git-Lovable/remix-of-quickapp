/**
 * Competency scoring period rules (India time, UTC+5:30).
 *
 * Scores are calculated once a month, on the 1st, for the month that just ended.
 * Only completed months are ever shown or scored.
 *
 * NOTE: supabase/functions/calculate-competency-scores/period.ts is an exact copy of
 * this file — edit here, then re-copy (guarded by competencyPeriod.test.ts).
 */
const IST_OFFSET_MS = 330 * 60 * 1000;

function istParts(now: Date) {
  const d = new Date(now.getTime() + IST_OFFSET_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate() };
}

/** 'YYYY-MM-01' for a (year, zero-based month) pair; months outside 0..11 roll over. */
export function monthKey(year: number, month: number): string {
  const d = new Date(Date.UTC(year, month, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export function currentMonthKey(now: Date = new Date()): string {
  const p = istParts(now);
  return monthKey(p.year, p.month);
}

/** The month that most recently finished (the one scored on the 1st). */
export function previousMonthKey(now: Date = new Date()): string {
  const p = istParts(now);
  return monthKey(p.year, p.month - 1);
}

/** True only on the 1st of a month (India time). */
export function isCalculationDay(now: Date = new Date()): boolean {
  return istParts(now).day === 1;
}

/** A month is complete once the next month has started (India time). */
export function isMonthCompleted(month: string, now: Date = new Date()): boolean {
  return month.slice(0, 7) < currentMonthKey(now).slice(0, 7);
}

/** Calculation is allowed only on the 1st, and only for the month that just ended. */
export function canCalculateMonth(month: string, now: Date = new Date()): boolean {
  return isCalculationDay(now) && month.slice(0, 7) === previousMonthKey(now).slice(0, 7);
}

/** Completed months, newest first (the running month is never included). */
export function completedMonthKeys(now: Date = new Date(), count = 6): string[] {
  const p = istParts(now);
  return Array.from({ length: count }, (_, i) => monthKey(p.year, p.month - 1 - i));
}
