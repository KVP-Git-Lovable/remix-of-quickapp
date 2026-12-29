// IPC handlers: the only way the window can ask the main process for anything.
//
// Every request is checked twice before it reaches the controller:
//   1. who sent it (the console's own window, top frame, own page);
//   2. what it contains (validated and rebuilt; unknown fields are dropped).
// No handler returns a credential, and there is none that could.
import { CHANNELS, type Result } from "../shared/ipc.ts";
import {
  validateAnswer, validateDecide, validateEvidence, validateExport, validateFolderKind, validateFixChoice, validatePush, validateSearch, validateSettings,
} from "../shared/validate.ts";
import type { ConsoleController } from "./controller.ts";
import type { IpcEventLike } from "./security.ts";

export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcEventLike, payload?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

const invalid = (message: string): Result => ({ ok: false, message });

/** Registers the handlers and returns a function that removes them. */
export function registerIpc(
  ipcMain: IpcMainLike,
  controller: ConsoleController,
  isTrusted: (event: IpcEventLike) => boolean,
): () => void {
  const handlers: Record<string, (payload: unknown) => unknown> = {
    [CHANNELS.getSnapshot]: () => controller.getSnapshot(),
    [CHANNELS.refresh]: () => controller.refresh(true, true),
    [CHANNELS.chooseFolder]: (payload) => {
      const kind = validateFolderKind(payload);
      return kind.ok ? controller.chooseFolder(kind.value) : invalid(kind.message);
    },
    [CHANNELS.saveSettings]: (payload) => {
      const settings = validateSettings(payload);
      return settings.ok ? controller.saveSettings(settings.value) : invalid(settings.message);
    },
    [CHANNELS.backupNow]: () => controller.backupNow(),
    [CHANNELS.searchRecords]: (payload) => {
      const request = validateSearch(payload);
      return request.ok ? controller.searchRecords(request.value) : [];
    },
    [CHANNELS.exportRecords]: (payload) => {
      const request = validateExport(payload);
      return request.ok ? controller.exportRecords(request.value) : invalid(request.message);
    },
    [CHANNELS.runCheck]: () => controller.runCheck(),
    [CHANNELS.answerCheck]: (payload) => {
      const answer = validateAnswer(payload);
      return answer.ok ? controller.answerCheck(answer.value) : invalid(answer.message);
    },
    [CHANNELS.stopCheck]: () => controller.stopCheck(),
    [CHANNELS.stopDatabase]: () => controller.stopDatabase(),
    [CHANNELS.openEvidence]: (payload) => {
      const request = validateEvidence(payload);
      return request.ok ? controller.openEvidence(request.value) : invalid(request.message);
    },
    [CHANNELS.decide]: (payload) => {
      const request = validateDecide(payload);
      return request.ok ? controller.decide(request.value) : invalid(request.message);
    },
    [CHANNELS.answerFix]: (payload) => {
      const answer = validateAnswer(payload);
      return answer.ok ? controller.answerFix(answer.value) : invalid(answer.message);
    },
    [CHANNELS.previewPush]: () => controller.previewPush(),
    [CHANNELS.confirmPush]: (payload) => {
      const request = validatePush(payload);
      return request.ok ? controller.confirmPush(request.value) : invalid(request.message);
    },
    [CHANNELS.chooseFix]: (payload) => {
      const request = validateFixChoice(payload);
      return request.ok ? controller.chooseFix(request.value) : invalid(request.message);
    },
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
