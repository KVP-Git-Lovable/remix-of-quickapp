// Retailer portal: whether Pay Now is offered, and the retailer's own online
// payments (Zoho Payments SANDBOX). Reads only. Pay Now is offered to every
// retailer once the Sandbox is set up; the payments returned are only those
// of the retailer whose id and phone number were confirmed. Payments started
// from My Orders are listed apart, by order, and are not in the cart's list.
import { z } from "npm:zod@3.23.8";
import { orderOutstanding, paymentBalance, refundBalance, sameCartLines, shownStatus, type AttemptStatus, type CartLineForBalance, type OrderForPayment } from "../_shared/zoho-payments/rules.ts";
import {
  attachRefunds, corsHeaders, findRetailer, json, readBody, readZohoConfig, refuse, serviceClient,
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
    // What Zoho confirmed as refunded of each payment: it no longer counts as paid.
    const cartPayments = await attachRefunds(admin, data ?? []);
    const refundFields = (a: { status: string; amount: number | string; refunded: number }) => {
      const r = refundBalance(a.status === "succeeded" ? a.amount : 0, [{ status: "succeeded", amount: a.refunded }]);
      return r.state === "none" ? {} : { refunded: r.refunded.toFixed(2), refund_state: r.state };
    };

    // Payments for orders, one entry per order: the newest attempt, with
    // what Zoho confirmed for the order so far and what is still to pay.
    const { data: orderRows, error: orderError } = await admin
      .from("zoho_payment_attempts")
      .select("id, order_id, reference_number, status, amount, currency, payment_method, payments_session_id, session_expires_at, failure_reason, created_at")
      .eq("retailer_id", retailer.id).not("order_id", "is", null).order("created_at", { ascending: false }).limit(1000);
    if (orderError) throw orderError;
    const forOrders = await attachRefunds(admin, orderRows ?? []);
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

    // What Zoho confirmed for the cart the retailer has now: the payments made
    // since its newest line was added, for the same products and quantities.
    // The cart is only read. The portal compares `total` with the total it
    // shows before it takes the balance over.
    let cartBalance: { total: string; paid_total: string; remaining: string; attempt_id: string | null } | null = null;
    const { data: cartRows, error: cartError } = await admin
      .from("customer_portal_cart").select("product_id, quantity, unit, created_at").eq("retailer_id", retailer.id);
    if (cartError) throw cartError;
    if (cartRows?.length) {
      const cartSince = cartRows.map((c: { created_at: string }) => c.created_at).sort().at(-1)!;
      const { data: cartAttempts, error: cartAttemptsError } = await admin
        .from("zoho_payment_attempts")
        .select("id, cart_hash, cart_snapshot, totals, status, amount, payments_session_id, session_expires_at, verified_at, created_at")
        .eq("retailer_id", retailer.id).is("order_id", null).gte("created_at", cartSince)
        .order("created_at", { ascending: false }).limit(500);
      if (cartAttemptsError) throw cartAttemptsError;
      const netCartAttempts = await attachRefunds(admin, cartAttempts ?? []);
      const current = netCartAttempts.find((a) =>
        sameCartLines(a.cart_snapshot as CartLineForBalance[] | null, cartRows as CartLineForBalance[]));
      if (current) {
        const group = netCartAttempts.filter((a) => a.cart_hash === current.cart_hash);
        const total = Number(current.totals?.total) || 0;
        const balance = paymentBalance(total, group, now);
        cartBalance = {
          total: total.toFixed(2), paid_total: balance.paid.toFixed(2), remaining: balance.remaining.toFixed(2),
          attempt_id: group.find((a) => a.status === "succeeded")?.id ?? null,
        };
      }
    }

    return json({
      ok: true,
      enabled,
      test_mode: true,
      cart: cartBalance,
      payments: cartPayments.map((a) => ({
        id: a.id, reference_number: a.reference_number,
        status: shownStatus(a.status as AttemptStatus, a.session_expires_at, now),
        amount: Number(a.amount).toFixed(2), currency: a.currency,
        payment_method: a.payment_method, payment_id: a.payment_id,
        reason: a.failure_reason, created_at: a.created_at, ...refundFields(a),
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
          // Everything refunded of this order's payments; paid_total is already less this.
          refunded_total: list.reduce((sum, x) => sum + (x.status === "succeeded" ? x.refunded : 0), 0).toFixed(2),
          ...refundFields(a),
        };
      }),
    });
  } catch (error) {
    console.error("[zoho-payment-history]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "Your payments could not be loaded.");
  }
});
