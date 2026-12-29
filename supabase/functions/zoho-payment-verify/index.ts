// Retailer portal: what really happened to a Pay Now attempt (Zoho Payments
// SANDBOX). The answer comes from Zoho's own API, never from what the browser
// reports: the browser's payment number is not even read, the payments are
// taken from Zoho's record of the session. Writes only to zoho_payment_attempts.
// With link_order_id, the paid attempts of a cart are attached to the order
// that cart became, so that My Orders counts them; the order is only read.
import { z } from "npm:zod@3.23.8";
import { sameMoney } from "../_shared/zoho-payments/cartPricing.ts";
import { orderOutstanding, paymentBalance, shownStatus, type AttemptStatus } from "../_shared/zoho-payments/rules.ts";
import {
  ATTEMPT_COLUMNS, ZohoCheckFailed, balanceGroup, corsHeaders, findRetailer, json, readBody, readZohoConfig,
  refuse, serviceClient, settleAttempt, type AttemptRow,
} from "../_shared/zoho-payments/server.ts";

const Body = z.object({
  retailer_id: z.string().uuid(),
  phone: z.string().trim().min(10).max(20),
  attempt_id: z.string().uuid(),
  client_outcome: z.enum(["closed", "failed"]).optional(),
  link_order_id: z.string().uuid().optional(),
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return refuse(405, "method_not_allowed", "Use POST.");

  const parsed = Body.safeParse(await readBody(req));
  if (!parsed.success) return json({ ok: false, code: "invalid_request", errors: parsed.error.flatten().fieldErrors }, 400);
  const { retailer_id, phone, attempt_id, client_outcome, link_order_id } = parsed.data;

  try {
    const admin = serviceClient();
    const retailer = await findRetailer(admin, retailer_id, phone);
    if (!retailer) return refuse(403, "unknown_retailer", "We could not confirm your account. Please sign in again.");

    const { data: found, error } = await admin
      .from("zoho_payment_attempts").select(ATTEMPT_COLUMNS)
      .eq("id", attempt_id).eq("retailer_id", retailer.id).maybeSingle();
    if (error) throw error;
    if (!found) return refuse(404, "not_found", "This payment was not found.");
    let attempt = found as AttemptRow;

    if (attempt.status !== "succeeded" && attempt.payments_session_id) {
      const cfg = readZohoConfig();
      if (!cfg) return refuse(503, "not_configured", "Online payment is not set up yet.");
      attempt = (await settleAttempt(admin, cfg, attempt, client_outcome ?? null)).row;
    }

    // The paid attempts of this cart, before any of them is attached to an order.
    const group = await balanceGroup(admin, attempt);

    let linked = 0;
    if (link_order_id && attempt.status === "succeeded" && !attempt.order_id) {
      const { data: order, error: orderError } = await admin
        .from("orders").select("id, total_amount, created_at, order_source")
        .eq("id", link_order_id).eq("retailer_id", retailer.id).maybeSingle();
      if (orderError) throw orderError;
      // Only the order this cart became: placed in the portal, after the
      // payment, for the total the payment was priced for.
      if (order && order.order_source === "portal_order"
        && new Date(order.created_at).getTime() >= new Date(attempt.created_at).getTime()
        && sameMoney(Number(order.total_amount), Number(attempt.totals?.total))) {
        const ids = group.filter((a) => a.status === "succeeded" && !a.order_id
          && new Date(a.created_at).getTime() <= new Date(order.created_at).getTime())
          .sort((a, b) => a.created_at.localeCompare(b.created_at)).map((a) => a.id);
        // Oldest first, one at a time: the database refuses a payment that
        // would put more on the order than it owes, and that one stays a
        // payment of the cart, never counted for the order.
        for (const id of ids) {
          const { data: done, error: linkError } = await admin.from("zoho_payment_attempts")
            .update({ order_id: order.id }).eq("id", id).is("order_id", null).select("id");
          if (linkError) console.error("[zoho-payment-verify] payment not attached to the order", id, linkError.message);
          else linked += done?.length ?? 0;
        }
      }
    }

    const paid = paymentBalance(0, group, new Date()).paid;
    // What is still to pay after this check: for an order, read from the order
    // again; for a cart, from the total the payment was priced for.
    let owed: number | null = null;
    if (attempt.order_id) {
      const { data: paidOrder, error: paidOrderError } = await admin
        .from("orders").select("status, payment_status, total_amount, amount_collected, currency_code")
        .eq("id", attempt.order_id).eq("retailer_id", retailer.id).maybeSingle();
      if (paidOrderError) throw paidOrderError;
      if (paidOrder) owed = orderOutstanding(paidOrder).amount;
    } else if (!link_order_id && Number(attempt.totals?.total) > 0) {
      owed = Number(attempt.totals?.total);
    }
    return json({
      ok: true, attempt_id: attempt.id, reference_number: attempt.reference_number,
      status: shownStatus(attempt.status as AttemptStatus, attempt.session_expires_at, new Date()),
      amount: Number(attempt.amount).toFixed(2), currency: attempt.currency,
      payment_id: attempt.payment_id, payment_method: attempt.payment_method, reason: attempt.failure_reason,
      // Everything Zoho confirmed for the same cart or order, this attempt included.
      paid_total: paid.toFixed(2),
      ...(owed !== null ? { remaining: paymentBalance(owed, group, new Date()).remaining.toFixed(2) } : {}),
      ...(link_order_id ? { linked } : {}),
    });
  } catch (error) {
    if (error instanceof ZohoCheckFailed) {
      return error.code === "not_sandbox"
        ? refuse(409, "not_sandbox", "This payment cannot be used here.")
        : refuse(502, "zoho_unreachable", "We could not check the payment yet. Please try again in a moment.");
    }
    console.error("[zoho-payment-verify]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "We could not check the payment yet. Please try again in a moment.");
  }
});
