// What a check and a fix share when they run Playwright's tests: getting the
// ground ready (the local test database filled afresh, the test copy of the
// app built, the safeguards looked at) and writing a result into the record.
import type { PwResult, PwTest } from "../core/playwright.ts";
import type { Safeguard } from "../core/stack.ts";
import type { ConsoleController } from "./controller.ts";

export interface Ground {
  ok: boolean;
  problem: string;
  safeguards: Safeguard[];
  seconds: number;
  /** True when the test copy of the app was built in this call. */
  built: boolean;
}

/**
 * Fills the local test database afresh and makes sure the test copy of the app
 * is the code as it is now. `build`:
 *   "always"      build the test copy;
 *   "if_changed"  build it unless this console built it from exactly these files;
 *   "never"       only the database (the app did not change since the last call).
 * No test may run when the answer is not ok.
 */
export async function prepareGround(
  c: ConsoleController, build: "always" | "if_changed" | "never", say: (text: string) => void, line: (line: string) => void, signal: AbortSignal,
): Promise<Ground> {
  const started = Date.now();
  const ended = (ok: boolean, problem: string, safeguards: Safeguard[] = [], built = false): Ground =>
    ({ ok, problem, safeguards, seconds: Math.round((Date.now() - started) / 1000), built });
  const docker = await c.stack.docker();
  c.noteDocker(docker);
  if (!docker.running) return ended(false, docker.problem);
  if (signal.aborted) return ended(false, "Stopped.");

  say("Starting the local test database and filling it with the test records...");
  const reset = await c.stack.reset(line, signal);
  c.noteDatabase();
  if (!reset.ok) return ended(false, reset.problem);

  let built = false;
  if (build !== "never") {
    const key = await c.buildKey();
    if (build === "always" || c.builtFor !== key) {
      say("Building the test copy of the app...");
      c.builtFor = "";
      const made = await c.stack.build(line, signal);
      if (!made.ok) return ended(false, made.problem);
      c.builtFor = key;
      built = true;
    }
  }
  const safeguards = c.stack.safeguards();
  const broken = safeguards.filter((item) => !item.ok);
  if (broken.length > 0) {
    return ended(false, `A safeguard did not hold, so no test was run: ${broken.map((item) => `${item.name} (${item.detail})`).join("; ")}`, safeguards, built);
  }
  return ended(true, "", safeguards, built);
}

export function statusWords(status: PwResult["status"]): string {
  return status === "passed" ? "passed" : status === "failed" ? "failed" : "could not run";
}

/** Writes one test's result into the record. */
export function recordResult(c: ConsoleController, entry: {
  checkId: string; test: Pick<PwTest, "id" | "title" | "file">; result: PwResult; head: string; uncommitted: boolean;
  /** For a run inside a fix or a repair that is not accepted yet. */
  fixId?: string; text?: string; runs?: string[];
}): void {
  const { test, result } = entry;
  const first = result.reason.split(/\r?\n/)[0].slice(0, 300);
  c.store.append({
    type: "case_result", checkId: entry.checkId, caseId: test.id,
    text: entry.text ?? (result.status === "passed" ? `"${test.title}" passed.` : `"${test.title}" ${statusWords(result.status)}: ${first}`),
    data: {
      status: result.status, reason: result.reason, seconds: result.seconds, evidence: result.evidence, head: entry.head,
      uncommitted: entry.uncommitted, title: test.title, file: test.file,
      ...(entry.fixId ? { fixId: entry.fixId } : {}), ...(entry.runs ? { runs: entry.runs } : {}),
    },
  });
}
