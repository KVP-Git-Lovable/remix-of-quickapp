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

export const PLAN = [
  { id: "TC001", title: "Sign in and reach the dashboard", description: "A user can sign in.", category: "Sign-in", priority: "High",
    steps: [{ type: "action", description: "Navigate to /auth" }, { type: "action", description: "Fill in password with {{LOGIN_PASSWORD}}" }, { type: "assertion", description: "Verify the dashboard is shown" }] },
  { id: "TC002", title: "Create a beat from My Beats", description: "A beat can be created.", category: "Create a beat", priority: "Medium",
    steps: [{ type: "action", description: "Navigate to http://localhost:8080/auth" }, { type: "action", description: "Open /my-beats" }, { type: "assertion", description: "Verify the beat is listed" }] },
  { id: "TC003", title: "Empty cart cannot be ordered", description: "An empty cart is refused.", category: "Create an order", priority: "Low",
    steps: [{ type: "action", description: "Open the cart" }, { type: "assertion", description: "Verify a message says the cart is empty" }] },
];

export function makeProject(root: string): void {
  write(root, "package.json", JSON.stringify({ name: "app", scripts: {} }));
  write(root, "scripts/qa/check-readonly.mjs", "process.exit(0);\n");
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
  write(root, "testsprite_tests/testsprite_frontend_test_plan.json", JSON.stringify(PLAN, null, 2));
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
