import { _android as android, test as base, expect, type AndroidDevice, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { user, type UserKey } from "../e2e/fixtures";

export { expect };
export const APP = "com.kvp.salesnavigator";
export const SERVER = "http://127.0.0.1:8090";

const LOCAL = /^(https?|wss?):\/\/(127\.0\.0\.1|localhost)(:\d+)?\//;

/** Starts the app (or brings it to the front) and returns the page inside its web view. */
export async function openApp(device: AndroidDevice): Promise<Page> {
  await device.shell(`am start -W -n ${APP}/.MainActivity`);
  const webview = await device.webView({ pkg: APP }, { timeout: 120_000 });
  const page = await webview.page();
  // As in the browser tests: nothing but this machine is reached.
  await page
    .context()
    .route("**/*", (route) => {
      const url = route.request().url();
      return LOCAL.test(url) || url.startsWith("data:") || url.startsWith("blob:") ? route.continue() : route.abort();
    })
    .catch(() => undefined);
  await page.waitForLoadState("domcontentloaded");
  return page;
}

/** Closes the app completely, as swiping it away does. */
export async function closeApp(device: AndroidDevice) {
  await device.shell(`am force-stop ${APP}`);
}

export async function signIn(page: Page, key: UserKey) {
  const who = user(key);
  await page.goto(`${SERVER}/auth`);
  await page.getByLabel(/email/i).first().fill(who.email);
  await page.getByPlaceholder(/password/i).first().fill(who.password);
  await page.getByRole("button", { name: /sign in as user/i }).click();
  await expect(page).not.toHaveURL(/\/auth/, { timeout: 90_000 });
  // An emulator is slow: go on only when the sign-in is written to the device's storage.
  await page.waitForFunction(() => Object.keys(localStorage).some((key) => /auth-token/i.test(key) && (localStorage.getItem(key) ?? "").includes("access_token")), undefined, { timeout: 60_000 });
  await page.waitForLoadState("networkidle").catch(() => undefined);
}

/** What the app shows and how it sees the network, for the message of a failed check. */
export async function describe(page: Page): Promise<string> {
  const state = await page
    .evaluate(() => {
      const connection = (navigator as unknown as { connection?: { effectiveType?: string; type?: string; downlink?: number } }).connection;
      return {
        path: location.pathname,
        online: navigator.onLine,
        connection: connection ? `${connection.type ?? "?"}/${connection.effectiveType ?? "?"}/${connection.downlink ?? "?"}` : "unknown",
        text: document.body.innerText.replace(/\s+/g, " ").slice(0, 500),
      };
    })
    .catch((error) => ({ error: String(error) }));
  return JSON.stringify(state);
}

/** Waits for a text on the page; when it does not come, the failure says what the page shows instead. */
export async function expectText(page: Page, text: string | RegExp, notes: string[] = []) {
  try {
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 90_000 });
  } catch {
    throw new Error(`"${text}" did not appear. The page: ${await describe(page)}. The app's network notes: ${notes.slice(-6).join(" | ") || "none"}`);
  }
}

/** Opens a page of the app by its address and makes sure the app did not send the user elsewhere. */
export async function openPage(page: Page, path: string) {
  await page.goto(`${SERVER}${path}`);
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 60_000, message: `the app should stay on ${path}` })
    .toBe(path);
}

/**
 * Takes the device's network away or gives it back. Airplane mode tells the
 * app it is offline; but the emulator reaches the local backend through an
 * adb link that airplane mode does not cut, so that link is taken away too.
 * The page itself stays loaded.
 */
export async function network(device: AndroidDevice, on: boolean) {
  if (on) {
    execFileSync("adb", ["reverse", "tcp:54321", "tcp:54321"]);
    await device.shell("cmd connectivity airplane-mode disable");
  } else {
    await device.shell("cmd connectivity airplane-mode enable");
    execFileSync("adb", ["reverse", "--remove", "tcp:54321"]);
  }
}

export const test = base.extend<object, { device: AndroidDevice }>({
  device: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const [device] = await android.devices();
      if (!device) throw new Error("No Android device or emulator is connected (adb devices).");
      device.setDefaultTimeout(120_000);
      await use(device);
      await network(device, true).catch(() => undefined);
      await device.close();
    },
    { scope: "worker" },
  ],
});
