import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { GENERIC_AGENT_AUTH_ERROR, randomToken, sha256Hex } from "./security.ts";

export { corsHeaders, randomToken };
export const sha256 = sha256Hex;

/**
 * `message` is returned to the caller, so it must never contain database or
 * internal error text. Put that in `detail`: it is logged server-side only.
 */
export class HttpError extends Error {
  status: number;
  code: string;
  detail?: string;

  constructor(status: number, code: string, message: string, detail?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...headers },
  });
}

export function jsonError(status: number, code: string, message: string) {
  return json({ error: message, code }, status);
}

export function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new HttpError(500, "server_config", "Service is not configured");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function readJson(req: Request) {
  try {
    return await req.json();
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON");
  }
}

export function bearerToken(req: Request) {
  const header = req.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) {
    throw new HttpError(401, "unauthorized", "Missing bearer token");
  }
  const token = header.slice(7).trim();
  if (!token) throw new HttpError(401, "unauthorized", "Missing bearer token");
  return token;
}

/**
 * Authenticates the signed-in user from a verified JWT and returns ONLY the
 * subject. Token claims and user metadata are deliberately not returned:
 * user_metadata is editable by the user, so nothing in it may influence
 * authorisation or tenant selection.
 */
export async function requireUser(req: Request) {
  const token = bearerToken(req);
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anonKey) throw new HttpError(500, "server_config", "Service is not configured");
  const client = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getClaims(token);
  const userId = (data as any)?.claims?.sub as string | undefined;
  if (error || !userId) throw new HttpError(401, "unauthorized", "Invalid or expired session");
  return { userId };
}

/** Authentication is not authorisation: Tally administration needs a system administrator. */
export async function requireSystemAdmin(admin: any, userId: string) {
  const { data, error } = await admin.rpc("is_system_admin", { _user_id: userId });
  if (error) throw new HttpError(500, "admin_check_failed", "Unable to verify permissions", error.message);
  if (data !== true) {
    throw new HttpError(403, "forbidden", "Only system administrators can manage the Tally connector");
  }
}

/**
 * Authenticates a Windows agent by its bearer token. The agent identity comes
 * exclusively from the token hash, never from the request body, so one agent
 * cannot act as another. Unknown, malformed and revoked tokens are
 * indistinguishable to the caller.
 */
export async function requireAgent(req: Request, admin: any) {
  let token: string;
  try {
    token = bearerToken(req);
  } catch {
    throw new HttpError(401, "invalid_agent_token", GENERIC_AGENT_AUTH_ERROR);
  }
  const { data: agent, error } = await admin.rpc("tally_authenticate_agent", {
    p_token_hash: await sha256Hex(token),
  });
  if (error) throw new HttpError(500, "agent_lookup_failed", "Unable to authenticate agent", error.message);
  if (!agent?.id) throw new HttpError(401, "invalid_agent_token", GENERIC_AGENT_AUTH_ERROR);
  return agent as {
    id: string;
    tenant_id: string;
    agent_name: string;
    company_name: string | null;
    tally_company_guid: string | null;
    tally_port: number;
    status: string;
    last_heartbeat_at: string | null;
    sync_config: unknown;
  };
}

/**
 * Translates the SQLSTATEs raised by the agent-protocol SQL functions into
 * caller-safe HTTP errors. Returns null for anything it does not recognise so
 * the caller can decide (and keep database text out of the response).
 */
export function agentRpcError(code: string | undefined): HttpError | null {
  switch (code) {
    case "P0002": // revoked or replaced between authentication and the call
      return new HttpError(401, "invalid_agent_token", GENERIC_AGENT_AUTH_ERROR);
    case "TL001":
      return new HttpError(
        409,
        "company_mismatch",
        "The open Tally company is not the company bound to this agent",
      );
    case "TL002":
      return new HttpError(400, "company_required", "company_guid is required");
    case "TL003":
      return new HttpError(409, "job_not_claimed", "Queue job is not claimed by this agent");
    default:
      return null;
  }
}

export function errorResponse(error: unknown) {
  if (error instanceof HttpError) {
    if (error.detail) console.error(`[tally] ${error.code}:`, error.detail);
    return jsonError(error.status, error.code, error.message);
  }
  // Never echo unexpected error text to the caller.
  console.error("[tally] unexpected error:", error instanceof Error ? error.message : "unknown");
  return jsonError(500, "internal_error", "Unexpected error");
}
