// Shared by the Zoho Payments functions. SANDBOX ONLY: the address of
// Zoho's test environment is fixed here and there is no setting that points
// these functions at live payments. Going live is a separate, approved change.
import { z } from "npm:zod@3.23.8";
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { forPortalShop } from "../portalShop.ts";
import {
  decideStatus, isSandboxAnswer, needsFinalCheck, sessionClosed, tryInFlight,
  type AttemptStatus,
} from "./rules.ts";

export { corsHeaders };
export const ZOHO_SANDBOX_API = "https://paymentssandbox.zoho.in/api/v1";
const ZOHO_TOKEN_URL = "https://accounts.zoho.in/oauth/v2/token";

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

/** A refusal the retailer can read. */
export const refuse = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): Response =>
  json({ ok: false, code, message, ...extra }, status);

/** With a shop: its database functions stay within the organization of that shop, see portalShop.ts. */
export const serviceClient = (shopId?: string) =>
  createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(shopId ? forPortalShop(shopId) : {}),
  });

export interface ZohoConfig {
  accountId: string;
  apiKey: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/** The Sandbox credentials, or null while any of them is missing. */
export function readZohoConfig(): ZohoConfig | null {
  const get = (name: string) => (Deno.env.get(name) ?? "").trim();
  const cfg = {
    accountId: get("ZOHO_PAY_SANDBOX_ACCOUNT_ID"),
    apiKey: get("ZOHO_PAY_SANDBOX_API_KEY"),
    clientId: get("ZOHO_PAY_SANDBOX_CLIENT_ID"),
    clientSecret: get("ZOHO_PAY_SANDBOX_CLIENT_SECRET"),
    refreshToken: get("ZOHO_PAY_SANDBOX_REFRESH_TOKEN"),
  };
  return Object.values(cfg).every(Boolean) ? cfg : null;
}

let cachedToken: { value: string; expiresAt: number } | null = null;

async function accessToken(cfg: ZohoConfig): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const res = await fetch(ZOHO_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: cfg.refreshToken,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    // Never log the answer itself: it can carry a token.
    console.error("[zoho-payments] token refresh refused", res.status, body?.error ?? "");
    throw new Error("zoho_auth_failed");
  }
  cachedToken = { value: body.access_token, expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  return cachedToken.value;
}

/** One call to Zoho's Sandbox API. The account id is added to every request. */
export async function zohoCall(
  cfg: ZohoConfig, method: "GET" | "POST", path: string, body?: unknown,
// deno-lint-ignore no-explicit-any
): Promise<{ status: number; data: any }> {
  const send = async (token: string) =>
    await fetch(`${ZOHO_SANDBOX_API}${path}?account_id=${encodeURIComponent(cfg.accountId)}`, {
      method,
      headers: { Authorization: `Zoho-oauthtoken ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  let res = await send(await accessToken(cfg));
  if (res.status === 401) {
    cachedToken = null;
    res = await send(await accessToken(cfg));
  }
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

export interface PortalRetailer {
  id: string;
  name: string | null;
  phone: string | null;
  owner_id: string | null;
  user_id: string | null;
}

/** The pass a shop got when it logged in with its code (function portal-login). */
export const PortalPass = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * The retailer a portal request speaks for: the one its pass was given for.
 * Staff who opened the portal of a shop only look, so their pass is refused
 * for anything that starts or settles a payment.
 */
// deno-lint-ignore no-explicit-any
export async function findRetailer(admin: any, retailerId: string, pass: string, { onlyLook = false } = {}): Promise<PortalRetailer | null> {
  const { data: opened, error: passError } = await admin.rpc("portal_read_pass", { p_pass: pass });
  if (passError) throw passError;
  if (opened?.shop_id !== retailerId || !(opened.may_change || onlyLook)) return null;
  const { data, error } = await admin
    .from("retailers").select("id, name, phone, owner_id, user_id").eq("id", retailerId).maybeSingle();
  if (error) throw error;
  return data as PortalRetailer | null;
}

export async function readBody(req: Request): Promise<unknown> {
  try { return await req.json(); } catch { return null; }
}

/** The service-role client of these functions. */
export type Db = ReturnType<typeof serviceClient>;
/** One try in a Zoho payment session, and Zoho's record of a payment. */
interface ZohoTry { payment_id?: string | number; status?: string }
interface ZohoPayment extends ZohoTry {
  payments_session_id?: string | number; amount?: number | string; currency?: string;
  payment_method?: { type?: string }; live_mode?: boolean | string;
}

export const ATTEMPT_COLUMNS =
  "id, retailer_id, order_id, cart_hash, totals, status, amount, currency, reference_number, payments_session_id, session_expires_at, payment_id, payment_method, failure_reason, verified_at, created_at";

export interface AttemptRow {
  id: string; retailer_id: string; order_id: string | null; cart_hash: string;
  totals: { total?: number | string; cart_since?: string } | null;
  status: string; amount: number | string; currency: string; reference_number: string;
  payments_session_id: string | null; session_expires_at: string | null;
  payment_id: string | null; payment_method: string | null; failure_reason: string | null;
  verified_at: string | null; created_at: string;
  /** Confirmed refunds of this payment, once attachRefunds has read them. */
  refunded?: number;
}

/** Zoho could not be asked, or its answer cannot be used. */
export class ZohoCheckFailed extends Error {
  code: "zoho_unreachable" | "not_sandbox";
  constructor(code: "zoho_unreachable" | "not_sandbox") { super(code); this.code = code; }
}

/**
 * Asks Zoho what happened in an attempt's payment session and stores the
 * answer. Zoho's own record decides; the browser's report is only a hint.
 * Never overwrites a success. `inFlight` tells that Zoho has a try it has
 * neither confirmed nor refused yet.
 */
export async function settleAttempt(
  admin: Db, cfg: ZohoConfig, attempt: AttemptRow, clientOutcome: "closed" | "failed" | null = null,
): Promise<{ row: AttemptRow; inFlight: boolean }> {
  if (attempt.status === "succeeded" || !attempt.payments_session_id) return { row: attempt, inFlight: false };

  const sessionCall = await zohoCall(cfg, "GET", `/paymentsessions/${encodeURIComponent(attempt.payments_session_id)}`);
  if (sessionCall.status >= 300 || !sessionCall.data?.payments_session) {
    console.error("[zoho-payments] session not readable", sessionCall.status, sessionCall.data?.message ?? "");
    throw new ZohoCheckFailed("zoho_unreachable");
  }
  const tries: ZohoTry[] = sessionCall.data.payments_session.payments ?? [];
  const chosen = tries.find((p) => p.status === "succeeded") ?? tries[tries.length - 1] ?? null;

  let payment: ZohoPayment | null = null;
  if (chosen?.payment_id) {
    const paymentCall = await zohoCall(cfg, "GET", `/payments/${encodeURIComponent(String(chosen.payment_id))}`);
    if (paymentCall.status >= 300 || !paymentCall.data?.payment) throw new ZohoCheckFailed("zoho_unreachable");
    payment = paymentCall.data.payment;
  }
  if (!isSandboxAnswer(sessionCall.data, sessionCall.data.payments_session, payment)) {
    console.error("[zoho-payments] refused an answer marked live for attempt", attempt.id);
    throw new ZohoCheckFailed("not_sandbox");
  }

  const decision = decideStatus(attempt.status as AttemptStatus, {
    paymentStatus: payment?.status ?? null,
    sessionMatches: payment ? String(payment.payments_session_id) === attempt.payments_session_id : undefined,
    amountMatches: payment
      ? Number(payment.amount) === Number(attempt.amount) && String(payment.currency ?? "INR").toUpperCase() === attempt.currency
      : undefined,
    // Zoho's record of the session decides whether it can still be paid.
    sessionExpired: sessionClosed(sessionCall.data.payments_session.status, tries.length, attempt.session_expires_at, new Date()),
    hasTries: tries.length > 0,
    clientOutcome,
  });
  const inFlight = tries.some((p) => tryInFlight(p.status)) || tryInFlight(payment?.status);

  // Never overwrites a success a webhook recorded in the meantime. The
  // database may refuse to count a success above the balance (it is then
  // stored as not counted); the stored row is what is returned.
  const { data: saved, error: saveError } = await admin
    .from("zoho_payment_attempts").update({
      status: decision.status,
      failure_reason: decision.reason,
      zoho_status: payment?.status ?? sessionCall.data.payments_session.status ?? null,
      payment_id: payment ? String(payment.payment_id) : attempt.payment_id,
      payment_method: payment?.payment_method?.type ?? attempt.payment_method,
      verified_at: new Date().toISOString(),
      verified_via: "api",
    }).eq("id", attempt.id).neq("status", "succeeded").select(ATTEMPT_COLUMNS).maybeSingle();
  if (saveError) throw saveError;
  if (saved) return { row: saved as AttemptRow, inFlight };
  const { data: latest } = await admin.from("zoho_payment_attempts").select(ATTEMPT_COLUMNS).eq("id", attempt.id).single();
  return { row: (latest ?? attempt) as AttemptRow, inFlight };
}

/**
 * Before a balance is trusted: every attempt whose payment window closed
 * without a final answer from Zoho is checked with Zoho once more, so that a
 * payment that arrived late is counted before a new one is opened.
 */
export async function settleClosedAttempts(
  admin: Db, cfg: ZohoConfig, attempts: AttemptRow[], now: Date,
): Promise<{ attempts: AttemptRow[]; inFlight: boolean }> {
  let inFlight = false;
  let asked = 0;
  const out: AttemptRow[] = [];
  for (const a of attempts) {
    if (!needsFinalCheck(a, now)) { out.push(a); continue; }
    // Too many to ask in one request: treated as still on their way.
    if (asked >= 6) { inFlight = true; out.push(a); continue; }
    asked++;
    const settled = await settleAttempt(admin, cfg, a);
    inFlight = inFlight || settled.inFlight;
    out.push(settled.row);
  }
  return { attempts: out, inFlight };
}

/** The attempts that share a balance with this one: its order's, or its cart's. */
export async function balanceGroup(admin: Db, a: Pick<AttemptRow, "retailer_id" | "order_id" | "cart_hash" | "totals">): Promise<AttemptRow[]> {
  let q = admin.from("zoho_payment_attempts").select(ATTEMPT_COLUMNS).eq("retailer_id", a.retailer_id);
  if (a.order_id) q = q.eq("order_id", a.order_id);
  else {
    q = q.is("order_id", null).eq("cart_hash", a.cart_hash);
    if (a.totals?.cart_since) q = q.gte("created_at", a.totals.cart_since);
  }
  const { data, error } = await q.order("created_at", { ascending: false }).limit(500);
  if (error) throw error;
  return await attachRefunds(admin, (data ?? []) as AttemptRow[]);
}

/**
 * Adds to each attempt what Zoho confirmed as refunded of it
 * (zoho_payment_refunds), so that a balance counts a payment for its amount
 * less its refunds. Call it before paymentBalance.
 */
export async function attachRefunds<T extends { id: string; status: string }>(admin: Db, attempts: T[]): Promise<(T & { refunded: number })[]> {
  const ids = attempts.filter((a) => a.status === "succeeded").map((a) => a.id);
  const sums = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await admin.from("zoho_payment_refunds").select("attempt_id, amount")
      .in("attempt_id", ids.slice(i, i + 200)).eq("status", "succeeded");
    if (error) throw error;
    for (const r of data ?? []) sums.set(r.attempt_id, (sums.get(r.attempt_id) ?? 0) + (Number(r.amount) || 0));
  }
  return attempts.map((a) => ({ ...a, refunded: Math.round(((sums.get(a.id) ?? 0) + Number.EPSILON) * 100) / 100 }));
}

/** The database's refusal of an attempt above the balance (trigger zoho_payment_guard_balance). */
export const balanceExceeded = (error: { message?: string } | null): boolean =>
  String(error?.message ?? "").includes("ZOHO_BALANCE_EXCEEDED");
