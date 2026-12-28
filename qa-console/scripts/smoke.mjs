// Walk-through of the built console: `npm run smoke` in qa-console/.
// Starts Electron with scripts/smoke-main.mjs and passes on its result.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron");
const result = spawnSync(electron, [join(root, "scripts", "smoke-main.mjs")], { stdio: "inherit", cwd: root });
process.exit(result.status ?? 1);
