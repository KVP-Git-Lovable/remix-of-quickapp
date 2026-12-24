// Retailer portal, Pay Now on an order in My Orders (Zoho Payments SANDBOX).
// Reads what is still owed for one order of the retailer and opens a Zoho
// Sandbox payment session for the full outstanding or a validated partial amount.
// The order is only READ. This function writes to zoho_payment_attempts and
// nowhere else: no order, invoice, collection, credit record or Tally entry
// is created or changed, and a test payment never marks an order as paid.
import { z } from "npm:zod@3.23.8";
import { sameMoney } from "../_shared/zoho-payments/cartPricing.ts";
import { orderOutstanding, resolvePaymentAmount } from "../_shared/zoho-payments/rules.ts";
import {
  corsHeaders, findRetailer, json, readBody, readZohoConfig, refuse, serviceClient, zohoCall,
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
    const outstanding = owed.amount;
    if (!sameMoney(outstanding, expected_amount)) {
      // Never charge an amount the retailer was not shown.
      return refuse(409, "amount_changed", "The amount to pay for this order has changed. Please check it and try again.", { server_amount: outstanding });
    }
    const requested = resolvePaymentAmount(outstanding, requested_amount);
    if (!requested.ok) return refuse(409, requested.code ?? "invalid_amount", requested.message ?? "Invalid payment amount.");
    const amount = requested.amount;

    const { data: paid, error: paidError } = await admin
      .from("zoho_payment_attempts").select("id").eq("order_id", order.id).eq("status", "succeeded").limit(1);
    if (paidError) throw paidError;
    if (paid?.length) return refuse(409, "already_paid", "A test payment for this order was already received.");

    const answer = (a: { id: string; payments_session_id: string; reference_number: string }) => json({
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

    // One open payment per order. An attempt whose time is over, or that
    // never got a session, makes room for a new one.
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

    const openAttempt = async () => {
      const { data, error } = await admin
        .from("zoho_payment_attempts").select("id, payments_session_id, reference_number, amount, session_expires_at")
        .eq("order_id", order.id).in("status", ["created", "pending"])
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return data;
    };
    // A second tap on Pay Now continues the open session; it is never doubled.
    const continueOpen = (open: Awaited<ReturnType<typeof openAttempt>>) => {
      const usable = open?.payments_session_id && open.session_expires_at
        && new Date(open.session_expires_at).getTime() > now + 120_000 && sameMoney(Number(open.amount), amount);
      return usable ? answer(open) : refuse(409, "payment_in_progress", IN_PROGRESS);
    };
    const open = await openAttempt();
    if (open) return continueOpen(open);

    const reference = `QAT-${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
    const { data: attempt, error: insertError } = await admin
      .from("zoho_payment_attempts").insert({
        retailer_id: retailer.id, order_id: order.id, reference_number: reference, status: "created",
        amount, currency: "INR", cart_hash: `order:${order.id}`, cart_snapshot: [],
        totals: { order_total: Number(order.total_amount) || 0, collected: Number(order.amount_collected) || 0, outstanding, total: amount },
      }).select("id").single();
    if (insertError) {
      // Two taps at the same moment: the database lets only one through.
      if (insertError.code === "23505") return continueOpen(await openAttempt());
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
    console.error("[zoho-payment-order-session]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "The payment could not be started. Please try again in a moment.");
  }
});
