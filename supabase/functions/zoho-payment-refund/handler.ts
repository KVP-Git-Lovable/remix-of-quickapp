// System administrators: refund a test payment through Zoho Payments SANDBOX
// ("request"), or ask Zoho what became of a refund ("check"). The caller is a
// signed-in system administrator, checked here; a retailer cannot call this.
// Writes only to zoho_payment_refunds. The handler is apart from index.ts so
// that tests can call it with stand-ins (_shared/zoho-payments/refunds.test.ts).
import { z } from "npm:zod@3.23.8";
import { REFUND_REASONS, refundBalance } from "../_shared/zoho-payments/rules.ts";
import { RefundRefusal, checkRefund, refundsOfAttempt, requestRefund, type RefundRow } from "../_shared/zoho-payments/refunds.ts";
import { ZohoCheckFailed, corsHeaders, json, readBody, refuse, type Db, type ZohoConfig } from "../_shared/zoho-payments/server.ts";

const Body = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("request"),
    attempt_id: z.string().uuid(),
    // Left out: a full refund of what is left of the payment.
    amount: z.number().finite().positive().max(10_000_000).optional(),
    reason: z.enum(REFUND_REASONS).default("requested_by_customer"),
    note: z.string().trim().max(200).optional(),
    request_key: z.string().uuid(),
  }),
  z.object({ action: z.literal("check"), refund_id: z.string().uuid() }),
]);

export interface RefundDeps {
  admin: Db;
  /** The Sandbox credentials, or null while they are not set. */
  config: ZohoConfig | null;
  /** The signed-in person behind the request's token, or null. */
  userIdOf: (token: string) => Promise<string | null>;
  /** Does this payment or refund belong to the organization of this person? */
  mayHandle: (userId: string, table: "zoho_payment_attempts" | "zoho_payment_refunds", id: string) => Promise<boolean>;
}

const shown = (r: RefundRow) => ({
  id: r.id, attempt_id: r.attempt_id, reference_number: r.reference_number, status: r.status,
  amount: Number(r.amount).toFixed(2), currency: r.currency, reason: r.reason, note: r.note,
  source: r.source, zoho_refund_id: r.zoho_refund_id, message: r.failure_reason, created_at: r.created_at,
});

export async function handleRefund(req: Request, deps: RefundDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return refuse(405, "method_not_allowed", "Use POST.");

  try {
    const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "").trim();
    const userId = token ? await deps.userIdOf(token) : null;
    if (!userId) return refuse(401, "sign_in_required", "Please sign in.");
    const { data: isAdmin, error: adminError } = await deps.admin.rpc("is_system_admin", { _user_id: userId });
    if (adminError) throw adminError;
    if (isAdmin !== true) return refuse(403, "not_allowed", "Only system administrators can refund test payments.");

    const parsed = Body.safeParse(await readBody(req));
    if (!parsed.success) return json({ ok: false, code: "invalid_request", errors: parsed.error.flatten().fieldErrors }, 400);
    if (!deps.config) return refuse(503, "not_configured", "Zoho Payments (Sandbox) is not set up yet.");

    const known = parsed.data.action === "check"
      ? await deps.mayHandle(userId, "zoho_payment_refunds", parsed.data.refund_id)
      : await deps.mayHandle(userId, "zoho_payment_attempts", parsed.data.attempt_id);
    if (!known) return refuse(404, "not_found", "This payment was not found.");

    if (parsed.data.action === "check") {
      const { refund, asked } = await checkRefund(deps.admin, deps.config, parsed.data.refund_id);
      const { data: paid } = await deps.admin.from("zoho_payment_attempts").select("amount").eq("id", refund.attempt_id).maybeSingle();
      const balance = refundBalance(paid?.amount ?? 0, await refundsOfAttempt(deps.admin, refund.attempt_id));
      return json({
        ok: true, asked, refund: shown(refund),
        refunded: balance.refunded.toFixed(2), refundable: balance.refundable.toFixed(2), refund_state: balance.state,
      });
    }

    const { attempt_id, amount, reason, note, request_key } = parsed.data;
    const done = await requestRefund(deps.admin, deps.config, {
      attemptId: attempt_id, amount, reason, note, requestKey: request_key, requestedBy: userId,
    });
    return json({
      ok: true, duplicate: done.duplicate, refund: shown(done.refund),
      refunded: done.balance.refunded.toFixed(2), refundable: done.balance.refundable.toFixed(2),
      refund_state: done.balance.state,
    });
  } catch (error) {
    if (error instanceof RefundRefusal) return refuse(error.status, error.code, error.message, error.extra);
    if (error instanceof ZohoCheckFailed) {
      return error.code === "not_sandbox"
        ? refuse(409, "not_sandbox", "Zoho's answer is marked as live and was not used.")
        : refuse(502, "zoho_unreachable", "Zoho could not be asked about this refund. Please try again in a moment.");
    }
    console.error("[zoho-payment-refund]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "The refund could not be handled. Nothing was sent again; check the refund list before trying once more.");
  }
}
