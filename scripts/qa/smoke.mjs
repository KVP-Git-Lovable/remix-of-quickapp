// A look at a PUBLISHED QuickApp from outside, after a release: does it answer,
// is it the normal app, are its own files there? Ends with exit code 1 when
// something is wrong.
//
//   npm run smoke -- https://app.example.com
//   node scripts/qa/smoke.mjs <address>
//
// It only fetches the app's own files (the page, its script, its manifest)
// and reads them as text. It opens no browser, signs in nowhere, sends
// nothing to the backend and changes nothing: safe against the live app.
import { appendFileSync } from "node:fs";

const base = (process.argv[2] ?? "").replace(/\/+$/, "");
if (!/^https?:\/\/[^/]+/.test(base)) {
  console.log("Give the address of the published app, for example: npm run smoke -- https://app.example.com");
  process.exitCode = 2;
} else {
  await main();
}

async function get(path) {
  try {
    const response = await fetch(`${base}${path}`, { redirect: "follow", headers: { Accept: "*/*" } });
    return { ok: response.ok, status: response.status, type: response.headers.get("content-type") ?? "", text: await response.text() };
  } catch (error) {
    return { ok: false, status: 0, type: "", text: "", error: String(error?.cause?.code ?? error?.message ?? error) };
  }
}

async function main() {
  const results = [];
  const check = (name, passed, detail = "", required = true) => results.push({ name, passed, detail, required });

  const page = await get("/");
  check("The app answers", page.ok && /html/i.test(page.type), page.ok ? page.type : `HTTP ${page.status} ${page.error ?? ""}`.trim());
  const hasRoot = /<div[^>]+id=["']root["']/.test(page.text);
  check("The page is the app's own page", hasRoot, hasRoot ? "" : 'no <div id="root">');
  const scripts = [...page.text.matchAll(/<script[^>]+type=["']module["'][^>]+src=["']([^"']+)["']/g)].map((m) => m[1]);
  check("The page loads the app's program", scripts.length > 0, scripts.length ? scripts[0] : "no module script in the page");

  let program = "";
  if (scripts.length > 0) {
    const first = scripts[0].startsWith("http") ? scripts[0].replace(base, "") : scripts[0];
    const file = await get(first.startsWith("/") ? first : `/${first}`);
    program = file.text;
    const fine = file.ok && /javascript/i.test(file.type) && file.text.length > 50_000;
    check("The app's program is there", fine, fine ? `${Math.round(file.text.length / 1024)} KB` : `HTTP ${file.status}, ${file.type || "no type"}, ${file.text.length} characters`);
  }

  // A test build must never be what people get.
  const all = `${page.text}\n${program}`;
  const readOnly = all.includes("[read-only session] on (VITE_READ_ONLY_SESSION=true)");
  check("It is not the read-only test build", !readOnly, readOnly ? "the read-only guard is switched on in this build: nothing can be saved" : "");
  const local = /https?:\/\/(127\.0\.0\.1|localhost|10\.0\.2\.2):54321/.test(all);
  check("It is not the browser-test build", !local, local ? "this build talks to a local test backend" : "");

  // A page of the app opened by its own address (the host must hand out the app for every path).
  const route = await get("/auth");
  const routeFine = route.ok && /<div[^>]+id=["']root["']/.test(route.text);
  check("A page opened by its address works (/auth)", routeFine, routeFine ? "" : `HTTP ${route.status}`);

  // Installed-app parts: reported, but a missing one does not fail the check.
  const manifest = await get("/manifest.webmanifest");
  check("The install manifest is there", manifest.ok && manifest.text.includes('"name"'), manifest.ok ? "" : `HTTP ${manifest.status}`, false);
  const worker = await get("/service-worker.js");
  check("The service worker is there", worker.ok && /javascript/i.test(worker.type), worker.ok ? "" : `HTTP ${worker.status}`, false);

  const failed = results.filter((r) => r.required && !r.passed);
  for (const r of results) {
    const mark = r.passed ? "ok  " : r.required ? "FAIL" : "note";
    console.log(`${mark}  ${r.name}${r.detail ? `: ${r.detail}` : ""}`);
  }
  console.log(failed.length === 0 ? `OK: ${base} serves the normal app.` : `NOT OK: ${failed.length} check(s) failed for ${base}.`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    const cell = (text) => String(text).replace(/\|/g, "\\|");
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [`### Published app: ${failed.length === 0 ? "all checks passed" : `${failed.length} check(s) failed`}`, "", "Only the app's own files were fetched; nothing was signed in to or changed.", "", "| Result | Check | Detail |", "|---|---|---|",
        ...results.map((r) => `| ${r.passed ? "✅" : r.required ? "❌" : "ℹ️"} | ${cell(r.name)} | ${cell(r.detail)} |`), ""].join("\n"),
    );
  }
  if (failed.length > 0) process.exitCode = 1;
}
