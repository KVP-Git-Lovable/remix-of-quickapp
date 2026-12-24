import { assertEquals } from "jsr:@std/assert@1";
import { decideStatus, hmacSha256Hex, orderOutstanding, isSandboxAnswer, parseSignatureHeader, resolvePaymentAmount, samePhone, sessionClosed, shownStatus, webhookSignatureValid } from "./rules.ts";

Deno.test("a webhook is accepted only with the signature of '<t>.<body>'", async () => {
  const key = "test-signing-key";
  const body = '{"event_type":"payment.succeeded"}';
  const t = "1734340423138";
  const v = await hmacSha256Hex(key, `${t}.${body}`);
  assertEquals(await webhookSignatureValid(key, `t=${t},v=${v}`, body), true);
  assertEquals(await webhookSignatureValid(key, `t=${t},v=${v}`, body + " "), false);
  assertEquals(await webhookSignatureValid("other-key", `t=${t},v=${v}`, body), false);
  assertEquals(await webhookSignatureValid(key, null, body), false);
  assertEquals(await webhookSignatureValid("", `t=${t},v=${v}`, body), false);
});

Deno.test("a signature header that is not 't=...,v=...' is refused", () => {
  assertEquals(parseSignatureHeader("v=abc"), null);
  assertEquals(parseSignatureHeader("t=1734340423138,v=xyz"), null);
});

Deno.test("only Zoho's word with a matching session and amount makes a success", () => {
  assertEquals(decideStatus("pending", { paymentStatus: "succeeded", sessionMatches: true, amountMatches: true }).status, "succeeded");
  assertEquals(decideStatus("pending", { paymentStatus: "succeeded", sessionMatches: true, amountMatches: false }).status, "failed");
  assertEquals(decideStatus("pending", { paymentStatus: "succeeded", sessionMatches: false, amountMatches: true }).status, "failed");
});

Deno.test("the browser alone can neither make nor undo a success", () => {
  assertEquals(decideStatus("pending", { clientOutcome: "closed" }).status, "cancelled");
  assertEquals(decideStatus("succeeded", { clientOutcome: "failed", paymentStatus: "failed" }).status, "succeeded");
  assertEquals(decideStatus("succeeded", { sessionExpired: true }).status, "succeeded");
});

Deno.test("a failed try leaves the attempt open until the session is over", () => {
  assertEquals(decideStatus("pending", { paymentStatus: "failed" }).status, "pending");
  assertEquals(decideStatus("pending", { paymentStatus: "failed", clientOutcome: "failed" }).status, "pending");
  assertEquals(decideStatus("pending", { paymentStatus: "failed", clientOutcome: "closed", hasTries: true }).status, "pending");
  assertEquals(decideStatus("pending", { paymentStatus: "initiated", clientOutcome: "closed", hasTries: true }).status, "pending");
  assertEquals(decideStatus("failed", { paymentStatus: "succeeded", sessionMatches: true, amountMatches: true }).status, "succeeded");
  assertEquals(decideStatus("pending", { paymentStatus: "failed", sessionExpired: true }).status, "failed");
  assertEquals(decideStatus("pending", { sessionExpired: true }).status, "expired");
});

Deno.test("an unpaid attempt past its time is shown as expired", () => {
  const now = new Date("2026-12-23T10:00:00Z");
  assertEquals(shownStatus("pending", "2026-12-23T09:59:00Z", now), "expired");
  assertEquals(shownStatus("pending", "2026-12-23T10:05:00Z", now), "pending");
  assertEquals(shownStatus("succeeded", "2026-12-23T09:59:00Z", now), "succeeded");
});

Deno.test("phones match on their last ten digits", () => {
  assertEquals(samePhone("+91 98765 43210", "9876543210"), true);
  assertEquals(samePhone("9876543210", "9876543211"), false);
  assertEquals(samePhone("", ""), false);
});

Deno.test("a session is closed when its time is over, its five tries are used or Zoho closed it", () => {
  const now = new Date("2026-12-23T10:00:00Z");
  assertEquals(sessionClosed("created", 1, "2026-12-23T10:05:00Z", now), false);
  assertEquals(sessionClosed("created", 1, "2026-12-23T09:59:00Z", now), true);
  assertEquals(sessionClosed("created", 5, "2026-12-23T10:05:00Z", now), true);
  assertEquals(sessionClosed("expired", 1, "2026-12-23T10:05:00Z", now), true);
});

Deno.test("an answer marked live is never used", () => {
  assertEquals(isSandboxAnswer({ live_mode: false }, { amount: "1" }, null), true);
  assertEquals(isSandboxAnswer({ amount: "1" }, { live_mode: true }), false);
});

Deno.test("a payment is the full outstanding amount or a smaller positive partial amount", () => {
  assertEquals(resolvePaymentAmount(380), { ok: true, amount: 380, code: null, message: null });
  assertEquals(resolvePaymentAmount(380, 150.5), { ok: true, amount: 150.5, code: null, message: null });
  assertEquals(resolvePaymentAmount(380, 380), { ok: true, amount: 380, code: null, message: null });
  assertEquals(resolvePaymentAmount(380, 0).code, "invalid_amount");
  assertEquals(resolvePaymentAmount(380, -1).code, "invalid_amount");
  assertEquals(resolvePaymentAmount(380, 380.01).code, "amount_too_large");
});

Deno.test("an order can be paid for exactly what is still owed, unless it is cancelled or paid", () => {
  const order = { status: "confirmed", payment_status: "pending", total_amount: 380, amount_collected: 0 };
  assertEquals(orderOutstanding(order), { payable: true, amount: 380, code: null });
  assertEquals(orderOutstanding({ ...order, payment_status: "partial", total_amount: "651.00", amount_collected: "150.50" }).amount, 500.5);
  assertEquals(orderOutstanding({ ...order, status: "cancelled" }).code, "order_cancelled");
  assertEquals(orderOutstanding({ ...order, payment_status: "paid" }).code, "nothing_to_pay");
  assertEquals(orderOutstanding({ ...order, amount_collected: 380 }).payable, false);
  assertEquals(orderOutstanding({ ...order, amount_collected: 500 }).payable, false);
  assertEquals(orderOutstanding({ ...order, currency_code: "USD" }).code, "currency_not_supported");
});
