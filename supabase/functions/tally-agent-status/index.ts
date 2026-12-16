// Agent endpoint: the connector says how its connection to TallyPrime is
// doing. Never claims work. The agent is identified only by its bearer token,
// which tally_report_connection checks against the stored hash: this works
// with the classic cloud as well as after the security hardening.
import { z } from "npm:zod@3.23.8";
import { bearerToken, corsHeaders, errorResponse, HttpError, json, serviceClient, sha256 } from "../_shared/tally/context.ts";
import { CLOSED_REASONS, CONNECTION_REASONS, GENERIC_AGENT_AUTH_ERROR, LATE_REASONS } from "../_shared/tally/security.ts";

const version = z.string().trim().min(1).max(60).optional();
const since = z.number().int().min(0).max(30 * 86_400).default(0);
const StatusSchema = z.discriminatedUnion("state", [
  // ended_reason: why QuickApp could not be reached before, which could not be said at the time.
  z.object({ state: z.literal("ok"), ended_reason: z.enum(LATE_REASONS).optional(), agent_version: version }),
  z.object({ state: z.literal("checking"), agent_version: version }),
  z.object({ state: z.literal("interrupted"), reason: z.enum(CONNECTION_REASONS), since_seconds: since, agent_version: version }),
  z.object({ state: z.literal("closed"), reason: z.enum(CLOSED_REASONS), agent_version: version }),
]);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST", code: "method_not_allowed" }, 405);

  try {
    let token: string;
    try { token = bearerToken(req); } catch { throw new HttpError(401, "invalid_agent_token", GENERIC_AGENT_AUTH_ERROR); }

    const text = await req.text();
    if (text.length > 2_000) throw new HttpError(413, "payload_too_large", "The report is too large");
    let raw: unknown = null;
    try { raw = JSON.parse(text); } catch { /* refused below */ }
    const parsed = StatusSchema.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, "validation_failed", "The report is not valid");
    const report = parsed.data;

    const { data, error } = await serviceClient().rpc("tally_report_connection", {
      p_token_hash: await sha256(token),
      p_state: report.state,
      p_reason: "reason" in report ? report.reason : null,
      p_since_seconds: "since_seconds" in report ? report.since_seconds : 0,
      p_ended_reason: report.state === "ok" ? report.ended_reason ?? null : null,
      p_connector_version: report.agent_version ?? null,
    });
    if (error) throw new HttpError(500, "report_failed", "Unable to record the report", error.message);
    if (!data) throw new HttpError(401, "invalid_agent_token", GENERIC_AGENT_AUTH_ERROR);
    return json({ kind: "agent_status" });
  } catch (error) {
    return errorResponse(error);
  }
});
