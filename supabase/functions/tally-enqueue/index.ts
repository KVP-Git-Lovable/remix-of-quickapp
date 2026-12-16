import { z } from "npm:zod@3.23.8";
import {
  corsHeaders,
  errorResponse,
  HttpError,
  json,
  readJson,
  requireUser,
  resolveTenant,
  serviceClient,
} from "../_shared/tally-classic/context.ts";

const JobSchema = z.object({
  source_product: z.string().trim().min(1).max(60).regex(/^[a-z0-9_-]+$/).default("quickapp"),
  direction: z.enum(["APP_TO_TALLY", "TALLY_TO_APP"]),
  record_type: z.string().trim().min(1).max(80).regex(/^[A-Z0-9_-]+$/),
  external_id: z.string().trim().min(1).max(200).nullish(),
  idempotency_key: z.string().trim().min(1).max(200),
  payload: z.record(z.unknown()).default({}),
});

const BodySchema = z.object({
  tenant_id: z.string().uuid().optional(),
  jobs: z.array(JobSchema).min(1).max(50),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST", code: "method_not_allowed" }, 405);

  try {
    const { userId, claims } = await requireUser(req);
    const raw = await readJson(req);
    if (JSON.stringify(raw).length > 1_000_000) {
      throw new HttpError(413, "payload_too_large", "The sync request exceeds 1 MB");
    }
    const parsed = BodySchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(400, "validation_failed", JSON.stringify(parsed.error.flatten().fieldErrors));
    }

    const admin = serviceClient();
    const { tenantId } = await resolveTenant(admin, claims, userId, parsed.data.tenant_id);
    const results: Array<Record<string, unknown>> = [];

    for (const job of parsed.data.jobs) {
      const row = { ...job, external_id: job.external_id ?? null, tenant_id: tenantId };
      const { data: inserted, error } = await admin.from("tally_sync_queue").insert(row).select(
        "id, idempotency_key, status, record_type, direction",
      ).maybeSingle();
      if (!error && inserted) {
        results.push({ ...inserted, duplicate: false });
        continue;
      }
      if (error && error.code !== "23505") throw new HttpError(400, "enqueue_failed", error.message);

      const { data: existing, error: lookupError } = await admin
        .from("tally_sync_queue")
        .select("id, idempotency_key, status, record_type, direction")
        .eq("tenant_id", tenantId)
        .eq("idempotency_key", job.idempotency_key)
        .maybeSingle();
      if (lookupError) throw new HttpError(500, "enqueue_lookup_failed", lookupError.message);
      if (!existing) throw new HttpError(409, "idempotency_conflict", "The idempotency key could not be resolved");
      results.push({ ...existing, duplicate: true });
    }

    return json({ kind: "jobs_enqueued", tenant_id: tenantId, count: results.length, jobs: results });
  } catch (error) {
    return errorResponse(error);
  }
});
