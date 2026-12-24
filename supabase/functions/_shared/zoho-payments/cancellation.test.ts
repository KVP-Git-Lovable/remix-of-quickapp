// Cancelled, failed and expired payments, and notifications that arrive
// twice or late (Zoho Payments Sandbox). Zoho and the database are stand-ins
// (testFakes.ts): no request leaves this computer and no payment or refund
// is made. The database's own safeguards are tested in
// supabase/tests/qa/tests/61_zoho_payment_cancellation.sql.
import { assertEquals } from "jsr:@std/assert@1";
import { handleWebhook } from "../../zoho-payment-webhook/handler.ts";
import { decideStatus, hmacSha256Hex, needsFinalCheck, paymentBalance } from "./rules.ts";
import { settleAttempt, settleClosedAttempts, ZohoCheckFailed, type AttemptRow, type Db, type ZohoConfig } from "./server.ts";
import { FakeDb, fakeZoho, type FakeSession } from "./testFakes.ts";

const CFG: ZohoConfig = { accountId: "1050", apiKey: "k", clientId: "c", clientSecret: "s", refreshToken: "r" };
const KEY = "test-signing-key";
const ORDER = "11111111-1111-4111-8111-111111111111";
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
// The stand-in Zoho leaves the timers of the request time limits behind.
const opts = { sanitizeOps: false, sanitizeResources: false };

/** A database with one attempt of 2,000 for an order of 3,000, its payment window open for 10 more minutes. */
function setup(overrides: Partial<AttemptRow> = {}) {
  const db = new FakeDb();
  const row: AttemptRow = {
    id: "a1", retailer_id: "r1", order_id: ORDER, cart_hash: `order:${ORDER}`, totals: { total: 2000 },
    status: "pending", amount: 2000, currency: "INR", reference_number: "QAT-TEST1",
    payments_session_id: "s1", session_expires_at: minutes(10), payment_id: null, payment_method: null,
    failure_reason: null, verified_at: null, created_at: minutes(-5), ...overrides,
  };
  db.tables.zoho_payment_attempts.push({ ...row });
  return db;
}
const admin = (db: FakeDb) => db as unknown as Db;
const attempt = (db: FakeDb, id = "a1") => db.tables.zoho_payment_attempts.find((r) => r.id === id) as unknown as AttemptRow;
const balance = (db: FakeDb, at = new Date()) => paymentBalance(3000, db.tables.zoho_payment_attempts as unknown as AttemptRow[], at);

/** What zoho-payment-verify does for one attempt: ask Zoho and store the answer. */
async function check(db: FakeDb, sessions: Record<string, FakeSession>, clientOutcome: "closed" | "failed" | null = null, id = "a1") {
  const zoho = fakeZoho(sessions);
  try {
    return { ...(await settleAttempt(admin(db), CFG, attempt(db, id), clientOutcome)), calls: zoho.calls };
  } finally { zoho.restore(); }
}

let nextEvent = 9000;
/** A notification as Zoho sends it, signed with the webhook's key. */
async function notify(db: FakeDb, type: string, object: Record<string, unknown>, extra: { eventId?: string; live?: boolean; account?: string; key?: string } = {}) {
  const body = JSON.stringify({
    event_id_str: extra.eventId ?? String(nextEvent++), event_type: type, account_id: extra.account ?? CFG.accountId,
    live_mode: extra.live ?? false, event_object: object,
  });
  const t = String(Date.now());
  const v = await hmacSha256Hex(extra.key ?? KEY, `${t}.${body}`);
  const res = await handleWebhook(
    new Request("https://functions.invalid/zoho-payment-webhook", { method: "POST", body, headers: { "x-zoho-webhook-signature": `t=${t},v=${v}` } }),
    { admin: admin(db), signingKey: KEY, accountId: CFG.accountId },
  );
  return { status: res.status, body: await res.json() };
}
const payment = (status: string, amount: number | string = "2000.00", session = "s1", id = "p1") =>
  ({ payment: { payment_id: id, payments_session_id: session, status, amount, currency: "INR", payment_method: { type: "upi" } } });

// ---- 1. Cancellation ------------------------------------------------------------------

Deno.test("the retailer closes Zoho's window before paying: cancelled, nothing counted, balance unchanged", opts, async () => {
  const db = setup();
  const { row } = await check(db, { s1: { payments: [] } }, "closed");
  assertEquals([row.status, row.failure_reason], ["cancelled", "The payment window was closed."]);
  assertEquals(balance(db).paid, 0);
  assertEquals(balance(db).remaining, 3000);
  // The window could still be paid in another tab, so its amount is held until it is over.
  assertEquals(balance(db).available, 1000);
  assertEquals(balance(db, new Date(Date.now() + 16 * 60_000)).available, 3000);
});

Deno.test("the retailer cancels inside checkout: the attempt stays open while the window can be paid, then ends as failed", opts, async () => {
  const db = setup();
  let { row } = await check(db, { s1: { payments: [{ payment_id: "p1", status: "canceled", amount: 2000 }] } }, "closed");
  assertEquals(row.status, "pending");
  assertEquals(balance(db).paid, 0);
  ({ row } = await check(db, { s1: { status: "expired", payments: [{ payment_id: "p1", status: "canceled", amount: 2000 }] } }));
  assertEquals(row.status, "failed");
  assertEquals(balance(db, new Date(Date.now() + 16 * 60_000)), { paid: 0, held: 0, remaining: 3000, available: 3000 });
});

Deno.test("the payment window expires without a payment: expired, by Zoho's word or by the clock", opts, async () => {
  let db = setup();
  assertEquals((await check(db, { s1: { status: "expired", payments: [] } })).row.status, "expired");
  db = setup({ session_expires_at: minutes(-1) });
  assertEquals((await check(db, { s1: { payments: [] } })).row.status, "expired");
  assertEquals(balance(db).paid, 0);
  assertEquals(balance(db, new Date(Date.now() + 6 * 60_000)).available, 3000);
});

Deno.test("a payment fails: not counted, the retailer can try again in the same window, and a later success counts once", opts, async () => {
  const db = setup();
  const failed = { payment_id: "p1", status: "failed", amount: 2000 };
  let { row } = await check(db, { s1: { payments: [failed] } }, "failed");
  assertEquals([row.status, row.failure_reason], ["pending", "The last try did not go through. You can try again."]);
  assertEquals(balance(db).paid, 0);
  ({ row } = await check(db, { s1: { payments: [failed, { payment_id: "p2", status: "succeeded", amount: 2000 }] } }));
  assertEquals([row.status, row.payment_id, row.failure_reason], ["succeeded", "p2", null]);
  assertEquals(balance(db), { paid: 2000, held: 0, remaining: 1000, available: 1000 });
});

Deno.test("a payment that fails for good (window over) ends as failed and frees the full balance", opts, async () => {
  const db = setup();
  const { row } = await check(db, { s1: { status: "expired", payments: [{ payment_id: "p1", status: "failed", amount: 2000 }] } });
  assertEquals(row.status, "failed");
  assertEquals(balance(db, new Date(Date.now() + 16 * 60_000)), { paid: 0, held: 0, remaining: 3000, available: 3000 });
});

Deno.test("retry after cancellation: the reopened window is paid, and the payment counts once", opts, async () => {
  const db = setup();
  await check(db, { s1: { payments: [] } }, "closed");
  assertEquals(attempt(db).status, "cancelled");
  const { row } = await check(db, { s1: { payments: [{ payment_id: "p1", status: "succeeded", amount: 2000 }] } });
  assertEquals(row.status, "succeeded");
  assertEquals(db.tables.zoho_payment_attempts.length, 1);
  assertEquals(balance(db).paid, 2000);
});

Deno.test("two windows for the same payment: closed in one, paid in the other, and the closing report cannot undo the payment", opts, async () => {
  const db = setup();
  await check(db, { s1: { payments: [] } }, "closed");
  assertEquals((await notify(db, "payment.succeeded", payment("succeeded"))).body.outcome, "applied");
  assertEquals(attempt(db).status, "succeeded");
  // The first tab reports its closed window once more. Zoho is not even asked: a success is final.
  const again = await check(db, { s1: { payments: [] } }, "closed");
  assertEquals([again.row.status, again.calls.length], ["succeeded", 0]);
  assertEquals(balance(db).paid, 2000);
});

Deno.test("the closing of a window reported twice leaves one cancelled attempt", opts, async () => {
  const db = setup();
  await check(db, { s1: { payments: [] } }, "closed");
  const { row } = await check(db, { s1: { payments: [] } }, "closed");
  assertEquals([row.status, db.tables.zoho_payment_attempts.length, balance(db).paid], ["cancelled", 1, 0]);
});

Deno.test("the same failure notification delivered twice, even at the same moment, is stored once", opts, async () => {
  const db = setup();
  const [a, b] = await Promise.all([
    notify(db, "payment.failed", payment("failed"), { eventId: "777" }),
    notify(db, "payment.failed", payment("failed"), { eventId: "777" }),
  ]);
  assertEquals([a.status, b.status], [200, 200]);
  assertEquals([a.body.duplicate, b.body.duplicate].filter(Boolean).length, 1);
  assertEquals((await notify(db, "payment.failed", payment("failed"), { eventId: "777" })).body.duplicate, true);
  assertEquals(db.tables.zoho_payment_events.length, 1);
  assertEquals(db.tables.zoho_payment_attempts.length, 1);
  assertEquals([attempt(db).status, balance(db).paid], ["pending", 0]);
});

Deno.test("a success that arrives after the cancellation is counted, once, however often it is delivered", opts, async () => {
  const db = setup();
  await check(db, { s1: { payments: [] } }, "closed");
  assertEquals(attempt(db).status, "cancelled");
  await notify(db, "payment.succeeded", payment("succeeded"), { eventId: "801" });
  await notify(db, "payment.succeeded", payment("succeeded"), { eventId: "801" });
  await notify(db, "payment.succeeded", payment("succeeded"), { eventId: "802" });
  assertEquals([attempt(db).status, attempt(db).failure_reason, attempt(db).payment_id], ["succeeded", null, "p1"]);
  assertEquals(balance(db), { paid: 2000, held: 0, remaining: 1000, available: 1000 });
});

Deno.test("a success that arrives after the window expired is counted too, also when found by the check before the next payment", opts, async () => {
  const db = setup({ status: "expired", session_expires_at: minutes(-10), verified_at: minutes(-20) });
  assertEquals(needsFinalCheck(attempt(db), new Date()), true);
  const zoho = fakeZoho({ s1: { status: "expired", payments: [{ payment_id: "p1", status: "succeeded", amount: 2000 }] } });
  try {
    const settled = await settleClosedAttempts(admin(db), CFG, db.tables.zoho_payment_attempts as unknown as AttemptRow[], new Date());
    assertEquals(settled.attempts[0].status, "succeeded");
  } finally { zoho.restore(); }
  assertEquals(balance(db).remaining, 1000);
});

Deno.test("a confirmed payment is never marked cancelled, failed or expired afterwards", opts, async () => {
  const db = setup();
  await notify(db, "payment.succeeded", payment("succeeded"));
  // A failure notification of an earlier try that arrives late.
  assertEquals((await notify(db, "payment.failed", payment("failed", "2000.00", "s1", "p0"))).status, 200);
  for (const outcome of ["closed", "failed", null] as const) {
    const r = await check(db, { s1: { status: "expired", payments: [{ payment_id: "p0", status: "canceled" }] } }, outcome);
    assertEquals(r.row.status, "succeeded");
  }
  for (const paymentStatus of ["failed", "canceled", "blocked", null]) {
    assertEquals(decideStatus("succeeded", { paymentStatus, sessionExpired: true, clientOutcome: "closed" }).status, "succeeded");
  }
  assertEquals([attempt(db).status, attempt(db).payment_id, balance(db).paid], ["succeeded", "p1", 2000]);
});

Deno.test("a failed try reported for a window that was closed here does not reopen it beside another open payment", opts, async () => {
  const db = setup({ status: "cancelled" });
  // The retailer opened another payment, of 1,000, for the same order meanwhile.
  db.tables.zoho_payment_attempts.push({ ...attempt(db), id: "a2", status: "pending", amount: 1000, payments_session_id: "s2", reference_number: "QAT-TEST2" });
  const res = await notify(db, "payment.failed", payment("failed"));
  assertEquals(res.status, 200);
  assertEquals([attempt(db).status, attempt(db, "a2").status], ["cancelled", "pending"]);
  const r = await check(db, { s1: { payments: [{ payment_id: "p1", status: "failed" }] } }, "failed");
  assertEquals(r.row.status, "cancelled");
  assertEquals(balance(db).paid, 0);
});

Deno.test("a success for another amount, or for a payment of another session, is never counted", opts, async () => {
  let db = setup();
  await notify(db, "payment.succeeded", payment("succeeded", "1999.00"));
  assertEquals([attempt(db).status, balance(db).paid], ["failed", 0]);
  db = setup();
  assertEquals((await check(db, { s1: { payments: [{ payment_id: "p1", status: "succeeded", amount: 1999 }] } })).row.status, "failed");
  assertEquals(balance(db).paid, 0);
  assertEquals(decideStatus("pending", { paymentStatus: "succeeded", sessionMatches: false, amountMatches: true }).status, "failed");
});

Deno.test("a notification that is not ours changes nothing: wrong signature, live payment, another account, unknown session", opts, async () => {
  const db = setup();
  assertEquals((await notify(db, "payment.succeeded", payment("succeeded"), { key: "someone-else" })).status, 401);
  assertEquals(db.tables.zoho_payment_events.length, 0);
  assertEquals((await notify(db, "payment.succeeded", payment("succeeded"), { live: true })).body.outcome, "ignored_live_mode");
  assertEquals((await notify(db, "payment.succeeded", payment("succeeded"), { account: "999" })).body.outcome, "ignored_other_account");
  assertEquals((await notify(db, "payment.succeeded", payment("succeeded", "2000.00", "unknown"))).body.outcome, "ignored_unknown_session");
  assertEquals([attempt(db).status, balance(db).paid], ["pending", 0]);
});

Deno.test("when Zoho cannot be asked, or answers as live, nothing is decided and nothing is stored", opts, async () => {
  const db = setup();
  let zoho = fakeZoho({});
  try {
    let code = "";
    try { await settleAttempt(admin(db), CFG, attempt(db), "closed"); } catch (e) { code = e instanceof ZohoCheckFailed ? e.code : String(e); }
    assertEquals(code, "zoho_unreachable");
  } finally { zoho.restore(); }
  zoho = fakeZoho({ s1: { payments: [{ payment_id: "p1", status: "succeeded", amount: 2000, live_mode: true }] } });
  try {
    let code = "";
    try { await settleAttempt(admin(db), CFG, attempt(db)); } catch (e) { code = e instanceof ZohoCheckFailed ? e.code : String(e); }
    assertEquals(code, "not_sandbox");
  } finally { zoho.restore(); }
  assertEquals([attempt(db).status, db.writes.length], ["pending", 0]);
});

// ---- 2. Refunds: NOT implemented -------------------------------------------------------
// The integration has no refund: no function asks Zoho for one and no table
// holds one. These tests pin down what happens today, so that nobody takes a
// passing run for a tested refund.

Deno.test("refunds are not implemented: a refund notification from Zoho is stored and changes no payment", opts, async () => {
  const db = setup();
  await notify(db, "payment.succeeded", payment("succeeded"));
  for (const type of ["refund.succeeded", "refund.failed"]) {
    const res = await notify(db, type, { refund: { refund_id: "rf1", payment_id: "p1", amount: "500.00", status: type.split(".")[1] } });
    assertEquals([res.status, res.body.outcome], [200, "ignored_type"]);
  }
  assertEquals(db.tables.zoho_payment_events.map((e) => e.outcome), ["applied", "ignored_type", "ignored_type"]);
  // The payment is still counted in full: a refund made at Zoho is not known here.
  assertEquals([attempt(db).status, balance(db).paid, balance(db).remaining], ["succeeded", 2000, 1000]);
});

Deno.test("checking payments only reads from Zoho's Sandbox: no payment or refund is ever created by it", opts, async () => {
  const db = setup();
  const zoho = fakeZoho({ s1: { payments: [{ payment_id: "p1", status: "succeeded", amount: 2000 }] } });
  try {
    await settleAttempt(admin(db), CFG, attempt(db), "closed");
  } finally { zoho.restore(); }
  assertEquals(zoho.calls.every((c) => c.startsWith("GET paymentssandbox.zoho.in/api/v1/") || c === "POST accounts.zoho.in/oauth/v2/token"), true);
  assertEquals(zoho.calls.some((c) => /refund/i.test(c)), false);
  assertEquals(db.writes.every((w) => w.endsWith("zoho_payment_attempts")), true);
});
