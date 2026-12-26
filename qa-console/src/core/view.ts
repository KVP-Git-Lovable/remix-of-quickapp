// Turns what TestSprite wrote and what the console remembers into what the
// window shows for each case.
import { pagesOfCase, plain, type FileResult, type PlanCase } from "./cases.ts";
import { codeBehind, type AppMap } from "./pages.ts";
import type { Memory } from "./records.ts";
import type { CaseView } from "../shared/ipc.ts";

export interface CaseInput {
  plan: readonly PlanCase[];
  /** The app's pages and import statements. */
  map: AppMap;
  /** Tells whether a fix may change a file; the files shown as "where a fix would be made" pass it. */
  fixable?: (path: string) => boolean;
  memory: Memory;
  /** TestSprite's last run on this PC. */
  runResults: ReadonlyMap<string, FileResult>;
  /** The written report of earlier runs. */
  report: ReadonlyMap<string, FileResult>;
  /** The commit the project folder is at. */
  head: string;
  /** True when files of the app differ from that commit. */
  appChanged: boolean;
}

/** Files whose uncommitted changes are part of what a test would see. */
export function affectsApp(path: string): boolean {
  const file = path.replace(/\\/g, "/");
  if (/^(testsprite_tests|\.claude|qa-console|docs|tally-agent|\.github|test-results|dist[^/]*)\//.test(file)) return false;
  return !file.endsWith(".md");
}

export function buildCases(input: CaseInput): CaseView[] {
  return input.plan.map((item) => {
    const pages = pagesOfCase(item, input.map.routes);
    const remembered = input.memory.results.get(item.id);
    const fromRun = input.runResults.get(item.id);
    const fromReport = input.report.get(item.id);
    const ignored = input.memory.ignored.get(item.id);
    const declined = input.memory.declined.get(item.id);

    let status: CaseView["status"] = "not_run";
    let source: CaseView["source"] = "none";
    let lastRunAt: string | null = null;
    let reason = "";
    let link = "";
    let current = false;
    if (remembered) {
      status = remembered.status;
      source = "console";
      lastRunAt = remembered.at;
      reason = remembered.reason;
      link = remembered.link;
      current = remembered.head === input.head && !remembered.uncommitted && !input.appChanged;
    } else if (fromRun && fromRun.status !== "not_run") {
      status = fromRun.status;
      source = "testsprite";
      lastRunAt = fromRun.at;
      reason = fromRun.note;
      link = fromRun.link;
    } else if (fromReport) {
      status = fromReport.status;
      source = "report";
      reason = fromReport.note;
    }

    return {
      id: item.id,
      title: item.title,
      area: item.category,
      priority: item.priority,
      description: item.description,
      does: item.steps.filter((step) => step.type !== "assertion").map((step) => plain(step.description)),
      expects: item.steps.filter((step) => step.type === "assertion").map((step) => plain(step.description)),
      pages,
      code: codeBehind(input.map, pages, input.fixable),
      status,
      source,
      lastRunAt,
      reason,
      link,
      current,
      decision: ignored ? "ignored" : declined ? "declined" : null,
      decisionAt: ignored?.at ?? declined?.at ?? null,
      decisionNote: ignored?.note ?? declined?.note ?? "",
      fixes: (input.memory.fixes.get(item.id) ?? []).map((fix) => ({ at: fix.at, commit: fix.commit, summary: fix.summary, files: fix.files })),
      discarded: (input.memory.discarded.get(item.id) ?? []).length,
      generatedFor: input.memory.generated.get(item.id)?.description ?? "",
    };
  });
}
