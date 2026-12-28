// The console's settings, kept in a small file next to the record. Nothing in
// it is a credential.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isBranchName } from "./git.ts";

export interface Settings {
  /** The QuickApp project folder (the one with package.json and testsprite_tests/). */
  projectFolder: string;
  /** The branch approved code is pushed to. */
  mainBranch: string;
  /** The branch with the development code; "" means whatever branch the folder is on. */
  devBranch: string;
  /** The name git has for the server copy of the repository. */
  remote: string;
  /** Where the daily copy of the record goes; "" until one is chosen. */
  backupFolder: string;
}

export const DEFAULT_SETTINGS: Settings = {
  projectFolder: "",
  mainBranch: "tally_connector",
  devBranch: "",
  remote: "origin",
  backupFolder: "",
};

/** The most a fix may be tried again for one failure. */
export const MAX_ROUNDS = 5;
/** TestSprite runs this many cases at a time. */
export const BATCH_SIZE = 3;
/** The read-only build is served here; TestSprite and the read-only check both look at this address. */
export const READONLY_PORT = 8080;

function text(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export function normalise(input: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const source = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const mainBranch = text(source.mainBranch, base.mainBranch).trim();
  const devBranch = text(source.devBranch, base.devBranch).trim();
  const remote = text(source.remote, base.remote).trim();
  return {
    projectFolder: text(source.projectFolder, base.projectFolder).trim().slice(0, 500),
    mainBranch: isBranchName(mainBranch) ? mainBranch : base.mainBranch,
    devBranch: devBranch === "" || isBranchName(devBranch) ? devBranch : base.devBranch,
    remote: /^[A-Za-z0-9._-]{1,60}$/.test(remote) ? remote : base.remote,
    backupFolder: text(source.backupFolder, base.backupFolder).trim().slice(0, 500),
  };
}

export class SettingsStore {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  load(defaults: Partial<Settings> = {}): Settings {
    const base = { ...DEFAULT_SETTINGS, ...defaults };
    if (!existsSync(this.file)) return base;
    try {
      const saved = normalise(JSON.parse(readFileSync(this.file, "utf8")), base);
      // A file saved before a project folder was known does not hide the one found now.
      return saved.projectFolder ? saved : { ...saved, projectFolder: base.projectFolder };
    } catch {
      return base;
    }
  }

  save(settings: Settings): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  }
}

/**
 * The project folder an installed console was built from. The build writes it
 * to a file next to the compiled code (scripts/build.mjs); it counts only while
 * that folder is still the QuickApp project, so on another PC it is ignored.
 */
export function builtFromProject(file: string): string {
  try {
    const folder: unknown = (JSON.parse(readFileSync(file, "utf8")) as { project?: unknown }).project;
    return typeof folder === "string" && looksLikeProject(folder).ok ? folder : "";
  } catch {
    return "";
  }
}

/** True when the folder looks like the QuickApp project. */
export function looksLikeProject(folder: string): { ok: boolean; problem: string } {
  if (!folder) return { ok: false, problem: "No project folder is chosen yet." };
  if (!existsSync(folder)) return { ok: false, problem: `The folder ${folder} does not exist.` };
  for (const needed of ["package.json", "src/App.tsx", "scripts/qa/check-readonly.mjs"]) {
    if (!existsSync(`${folder}/${needed}`)) {
      return { ok: false, problem: `${folder} is not the QuickApp project folder: ${needed} is missing.` };
    }
  }
  return { ok: true, problem: "" };
}
