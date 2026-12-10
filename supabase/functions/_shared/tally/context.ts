import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";

export { corsHeaders };

export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function jsonError(status: number, code: string, message: string) {
  return json({ error: message, code }, status);
}

export function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new HttpError(500, "server_config", "Supabase service is not configured");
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

export async function requireUser(req: Request) {
  const token = bearerToken(req);
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anonKey) throw new HttpError(500, "server_config", "Supabase auth is not configured");
  const client = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getClaims(token);
  const userId = (data as any)?.claims?.sub as string | undefined;
  if (error || !userId) throw new HttpError(401, "unauthorized", "Invalid or expired session");
  return { userId, claims: (data as any).claims };
}

export async function isSystemAdmin(admin: any, userId: string) {
  const { data, error } = await admin.rpc("is_system_admin", { _user_id: userId });
  if (error) throw new HttpError(500, "admin_check_failed", error.message);
  return data === true;
}

export async function resolveTenant(admin: any, claims: any, userId: string, requested?: string) {
  const adminUser = await isSystemAdmin(admin, userId);
  const claimTenant = claims?.app_metadata?.tenant_id ?? claims?.app_metadata?.company_id ??
    claims?.user_metadata?.tenant_id ?? claims?.user_metadata?.company_id;
  const { data: companies, error } = await admin.from("companies").select("id").order("created_at").limit(2);
  if (error) throw new HttpError(500, "tenant_lookup_failed", error.message);
  const rows = companies ?? [];
  const tenantId = requested || claimTenant || (rows.length === 1 ? rows[0].id : undefined);
  if (!tenantId) throw new HttpError(400, "tenant_required", "tenant_id is required for a multi-company workspace");

  if (!adminUser) {
    if (claimTenant && tenantId !== claimTenant) {
      throw new HttpError(403, "tenant_forbidden", "You cannot enqueue jobs for this tenant");
    }
    if (!claimTenant && (rows.length !== 1 || rows[0].id !== tenantId)) {
      throw new HttpError(403, "tenant_forbidden", "Your session is not linked to this tenant");
    }
  }

  if (!rows.some((row: any) => row.id === tenantId)) {
    const { data: tenant, error: tenantError } = await admin.from("companies").select("id").eq("id", tenantId).maybeSingle();
    if (tenantError) throw new HttpError(500, "tenant_lookup_failed", tenantError.message);
    if (!tenant) throw new HttpError(400, "invalid_tenant", "Unknown tenant_id");
  }
  return { tenantId, isAdmin: adminUser };
}

export async function sha256(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function randomToken(prefix: string) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `${prefix}${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export async function requireAgent(req: Request, admin: any) {
  const token = bearerToken(req);
  const tokenHash = await sha256(token);
  const { data: agent, error } = await admin
    .from("tally_agents")
    .select("id, tenant_id, agent_name, company_name, tally_port, status, last_heartbeat_at, sync_config")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error) throw new HttpError(500, "agent_lookup_failed", error.message);
  if (!agent) throw new HttpError(401, "invalid_agent_token", "Invalid or revoked agent token");
  return agent;
}

export function errorResponse(error: unknown) {
  if (error instanceof HttpError) return jsonError(error.status, error.code, error.message);
  const message = error instanceof Error ? error.message : "Unexpected sync error";
  console.error("[tally] unexpected error:", message);
  return jsonError(500, "internal_error", message);
}
