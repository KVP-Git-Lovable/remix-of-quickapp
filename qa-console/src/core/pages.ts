// Works out, from the app's own code, which pages a change touches.
//
// It reads src/App.tsx for the list of pages (every <Route path=... element=...>)
// and follows the import statements of the files under src/. A page is touched
// by a changed file when the page's own file, or anything it imports, directly
// or through other files, is that file. A file that App.tsx or main.tsx reach
// without going through a page (the layout, the sign-in state, the theme) is
// part of every page.
//
// Nothing is run and nothing is asked of a server: this is reading text.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";

export interface Route {
  /** The address in the app, e.g. "/my-retailers". */
  path: string;
  /** The name of the page in the code, e.g. "MyRetailers". */
  component: string;
  /** Its file, from the project folder with forward slashes; null when it could not be found. */
  file: string | null;
}

export interface AppMap {
  routes: Route[];
  /** For each file under src/: the files under src/ it imports. */
  imports: Map<string, string[]>;
}

export interface AffectedPage { path: string; component: string; /** The changed files that reach this page. */ because: string[] }

export interface Affected {
  /** Changed files that are part of every page, when there are any. */
  wholeApp: string[];
  pages: AffectedPage[];
  /** Changed files that are not part of a page, grouped under a plain label. */
  other: { label: string; files: string[] }[];
}

const SHELL = ["src/main.tsx", "src/App.tsx"];
const CODE = /\.(tsx?|jsx?)$/;
const TEST = /(\.(test|spec)\.[tj]sx?$)|(^|\/)__tests__\//;
const ENDINGS = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];

function* walk(dir: string, base: string): Generator<string> {
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = join(dir, name);
    const relative = `${base}/${name}`;
    if (statSync(full).isDirectory()) yield* walk(full, relative);
    else yield relative;
  }
}

/** The module names a source file imports, dynamic imports included. */
export function importsOf(code: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?["']([^"'\n]+)["']/g,
    /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) found.add(match[1]);
  }
  return [...found];
}

function resolveImport(from: string, specifier: string, files: Set<string>): string | null {
  let target: string;
  if (specifier.startsWith("@/")) target = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith(".")) target = posix.normalize(posix.join(posix.dirname(from), specifier));
  else return null;
  for (const ending of ENDINGS) {
    if (files.has(target + ending)) return target + ending;
  }
  return null;
}

/** The pages in App.tsx: address, name in the code, and the module the name is imported from. */
export function parseRoutes(appCode: string): { path: string; component: string; specifier: string | null }[] {
  const from = new Map<string, string>();
  for (const match of appCode.matchAll(/\bimport\s+([^;]+?)\s+from\s+["']([^"']+)["']/g)) {
    const names = match[1].replace(/[{}]/g, ",").split(",").map((name) => name.trim()).filter(Boolean);
    for (const name of names) from.set(name.split(/\s+as\s+/).pop()!.trim(), match[2]);
  }
  for (const match of appCode.matchAll(/\bconst\s+(\w+)\s*=\s*(?:React\.)?lazy\(\s*\(\)\s*=>\s*import\(\s*["']([^"']+)["']\s*\)/g)) {
    from.set(match[1], match[2]);
  }
  const routes: { path: string; component: string; specifier: string | null }[] = [];
  for (const match of appCode.matchAll(/<Route\b[^>]*?\bpath=["']([^"']+)["'][^>]*?\belement=\{([^\n]*?)\}\s*\/?>/g)) {
    const names = [...match[2].matchAll(/<([A-Z]\w*)/g)].map((tag) => tag[1]);
    const component = names[names.length - 1];
    // A route that only sends the visitor on to another address is not a page.
    if (!component || component === "Navigate") continue;
    const path = match[1].startsWith("/") ? match[1] : `/${match[1]}`;
    routes.push({ path, component, specifier: from.get(component) ?? null });
  }
  return routes;
}

/** Reads the app's pages and import statements from the project folder. */
export function readAppMap(repo: string): AppMap {
  const src = join(repo, "src");
  if (!existsSync(src)) return { routes: [], imports: new Map() };
  const all = [...walk(src, "src")].filter((file) => CODE.test(file) && !TEST.test(file));
  const files = new Set(all);
  const imports = new Map<string, string[]>();
  for (const file of all) {
    const code = readFileSync(join(repo, file), "utf8");
    const targets = new Set<string>();
    for (const specifier of importsOf(code)) {
      const target = resolveImport(file, specifier, files);
      if (target && target !== file) targets.add(target);
    }
    imports.set(file, [...targets]);
  }
  const appFile = join(src, "App.tsx");
  const routes: Route[] = existsSync(appFile)
    ? parseRoutes(readFileSync(appFile, "utf8")).map((route) => ({
      path: route.path,
      component: route.component,
      file: route.specifier ? resolveImport("src/App.tsx", route.specifier, files) : null,
    }))
    : [];
  return { routes, imports };
}

function reach(start: string[], imports: Map<string, string[]>, stopAt: Set<string>): Set<string> {
  const seen = new Set<string>(start);
  const queue = [...start];
  while (queue.length > 0) {
    const file = queue.pop()!;
    for (const next of imports.get(file) ?? []) {
      if (seen.has(next) || stopAt.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

function labelFor(file: string): string {
  if (file.startsWith("supabase/functions/")) return `Server function "${file.split("/")[2]}"`;
  if (file.startsWith("supabase/functions-hardened/") || file.startsWith("supabase/functions-held/")) return "Server functions that are not deployed";
  if (file.startsWith("supabase/")) return "Database files";
  if (file.startsWith("tally-agent/")) return "Tally connector program";
  if (file.startsWith("qa-console/")) return "QA console";
  if (file.startsWith("tests/") || file.startsWith("e2e") || TEST.test(file)) return "Tests";
  if (file.startsWith("android/") || file.startsWith("ios/")) return "Phone app shell";
  if (file.startsWith("docs/") || file.endsWith(".md")) return "Documents";
  return "Other files";
}

/** Which pages the changed files touch. */
export function affectedPages(map: AppMap, changed: readonly string[]): Affected {
  const routeFiles = new Set(map.routes.map((route) => route.file).filter((file): file is string => file !== null));
  const shell = reach(SHELL.filter((file) => map.imports.has(file)), map.imports, routeFiles);
  const wholeApp: string[] = [];
  const inPages: string[] = [];
  const other = new Map<string, string[]>();

  for (const raw of changed) {
    const file = raw.replace(/\\/g, "/");
    if (file === "index.html" || file.startsWith("public/") || /^(vite\.config|tailwind\.config|postcss\.config)\./.test(file) || file === "package.json") {
      wholeApp.push(file);
    } else if (file.startsWith("src/") && !TEST.test(file)) {
      if (shell.has(file) || /\.(css|scss)$/.test(file)) wholeApp.push(file);
      else inPages.push(file);
    } else {
      const label = labelFor(file);
      other.set(label, [...(other.get(label) ?? []), file]);
    }
  }

  const pages: AffectedPage[] = [];
  if (inPages.length > 0) {
    const closures = new Map<string, Set<string>>();
    for (const route of map.routes) {
      if (!route.file) continue;
      let closure = closures.get(route.file);
      if (!closure) {
        closure = reach([route.file], map.imports, new Set());
        closures.set(route.file, closure);
      }
      const because = inPages.filter((file) => closure.has(file));
      if (because.length > 0) pages.push({ path: route.path, component: route.component, because });
    }
  }
  pages.sort((a, b) => a.path.localeCompare(b.path));
  return {
    wholeApp,
    pages,
    other: [...other.entries()].map(([label, files]) => ({ label, files })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}

/**
 * The test files to run first in a check: those with a test that opens a page
 * the change touches. Empty when an order would say nothing: the change is in
 * a file every page uses, no test opens a touched page, or every file does.
 */
export function filesFirst(affected: Affected, tests: readonly { file: string; pages: readonly string[] }[]): Set<string> {
  if (affected.wholeApp.length > 0) return new Set();
  const touched = new Set(affected.pages.map((page) => page.path));
  const first = new Set(tests.filter((test) => test.pages.some((page) => touched.has(page))).map((test) => test.file));
  return first.size === new Set(tests.map((test) => test.file)).size ? new Set() : first;
}

/** True when an address a test names is this page ("/retailer/42" is "/retailer/:id"). */
export function matchesRoute(routePath: string, address: string): boolean {
  if (routePath === address) return true;
  const pattern = routePath.split("/").map((part) => (part.startsWith(":") ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/");
  return new RegExp(`^${pattern}$`).test(address);
}


/** The files behind one page, as far as the code tells. */
export interface CodeBehind {
  /** The page's address in the app. */
  page: string;
  /** The file the page is written in ("" when it could not be found). */
  file: string;
  /** The parts the page is built from that few other pages use, nearest first; `pages` is how many pages use the part. */
  parts: { path: string; pages: number }[];
  /** How many more such parts there are. */
  more: number;
}

/** A part used by more pages than this is shared code: a fix for one page rarely belongs there. */
export const SHARED_BY_MOST = 4;

interface Analysis { closures: Map<string, Map<string, number>>; usedBy: Map<string, number>; shell: Set<string> }
const analyses = new WeakMap<AppMap, Analysis>();

/** For every page file: what it reaches and how far away; for every file: how many page files reach it. */
function analyse(map: AppMap): Analysis {
  const known = analyses.get(map);
  if (known) return known;
  const routeFiles = new Set(map.routes.map((route) => route.file).filter((file): file is string => file !== null));
  const shell = reach(SHELL.filter((file) => map.imports.has(file)), map.imports, routeFiles);
  const closures = new Map<string, Map<string, number>>();
  const usedBy = new Map<string, number>();
  for (const start of routeFiles) {
    const depth = new Map<string, number>([[start, 0]]);
    const queue = [start];
    for (let index = 0; index < queue.length; index += 1) {
      const file = queue[index];
      for (const next of map.imports.get(file) ?? []) {
        if (depth.has(next)) continue;
        depth.set(next, depth.get(file)! + 1);
        queue.push(next);
      }
    }
    closures.set(start, depth);
    for (const file of depth.keys()) usedBy.set(file, (usedBy.get(file) ?? 0) + 1);
  }
  const made = { closures, usedBy, shell };
  analyses.set(map, made);
  return made;
}

/**
 * The files behind the given pages: each page's own file, and the parts it is
 * built from that at most SHARED_BY_MOST pages use. This is where the cause of
 * a failure on that page most likely is; it is read from the import statements
 * and promises nothing.
 */
export function codeBehind(map: AppMap, pagePaths: readonly string[], allowed: (path: string) => boolean = () => true, most = 6): CodeBehind[] {
  const { closures, usedBy, shell } = analyse(map);
  const behind: CodeBehind[] = [];
  for (const page of pagePaths) {
    const route = map.routes.find((candidate) => candidate.path === page);
    if (!route) continue;
    if (!route.file) {
      behind.push({ page, file: "", parts: [], more: 0 });
      continue;
    }
    const depth = closures.get(route.file) ?? new Map<string, number>();
    const parts = [...depth.entries()]
      .filter(([path]) => path !== route.file && !shell.has(path) && allowed(path) && (usedBy.get(path) ?? 0) <= SHARED_BY_MOST)
      .sort((a, b) => a[1] - b[1] || (usedBy.get(a[0]) ?? 0) - (usedBy.get(b[0]) ?? 0) || a[0].localeCompare(b[0]))
      .map(([path]) => ({ path, pages: usedBy.get(path) ?? 1 }));
    behind.push({ page, file: route.file, parts: parts.slice(0, most), more: Math.max(0, parts.length - most) });
  }
  return behind;
}
