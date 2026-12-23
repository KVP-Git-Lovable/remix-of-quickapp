// Retailer portal: what really happened to a Pay Now attempt (Zoho Payments
// SANDBOX). The answer comes from Zoho's own API, never from what the browser
// reports: the browser's payment number is not even read, the payments are
// taken from Zoho's record of the session. Writes only to zoho_payment_attempts.
import { z } from "npm:zod@3.23.8";
import { decideStatus, isSandboxAnswer, sessionClosed, shownStatus, type AttemptStatus } from "../_shared/zoho-payments/rules.ts";
import {
  corsHeaders, findRetailer, json, readBody, readZohoConfig, refuse, serviceClient, zohoCall,
} from "../_shared/zoho-payments/server.ts";

const Body = z.object({
  retailer_id: z.string().uuid(),
  phone: z.string().trim().min(10).max(20),
  attempt_id: z.string().uuid(),
  client_outcome: z.enum(["closed", "failed"]).optional(),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return refuse(405, "method_not_allowed", "Use POST.");

  const parsed = Body.safeParse(await readBody(req));
  if (!parsed.success) return json({ ok: false, code: "invalid_request", errors: parsed.error.flatten().fieldErrors }, 400);
  const { retailer_id, phone, attempt_id, client_outcome } = parsed.data;

  try {
    const admin = serviceClient();
    const retailer = await findRetailer(admin, retailer_id, phone);
    if (!retailer) return refuse(403, "unknown_retailer", "We could not confirm your account. Please sign in again.");

    const { data: attempt, error } = await admin
      .from("zoho_payment_attempts")
      .select("id, status, amount, currency, reference_number, payments_session_id, session_expires_at, payment_id, payment_method, failure_reason")
      .eq("id", attempt_id).eq("retailer_id", retailer.id).maybeSingle();
    if (error) throw error;
    if (!attempt) return refuse(404, "not_found", "This payment was not found.");

    const reply = (a: typeof attempt) => json({
      ok: true, attempt_id: a.id, reference_number: a.reference_number,
      status: shownStatus(a.status as AttemptStatus, a.session_expires_at, new Date()),
      amount: Number(a.amount).toFixed(2), currency: a.currency,
      payment_id: a.payment_id, payment_method: a.payment_method, reason: a.failure_reason,
    });

    if (attempt.status === "succeeded" || !attempt.payments_session_id) return reply(attempt);

    const cfg = readZohoConfig();
    if (!cfg) return refuse(503, "not_configured", "Online payment is not set up yet.");

    const sessionCall = await zohoCall(cfg, "GET", `/paymentsessions/${encodeURIComponent(attempt.payments_session_id)}`);
    if (sessionCall.status >= 300 || !sessionCall.data?.payments_session) {
      console.error("[zoho-payment-verify] session not readable", sessionCall.status, sessionCall.data?.message ?? "");
      return refuse(502, "zoho_unreachable", "We could not check the payment yet. Please try again in a moment.");
    }
    // deno-lint-ignore no-explicit-any
    const tries: any[] = sessionCall.data.payments_session.payments ?? [];
    const chosen = tries.find((p) => p.status === "succeeded") ?? tries[tries.length - 1] ?? null;

    // deno-lint-ignore no-explicit-any
    let payment: any = null;
    if (chosen?.payment_id) {
      const paymentCall = await zohoCall(cfg, "GET", `/payments/${encodeURIComponent(String(chosen.payment_id))}`);
      if (paymentCall.status >= 300 || !paymentCall.data?.payment) {
        return refuse(502, "zoho_unreachable", "We could not check the payment yet. Please try again in a moment.");
      }
      payment = paymentCall.data.payment;
    }

    if (!isSandboxAnswer(sessionCall.data, sessionCall.data.payments_session, payment)) {
      console.error("[zoho-payment-verify] refused an answer marked live for attempt", attempt.id);
      return refuse(409, "not_sandbox", "This payment cannot be used here.");
    }

    const decision = decideStatus(attempt.status as AttemptStatus, {
      paymentStatus: payment?.status ?? null,
      sessionMatches: payment ? String(payment.payments_session_id) === attempt.payments_session_id : undefined,
      amountMatches: payment
        ? Number(payment.amount) === Number(attempt.amount) && String(payment.currency ?? "INR").toUpperCase() === attempt.currency
        : undefined,
      // Zoho's record of the session decides whether it can still be paid.
      sessionExpired: sessionClosed(sessionCall.data.payments_session.status, tries.length, attempt.session_expires_at, new Date()),
      hasTries: tries.length > 0,
      clientOutcome: client_outcome ?? null,
    });

    const change = {
      status: decision.status,
      failure_reason: decision.reason,
      zoho_status: payment?.status ?? sessionCall.data.payments_session.status ?? null,
      payment_id: payment ? String(payment.payment_id) : attempt.payment_id,
      payment_method: payment?.payment_method?.type ?? attempt.payment_method,
      verified_at: new Date().toISOString(),
      verified_via: "api",
    };
    // Never overwrites a success a webhook recorded in the meantime.
    const { data: saved, error: saveError } = await admin
      .from("zoho_payment_attempts").update(change).eq("id", attempt.id).neq("status", "succeeded")
      .select("id, status, amount, currency, reference_number, payments_session_id, session_expires_at, payment_id, payment_method, failure_reason")
      .maybeSingle();
    if (saveError) throw saveError;
    if (saved) return reply(saved);

    const { data: latest } = await admin
      .from("zoho_payment_attempts")
      .select("id, status, amount, currency, reference_number, payments_session_id, session_expires_at, payment_id, payment_method, failure_reason")
      .eq("id", attempt.id).single();
    return reply(latest ?? attempt);
  } catch (error) {
    console.error("[zoho-payment-verify]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "We could not check the payment yet. Please try again in a moment.");
  }
});
