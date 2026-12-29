// Preload script: the only bridge between the window and the main process.
//
// It runs sandboxed and exposes a small, fixed set of functions as
// `window.qac`. The window never receives ipcRenderer, an event object, or any
// Node.js API, and it can only reach the channels listed below.
//
// A sandboxed preload cannot load other local files, so the channel names are
// repeated here; test/ipc.test.ts checks they match src/shared/ipc.ts.
const { contextBridge, ipcRenderer } = require("electron") as typeof import("electron");

type Api = import("../shared/ipc.ts").ConsoleApi;

const CHANNELS = {
  getSnapshot: "qac:get-snapshot",
  refresh: "qac:refresh",
  chooseFolder: "qac:choose-folder",
  saveSettings: "qac:save-settings",
  backupNow: "qac:backup-now",
  searchRecords: "qac:search-records",
  exportRecords: "qac:export-records",
  runCheck: "qac:run-check",
  answerCheck: "qac:answer-check",
  stopCheck: "qac:stop-check",
  stopDatabase: "qac:stop-database",
  decide: "qac:decide",
  answerFix: "qac:answer-fix",
  openEvidence: "qac:open-evidence",
  previewPush: "qac:preview-push",
  confirmPush: "qac:confirm-push",
  chooseFix: "qac:choose-fix",
} as const;

const EVENTS = {
  snapshot: "qac:snapshot",
} as const;

/** Passes on the payload only: the listener never sees the IPC event. */
function subscribe(channel: string, listener: (payload: any) => void): () => void {
  const wrapped = (_event: unknown, payload: unknown) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => { ipcRenderer.removeListener(channel, wrapped); };
}

const api: Api = {
  getSnapshot: () => ipcRenderer.invoke(CHANNELS.getSnapshot),
  onSnapshot: (listener) => subscribe(EVENTS.snapshot, listener),
  refresh: () => ipcRenderer.invoke(CHANNELS.refresh),
  chooseFolder: (kind) => ipcRenderer.invoke(CHANNELS.chooseFolder, kind),
  saveSettings: (settings) => ipcRenderer.invoke(CHANNELS.saveSettings, settings),
  backupNow: () => ipcRenderer.invoke(CHANNELS.backupNow),
  searchRecords: (request) => ipcRenderer.invoke(CHANNELS.searchRecords, request),
  exportRecords: (request) => ipcRenderer.invoke(CHANNELS.exportRecords, request),
  runCheck: () => ipcRenderer.invoke(CHANNELS.runCheck),
  answerCheck: (answer) => ipcRenderer.invoke(CHANNELS.answerCheck, answer),
  stopCheck: () => ipcRenderer.invoke(CHANNELS.stopCheck),
  stopDatabase: () => ipcRenderer.invoke(CHANNELS.stopDatabase),
  decide: (request) => ipcRenderer.invoke(CHANNELS.decide, request),
  answerFix: (answer) => ipcRenderer.invoke(CHANNELS.answerFix, answer),
  openEvidence: (request) => ipcRenderer.invoke(CHANNELS.openEvidence, request),
  previewPush: () => ipcRenderer.invoke(CHANNELS.previewPush),
  confirmPush: (request) => ipcRenderer.invoke(CHANNELS.confirmPush, request),
  chooseFix: (request) => ipcRenderer.invoke(CHANNELS.chooseFix, request),
};

contextBridge.exposeInMainWorld("qac", api);
