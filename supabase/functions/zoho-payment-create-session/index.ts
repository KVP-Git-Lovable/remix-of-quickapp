// Retailer portal, Pay Now (Zoho Payments SANDBOX).
// Prices the retailer's cart on the server with the cart screen's own rules,
// refuses when that differs from what the retailer was shown, and opens a
// Zoho Sandbox payment session for the full total or a validated partial amount.
// Writes only to zoho_payment_attempts: no order, invoice, collection or
// Tally entry is ever created here, and the cart is left as it is.
import { z } from "npm:zod@3.23.8";
import { loadCustomerBook } from "../_shared/orderCatalogue.ts";
import { priceCart, roundMoney, sameMoney, type PricingPriceRow, type PricingScheme } from "../_shared/zoho-payments/cartPricing.ts";
import { resolvePaymentAmount } from "../_shared/zoho-payments/rules.ts";
import {
  corsHeaders, findRetailer, json, readBody, readZohoConfig, refuse, serviceClient, zohoCall,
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

    const admin = serviceClient();
    const retailer = await findRetailer(admin, retailer_id, phone);
    if (!retailer) return refuse(403, "unknown_retailer", "We could not confirm your account. Please sign in again.");

    // The cart as it is stored, priced the way the cart screen prices it.
    const { data: cart, error: cartError } = await admin
      .from("customer_portal_cart").select("id, product_id, quantity, unit")
      .eq("retailer_id", retailer.id).order("created_at", { ascending: false });
    if (cartError) throw cartError;
    if (!cart?.length) return refuse(400, "empty_cart", "Your cart is empty.");

    const productIds = [...new Set(cart.map((c: { product_id: string }) => c.product_id))];
    const { data: products, error: productError } = await admin
      .from("products").select("id, name, rate, category_id, gst_percentage").in("id", productIds);
    if (productError) throw productError;

    const assignedUser = retailer.owner_id || retailer.user_id || null;
    const prices = await allRows<PricingPriceRow>((from, to) =>
      admin.rpc("resolve_prices_for_retailer", { p_retailer_id: retailer.id, p_user_id: assignedUser }).range(from, to));
    const schemes = await allRows<PricingScheme>((from, to) =>
      admin.from("product_schemes")
        .select("id, name, scheme_type, product_id, category_id, condition_quantity, buy_quantity, buy_quantity_unit, discount_percentage, discount_amount, free_quantity, is_active, start_date, end_date")
        .eq("is_active", true).eq("show_in_portal", true).range(from, to));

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
    const requested = resolvePaymentAmount(total, requested_amount);
    if (!requested.ok) return refuse(409, requested.code ?? "invalid_amount", requested.message ?? "Invalid payment amount.");
    const amount = requested.amount;

    const snapshot = pricing.lines.map((l) => ({
      product_id: l.product_id, name: l.name, quantity: l.quantity, unit: l.unit,
      unit_price: l.unit_price, line_subtotal: roundMoney(l.line_subtotal), discount: roundMoney(l.discount),
      scheme_id: l.scheme_id, gst_percentage: l.gst_percentage, tax: roundMoney(l.tax),
    }));
    const cartHash = await sha256Hex(JSON.stringify({ total, lines: [...snapshot].sort((a, b) => a.product_id.localeCompare(b.product_id)) }));

    const answer = (a: { id: string; payments_session_id: string; reference_number: string }) => json({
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

    // A second tap for the same cart and amount continues the open session.
    // A different amount is not silently doubled into a second open payment.
    const { data: open } = await admin
      .from("zoho_payment_attempts").select("id, payments_session_id, reference_number, amount")
      .eq("retailer_id", retailer.id).eq("cart_hash", cartHash).in("status", ["created", "pending"])
      .not("payments_session_id", "is", null)
      .gt("session_expires_at", new Date(Date.now() + 120_000).toISOString())
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (open) {
      if (sameMoney(Number(open.amount), amount)) return answer(open);
      return refuse(409, "payment_in_progress", "A payment for this cart is already open. Please finish it or try again in a few minutes.");
    }

    const reference = `QAT-${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
    const { data: attempt, error: insertError } = await admin
      .from("zoho_payment_attempts").insert({
        retailer_id: retailer.id, reference_number: reference, status: "created", amount, currency: "INR",
        cart_hash: cartHash, cart_snapshot: snapshot,
        totals: { subtotal: roundMoney(pricing.subtotal), discount: roundMoney(pricing.discount), tax: roundMoney(pricing.tax), total, payment_amount: amount },
      }).select("id").single();
    if (insertError) throw insertError;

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
      session_expires_at: new Date(Date.now() + 900_000).toISOString(),
    }).eq("id", attempt.id);
    if (updateError) throw updateError;

    return answer({ id: attempt.id, payments_session_id: sessionId, reference_number: reference });
  } catch (error) {
    console.error("[zoho-payment-create-session]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "The payment could not be started. Please try again in a moment.");
  }
});
