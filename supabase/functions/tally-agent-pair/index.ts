import { z } from "npm:zod@3.23.8";
import {
  corsHeaders,
  errorResponse,
  HttpError,
  json,
  randomToken,
  readJson,
  serviceClient,
  sha256,
} from "../_shared/tally-classic/context.ts";
import { normalizeTallySyncConfig } from "../_shared/tally/rules.ts";

const PairSchema = z.object({
  pairing_code: z.string().trim().min(8).max(80).transform((value) => value.toUpperCase()),
  agent_name: z.string().trim().min(1).max(120).optional(),
  company_name: z.string().trim().min(1).max(200).optional(),
  tally_port: z.number().int().min(1).max(65535).default(9000),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST", code: "method_not_allowed" }, 405);

  try {
    const parsed = PairSchema.safeParse(await readJson(req));
    if (!parsed.success) {
      throw new HttpError(400, "validation_failed", JSON.stringify(parsed.error.flatten().fieldErrors));
    }
    const admin = serviceClient();
    const { data: agent, error } = await admin
      .from("tally_agents")
      .select("id, tenant_id, agent_name, company_name, sync_config")
      .eq("pairing_code", parsed.data.pairing_code)
      .maybeSingle();
    if (error) throw new HttpError(500, "pairing_lookup_failed", error.message);
    if (!agent) throw new HttpError(401, "invalid_pairing_code", "Pairing code is invalid or has already been used");

    const agentToken = randomToken("tally_agent_");
    const tokenHash = await sha256(agentToken);
    const { data: pairedAgent, error: updateError } = await admin
      .from("tally_agents")
      .update({
        agent_name: parsed.data.agent_name ?? agent.agent_name,
        company_name: parsed.data.company_name ?? agent.company_name,
        tally_port: parsed.data.tally_port,
        token_hash: tokenHash,
        pairing_code: null,
        status: "online",
        last_heartbeat_at: new Date().toISOString(),
      })
      .eq("id", agent.id)
      .eq("pairing_code", parsed.data.pairing_code)
      .select("id")
      .maybeSingle();
    if (updateError) throw new HttpError(409, "pairing_failed", updateError.message);
    if (!pairedAgent) throw new HttpError(409, "pairing_failed", "Pairing code was already used");

    return json({
      kind: "agent_paired",
      agent_id: agent.id,
      tenant_id: agent.tenant_id,
      agent_token: agentToken,
      sync_config: normalizeTallySyncConfig(agent.sync_config),
      message: "Store this token in the local agent now. It cannot be retrieved later.",
    });
  } catch (error) {
    return errorResponse(error);
  }
});
