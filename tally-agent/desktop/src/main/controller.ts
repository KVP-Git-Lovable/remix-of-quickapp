// DesktopController: everything the desktop application does, independent of
// Electron. The window, the tray and the quit function are passed in, so this
// file is exercised by tests without launching Electron.
//
// The device credential never passes through here: pairing hands the code to
// AgentService, which stores the credential itself. Everything this class
// returns or sends to the window is safe to display.
import type { ActivityEntry } from "../../../src/activity.ts";
import { AGENT_VERSION } from "../../../src/config.ts";
import { AgentError, toAgentError } from "../../../src/errors.ts";
import { localTime, redactText, type Logger } from "../../../src/logger.ts";
import type { LogBuffer, LogEntry } from "../../../src/logSinks.ts";
import type { AgentService, ServiceSettings, TallyCheck } from "../../../src/service.ts";
import { EVENTS, type ConnectionAlert, type DesktopSnapshot, type PairRequest, type Result, type SaveSettingsRequest } from "../shared/ipc.ts";
import type { AutoStart } from "./autostart.ts";
import { ConnectionMonitor, type MonitorOptions } from "./connectionMonitor.ts";
import { ConnectionReporter } from "./connectionReporter.ts";
import type { PreferencesStore, StoredPreferences } from "./preferences.ts";
import type { TrayActions, TrayController } from "./tray.ts";

export interface WindowPort {
  /** Shows the window and brings it to the front. */
  show(): void;
  hide(): void;
  /** Sends a notification to the window. Does nothing when there is no window. */
  send(channel: string, payload: unknown): void;
}

export interface ControllerDeps {
  service: AgentService;
  preferences: PreferencesStore;
  logs: LogBuffer;
  logger: Logger;
  autoStart: AutoStart;
  app: { name: string; version: string; packaged: boolean; dataDir: string; addressBuiltIn?: boolean };
  /** Whether the operating system can encrypt the credential right now. */
  secureStorageAvailable(): boolean | Promise<boolean>;
  window: WindowPort;
  /** Shows an alert outside the window: the Windows notification panel. */
  notify(alert: ConnectionAlert): void;
  /** Waiting times, clock and timers of the connection alerts. Defaults suit the real application. */
  alerts?: Omit<MonitorOptions, "onAlert" | "onChange">;
  /** Ends the process. Called once, after the agent has stopped. */
  quit(): void;
  /** How long Exit waits for a request that is in progress. */
  shutdownTimeoutMs?: number;
}

const SERVICE_KEYS = ["supabaseUrl", "tallyPort", "agentName"] as const;

function failure(raw: unknown): { ok: false; code: string; message: string } {
  const error = toAgentError(raw);
  return { ok: false, code: error.code, message: redactText(error.message) };
}

export class DesktopController {
  #deps: ControllerDeps;
  #monitor: ConnectionMonitor;
  #reporter: ConnectionReporter;
  #tray: TrayController | null = null;
  #quitting: Promise<void> | null = null;
  #readyToQuit = false;
  #secureStorage = false;
  #stopListening: Array<() => void> = [];

  constructor(deps: ControllerDeps) {
    this.#deps = deps;
    this.#monitor = new ConnectionMonitor({
      ...deps.alerts,
      onAlert: (alert) => this.#raise(alert),
      onChange: () => { this.#reporter.changed(); this.#broadcast(); },
    });
    this.#reporter = new ConnectionReporter({
      now: deps.alerts?.now,
      timers: deps.alerts?.timers,
      current: () => (deps.service.getSnapshot().paired ? this.#monitor.report() : null),
      send: (report, timeoutMs) => deps.service.reportConnection(report, timeoutMs),
    });
  }

  /** True once the agent has stopped and the process may end. */
  get readyToQuit(): boolean {
    return this.#readyToQuit;
  }

  readonly trayActions: TrayActions = {
    openDashboard: () => this.#deps.window.show(),
    startAgent: () => { void this.startAgent(); },
    stopAgent: () => { void this.stopAgent(); },
    exit: () => { void this.requestQuit(); },
  };

  attachTray(tray: TrayController): void {
    this.#tray = tray;
    tray.update(this.getSnapshot());
  }

  /** Loads saved state and, when the connector is paired, starts the agent if the user wants that. */
  async init(): Promise<void> {
    const { service, logs, logger, preferences, autoStart, window } = this.#deps;
    await this.#checkSecureStorage();
    await service.init();
    this.#stopListening.push(service.subscribe((snapshot) => {
      this.#reporter.awake();
      this.#monitor.observe(snapshot);
      this.#reporter.changed();
      this.#broadcast();
    }));
    this.#stopListening.push(logs.onEntry((entry) => window.send(EVENTS.log, this.#safeLog(entry))));
    logger.info("Application started", { version: this.#deps.app.version, agent_version: AGENT_VERSION, packaged: this.#deps.app.packaged });

    // Windows is the truth for "start with Windows": the user can change it in Task Manager.
    if (autoStart.available() && preferences.get().startWithWindows !== autoStart.isEnabled()) {
      preferences.update({ startWithWindows: autoStart.isEnabled() });
    }

    const snapshot = service.getSnapshot();
    if (snapshot.configured && snapshot.paired && preferences.get().autoStartAgent) {
      const started = await this.startAgent();
      if (!started.ok) logger.warn("The agent could not be started automatically", { code: started.code, error: started.message });
    } else {
      // Give the dashboard a real TallyPrime status even while the agent is stopped.
      void service.testTally();
    }
    this.#monitor.observe(service.getSnapshot());
    this.#reporter.start();
    this.#broadcast();
  }

  getSnapshot(): DesktopSnapshot {
    const { app, preferences, service, autoStart } = this.#deps;
    const stored = preferences.get();
    const available = autoStart.available();
    return {
      app: { name: app.name, version: app.version, agentVersion: AGENT_VERSION, packaged: app.packaged, dataDir: app.dataDir, addressBuiltIn: app.addressBuiltIn === true },
      secureStorage: this.#secureStorage,
      welcomeDismissed: stored.welcomeDismissed,
      startWithWindowsAvailable: available,
      preferences: {
        autoStartAgent: stored.autoStartAgent,
        startWithWindows: available ? autoStart.isEnabled() : false,
        minimizeToTray: stored.minimizeToTray,
      },
      service: service.getSnapshot(),
      alert: this.#monitor.current(),
    };
  }

  /** Anything but a clear "yes" from the operating system counts as unavailable. */
  async #checkSecureStorage(): Promise<boolean> {
    try {
      this.#secureStorage = (await this.#deps.secureStorageAvailable()) === true;
    } catch {
      this.#secureStorage = false;
    }
    return this.#secureStorage;
  }

  #safeLog(entry: LogEntry): LogEntry {
    // Lines are redacted when they are written; do it again at the boundary to the window.
    return { seq: entry.seq, level: entry.level, line: redactText(entry.line) };
  }

  /** The alert also goes to the log, where its time can be looked up later. */
  #raise(alert: ConnectionAlert): void {
    const { logger, notify } = this.#deps;
    if (alert.state === "restored") this.#reporter.ended(alert.reason);
    logger[alert.state === "restored" ? "info" : "warn"](alert.title, { reason: alert.reason, since: localTime(new Date(alert.since)) });
    try {
      notify(alert);
    } catch (raw) {
      logger.warn("The Windows notification could not be shown", { error: toAgentError(raw).message });
    }
  }

  #broadcast(): void {
    const snapshot = this.getSnapshot();
    this.#deps.window.send(EVENTS.snapshot, snapshot);
    this.#tray?.update(snapshot);
  }

  async #run(action: () => Promise<void>): Promise<Result> {
    try {
      await action();
      return { ok: true };
    } catch (raw) {
      return failure(raw);
    } finally {
      this.#broadcast();
    }
  }

  /**
   * Pairs this computer. The credential QuickApp returns goes from the agent
   * core straight into encrypted storage; this method returns only ok/failed.
   */
  pair(request: PairRequest): Promise<Result> {
    return this.#run(async () => {
      if (!(await this.#checkSecureStorage())) {
        // Fail closed: without encryption the credential would have nowhere safe to go.
        throw new AgentError("token_store_unavailable", "Windows cannot encrypt the credential on this computer, so the connector cannot be paired");
      }
      const options: { agentName: string; supabaseUrl?: string } = { agentName: request.agentName };
      if (request.supabaseUrl) {
        this.#refuseAddressChange(request.supabaseUrl);
        options.supabaseUrl = request.supabaseUrl;
      }
      await this.#deps.service.pair(request.pairingCode, options);
      this.#deps.preferences.update({ welcomeDismissed: true });
      this.#reporter.reset();
      try {
        await this.#deps.service.start();
      } catch (raw) {
        this.#deps.logger.warn("Paired, but the agent could not be started", { error: toAgentError(raw).message });
      }
    });
  }

  /** Removes the credential from this computer. */
  unpair(): Promise<Result> {
    return this.#run(async () => {
      // While the credential still exists: afterwards QuickApp would only see that the connector went silent.
      await this.#reporter.close("connector_disconnected");
      try {
        await this.#deps.service.unpair();
        this.#monitor.reset();
      } finally {
        this.#reporter.reset();
      }
    });
  }

  startAgent(): Promise<Result> {
    return this.#run(() => this.#deps.service.start());
  }

  stopAgent(): Promise<Result> {
    return this.#run(async () => {
      if (!(await this.#deps.service.stop())) {
        throw new AgentError("agent_stopping", "The agent is finishing its current request and will stop when it returns");
      }
    });
  }

  async testTally(): Promise<Result<{ check: TallyCheck }>> {
    try {
      return { ok: true, check: await this.#deps.service.testTally() };
    } catch (raw) {
      return failure(raw);
    }
  }

  listActivity(): ActivityEntry[] {
    return this.#deps.service.getActivity();
  }

  listLogs(afterSeq: number): LogEntry[] {
    return this.#deps.logs.entries(afterSeq).map((entry) => this.#safeLog(entry));
  }

  saveSettings(request: SaveSettingsRequest): Promise<Result> {
    return this.#run(async () => {
      const { service, preferences, autoStart } = this.#deps;
      if (request.startWithWindows === true && !autoStart.available()) {
        throw new AgentError("autostart_unavailable", "Start with Windows can be switched on from the installed application only");
      }
      // Only what actually changed: saving agent settings restarts a running agent.
      const current = service.getSnapshot().settings;
      if (request.supabaseUrl !== undefined) this.#refuseAddressChange(request.supabaseUrl);
      const changed: Partial<ServiceSettings> = {};
      for (const key of SERVICE_KEYS) {
        if (request[key] !== undefined && request[key] !== current[key]) Object.assign(changed, { [key]: request[key] });
      }
      if (Object.keys(changed).length > 0) await service.updateSettings(changed);

      const patch: Partial<StoredPreferences> = {};
      if (request.autoStartAgent !== undefined) patch.autoStartAgent = request.autoStartAgent;
      if (request.minimizeToTray !== undefined) patch.minimizeToTray = request.minimizeToTray;
      if (request.startWithWindows !== undefined && autoStart.available()) {
        if (!autoStart.set(request.startWithWindows)) {
          throw new AgentError("autostart_failed", "Windows did not accept the startup setting");
        }
        patch.startWithWindows = request.startWithWindows;
      }
      if (Object.keys(patch).length > 0) preferences.update(patch);
    });
  }

  /** A build that carries its QuickApp Cloud address does not let the window point it somewhere else. */
  #refuseAddressChange(supabaseUrl: string): void {
    if (this.#deps.app.addressBuiltIn !== true) return;
    if (supabaseUrl === this.#deps.service.getSnapshot().settings.supabaseUrl) return;
    throw new AgentError("address_built_in", "The QuickApp Cloud address is part of this application and cannot be changed here");
  }

  dismissWelcome(): Promise<Result> {
    return this.#run(async () => { this.#deps.preferences.update({ welcomeDismissed: true }); });
  }

  /**
   * The user closed the window. "hide": it went to the tray and the agent keeps
   * running. "quit": the application is exiting. "allow": it is already exiting,
   * so the window may close.
   */
  handleWindowClose(): "hide" | "quit" | "allow" {
    if (this.#readyToQuit) return "allow";
    const { preferences, window, app } = this.#deps;
    if (!this.#quitting && preferences.get().minimizeToTray) {
      window.hide();
      if (!preferences.get().trayNoticeShown) {
        this.#tray?.notifyStillRunning(app.name);
        preferences.update({ trayNoticeShown: true });
      }
      return "hide";
    }
    void this.requestQuit();
    return "quit";
  }

  /** Exit: stop synchronising cleanly, then end the process. Safe to call repeatedly. */
  requestQuit(): Promise<void> {
    this.#quitting ??= (async () => {
      const { service, logger, quit, shutdownTimeoutMs } = this.#deps;
      logger.info("Exiting");
      this.#monitor.dispose();
      try {
        await Promise.all([service.shutdown(shutdownTimeoutMs ?? 10_000), this.#reporter.close("connector_closed")]);
      } catch (raw) {
        logger.error("The agent did not stop cleanly", { error: toAgentError(raw).message });
      }
      for (const stop of this.#stopListening.splice(0)) stop();
      this.#readyToQuit = true;
      this.#tray?.destroy();
      this.#tray = null;
      quit();
    })();
    return this.#quitting;
  }
}
