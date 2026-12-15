// The contract between the main process and the window.
//
// Everything that crosses this boundary is listed here. Nothing in it is a
// credential: the device token stays in the main process, and the pairing code
// travels one way only (window -> main) and is never sent back.
import type { ActivityEntry } from "../../../src/activity.ts";
import type { LogEntry } from "../../../src/logSinks.ts";
import type { ServiceSettings, ServiceSnapshot, TallyCheck } from "../../../src/service.ts";

/** Requests: window -> main, each answered once. */
export const CHANNELS = {
  getSnapshot: "qtc:get-snapshot",
  pair: "qtc:pair",
  unpair: "qtc:unpair",
  startAgent: "qtc:start-agent",
  stopAgent: "qtc:stop-agent",
  testTally: "qtc:test-tally",
  listActivity: "qtc:list-activity",
  listLogs: "qtc:list-logs",
  saveSettings: "qtc:save-settings",
  dismissWelcome: "qtc:dismiss-welcome",
} as const;

/** Notifications: main -> window. */
export const EVENTS = {
  snapshot: "qtc:snapshot",
  log: "qtc:log",
} as const;

export interface DesktopPreferences {
  /** Start synchronising as soon as the application opens. */
  autoStartAgent: boolean;
  /** Open the application when the user signs in to Windows. */
  startWithWindows: boolean;
  /** Closing the window keeps the application (and the agent) running in the tray. */
  minimizeToTray: boolean;
}

export interface DesktopSnapshot {
  app: {
    name: string;
    version: string;
    agentVersion: string;
    /** false when run from source (development). */
    packaged: boolean;
    dataDir: string;
    /** true when this build knows its QuickApp Cloud address: the window then never asks for it. */
    addressBuiltIn: boolean;
  };
  /** Whether the operating system can encrypt the credential. Pairing is refused without it. */
  secureStorage: boolean;
  welcomeDismissed: boolean;
  /** "Start with Windows" can only be set from the installed application. */
  startWithWindowsAvailable: boolean;
  preferences: DesktopPreferences;
  service: ServiceSnapshot;
}

export interface PairRequest {
  pairingCode: string;
  agentName: string;
  /** "" to use the address the application already has (built in, or from its settings). */
  supabaseUrl: string;
}

export type SaveSettingsRequest = Partial<ServiceSettings & DesktopPreferences>;

export type Result<T = unknown> = ({ ok: true } & T) | { ok: false; code: string; message: string };

/** What the preload script exposes to the window as `window.qtc`. */
export interface DesktopApi {
  getSnapshot(): Promise<DesktopSnapshot>;
  onSnapshot(listener: (snapshot: DesktopSnapshot) => void): () => void;
  pair(request: PairRequest): Promise<Result>;
  unpair(): Promise<Result>;
  startAgent(): Promise<Result>;
  stopAgent(): Promise<Result>;
  testTally(): Promise<Result<{ check: TallyCheck }>>;
  listActivity(): Promise<ActivityEntry[]>;
  listLogs(afterSeq: number): Promise<LogEntry[]>;
  onLog(listener: (entry: LogEntry) => void): () => void;
  saveSettings(request: SaveSettingsRequest): Promise<Result>;
  dismissWelcome(): Promise<Result>;
}
