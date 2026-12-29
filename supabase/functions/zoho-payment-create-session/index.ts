// Retailer portal, Pay Now (Zoho Payments SANDBOX).
// Prices the retailer's cart on the server with the cart screen's own rules,
// refuses when that differs from what the retailer was shown, and opens a
// Zoho Sandbox payment session for the full total or a validated partial amount.
// Writes only to zoho_payment_attempts: no order, invoice, collection or
// Tally entry is ever created here, and the cart is left as it is.
import { z } from "npm:zod@3.23.8";
import { loadCustomerBook } from "../_shared/orderCatalogue.ts";
import { onlyOrganization, organizationOfRow } from "../_shared/organization.ts";
import { priceCart, roundMoney, sameMoney, type PricingPriceRow, type PricingScheme } from "../_shared/zoho-payments/cartPricing.ts";
import { attemptHold, paymentBalance, resolvePaymentAmount } from "../_shared/zoho-payments/rules.ts";
import {
  attachRefunds, ATTEMPT_COLUMNS, ZohoCheckFailed, balanceExceeded, corsHeaders, findRetailer, json, readBody, readZohoConfig,
  refuse, serviceClient, settleClosedAttempts, zohoCall, type AttemptRow,
} from "../_shared/zoho-payments/server.ts";

const Body = z.object({
  retailer_id: z.string().uuid(),
  phone: z.string().trim().min(10).max(20),
  expected_total: z.number().finite().positive().max(10_000_000),
  requested_amount: z.number().finite().positive().max(10_000_000).optional(),
});

const PAGE = 1000;
// deno-lint-ignore no-explicit-any
async function allRows<T>(page: (from: number, to: number) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    if (!data?.length) break;
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return out;
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return refuse(405, "method_not_allowed", "Use POST.");

  const parsed = Body.safeParse(await readBody(req));
  if (!parsed.success) return json({ ok: false, code: "invalid_request", errors: parsed.error.flatten().fieldErrors }, 400);
  const { retailer_id, phone, expected_total, requested_amount } = parsed.data;

  try {
    const cfg = readZohoConfig();
    if (!cfg) return refuse(503, "not_configured", "Online payment is not set up yet.");

    const admin = serviceClient(retailer_id);
    const retailer = await findRetailer(admin, retailer_id, phone);
    const org = retailer && await organizationOfRow(admin, "retailers", retailer.id);
    if (!retailer || !org) return refuse(403, "unknown_retailer", "We could not confirm your account. Please sign in again.");

    // The cart as it is stored, priced the way the cart screen prices it.
    const { data: cart, error: cartError } = await admin
      .from("customer_portal_cart").select("id, product_id, quantity, unit, created_at")
      .eq("retailer_id", retailer.id).order("created_at", { ascending: false });
    if (cartError) throw cartError;
    if (!cart?.length) return refuse(400, "empty_cart", "Your cart is empty.");

    const productIds = [...new Set(cart.map((c: { product_id: string }) => c.product_id))];
    const { data: products, error: productError } = await admin
      .from("products").select("id, name, rate, category_id, gst_percentage").in("id", productIds);
    if (productError) throw productError;

    const assignedUser = retailer.owner_id || retailer.user_id || null;
    // The same prices the cart screen shows. A database without the portal's
    // own function yet is asked the way it was before.
    const prices = await allRows<PricingPriceRow>((from, to) =>
      admin.rpc("portal_shop_prices", { p_retailer_id: retailer.id, p_phone: phone }).range(from, to))
      .catch((error) => {
        if (error?.code !== "PGRST202") throw error;
        return allRows<PricingPriceRow>((from, to) =>
          admin.rpc("resolve_prices_for_retailer", { p_retailer_id: retailer.id, p_user_id: assignedUser }).range(from, to));
      });
    const schemes = await allRows<PricingScheme>((from, to) =>
      onlyOrganization(admin.from("product_schemes")
        .select("id, name, scheme_type, product_id, category_id, condition_quantity, buy_quantity, buy_quantity_unit, discount_percentage, discount_amount, free_quantity, is_active, start_date, end_date")
        .eq("is_active", true).eq("show_in_portal", true), org).range(from, to));

    const pricing = priceCart({
      cart, products: products ?? [],
      prices: prices.map((r) => ({ ...r, variant_id: r.variant_id ?? null, price: Number(r.price) || 0 })),
      schemes, now: new Date(),
    });

    if (pricing.missing.length > 0) {
      return refuse(409, "product_missing", "A product in your cart is no longer available. Remove it and try again.");
    }
    const book = await loadCustomerBook(admin, retailer.id, assignedUser);
    const notSold = pricing.lines.filter((l) => book.strict && !book.rates.has(`${l.product_id}|`));
    if (notSold.length > 0) {
      return refuse(409, "not_available", `No longer available: ${notSold.map((l) => l.name).join(", ")}. Remove ${notSold.length === 1 ? "it" : "them"} and try again.`);
    }
    if (pricing.currency !== "INR") {
      return refuse(409, "currency_not_supported", "Online payment is available for orders in rupees only.");
    }
    const total = roundMoney(pricing.total);
    if (!(total > 0)) return refuse(409, "nothing_to_pay", "There is nothing to pay for this cart.");
    if (!sameMoney(total, expected_total)) {
      // Never charge an amount the retailer was not shown.
      return refuse(409, "price_changed", "Your cart total has changed. Please check it and try again.", { server_total: total });
    }
    const snapshot = pricing.lines.map((l) => ({
      product_id: l.product_id, name: l.name, quantity: l.quantity, unit: l.unit,
      unit_price: l.unit_price, line_subtotal: roundMoney(l.line_subtotal), discount: roundMoney(l.discount),
      scheme_id: l.scheme_id, gst_percentage: l.gst_percentage, tax: roundMoney(l.tax),
    }));
    const cartHash = await sha256Hex(JSON.stringify({ total, lines: [...snapshot].sort((a, b) => a.product_id.localeCompare(b.product_id)) }));

    // Outstanding balance = the cart's total − the payments Zoho confirmed for
    // this cart, read again for every request. A payment for this cart was
    // made after its newest line was added; an earlier cart with the same
    // contents (already ordered) is not this cart. An attempt that closed
    // without a final answer is checked with Zoho first.
    const now = Date.now();
    const cartSince = cart.map((c: { created_at: string }) => c.created_at).sort().at(-1) ?? new Date(0).toISOString();
    const { data: rows, error: rowsError } = await admin
      .from("zoho_payment_attempts").select(ATTEMPT_COLUMNS)
      .eq("retailer_id", retailer.id).eq("cart_hash", cartHash).is("order_id", null).gte("created_at", cartSince)
      .order("created_at", { ascending: false }).limit(500);
    if (rowsError) throw rowsError;
    const settled = await settleClosedAttempts(admin, cfg, (rows ?? []) as AttemptRow[], new Date(now));
    // A payment counts for its amount less what Zoho confirmed as refunded of it.
    const attempts = await attachRefunds(admin, settled.attempts);
    const balance = paymentBalance(total, attempts, new Date(now));
    const lastPaid = attempts.find((a) => a.status === "succeeded");
    if (!(balance.remaining > 0)) {
      return refuse(409, "already_paid", "This cart is already paid in full. You can place your order.", {
        paid_total: balance.paid.toFixed(2), attempt_id: lastPaid?.id ?? null,
      });
    }
    // Full Payment after an earlier part payment is the rest; a part payment
    // can never be more than the rest.
    const requested = resolvePaymentAmount(balance.remaining, requested_amount);
    if (!requested.ok) {
      return refuse(409, requested.code ?? "invalid_amount",
        requested.code === "amount_too_large" && balance.paid > 0
          ? `₹${balance.paid.toFixed(2)} was already paid for this cart. You can pay up to ₹${balance.remaining.toFixed(2)}.`
          : requested.message ?? "Invalid payment amount.",
        { paid_total: balance.paid.toFixed(2), remaining: balance.remaining.toFixed(2), attempt_id: lastPaid?.id ?? null });
    }
    const amount = requested.amount;

    const answer = (a: { id: string; payments_session_id: string | null; reference_number: string }) => json({
      ok: true,
      attempt_id: a.id,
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
    const IN_PROGRESS = "A payment for this cart is already open. Please finish it or try again in a few minutes.";
    const HELD = "An earlier payment window for this cart can still be used for a few minutes. Pay the same amount again, or try another amount in about 20 minutes.";
    const tooMuch = () => refuse(409, "amount_too_large", "The payment amount cannot be more than the outstanding balance.");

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
        retailer_id: retailer.id, reference_number: reference, status: "created", amount, currency: "INR",
        cart_hash: cartHash, cart_snapshot: snapshot,
        totals: {
          subtotal: roundMoney(pricing.subtotal), discount: roundMoney(pricing.discount), tax: roundMoney(pricing.tax),
          total, payment_amount: amount, paid_before: balance.paid, cart_since: cartSince,
        },
      }).select("id").single();
    if (insertError) {
      // Two requests at the same moment: the database lets only one through.
      if (balanceExceeded(insertError)) return refuse(409, "payment_in_progress", IN_PROGRESS);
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
      console.error("[zoho-payment-create-session] Zoho refused the session", zoho.status, zoho.data?.message ?? "");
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
      return refuse(502, "zoho_unreachable", "We could not check the earlier payments for this cart. Please try again in a moment.");
    }
    console.error("[zoho-payment-create-session]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "The payment could not be started. Please try again in a moment.");
  }
});
