import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

// Reads the local Supabase's address and service key (for checking the
// database from a test) into this run's environment only. Refuses to run
// unless the backend is on this PC and the build is the e2e build.
export default function globalSetup() {
  const repo = join(HERE, "..");
  const status = execFileSync("npx", ["--no-install", "supabase", "--workdir", "supabase/tests/e2e/stack", "status", "-o", "env"], {
    cwd: repo,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const value = (name: string) => status.match(new RegExp(`^${name}="?([^"\\r\\n]*)"?`, "m"))?.[1] ?? "";
  const api = value("API_URL");
  const serviceKey = value("SERVICE_ROLE_KEY") || value("SECRET_KEY");
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(api) || !serviceKey) {
    throw new Error("The local Supabase is not running: npm run e2e:start");
  }
  const users = join(repo, "supabase/tests/e2e/.auth/users.json");
  if (!existsSync(users)) throw new Error("No test users: npm run e2e:start");
  if (JSON.parse(readFileSync(users, "utf8")).api !== api) throw new Error("The test users belong to another local Supabase: npm run e2e:start");
  if (!existsSync(join(repo, "dist-e2e/index.html"))) throw new Error("No browser-test build: npm run e2e:build");
  process.env.E2E_API_URL = api;
  process.env.E2E_SERVICE_KEY = serviceKey;
  // The public key the app itself uses.
  process.env.E2E_ANON_KEY = value("ANON_KEY") || value("PUBLISHABLE_KEY");
}
