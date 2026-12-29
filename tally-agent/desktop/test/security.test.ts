// Window security rules, checked without launching Electron.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import {
  assetHeaders, CONTENT_SECURITY_POLICY, hardenSession, hardenWebContents, INDEX_URL, isAllowedRequest, isAppUrl,
  resolveAsset, secureWebPreferences, type NavigationEventLike, type SessionLike, type WebContentsLike,
} from "../src/main/security.ts";

const ROOT = resolve("C:/app/dist/desktop/src");

test("the window is created with every Electron protection on", () => {
  const prefs = secureWebPreferences("C:/app/preload.cjs", true);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.nodeIntegrationInWorker, false);
  assert.equal(prefs.nodeIntegrationInSubFrames, false);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.allowRunningInsecureContent, false);
  assert.equal(prefs.experimentalFeatures, false);
  assert.equal(prefs.webviewTag, false);
  assert.equal(prefs.devTools, false, "the installed application has no developer tools");
  assert.equal(secureWebPreferences("x", false).devTools, true);
  assert.equal(prefs.preload, "C:/app/preload.cjs");
});

test("the content security policy allows only the application's own files", () => {
  const directives = Object.fromEntries(CONTENT_SECURITY_POLICY.split("; ").map((part) => {
    const [name, ...values] = part.split(" ");
    return [name, values.join(" ")];
  }));
  assert.equal(directives["default-src"], "'none'");
  assert.equal(directives["script-src"], "'self'");
  assert.equal(directives["style-src"], "'self'");
  assert.equal(directives["connect-src"], "'none'");
  assert.equal(directives["object-src"], "'none'");
  assert.equal(directives["base-uri"], "'none'");
  assert.equal(directives["form-action"], "'none'");
  assert.equal(directives["frame-ancestors"], "'none'");
  assert.equal(/unsafe-inline|unsafe-eval|https?:|\*|data:|blob:/.test(CONTENT_SECURITY_POLICY), false);

  const headers = assetHeaders("text/html; charset=utf-8");
  assert.equal(headers["Content-Security-Policy"], CONTENT_SECURITY_POLICY);
  assert.equal(headers["X-Content-Type-Options"], "nosniff");

  // The page carries the same policy itself (frame-ancestors cannot be set from a page).
  const html = readFileSync(join(import.meta.dirname, "..", "src", "renderer", "index.html"), "utf8");
  const meta = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
  assert.equal(meta, CONTENT_SECURITY_POLICY.replace("; frame-ancestors 'none'", ""));
});

test("the page contains no inline script, inline style, event attribute or remote reference", () => {
  const html = readFileSync(join(import.meta.dirname, "..", "src", "renderer", "index.html"), "utf8");
  assert.deepEqual([...html.matchAll(/<script\b[^>]*>/g)].map((match) => match[0]), [`<script type="module" src="./renderer.js">`]);
  assert.equal(/<style\b/.test(html), false);
  assert.equal(/\sstyle\s*=/.test(html), false);
  assert.equal(/\son[a-z]+\s*=/i.test(html), false);
  assert.equal(/(src|href)\s*=\s*"(https?:)?\/\//i.test(html), false);
  const renderer = readFileSync(join(import.meta.dirname, "..", "src", "renderer", "renderer.ts"), "utf8");
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(renderer), false,
    "the window writes text only, so nothing it shows can become markup");
});

test("only the window's own files are served", () => {
  assert.deepEqual(resolveAsset(ROOT, INDEX_URL), { path: join(ROOT, "renderer", "index.html"), contentType: "text/html; charset=utf-8" });
  assert.equal(resolveAsset(ROOT, "app://ui/renderer/renderer.js")?.contentType, "text/javascript; charset=utf-8");
  assert.equal(resolveAsset(ROOT, "app://ui/renderer/styles.css")?.contentType, "text/css; charset=utf-8");
  assert.equal(resolveAsset(ROOT, "app://ui/shared/view.js")?.path, join(ROOT, "shared", "view.js"));
  assert.equal(resolveAsset(ROOT, "app://ui/renderer/index.html?x=1#y")?.path, join(ROOT, "renderer", "index.html"));

  const refused = [
    "app://ui/main/main.js", "app://ui/preload/preload.cjs", "app://ui/assets/icon.png",
    "app://ui/renderer/../main/main.js", "app://ui/renderer/%2e%2e/main/main.js", "app://ui/renderer/..%2fmain/main.js",
    "app://ui/renderer/%2e%2e%5cmain%5cmain.js", "app://ui/renderer//etc/passwd", "app://ui/renderer/x.js%00.html",
    "app://ui/renderer/", "app://ui/renderer", "app://ui/", "app://ui/renderer/notes.txt", "app://ui/renderer/data.json",
    "app://ui/renderer/config.cjs", "app://other/renderer/index.html", "app://ui:8080/renderer/index.html",
    "app://user@ui/renderer/index.html", "https://ui/renderer/index.html", "file:///C:/app/renderer/index.html",
    "app://ui/renderer/%E0%A4%A", "not a url", "",
  ];
  for (const url of refused) assert.equal(resolveAsset(ROOT, url), null, url);
  for (const url of ["app://ui/renderer/index.html", "app://ui/shared/ipc.js"]) {
    assert.ok(resolveAsset(ROOT, url)!.path.startsWith(ROOT + sep));
  }
});

test("only the application's own addresses count as the application", () => {
  assert.equal(isAppUrl(INDEX_URL), true);
  for (const url of ["https://example.com/", "app://evil/renderer/index.html", "app://ui.evil.com/", "file:///C:/x.html", "about:blank", "javascript:alert(1)", ""]) {
    assert.equal(isAppUrl(url), false, url);
  }
  assert.equal(isAllowedRequest("devtools://devtools/bundled/x.js", false), false);
  assert.equal(isAllowedRequest("devtools://devtools/bundled/x.js", true), true);
  assert.equal(isAllowedRequest("https://example.com/x.js", true), false);
});

class FakeContents implements WebContentsLike {
  listeners = new Map<string, (event: NavigationEventLike, url: string) => void>();
  openHandler: (() => { action: "deny" }) | null = null;
  on(event: string, listener: (event: NavigationEventLike, url: string) => void) { this.listeners.set(event, listener); }
  setWindowOpenHandler(handler: () => { action: "deny" }) { this.openHandler = handler; }
  /** Returns whether the navigation was prevented. */
  fire(event: string, url = ""): boolean {
    let prevented = false;
    this.listeners.get(event)!({ preventDefault: () => { prevented = true; } }, url);
    return prevented;
  }
}

test("the window cannot navigate away, open windows or embed other pages", () => {
  const contents = new FakeContents();
  hardenWebContents(contents);
  for (const event of ["will-navigate", "will-redirect"]) {
    assert.equal(contents.fire(event, "https://example.com/"), true);
    assert.equal(contents.fire(event, "file:///C:/Windows/win.ini"), true);
    assert.equal(contents.fire(event, "app://elsewhere/renderer/index.html"), true);
    assert.equal(contents.fire(event, INDEX_URL), false);
  }
  assert.equal(contents.fire("will-attach-webview"), true);
  assert.deepEqual(contents.openHandler!(), { action: "deny" });
});

test("the window gets no permissions and its session reaches nothing but the application's files", () => {
  let request: ((contents: unknown, permission: string, callback: (granted: boolean) => void) => void) | null = null;
  let checkHandler: (() => boolean) | null = null;
  let before: ((details: { url: string }, callback: (response: { cancel: boolean }) => void) => void) | null = null;
  const session: SessionLike = {
    setPermissionRequestHandler: (handler) => { request = handler; },
    setPermissionCheckHandler: (handler) => { checkHandler = handler; },
    webRequest: { onBeforeRequest: (listener) => { before = listener; } },
  };
  hardenSession(session, false);

  for (const permission of ["media", "geolocation", "notifications", "clipboard-read", "openExternal", "fileSystem"]) {
    let granted: boolean | null = null;
    request!(null, permission, (value) => { granted = value; });
    assert.equal(granted, false, permission);
  }
  assert.equal(checkHandler!(), false);

  const cancelled = (url: string) => {
    let cancel: boolean | null = null;
    before!({ url }, (response) => { cancel = response.cancel; });
    return cancel;
  };
  assert.equal(cancelled(INDEX_URL), false);
  assert.equal(cancelled("app://ui/renderer/styles.css"), false);
  assert.equal(cancelled("https://example.com/script.js"), true);
  assert.equal(cancelled("http://localhost:9000/"), true, "the window itself never talks to TallyPrime");
  assert.equal(cancelled("file:///C:/Users/x/secret.txt"), true);
  assert.equal(cancelled("devtools://devtools/bundled/x.js"), true);
});
