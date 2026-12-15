// Test doubles for the desktop application. Electron itself is never loaded:
// the window, tray, login-item and IPC objects are small fakes, and QuickApp
// and TallyPrime are the in-memory doubles from the agent's own tests.
import assert from "node:assert/strict";
import { MemoryActivityStore } from "../../src/activity.ts";
import { LogBuffer } from "../../src/logSinks.ts";
import { createLogger } from "../../src/logger.ts";
import { AgentService, memoryConfigSource } from "../../src/service.ts";
import { MemoryStateStore } from "../../src/state.ts";
import { MemoryTokenStore, type TokenStore } from "../../src/tokenStore.ts";
import { FakeBackend, FakeTally } from "../../test/helpers.ts";
import { withBuiltInAddress } from "../src/main/appConfig.ts";
import { AutoStart, type LoginItemApp } from "../src/main/autostart.ts";
import { DesktopController } from "../src/main/controller.ts";
import { MemoryPreferencesStore, type StoredPreferences } from "../src/main/preferences.ts";
import type { IpcEventLike } from "../src/main/security.ts";
import type { DesktopSnapshot } from "../src/shared/ipc.ts";

/** A sleep the test controls: the agent loop waits until release() or until it is aborted. */
export function gate() {
  let waiters: Array<() => void> = [];
  const sleeps: number[] = [];
  return {
    sleeps,
    sleep: (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
      sleeps.push(ms);
      if (signal?.aborted) return resolve();
      waiters.push(resolve);
      signal?.addEventListener("abort", () => resolve(), { once: true });
    }),
    release() { const current = waiters; waiters = []; current.forEach((resolve) => resolve()); },
  };
}

export async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for: ${what}`);
}

export class FakeWindow {
  visible = true;
  shown = 0;
  hidden = 0;
  sent: Array<{ channel: string; payload: unknown }> = [];
  show = () => { this.visible = true; this.shown += 1; };
  hide = () => { this.visible = false; this.hidden += 1; };
  send = (channel: string, payload: unknown) => { this.sent.push({ channel, payload }); };
  snapshots(): DesktopSnapshot[] {
    return this.sent.filter((item) => item.channel === "qtc:snapshot").map((item) => item.payload as DesktopSnapshot);
  }
  lastSnapshot(): DesktopSnapshot {
    const all = this.snapshots();
    assert.ok(all.length > 0, "no snapshot was sent to the window");
    return all[all.length - 1];
  }
}

export class FakeLoginApp implements LoginItemApp {
  isPackaged: boolean;
  openAtLogin = false;
  calls: Array<{ openAtLogin: boolean; args?: string[] }> = [];
  constructor(isPackaged = true) { this.isPackaged = isPackaged; }
  getLoginItemSettings() { return { openAtLogin: this.openAtLogin }; }
  setLoginItemSettings(settings: { openAtLogin: boolean; args?: string[] }) {
    this.calls.push(settings);
    this.openAtLogin = settings.openAtLogin;
  }
}

export interface SetupOptions {
  config?: Record<string, unknown>;
  /** The QuickApp Cloud address built into the application, as in an installed copy. */
  builtInAddress?: string;
  preferences?: Partial<StoredPreferences>;
  secureStorage?: boolean | (() => boolean | Promise<boolean>);
  packaged?: boolean;
  tokenStore?: TokenStore;
  shutdownTimeoutMs?: number;
}

/** A controller wired to in-memory everything. Nothing touches the disk or the network. */
export function setupDesktop(options: SetupOptions = {}) {
  const backend = new FakeBackend();
  const tally = new FakeTally();
  const tokenStore = options.tokenStore ?? new MemoryTokenStore();
  const stateStore = new MemoryStateStore();
  const builtIn = options.builtInAddress ?? "";
  /** What is in the settings file. */
  const stored = memoryConfigSource(options.config ?? (builtIn ? {} : { supabaseUrl: "https://example.supabase.co" }));
  const configSource = withBuiltInAddress(stored, builtIn);
  const logs = new LogBuffer(500);
  const logger = createLogger({ level: "debug", sinks: [logs.sink] });
  const clock = gate();
  const service = new AgentService({
    configSource, env: {}, tokenStore, stateStore, logger, activity: new MemoryActivityStore(),
    fetch: backend.fetch, tallyFetch: tally.fetch, sleep: clock.sleep,
    now: () => new Date("2026-12-10T10:00:00.000Z"),
  });
  const window = new FakeWindow();
  const loginApp = new FakeLoginApp(options.packaged ?? true);
  const preferences = new MemoryPreferencesStore(options.preferences);
  const quits: string[] = [];
  const secure = options.secureStorage ?? true;
  const controller = new DesktopController({
    service, preferences, logs, logger,
    autoStart: new AutoStart(loginApp, "win32"),
    app: { name: "QuickApp Tally Connector", version: "0.4.0", packaged: options.packaged ?? true, dataDir: "C:\\data", addressBuiltIn: builtIn !== "" },
    secureStorageAvailable: typeof secure === "function" ? secure : () => secure,
    window,
    quit: () => { quits.push(service.getSnapshot().running ? "quit while running" : "quit after stop"); },
    shutdownTimeoutMs: options.shutdownTimeoutMs,
  });
  return { backend, tally, tokenStore, stateStore, configSource, stored, logs, logger, clock, service, window, loginApp, preferences, quits, controller };
}

export const WINDOW_ID = 7;

/** An IPC event as Electron delivers it from the application's own window. */
export function trustedEvent(): IpcEventLike {
  return { sender: { id: WINDOW_ID }, senderFrame: { url: "app://ui/renderer/index.html", parent: null } };
}

export type IpcListener = (event: IpcEventLike, payload?: unknown) => unknown;

export class FakeIpcMain {
  handlers = new Map<string, IpcListener>();
  handle(channel: string, listener: IpcListener) {
    assert.equal(this.handlers.has(channel), false, `duplicate handler for ${channel}`);
    this.handlers.set(channel, listener);
  }
  removeHandler(channel: string) { this.handlers.delete(channel); }
  /** Like ipcRenderer.invoke: the returned promise rejects when the handler throws. */
  async invoke(channel: string, payload?: unknown, event: IpcEventLike = trustedEvent()): Promise<any> {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler registered for '${channel}'`);
    return handler(event, payload);
  }
}
