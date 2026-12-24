// Retailer portal, Pay Now on an order in My Orders (Zoho Payments SANDBOX).
// Reads what is still owed for one order of the retailer (its total less what
// was collected less the test payments Zoho confirmed for it) and opens a Zoho
// Sandbox payment session for that balance or a smaller partial amount.
// The order is only READ. This function writes to zoho_payment_attempts and
// nowhere else: no order, invoice, collection, credit record or Tally entry
// is created or changed, and a test payment never marks an order as paid.
import { z } from "npm:zod@3.23.8";
import { sameMoney } from "../_shared/zoho-payments/cartPricing.ts";
import { attemptHold, orderOutstanding, paymentBalance, resolvePaymentAmount } from "../_shared/zoho-payments/rules.ts";
import {
  attachRefunds, ATTEMPT_COLUMNS, ZohoCheckFailed, balanceExceeded, corsHeaders, findRetailer, json, readBody, readZohoConfig,
  refuse, serviceClient, settleClosedAttempts, zohoCall, type AttemptRow,
} from "../_shared/zoho-payments/server.ts";

const Body = z.object({
  retailer_id: z.string().uuid(),
  phone: z.string().trim().min(10).max(20),
  order_id: z.string().uuid(),
  expected_amount: z.number().finite().positive().max(10_000_000),
  requested_amount: z.number().finite().positive().max(10_000_000).optional(),
});

const REFUSALS: Record<string, string> = {
  order_cancelled: "This order was cancelled, so there is nothing to pay.",
  nothing_to_pay: "There is nothing left to pay for this order.",
  currency_not_supported: "Online payment is available for orders in rupees only.",
};
const IN_PROGRESS = "A payment for this order is already open. Please finish it or try again in a few minutes.";
const HELD = "An earlier payment window for this order can still be used for a few minutes. Pay the same amount again, or try another amount in about 20 minutes.";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return refuse(405, "method_not_allowed", "Use POST.");

  const parsed = Body.safeParse(await readBody(req));
  if (!parsed.success) return json({ ok: false, code: "invalid_request", errors: parsed.error.flatten().fieldErrors }, 400);
  const { retailer_id, phone, order_id, expected_amount, requested_amount } = parsed.data;

  try {
    const cfg = readZohoConfig();
    if (!cfg) return refuse(503, "not_configured", "Online payment is not set up yet.");

    const admin = serviceClient();
    const retailer = await findRetailer(admin, retailer_id, phone);
    if (!retailer) return refuse(403, "unknown_retailer", "We could not confirm your account. Please sign in again.");

    // Only an order of this retailer; another retailer's order reads as not found.
    const { data: order, error: orderError } = await admin
      .from("orders").select("id, status, payment_status, total_amount, amount_collected, currency_code")
      .eq("id", order_id).eq("retailer_id", retailer.id).maybeSingle();
    if (orderError) throw orderError;
    if (!order) return refuse(404, "order_not_found", "This order was not found.");

    const owed = orderOutstanding(order);
    if (!owed.payable) return refuse(409, owed.code ?? "nothing_to_pay", REFUSALS[owed.code ?? "nothing_to_pay"]);

    // An attempt whose time is over, or that never got a session, is closed.
    const now = Date.now();
    const closeStale = { status: "expired", failure_reason: "The payment window closed before a payment was made." };
    const { error: staleError } = await admin.from("zoho_payment_attempts").update(closeStale)
      .eq("order_id", order.id).in("status", ["created", "pending"])
      .lte("session_expires_at", new Date(now).toISOString());
    if (staleError) throw staleError;
    const { error: orphanError } = await admin.from("zoho_payment_attempts").update(closeStale)
      .eq("order_id", order.id).eq("status", "created").is("payments_session_id", null)
      .lt("created_at", new Date(now - 120_000).toISOString());
    if (orphanError) throw orphanError;

    // Outstanding balance = what the order owes − the payments Zoho confirmed
    // for it, read again for every request. An attempt that closed without a
    // final answer is checked with Zoho first, so a late payment is counted.
    const { data: rows, error: rowsError } = await admin
      .from("zoho_payment_attempts").select(ATTEMPT_COLUMNS).eq("order_id", order.id)
      .order("created_at", { ascending: false }).limit(500);
    if (rowsError) throw rowsError;
    const settled = await settleClosedAttempts(admin, cfg, (rows ?? []) as AttemptRow[], new Date(now));
    // A payment counts for its amount less what Zoho confirmed as refunded of it.
    const attempts = await attachRefunds(admin, settled.attempts);
    const balance = paymentBalance(owed.amount, attempts, new Date(now));
    if (!(balance.remaining > 0)) return refuse(409, "already_paid", "This order is already paid in full.");
    const outstanding = balance.remaining;
    if (!sameMoney(outstanding, expected_amount)) {
      // Never charge an amount the retailer was not shown.
      return refuse(409, "amount_changed", "The amount to pay for this order has changed. Please check it and try again.", { server_amount: outstanding });
    }
    const requested = resolvePaymentAmount(outstanding, requested_amount);
    if (!requested.ok) return refuse(409, requested.code ?? "invalid_amount", requested.message ?? "Invalid payment amount.");
    const amount = requested.amount;

    const answer = (a: { id: string; payments_session_id: string | null; reference_number: string }) => json({
      ok: true,
      attempt_id: a.id,
      order_id: order.id,
      payments_session_id: a.payments_session_id,
      reference_number: a.reference_number,
      amount: amount.toFixed(2),
      currency: "INR",
      description: `QuickApp test payment ${a.reference_number}`,
      // Zoho's checkout window runs in the browser and needs these two; the
      // key is Zoho's widget key and cannot call Zoho's server API.
      account_id: cfg.accountId,
      api_key: cfg.apiKey,
      is_test_mode: true,
    });
    const tooMuch = () => refuse(409, "amount_too_large", "The payment amount cannot be more than the outstanding balance.", { server_amount: outstanding });

    // A payment window for the same amount that can still be used is
    // continued, never doubled: a second tap, a second tab, or Pay Now again
    // after closing the window.
    const usable = attempts.find((a) => attemptHold(a, new Date(now)) === "held"
      && ["created", "pending", "cancelled"].includes(a.status) && a.payments_session_id && a.session_expires_at
      && new Date(a.session_expires_at).getTime() > now + 120_000 && sameMoney(Number(a.amount), amount));
    if (usable) {
      if (usable.status === "cancelled") {
        const { error: reopenError } = await admin.from("zoho_payment_attempts")
          .update({ status: "pending", failure_reason: null }).eq("id", usable.id).eq("status", "cancelled");
        if (reopenError) {
          if (reopenError.code === "23505") return refuse(409, "payment_in_progress", IN_PROGRESS);
          if (balanceExceeded(reopenError)) return tooMuch();
          throw reopenError;
        }
      }
      return answer(usable);
    }
    // Another amount while a payment is open or on its way: both could be paid.
    if (settled.inFlight || amount > balance.available + 0.005) {
      return refuse(409, "payment_in_progress", balance.held > 0 ? HELD : IN_PROGRESS);
    }

    const reference = `QAT-${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
    const { data: attempt, error: insertError } = await admin
      .from("zoho_payment_attempts").insert({
        retailer_id: retailer.id, order_id: order.id, reference_number: reference, status: "created",
        amount, currency: "INR", cart_hash: `order:${order.id}`, cart_snapshot: [],
        totals: { order_total: Number(order.total_amount) || 0, collected: Number(order.amount_collected) || 0, paid_before: balance.paid, outstanding, total: amount },
      }).select("id").single();
    if (insertError) {
      // Two requests at the same moment: the database lets only one through.
      if (insertError.code === "23505") return refuse(409, "payment_in_progress", IN_PROGRESS);
      if (balanceExceeded(insertError)) return tooMuch();
      throw insertError;
    }

    const zoho = await zohoCall(cfg, "POST", "/paymentsessions", {
      amount, currency: "INR", expires_in: 900,
      description: `QuickApp test payment ${reference}`,
      reference_number: reference,
      meta_data: [{ key: "attempt_id", value: attempt.id }],
    });
    const session = zoho.data?.payments_session;
    if (zoho.status >= 300 || !session?.payments_session_id) {
      console.error("[zoho-payment-order-session] Zoho refused the session", zoho.status, zoho.data?.message ?? "");
      await admin.from("zoho_payment_attempts")
        .update({ status: "failed", failure_reason: "The payment could not be started." }).eq("id", attempt.id);
      return refuse(502, "zoho_refused", "The payment could not be started. Please try again in a moment.");
    }
    const sessionId = String(session.payments_session_id);
    const { error: updateError } = await admin.from("zoho_payment_attempts").update({
      status: "pending", payments_session_id: sessionId,
      session_expires_at: new Date(now + 900_000).toISOString(),
    }).eq("id", attempt.id);
    if (updateError) throw updateError;

    return answer({ id: attempt.id, payments_session_id: sessionId, reference_number: reference });
  } catch (error) {
    if (error instanceof ZohoCheckFailed) {
      return refuse(502, "zoho_unreachable", "We could not check the earlier payments for this order. Please try again in a moment.");
    }
    console.error("[zoho-payment-order-session]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "The payment could not be started. Please try again in a moment.");
  }
});
