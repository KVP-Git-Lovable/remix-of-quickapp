// Rules of the Zoho Payments Sandbox integration that need no network or
// database: reading a webhook signature and deciding what a report from Zoho
// means for a payment attempt. Tested in rules.test.ts.

export type AttemptStatus = "created" | "pending" | "succeeded" | "failed" | "cancelled" | "expired";

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function hmacSha256Hex(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)));
}

/** Compares without stopping at the first difference. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** "t=1734340423138,v=48f9..." -> its two parts, or null when it is not that. */
export function parseSignatureHeader(header: string | null): { t: string; v: string } | null {
  if (!header) return null;
  const parts: Record<string, string> = {};
  for (const piece of header.split(",")) {
    const i = piece.indexOf("=");
    if (i > 0) parts[piece.slice(0, i).trim()] = piece.slice(i + 1).trim();
  }
  if (!/^\d{10,16}$/.test(parts.t ?? "") || !/^[0-9a-fA-F]{64}$/.test(parts.v ?? "")) return null;
  return { t: parts.t, v: parts.v.toLowerCase() };
}

/** Zoho signs "<t>.<raw body>" with the webhook's signing key (HMAC-SHA256, hex). */
export async function webhookSignatureValid(
  signingKey: string, header: string | null, rawBody: string,
): Promise<boolean> {
  const parsed = parseSignatureHeader(header);
  if (!parsed || !signingKey) return false;
  return safeEqual(await hmacSha256Hex(signingKey, `${parsed.t}.${rawBody}`), parsed.v);
}

export interface Evidence {
  /** Status of the payment as Zoho reports it, when there is a payment. */
  paymentStatus?: string | null;
  /** The payment belongs to this attempt's session. */
  sessionMatches?: boolean;
  /** The paid amount and currency are the attempt's. */
  amountMatches?: boolean;
  /** The session can no longer be paid. */
  sessionExpired?: boolean;
  /** What the browser says happened. Never enough for a success. */
  clientOutcome?: "closed" | "failed" | null;
}

export interface Decision { status: AttemptStatus; reason: string | null }

/**
 * A success is final and needs Zoho's own word plus a matching session and
 * amount. Nothing the browser says can produce it or undo it.
 */
export function decideStatus(current: AttemptStatus, e: Evidence): Decision {
  if (current === "succeeded") return { status: "succeeded", reason: null };

  if (e.paymentStatus === "succeeded") {
    if (e.sessionMatches === false) return { status: "failed", reason: "The payment belongs to another payment session." };
    if (e.amountMatches === false) return { status: "failed", reason: "The paid amount is not the amount of this attempt." };
    if (e.sessionMatches && e.amountMatches) return { status: "succeeded", reason: null };
    return { status: current === "created" ? "pending" : current, reason: null };
  }
  if (e.paymentStatus === "failed" || e.paymentStatus === "canceled" || e.paymentStatus === "blocked") {
    // The session allows further tries until it expires.
    if (e.sessionExpired || e.clientOutcome) return { status: "failed", reason: "The payment did not go through." };
    return { status: "pending", reason: "The last try did not go through." };
  }
  if (e.sessionExpired) return { status: "expired", reason: "The payment window closed before a payment was made." };
  if (e.clientOutcome === "closed") return { status: "cancelled", reason: "The payment window was closed." };
  return { status: current === "created" ? "pending" : current, reason: null };
}

/** What the retailer is shown: an unpaid attempt whose time is over reads as expired. */
export function shownStatus(status: AttemptStatus, sessionExpiresAt: string | null, now: Date): AttemptStatus {
  if ((status === "created" || status === "pending") && sessionExpiresAt && new Date(sessionExpiresAt) <= now) {
    return "expired";
  }
  return status;
}

/** Phone numbers are compared by their last ten digits. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const last10 = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "").slice(-10);
  const x = last10(a);
  return x.length === 10 && x === last10(b);
}
