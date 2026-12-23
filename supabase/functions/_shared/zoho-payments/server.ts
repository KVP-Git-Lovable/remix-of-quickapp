// Shared by the four Zoho Payments functions. SANDBOX ONLY: the address of
// Zoho's test environment is fixed here and there is no setting that points
// these functions at live payments. Going live is a separate, approved change.
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { samePhone } from "./rules.ts";

export { corsHeaders };
export const ZOHO_SANDBOX_API = "https://paymentssandbox.zoho.in/api/v1";
const ZOHO_TOKEN_URL = "https://accounts.zoho.in/oauth/v2/token";

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

/** A refusal the retailer can read. */
export const refuse = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): Response =>
  json({ ok: false, code, message, ...extra }, status);

export const serviceClient = () =>
  createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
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

/**
 * The retailer a portal request speaks for. The portal signs in by phone
 * number only, so the id must come with the phone number stored for it.
 */
// deno-lint-ignore no-explicit-any
export async function findRetailer(admin: any, retailerId: string, phone: string): Promise<PortalRetailer | null> {
  const { data, error } = await admin
    .from("retailers").select("id, name, phone, owner_id, user_id").eq("id", retailerId).maybeSingle();
  if (error) throw error;
  if (!data || !samePhone(data.phone, phone)) return null;
  return data as PortalRetailer;
}

/** Pay Now exists only for retailers an administrator put on the test list. */
// deno-lint-ignore no-explicit-any
export async function isTestRetailer(admin: any, retailerId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("zoho_payment_test_retailers").select("retailer_id").eq("retailer_id", retailerId).maybeSingle();
  if (error) throw error;
  return !!data;
}

export async function readBody(req: Request): Promise<unknown> {
  try { return await req.json(); } catch { return null; }
}
