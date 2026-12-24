// Retailer portal: whether Pay Now is offered, and the retailer's own online
// payments (Zoho Payments SANDBOX). Reads only. Pay Now is offered to every
// retailer once the Sandbox is set up; the payments returned are only those
// of the retailer whose id and phone number were confirmed. Payments started
// from My Orders are listed apart, by order, and are not in the cart's list.
import { z } from "npm:zod@3.23.8";
import { orderOutstanding, paymentBalance, shownStatus, type AttemptStatus, type OrderForPayment } from "../_shared/zoho-payments/rules.ts";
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

    // Payments for orders, one entry per order: the newest attempt, with
    // what Zoho confirmed for the order so far and what is still to pay.
    const { data: forOrders, error: orderError } = await admin
      .from("zoho_payment_attempts")
      .select("id, order_id, reference_number, status, amount, currency, payment_method, payments_session_id, session_expires_at, failure_reason, created_at")
      .eq("retailer_id", retailer.id).not("order_id", "is", null).order("created_at", { ascending: false }).limit(1000);
    if (orderError) throw orderError;
    type OrderAttempt = NonNullable<typeof forOrders>[number];
    const perOrder = new Map<string, OrderAttempt[]>();
    for (const a of forOrders ?? []) perOrder.set(a.order_id, [...(perOrder.get(a.order_id) ?? []), a]);
    const orderIds = [...perOrder.keys()];
    const orders = new Map<string, OrderForPayment>();
    for (let i = 0; i < orderIds.length; i += 200) {
      const { data: found, error: ordersError } = await admin
        .from("orders").select("id, status, payment_status, total_amount, amount_collected, currency_code")
        .eq("retailer_id", retailer.id).in("id", orderIds.slice(i, i + 200));
      if (ordersError) throw ordersError;
      for (const o of found ?? []) orders.set(o.id, o);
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
      order_payments: [...perOrder.entries()].filter(([id]) => orders.has(id)).map(([id, list]) => {
        const a = list[0];
        const balance = paymentBalance(orderOutstanding(orders.get(id)!).amount, list, now);
        return {
          order_id: id, id: a.id, reference_number: a.reference_number,
          status: shownStatus(a.status as AttemptStatus, a.session_expires_at, now),
          amount: Number(a.amount).toFixed(2), currency: a.currency,
          payment_method: a.payment_method, reason: a.failure_reason, created_at: a.created_at,
          paid_total: balance.paid.toFixed(2), remaining: balance.remaining.toFixed(2),
        };
      }),
    });
  } catch (error) {
    console.error("[zoho-payment-history]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "Your payments could not be loaded.");
  }
});
