// Preload script: the only bridge between the window and the main process.
//
// It runs sandboxed and exposes a small, fixed set of functions as
// `window.qtc`. The window never receives ipcRenderer, an event object, or any
// Node.js API, and it can only reach the channels listed below.
//
// A sandboxed preload cannot load other local files, so the channel names are
// repeated here; test/preload.test.ts checks they match src/shared/ipc.ts.
const { contextBridge, ipcRenderer } = require("electron") as typeof import("electron");

type Api = import("../shared/ipc.ts").DesktopApi;

const CHANNELS = {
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

const EVENTS = {
  snapshot: "qtc:snapshot",
  log: "qtc:log",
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
  pair: (request) => ipcRenderer.invoke(CHANNELS.pair, request),
  unpair: () => ipcRenderer.invoke(CHANNELS.unpair),
  startAgent: () => ipcRenderer.invoke(CHANNELS.startAgent),
  stopAgent: () => ipcRenderer.invoke(CHANNELS.stopAgent),
  testTally: () => ipcRenderer.invoke(CHANNELS.testTally),
  listActivity: () => ipcRenderer.invoke(CHANNELS.listActivity),
  listLogs: (afterSeq) => ipcRenderer.invoke(CHANNELS.listLogs, afterSeq),
  onLog: (listener) => subscribe(EVENTS.log, listener),
  saveSettings: (request) => ipcRenderer.invoke(CHANNELS.saveSettings, request),
  dismissWelcome: () => ipcRenderer.invoke(CHANNELS.dismissWelcome),
};

contextBridge.exposeInMainWorld("qtc", api);
