// The rules a test file must keep, checked by the console itself and not left
// to the agent that wrote it.
//
//   - A generated test (Playwright's generator agent) must use the project's
//     own helpers (e2e/fixtures.ts, which stops every request that leaves this
//     PC), must not be switched off or singled out, and must hold no sign-in
//     and no address outside this PC.
//   - A repaired test (Playwright's healer agent) may change how the test finds
//     things on the page. It may not change what the test expects: the same
//     tests, the same expectations in the same order, the same values, the same
//     texts looked for, the same reads of the database.
//
// Where the reading of the file is not sure, the answer is a refusal with the
// reason. A person then looks at the change.
import { closing, readExpects, readTests, scan, squeeze, type ExpectCall, type Scanned } from "./testsource.ts";

const LOCAL_ADDRESS = /^(https?|wss?):\/\/(127\.0\.0\.1|localhost)([:/]|$)/i;

/** Matchers that look at an element of the page: for them the way to the element may change. */
const PAGE_MATCHERS = new Set([
  "toBeVisible", "toBeHidden", "toBeAttached", "toBeEnabled", "toBeDisabled", "toBeChecked", "toBeEditable", "toBeEmpty", "toBeFocused",
  "toBeInViewport", "toHaveText", "toContainText", "toHaveCount", "toHaveValue", "toHaveValues", "toHaveAttribute", "toHaveClass",
  "toContainClass", "toHaveCSS", "toHaveId", "toHaveRole", "toHaveAccessibleName", "toHaveAccessibleDescription", "toHaveJSProperty",
]);

function importsOf(code: string): { line: string; from: string; typeOnly: boolean }[] {
  const found: { line: string; from: string; typeOnly: boolean }[] = [];
  const pattern = /^[ \t]*import\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["'];?/gm;
  for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
    found.push({ line: squeeze(match[0]), from: match[3], typeOnly: Boolean(match[1]) });
  }
  const bare = /^[ \t]*import\s*["']([^"']+)["'];?/gm;
  for (let match = bare.exec(code); match; match = bare.exec(code)) found.push({ line: squeeze(match[0]), from: match[1], typeOnly: false });
  return found;
}

function switchedOff(code: string, scanned: Scanned): string[] {
  const problems: string[] = [];
  const marks = /(?<![\w$])(test|describe|it)((?:\s*\.\s*[A-Za-z]+)*?)\s*\.\s*(only|skip|fixme|fail)\b/g;
  for (let match = marks.exec(scanned.masked); match; match = marks.exec(scanned.masked)) {
    problems.push(`It uses ${squeeze(match[0])}, which switches a test off, singles one out or expects it to fail.`);
  }
  if (/\bexpect\s*\.\s*soft\b/.test(scanned.masked)) problems.push("It uses expect.soft, which lets a test go on after a failed expectation.");
  return [...new Set(problems)];
}

/**
 * A filter({ has: X }) looks for X inside the element it filters. X built from a variable
 * that holds a region of the page (`main.getByRole(...)`), or from the main region itself,
 * is looked for around the element and is never found: the first generated test here failed
 * three runs for exactly that, before it reached what it was meant to test.
 */
function outsideHas(masked: string): boolean {
  return /\bhas(Not)?\s*:\s*(?!page\b)[A-Za-z_$][\w$]*\s*\.\s*(getBy\w+|locator)\s*\(/.test(masked)
    || /\bhas(Not)?\s*:\s*page\s*\.\s*getByRole\s*\(\s*[^)]*\)\s*\.\s*(getBy\w+|locator)\s*\(/.test(masked);
}

/** What a generated test file does that it must not; empty when it may be kept. */
export function generatedProblems(code: string, secrets: readonly string[] = []): string[] {
  const problems: string[] = [];
  const scanned = scan(code);
  const imports = importsOf(code);
  const fixtures = imports.filter((item) => /^(\.\.?\/)+fixtures(\.ts)?$/.test(item.from) && !item.typeOnly);
  if (!fixtures.some((item) => /[{,\s]test[,\s}]/.test(item.line))) {
    problems.push("It does not take `test` from e2e/fixtures.ts. Only that `test` stops requests that leave this PC.");
  }
  for (const item of imports) {
    if (fixtures.includes(item)) continue;
    if (item.from === "@playwright/test" && item.typeOnly) continue;
    problems.push(item.from === "@playwright/test"
      ? "It imports from @playwright/test directly. A test here imports from e2e/fixtures.ts."
      : `It imports "${item.from}". A generated test uses e2e/fixtures.ts and nothing else.`);
  }
  if (/(?<![\w$.])(require|import)\s*\(/.test(scanned.masked)) problems.push("It loads another file while it runs (require or import()).");
  if (/\bprocess\s*\.\s*env\b/.test(scanned.masked)) problems.push("It reads the environment of this PC (process.env).");
  if (/\bunroute(All)?\s*\(/.test(scanned.masked)) problems.push("It removes a request rule (unroute), which could let a request leave this PC.");
  problems.push(...switchedOff(code, scanned));
  if (outsideHas(scanned.masked)) {
    problems.push("Inside filter({ has }) it looks for something that lies around the element, not in it (a locator that starts from a variable or from the main region). Such a filter never matches, so the test fails before it tests anything. Inside has, start from page: has: page.getByRole(...).");
  }

  const { tests } = readTests(code, scanned);
  const real = tests.filter((test) => test.title);
  if (real.length === 0) problems.push("It holds no test.");
  for (const test of real) {
    if (readExpects(code, scanned, test.bodyStart, test.bodyEnd).length === 0) problems.push(`The test "${test.title}" expects nothing, so it could never fail.`);
  }
  for (const literal of scanned.literals) {
    if (literal.kind === "number") continue;
    for (const address of literal.text.match(/(https?|wss?):\/\/[^\s"'`)\\]+/gi) ?? []) {
      if (!LOCAL_ADDRESS.test(address)) problems.push(`It names an address outside this PC (${address.slice(0, 60)}).`);
    }
  }
  for (const secret of secrets) {
    if (secret.length >= 6 && code.includes(secret)) problems.push("It holds a test sign-in as text. A test signs in with signIn(page, \"rep\") and never names an e-mail address or a password.");
  }
  return [...new Set(problems)];
}

function literalsIn(scanned: Scanned, from: number, to: number): string[] {
  return scanned.literals.filter((item) => item.start >= from && item.end <= to).map((item) => item.text);
}

/** Calls of the helpers that read or fill the database, sign in or call a server function, with what they are given. */
function helperCalls(code: string, scanned: Scanned): string[] {
  const found: string[] = [];
  const call = /(?<![\w$.])(db|dbInsert|connectorCall|user|signIn)\s*(?:<[^>()]*>)?\s*\(/g;
  for (let match = call.exec(scanned.masked); match; match = call.exec(scanned.masked)) {
    const open = match.index + match[0].length - 1;
    const close = closing(scanned.masked, open);
    // The lines that define these helpers are not calls of them.
    if (close < 0 || /\bfunction\s+$/.test(scanned.masked.slice(Math.max(0, match.index - 12), match.index))) continue;
    found.push(`${match[1]}(${squeeze(code.slice(open + 1, close))})`);
  }
  return found.sort();
}

function count(masked: string, pattern: RegExp): number {
  return (masked.match(pattern) ?? []).length;
}

function matcherOf(call: ExpectCall): string {
  return call.chain.filter((part) => part.args !== null).map((part) => part.name).pop() ?? "";
}

function sameExpectation(before: ExpectCall, after: ExpectCall, beforeScan: Scanned, afterScan: Scanned, where: string): string {
  const names = (call: ExpectCall) => call.chain.map((part) => part.name).join(".");
  if (before.kind !== after.kind || names(before) !== names(after)) {
    return `${where}: the expectation "${squeeze(`expect(…).${names(before)}`)}" became "${squeeze(`expect(…).${names(after)}`)}".`;
  }
  for (let index = 0; index < before.chain.length; index += 1) {
    const was = before.chain[index].args;
    const is = after.chain[index].args;
    if (was !== null && is !== null && squeeze(was) !== squeeze(is)) {
      return `${where}: .${before.chain[index].name}(${squeeze(was).slice(0, 80)}) became .${after.chain[index].name}(${squeeze(is).slice(0, 80)}). The expected value must stay.`;
    }
  }
  if (squeeze(before.subject) === squeeze(after.subject)) return "";
  if (before.kind !== "expect" || !PAGE_MATCHERS.has(matcherOf(before))) {
    return `${where}: what is looked at changed from "${squeeze(before.subject).slice(0, 100)}" to "${squeeze(after.subject).slice(0, 100)}". Only the way to an element of the page may change.`;
  }
  // The way to the element changed. The texts it is found by are part of what the test expects to see.
  const kept = literalsIn(afterScan, after.subjectStart, after.subjectEnd);
  for (const text of literalsIn(beforeScan, before.subjectStart, before.subjectEnd)) {
    const at = kept.indexOf(text);
    if (at < 0) return `${where}: the test looked for ${text.slice(0, 80)} and no longer does.`;
    kept.splice(at, 1);
  }
  return "";
}

/** What a repair changed that a repair must not change; empty when the test still expects what it did. */
export function repairProblems(before: string, after: string): string[] {
  const problems: string[] = [];
  const was = scan(before);
  const is = scan(after);
  problems.push(...switchedOff(after, is).filter((problem) => !switchedOff(before, was).includes(problem)));

  const importsBefore = importsOf(before).map((item) => item.line).sort().join("\n");
  const importsAfter = importsOf(after).map((item) => item.line).sort().join("\n");
  if (importsBefore !== importsAfter) problems.push("The import lines changed. A repair keeps the helpers the test uses.");

  const testsBefore = readTests(before, was).tests.filter((test) => test.title);
  const testsAfter = readTests(after, is).tests.filter((test) => test.title);
  const titles = (tests: typeof testsBefore) => tests.map((test) => [...test.groups, test.title].join(" › "));
  if (titles(testsBefore).join("\n") !== titles(testsAfter).join("\n")) {
    problems.push("The tests of the file are not the same as before (one was added, removed, renamed or moved).");
    return problems;
  }
  for (let index = 0; index < testsBefore.length; index += 1) {
    const where = `In "${testsBefore[index].title}"`;
    const expectsBefore = readExpects(before, was, testsBefore[index].bodyStart, testsBefore[index].bodyEnd);
    const expectsAfter = readExpects(after, is, testsAfter[index].bodyStart, testsAfter[index].bodyEnd);
    if (expectsBefore.length !== expectsAfter.length) {
      problems.push(`${where}: it had ${expectsBefore.length} expectations and now has ${expectsAfter.length}.`);
      continue;
    }
    for (let at = 0; at < expectsBefore.length; at += 1) {
      const problem = sameExpectation(expectsBefore[at], expectsAfter[at], was, is, where);
      if (problem) problems.push(problem);
    }
  }
  // Expectations outside a test (in a helper of the file) count too.
  const all = (code: string, scanned: Scanned) => readExpects(code, scanned).map((call) => `${call.kind}.${call.chain.map((part) => `${part.name}(${part.args === null ? "" : squeeze(part.args)})`).join(".")}`);
  if (all(before, was).length !== all(after, is).length) problems.push("The number of expectations in the file changed.");
  else if (all(before, was).join("\n") !== all(after, is).join("\n") && problems.length === 0) problems.push("An expectation in a helper of the file changed.");

  if (helperCalls(before, was).join("\n") !== helperCalls(after, is).join("\n")) {
    problems.push("A read of the database, a sign-in or a call of a server function changed (db, dbInsert, connectorCall, user, signIn). A repair leaves them as they are.");
  }
  // Ways to step around an expectation without removing it.
  const ways: [RegExp, string][] = [
    [/\.\s*catch\s*\(/g, "a .catch(...) that swallows a failure"],
    [/(?<![\w$])try\s*\{/g, "a try block"],
    [/(?<![\w$])if\s*\(/g, "a condition (if)"],
    [/(?<![\w$])return(?![\w$])/g, "a return"],
    [/\?\s*\./g, "an optional step (?.)"],
    [/(?<![\w$])(while|for)\s*\(/g, "a loop"],
  ];
  for (const [pattern, name] of ways) {
    if (count(is.masked, pattern) > count(was.masked, pattern)) problems.push(`The repair adds ${name}, which can make an expectation be skipped.`);
  }
  return [...new Set(problems)];
}
