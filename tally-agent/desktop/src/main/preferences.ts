// Preferences of the desktop application itself (not of the agent): kept in
// <dataDir>/desktop.json. Nothing here is a secret.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface StoredPreferences {
  autoStartAgent: boolean;
  minimizeToTray: boolean;
  /** What the user asked for. The operating system setting is the truth: see autostart.ts. */
  startWithWindows: boolean;
  welcomeDismissed: boolean;
  /** The "still running in the tray" notice is shown once. */
  trayNoticeShown: boolean;
}

export const DEFAULT_PREFERENCES: StoredPreferences = {
  autoStartAgent: true,
  minimizeToTray: true,
  startWithWindows: false,
  welcomeDismissed: false,
  trayNoticeShown: false,
};

export interface PreferencesStore {
  get(): StoredPreferences;
  update(patch: Partial<StoredPreferences>): StoredPreferences;
}

function clean(input: unknown): StoredPreferences {
  const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_PREFERENCES };
  for (const key of Object.keys(DEFAULT_PREFERENCES) as Array<keyof StoredPreferences>) {
    if (typeof source[key] === "boolean") out[key] = source[key] as boolean;
  }
  return out;
}

export class MemoryPreferencesStore implements PreferencesStore {
  #value: StoredPreferences;
  constructor(initial: Partial<StoredPreferences> = {}) { this.#value = clean(initial); }
  get(): StoredPreferences { return { ...this.#value }; }
  update(patch: Partial<StoredPreferences>): StoredPreferences {
    this.#value = clean({ ...this.#value, ...patch });
    return this.get();
  }
}

/** A missing or damaged file means the defaults. */
export class FilePreferencesStore implements PreferencesStore {
  #path: string;
  #value: StoredPreferences;

  constructor(path: string) {
    this.#path = path;
    try {
      this.#value = clean(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      this.#value = { ...DEFAULT_PREFERENCES };
    }
  }

  get(): StoredPreferences { return { ...this.#value }; }

  update(patch: Partial<StoredPreferences>): StoredPreferences {
    this.#value = clean({ ...this.#value, ...patch });
    mkdirSync(dirname(this.#path), { recursive: true });
    writeFileSync(`${this.#path}.tmp`, `${JSON.stringify(this.#value, null, 2)}\n`, "utf8");
    renameSync(`${this.#path}.tmp`, this.#path);
    return this.get();
  }
}
