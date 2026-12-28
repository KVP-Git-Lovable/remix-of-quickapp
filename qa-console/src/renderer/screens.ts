// The list of screens. A screen adds itself here; the shell (renderer.ts) draws
// the side bar and the screen that is open.
import type { ConsoleApi, ConsoleSnapshot } from "../shared/ipc.ts";
import type { IconName } from "./dom.ts";

export interface Shell {
  api: ConsoleApi;
  /** Draws the open screen again. */
  redraw(): void;
  /** Shows a message under the header until the next one. */
  say(tone: "ok" | "warn" | "bad", text: string): void;
  open(screen: string): void;
}

export interface Screen {
  id: string;
  label: string;
  /** One line under the title of the open screen. */
  hint: string;
  icon: IconName;
  /** The part of the side bar it is listed in: the workflow, or the record and set-up. */
  group: "work" | "keep";
  order: number;
  render(snapshot: ConsoleSnapshot, shell: Shell): HTMLElement;
  /** A small count next to the label ("" for none). */
  badge?(snapshot: ConsoleSnapshot): string;
  /** "good" for a count that is good news; red otherwise. */
  badgeKind?: "good";
  /** Called when the screen is opened. */
  opened?(shell: Shell): void;
}

export const screens: Screen[] = [];

export function addScreen(screen: Screen): void {
  screens.push(screen);
  screens.sort((a, b) => a.order - b.order);
}

/** Runs a request and reports a refusal in the header. */
export async function ask(shell: Shell, request: Promise<{ ok: boolean; message?: string }>, done = ""): Promise<boolean> {
  try {
    const result = await request;
    if (!result.ok) {
      shell.say("bad", result.message ?? "That did not work.");
      return false;
    }
    if (done) shell.say("ok", done);
    return true;
  } catch (error) {
    shell.say("bad", error instanceof Error ? error.message : String(error));
    return false;
  }
}
