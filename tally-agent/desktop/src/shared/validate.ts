// Validation of everything the window sends to the main process.
//
// The main process runs these on every request (it never trusts the window);
// the window runs the same functions first to show a helpful message.
// Pure functions: no Node.js or browser APIs.
import type { PairRequest, SaveSettingsRequest } from "./ipc.ts";

export type Validation<T> = { ok: true; value: T } | { ok: false; message: string };

const PAIRING_CODE = /^TALLY-[0-9A-F]{12}$/;
/** What people actually type: the 12 characters with or without "TALLY", and with stray dashes. */
const TYPED_CODE = /^(?:TALLY)?([0-9A-F]{12})$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

function plainObject(input: unknown, allowed: readonly string[]): Record<string, unknown> | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return null;
  for (const key of Object.keys(input)) if (!allowed.includes(key)) return null;
  return input as Record<string, unknown>;
}

/** Upper case, no spaces, and always in the form QuickApp issued: TALLY-XXXXXXXXXXXX. */
export function normalizePairingCode(value: string): string {
  const compact = value.replace(/\s+/g, "").toUpperCase();
  const typed = TYPED_CODE.exec(compact.replaceAll("-", ""));
  return typed ? `TALLY-${typed[1]}` : compact;
}

export function validatePairingCode(value: unknown): Validation<string> {
  if (typeof value !== "string" || value.length > 64) return fail("Enter the pairing code from the QuickApp Admin Panel");
  const code = normalizePairingCode(value);
  if (!code) return fail("Enter the pairing code from the QuickApp Admin Panel");
  if (!PAIRING_CODE.test(code)) return fail("A pairing code looks like TALLY-XXXXXXXXXXXX");
  return { ok: true, value: code };
}

export function validateAgentName(value: unknown): Validation<string> {
  if (typeof value !== "string") return fail("Enter a name for this connector");
  const name = value.trim();
  if (!name) return fail("Enter a name for this connector");
  if (name.length > 120) return fail("The connector name can be at most 120 characters");
  if (CONTROL_CHARS.test(name)) return fail("The connector name contains characters that cannot be used");
  return { ok: true, value: name };
}

/** `allowEmpty` is for settings saved before the address is known. */
export function validateSupabaseUrl(value: unknown, allowEmpty = false): Validation<string> {
  if (typeof value !== "string" || value.length > 300) return fail("Enter the QuickApp Cloud address");
  const text = value.trim().replace(/\/+$/, "");
  if (!text) return allowEmpty ? { ok: true, value: "" } : fail("Enter the QuickApp Cloud address");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return fail("The QuickApp Cloud address is not a valid address (it starts with https://)");
  }
  const local = url.protocol === "http:" && LOOPBACK.has(url.hostname);
  if (url.protocol !== "https:" && !local) return fail("The QuickApp Cloud address must start with https://");
  if (url.username || url.password) return fail("The QuickApp Cloud address must not contain a user name or password");
  if (url.search || url.hash) return fail("The QuickApp Cloud address must not contain ? or #");
  return { ok: true, value: text };
}

export function validateTallyPort(value: unknown): Validation<number> {
  const port = typeof value === "string" && /^\d{1,5}$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    return fail("The Tally port is a whole number between 1 and 65535 (TallyPrime uses 9000 by default)");
  }
  return { ok: true, value: port };
}

export function validatePairRequest(input: unknown): Validation<PairRequest> {
  const object = plainObject(input, ["pairingCode", "agentName", "supabaseUrl"]);
  if (!object) return fail("The request is not valid");
  // Empty or absent: pair against the address the application already has.
  const supabaseUrl = validateSupabaseUrl(object.supabaseUrl === undefined ? "" : object.supabaseUrl, true);
  if (!supabaseUrl.ok) return supabaseUrl;
  const pairingCode = validatePairingCode(object.pairingCode);
  if (!pairingCode.ok) return pairingCode;
  const agentName = validateAgentName(object.agentName);
  if (!agentName.ok) return agentName;
  return { ok: true, value: { pairingCode: pairingCode.value, agentName: agentName.value, supabaseUrl: supabaseUrl.value } };
}

const BOOLEAN_KEYS = ["autoStartAgent", "startWithWindows", "minimizeToTray"] as const;

export function validateSettingsRequest(input: unknown): Validation<SaveSettingsRequest> {
  const object = plainObject(input, ["supabaseUrl", "tallyPort", "agentName", ...BOOLEAN_KEYS]);
  if (!object) return fail("The request is not valid");
  const value: SaveSettingsRequest = {};
  if (object.supabaseUrl !== undefined) {
    const result = validateSupabaseUrl(object.supabaseUrl, true);
    if (!result.ok) return result;
    value.supabaseUrl = result.value;
  }
  if (object.tallyPort !== undefined) {
    const result = validateTallyPort(object.tallyPort);
    if (!result.ok) return result;
    value.tallyPort = result.value;
  }
  if (object.agentName !== undefined) {
    const result = validateAgentName(object.agentName);
    if (!result.ok) return result;
    value.agentName = result.value;
  }
  for (const key of BOOLEAN_KEYS) {
    if (object[key] === undefined) continue;
    if (typeof object[key] !== "boolean") return fail("The request is not valid");
    value[key] = object[key];
  }
  return { ok: true, value };
}

/** The sequence number a log viewer has already seen. Anything else means "from the start". */
export function validateAfterSeq(input: unknown): number {
  return typeof input === "number" && Number.isSafeInteger(input) && input >= 0 ? input : 0;
}
