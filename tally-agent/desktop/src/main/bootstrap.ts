// Electron wiring. This is the only file (with main.ts) that imports Electron:
// it creates the real window, tray, protocol handler and credential store and
// hands them to DesktopController, which holds the behaviour.
import { app, BrowserWindow, ipcMain, Menu, Notification, protocol, safeStorage, session, Tray } from "electron";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { FileActivityStore } from "../../../src/activity.ts";
import { defaultDataDir } from "../../../src/config.ts";
import { toAgentError } from "../../../src/errors.ts";
import { createLogger, type LogSink } from "../../../src/logger.ts";
import { fileLogSink, LogBuffer } from "../../../src/logSinks.ts";
import { FileBacklogStore } from "../../../src/backlog.ts";
import { AgentService, fileConfigSource } from "../../../src/service.ts";
import { FileStateStore } from "../../../src/state.ts";
import { EncryptedFileTokenStore, safeStorageCipher } from "../../../src/tokenStore.ts";
import { readAppConfig, withBuiltInAddress } from "./appConfig.ts";
import { AutoStart } from "./autostart.ts";
import { DesktopController, type WindowPort } from "./controller.ts";
import type { ConnectionAlert } from "../shared/ipc.ts";
import { registerIpc } from "./ipc.ts";
import { FilePreferencesStore } from "./preferences.ts";
import {
  APP_SCHEME, assetHeaders, hardenSession, hardenWebContents, INDEX_URL, isTrustedSender, resolveAsset, secureWebPreferences,
} from "./security.ts";
import { TrayController } from "./tray.ts";

/** Identifies the application to Windows (taskbar grouping, notifications). Matches appId in electron-builder.yml. */
export const APP_ID = "com.quickapp.tallyconnector";

/** Where Windows delivers a click on a notification. Fixed, so that every version answers for the notifications of the one before. */
const TOAST_ACTIVATOR_ID = "{5B0C2B7E-6C0B-4E0B-9B53-6C1B1B7C2F41}";

export interface StartOptions {
  /** Where settings, logs and the encrypted credential live. Defaults to the agent's data directory. */
  dataDir?: string;
  /** Start in the tray without showing the window ("Start with Windows"). */
  hidden?: boolean;
  shutdownTimeoutMs?: number;
  /** How long a connection problem must last before the user is told. */
  alertWaitMs?: number;
  /** Replaces the Windows notification (used by the walk-through test). */
  notify?: (alert: ConnectionAlert) => void;
}

export interface DesktopApp {
  controller: DesktopController;
  service: AgentService;
  window(): BrowserWindow | null;
}

/**
 * Must run before Electron is ready. Returns false when another copy of the
 * application is already running (that copy is brought to the front instead).
 */
export function prepareApp(): boolean {
  protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true } }]);
  app.setAppUserModelId(APP_ID);
  if (process.platform === "win32") app.setToastActivatorCLSID(TOAST_ACTIVATOR_ID);
  return app.requestSingleInstanceLock();
}

export async function startDesktopApp(options: StartOptions = {}): Promise<DesktopApp> {
  await app.whenReady();

  // dist/desktop/src/main -> dist/desktop/src
  const sourceRoot = join(import.meta.dirname, "..");
  const preloadPath = join(sourceRoot, "preload", "preload.cjs");
  const assets = join(sourceRoot, "assets");
  // dist/desktop/app.config.json, written by the build: the QuickApp Cloud address of this build.
  const appConfig = readAppConfig(join(sourceRoot, "..", "app.config.json"));

  const dataDir = options.dataDir ?? defaultDataDir(process.env);
  mkdirSync(dataDir, { recursive: true });
  // The desktop application takes its settings from the settings file only.
  const env = { QTC_DATA_DIR: dataDir };

  const logs = new LogBuffer(1000);
  const sinks: LogSink[] = [logs.sink, fileLogSink(dataDir)];
  if (!app.isPackaged) sinks.push((line) => console.log(line));
  const logger = createLogger({ level: "info", sinks });
  process.on("uncaughtException", (error) => logger.error("Unexpected error", { error: toAgentError(error).message }));
  process.on("unhandledRejection", (reason) => logger.error("Unexpected error", { error: toAgentError(reason).message }));

  const service = new AgentService({
    configSource: withBuiltInAddress(fileConfigSource(env), appConfig.supabaseUrl),
    env,
    // The device credential is encrypted by the operating system (DPAPI on Windows) before it touches the disk.
    tokenStore: new EncryptedFileTokenStore(join(dataDir, "credential.dat"), safeStorageCipher(safeStorage)),
    stateStore: new FileStateStore(join(dataDir, "state.json")),
    activity: new FileActivityStore(join(dataDir, "activity.json")),
    backlog: new FileBacklogStore(join(dataDir, "earlier-records.json")),
    logger,
  });

  // --- window ----------------------------------------------------------------
  let window: BrowserWindow | null = null;

  const createWindow = (show: boolean) => {
    const created = new BrowserWindow({
      width: 1120,
      height: 760,
      minWidth: 940,
      minHeight: 620,
      show: false,
      title: app.name,
      icon: join(assets, "icon.png"),
      backgroundColor: "#f4f5f8",
      autoHideMenuBar: true,
      webPreferences: secureWebPreferences(preloadPath, app.isPackaged),
    });
    window = created;
    created.once("ready-to-show", () => { if (show) created.show(); });
    created.on("close", (event) => {
      if (controller.handleWindowClose() !== "allow") event.preventDefault();
    });
    created.on("closed", () => { if (window === created) window = null; });
    if (!app.isPackaged) {
      created.webContents.on("before-input-event", (_event, input) => {
        if (input.type === "keyDown" && input.key === "F12") created.webContents.toggleDevTools();
      });
    }
    void created.loadURL(INDEX_URL);
  };

  const windowPort: WindowPort = {
    show: () => {
      if (!window || window.isDestroyed()) return createWindow(true);
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    },
    hide: () => { if (window && !window.isDestroyed()) window.hide(); },
    send: (channel, payload) => {
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload);
    },
  };

  const showNotification = (alert: ConnectionAlert) => {
    if (!Notification.isSupported()) {
      logger.warn("Windows notifications are not available on this computer");
      return;
    }
    const notification = new Notification({ title: alert.title, body: alert.message });
    notification.on("failed", (_event, error) => logger.warn("The Windows notification could not be shown", { error }));
    notification.show();
  };
  // Also for a notification that is clicked much later in the notification panel.
  if (process.platform === "win32") Notification.handleActivation(() => windowPort.show());

  const controller = new DesktopController({
    service,
    preferences: new FilePreferencesStore(join(dataDir, "desktop.json")),
    logs,
    logger,
    autoStart: new AutoStart(app),
    app: { name: app.name, version: app.getVersion(), packaged: app.isPackaged, dataDir, addressBuiltIn: appConfig.supabaseUrl !== "" },
    secureStorageAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
    window: windowPort,
    notify: options.notify ?? showNotification,
    alerts: { waitMs: options.alertWaitMs },
    quit: () => app.quit(),
    shutdownTimeoutMs: options.shutdownTimeoutMs,
  });

  // --- security ----------------------------------------------------------------
  Menu.setApplicationMenu(null);
  hardenSession(session.defaultSession, !app.isPackaged);
  app.on("web-contents-created", (_event, contents) => hardenWebContents(contents));
  protocol.handle(APP_SCHEME, async (request) => {
    if (request.method !== "GET") return new Response(null, { status: 405 });
    const asset = resolveAsset(sourceRoot, request.url);
    if (!asset) return new Response(null, { status: 404 });
    try {
      return new Response(await readFile(asset.path), { headers: assetHeaders(asset.contentType) });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  registerIpc(ipcMain, controller, (event) =>
    isTrustedSender(event, window && !window.isDestroyed() ? window.webContents.id : null));

  // --- lifecycle ---------------------------------------------------------------
  app.on("second-instance", () => windowPort.show());
  // Closing the window keeps the application in the tray; only Exit ends it.
  app.on("window-all-closed", () => { /* stay running */ });
  app.on("before-quit", (event) => {
    if (controller.readyToQuit) return;
    event.preventDefault();
    void controller.requestQuit();
  });

  await controller.init();

  controller.attachTray(new TrayController({
    createTray: () => new Tray(join(assets, "tray.ico")),
    buildMenu: (template) => Menu.buildFromTemplate(template),
    actions: controller.trayActions,
  }));

  createWindow(!options.hidden);
  return { controller, service, window: () => window };
}
