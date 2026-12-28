// Window security: what the window may load, where it may go, and which
// messages the main process accepts. No Electron import: the Electron objects
// are passed in, so every rule here is tested without launching Electron.
import { resolve, sep } from "node:path";

/** The window is served from app://ui/... by a handler in the main process, never from the network. */
export const APP_SCHEME = "app";
export const APP_HOST = "ui";
export const INDEX_URL = `${APP_SCHEME}://${APP_HOST}/renderer/index.html`;

/**
 * Only the application's own files may run or be displayed. No inline script,
 * no remote origin, and no network access from the window at all: the main
 * process does all communication.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  // The video Playwright kept of a failed run, served from the console's own folder.
  "media-src 'self'",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
};

/** What Playwright keeps of a failed run and the window may show: pictures and the video. */
const EVIDENCE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webm": "video/webm",
};

function parseAppUrl(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.hostname !== APP_HOST || url.port || url.username || url.password) return null;
  return url;
}

/** True for the application's own pages and nothing else. */
export function isAppUrl(value: string): boolean {
  return parseAppUrl(value) !== null;
}

/** Requests the window's session may make. DevTools is allowed only when running from source. */
export function isAllowedRequest(value: string, allowDevTools: boolean): boolean {
  if (isAppUrl(value)) return true;
  return allowDevTools && value.startsWith("devtools://");
}

export interface Asset { path: string; contentType: string }

/**
 * Maps app://ui/<path> to a file under `root`. Only the window's own folders
 * and known file types are served; anything else (including any attempt to
 * leave the folder) yields null.
 *
 * app://ui/evidence/<run>/<test>/<file> is a picture or the video of a failed
 * run, in the console's own evidence folder (`evidence`). Nothing else of that
 * folder is served, and nothing outside it.
 */
export function resolveAsset(root: string, requestUrl: string, evidence = ""): Asset | null {
  const url = parseAppUrl(requestUrl);
  if (!url) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (pathname.startsWith("/evidence/")) {
    const match = /^\/evidence\/([A-Za-z0-9_-]{1,80})\/([A-Za-z0-9_-]{1,80})\/([A-Za-z0-9_-]{1,60}(\.[a-z0-9]{2,5}))$/.exec(pathname);
    const type = match ? EVIDENCE_TYPES[match[4]] : undefined;
    if (!match || !type || !evidence) return null;
    const folder = resolve(evidence);
    const file = resolve(folder, match[1], match[2], match[3]);
    return file.startsWith(folder + sep) ? { path: file, contentType: type } : null;
  }
  if (!/^\/(renderer|shared)\/[A-Za-z0-9_\-./]+$/.test(pathname) || pathname.includes("..") || pathname.includes("//")) return null;
  const extension = pathname.slice(pathname.lastIndexOf("."));
  const contentType = CONTENT_TYPES[extension];
  if (!contentType) return null;
  const base = resolve(root);
  const path = resolve(base, `.${pathname}`);
  if (!path.startsWith(base + sep)) return null;
  return { path, contentType };
}

export function assetHeaders(contentType: string): Record<string, string> {
  return {
    "Content-Type": contentType,
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  };
}

// --- IPC ---------------------------------------------------------------------
export interface FrameLike { url: string; parent: unknown }
export interface IpcEventLike { sender: { id: number }; senderFrame: FrameLike | null }

/**
 * A request is accepted only from the top frame of the application's own
 * window, while that frame shows the application's own page.
 */
export function isTrustedSender(event: IpcEventLike, windowContentsId: number | null): boolean {
  if (windowContentsId === null || event.sender.id !== windowContentsId) return false;
  const frame = event.senderFrame;
  if (!frame || frame.parent !== null) return false;
  return isAppUrl(frame.url);
}

// --- Navigation --------------------------------------------------------------
export interface NavigationEventLike { preventDefault(): void }
export interface WebContentsLike {
  on(event: "will-navigate" | "will-redirect", listener: (event: NavigationEventLike, url: string) => void): unknown;
  on(event: "will-attach-webview", listener: (event: NavigationEventLike) => void): unknown;
  setWindowOpenHandler(handler: () => { action: "deny" }): void;
}

/** The window stays on the application's pages, opens no other window and embeds nothing. */
export function hardenWebContents(contents: WebContentsLike): void {
  const guard = (event: NavigationEventLike, url: string) => {
    if (!isAppUrl(url)) event.preventDefault();
  };
  contents.on("will-navigate", guard);
  contents.on("will-redirect", guard);
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
}

export interface SessionLike {
  setPermissionRequestHandler(handler: (contents: unknown, permission: string, callback: (granted: boolean) => void) => void): void;
  setPermissionCheckHandler(handler: () => boolean): void;
  webRequest: {
    onBeforeRequest(listener: (details: { url: string }, callback: (response: { cancel: boolean }) => void) => void): void;
  };
}

/** The window gets no device permissions and cannot reach anything but its own files. */
export function hardenSession(session: SessionLike, allowDevTools: boolean): void {
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isAllowedRequest(details.url, allowDevTools) }));
}

/** Options every window is created with. */
export function secureWebPreferences(preloadPath: string, packaged: boolean) {
  return {
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    spellcheck: false,
    // The installed application has no developer tools.
    devTools: !packaged,
  };
}
