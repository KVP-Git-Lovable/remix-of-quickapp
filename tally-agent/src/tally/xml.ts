// Minimal XML reader/writer for TallyPrime messages. Dependency-free.
//
// Tally's XML is simple (elements, attributes, text) but not always strictly
// valid: it emits numeric character references for control characters (for
// example "&#4; Primary"), which strict parsers reject. This reader drops
// those characters instead of failing. Element and attribute names are
// upper-cased so lookups do not depend on Tally's casing.
import { AgentError } from "../errors.ts";

export interface XmlNode {
  /** Upper-cased tag name. */
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Concatenated text directly inside this element, trimmed. */
  text: string;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function isAllowedCodePoint(code: number): boolean {
  return code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
}

export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && isAllowedCodePoint(code) ? String.fromCodePoint(code) : "";
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

export function escapeXml(value: string): string {
  return value
    // Characters XML cannot carry at all.
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** Writes a node back as XML. Elements without any content are left out. */
export function serializeXml(node: XmlNode): string {
  const inner = node.children.map(serializeXml).join("") || escapeXml(node.text);
  if (!inner) return "";
  const attrs = Object.entries(node.attrs).map(([name, value]) => ` ${name}="${escapeXml(value)}"`).join("");
  return `<${node.name}${attrs}>${inner}</${node.name}>`;
}

const fail = (what: string) => new AgentError("tally_invalid_xml", `TallyPrime returned XML that could not be read (${what})`, { retryable: true });

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    attrs[match[1].toUpperCase()] = decodeEntities(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

/** Parses a document and returns its root element. Throws AgentError("tally_invalid_xml"). */
export function parseXml(input: string): XmlNode {
  const text = input.replace(/^﻿/, "");
  const root: XmlNode = { name: "#DOCUMENT", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const buffers: string[][] = [[]];
  let pos = 0;

  const pushText = (raw: string, decode: boolean) => {
    if (raw) buffers[buffers.length - 1].push(decode ? decodeEntities(raw) : raw);
  };

  while (pos < text.length) {
    const lt = text.indexOf("<", pos);
    if (lt === -1) { pushText(text.slice(pos), true); break; }
    pushText(text.slice(pos, lt), true);

    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end === -1) throw fail("unterminated comment");
      pos = end + 3;
    } else if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end === -1) throw fail("unterminated CDATA");
      pushText(text.slice(lt + 9, end), false);
      pos = end + 3;
    } else if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      if (end === -1) throw fail("unterminated declaration");
      pos = end + 2;
    } else if (text.startsWith("<!", lt)) {
      const end = text.indexOf(">", lt + 2);
      if (end === -1) throw fail("unterminated declaration");
      pos = end + 1;
    } else {
      const gt = text.indexOf(">", lt + 1);
      if (gt === -1) throw fail("unterminated tag");
      let inner = text.slice(lt + 1, gt);
      if (inner.startsWith("/")) {
        const name = inner.slice(1).trim().toUpperCase();
        const node = stack.pop();
        const buffer = buffers.pop();
        if (!node || !buffer || stack.length === 0 || node.name !== name) throw fail(`unexpected </${name}>`);
        node.text = buffer.join("").trim();
      } else {
        const selfClosing = inner.endsWith("/");
        if (selfClosing) inner = inner.slice(0, -1);
        const space = inner.search(/\s/);
        const name = (space === -1 ? inner : inner.slice(0, space)).trim().toUpperCase();
        if (!name) throw fail("empty tag name");
        const node: XmlNode = { name, attrs: space === -1 ? {} : parseAttributes(inner.slice(space)), children: [], text: "" };
        stack[stack.length - 1].children.push(node);
        if (!selfClosing) { stack.push(node); buffers.push([]); }
      }
      pos = gt + 1;
    }
  }

  if (stack.length !== 1) throw fail(`<${stack[stack.length - 1].name}> is not closed`);
  if (root.children.length !== 1) throw fail(root.children.length === 0 ? "no root element" : "more than one root element");
  return root.children[0];
}

export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  const upper = name.toUpperCase();
  return node?.children.find((item) => item.name === upper);
}

export function childrenOf(node: XmlNode | undefined, name: string): XmlNode[] {
  const upper = name.toUpperCase();
  return node ? node.children.filter((item) => item.name === upper) : [];
}

/** Text of a direct child, or null when the child is missing or empty. */
export function childText(node: XmlNode | undefined, name: string): string | null {
  const text = child(node, name)?.text ?? "";
  return text === "" ? null : text;
}

/** Follows a path of direct children. */
export function at(node: XmlNode | undefined, ...path: string[]): XmlNode | undefined {
  let current = node;
  for (const name of path) current = child(current, name);
  return current;
}

/** First descendant with the given name (depth-first), or undefined. */
export function findDeep(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined;
  const upper = name.toUpperCase();
  for (const item of node.children) {
    if (item.name === upper) return item;
    const nested = findDeep(item, upper);
    if (nested) return nested;
  }
  return undefined;
}
