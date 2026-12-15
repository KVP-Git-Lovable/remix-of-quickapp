// HTTP client for TallyPrime's local XML interface.
//
// A response is accepted only when it is structurally a successful export:
// HTTP 200 is necessary but never sufficient. TallyPrime answers HTTP 200 for
// rejected requests too, with the reason inside the XML.
import { AgentError } from "../errors.ts";
import { httpRequest, type FetchLike } from "../http.ts";
import { buildCollectionRequest, type CollectionSpec } from "./schema.ts";
import { at, child, childText, findDeep, parseXml, type XmlNode } from "./xml.ts";

export interface TallyClientOptions {
  url: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  exportTimeoutMs?: number;
}

export interface TallyObject {
  /** Response element name, e.g. LEDGER. */
  element: string;
  name: string | null;
  node: XmlNode;
}

/** Decodes a Tally response body. Tally may answer in UTF-8 or UTF-16LE. */
export function decodeTallyBody(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  // UTF-16LE without a BOM: every second byte of the ASCII markup is zero.
  if (bytes.length >= 4 && bytes[1] === 0 && bytes[3] === 0 && bytes[0] !== 0) return new TextDecoder("utf-16le").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

const clip = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 300);

/**
 * Validates an export response and returns its COLLECTION element.
 * Throws AgentError with code:
 *   tally_empty_response       - nothing came back
 *   tally_invalid_xml          - not parseable
 *   tally_request_rejected     - Tally reported a failure (STATUS 0, LINEERROR, bare RESPONSE)
 *   tally_unexpected_response  - well-formed, but not an export result
 */
export function readCollectionResponse(body: string): XmlNode {
  if (!body.trim()) {
    throw new AgentError("tally_empty_response", "TallyPrime returned an empty response", { retryable: true });
  }
  const root = parseXml(body);

  // A bare <RESPONSE>text</RESPONSE> is how Tally reports a request it could not process.
  if (root.name === "RESPONSE") {
    const lineError = findDeep(root, "LINEERROR")?.text;
    throw new AgentError("tally_request_rejected", `TallyPrime rejected the request: ${clip(lineError || root.text || "no reason given")}`, { retryable: true });
  }
  if (root.name !== "ENVELOPE") {
    throw new AgentError("tally_unexpected_response", `TallyPrime returned an unexpected document (<${root.name}>)`, { retryable: true });
  }

  const status = childText(at(root, "HEADER"), "STATUS");
  const data = at(root, "BODY", "DATA");
  const lineError = findDeep(root, "LINEERROR")?.text;
  if (lineError) {
    throw new AgentError("tally_request_rejected", `TallyPrime reported an error: ${clip(lineError)}`, { retryable: true });
  }
  if (status !== null && status !== "1") {
    const reason = findDeep(at(root, "HEADER"), "DESC")?.text || findDeep(at(root, "BODY", "DESC"), "DESC")?.text || data?.text || "";
    throw new AgentError("tally_request_rejected", `TallyPrime reported failure (status ${clip(status)})${reason ? `: ${clip(reason)}` : ""}`, { retryable: true });
  }
  const collection = child(data, "COLLECTION");
  if (!collection) {
    throw new AgentError("tally_unexpected_response", "TallyPrime's response contains no collection data", { retryable: true });
  }
  return collection;
}

function objectName(node: XmlNode): string | null {
  const fromAttr = node.attrs.NAME?.trim();
  if (fromAttr) return fromAttr;
  const direct = child(node, "NAME");
  if (direct?.text) return direct.text;
  const listed = findDeep(child(node, "LANGUAGENAME.LIST") ?? child(node, "NAME.LIST"), "NAME");
  return listed?.text || null;
}

export class TallyClient {
  #url: string;
  #fetch: FetchLike;
  #timeoutMs: number;
  #exportTimeoutMs: number;

  constructor(options: TallyClientOptions) {
    this.#url = options.url;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#timeoutMs = options.timeoutMs ?? 10_000;
    this.#exportTimeoutMs = options.exportTimeoutMs ?? 120_000;
  }

  /** Sends an XML request and returns the decoded response body. */
  async post(xml: string, timeoutMs = this.#timeoutMs): Promise<string> {
    const response = await httpRequest(this.#fetch, this.#url, {
      method: "POST",
      headers: { "Content-Type": "text/xml; charset=utf-8" },
      body: new TextEncoder().encode(xml),
      timeoutMs,
      errorPrefix: "tally",
      target: "TallyPrime",
    });
    if (response.status !== 200) {
      throw new AgentError("tally_http_error", `TallyPrime answered with HTTP ${response.status}`, { retryable: true, status: response.status });
    }
    return decodeTallyBody(response.bytes);
  }

  /** Sends an import request. Uses the long timeout: TallyPrime may be busy while it stores the data. */
  async importData(xml: string): Promise<string> {
    return this.post(xml, this.#exportTimeoutMs);
  }

  /**
   * Is something answering on the Tally port? Uses a plain GET, which Tally's
   * HTTP server answers with a short status document. Never throws.
   */
  async ping(): Promise<{ reachable: boolean; banner: string | null; error: string | null }> {
    try {
      const response = await httpRequest(this.#fetch, this.#url, {
        method: "GET", timeoutMs: this.#timeoutMs, errorPrefix: "tally", target: "TallyPrime",
      });
      const text = decodeTallyBody(response.bytes).replace(/<[^>]*>/g, " ");
      return { reachable: true, banner: clip(text) || null, error: null };
    } catch (error) {
      return { reachable: false, banner: null, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Raw response of an export request (diagnostics).
   * `quick` uses the short connectivity timeout instead of the long export
   * timeout: for small requests that must not hold up the heartbeat when
   * TallyPrime is not answering (for example while it shows a dialog).
   */
  async exportRaw(spec: CollectionSpec, company?: string | null, options: { quick?: boolean } = {}): Promise<string> {
    return this.post(buildCollectionRequest(spec, company), options.quick ? this.#timeoutMs : this.#exportTimeoutMs);
  }

  /** Exports a collection and returns its objects. Throws on any Tally-reported or structural failure. */
  async exportCollection(spec: CollectionSpec, company?: string | null, options: { quick?: boolean } = {}): Promise<TallyObject[]> {
    const collection = readCollectionResponse(await this.exportRaw(spec, company, options));
    return collection.children.map((node) => ({ element: node.name, name: objectName(node), node }));
  }
}
