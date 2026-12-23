// System administrators only: is the Zoho Payments SANDBOX connection ready?
// Reads only. It signs in to Zoho and asks for the list of test payments; it
// starts no payment session and writes to no table. The answer holds only
// yes/no values, scope names and Zoho's status codes, never a credential.
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  corsHeaders, json, readZohoConfig, refuse, serviceClient, zohoCall, ZOHO_SANDBOX_API,
} from "../_shared/zoho-payments/server.ts";

const SECRET_NAMES = [
  "ZOHO_PAY_SANDBOX_ACCOUNT_ID", "ZOHO_PAY_SANDBOX_API_KEY", "ZOHO_PAY_SANDBOX_CLIENT_ID",
  "ZOHO_PAY_SANDBOX_CLIENT_SECRET", "ZOHO_PAY_SANDBOX_REFRESH_TOKEN", "ZOHO_PAY_SANDBOX_WEBHOOK_SIGNING_KEY",
];
const WANTED_SCOPES = ["ZohoPaySandbox.payments.CREATE", "ZohoPaySandbox.payments.READ"];
const has = (name: string) => (Deno.env.get(name) ?? "").trim().length > 0;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return refuse(405, "method_not_allowed", "Use POST.");

  const authorization = req.headers.get("Authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return refuse(401, "not_signed_in", "Sign in as an administrator.");
  try {
    const asCaller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userError } = await asCaller.auth.getUser(authorization.slice(7));
    if (userError || !userData?.user) return refuse(401, "not_signed_in", "Sign in as an administrator.");
    const { data: isAdmin, error: adminError } = await serviceClient().rpc("is_system_admin", { _user_id: userData.user.id });
    if (adminError) throw adminError;
    if (isAdmin !== true) return refuse(403, "not_allowed", "Only system administrators can run this check.");

    const secrets = Object.fromEntries(SECRET_NAMES.map((name) => [name, has(name)]));
    const cfg = readZohoConfig();
    const result: Record<string, unknown> = { ok: true, secrets, api_root: ZOHO_SANDBOX_API };
    if (!cfg) return json({ ...result, sign_in: null, api: null });

    // 1. Sign in with the saved client and refresh token. Only the scope
    //    names and Zoho's error word leave this function.
    const tokenRes = await fetch("https://accounts.zoho.in/oauth/v2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token: cfg.refreshToken, client_id: cfg.clientId,
        client_secret: cfg.clientSecret, grant_type: "refresh_token",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const tokenBody = await tokenRes.json().catch(() => ({}));
    const scopes = String(tokenBody?.scope ?? "").split(/[\s,]+/).filter(Boolean);
    const signedIn = tokenRes.ok && typeof tokenBody?.access_token === "string";
    result.sign_in = {
      ok: signedIn, http_status: tokenRes.status,
      error: signedIn ? null : String(tokenBody?.error ?? "unknown").slice(0, 80),
      scopes,
      scopes_as_required: WANTED_SCOPES.every((s) => scopes.includes(s)) && scopes.every((s) => s.startsWith("ZohoPaySandbox.")),
    };
    if (!signedIn) return json({ ...result, api: null });

    // 2. A read through the same code the payment functions use, then the
    //    same read for an account that is not ours, which Zoho must refuse.
    const clean = (text: unknown) => String(text ?? "").replaceAll(cfg.accountId, "[account]").slice(0, 160);
    // deno-lint-ignore no-explicit-any
    const summary = (r: { status: number; data: any }) => ({
      http_status: r.status, zoho_code: r.data?.code ?? null, zoho_message: clean(r.data?.message),
    });
    const own = await zohoCall(cfg, "GET", "/payments");
    const other = await zohoCall({ ...cfg, accountId: "1" }, "GET", "/payments");
    result.api = {
      account_id_is_digits: /^\d{6,20}$/.test(cfg.accountId),
      own_account: { ...summary(own), payments_listed: Array.isArray(own.data?.payments) ? own.data.payments.length : null },
      other_account: summary(other),
    };
    return json(result);
  } catch (error) {
    console.error("[zoho-payment-selfcheck]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "The check could not be completed.");
  }
});
