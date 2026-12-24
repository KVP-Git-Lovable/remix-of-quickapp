// Retailer portal: whether Pay Now is offered, and the retailer's own online
// payments (Zoho Payments SANDBOX). Reads only. Pay Now is offered to every
// retailer once the Sandbox is set up; the payments returned are only those
// of the retailer whose id and phone number were confirmed. Payments started
// from My Orders are listed apart, by order, and are not in the cart's list.
import { z } from "npm:zod@3.23.8";
import { shownStatus, type AttemptStatus } from "../_shared/zoho-payments/rules.ts";
import {
  corsHeaders, findRetailer, json, readBody, readZohoConfig, refuse, serviceClient,
} from "../_shared/zoho-payments/server.ts";

const Body = z.object({
  retailer_id: z.string().uuid(),
  phone: z.string().trim().min(10).max(20),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return refuse(405, "method_not_allowed", "Use POST.");

  const parsed = Body.safeParse(await readBody(req));
  if (!parsed.success) return json({ ok: false, code: "invalid_request", errors: parsed.error.flatten().fieldErrors }, 400);

  try {
    const admin = serviceClient();
    const retailer = await findRetailer(admin, parsed.data.retailer_id, parsed.data.phone);
    if (!retailer) return refuse(403, "unknown_retailer", "We could not confirm your account. Please sign in again.");

    const enabled = !!readZohoConfig();
    const { data, error } = await admin
      .from("zoho_payment_attempts")
      .select("id, reference_number, status, amount, currency, payment_method, payment_id, session_expires_at, failure_reason, created_at")
      .eq("retailer_id", retailer.id).is("order_id", null).order("created_at", { ascending: false }).limit(20);
    if (error) throw error;

    // Payments started from My Orders, one per order: a success if there is
    // one, otherwise the newest attempt.
    const { data: forOrders, error: orderError } = await admin
      .from("zoho_payment_attempts")
      .select("id, order_id, reference_number, status, amount, currency, payment_method, session_expires_at, failure_reason, created_at")
      .eq("retailer_id", retailer.id).not("order_id", "is", null).order("created_at", { ascending: false }).limit(500);
    if (orderError) throw orderError;
    // deno-lint-ignore no-explicit-any
    const perOrder = new Map<string, any>();
    for (const a of forOrders ?? []) {
      const kept = perOrder.get(a.order_id);
      if (!kept || (a.status === "succeeded" && kept.status !== "succeeded")) perOrder.set(a.order_id, a);
    }

    const now = new Date();
    return json({
      ok: true,
      enabled,
      test_mode: true,
      payments: (data ?? []).map((a) => ({
        id: a.id, reference_number: a.reference_number,
        status: shownStatus(a.status as AttemptStatus, a.session_expires_at, now),
        amount: Number(a.amount).toFixed(2), currency: a.currency,
        payment_method: a.payment_method, payment_id: a.payment_id,
        reason: a.failure_reason, created_at: a.created_at,
      })),
      order_payments: [...perOrder.values()].map((a) => ({
        order_id: a.order_id, id: a.id, reference_number: a.reference_number,
        status: shownStatus(a.status as AttemptStatus, a.session_expires_at, now),
        amount: Number(a.amount).toFixed(2), currency: a.currency,
        payment_method: a.payment_method, reason: a.failure_reason, created_at: a.created_at,
      })),
    });
  } catch (error) {
    console.error("[zoho-payment-history]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "Your payments could not be loaded.");
  }
});
