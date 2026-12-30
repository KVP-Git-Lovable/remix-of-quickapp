// Tells apart what an agent changed from what differed before it began, and
// puts files back.
//
// Before Claude Code or one of Playwright's agents starts, the files that
// already differ from the last commit are kept as they are. Afterwards every
// file that differs is looked at: the files themselves decide what happened,
// whatever the agent said.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { usageText, type ClaudeAnswer } from "../core/claude.ts";
import type { Change, Git } from "../core/git.ts";

export class Keeper {
  readonly #repo: string;
  readonly #git: () => Git;
  /** Files that differed from the last commit when the work began, as they were (null: not there). */
  readonly #before = new Map<string, Buffer | null>();

  constructor(repo: string, git: () => Git) {
    this.#repo = repo;
    this.#git = git;
  }

  read(path: string): Buffer | null {
    const file = join(this.#repo, path);
    try {
      return existsSync(file) ? readFileSync(file) : null;
    } catch {
      return null;
    }
  }

  /** Keeps the files that differ now. Returns them. */
  async remember(): Promise<Change[]> {
    const dirty = await this.#git().changes();
    if (dirty.length > 2_000) throw new Error("Too many files in the project folder differ from the last commit to start safely.");
    this.#before.clear();
    for (const change of dirty) this.#before.set(change.path, this.read(change.path));
    return dirty;
  }

  /** Marks a file that differs now as not belonging to the work (for a fix taken up again). */
  keepAsIs(path: string): void {
    this.#before.set(path, this.read(path));
  }

  knew(path: string): boolean {
    return this.#before.has(path);
  }

  /** What differs now that did not before (`own`), and files that differed before and were touched again (`touched`). */
  async since(): Promise<{ all: Change[]; own: Change[]; touched: string[] }> {
    const all = await this.#git().changes();
    const own = all.filter((change) => !this.#before.has(change.path)).sort((a, b) => a.path.localeCompare(b.path));
    const touched = [...this.#before].filter(([path, content]) => {
      const current = this.read(path);
      return content === null ? current !== null : current === null || !current.equals(content);
    }).map(([path]) => path);
    return { all, own, touched };
  }

  /** Puts back the given changes, and every file that differed before as it was then. */
  async putBack(changes: Change[]): Promise<void> {
    for (const [path, content] of this.#before) {
      const now = this.read(path);
      if (content === null ? now === null : now !== null && now.equals(content)) continue;
      const file = join(this.#repo, path);
      if (content === null) rmSync(file, { force: true });
      else { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); }
    }
    const own = changes.filter((change) => !this.#before.has(change.path));
    if (own.length > 0) await this.#git().discard(own);
  }
}

/** The last lines a program printed that say something. */
export function tail(output: string, count: number): string {
  return output.split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim()).slice(-count).join("\n");
}

/**
 * The record of one start of Claude: who was started, for how long, and what Claude Code
 * said it used. Written for every start, also one that failed, because it counted too.
 */
export function claudeUse(who: string, seconds: number, answer: ClaudeAnswer): { type: "claude_use"; text: string; data: Record<string, unknown> } {
  return {
    type: "claude_use",
    text: `${who} worked ${duration(seconds)}. ${usageText(answer.usage)}`,
    data: { who, seconds, finished: answer.ok, ...(answer.usage ?? {}) },
  };
}

/** "3 min 20 s", "45 s". */
export function duration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return whole >= 60 ? `${Math.floor(whole / 60)} min ${whole % 60} s` : `${whole} s`;
}
