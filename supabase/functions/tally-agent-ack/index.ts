import { z } from "npm:zod@3.23.8";
import {
  corsHeaders,
  errorResponse,
  HttpError,
  json,
  readJson,
  requireAgent,
  serviceClient,
} from "../_shared/tally-classic/context.ts";

const PulledRecordSchema = z.object({
  source_product: z.string().trim().min(1).max(60).regex(/^[a-z0-9_-]+/).default("quickapp"),
  master_type: z.enum(["LEDGER", "STOCK_ITEM", "TAX_LEDGER", "UNIT", "GODOWN"]),
  name: z.string().trim().min(1).max(300),
  parent_group: z.string().trim().max(300).nullish(),
  tally_guid: z.string().trim().max(200).nullish(),
  tally_alter_id: z.string().trim().max(100).nullish(),
  metadata: z.record(z.unknown()).default({}),
});

const AckSchema = z.object({
  job_id: z.string().uuid(),
  status: z.enum(["synced", "failed"]),
  tally_guid: z.string().trim().max(200).nullish(),
  tally_alter_id: z.string().trim().max(100).nullish(),
  tally_response: z.record(z.unknown()).default({}),
  error_message: z.string().trim().max(4000).nullish(),
  pulled_records: z.array(PulledRecordSchema).max(500).default([]),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST", code: "method_not_allowed" }, 405);

  try {
    const raw = await readJson(req);
    if (JSON.stringify(raw).length > 2_000_000) {
      throw new HttpError(413, "payload_too_large", "The acknowledgement exceeds 2 MB");
    }
    const parsed = AckSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(400, "validation_failed", JSON.stringify(parsed.error.flatten().fieldErrors));
    }
    if (parsed.data.status === "failed" && !parsed.data.error_message) {
      throw new HttpError(400, "validation_failed", "error_message is required for failed jobs");
    }

    const admin = serviceClient();
    const agent = await requireAgent(req, admin);
    const { error } = await admin.rpc("tally_ack_agent_job", {
      p_agent_id: agent.id,
      p_job_id: parsed.data.job_id,
      p_status: parsed.data.status,
      p_tally_guid: parsed.data.tally_guid ?? null,
      p_tally_alter_id: parsed.data.tally_alter_id ?? null,
      p_tally_response: parsed.data.tally_response,
      p_error_message: parsed.data.error_message ?? null,
      p_records: parsed.data.pulled_records,
    });
    if (error) {
      const conflict = error.message.includes("not claimed");
      throw new HttpError(conflict ? 409 : 400, conflict ? "job_not_claimed" : "ack_failed", error.message);
    }

    return json({
      kind: "job_acknowledged",
      job_id: parsed.data.job_id,
      status: parsed.data.status,
      pulled_records: parsed.data.pulled_records.length,
    });
  } catch (error) {
    return errorResponse(error);
  }
});
