// Builds the desktop application into desktop/dist with no bundler.
//
// The agent core and the desktop sources are TypeScript that uses erasable
// syntax only, so Node's own type stripping turns each file into JavaScript.
// The output mirrors the source layout, which keeps every relative import
// valid:
//
//   dist/src/...                  the agent core (tally-agent/src)
//   dist/desktop/src/main/...     Electron main process
//   dist/desktop/src/preload/     preload.cjs (sandboxed preloads are CommonJS)
//   dist/desktop/src/renderer/    the window: index.html, styles.css, renderer.js
//   dist/desktop/src/shared/      code used by both sides
//   dist/desktop/src/assets/      icons
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve } from "node:path";

const desktop = resolve(import.meta.dirname, "..");
const agentRoot = resolve(desktop, "..");
const out = join(desktop, "dist");

/** Files of the agent core that only make sense on the command line. */
const SKIP = new Set([join(agentRoot, "src", "cli.ts")]);
const STATIC = new Set([".html", ".css", ".png", ".ico", ".svg"]);

function* walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** `from "./x.ts"` -> `from "./x.js"` for relative imports that survive type stripping. */
function rewriteImports(code) {
  return code.replace(
    /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"']+?)\.ts\2/g,
    (_match, lead, quote, path) => `${lead}${quote}${path}.js${quote}`,
  );
}

function transpile(source) {
  // Fails on syntax that cannot be erased (enums, namespaces, parameter properties).
  return rewriteImports(stripTypeScriptTypes(readFileSync(source, "utf8"), { mode: "strip" }));
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  if (String(warning).includes("stripTypeScriptTypes")) return; // experimental-API notice
  emitWarning.call(process, warning, ...rest);
};

rmSync(out, { recursive: true, force: true });
let scripts = 0;
let assets = 0;

for (const root of [join(agentRoot, "src"), join(desktop, "src")]) {
  for (const source of walk(root)) {
    if (SKIP.has(source)) continue;
    const target = join(out, relative(agentRoot, source));
    if (source.endsWith(".cts")) {
      write(target.replace(/\.cts$/, ".cjs"), transpile(source));
      scripts += 1;
    } else if (source.endsWith(".ts")) {
      write(target.replace(/\.ts$/, ".js"), transpile(source));
      scripts += 1;
    } else if (STATIC.has(source.slice(source.lastIndexOf(".")))) {
      mkdirSync(dirname(target), { recursive: true });
      cpSync(source, target);
      assets += 1;
    }
  }
}

// The QuickApp Cloud address that is part of this build: app.config.json, or
// QTC_BUILD_SUPABASE_URL for a one-off build against another backend (staging).
// It is checked here so a mistyped address fails the build, not the customer.
const { validateSupabaseUrl } = await import("../src/shared/validate.ts");
const appConfigPath = join(desktop, "app.config.json");
const fromFile = existsSync(appConfigPath) ? JSON.parse(readFileSync(appConfigPath, "utf8")).supabaseUrl : "";
const address = validateSupabaseUrl(process.env.QTC_BUILD_SUPABASE_URL ?? fromFile ?? "", true);
if (!address.ok) throw new Error(`The QuickApp Cloud address for this build is not usable: ${address.message}`);
write(join(out, "desktop", "app.config.json"), `${JSON.stringify({ supabaseUrl: address.value })}\n`);
console.log(address.value
  ? `QuickApp Cloud address built in: ${address.value}`
  : "No QuickApp Cloud address built in: the pairing screen will ask for it");

console.log(`Built ${scripts} scripts and ${assets} static files into ${relative(process.cwd(), out) || "."}`);
