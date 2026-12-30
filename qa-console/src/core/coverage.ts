// The whole app at a glance: every page, grouped into areas, and which of them a test opens.
//
// Nothing here starts Claude or a test. It reads the pages from the app's code, the tests
// from Playwright's list, and one file of the project that holds what only the project
// knows (PROJECT_FILE). That file moves with the project, so the console itself holds
// nothing about one particular copy of QuickApp.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { matchesRoute } from "./pages.ts";

/** What only the project knows, kept in the project. Every key is optional. */
export const PROJECT_FILE = "e2e/qa-project.json";

export interface NotTestable { pages: string[]; why: string }

export interface ProjectFile {
  /** False when the project has no such file: the defaults below are used. */
  found: boolean;
  /** How many test files Playwright runs side by side. 1 is the safe value for one shared database. */
  testsAtATime: number;
  /** The names a test signs in with: signIn(page, "<name>"). */
  testUsers: string[];
  /** Pages a browser test cannot test, or only up to a point, and why. */
  notTestable: NotTestable[];
  /** Areas named by the project: the name, and the pages (addresses, `*` at the end allowed) that belong to it. */
  areas: { name: string; pages: string[] }[];
  /** What in the file could not be used, in plain words. */
  problems: string[];
}

export const MOST_AT_A_TIME = 8;
const DEFAULT_USERS = ["rep", "rep2", "admin", "sysadmin"];

function words(value: unknown, pattern: RegExp, most: number): string[] | null {
  if (!Array.isArray(value)) return null;
  const kept = value.filter((item): item is string => typeof item === "string" && pattern.test(item));
  return kept.length === value.length ? kept.slice(0, most) : null;
}

const ADDRESS = /^\/[A-Za-z0-9_\-/:.*]{0,120}$/;

/** Reads the project's own file. A file that is wrong in one place still gives the rest. */
export function readProjectFile(repo: string): ProjectFile {
  const result: ProjectFile = { found: false, testsAtATime: 1, testUsers: [...DEFAULT_USERS], notTestable: [], areas: [], problems: [] };
  const file = join(repo, PROJECT_FILE);
  if (!existsSync(file)) return result;
  result.found = true;
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    data = parsed as Record<string, unknown>;
  } catch {
    result.problems.push(`${PROJECT_FILE} could not be read as JSON, so its content is not used.`);
    return result;
  }
  if (data.testsAtATime !== undefined) {
    const count = data.testsAtATime;
    if (typeof count === "number" && Number.isInteger(count) && count >= 1 && count <= MOST_AT_A_TIME) result.testsAtATime = count;
    else result.problems.push(`"testsAtATime" must be a whole number from 1 to ${MOST_AT_A_TIME}; 1 is used.`);
  }
  if (data.testUsers !== undefined) {
    const users = words(data.testUsers, /^[a-z][a-z0-9_-]{0,29}$/, 12);
    if (users && users.length > 0) result.testUsers = users;
    else result.problems.push("\"testUsers\" must be a list of short names in small letters; the usual four are used.");
  }
  if (data.notTestable !== undefined) {
    const list = Array.isArray(data.notTestable) ? data.notTestable : [];
    for (const item of list.slice(0, 200)) {
      const entry = (item !== null && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const pages = words(entry.pages, ADDRESS, 60);
      const why = typeof entry.why === "string" ? entry.why.trim().slice(0, 300) : "";
      if (pages && pages.length > 0 && why) result.notTestable.push({ pages, why });
      else result.problems.push("An entry of \"notTestable\" needs \"pages\" (addresses that start with /) and \"why\"; it is left out.");
    }
    if (!Array.isArray(data.notTestable)) result.problems.push("\"notTestable\" must be a list; it is left out.");
  }
  if (data.areas !== undefined) {
    const areas = (data.areas !== null && typeof data.areas === "object" && !Array.isArray(data.areas) ? data.areas : null) as Record<string, unknown> | null;
    if (!areas) result.problems.push("\"areas\" must be an object of area name and pages; it is left out.");
    for (const [name, value] of Object.entries(areas ?? {}).slice(0, 300)) {
      const pages = words(value, ADDRESS, 200);
      if (/^[a-z0-9][a-z0-9 -]{0,39}$/.test(name) && pages && pages.length > 0) result.areas.push({ name, pages });
      else result.problems.push(`The area "${name.slice(0, 40)}" needs a short name in small letters and a list of addresses; it is left out.`);
    }
  }
  return result;
}

/** True when the address of a page fits a pattern of the project file: the same address, or `*` at the end for "starts with". */
export function fits(pattern: string, path: string): boolean {
  return pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : pattern === path;
}

const FILLER = new Set([
  "my", "add", "all", "new", "edit", "view", "create", "list", "management", "manage", "master", "masters", "details", "detail",
  "entry", "page", "index", "today", "todays", "app", "the", "and", "of", "for", "by", "to",
]);

/**
 * The area a page belongs to when the project names none: the first word of its address that
 * says what it is about, in the singular. "/my-retailers" and "/add-retailer" are "retailer",
 * "/pending-payments-all" is "pending", every "/admin/..." page is "admin".
 */
export function areaOf(path: string): string {
  const parts = path.replace(/^\//, "").split("/").filter((part) => part && !part.startsWith(":") && part !== "*");
  if (parts.length === 0) return "start";
  if (parts[0] === "admin" && parts.length > 1) return "admin";
  const meaning = parts[0].toLowerCase().split(/[-_]/).filter((word) => word && !FILLER.has(word));
  return (meaning[0] ?? parts[0].toLowerCase()).replace(/ies$/, "y").replace(/(ch|sh|x|ss)es$/, "$1").replace(/s$/, "") || "start";
}

export interface CoveragePage { path: string; tests: number; notTestable: string }

export interface CoverageArea {
  name: string;
  pages: CoveragePage[];
  /** Pages at least one test opens. */
  covered: number;
  tests: number;
  /** An approved plan for this area is in the project. */
  planned: boolean;
}

export interface Coverage {
  pages: number;
  covered: number;
  notTestable: number;
  areas: CoverageArea[];
  /** What in the project's own file could not be used. */
  problems: string[];
  projectFile: { found: boolean; path: string; testsAtATime: number };
}

/** The names of the areas that have an approved plan: the files of the plans folder. */
export function plannedAreas(repo: string, plansDir: string): Set<string> {
  try {
    return new Set(readdirSync(join(repo, plansDir)).filter((name) => name.endsWith(".md") && !name.endsWith(".draft.md")).map((name) => name.slice(0, -3)));
  } catch {
    return new Set();
  }
}

/**
 * Groups the pages into areas and counts, for each page, the tests that open it.
 * Areas without any test come first, the largest of them at the top: that is the order to pick from.
 */
export function coverageOf(
  routes: readonly { path: string }[], tests: readonly { pages: readonly string[] }[], project: ProjectFile, planned: ReadonlySet<string>,
): Coverage {
  const paths = [...new Set(routes.map((route) => route.path).filter((path) => path.startsWith("/") && path !== "*" && !path.endsWith("/*")))];
  const areas = new Map<string, CoverageArea>();
  for (const path of paths) {
    const named = project.areas.find((area) => area.pages.some((pattern) => fits(pattern, path)));
    const name = named?.name ?? areaOf(path);
    const area = areas.get(name) ?? { name, pages: [], covered: 0, tests: 0, planned: planned.has(name) };
    const count = tests.filter((test) => test.pages.some((page) => page === path || matchesRoute(path, page))).length;
    const blocked = project.notTestable.find((entry) => entry.pages.some((pattern) => fits(pattern, path)));
    area.pages.push({ path, tests: count, notTestable: blocked?.why ?? "" });
    areas.set(name, area);
  }
  for (const area of areas.values()) {
    area.pages.sort((a, b) => a.path.localeCompare(b.path));
    area.covered = area.pages.filter((page) => page.tests > 0).length;
    area.tests = tests.filter((test) => area.pages.some((page) => test.pages.some((opened) => opened === page.path || matchesRoute(page.path, opened)))).length;
  }
  const sorted = [...areas.values()].sort((a, b) =>
    Number(a.covered > 0) - Number(b.covered > 0) || b.pages.length - a.pages.length || a.name.localeCompare(b.name));
  const all = sorted.flatMap((area) => area.pages);
  return {
    pages: all.length,
    covered: all.filter((page) => page.tests > 0).length,
    notTestable: all.filter((page) => page.notTestable !== "").length,
    areas: sorted,
    problems: project.problems,
    projectFile: { found: project.found, path: PROJECT_FILE, testsAtATime: project.testsAtATime },
  };
}
