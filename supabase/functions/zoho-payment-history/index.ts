// Retailer portal: whether Pay Now is offered to this retailer, and the
// retailer's own online payments (Zoho Payments SANDBOX). Reads only.
// The test list itself is never sent to the browser, only the answer for the
// retailer who asks.
import { z } from "npm:zod@3.23.8";
import { shownStatus, type AttemptStatus } from "../_shared/zoho-payments/rules.ts";
import {
  corsHeaders, findRetailer, isTestRetailer, json, readBody, readZohoConfig, refuse, serviceClient,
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

    const enabled = !!readZohoConfig() && (await isTestRetailer(admin, retailer.id));
    const { data, error } = await admin
      .from("zoho_payment_attempts")
      .select("id, reference_number, status, amount, currency, payment_method, payment_id, session_expires_at, failure_reason, created_at")
      .eq("retailer_id", retailer.id).order("created_at", { ascending: false }).limit(20);
    if (error) throw error;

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
    });
  } catch (error) {
    console.error("[zoho-payment-history]", error instanceof Error ? error.message : error);
    return refuse(500, "failed", "Your payments could not be loaded.");
  }
});
