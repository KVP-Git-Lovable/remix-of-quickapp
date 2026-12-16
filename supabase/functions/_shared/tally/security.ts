// Dependency-free security helpers for the Tally Edge Functions.
// Kept free of Deno/npm imports so the same file is unit-testable under
// `deno test` and under plain `node --test` (see security.test.ts).

/** The only job types a signed-in administrator may create from the browser. */
export const MANUAL_COMMANDS = ["PULL_MASTERS", "PULL_OUTSTANDING", "RUN_SYNC"] as const;
export type ManualCommand = (typeof MANUAL_COMMANDS)[number];

export function isManualCommand(value: unknown): value is ManualCommand {
  return typeof value === "string" && (MANUAL_COMMANDS as readonly string[]).includes(value);
}

/**
 * Commands that actually do something in the MVP. The others are recognised
 * (so the caller gets a clear "not available yet") but are never queued; the
 * same rule is enforced in tally_enqueue_manual_command (SQLSTATE TL004).
 */
export const AVAILABLE_MANUAL_COMMANDS: readonly ManualCommand[] = ["PULL_MASTERS"];

export function isAvailableManualCommand(value: unknown): boolean {
  return isManualCommand(value) && AVAILABLE_MANUAL_COMMANDS.includes(value);
}

/** Connection states an agent may report for TallyPrime. */
export const TALLY_STATUSES = ["connected", "disconnected", "no_company", "error"] as const;
export type TallyStatus = (typeof TALLY_STATUSES)[number];

/**
 * What a connector may report through tally-agent-status. The same names are in
 * tally_report_connection (SQL) and in ConnectionReport (tally-agent/src/apiClient.ts).
 */
export const CONNECTION_REASONS = [
  "tally_unreachable", "tally_not_answering", "tally_error", "no_company", "several_companies", "wrong_company", "stopped", "quickapp_error",
] as const;
export const CLOSED_REASONS = ["connector_closed", "connector_disconnected"] as const;
/** Known to the connector only once QuickApp can be reached again. */
export const LATE_REASONS = ["quickapp_unreachable", "quickapp_error"] as const;

/** A Tally company GUID is opaque to the server: non-empty, bounded, no control characters. */
export function isPlausibleCompanyGuid(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  // deno-lint-ignore no-control-regex
  return trimmed.length >= 1 && trimmed.length <= 200 && !/[\u0000-\u001f\u007f]/.test(trimmed);
}

/** One message for every pairing failure, so responses cannot be used to enumerate codes. */
export const GENERIC_PAIRING_ERROR = "Pairing code is invalid or has expired";
/** One message for every device-authentication failure (unknown, malformed or revoked). */
export const GENERIC_AGENT_AUTH_ERROR = "Invalid or revoked agent token";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** Canonical form that is hashed: upper-case with all whitespace removed. */
export function normalizePairingCode(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, "").toUpperCase() : "";
}

/** Cheap shape check so obviously malformed input never reaches the database. */
export function isPlausiblePairingCode(code: string): boolean {
  return /^TALLY-[0-9A-F]{12}$/.test(code);
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 256 random bits from the platform CSPRNG, hex encoded behind a fixed prefix. */
export function randomToken(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `${prefix}${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Best-effort caller address for rate limiting. The value is only ever used
 * hashed. If no address header is present every caller shares one bucket,
 * which fails safe (stricter, never looser).
 */
export function clientAddress(headers: Headers): string {
  const direct = headers.get("cf-connecting-ip") ?? headers.get("x-real-ip");
  if (direct && direct.trim()) return direct.trim().slice(0, 100);
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 100);
  }
  return "unknown";
}

export interface ManualJobRequest {
  command: ManualCommand;
  idempotencyKey: string;
  agentId: string | null;
}

/**
 * Validates one job submitted through the browser-facing enqueue endpoint.
 * Anything that is not one of the three manual pull/sync commands is refused:
 * in particular APP_TO_TALLY records and free-form record types or payloads.
 * Returns the reason as a string when the job is not allowed.
 */
export function parseManualJob(job: unknown): ManualJobRequest | string {
  if (!job || typeof job !== "object" || Array.isArray(job)) return "Each job must be an object";
  const input = job as Record<string, unknown>;
  if (input.direction !== "TALLY_TO_APP") {
    return "Only TALLY_TO_APP manual commands can be queued from the Admin Panel";
  }
  if (!isManualCommand(input.record_type)) {
    return `record_type must be one of ${MANUAL_COMMANDS.join(", ")}`;
  }
  if (input.source_product !== undefined && input.source_product !== "quickapp") {
    return "source_product must be quickapp for manual commands";
  }
  const key = typeof input.idempotency_key === "string" ? input.idempotency_key.trim() : "";
  if (key.length < 1 || key.length > 200) return "idempotency_key must be 1 to 200 characters";
  const external = input.external_id;
  if (external !== undefined && external !== null && !isUuid(external)) {
    return "external_id must be the id of a Tally agent";
  }
  return { command: input.record_type, idempotencyKey: key, agentId: (external as string | null | undefined) ?? null };
}
