import { z } from "npm:zod@3.23.8";
import {
  corsHeaders,
  errorResponse,
  HttpError,
  json,
  requireAgent,
  serviceClient,
} from "../_shared/tally-classic/context.ts";
import { normalizeTallySyncConfig } from "../_shared/tally/rules.ts";

const PollSchema = z.object({
  company_name: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST", code: "method_not_allowed" }, 405);

  try {
    let raw: unknown = {};
    try { raw = await req.json(); } catch { raw = {}; }
    const parsed = PollSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(400, "validation_failed", JSON.stringify(parsed.error.flatten().fieldErrors));
    }
    const admin = serviceClient();
    const agent = await requireAgent(req, admin);

    const { error: heartbeatError } = await admin
      .from("tally_agents")
      .update({
        status: "online",
        last_heartbeat_at: new Date().toISOString(),
        company_name: parsed.data.company_name ?? agent.company_name,
      })
      .eq("id", agent.id);
    if (heartbeatError) throw new HttpError(500, "heartbeat_failed", heartbeatError.message);

    const { data: jobs, error: claimError } = await admin.rpc("tally_claim_agent_jobs", {
      p_agent_id: agent.id,
      p_limit: parsed.data.limit,
    });
    if (claimError) throw new HttpError(500, "claim_failed", claimError.message);

    return json({
      kind: "agent_jobs",
      agent: {
        id: agent.id,
        tenant_id: agent.tenant_id,
        company_name: parsed.data.company_name ?? agent.company_name,
        tally_port: agent.tally_port,
        sync_config: normalizeTallySyncConfig(agent.sync_config),
      },
      jobs: jobs ?? [],
      server_time: new Date().toISOString(),
    });
  } catch (error) {
    return errorResponse(error);
  }
});
