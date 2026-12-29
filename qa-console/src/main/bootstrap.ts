// Electron wiring. This is the only file (with main.ts) that imports Electron:
// it creates the real window, the folder pickers and the protocol handler and
// hands them to ConsoleController, which holds the behaviour.
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from "electron";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createRunner } from "../core/exec.ts";
import { evidenceRoot } from "../core/playwright.ts";
import { builtFromProject, looksLikeProject } from "../core/settings.ts";
import { ConsoleController, type ControllerPorts } from "./controller.ts";
import { registerIpc } from "./ipc.ts";
import {
  APP_SCHEME, assetHeaders, hardenSession, hardenWebContents, INDEX_URL, isTrustedSender, resolveAsset, secureWebPreferences,
} from "./security.ts";

/** Identifies the console to Windows (taskbar grouping). Matches appId in electron-builder.yml. */
export const APP_ID = "com.quickapp.qaconsole";

export interface StartOptions {
  /** Where the record, the settings and the evidence of failed runs live. Defaults to "QuickApp QA Console" in the user's own folder. */
  dataFolder?: string;
  /** The project folder to start with when none is saved yet. */
  projectFolder?: string;
  /** Create the window without showing it (used by the walk-through test). */
  hidden?: boolean;
  /**
   * Stand-ins for the outside programs. Only scripts/smoke-main.mjs passes one, for the walk-through
   * of the final Approve on a throwaway project that has no Playwright; the console itself never does.
   */
  standIns?: Pick<ControllerPorts, "playwright" | "stack" | "agents" | "claude">;
}

export interface ConsoleApp {
  controller: ConsoleController;
  window(): BrowserWindow | null;
}

/**
 * Must run before Electron is ready. Returns false when another copy of the
 * console is already running (that copy is brought to the front instead).
 */
export function prepareApp(): boolean {
  protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true } }]);
  app.setAppUserModelId(APP_ID);
  return app.requestSingleInstanceLock();
}

/** The record is kept in the user's own folder, not in the project and not where an uninstall would remove it. */
export function defaultDataFolder(env: NodeJS.ProcessEnv = process.env): string {
  return env.QAC_DATA_DIR?.trim() || join(homedir(), "QuickApp QA Console");
}

/**
 * When run from source, the console sits in qa-console/ inside the project it
 * checks. The installed console starts with the project it was built from.
 */
function projectAroundSource(): string {
  // dist/src/main -> dist/built-from.json
  if (app.isPackaged) return builtFromProject(join(import.meta.dirname, "..", "..", "built-from.json"));
  const candidate = resolve(app.getAppPath(), "..");
  return looksLikeProject(candidate).ok ? candidate : "";
}

export async function startConsole(options: StartOptions = {}): Promise<ConsoleApp> {
  await app.whenReady();

  // dist/src/main -> dist/src
  const sourceRoot = join(import.meta.dirname, "..");
  const preloadPath = join(sourceRoot, "preload", "preload.cjs");
  const assets = join(sourceRoot, "assets");

  const dataFolder = options.dataFolder ?? defaultDataFolder();
  mkdirSync(dataFolder, { recursive: true });

  let window: BrowserWindow | null = null;
  const secrets: string[] = [];

  const controller = new ConsoleController({
    app: { name: app.name, version: app.getVersion(), packaged: app.isPackaged },
    dataFolder,
    defaultProjectFolder: options.projectFolder ?? (process.env.QAC_PROJECT?.trim() || projectAroundSource()),
    runner: createRunner(() => secrets),
    secrets,
    send: (channel, payload) => {
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload);
    },
    pickFolder: async (title, startAt) => {
      const picked = await dialog.showOpenDialog({
        title, defaultPath: startAt && existsSync(startAt) ? startAt : undefined, properties: ["openDirectory", "createDirectory"],
      });
      return picked.canceled || picked.filePaths.length === 0 ? null : picked.filePaths[0];
    },
    saveFile: async (suggestedName, content) => {
      const picked = await dialog.showSaveDialog({ title: "Save the records", defaultPath: join(app.getPath("documents"), suggestedName) });
      if (picked.canceled || !picked.filePath) return null;
      writeFileSync(picked.filePath, content, "utf8");
      return picked.filePath;
    },
    // Only paths the controller built from its own evidence folder come here.
    openPath: (path) => shell.openPath(path),
    ...options.standIns,
  });

  const createWindow = (show: boolean) => {
    const created = new BrowserWindow({
      width: 1360,
      height: 860,
      minWidth: 1040,
      minHeight: 640,
      show: false,
      title: app.name,
      icon: join(assets, "icon.png"),
      backgroundColor: "#f3f5fa",
      autoHideMenuBar: true,
      webPreferences: secureWebPreferences(preloadPath, app.isPackaged),
    });
    // A practice run (scripts/practice.mjs) says so in the title bar, so that it is not taken for the real console.
    if (process.env.QAC_PRACTICE === "1") {
      created.on("page-title-updated", (event) => event.preventDefault());
      created.setTitle(`${app.name} (practice copy: nothing here reaches GitHub)`);
    }
    window = created;
    created.once("ready-to-show", () => { if (show) created.show(); });
    created.on("closed", () => { if (window === created) window = null; });
    if (!app.isPackaged) {
      created.webContents.on("before-input-event", (_event, input) => {
        if (input.type === "keyDown" && input.key === "F12") created.webContents.toggleDevTools();
      });
    }
    void created.loadURL(INDEX_URL);
  };

  // --- security ----------------------------------------------------------------
  Menu.setApplicationMenu(null);
  hardenSession(session.defaultSession, !app.isPackaged);
  app.on("web-contents-created", (_event, contents) => hardenWebContents(contents));
  protocol.handle(APP_SCHEME, async (request) => {
    if (request.method !== "GET") return new Response(null, { status: 405 });
    const asset = resolveAsset(sourceRoot, request.url, evidenceRoot(dataFolder));
    if (!asset) return new Response(null, { status: 404 });
    try {
      // A video is asked for in pieces (Range): the player needs that to start and to jump.
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") ?? "");
      if (range) {
        const size = (await stat(asset.path)).size;
        const from = Number(range[1]);
        const to = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1, from + 8 * 1024 * 1024 - 1);
        if (from >= size || to < from) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
        const handle = await open(asset.path, "r");
        try {
          const piece = Buffer.alloc(to - from + 1);
          await handle.read(piece, 0, piece.length, from);
          return new Response(piece, {
            status: 206,
            headers: { ...assetHeaders(asset.contentType), "Content-Range": `bytes ${from}-${to}/${size}`, "Accept-Ranges": "bytes", "Content-Length": String(piece.length) },
          });
        } finally {
          await handle.close();
        }
      }
      return new Response(await readFile(asset.path), { headers: { ...assetHeaders(asset.contentType), "Accept-Ranges": "bytes" } });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  registerIpc(ipcMain, controller, (event) =>
    isTrustedSender(event, window && !window.isDestroyed() ? window.webContents.id : null));

  // --- lifecycle ---------------------------------------------------------------
  app.on("second-instance", () => {
    if (!window || window.isDestroyed()) return createWindow(true);
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  let closing = false;
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (closing) return;
    // What the console started (a run, the trace viewer, the local test database) ends with it.
    event.preventDefault();
    closing = true;
    void controller.shutDown().finally(() => app.quit());
  });

  await controller.init();
  createWindow(!options.hidden);
  return { controller, window: () => window };
}
