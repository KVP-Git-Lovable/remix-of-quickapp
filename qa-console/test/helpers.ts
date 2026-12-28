// Helpers shared by the tests: throwaway folders and throwaway git repositories.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function tempDir(name = "qa-console-test-"): string {
  return mkdtempSync(join(tmpdir(), name));
}

export function remove(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

export function write(root: string, file: string, content: string): void {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd, encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid" },
  }).trim();
}

/** The smallest folder the console accepts as the QuickApp project. */
export const APP_TSX = `import { lazy } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import Layout from "@/components/Layout";
import { AuthPage } from "./pages/AuthPage";
import MyBeats from "./pages/MyBeats";
const Cart = lazy(() => import("./pages/Cart"));
export default function App() {
  return (<Layout><Routes>
        <Route path="/auth" element={<AuthPage />} />
        <Route path="/my-beats" element={<ProtectedRoute><MyBeats /></ProtectedRoute>} />
        <Route path="/beat/:id" element={<ProtectedRoute><MyBeats /></ProtectedRoute>} />
        <Route path="/cart" element={<ProtectedRoute><Cart /></ProtectedRoute>} />
        <Route path="/old" element={<Navigate to="/auth" replace />} />
  </Routes></Layout>);
}
`;

/** The helpers of the browser tests, as far as the console reads them. */
export const FIXTURES = `import { test as base, expect } from "@playwright/test";
export const test = base.extend<{ blocked: string[] }>({
  blocked: [async ({ page }, use) => {
    await page.route("**/*", (route) => (/^https?:\\/\\/(127\\.0\\.0\\.1|localhost)/.test(route.request().url()) ? route.continue() : route.abort()));
    await use([]);
  }, { auto: true }],
});
export { expect };
export async function signIn(page: unknown, who: string) { return [page, who]; }
`;

export const SPECS: Record<string, string> = {
  "e2e/auth.spec.ts": `import { expect, signIn, test } from "./fixtures";

test.describe("sign-in", () => {
  test("a sales rep signs in", async ({ page }) => {
    await page.goto("/auth");
    await signIn(page, "rep");
    await expect(page.getByRole("button", { name: /sign in as user/i })).toHaveCount(0);
  });
});
`,
  "e2e/beats.spec.ts": `import { expect, signIn, test } from "./fixtures";

test.describe("beats", () => {
  test("a beat is listed", async ({ page }) => {
    await signIn(page, "rep");
    await page.goto("/my-beats");
    await page.getByRole("button", { name: "New beat" }).click();
    await expect(page.getByText("E2E Beat North")).toBeVisible();
  });
});
`,
  "e2e/cart.spec.ts": `import { expect, signIn, test } from "./fixtures";

test.describe("cart", () => {
  test("an empty cart cannot be ordered", async ({ page }) => {
    await signIn(page, "rep");
    await page.goto("/cart");
    await expect(page.getByText("Your cart is empty")).toBeVisible();
  });
});
`,
  "e2e/seed.spec.ts": `import { expect, signIn, test } from "./fixtures";

test.describe("seed", () => {
  test("a signed-in sales rep", async ({ page }) => {
    await signIn(page, "rep");
    await expect(page.getByRole("button", { name: /sign in as user/i })).toHaveCount(0);
  });
});
`,
};

/** The titles of the tests above, in the order Playwright lists them. */
export const TITLES = ["a sales rep signs in", "a beat is listed", "an empty cart cannot be ordered", "a signed-in sales rep"];

export function makeProject(root: string): void {
  write(root, "package.json", JSON.stringify({ name: "app", scripts: {} }));
  write(root, "src/main.tsx", `import App from "./App";\nimport "./index.css";\n`);
  write(root, "src/App.tsx", APP_TSX);
  write(root, "src/index.css", "body{}\n");
  write(root, "src/components/Layout.tsx", `import { theme } from "@/lib/theme";\nexport default function Layout() { return theme; }\n`);
  write(root, "src/lib/theme.ts", `export const theme = 1;\n`);
  write(root, "src/pages/AuthPage.tsx", `import { signIn } from "../lib/auth";\nexport function AuthPage() { return signIn; }\n`);
  write(root, "src/lib/auth.ts", `export const signIn = 1;\n`);
  write(root, "src/pages/MyBeats.tsx", `import { BeatList } from "@/components/beats";\nexport default function MyBeats() { return BeatList; }\n`);
  write(root, "src/components/beats/index.ts", `export { BeatList } from "./BeatList";\n`);
  write(root, "src/components/beats/BeatList.tsx", `import { money } from "@/lib/money";\nexport const BeatList = money;\n`);
  write(root, "src/pages/Cart.tsx", `import { money } from "@/lib/money";\nexport default function Cart() { return money; }\n`);
  write(root, "src/lib/money.ts", `export const money = 1;\n`);
  write(root, "src/lib/money.test.ts", `import { money } from "./money";\n`);
  write(root, "e2e/playwright.config.ts", `export default { testDir: ".", use: { baseURL: "http://127.0.0.1:8090" } };\n`);
  write(root, "e2e/fixtures.ts", FIXTURES);
  for (const [file, code] of Object.entries(SPECS)) write(root, file, code);
  write(root, "supabase/tests/e2e/start.sh", "#!/usr/bin/env bash\necho ready\n");
  write(root, "supabase/tests/e2e/seed.sql", "-- invented records\n");
}

/** A project folder under git with a server copy next to it, on branch "dev" with main branch "main". */
export function makeRepository(): { root: string; work: string; remote: string } {
  const root = tempDir();
  const work = join(root, "work");
  const remote = join(root, "remote.git");
  mkdirSync(work);
  git(root, "init", "--quiet", "--bare", "remote.git");
  git(work, "init", "--quiet", "-b", "main");
  git(work, "config", "core.autocrlf", "false");
  git(work, "config", "commit.gpgsign", "false");
  makeProject(work);
  git(work, "add", "-A");
  git(work, "commit", "--quiet", "-m", "Start");
  git(work, "remote", "add", "origin", remote);
  git(work, "push", "--quiet", "origin", "main");
  git(work, "checkout", "--quiet", "-b", "dev");
  return { root, work, remote };
}
