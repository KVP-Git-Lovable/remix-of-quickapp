// "Start with Windows": registers the installed application to open when the
// user signs in. It opens hidden, in the system tray.
export const HIDDEN_ARG = "--hidden";

export interface LoginItemApp {
  isPackaged: boolean;
  getLoginItemSettings(options?: { args?: string[] }): { openAtLogin: boolean };
  setLoginItemSettings(settings: { openAtLogin: boolean; args?: string[] }): void;
}

export class AutoStart {
  #app: LoginItemApp;
  #platform: string;

  constructor(app: LoginItemApp, platform: string = process.platform) {
    this.#app = app;
    this.#platform = platform;
  }

  /**
   * Only the installed application can be registered. Run from source, the
   * entry would point at the development copy of Electron.
   */
  available(): boolean {
    return this.#app.isPackaged && this.#platform === "win32";
  }

  /** What Windows currently has, not what was last requested. */
  isEnabled(): boolean {
    if (!this.available()) return false;
    try {
      return this.#app.getLoginItemSettings({ args: [HIDDEN_ARG] }).openAtLogin === true;
    } catch {
      return false;
    }
  }

  /** Returns whether Windows now has the requested setting. */
  set(enabled: boolean): boolean {
    if (!this.available()) return !enabled;
    this.#app.setLoginItemSettings({ openAtLogin: enabled, args: [HIDDEN_ARG] });
    return this.isEnabled() === enabled;
  }
}

export function startedHidden(argv: readonly string[]): boolean {
  return argv.includes(HIDDEN_ARG);
}
