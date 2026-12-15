// Browser-facing enqueue endpoint for the Admin Panel's manual sync commands.
//
// Authorisation model
//   * The caller must present a valid session (authentication), AND
//   * must be a QuickApp system administrator (authorisation), checked here
//     and again inside tally_enqueue_manual_command.
//   * Only PULL_MASTERS can be created here (MVP). PULL_OUTSTANDING and
//     RUN_SYNC are recognised but refused with 409 command_unavailable.
//     APP_TO_TALLY records, other record types and client payloads are refused.
//   * The tenant is validated server-side against the companies table. Nothing
//     from the JWT's user_metadata/app_metadata is consulted.
//
// Automated product events do NOT use this endpoint. They go through the
// service-role-only SQL function tally_enqueue_product_event.
import { z } from "npm:zod@3.23.8";
import {
  corsHeaders,
  errorResponse,
  HttpError,
  json,
  readJson,
  requireSystemAdmin,
  requireUser,
  serviceClient,
} from "../_shared/tally/context.ts";
import { isAvailableManualCommand, parseManualJob } from "../_shared/tally/security.ts";

const BodySchema = z.object({
  tenant_id: z.string().uuid().optional(),
  jobs: z.array(z.unknown()).min(1).max(10),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST", code: "method_not_allowed" }, 405);

  try {
    const { userId } = await requireUser(req);
    const admin = serviceClient();
    // Authorise before looking at the body, so non-administrators learn nothing from validation errors.
    await requireSystemAdmin(admin, userId);

    const raw = await readJson(req);
    if (JSON.stringify(raw).length > 100_000) {
      throw new HttpError(413, "payload_too_large", "The sync request is too large");
    }
    const parsed = BodySchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(400, "validation_failed", JSON.stringify(parsed.error.flatten().fieldErrors));
    }

    const jobs = parsed.data.jobs.map((job) => {
      const result = parseManualJob(job);
      if (typeof result === "string") throw new HttpError(403, "job_not_allowed", result);
      if (!isAvailableManualCommand(result.command)) {
        throw new HttpError(409, "command_unavailable", `${result.command} is not available yet`);
      }
      return result;
    });

    const results: unknown[] = [];
    let tenantId: string | undefined;
    for (const job of jobs) {
      const { data, error } = await admin.rpc("tally_enqueue_manual_command", {
        p_user_id: userId,
        p_tenant_id: parsed.data.tenant_id ?? null,
        p_command: job.command,
        p_idempotency_key: job.idempotencyKey,
        p_agent_id: job.agentId,
      });
      if (error) {
        if (error.code === "42501") {
          throw new HttpError(403, "forbidden", "Only system administrators can manage the Tally connector");
        }
        if (error.code === "TL004") {
          throw new HttpError(409, "command_unavailable", `${job.command} is not available yet`);
        }
        // 22023 messages are written by the SQL function for the caller and contain no internals.
        if (error.code === "22023") throw new HttpError(400, "enqueue_rejected", error.message);
        throw new HttpError(500, "enqueue_failed", "Unable to queue the command", error.message);
      }
      tenantId = (data as any)?.tenant_id ?? tenantId;
      results.push(data);
    }

    return json({ kind: "jobs_enqueued", tenant_id: tenantId, count: results.length, jobs: results });
  } catch (error) {
    return errorResponse(error);
  }
});
