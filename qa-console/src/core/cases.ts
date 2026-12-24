// Reads what TestSprite wrote into testsprite_tests/: the test cases (the plan)
// and the results of its runs. The console only ever reads these files to show
// them; it does not write a case and does not change what one expects. The one
// thing it writes is the plan file when TestSprite has written new cases for a
// feature: those are added to it as they are (addGeneratedCases).
//
//   testsprite_frontend_test_plan.json   the cases: title, description, steps
//   tmp/test_results.json                TestSprite's last run on this PC (not in git)
//   testsprite-mcp-test-report.md        the written report of the earlier runs
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { matchesRoute, type Route } from "./pages.ts";

export const TESTS_DIR = "testsprite_tests";
export const PLAN_FILE = `${TESTS_DIR}/testsprite_frontend_test_plan.json`;
export const RESULTS_FILE = `${TESTS_DIR}/tmp/test_results.json`;
export const REPORT_FILE = `${TESTS_DIR}/testsprite-mcp-test-report.md`;
export const TESTSPRITE_CONFIG_FILE = `${TESTS_DIR}/tmp/config.json`;

export interface PlanStep { type: string; description: string }
export interface PlanCase {
  id: string;
  title: string;
  description: string;
  category: string;
  priority: string;
  steps: PlanStep[];
}

export type CaseStatus = "passed" | "failed" | "blocked" | "not_run";

export interface FileResult {
  status: CaseStatus;
  /** Why, in the words of whoever wrote it down. */
  note: string;
  at: string | null;
  source: "testsprite" | "report";
  /** TestSprite's own page for this run, when it gave one. */
  link: string;
}

/**
 * The pages each area of the plan is about. TestSprite's steps mostly click
 * through the app instead of naming an address, so the area tells the page.
 * Add a line here when a new area is added to the plan.
 */
export const AREA_PAGES: Record<string, string[]> = {
  "sign-in": ["/auth", "/dashboard"],
  "add a retailer": ["/add-retailer", "/my-retailers"],
  "create an order": ["/my-retailers", "/order-entry", "/cart"],
  "collect a payment": ["/pending-payments-all"],
  "collect payment": ["/pending-payments-all"],
  "create a beat": ["/my-beats", "/create-beat"],
  "tally connector page for administrators": ["/admin/connectors"],
};

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The cases of the plan, or an explanation of why they cannot be read. */
export function readPlan(repo: string): { cases: PlanCase[]; problem: string } {
  const file = join(repo, PLAN_FILE);
  if (!existsSync(file)) return { cases: [], problem: `TestSprite has not written a plan yet (${PLAN_FILE} is missing).` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { cases: [], problem: `${PLAN_FILE} cannot be read: it is not valid JSON.` };
  }
  if (!Array.isArray(parsed)) return { cases: [], problem: `${PLAN_FILE} does not hold a list of cases.` };
  const cases: PlanCase[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const id = text(item.id).trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) continue;
    const steps = Array.isArray(item.steps)
      ? item.steps.filter((step): step is Record<string, unknown> => !!step && typeof step === "object")
        .map((step) => ({ type: text(step.type), description: text(step.description) }))
      : [];
    cases.push({
      id,
      title: text(item.title) || id,
      description: text(item.description),
      category: text(item.category) || "Other",
      priority: text(item.priority) || "Medium",
      steps,
    });
  }
  return { cases, problem: "" };
}

/** A step in plain words: TestSprite's placeholders are named for what they stand for. */
export function plain(step: string): string {
  return step
    .replace(/\{\{\s*LOGIN_USER\s*\}\}/g, "the test e-mail address")
    .replace(/\{\{\s*LOGIN_PASSWORD\s*\}\}/g, "the test password")
    .replace(/https?:\/\/localhost:\d+/g, "")
    .trim();
}

function statusOf(word: string): CaseStatus {
  const value = word.toUpperCase();
  if (value === "PASSED") return "passed";
  if (value === "FAILED") return "failed";
  if (value === "BLOCKED" || value === "TIMEOUT" || value === "ERROR") return "blocked";
  return "not_run";
}

/** The case a TestSprite result belongs to: its title starts with the case's number. */
export function caseIdOfTitle(title: string): string | null {
  const match = /^\s*([A-Za-z]{1,6}\d{1,6})\b/.exec(title);
  return match ? match[1].toUpperCase() : null;
}

/** TestSprite's last run on this PC, per case. */
export function readRunResults(repo: string): Map<string, FileResult> {
  const results = new Map<string, FileResult>();
  const file = join(repo, RESULTS_FILE);
  if (!existsSync(file)) return results;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return results;
  }
  if (!Array.isArray(parsed)) return results;
  const fileTime = statSync(file).mtime.toISOString();
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const id = caseIdOfTitle(text(item.title));
    if (!id) continue;
    const link = text(item.portalUrl);
    results.set(id, {
      status: statusOf(text(item.testStatus)),
      note: text(item.testError).trim(),
      at: text(item.modified) || text(item.created) || fileTime,
      source: "testsprite",
      link: /^https:\/\/www\.testsprite\.com\//.test(link) ? link : "",
    });
  }
  return results;
}

/** The status and note of each case in the written report. */
export function parseReport(markdown: string): Map<string, FileResult> {
  const results = new Map<string, FileResult>();
  for (const line of markdown.split(/\r?\n/)) {
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length < 4 || cells[0] !== "") continue;
    const id = caseIdOfTitle(cells[1]);
    if (!id) continue;
    const mark = cells[2];
    const status: CaseStatus = mark.includes("✅") ? "passed" : mark.includes("❌") ? "failed" : mark.includes("⛔") ? "blocked" : "not_run";
    if (status === "not_run") continue;
    results.set(id, { status, note: cells[3] ?? "", at: null, source: "report", link: "" });
  }
  return results;
}

export function readReport(repo: string): Map<string, FileResult> {
  const file = join(repo, REPORT_FILE);
  return existsSync(file) ? parseReport(readFileSync(file, "utf8")) : new Map();
}

/** The pages a case is about: the ones its area stands for, and any address its steps name. */
export function pagesOfCase(item: PlanCase, routes: readonly Route[]): string[] {
  const pages = new Set<string>(AREA_PAGES[item.category.trim().toLowerCase()] ?? []);
  const words = [item.title, ...item.steps.map((step) => plain(step.description))].join(" ");
  for (const match of words.matchAll(/(?<![\w.:/])\/[a-z][a-z0-9/:_-]*/g)) {
    const address = match[0].replace(/\/+$/, "");
    // Every case signs in first; the sign-in page is its own area's subject only.
    if (address === "/auth" && item.category.trim().toLowerCase() !== "sign-in") continue;
    const route = routes.find((candidate) => matchesRoute(candidate.path, address));
    if (route) pages.add(route.path);
  }
  return [...pages];
}

/**
 * Adds the cases TestSprite wrote for a feature (into `fromFolder`) to the
 * project's plan. Each case is taken over exactly as TestSprite wrote it. Only
 * its number changes: TestSprite numbers every plan from TC001, so a new case
 * gets the next free number of the project's plan.
 */
export function addGeneratedCases(repo: string, fromFolder: string): { added: { id: string; title: string }[]; problem: string } {
  const read = (file: string): unknown[] | null => {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  const planFile = join(repo, PLAN_FILE);
  const existing = existsSync(planFile) ? read(planFile) : [];
  if (!existing) return { added: [], problem: `${PLAN_FILE} cannot be read, so nothing was added to it.` };
  const fresh = read(join(fromFolder, PLAN_FILE));
  if (!fresh) return { added: [], problem: "The cases TestSprite wrote cannot be read." };
  let highest = 0;
  for (const entry of existing) {
    const match = /^TC(\d+)$/i.exec(text((entry as Record<string, unknown> | null)?.id));
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  const added: { id: string; title: string }[] = [];
  for (const entry of fresh) {
    if (!entry || typeof entry !== "object" || !Array.isArray((entry as Record<string, unknown>).steps)) continue;
    highest += 1;
    const id = `TC${String(highest).padStart(3, "0")}`;
    existing.push({ ...(entry as Record<string, unknown>), id });
    added.push({ id, title: text((entry as Record<string, unknown>).title) || id });
  }
  if (added.length > 0) writeFileSync(planFile, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
  return { added, problem: "" };
}
