// Says in plain words what a Playwright test does and what it expects, from
// the text of the test. Nothing is run. A line the console cannot put into
// words is shown as it is written, shortened: better the test's own words than
// a guess.
import { matchesRoute, type Route } from "./pages.ts";
import { closing, readExpects, readTests, scan, splitTop, squeeze, textOf, type ExpectCall, type Scanned, type TestBlock } from "./testsource.ts";

const WHO: Record<string, string> = {
  rep: "the test sales rep", rep2: "the second test sales rep", admin: "the test administrator", sysadmin: "the test system administrator",
};

/** A text or a pattern as a person would read it: "Submit Order", collect payment. */
function shown(literal: string): string {
  const value = literal.trim();
  const text = textOf(value);
  if (text) return `"${text}"`;
  const pattern = /^\/(.*)\/[a-z]*$/s.exec(value);
  if (pattern) return `"${pattern[1].replace(/\\([/.$^()|?*+[\]{}-])/g, "$1").replace(/^\^|\$$/g, "")}"`;
  return squeeze(value).slice(0, 80);
}

const KINDS: Record<string, string> = {
  getByText: "the text", getByLabel: "the field", getByPlaceholder: "the field", getByTestId: "the element", getByTitle: "the element titled",
  getByAltText: "the picture", locator: "the element",
};

/** The thing on the page a line is about: the button "Submit Order", the text "E2E Retailer Beta". */
export function target(expression: string): string {
  const scanned = scan(expression);
  const calls = [...scanned.masked.matchAll(/\b(getBy[A-Za-z]+|locator)\s*\(/g)];
  const last = calls[calls.length - 1];
  if (!last) return /^\s*page\s*$/.test(expression) ? "the page" : squeeze(expression).slice(0, 80);
  const open = last.index + last[0].length - 1;
  const close = closing(scanned.masked, open);
  const inside = close < 0 ? "" : expression.slice(open + 1, close);
  const parts = close < 0 ? [] : splitTop(scanned.masked, open + 1, close).map(([from, to]) => expression.slice(from, to).trim());
  if (last[1] === "getByRole") {
    const name = /name:\s*((["'`])(?:(?!\2).)*\2|\/(?:[^/\\\n]|\\.)+\/[a-z]*)/.exec(inside)?.[1];
    return `the ${textOf(parts[0] ?? "") || "element"}${name ? ` ${shown(name)}` : ""}`;
  }
  return `${KINDS[last[1]] ?? "the element"} ${shown(parts[0] ?? "")}`.trim();
}

function words(name: string): string {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function argumentsOf(statement: string, scanned: Scanned, open: number): string[] {
  const close = closing(scanned.masked, open);
  if (close < 0) return [];
  return splitTop(scanned.masked, open + 1, close).map(([from, to]) => statement.slice(from, to).trim());
}

/** One line of a test that does something, in words ("" for a line that is not worth a step). */
export function actionWords(statement: string): string {
  const scanned = scan(statement);
  const masked = scanned.masked;
  const call = (pattern: RegExp): { before: string; args: string[] } | null => {
    const match = pattern.exec(masked);
    if (!match) return null;
    return { before: statement.slice(0, match.index), args: argumentsOf(statement, scanned, match.index + match[0].length - 1) };
  };
  const signIn = call(/\bsignIn\s*\(/);
  if (signIn) return `Sign in as ${WHO[textOf(signIn.args[1] ?? "")] ?? "a test user"}`;
  const goto = call(/\.\s*goto\s*\(/);
  if (goto) return `Open the page ${shown(goto.args[0] ?? "").replace(/^"|"$/g, "")}`;
  const offline = call(/\.\s*setOffline\s*\(/);
  if (offline) return offline.args[0] === "true" ? "Switch the internet connection off" : "Switch the internet connection on again";
  const wait = call(/\.\s*waitForTimeout\s*\(/);
  if (wait) return `Wait ${Math.round(Number((wait.args[0] ?? "0").replace(/_/g, "")) / 100) / 10} seconds`;
  if (/\.\s*waitFor(LoadState|URL|Response|Request)\s*\(/.test(masked)) return "";
  if (/\.\s*route\s*\(/.test(masked)) return "Change how the app's requests are answered, to imitate a slow or failing connection";
  if (/\.\s*reload\s*\(/.test(masked)) return "Load the page again";
  if (/\.\s*evaluate\s*\(/.test(masked)) return "Run a small script in the page";
  const acts: [RegExp, (thing: string, args: string[]) => string][] = [
    [/\.\s*click\s*\($/, (thing) => `Click ${thing}`],
    [/\.\s*dblclick\s*\($/, (thing) => `Double-click ${thing}`],
    [/\.\s*tap\s*\($/, (thing) => `Tap ${thing}`],
    [/\.\s*fill\s*\($/, (thing, args) => `Type ${/^["'`]/.test(args[0] ?? "") ? shown(args[0]) : "a value"} into ${thing}`],
    [/\.\s*pressSequentially\s*\($/, (thing, args) => `Type ${/^["'`]/.test(args[0] ?? "") ? shown(args[0]) : "a value"} into ${thing}`],
    [/\.\s*press\s*\($/, (thing, args) => `Press ${shown(args[0] ?? "")} in ${thing}`],
    [/\.\s*check\s*\($/, (thing) => `Tick ${thing}`],
    [/\.\s*uncheck\s*\($/, (thing) => `Untick ${thing}`],
    [/\.\s*selectOption\s*\($/, (thing, args) => `Choose ${shown(args[0] ?? "")} in ${thing}`],
    [/\.\s*hover\s*\($/, (thing) => `Point at ${thing}`],
    [/\.\s*setInputFiles\s*\($/, (thing) => `Choose a file for ${thing}`],
  ];
  // The last call of the line is the action; what stands before it is the element.
  const lastCall = [...masked.matchAll(/\.\s*([A-Za-z]+)\s*\(/g)].pop();
  if (lastCall) {
    const upTo = masked.slice(0, lastCall.index + lastCall[0].length);
    for (const [pattern, say] of acts) {
      if (pattern.test(upTo)) return say(target(statement.slice(0, lastCall.index)), argumentsOf(statement, scanned, lastCall.index + lastCall[0].length - 1));
    }
  }
  if (/(?<![\w$.])(db|dbInsert)\s*(<[^>()]*>)?\s*\(/.test(masked)) return /dbInsert/.test(masked) ? "Add a record to the test database" : "Read from the test database";
  if (/(?<![\w$.])connectorCall\s*\(/.test(masked)) {
    const name = call(/(?<![\w$.])connectorCall\s*\(/)?.args[0] ?? "";
    return `Call the server function ${shown(name)} as the Tally connector does`;
  }
  // A helper of the test file: its name and what it is given.
  const helper = /^(?:(?:const|let|var)\s+[^=]+=\s*)?(?:await\s+)?([A-Za-z_$][\w$]*)\s*\(/.exec(masked);
  if (helper && !["expect", "test", "String", "Number", "Boolean", "Array", "Object"].includes(helper[1])) {
    const given = argumentsOf(statement, scanned, helper.index + helper[0].length - 1).filter((arg) => /^["'`/]/.test(arg)).map((arg) => shown(arg).replace(/^"|"$/g, ""));
    return `${words(helper[1])}${given.length > 0 ? `: ${given.join(", ")}` : ""}`;
  }
  return "";
}

/** One expectation in words. */
export function expectWords(call: ExpectCall): string {
  const not = call.chain.some((part) => part.name === "not");
  const matcher = call.chain.filter((part) => part.args !== null).pop();
  const name = matcher?.name ?? "";
  const args = squeeze(matcher?.args ?? "");
  const first = args ? shown(argsFirst(matcher?.args ?? "")) : "";
  if (call.kind === "poll") return `After a moment, what the test reads ${not ? "is not" : "is"} ${args.slice(0, 220)}`;
  const thing = target(call.subject);
  const sentence: Record<string, [string, string]> = {
    toBeVisible: [`${thing} is shown`, `${thing} is not shown`],
    toBeHidden: [`${thing} is not shown`, `${thing} is shown`],
    toBeAttached: [`${thing} is on the page`, `${thing} is not on the page`],
    toBeEnabled: [`${thing} can be used`, `${thing} cannot be used`],
    toBeDisabled: [`${thing} cannot be used`, `${thing} can be used`],
    toBeChecked: [`${thing} is ticked`, `${thing} is not ticked`],
    toBeFocused: [`${thing} has the cursor`, `${thing} does not have the cursor`],
    toBeEmpty: [`${thing} is empty`, `${thing} is not empty`],
    toHaveText: [`${thing} says ${first}`, `${thing} does not say ${first}`],
    toContainText: [`${thing} contains ${first}`, `${thing} does not contain ${first}`],
    toHaveValue: [`${thing} holds ${first}`, `${thing} does not hold ${first}`],
    toHaveURL: [`The address fits ${first}`, `The address does not fit ${first}`],
    toHaveTitle: [`The page title fits ${first}`, `The page title does not fit ${first}`],
  };
  if (name === "toHaveCount") {
    const number = Number(args);
    if (number === 0) return not ? `${thing} is on the page` : `${thing} is not on the page`;
    return `${thing} ${not ? "does not appear" : "appears"} ${number === 1 ? "once" : `${args} times`}`;
  }
  if (sentence[name]) return sentence[name][not ? 1 : 0];
  const subject = squeeze(call.subject).slice(0, 120);
  const plain: Record<string, string> = { toEqual: "is", toBe: "is", toStrictEqual: "is exactly", toContain: "contains", toMatch: "fits", toBeGreaterThan: "is more than", toBeLessThan: "is less than", toHaveLength: "has this many entries:" };
  if (plain[name]) return `${subject} ${not ? "not: " : ""}${plain[name]} ${args.slice(0, 200)}`;
  return squeeze(`${subject} ${call.chain.map((part) => part.name).join(" ")} ${args}`).slice(0, 260);
}

function argsFirst(args: string): string {
  const scanned = scan(args);
  const [first] = splitTop(scanned.masked, 0, args.length);
  return first ? args.slice(first[0], first[1]) : args;
}

export interface TestWords { does: string[]; expects: string[]; addresses: string[] }

/** The addresses a piece of a test opens or expects to be on. */
function addressesIn(code: string, scanned: Scanned, from: number, to: number): string[] {
  const found: string[] = [];
  const masked = scanned.masked;
  for (const match of masked.slice(from, to).matchAll(/\.\s*(goto|toHaveURL|waitForURL)\s*\(/g)) {
    const open = from + match.index + match[0].length - 1;
    const literal = scanned.literals.find((item) => item.start > open && code.slice(open + 1, item.start).trim() === "");
    if (!literal) continue;
    const text = textOf(literal.text) || (/^\/(.*)\/[a-z]*$/s.exec(literal.text)?.[1] ?? "").replace(/\\\//g, "/").replace(/^\^|\$$/g, "");
    // A value put into an address (`/beat/${id}`) stands for one part of it.
    const address = /^\/[A-Za-z0-9/_:-]*/.exec(text.replace(/\$\{[^}]*\}/g, "x"))?.[0].replace(/(.)\/+$/, "$1");
    if (address) found.push(address);
  }
  return found;
}

/** What one test of a file does and expects, in the order it is written. */
export function describeTest(code: string, block: TestBlock, scanned: Scanned = scan(code)): TestWords {
  const masked = scanned.masked;
  const does: string[] = [];
  const expects: string[] = [];
  const expectCalls = readExpects(code, scanned, block.bodyStart, block.bodyEnd);
  const comments = scanned.comments.filter((comment) => comment.start >= block.bodyStart && comment.end <= block.bodyEnd && comment.text && !/^eslint|^@ts-|^prettier/.test(comment.text));
  let waiting: string[] = [];
  let nextComment = 0;
  for (const [from, to] of splitTop(masked, block.bodyStart, block.bodyEnd, ";")) {
    // Comments written before this line belong to it.
    while (nextComment < comments.length && comments[nextComment].start < to) {
      const text = comments[nextComment].text.replace(/^\d+\.\s*/, "");
      // A comment that goes on over several lines is one sentence.
      if (waiting.length > 0 && nextComment > 0 && code.slice(comments[nextComment - 1].end, comments[nextComment].start).trim() === "") waiting[waiting.length - 1] += ` ${text}`;
      else waiting.push(text);
      nextComment += 1;
    }
    const statement = code.slice(from, to).trim();
    if (!masked.slice(from, to).trim()) continue;
    const mine = expectCalls.filter((call) => call.start >= from && call.start < to);
    // An expectation at the start of the line is what the line is; one inside a larger line is a step with a check in it.
    const isExpectation = mine.length > 0 && /^(await\s+)?expect\b/.test(masked.slice(from, to).trim());
    const list = isExpectation ? expects : does;
    if (waiting.length > 0) {
      list.push(...waiting);
      // A commented step needs no second line that says the same in code words.
      waiting = [];
      if (!isExpectation) continue;
    }
    if (isExpectation) expects.push(...mine.map(expectWords));
    else {
      const said = actionWords(statement.replace(/\s+/g, " "));
      if (said) does.push(said);
    }
  }
  does.push(...waiting);
  return { does, expects, addresses: addressesIn(code, scanned, block.bodyStart, block.bodyEnd) };
}

/** The pages a test covers: the addresses it opens, and those the helpers of its file open for it. */
export function pagesOfTest(code: string, block: TestBlock, routes: readonly Route[], scanned: Scanned = scan(code)): string[] {
  const masked = scanned.masked;
  const addresses = addressesIn(code, scanned, block.bodyStart, block.bodyEnd);
  const body = masked.slice(block.bodyStart, block.bodyEnd);
  for (const helper of masked.matchAll(/(?:^|\n)(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (!new RegExp(`(?<![\\w$.])${helper[1].replace(/\$/g, "\\$")}\\s*\\(`).test(body)) continue;
    const open = masked.indexOf("{", closing(masked, helper.index + helper[0].length - 1));
    const close = open < 0 ? -1 : closing(masked, open);
    if (close > 0) addresses.push(...addressesIn(code, scanned, open, close));
  }
  const pages = new Set<string>();
  for (const address of addresses) {
    const route = routes.find((candidate) => matchesRoute(candidate.path, address));
    if (route) pages.add(route.path);
  }
  return [...pages];
}

/** Every test of a file with its words, by the line it starts on. */
export function describeFile(code: string, routes: readonly Route[]): Map<number, TestWords & { title: string; pages: string[] }> {
  const scanned = scan(code);
  const result = new Map<number, TestWords & { title: string; pages: string[] }>();
  for (const block of readTests(code, scanned).tests) {
    if (!block.title) continue;
    result.set(block.line, { title: block.title, ...describeTest(code, block, scanned), pages: pagesOfTest(code, block, routes, scanned) });
  }
  return result;
}
