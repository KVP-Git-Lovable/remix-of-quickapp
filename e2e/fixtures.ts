import { test as base, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

type TestUser = { id: string; email: string; password: string };
const users = (): Record<string, TestUser> =>
  JSON.parse(readFileSync(join(HERE, "../supabase/tests/e2e/.auth/users.json"), "utf8")).users;

const LOCAL = /^(https?|wss?):\/\/(127\.0\.0\.1|localhost)(:\d+)?\//;

export const test = base.extend<{ blocked: string[] }>({
  // Every request that is not to this PC is stopped and noted: the tests
  // never reach the live backend, maps, fonts or any other outside service.
  blocked: [
    async ({ context }, use) => {
      const blocked: string[] = [];
      await context.route("**/*", (route) => {
        const url = route.request().url();
        if (LOCAL.test(url) || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
        blocked.push(new URL(url).host);
        return route.abort();
      });
      await use(blocked);
    },
    { auto: true },
  ],
});
export { expect };

/** Reads rows from the local database with the service key (bypasses access rules). */
export async function db<T = Record<string, unknown>>(path: string): Promise<T[]> {
  const api = process.env.E2E_API_URL!;
  const key = process.env.E2E_SERVICE_KEY!;
  const response = await fetch(`${api}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!response.ok) throw new Error(`db ${path}: ${response.status} ${await response.text()}`);
  return response.json() as Promise<T[]>;
}

export type UserKey = "rep" | "rep2";

export function user(key: UserKey): TestUser {
  return users()[key];
}

/** Signs in through the app's own sign-in page. */
export async function signIn(page: Page, key: UserKey) {
  const who = user(key);
  await page.goto("/auth");
  await page.getByLabel(/email/i).first().fill(who.email);
  await page.getByPlaceholder(/password/i).first().fill(who.password);
  await page.getByRole("button", { name: /sign in as user/i }).click();
  await expect(page).not.toHaveURL(/\/auth/, { timeout: 30_000 });
}
