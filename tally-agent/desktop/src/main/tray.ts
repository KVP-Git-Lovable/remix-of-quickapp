// System tray: the application keeps running here when its window is closed.
// No Electron import: the tray and menu objects are created by the caller.
import type { DesktopSnapshot } from "../shared/ipc.ts";
import { agentStatus, canStart, canStop, trayTooltip } from "../shared/view.ts";

export interface TrayActions {
  openDashboard(): void;
  startAgent(): void;
  stopAgent(): void;
  exit(): void;
}

export interface TrayMenuItem {
  id?: string;
  label?: string;
  type?: "normal" | "separator";
  enabled?: boolean;
  click?: () => void;
}

export function trayMenuTemplate(snapshot: DesktopSnapshot, actions: TrayActions): TrayMenuItem[] {
  return [
    { id: "status", label: `Agent: ${agentStatus(snapshot).label}`, enabled: false },
    { type: "separator" },
    { id: "open", label: "Open Dashboard", click: () => actions.openDashboard() },
    { id: "start", label: "Start Agent", enabled: canStart(snapshot), click: () => actions.startAgent() },
    { id: "stop", label: "Stop Agent", enabled: canStop(snapshot), click: () => actions.stopAgent() },
    { type: "separator" },
    { id: "exit", label: "Exit", click: () => actions.exit() },
  ];
}

export interface TrayLike {
  setToolTip(text: string): void;
  setContextMenu(menu: unknown): void;
  on(event: "click" | "double-click", listener: () => void): unknown;
  displayBalloon?(options: { title: string; content: string; iconType?: "info" }): void;
  destroy(): void;
}

export interface TrayDeps {
  createTray(): TrayLike;
  buildMenu(template: TrayMenuItem[]): unknown;
  actions: TrayActions;
}

export class TrayController {
  #tray: TrayLike | null;
  #deps: TrayDeps;
  #signature = "";

  constructor(deps: TrayDeps) {
    this.#deps = deps;
    this.#tray = deps.createTray();
    this.#tray.on("click", () => deps.actions.openDashboard());
    this.#tray.on("double-click", () => deps.actions.openDashboard());
  }

  /** Rebuilds the menu when something it shows has changed. */
  update(snapshot: DesktopSnapshot): void {
    if (!this.#tray) return;
    const template = trayMenuTemplate(snapshot, this.#deps.actions);
    const tooltip = trayTooltip(snapshot);
    const signature = JSON.stringify([tooltip, template.map((item) => [item.id, item.label, item.enabled])]);
    if (signature === this.#signature) return;
    this.#signature = signature;
    this.#tray.setToolTip(tooltip);
    this.#tray.setContextMenu(this.#deps.buildMenu(template));
  }

  /** Tells the user, once, that closing the window did not stop the application. */
  notifyStillRunning(appName: string): void {
    this.#tray?.displayBalloon?.({
      title: appName,
      content: "The connector keeps running here. Right-click the icon and choose Exit to stop it.",
      iconType: "info",
    });
  }

  destroy(): void {
    this.#tray?.destroy();
    this.#tray = null;
  }
}
