// Reads the text of a Playwright test file without running it: where its
// tests are, what each one expects, which texts it looks for.
//
// The console needs this in three places: to say in plain words what a test
// does (words.ts), to check a generated test before it is kept, and to check
// that a repaired test still expects what it expected before (testrules.ts).
// It is a careful reading of text, not a TypeScript compiler: where it cannot
// be sure, the rules that use it refuse rather than guess.

export interface Literal { start: number; end: number; kind: "string" | "template" | "regex" | "number"; text: string }

export interface Scanned {
  /** The code with comments and the insides of texts blanked out; same length, so positions match. */
  masked: string;
  literals: Literal[];
  comments: { start: number; end: number; text: string }[];
}

const REGEX_MAY_FOLLOW = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
const KEYWORDS_BEFORE_REGEX = /^(?:return|typeof|case|in|of|await|void|delete|throw|new|else|do)$/;

function blank(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

/** Finds comments, texts, regular expressions and numbers; everything else is left as it is. */
export function scan(code: string): Scanned {
  const out: string[] = [];
  const literals: Literal[] = [];
  const comments: Scanned["comments"] = [];
  let at = 0;
  // The last character of code that is not white space, to tell a division from a regular expression.
  let last = "";
  let lastWord = "";
  let spaced = false;
  const push = (text: string) => { out.push(text); };
  while (at < code.length) {
    const char = code[at];
    const next = code[at + 1];
    if (char === "/" && next === "/") {
      let end = code.indexOf("\n", at);
      if (end < 0) end = code.length;
      comments.push({ start: at, end, text: code.slice(at + 2, end).trim() });
      push(blank(code.slice(at, end)));
      at = end;
      continue;
    }
    if (char === "/" && next === "*") {
      let end = code.indexOf("*/", at + 2);
      end = end < 0 ? code.length : end + 2;
      comments.push({ start: at, end, text: code.slice(at + 2, end - 2).trim() });
      push(blank(code.slice(at, end)));
      at = end;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      let end = at + 1;
      while (end < code.length && code[end] !== char) {
        if (code[end] === "\\") end += 1;
        // A template with ${...}: the console does not look inside; it is one text.
        end += 1;
      }
      end = Math.min(end + 1, code.length);
      literals.push({ start: at, end, kind: char === "`" ? "template" : "string", text: code.slice(at, end) });
      push(char + blank(code.slice(at + 1, end - 1)) + (end - at >= 2 ? code[end - 1] : ""));
      at = end;
      last = char;
      lastWord = "";
      continue;
    }
    if (char === "/" && (last === "" || REGEX_MAY_FOLLOW.has(last) || KEYWORDS_BEFORE_REGEX.test(lastWord))) {
      let end = at + 1;
      let inClass = false;
      while (end < code.length && code[end] !== "\n" && (inClass || code[end] !== "/")) {
        if (code[end] === "\\") end += 1;
        else if (code[end] === "[") inClass = true;
        else if (code[end] === "]") inClass = false;
        end += 1;
      }
      if (code[end] === "/") {
        end += 1;
        while (end < code.length && /[a-z]/.test(code[end])) end += 1;
        literals.push({ start: at, end, kind: "regex", text: code.slice(at, end) });
        push("/" + blank(code.slice(at + 1, end - 1)) + " ");
        at = end;
        last = "/";
        lastWord = "";
        continue;
      }
    }
    if (/[0-9]/.test(char) && !/[\w$]/.test(code[at - 1] ?? "")) {
      let end = at;
      while (end < code.length && /[0-9_.xa-fA-Fn]/.test(code[end])) end += 1;
      literals.push({ start: at, end, kind: "number", text: code.slice(at, end) });
      push(code.slice(at, end));
      at = end;
      last = "0";
      lastWord = "";
      continue;
    }
    push(char);
    if (/\s/.test(char)) {
      spaced = true;
    } else {
      last = char;
      // The word before a sign is kept until the next sign or word.
      lastWord = /[\w$]/.test(char) ? (spaced ? char : lastWord + char) : "";
      spaced = false;
    }
    at += 1;
  }
  return { masked: out.join(""), literals, comments };
}

/** The position of the bracket that closes the one at `open`, or -1. Works on masked code. */
export function closing(masked: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  for (let at = open; at < masked.length; at += 1) {
    const char = masked[at];
    if (pairs[char]) stack.push(pairs[char]);
    else if (char === ")" || char === "]" || char === "}") {
      if (stack.pop() !== char) return -1;
      if (stack.length === 0) return at;
    }
  }
  return -1;
}

/** The parts between commas that are not inside a bracket. Positions are in `masked`. */
export function splitTop(masked: string, start: number, end: number, separator = ","): [number, number][] {
  const parts: [number, number][] = [];
  let depth = 0;
  let from = start;
  for (let at = start; at < end; at += 1) {
    const char = masked[at];
    if (char === "(" || char === "[" || char === "{") depth += 1;
    else if (char === ")" || char === "]" || char === "}") depth -= 1;
    else if (char === separator && depth === 0) { parts.push([from, at]); from = at + 1; }
  }
  if (masked.slice(from, end).trim() !== "" || parts.length > 0) parts.push([from, end]);
  return parts;
}

export function lineOf(code: string, position: number): number {
  let line = 1;
  for (let at = 0; at < position && at < code.length; at += 1) if (code[at] === "\n") line += 1;
  return line;
}

/** The text a quoted literal stands for ("" when it is not a plain text). */
export function textOf(literal: string): string {
  const quote = literal[0];
  if ((quote !== '"' && quote !== "'" && quote !== "`") || literal[literal.length - 1] !== quote) return "";
  return literal.slice(1, -1).replace(/\\(["'`\\])/g, "$1");
}

export interface TestBlock {
  title: string;
  /** "" for a plain test; otherwise only, skip, fixme, fail or slow. */
  modifier: string;
  line: number;
  /** Where the whole call starts and ends, and where its function body is. */
  start: number;
  end: number;
  bodyStart: number;
  bodyEnd: number;
  /** The names of the groups it is written in, outermost first. */
  groups: string[];
}

export interface GroupBlock { title: string; modifier: string; start: number; end: number }

function firstTitle(code: string, scanned: Scanned, from: number, to: number): string {
  const literal = scanned.literals.find((item) => item.start >= from && item.start < to && item.kind !== "number" && item.kind !== "regex");
  // Only when the title is the first thing in the brackets.
  if (!literal || code.slice(from, literal.start).trim() !== "") return "";
  return textOf(literal.text);
}

/** The groups (test.describe) and the tests of a file, in the order they are written. */
export function readTests(code: string, scanned: Scanned = scan(code)): { tests: TestBlock[]; groups: GroupBlock[] } {
  const masked = scanned.masked;
  const groups: GroupBlock[] = [];
  const tests: TestBlock[] = [];
  const call = /(?<![\w$.])test((?:\s*\.\s*[A-Za-z]+)*)\s*\(/g;
  for (let match = call.exec(masked); match; match = call.exec(masked)) {
    const open = match.index + match[0].length - 1;
    const close = closing(masked, open);
    if (close < 0) continue;
    const chain = match[1].replace(/\s/g, "").split(".").filter(Boolean);
    const title = firstTitle(code, scanned, open + 1, close);
    if (chain[0] === "describe") {
      // test.describe.configure(...) is a setting, not a group.
      if (chain.includes("configure")) continue;
      groups.push({ title, modifier: chain.slice(1).filter((name) => name !== "serial" && name !== "parallel").join("."), start: match.index, end: close + 1 });
      continue;
    }
    if (chain.length > 0 && !["only", "skip", "fixme", "fail", "slow"].includes(chain[0])) continue;
    // A call without a title and a function (test.skip(condition) inside a test, test.slow()) is not a test.
    const arrow = masked.indexOf("=>", open);
    const bodyOpen = arrow >= 0 && arrow < close ? masked.indexOf("{", arrow) : -1;
    if (!title || bodyOpen < 0 || bodyOpen > close) {
      if (chain.length > 0) tests.push({ title: "", modifier: chain[0], line: lineOf(code, match.index), start: match.index, end: close + 1, bodyStart: close, bodyEnd: close, groups: [] });
      continue;
    }
    const bodyClose = closing(masked, bodyOpen);
    tests.push({
      title, modifier: chain[0] ?? "", line: lineOf(code, match.index), start: match.index, end: close + 1,
      bodyStart: bodyOpen + 1, bodyEnd: bodyClose < 0 ? close : bodyClose, groups: [],
    });
  }
  for (const test of tests) {
    test.groups = groups.filter((group) => group.start < test.start && group.end >= test.end).map((group) => group.title);
  }
  return { tests, groups };
}

export interface ExpectCall {
  /** "expect", "poll" (expect.poll) or "soft" (expect.soft). */
  kind: string;
  start: number;
  end: number;
  /** What is looked at: the text between the brackets of expect(...). */
  subject: string;
  subjectStart: number;
  subjectEnd: number;
  /** What follows: .not, .toBeVisible(), .toEqual(...); `args` is null for a name without brackets. */
  chain: { name: string; args: string | null }[];
}

/** Every expect(...) between two positions, with what is expected of it. */
export function readExpects(code: string, scanned: Scanned, from = 0, to = code.length): ExpectCall[] {
  const masked = scanned.masked;
  const found: ExpectCall[] = [];
  const call = /(?<![\w$.])expect(\s*\.\s*(?:poll|soft|configure))?\s*\(/g;
  call.lastIndex = from;
  for (let match = call.exec(masked); match && match.index < to; match = call.exec(masked)) {
    const open = match.index + match[0].length - 1;
    const close = closing(masked, open);
    if (close < 0) continue;
    const chain: ExpectCall["chain"] = [];
    let at = close + 1;
    for (;;) {
      const part = /^\s*\.\s*([A-Za-z_$][\w$]*)\s*(\()?/.exec(masked.slice(at));
      if (!part) break;
      if (part[2]) {
        const argsOpen = at + part[0].length - 1;
        const argsClose = closing(masked, argsOpen);
        if (argsClose < 0) break;
        chain.push({ name: part[1], args: code.slice(argsOpen + 1, argsClose) });
        at = argsClose + 1;
      } else {
        chain.push({ name: part[1], args: null });
        at += part[0].length;
      }
    }
    found.push({
      kind: (match[1] ?? "").replace(/[\s.]/g, "") || "expect", start: match.index, end: at,
      subject: code.slice(open + 1, close), subjectStart: open + 1, subjectEnd: close, chain,
    });
    call.lastIndex = Math.max(call.lastIndex, close);
  }
  return found;
}

/** Text with every run of white space as one space, so that a re-formatted line compares equal. */
export function squeeze(text: string): string {
  return text.replace(/\s+/g, " ").replace(/\s*([(){}[\],;:])\s*/g, "$1").trim();
}
