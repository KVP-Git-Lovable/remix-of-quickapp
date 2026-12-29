// What the console asks git. Every call names its arguments one by one; no
// command is built from text. The console never forces a push, never rewrites
// history and never changes a branch other than by a plain commit.
import type { Runner } from "./exec.ts";

export interface Commit { sha: string; subject: string; author: string; date: string }
export interface Change { path: string; /** "M" changed, "A" new, "D" deleted, "?" new and not yet known to git. */ kind: string }

export class GitError extends Error {}

export class Git {
  readonly #run: Runner;
  readonly #cwd: string;

  constructor(run: Runner, cwd: string) {
    this.#run = run;
    this.#cwd = cwd;
  }

  async #git(args: string[], allowFailure = false, timeoutMs = 120_000): Promise<{ code: number; out: string }> {
    const result = await this.#run({ program: "git", args, cwd: this.#cwd, timeoutMs });
    if (result.code !== 0 && !allowFailure) {
      throw new GitError(`git ${args[0]} did not work: ${result.out.trim().split(/\r?\n/).slice(-3).join(" ") || `exit code ${result.code}`}`);
    }
    return result;
  }

  async isRepository(): Promise<boolean> {
    const result = await this.#git(["rev-parse", "--is-inside-work-tree"], true);
    return result.code === 0 && result.out.trim() === "true";
  }

  async currentBranch(): Promise<string> {
    return (await this.#git(["rev-parse", "--abbrev-ref", "HEAD"])).out.trim();
  }

  async head(): Promise<string> {
    return (await this.#git(["rev-parse", "HEAD"])).out.trim();
  }

  async resolve(ref: string): Promise<string | null> {
    const result = await this.#git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], true);
    return result.code === 0 ? result.out.trim() : null;
  }

  /** Files that differ from the last commit, new files included. */
  async changes(): Promise<Change[]> {
    const { out } = await this.#git(["status", "--porcelain=v1", "--untracked-files=all", "-z"]);
    const changes: Change[] = [];
    const parts = out.split("\0");
    for (let index = 0; index < parts.length; index += 1) {
      const entry = parts[index];
      if (entry.length < 4) continue;
      const code = entry.slice(0, 2);
      const path = entry.slice(3);
      // A rename is followed by the old name, which is a deletion of its own.
      if (code[0] === "R" || code[0] === "C") {
        const old = parts[index + 1];
        index += 1;
        if (code[0] === "R" && old) changes.push({ path: old, kind: "D" });
        changes.push({ path, kind: "A" });
        continue;
      }
      const kind = code === "??" ? "?" : code.includes("D") ? "D" : code.includes("A") ? "A" : "M";
      changes.push({ path, kind });
    }
    return changes;
  }

  /** Brings the knowledge of the remote up to date. Changes no branch and no file. */
  async fetch(remote: string): Promise<{ ok: boolean; message: string }> {
    const result = await this.#git(["fetch", "--quiet", "--prune", remote], true, 180_000);
    return { ok: result.code === 0, message: result.code === 0 ? "" : result.out.trim().split(/\r?\n/).slice(-2).join(" ") };
  }

  /** How many commits `to` has that `from` lacks. */
  async countAhead(from: string, to: string): Promise<number> {
    const { out } = await this.#git(["rev-list", "--count", `${from}..${to}`]);
    return Number(out.trim()) || 0;
  }

  async isAncestor(older: string, newer: string): Promise<boolean> {
    return (await this.#git(["merge-base", "--is-ancestor", older, newer], true)).code === 0;
  }

  async commitsBetween(from: string, to: string, limit = 200): Promise<Commit[]> {
    const { out } = await this.#git(["log", `--max-count=${limit}`, "--format=%H%x1f%s%x1f%an%x1f%aI%x1e", `${from}..${to}`]);
    return out.split("\x1e").map((entry) => entry.trim()).filter(Boolean).map((entry) => {
      const [sha, subject, author, date] = entry.split("\x1f");
      return { sha, subject, author, date };
    });
  }

  /** Files that differ between what the two branches have in common and `to`. */
  async changedFiles(from: string, to: string): Promise<string[]> {
    const { out } = await this.#git(["diff", "--name-only", "-z", `${from}...${to}`]);
    return out.split("\0").filter(Boolean);
  }

  /** The lines that are new or changed in `to`, per file, against what the two branches have in common. */
  async changedLines(from: string, to: string): Promise<{ path: string; ranges: string[] }[]> {
    const { out } = await this.#git(["diff", "--no-color", "--unified=0", `${from}...${to}`]);
    const files: { path: string; ranges: string[] }[] = [];
    let current: { path: string; ranges: string[] } | null = null;
    for (const line of out.split(/\r?\n/)) {
      const file = /^\+\+\+ b\/(.+)$/.exec(line);
      if (file) {
        current = { path: file[1], ranges: [] };
        files.push(current);
        continue;
      }
      if (line.startsWith("+++ ")) { current = null; continue; }
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hunk && current) {
        const start = Number(hunk[1]);
        const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
        if (count > 0) current.ranges.push(count === 1 ? String(start) : `${start}-${start + count - 1}`);
      }
    }
    return files;
  }

  /** The names directly inside a folder of a commit (empty when the folder is not in it). */
  async list(ref: string, folder: string): Promise<string[]> {
    const result = await this.#git(["ls-tree", "--name-only", "-z", ref, `${folder.replace(/\/+$/, "")}/`], true);
    return result.code === 0 ? result.out.split("\0").filter(Boolean) : [];
  }

  async diffStat(from: string, to: string): Promise<string> {
    return (await this.#git(["diff", "--stat=120", `${from}...${to}`])).out.trimEnd();
  }

  /** A file as it is in a commit, or null when it is not in it. */
  async show(ref: string, path: string): Promise<string | null> {
    const result = await this.#git(["show", `${ref}:${path}`], true);
    return result.code === 0 ? result.out : null;
  }

  /** The differences of the given files against the last commit, in the usual + and - form. */
  async diff(paths: string[]): Promise<string> {
    if (paths.length === 0) return "";
    return (await this.#git(["diff", "--no-color", "HEAD", "--", ...paths])).out;
  }

  /** Commits exactly the given files and nothing else. Returns the new commit. */
  async commit(paths: string[], message: string): Promise<string> {
    if (paths.length === 0) throw new GitError("There is nothing to commit.");
    await this.#git(["add", "--", ...paths]);
    const result = await this.#run({ program: "git", args: ["commit", "--quiet", "--only", "-F", "-", "--", ...paths], cwd: this.#cwd, stdin: message, timeoutMs: 120_000 });
    if (result.code !== 0) throw new GitError(`The commit did not work: ${result.out.trim().split(/\r?\n/).slice(-3).join(" ")}`);
    return this.head();
  }

  /**
   * Undoes one commit with a new commit; nothing is rewritten. When git cannot undo it on its own
   * (later changes build on the same lines), or there is nothing left to undo, the folder is put
   * back as it was and the reason is returned.
   */
  async undo(sha: string, message: string): Promise<{ ok: true; commit: string } | { ok: false; reason: "staged" | "conflict" | "nothing" }> {
    if ((await this.#git(["diff", "--cached", "--quiet"], true)).code !== 0) return { ok: false, reason: "staged" };
    if ((await this.#git(["revert", "--no-commit", sha], true)).code !== 0) {
      await this.#git(["revert", "--abort"], true);
      return { ok: false, reason: "conflict" };
    }
    if ((await this.#git(["diff", "--cached", "--quiet"], true)).code === 0) {
      await this.#git(["revert", "--abort"], true);
      return { ok: false, reason: "nothing" };
    }
    const result = await this.#run({ program: "git", args: ["commit", "--quiet", "-F", "-"], cwd: this.#cwd, stdin: message, timeoutMs: 120_000 });
    if (result.code !== 0) {
      await this.#git(["revert", "--abort"], true);
      throw new GitError(`The commit did not work: ${result.out.trim().split(/\r?\n/).slice(-3).join(" ")}`);
    }
    return { ok: true, commit: await this.head() };
  }

  /** Puts the given files back as they are in the last commit, and removes the ones that were new. */
  async discard(changes: Change[]): Promise<void> {
    const known = changes.filter((change) => change.kind !== "?").map((change) => change.path);
    const fresh = changes.filter((change) => change.kind === "?").map((change) => change.path);
    if (known.length > 0) {
      await this.#git(["reset", "--quiet", "HEAD", "--", ...known], true);
      const stillKnown: string[] = [];
      const added: string[] = [];
      for (const path of known) ((await this.show("HEAD", path)) === null ? added : stillKnown).push(path);
      if (stillKnown.length > 0) await this.#git(["checkout", "--quiet", "HEAD", "--", ...stillKnown]);
      fresh.push(...added);
    }
    if (fresh.length > 0) await this.#git(["clean", "--quiet", "-f", "--", ...fresh]);
  }

  /**
   * Sends one commit to a branch of the remote. Plain push: git itself refuses
   * it when the branch there has commits this one lacks.
   */
  async push(remote: string, sha: string, branch: string): Promise<{ ok: boolean; message: string }> {
    const result = await this.#git(["push", "--porcelain", remote, `${sha}:refs/heads/${branch}`], true, 300_000);
    return { ok: result.code === 0, message: result.out.trim().split(/\r?\n/).slice(-6).join("\n") };
  }
}

/** True for a branch name the console is willing to use. */
export function isBranchName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(value) && !value.includes("..") && !value.endsWith("/") && !value.endsWith(".lock");
}
