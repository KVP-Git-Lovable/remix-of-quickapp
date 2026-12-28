// Builds the console into qa-console/dist with no bundler, the same way as
// tally-agent/desktop: the sources are TypeScript that uses erasable syntax
// only, so Node's own type stripping turns each file into JavaScript. The
// output mirrors the source layout, which keeps every relative import valid:
//
//   dist/src/main/       Electron main process
//   dist/src/core/       what the console does (no Electron in it)
//   dist/src/preload/    preload.cjs (sandboxed preloads are CommonJS)
//   dist/src/renderer/   the window: index.html, styles.css, *.js
//   dist/src/shared/     code used by both sides
//   dist/src/assets/     the icon
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "dist");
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

for (const source of walk(join(root, "src"))) {
  const target = join(out, relative(root, source));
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

// The installed console starts with the project it was built from (src/core/settings.ts,
// builtFromProject). dist/ is not kept in the repository, so this path never is either.
write(join(out, "built-from.json"), `${JSON.stringify({ project: resolve(root, "..") })}\n`);

console.log(`Built ${scripts} scripts and ${assets} static files into ${relative(process.cwd(), out) || "."}`);
