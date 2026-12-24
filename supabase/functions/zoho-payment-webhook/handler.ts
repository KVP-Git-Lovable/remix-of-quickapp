// Zoho Payments SANDBOX tells us about a payment. Zoho cannot sign in, so the
// caller is proved by the signature of the request (HMAC-SHA256 with the
// webhook's signing key). A notification about a live payment, another
// account or an unknown session is stored and otherwise ignored.
// Writes only to zoho_payment_events, zoho_payment_attempts and, for a
// notification about a refund, zoho_payment_refunds.
// The handler is in this file, apart from index.ts, so that tests can call it
// with a stand-in database (_shared/zoho-payments/cancellation.test.ts).
import { decideStatus, webhookSignatureValid, type AttemptStatus } from "../_shared/zoho-payments/rules.ts";
import { applyRefundNotice, type ZohoRefundNotice } from "../_shared/zoho-payments/refunds.ts";
import type { Db } from "../_shared/zoho-payments/server.ts";

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A notification as far as it is read here. */
interface ZohoEvent {
  event_id_str?: unknown; event_type?: unknown; account_id?: unknown; live_mode?: unknown;
  event_object?: {
    payment?: {
      payment_id?: string | number; payments_session_id?: string | number; status?: string;
      amount?: number | string; currency?: string; payment_method?: { type?: string };
    } | null;
    refund?: ZohoRefundNotice | null;
  } | null;
}

export interface WebhookDeps {
  /** The service-role client; only the Zoho payment tables are used. */
  admin: Db;
  signingKey: string;
  accountId: string;
}

export async function handleWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  if (req.method !== "POST") return answer({ error: "Use POST" }, 405);

  const signingKey = deps.signingKey.trim();
  if (!signingKey) return answer({ error: "Not set up" }, 503);

  const raw = await req.text();
  if (raw.length > 200_000) return answer({ error: "Too large" }, 413);
  if (!(await webhookSignatureValid(signingKey, req.headers.get("x-zoho-webhook-signature"), raw))) {
    return answer({ error: "Invalid signature" }, 401);
  }

  let event: ZohoEvent | null;
  try { event = JSON.parse(raw); } catch { return answer({ error: "Invalid body" }, 400); }
  if (!event || typeof event !== "object") return answer({ error: "Invalid event" }, 400);
  const eventId = String(event?.event_id_str ?? "").trim();
  const eventType = String(event?.event_type ?? "").trim();
  if (!/^\d{1,40}$/.test(eventId) || !eventType || eventType.length > 80) return answer({ error: "Invalid event" }, 400);

  try {
    const admin = deps.admin;
    const payment = event?.event_object?.payment ?? null;
    const sessionId = payment?.payments_session_id ? String(payment.payments_session_id) : null;
    const isRefund = eventType === "refund.succeeded" || eventType === "refund.failed";
    const refund = isRefund ? event?.event_object?.refund ?? null : null;
    const refundId = refund?.refund_id ? String(refund.refund_id) : null;
    const accountId = deps.accountId.trim();

    let outcome = "applied";
    if (event.live_mode !== false) outcome = "ignored_live_mode";
    else if (!accountId || String(event.account_id) !== accountId) outcome = "ignored_other_account";
    else if (isRefund) { if (!refundId || !refund?.payment_id) outcome = "ignored_no_refund"; }
    else if (eventType !== "payment.succeeded" && eventType !== "payment.failed") outcome = "ignored_type";
    else if (!sessionId) outcome = "ignored_no_session";

    let attempt: { id: string; status: string; amount: number; currency: string; session_expires_at: string | null; retailer_id?: string } | null = null;
    if (outcome === "applied" && isRefund) {
      // A refund belongs to the payment Zoho names; only a payment counted as paid here can have one.
      const { data, error } = await admin
        .from("zoho_payment_attempts").select("id, status, amount, currency, session_expires_at, retailer_id")
        .eq("payment_id", String(refund!.payment_id)).maybeSingle();
      if (error) throw error;
      attempt = data;
      if (!attempt) outcome = "ignored_unknown_payment";
      else if (attempt.status !== "succeeded") outcome = "ignored_payment_not_counted";
    } else if (outcome === "applied") {
      const { data, error } = await admin
        .from("zoho_payment_attempts").select("id, status, amount, currency, session_expires_at")
        .eq("payments_session_id", sessionId).maybeSingle();
      if (error) throw error;
      attempt = data;
      if (!attempt) outcome = "ignored_unknown_session";
    }

    // Stored first: the same notification delivered twice changes nothing.
    const { error: eventError } = await admin.from("zoho_payment_events").insert({
      event_id: eventId, event_type: eventType,
      live_mode: typeof event.live_mode === "boolean" ? event.live_mode : null,
      payments_session_id: sessionId,
      payment_id: payment?.payment_id ? String(payment.payment_id) : refund?.payment_id ? String(refund.payment_id) : null,
      ...(refundId ? { refund_id: refundId } : {}),
      attempt_id: attempt?.id ?? null, outcome, payload: event,
    });
    if (eventError) {
      if (eventError.code === "23505") return answer({ received: true, duplicate: true });
      throw eventError;
    }
    if (isRefund) {
      if (outcome !== "applied" || !attempt || !refund) return answer({ received: true, outcome });
      try {
        const done = await applyRefundNotice(
          admin, { id: attempt.id, retailer_id: attempt.retailer_id!, currency: attempt.currency },
          eventType === "refund.succeeded" ? "succeeded" : "failed", refund,
        );
        if (done !== "applied") {
          await admin.from("zoho_payment_events").update({ outcome: done }).eq("event_id", eventId);
        }
        return answer({ received: true, outcome: done });
      } catch (error) {
        // Forget the notification so that Zoho's next delivery is processed, not taken for a repeat.
        await admin.from("zoho_payment_events").delete().eq("event_id", eventId);
        throw error;
      }
    }
    if (!attempt || !payment) return answer({ received: true, outcome });

    const reported = eventType === "payment.succeeded" ? "succeeded" : "failed";
    const decision = decideStatus(attempt.status as AttemptStatus, {
      paymentStatus: reported,
      sessionMatches: true,
      amountMatches: Number(payment.amount) === Number(attempt.amount)
        && String(payment.currency ?? "INR").toUpperCase() === attempt.currency,
      sessionExpired: !!attempt.session_expires_at && new Date(attempt.session_expires_at) <= new Date(),
    });
    const { error: saveError } = await admin.from("zoho_payment_attempts").update({
      status: decision.status, failure_reason: decision.reason, zoho_status: payment.status ?? reported,
      payment_id: payment.payment_id ? String(payment.payment_id) : null,
      payment_method: payment.payment_method?.type ?? null,
      verified_at: new Date().toISOString(), verified_via: "webhook",
    }).eq("id", attempt.id).neq("status", "succeeded");
    if (saveError) {
      // Forget the notification so that Zoho's next delivery is processed, not taken for a repeat.
      await admin.from("zoho_payment_events").delete().eq("event_id", eventId);
      throw saveError;
    }

    return answer({ received: true, outcome });
  } catch (error) {
    console.error("[zoho-payment-webhook]", error instanceof Error ? error.message : error);
    return answer({ error: "Could not record the event" }, 500);
  }
}
