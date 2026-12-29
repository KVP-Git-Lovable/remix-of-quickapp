// Agent endpoint: deliver pulled records for a claimed job and finish it.
//   partial: true  -> tally_submit_job_records: caches one batch, renews the
//                     job lease, leaves the job in progress.
//   otherwise      -> tally_ack_agent_job: finishes the job (synced / failed).
// All isolation rules live in SQL: the job must belong to the agent's tenant
// and be claimed by THIS agent, and the Tally company GUID must be the one
// bound to the agent.
import { z } from "npm:zod@3.23.8";
import {
  agentRpcError,
  corsHeaders,
  errorResponse,
  HttpError,
  json,
  readJson,
  requireAgent,
  serviceClient,
} from "../_shared/tally/context.ts";

const PulledRecordSchema = z.object({
  source_product: z.string().trim().min(1).max(60).regex(/^[a-z0-9_-]+$/).optional(),
  master_type: z.enum(["LEDGER", "STOCK_ITEM", "TAX_LEDGER", "UNIT", "GODOWN"]),
  name: z.string().trim().min(1).max(300),
  parent_group: z.string().trim().max(300).nullish(),
  tally_guid: z.string().trim().max(200).nullish(),
  tally_alter_id: z.string().trim().max(100).nullish(),
  metadata: z.record(z.unknown()).default({}),
});

/**
 * 22023 is raised by the SQL functions for a request they refuse (the same
 * request would be refused again). Anything else is a server-side fault: it
 * is reported as 5xx so the agent retries instead of failing the job for good.
 */
function storeError(code: string | undefined, rejected: HttpError, detail: string): HttpError {
  return agentRpcError(code) ??
    (code === "22023" ? rejected : new HttpError(500, "ack_unavailable", "Unable to record the result right now", detail));
}

const AckSchema = z.object({
  job_id: z.string().uuid(),
  partial: z.boolean().default(false),
  status: z.enum(["synced", "failed"]).optional(),
  company_guid: z.string().trim().min(1).max(200).optional(),
  tally_guid: z.string().trim().max(200).nullish(),
  tally_alter_id: z.string().trim().max(100).nullish(),
  tally_response: z.record(z.unknown()).default({}),
  error_message: z.string().trim().max(4000).nullish(),
  retryable: z.boolean().default(true),
  snapshot_complete: z.boolean().default(false),
  pulled_records: z.array(PulledRecordSchema).max(500).default([]),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST", code: "method_not_allowed" }, 405);

  try {
    const admin = serviceClient();
    // Authenticate before reading the body.
    const agent = await requireAgent(req, admin);

    const raw = await readJson(req);
    if (JSON.stringify(raw).length > 2_000_000) {
      throw new HttpError(413, "payload_too_large", "The request exceeds 2 MB; send fewer records per call");
    }
    const parsed = AckSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(400, "validation_failed", JSON.stringify(parsed.error.flatten().fieldErrors));
    }
    const body = parsed.data;

    // ---- intermediate batch -------------------------------------------------
    if (body.partial) {
      if (!body.company_guid) throw new HttpError(400, "company_required", "company_guid is required");
      if (body.pulled_records.length === 0) {
        throw new HttpError(400, "validation_failed", "pulled_records is required when partial is true");
      }
      const { data, error } = await admin.rpc("tally_submit_job_records", {
        p_agent_id: agent.id,
        p_job_id: body.job_id,
        p_company_guid: body.company_guid,
        p_records: body.pulled_records,
      });
      if (error) {
        throw storeError(
          error.code,
          new HttpError(400, "records_rejected", "The records were rejected", error.message),
          error.message,
        );
      }
      return json({ kind: "job_records_accepted", job_id: body.job_id, result: data ?? null });
    }

    // ---- final acknowledgement ----------------------------------------------
    if (!body.status) throw new HttpError(400, "validation_failed", "status is required");
    if (body.status === "failed" && !body.error_message) {
      throw new HttpError(400, "validation_failed", "error_message is required for failed jobs");
    }
    if (body.status === "synced" && !body.company_guid) {
      throw new HttpError(400, "company_required", "company_guid is required");
    }

    const { data: summary, error } = await admin.rpc("tally_ack_agent_job", {
      p_agent_id: agent.id,
      p_job_id: body.job_id,
      p_status: body.status,
      p_company_guid: body.company_guid ?? null,
      p_tally_guid: body.tally_guid ?? null,
      p_tally_alter_id: body.tally_alter_id ?? null,
      p_tally_response: body.tally_response,
      p_error_message: body.error_message ?? null,
      p_records: body.pulled_records,
      p_retryable: body.retryable,
      p_snapshot_complete: body.snapshot_complete,
    });
    if (error) {
      throw storeError(
        error.code,
        new HttpError(400, "ack_failed", "The acknowledgement was rejected", error.message),
        error.message,
      );
    }

    return json({
      kind: "job_acknowledged",
      job_id: body.job_id,
      // job_status is 'synced', 'failed' (terminal) or 'pending' (will be retried at next_attempt_at).
      result: summary ?? null,
    });
  } catch (error) {
    return errorResponse(error);
  }
});
