// Creates the browser-test users in the LOCAL Supabase (supabase/tests/e2e/)
// and gives them their permissions. Run by start.sh after the structure is
// loaded. Never run against a hosted project: it takes the address and the
// service key from the local Supabase tool and refuses any address that is
// not on this PC.
//
// Passwords are made up anew on every run and written only to
// supabase/tests/e2e/.auth/users.json (git-ignored), where the browser tests
// read them. Prints E2E_<NAME>_ID=<uuid> lines for start.sh.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");

const status = execFileSync("npx --no-install supabase --workdir supabase/tests/e2e/stack status -o env", {
  cwd: REPO,
  encoding: "utf8",
  shell: true,
  stdio: ["ignore", "pipe", "ignore"],
});
const env = Object.fromEntries(
  status
    .split(/\r?\n/)
    .map((line) => line.match(/^([A-Z_0-9]+)="?(.*?)"?$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);
const api = env.API_URL;
const serviceKey = env.SERVICE_ROLE_KEY || env.SECRET_KEY;
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(api ?? "") || !serviceKey) {
  console.error("Refusing: the local Supabase did not report a local address and a service key.");
  process.exit(1);
}
const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };

async function call(method, path, body, extraHeaders = {}) {
  const response = await fetch(`${api}${path}`, { method, headers: { ...headers, ...extraHeaders }, body: body && JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

// Every permission the security screen offers (src/components/security/hierarchicalPermissions.ts)
// plus the module and action names the app and the database check by name.
function permissionNames() {
  const catalog = readFileSync(join(REPO, "src/components/security/hierarchicalPermissions.ts"), "utf8");
  const names = new Set([...catalog.matchAll(/name: '([a-z0-9_]+)'/g)].map((m) => m[1]));
  const checked = /\b((?:module|action|widget|field|admin|analytics|visit|attendance|order|performance)_[a-z0-9_]+)\b/g;
  for (const file of ["src/hooks/usePermissions.ts", "src/pages/MyRetailers.tsx", "src/components/BeatCard.tsx"]) {
    for (const m of readFileSync(join(REPO, file), "utf8").matchAll(checked)) names.add(m[1]);
  }
  for (const m of readFileSync(join(REPO, "supabase/tests/qa/live-structure-2026-12-18.sql"), "utf8").matchAll(/user_has_permission\([^,]+, *'([a-z0-9_]+)'/g)) {
    names.add(m[1]);
  }
  return [...names].sort();
}

const USERS = [
  // Field sales representatives: a security profile with every permission
  // for their own work, none of the admin_ ones, and none to see or change
  // everyone's records.
  { key: "rep", email: "e2e-rep@example.test", fullName: "E2E Sales Rep", profile: "E2E Field Sales", admin: false, viewAll: false },
  // A second rep with the same profile and their own records: neither may see the other's.
  { key: "rep2", email: "e2e-rep2@example.test", fullName: "E2E Second Rep", profile: "E2E Field Sales", admin: false, viewAll: false },
  // An administrator: the admin_ permissions too, and everyone's records, but
  // the profile is not a system profile.
  { key: "admin", email: "e2e-admin@example.test", fullName: "E2E Administrator", profile: "E2E Administrator", admin: true, viewAll: true },
  // A system administrator: the same permissions on a system profile.
  { key: "sysadmin", email: "e2e-sysadmin@example.test", fullName: "E2E System Administrator", profile: "E2E System Administrator", admin: true, viewAll: true, system: true },
];

const saved = {};
const profiles = {};
const objects = permissionNames();
for (const user of USERS) {
  const password = randomBytes(18).toString("base64url");
  const created = await call("POST", "/auth/v1/admin/users", {
    email: user.email,
    password,
    email_confirm: true,
    user_metadata: { full_name: user.fullName },
  });
  const id = created.id ?? created.user?.id;
  await call("POST", "/rest/v1/profiles", { id, username: user.email.split("@")[0], full_name: user.fullName }, { Prefer: "resolution=merge-duplicates" });

  // The app reads permissions from the user's security profile (made once per name).
  const names = objects.filter((name) => user.admin || !name.startsWith("admin_"));
  if (!profiles[user.profile]) {
    const [profile] = await call(
      "POST",
      "/rest/v1/security_profiles",
      { name: user.profile, description: "Browser tests", is_system: user.system === true, is_active: true },
      { Prefer: "return=representation" },
    );
    await call(
      "POST",
      "/rest/v1/profile_object_permissions",
      names.map((object_name) => ({
        profile_id: profile.id,
        object_name,
        can_read: true,
        can_create: true,
        can_edit: true,
        can_delete: true,
        can_view_all: user.viewAll,
        can_modify_all: user.viewAll,
      })),
    );
    profiles[user.profile] = profile;
  }
  const profile = profiles[user.profile];
  await call("POST", "/rest/v1/user_profiles", { user_id: id, profile_id: profile.id });

  saved[user.key] = { id, email: user.email, password };
  console.log(`E2E_${user.key.toUpperCase()}_ID=${id}`);
  console.error(`   created ${user.fullName} with profile "${user.profile}" (${names.length} permissions)`);
}

mkdirSync(join(HERE, ".auth"), { recursive: true });
writeFileSync(join(HERE, ".auth", "users.json"), JSON.stringify({ api, users: saved }, null, 2));
