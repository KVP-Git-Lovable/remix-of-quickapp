import { assertEquals } from "jsr:@std/assert@1";
import { attemptHold, decideStatus, needsFinalCheck, paymentBalance, hmacSha256Hex, orderOutstanding, isSandboxAnswer, parseSignatureHeader, resolvePaymentAmount, sameCartLines, samePhone, sessionClosed, shownStatus, webhookSignatureValid } from "./rules.ts";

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
  // A failed try never reopens an attempt that was closed here; only Pay Now does.
  assertEquals(decideStatus("cancelled", { paymentStatus: "failed" }).status, "cancelled");
  assertEquals(decideStatus("cancelled", { paymentStatus: "succeeded", sessionMatches: true, amountMatches: true }).status, "succeeded");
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

// ---- Outstanding balance: order total − successful payments --------------------------------
const NOW = new Date("2026-12-24T10:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const paidAttempt = (amount: number) => ({ status: "succeeded", amount, payments_session_id: "s", session_expires_at: at(-60) });

/** What the session functions do with a request: the balance, then the amount rule. */
const request = (orderTotal: number, attempts: Parameters<typeof paymentBalance>[1], amount?: number) => {
  const balance = paymentBalance(orderTotal, attempts, NOW);
  if (!(balance.remaining > 0)) return "already_paid";
  const decision = resolvePaymentAmount(balance.remaining, amount);
  if (!decision.ok) return decision.code;
  return decision.amount > balance.available + 0.005 ? "payment_in_progress" : `accept ${decision.amount}`;
};

Deno.test("3,000 order: 2,000 accepted, then 2,000 refused, 1,000 accepted, then paid in full", () => {
  assertEquals(request(3000, [], 2000), "accept 2000");
  const afterFirst = [paidAttempt(2000)];
  assertEquals(paymentBalance(3000, afterFirst, NOW).remaining, 1000);
  assertEquals(request(3000, afterFirst, 2000), "amount_too_large");
  assertEquals(request(3000, afterFirst, 1000.01), "amount_too_large");
  assertEquals(request(3000, afterFirst, 1000), "accept 1000");
  // Full Payment after a part payment is the rest, never the order total again.
  assertEquals(request(3000, afterFirst), "accept 1000");
  const afterSecond = [paidAttempt(2000), paidAttempt(1000)];
  assertEquals(paymentBalance(3000, afterSecond, NOW), { paid: 3000, held: 0, remaining: 0, available: 0 });
  assertEquals(request(3000, afterSecond, 1), "already_paid");
  assertEquals(request(3000, afterSecond), "already_paid");
});

Deno.test("several part payments in a row can never add up to more than the order", () => {
  const attempts: ReturnType<typeof paidAttempt>[] = [];
  for (const amount of [700, 700, 700, 700, 700]) {
    const answer = request(3000, attempts, amount);
    if (answer === `accept ${amount}`) attempts.push(paidAttempt(amount));
  }
  assertEquals(attempts.length, 4);
  assertEquals(paymentBalance(3000, attempts, NOW).remaining, 200);
  assertEquals(request(3000, attempts, 200), "accept 200");
  // Paise do not drift: 3 x 0.1 is exactly 0.3.
  assertEquals(paymentBalance(0.3, [paidAttempt(0.1), paidAttempt(0.1), paidAttempt(0.1)], NOW).remaining, 0);
});

Deno.test("failed, cancelled and expired attempts never count as paid", () => {
  const over = { payments_session_id: "s", session_expires_at: at(-30) };
  const attempts = [
    { status: "failed", amount: 2000, ...over },
    { status: "cancelled", amount: 2000, ...over },
    { status: "expired", amount: 2000, ...over },
    { status: "created", amount: 2000, payments_session_id: null, session_expires_at: null },
  ];
  assertEquals(paymentBalance(3000, attempts.slice(0, 3), NOW), { paid: 0, held: 0, remaining: 3000, available: 3000 });
  assertEquals(request(3000, attempts.slice(0, 3), 3000), "accept 3000");
  // An attempt that is still open is not paid either, but holds its amount.
  assertEquals(paymentBalance(3000, attempts, NOW), { paid: 0, held: 2000, remaining: 3000, available: 1000 });
});

Deno.test("an open payment, or a closed one whose window can still be paid, holds its amount", () => {
  const open = { status: "pending", amount: 2000, payments_session_id: "s", session_expires_at: at(10) };
  assertEquals(request(3000, [open], 2000), "payment_in_progress");
  assertEquals(request(3000, [open], 1000), "accept 1000");
  // Closed in this tab, but another tab may still have Zoho's window open.
  const closedHere = { ...open, status: "cancelled" };
  assertEquals(attemptHold(closedHere, NOW), "held");
  assertEquals(request(3000, [paidAttempt(1000), closedHere], 2000), "payment_in_progress");
  // The window is over, and so is the time a payment on its way may take.
  assertEquals(attemptHold({ ...closedHere, session_expires_at: at(-4) }, NOW), "held");
  assertEquals(attemptHold({ ...closedHere, session_expires_at: at(-6) }, NOW), null);
});

Deno.test("an attempt that ended without Zoho's final word is checked once more, a settled one is not", () => {
  const ended = { status: "expired", amount: 100, payments_session_id: "s", session_expires_at: at(-10) };
  assertEquals(needsFinalCheck({ ...ended, verified_at: null }, NOW), true);
  assertEquals(needsFinalCheck({ ...ended, status: "cancelled", verified_at: at(-20) }, NOW), true);
  assertEquals(needsFinalCheck({ ...ended, verified_at: at(-5) }, NOW), false);
  assertEquals(needsFinalCheck({ ...ended, status: "succeeded" }, NOW), false);
  assertEquals(needsFinalCheck({ ...ended, session_expires_at: at(5) }, NOW), false);
  assertEquals(needsFinalCheck({ ...ended, payments_session_id: null }, NOW), false);
});

Deno.test("the same success reported twice (webhook and check) stays one payment", () => {
  const evidence = { paymentStatus: "succeeded", sessionMatches: true, amountMatches: true };
  const first = decideStatus("pending", evidence).status;
  const again = decideStatus(first, evidence).status;
  assertEquals([first, again], ["succeeded", "succeeded"]);
  // One row per attempt: its amount is counted once however often it is confirmed.
  assertEquals(paymentBalance(3000, [{ status: again, amount: 2000 }], NOW).paid, 2000);
});

Deno.test("consecutive part payments: 3,000 goes to 2,000, 1,500, 500 and 0, and only confirmed payments count", () => {
  const now = new Date("2026-12-24T10:00:00Z");
  const long = "2026-12-24T08:00:00Z";
  const paid = (amount: number) => ({ status: "succeeded", amount, payments_session_id: "s", session_expires_at: long, verified_at: long });
  const list: { status: string; amount: number; payments_session_id: string; session_expires_at: string; verified_at: string }[] = [];
  assertEquals(paymentBalance(3000, list, now).remaining, 3000);
  const steps: [number, number][] = [[1000, 2000], [500, 1500], [1000, 500], [500, 0]];
  for (const [amount, left] of steps) {
    // Attempts that did not succeed sit beside every payment and change nothing.
    for (const status of ["failed", "cancelled", "expired", "pending"]) list.push({ ...paid(700), status });
    list.push(paid(amount));
    assertEquals(paymentBalance(3000, list, now).remaining, left);
    // The same confirmation arriving again is the same row: the list, and the balance, stay as they are.
    assertEquals(paymentBalance(3000, [...list], now).remaining, left);
  }
  assertEquals(paymentBalance(3000, list, now).paid, 3000);
});

Deno.test("a cart's payments belong to the cart on screen only when products, quantities and units are the same", () => {
  const cart = [{ product_id: "a", quantity: 4, unit: "PC" }, { product_id: "b", quantity: 4, unit: "PC" }];
  assertEquals(sameCartLines([{ product_id: "b", quantity: "4", unit: "pc" }, { product_id: "a", quantity: 4, unit: "PC" }], cart), true);
  assertEquals(sameCartLines([{ product_id: "a", quantity: 3, unit: "PC" }, { product_id: "b", quantity: 4, unit: "PC" }], cart), false);
  assertEquals(sameCartLines([{ product_id: "a", quantity: 4, unit: "PC" }], cart), false);
  assertEquals(sameCartLines([], []), false);
  assertEquals(sameCartLines(null, cart), false);
});
