// Agent endpoint: claim jobs. The agent is identified only by its bearer
// token; revoked or replaced agents are refused. tally_claim_agent_jobs
// requires the GUID of the open Tally company, enforces the agent-to-company
// binding, hands out only this tenant's jobs and records the claim against
// this agent, so only this agent can deliver or acknowledge them.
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

const PollSchema = z.object({
  company_guid: z.string().trim().min(1).max(200),
  company_name: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(20).default(5),
  // Record types this agent build can execute. Anything else stays queued.
  record_types: z.array(z.string().trim().min(2).max(60).regex(/^[A-Z0-9_]+$/)).min(1).max(30).optional(),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST", code: "method_not_allowed" }, 405);

  try {
    const admin = serviceClient();
    // Authenticate before reading the body.
    const agent = await requireAgent(req, admin);

    let raw: unknown = {};
    try { raw = await req.json(); } catch { raw = {}; }
    const parsed = PollSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(400, "validation_failed", JSON.stringify(parsed.error.flatten().fieldErrors));
    }

    const { data: jobs, error: claimError } = await admin.rpc("tally_claim_agent_jobs", {
      p_agent_id: agent.id,
      p_company_guid: parsed.data.company_guid,
      p_company_name: parsed.data.company_name ?? null,
      p_limit: parsed.data.limit,
      p_record_types: parsed.data.record_types ?? null,
    });
    if (claimError) {
      throw agentRpcError(claimError.code) ??
        new HttpError(500, "claim_failed", "Unable to claim jobs", claimError.message);
    }

    return json({
      kind: "agent_jobs",
      agent_id: agent.id,
      tenant_id: agent.tenant_id,
      // Only what the agent needs to do the work.
      jobs: ((jobs ?? []) as any[]).map((job) => ({
        id: job.id,
        record_type: job.record_type,
        direction: job.direction,
        source_product: job.source_product,
        external_id: job.external_id,
        payload: job.payload,
        attempt: job.attempt_count,
        max_attempts: job.max_attempts,
        created_at: job.created_at,
      })),
      lease_seconds: 300,
      server_time: new Date().toISOString(),
    });
  } catch (error) {
    return errorResponse(error);
  }
});
