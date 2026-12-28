// Turns Playwright's tests and what the console remembers into what the window
// shows for each test: what it does and expects in plain words, the pages it
// covers, how it ended last time, and what was decided about it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { codeBehind, type AppMap } from "./pages.ts";
import { E2E_DIR, evidenceRoot, GENERATED_DIR, PLANS_DIR, type PwTest } from "./playwright.ts";
import type { Memory, RememberedEvidence } from "./records.ts";
import { describeFile } from "./words.ts";
import type { CaseView, EvidenceView } from "../shared/ipc.ts";

export interface CaseInput {
  repo: string;
  /** The tests as Playwright lists them. */
  tests: readonly PwTest[];
  /** The app's pages and import statements. */
  map: AppMap;
  /** Tells whether a fix may change a file; the files shown as "where a fix would be made" pass it. */
  fixable?: (path: string) => boolean;
  memory: Memory;
  /** The console's own folder, where the evidence of failed runs is kept. */
  dataFolder: string;
  /** The commit the project folder is at. */
  head: string;
  /** True when files of the app or its tests differ from that commit. */
  appChanged: boolean;
}

/** Files whose uncommitted changes are part of what a test would see: the app, its tests and the test database's files. */
export function affectsApp(path: string): boolean {
  const file = path.replace(/\\/g, "/");
  if (/^(\.claude|qa-console|docs|tally-agent|\.github|test-results|playwright-report|e2e-android|tests|dist[^/]*)\//.test(file)) return false;
  // A test plan is words for people; no test reads it.
  if (file.startsWith(`${PLANS_DIR}/`)) return false;
  return !file.endsWith(".md");
}

/** The area a generated test belongs to ("" for a test a person wrote). */
export function generatedArea(file: string): string {
  const match = new RegExp(`^${GENERATED_DIR}/([a-z][a-z0-9-]*)/`).exec(file);
  return match ? match[1] : "";
}

/** A text that changes whenever a test file is added, removed or edited: Playwright is asked again only then. */
export function testsSignature(repo: string): string {
  const parts: string[] = [];
  const visit = (dir: string) => {
    let names: string[];
    try { names = readdirSync(dir).sort(); } catch { return; }
    for (const name of names) {
      const full = join(dir, name);
      let stat;
      try { stat = statSync(full); } catch { continue; }
      if (stat.isDirectory()) { if (name !== "node_modules") visit(full); } else if (/\.[cm]?[tj]s$/.test(name)) parts.push(`${full.slice(repo.length)}:${stat.size}:${Math.round(stat.mtimeMs)}`);
    }
  };
  visit(join(repo, E2E_DIR));
  return parts.join("|");
}

function evidenceView(evidence: RememberedEvidence | null, dataFolder: string): EvidenceView | null {
  if (!evidence) return null;
  const folder = join(evidenceRoot(dataFolder), evidence.folder);
  // Old runs are cleared away; what is gone is not offered.
  const kept = (name: string) => name !== "" && existsSync(join(folder, name));
  const address = (name: string) => `app://ui/evidence/${evidence.folder}/${name}`;
  const view: EvidenceView = {
    screenshots: evidence.screenshots.filter(kept).map(address),
    video: kept(evidence.video) ? address(evidence.video) : "",
    trace: kept(evidence.trace),
    steps: evidence.steps,
  };
  return view.screenshots.length > 0 || view.video || view.trace || view.steps.length > 0 ? view : null;
}

function titleCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function buildCases(input: CaseInput): CaseView[] {
  const words = new Map<string, ReturnType<typeof describeFile>>();
  const wordsOf = (file: string) => {
    let known = words.get(file);
    if (!known) {
      try { known = describeFile(readFileSync(join(input.repo, file), "utf8"), input.map.routes); } catch { known = new Map(); }
      words.set(file, known);
    }
    return known;
  };
  const last = input.memory.lastFinished;
  return input.tests.map((test) => {
    const said = wordsOf(test.file).get(test.line);
    const pages = said?.pages ?? [];
    const remembered = input.memory.results.get(test.id);
    const ignored = input.memory.ignored.get(test.id);
    const declined = input.memory.declined.get(test.id);
    const area = generatedArea(test.file);
    const generated = input.memory.generated.get(test.id);
    // A result stands for the code as it is when it was made on this commit, or in the check that covers this commit.
    const onThisCode = remembered !== undefined && (remembered.head === input.head
      || (last !== null && last.head === input.head && last.id === remembered.checkId && last.covers.includes(remembered.head)));
    return {
      id: test.id,
      title: test.title,
      area: area ? titleCase(area) : titleCase(test.group.split(" › ")[0] || test.file.replace(/^.*\//, "").replace(/\.spec\.[a-z]+$/, "")),
      file: test.file,
      line: test.line,
      origin: area ? "generated" : "existing",
      does: said?.does ?? [],
      expects: said?.expects ?? [],
      pages,
      code: codeBehind(input.map, pages, input.fixable),
      status: remembered?.status ?? "not_run",
      lastRunAt: remembered?.at ?? null,
      reason: remembered?.reason ?? "",
      seconds: remembered?.seconds ?? 0,
      current: remembered !== undefined && onThisCode && !remembered.uncommitted && !input.appChanged,
      evidence: remembered && remembered.status !== "passed" ? evidenceView(remembered.evidence, input.dataFolder) : null,
      decision: ignored ? "ignored" : declined ? "declined" : null,
      decisionAt: ignored?.at ?? declined?.at ?? null,
      decisionNote: ignored?.note ?? declined?.note ?? "",
      fixes: (input.memory.fixes.get(test.id) ?? []).map((fix) => ({ at: fix.at, commit: fix.commit, summary: fix.summary, files: fix.files, mode: fix.mode })),
      discarded: (input.memory.discarded.get(test.id) ?? []).length,
      generatedFor: generated?.description ?? "",
    };
  });
}
