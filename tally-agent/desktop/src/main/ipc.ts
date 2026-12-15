// IPC handlers: the only way the window can ask the main process for anything.
//
// Every request is checked twice before it reaches the controller:
//   1. who sent it (the application's own window, top frame, own page);
//   2. what it contains (validated and rebuilt; unknown fields are refused).
// No handler returns a credential, and there is none that could.
import { CHANNELS, type Result } from "../shared/ipc.ts";
import { validateAfterSeq, validatePairRequest, validateSettingsRequest } from "../shared/validate.ts";
import type { DesktopController } from "./controller.ts";
import type { IpcEventLike } from "./security.ts";

export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcEventLike, payload?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

const invalid = (message: string): Result => ({ ok: false, code: "invalid_request", message });

/** Registers the handlers and returns a function that removes them. */
export function registerIpc(
  ipcMain: IpcMainLike,
  controller: DesktopController,
  isTrusted: (event: IpcEventLike) => boolean,
): () => void {
  const handlers: Record<string, (payload: unknown) => unknown> = {
    [CHANNELS.getSnapshot]: () => controller.getSnapshot(),
    [CHANNELS.pair]: (payload) => {
      const request = validatePairRequest(payload);
      return request.ok ? controller.pair(request.value) : invalid(request.message);
    },
    [CHANNELS.unpair]: () => controller.unpair(),
    [CHANNELS.startAgent]: () => controller.startAgent(),
    [CHANNELS.stopAgent]: () => controller.stopAgent(),
    [CHANNELS.testTally]: () => controller.testTally(),
    [CHANNELS.listActivity]: () => controller.listActivity(),
    [CHANNELS.listLogs]: (payload) => controller.listLogs(validateAfterSeq(payload)),
    [CHANNELS.saveSettings]: (payload) => {
      const request = validateSettingsRequest(payload);
      return request.ok ? controller.saveSettings(request.value) : invalid(request.message);
    },
    [CHANNELS.dismissWelcome]: () => controller.dismissWelcome(),
  };

  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, payload) => {
      if (!isTrusted(event)) throw new Error("Request refused");
      return handler(payload);
    });
  }
  return () => {
    for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
  };
}
