// Says whether the app that is running on this PC is a read-only test session:
// the dev server started with "npm run dev:readonly", or the built app served
// with "npm run preview:readonly". Ends with exit code 1 when it is not, so a
// test run can refuse to start against an app that would save changes.
//
//   npm run check:readonly                     (looks at http://localhost:8080)
//   node scripts/qa/check-readonly.mjs <address>
//
// It asks the server for the app's own files and reads them as text. It opens
// no browser, signs in nowhere and sends nothing to the backend.
//
// It tells what the server hands out, not what a browser has loaded: a test
// also looks for the label "Read-only test session" on the page itself.
const base = (process.argv[2] ?? "http://localhost:8080").replace(/\/+$/, "");

// The message the guard writes when it is switched on (src/lib/readOnlySession/
// install.ts). In a built app the setting is part of the words themselves.
const SWITCHED_ON = "[read-only session] on (VITE_READ_ONLY_SESSION=true)";
// The guard is told the backend's address in the statement that ends with that
// message, so this close in front of the message the address is the guard's own.
const GUARD_OWN = 300;
const MOST_FILES = 50;

async function ask(path) {
  const response = await fetch(`${base}${path}`, { headers: { Accept: "*/*" } });
  return {
    ok: response.ok,
    status: response.status,
    type: response.headers.get("content-type") ?? "",
    text: await response.text(),
  };
}

async function source(path) {
  const answer = await ask(path);
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
  return answer.text;
}

/** The dev server: it hands out the app's source files one by one. */
async function devProblem() {
  let flag;
  let main;
  try {
    [flag, main] = await Promise.all([source("/src/lib/readOnlySession/flag.ts"), source("/src/main.tsx")]);
  } catch (error) {
    return `no dev server of this app answered at ${base} (${error.message}).`;
  }

  // The dev server writes the settings it was started with into each file that
  // reads them, so the file itself tells whether the session is read-only.
  if (!/["']?VITE_READ_ONLY_SESSION["']?\s*:\s*["']true["']/.test(flag)) {
    return `the app at ${base} was started normally: it saves changes.`;
  }

  // The guard only covers everything when it is loaded before the rest of the app:
  // it has to be the first file of the app's own source that main.tsx imports.
  // (The dev server puts imports of libraries in front; those reach no backend.)
  const ownImports = [...main.matchAll(/^\s*import\s+(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm)]
    .map((found) => found[1])
    .filter((address) => address.startsWith("/src/") || address.startsWith("./"));
  if (!ownImports[0] || !/readOnlySession\/install/.test(ownImports[0])) {
    return "src/main.tsx no longer loads the read-only guard first.";
  }
  return null;
}

/** Other files a built file loads before its own code runs. */
function loadedFirst(text, from) {
  return [...text.matchAll(/\bimport\s*(?:[\w$*\s{},]+?\s*from\s*)?["'](\.{1,2}\/[^"']+)["']/g)].map(
    (found) => new URL(found[1], `${base}${from}`).pathname,
  );
}

/** The built app: one start file, named in the page. */
async function builtProblem(startFile) {
  const start = await ask(startFile);
  if (!start.ok || !/javascript/.test(start.type)) {
    return `the app at ${base} did not hand out its start file (${startFile} answered ${start.status}).`;
  }

  const on = start.text.indexOf(SWITCHED_ON);
  if (on < 0) {
    return `the app at ${base} is a normal build: it saves changes.`;
  }

  // Which backend the guard was told about: the address written just in front
  // of the message. Without it there is nothing to compare the order with.
  const inFront = start.text.slice(Math.max(0, on - GUARD_OWN), on);
  const address = [...inFront.matchAll(/["'`](https?:\/\/[^"'`\\\s]+)["'`]/g)].pop()?.[1];
  if (!address) {
    return "this build does not show which backend its read-only guard covers.";
  }
  // A Supabase project is also written as its name alone, in addresses the app puts together.
  const project = new URL(address).hostname.split(".")[0];
  const names = project.length >= 12 ? [address, project] : [address];

  // The guard only covers everything when nothing that knows the backend runs
  // before it: not earlier in the start file, and not in a file loaded first.
  const early = names.some((name) => {
    const first = start.text.indexOf(name);
    return first >= 0 && first < on - GUARD_OWN;
  });
  if (early) {
    return "this build reaches for the backend before the read-only guard is switched on.";
  }

  const seen = new Set([startFile]);
  const waiting = loadedFirst(start.text, startFile);
  while (waiting.length > 0) {
    const path = waiting.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    if (seen.size > MOST_FILES) {
      return "this build loads too many files before its own code to check them all.";
    }
    const file = await ask(path);
    if (!file.ok || !/javascript/.test(file.type)) {
      return `this build loads ${path} before the read-only guard, and that file could not be read.`;
    }
    if (names.some((name) => file.text.includes(name))) {
      return "this build loads code that knows the backend before the read-only guard is switched on.";
    }
    waiting.push(...loadedFirst(file.text, path));
  }

  // "npm run build:readonly" makes no service worker: one would answer reads
  // from its cache and stay behind in the browser for the next session.
  const worker = await ask("/service-worker.js");
  if (worker.ok && /javascript/.test(worker.type)) {
    return "this build has a service worker; a read-only test session is built without one.";
  }
  return null;
}

/** What is wrong, or null when the app is a read-only test session. */
async function problem() {
  let page;
  try {
    page = await ask("/");
  } catch (error) {
    return { found: `no app answered at ${base} (${error.cause?.code ?? error.message}).` };
  }

  const scripts = [...page.text.matchAll(/<script\b[^>]*\btype=["']module["'][^>]*>/gi)]
    .map((tag) => /\bsrc=["']([^"']+)["']/i.exec(tag[0])?.[1])
    .filter(Boolean);

  if (scripts.includes("/src/main.tsx")) {
    return { found: await devProblem(), kind: "dev server" };
  }
  if (scripts.length === 1 && /^\/assets\/[^?#]+\.js$/.test(scripts[0])) {
    return { found: await builtProblem(scripts[0]), kind: "built app" };
  }
  return { found: `what answers at ${base} is not this app.` };
}

const { found, kind } = await problem();
if (found) {
  console.error(`NOT SAFE: ${found}`);
  console.error("Stop it and start the app with: npm run dev:readonly   (or, as a built app: npm run preview:readonly)");
  // Not process.exit(): on Windows it can crash Node while a connection is still closing.
  process.exitCode = 1;
} else {
  console.log(`OK: the app at ${base} is a read-only test session (${kind}). Changes are held back in the browser.`);
}
