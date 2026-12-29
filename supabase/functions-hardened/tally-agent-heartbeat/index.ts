// Agent endpoint: liveness and TallyPrime connection status. Never claims work.
// The agent is identified only by its bearer token. The first heartbeat that
// reports a connected company binds the agent to that company's GUID; a
// different GUID afterwards is reported back as company_mismatch (HTTP 200,
// so the heartbeat is still recorded and the Admin Panel can show the reason).
import { z } from "npm:zod@3.23.8";
import {
  agentRpcError,
  corsHeaders,
  errorResponse,
  HttpError,
  json,
  requireAgent,
  serviceClient,
} from "../_shared/tally/context.ts";
import { normalizeTallySyncConfig } from "../_shared/tally/rules.ts";
import { isPlausibleCompanyGuid, TALLY_STATUSES } from "../_shared/tally/security.ts";

const HeartbeatSchema = z.object({
  tally_status: z.enum(TALLY_STATUSES),
  company_guid: z.string().trim().min(1).max(200).optional(),
  company_name: z.string().trim().min(1).max(200).optional(),
  agent_version: z.string().trim().min(1).max(60).optional(),
  tally_version: z.string().trim().min(1).max(120).optional(),
  last_error: z.string().trim().max(1000).nullish(),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST", code: "method_not_allowed" }, 405);

  try {
    const admin = serviceClient();
    // Authenticate before reading the body.
    const agent = await requireAgent(req, admin);

    let raw: unknown;
    try { raw = await req.json(); } catch { raw = null; }
    if (raw !== null && JSON.stringify(raw).length > 10_000) {
      throw new HttpError(413, "payload_too_large", "The heartbeat is too large");
    }
    const parsed = HeartbeatSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      throw new HttpError(400, "validation_failed", JSON.stringify(parsed.error.flatten().fieldErrors));
    }
    if (parsed.data.tally_status === "connected" && !isPlausibleCompanyGuid(parsed.data.company_guid)) {
      throw new HttpError(400, "company_required", "company_guid is required when tally_status is connected");
    }

    const { data, error } = await admin.rpc("tally_agent_heartbeat", {
      p_agent_id: agent.id,
      p_tally_status: parsed.data.tally_status,
      p_company_guid: parsed.data.company_guid ?? null,
      p_company_name: parsed.data.company_name ?? null,
      p_agent_version: parsed.data.agent_version ?? null,
      p_tally_version: parsed.data.tally_version ?? null,
      p_last_error: parsed.data.last_error ?? null,
    });
    if (error) {
      throw agentRpcError(error.code) ??
        new HttpError(500, "heartbeat_failed", "Unable to record the heartbeat", error.message);
    }

    const result = data as any;
    return json({
      kind: "agent_heartbeat",
      agent_id: result.agent_id,
      tenant_id: result.tenant_id,
      tally_status: result.tally_status,
      company_match: result.company_match,
      bound_company: result.bound_company ?? null,
      pending_jobs: result.pending_jobs ?? 0,
      sync_config: normalizeTallySyncConfig(result.sync_config),
      heartbeat_interval_seconds: 30,
      server_time: result.server_time,
    });
  } catch (error) {
    return errorResponse(error);
  }
});
