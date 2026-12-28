// Refunds of test payments (Zoho Payments Sandbox). Zoho and the database
// are stand-ins (testFakes.ts): no request leaves this computer and no real
// refund, Sandbox or live, is made. The database's own safeguards are tested
// in supabase/tests/qa/tests/62_zoho_payment_refunds.sql.
import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { handleRefund } from "../../zoho-payment-refund/handler.ts";
import { handleWebhook } from "../../zoho-payment-webhook/handler.ts";
import {
  decideRefundStatus, hmacSha256Hex, paymentBalance, readRefundAnswer, refundBalance, refundStatusFromZoho, resolveRefundAmount,
} from "./rules.ts";
import { RefundRefusal, checkRefund, requestRefund, type RefundRow } from "./refunds.ts";
import { attachRefunds, type AttemptRow, type Db, type ZohoConfig } from "./server.ts";
import { FakeDb, fakeZoho, type FakeRefundAnswer, type FakeZohoRefunds } from "./testFakes.ts";

const CFG: ZohoConfig = { accountId: "1050", apiKey: "k", clientId: "c", clientSecret: "s", refreshToken: "r" };
const KEY = "test-signing-key";
const ORDER = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";
const opts = { sanitizeOps: false, sanitizeResources: false };
const key = () => crypto.randomUUID();

/** An order of 3,000 with one confirmed test payment of 2,000 (Zoho payment p1). */
function setup(overrides: Partial<AttemptRow> = {}) {
  const db = new FakeDb();
  db.admins.add(ADMIN);
  db.tables.zoho_payment_attempts.push({
    id: ATTEMPT, retailer_id: "r1", order_id: ORDER, cart_hash: `order:${ORDER}`, totals: { total: 2000 },
    status: "succeeded", amount: 2000, currency: "INR", reference_number: "QAT-TEST1",
    payments_session_id: "s1", session_expires_at: new Date(Date.now() - 3_600_000).toISOString(), payment_id: "p1",
    payment_method: "upi", failure_reason: null, verified_at: new Date().toISOString(), created_at: new Date().toISOString(),
    ...overrides,
  });
  return db;
}
const admin = (db: FakeDb) => db as unknown as Db;
const refunds = (db: FakeDb) => db.tables.zoho_payment_refunds as unknown as RefundRow[];
const refundable = (db: FakeDb) => refundBalance(2000, refunds(db));
/** What the retailer's order shows: 3,000 owed, less the payment, plus what was refunded of it. */
const order = async (db: FakeDb) =>
  paymentBalance(3000, await attachRefunds(admin(db), db.tables.zoho_payment_attempts as unknown as AttemptRow[]), new Date());

let nextRefund = 700;
/** Zoho's answer to a refund request, as its documentation shows it. */
const zohoSays = (status: string, extra: Record<string, unknown> = {}) =>
  (paymentId: string, body: Record<string, unknown>): FakeRefundAnswer => ({
    status: 201,
    body: { code: 0, message: "Refund initiated", refund: { refund_id: `rf${nextRefund++}`, payment_id: paymentId, amount: Number(body.amount).toFixed(2), status, failure_reason: "", ...extra } },
  });

async function ask(db: FakeDb, zohoRefunds: FakeZohoRefunds, input: { amount?: number; requestKey?: string; attemptId?: string } = {}) {
  const zoho = fakeZoho({}, zohoRefunds);
  try {
    const done = await requestRefund(admin(db), CFG, {
      attemptId: input.attemptId ?? ATTEMPT, amount: input.amount, reason: "requested_by_customer",
      requestKey: input.requestKey ?? key(), requestedBy: ADMIN,
    });
    return { ...done, posts: zoho.calls.filter((c) => c.startsWith("POST paymentssandbox")).length, calls: zoho.calls };
  } finally { zoho.restore(); }
}
/** The refusal of a refund request, with how often Zoho was asked for a refund. */
async function refused(db: FakeDb, input: { amount?: number; requestKey?: string; attemptId?: string }, zohoRefunds: FakeZohoRefunds = { create: zohoSays("succeeded") }) {
  const zoho = fakeZoho({}, zohoRefunds);
  try {
    const error = await assertRejects(() => requestRefund(admin(db), CFG, {
      attemptId: input.attemptId ?? ATTEMPT, amount: input.amount, reason: "requested_by_customer",
      requestKey: input.requestKey ?? key(), requestedBy: ADMIN,
    }), RefundRefusal);
    return { code: error.code, posts: zoho.calls.filter((c) => c.startsWith("POST paymentssandbox")).length };
  } finally { zoho.restore(); }
}

let nextEvent = 5000;
/** A notification as Zoho sends it, signed with the webhook's key. */
async function notify(db: FakeDb, type: string, refund: Record<string, unknown>, extra: { eventId?: string; live?: boolean; account?: string; key?: string; badSignature?: boolean } = {}) {
  const body = JSON.stringify({
    event_id_str: extra.eventId ?? String(nextEvent++), event_type: type, account_id: extra.account ?? CFG.accountId,
    live_mode: extra.live ?? false,
    event_object: { refund: { payment_id: "p1", status: type.split(".")[1], reason: "requested_by_customer", ...refund } },
  });
  const t = String(Date.now());
  const v = extra.badSignature ? "0".repeat(64) : await hmacSha256Hex(extra.key ?? KEY, `${t}.${body}`);
  const res = await handleWebhook(
    new Request("https://functions.invalid/zoho-payment-webhook", { method: "POST", body, headers: { "x-zoho-webhook-signature": `t=${t},v=${v}` } }),
    { admin: admin(db), signingKey: KEY, accountId: CFG.accountId },
  );
  return { status: res.status, body: await res.json() };
}

// ---- Rules ----------------------------------------------------------------------------

Deno.test("refund rules: what is refundable, what a payment still counts for, and its state", () => {
  assertEquals(refundBalance(2000, []), { refunded: 0, inProgress: 0, net: 2000, refundable: 2000, state: "none" });
  assertEquals(refundBalance(2000, [{ status: "succeeded", amount: 500 }, { status: "pending", amount: 300 }, { status: "failed", amount: 900 }, { status: "rejected", amount: 900 }]),
    { refunded: 500, inProgress: 300, net: 1500, refundable: 1200, state: "partial" });
  assertEquals(refundBalance(2000, [{ status: "succeeded", amount: 1200 }, { status: "succeeded", amount: 800 }]).state, "full");
  // A request Zoho has not answered keeps its amount: it may have been made.
  assertEquals(refundBalance(2000, [{ status: "requested", amount: 2000 }]).refundable, 0);

  assertEquals(resolveRefundAmount(1500).amount, 1500);
  assertEquals(resolveRefundAmount(1500, 1500).ok, true);
  assertEquals(resolveRefundAmount(1500, 1500.01).code, "refund_too_large");
  assertEquals(resolveRefundAmount(1500, 0).code, "invalid_amount");
  assertEquals(resolveRefundAmount(1500, -5).code, "invalid_amount");
  assertEquals(resolveRefundAmount(0, 10).code, "nothing_to_refund");
});

Deno.test("refund rules: Zoho's statuses, and a late report never takes a refund back", () => {
  assertEquals(["initiated", "pending", "succeeded", "failed", "canceled", "weird"].map(refundStatusFromZoho),
    ["pending", "pending", "succeeded", "failed", "failed", null]);
  assertEquals(decideRefundStatus("requested", "pending"), "pending");
  assertEquals(decideRefundStatus("pending", "succeeded"), "succeeded");
  assertEquals(decideRefundStatus("pending", "failed"), "failed");
  // Late or repeated reports.
  assertEquals(decideRefundStatus("succeeded", "failed"), "succeeded");
  assertEquals(decideRefundStatus("succeeded", "pending"), "succeeded");
  assertEquals(decideRefundStatus("failed", "pending"), "failed");
  assertEquals(decideRefundStatus("failed", "succeeded"), "succeeded");
  assertEquals(decideRefundStatus("pending", null), "pending");
});

Deno.test("refund rules: only a clear answer from Zoho decides a request", () => {
  const expected = { paymentId: "p1", amount: 500 };
  assertEquals(readRefundAnswer(201, { refund: { refund_id: "rf1", payment_id: "p1", amount: "500.00", status: "succeeded" } }, expected).status, "succeeded");
  assertEquals(readRefundAnswer(201, { refund: { refund_id: "rf1", payment_id: "p1", amount: "500.00", status: "initiated" } }, expected).status, "pending");
  assertEquals(readRefundAnswer(400, { message: "exceeds_payment_amount" }, expected).status, "rejected");
  assertEquals(readRefundAnswer(403, {}, expected).status, "rejected");
  // No answer, a time-out or a server error: the refund may exist.
  assertEquals([null, 408, 500, 502].map((s) => readRefundAnswer(s, {}, expected).status), ["requested", "requested", "requested", "requested"]);
  // An answer about another amount is never taken as this refund's success.
  assertEquals(readRefundAnswer(201, { refund: { refund_id: "rf1", payment_id: "p1", amount: "5000.00", status: "succeeded" } }, expected).status, "pending");
});

// ---- Requests -------------------------------------------------------------------------

Deno.test("full refund: Zoho confirms, the payment no longer counts and the order is unpaid again", opts, async () => {
  const db = setup();
  assertEquals([(await order(db)).paid, (await order(db)).remaining], [2000, 1000]);
  const done = await ask(db, { create: zohoSays("succeeded") });
  assertEquals([done.refund.status, Number(done.refund.amount), done.posts], ["succeeded", 2000, 1]);
  assertEquals([done.balance.refunded, done.balance.refundable, done.balance.state], [2000, 0, "full"]);
  assertEquals([(await order(db)).paid, (await order(db)).remaining], [0, 3000]);
  // The payment record itself is history and is not written.
  assertEquals(db.writes.some((w) => w.endsWith("zoho_payment_attempts")), false);
  assertEquals(db.tables.zoho_payment_attempts[0].status, "succeeded");
});

Deno.test("partial refund: only the refunded part stops counting", opts, async () => {
  const db = setup();
  const done = await ask(db, { create: zohoSays("succeeded") }, { amount: 500 });
  assertEquals([done.refund.status, done.balance.refunded, done.balance.refundable, done.balance.state], ["succeeded", 500, 1500, "partial"]);
  assertEquals([(await order(db)).paid, (await order(db)).remaining], [1500, 1500]);
});

Deno.test("several partial refunds: the remaining refundable amount follows each one, down to nothing", opts, async () => {
  const db = setup();
  const left: number[] = [];
  for (const amount of [500, 700, 800]) left.push((await ask(db, { create: zohoSays("succeeded") }, { amount })).balance.refundable);
  assertEquals(left, [1500, 800, 0]);
  assertEquals([refundable(db).refunded, refundable(db).state, refunds(db).length], [2000, "full", 3]);
  assertEquals((await order(db)).remaining, 3000);
  assertEquals(await refused(db, { amount: 1 }), { code: "nothing_to_refund", posts: 0 });
  assertEquals(refunds(db).length, 3);
});

Deno.test("a refund above what is left of the payment is refused before Zoho is asked", opts, async () => {
  const db = setup();
  assertEquals(await refused(db, { amount: 2000.01 }), { code: "refund_too_large", posts: 0 });
  await ask(db, { create: zohoSays("succeeded") }, { amount: 500 });
  assertEquals(await refused(db, { amount: 1500.01 }), { code: "refund_too_large", posts: 0 });
  assertEquals(await refused(db, { amount: 0 }), { code: "invalid_amount", posts: 0 });
  assertEquals((await ask(db, { create: zohoSays("succeeded") }, { amount: 1500 })).balance.refundable, 0);
  assertEquals(refunds(db).length, 2);
});

Deno.test("only a payment Zoho confirmed can be refunded", opts, async () => {
  for (const status of ["pending", "failed", "cancelled", "expired"]) {
    const db = setup({ status });
    assertEquals(await refused(db, { amount: 100 }), { code: "not_paid", posts: 0 });
    assertEquals(refunds(db).length, 0);
  }
  assertEquals((await refused(setup(), { amount: 100, attemptId: crypto.randomUUID() })).code, "not_found");
});

Deno.test("the same request sent twice makes one refund and asks Zoho once", opts, async () => {
  const db = setup();
  const requestKey = key();
  const first = await ask(db, { create: zohoSays("succeeded") }, { amount: 500, requestKey });
  const second = await ask(db, { create: zohoSays("succeeded") }, { amount: 500, requestKey });
  assertEquals([first.duplicate, first.posts, second.duplicate, second.posts], [false, 1, true, 0]);
  assertEquals([second.refund.id, refunds(db).length, refundable(db).refunded], [first.refund.id, 1, 500]);
});

Deno.test("a second refund while one is waiting for Zoho is refused", opts, async () => {
  const db = setup();
  const first = await ask(db, { create: zohoSays("initiated") }, { amount: 500 });
  assertEquals(first.refund.status, "pending");
  assertEquals(await refused(db, { amount: 500 }), { code: "refund_in_progress", posts: 0 });
  // Even past the screen's check, the database lets only one refund per payment wait.
  const direct = await admin(db).from("zoho_payment_refunds").insert({
    attempt_id: ATTEMPT, retailer_id: "r1", payment_id: "p1", reference_number: "QAR-X", request_key: key(), status: "requested", amount: 100, currency: "INR",
  });
  assertEquals(direct.error?.code, "23505");
  assertEquals(refunds(db).length, 1);
});

Deno.test("pending refund: the payment still counts in full until Zoho confirms, and the amount is reserved", opts, async () => {
  const db = setup();
  const done = await ask(db, { create: zohoSays("initiated") }, { amount: 800 });
  assertEquals([done.refund.status, done.balance.refunded, done.balance.inProgress, done.balance.refundable, done.balance.state], ["pending", 0, 800, 1200, "none"]);
  assertEquals([(await order(db)).paid, (await order(db)).remaining], [2000, 1000]);
  const res = await notify(db, "refund.succeeded", { refund_id: done.refund.zoho_refund_id, amount: "800.00" });
  assertEquals([res.status, res.body.outcome, refunds(db)[0].status, refunds(db)[0].confirmed_via], [200, "applied", "succeeded", "webhook"]);
  assertEquals([(await order(db)).paid, (await order(db)).remaining], [1200, 1800]);
});

Deno.test("failed refund: nothing is refunded and the amount can be refunded again", opts, async () => {
  const db = setup();
  const done = await ask(db, { create: zohoSays("failed", { failure_reason: "insufficient_funds" }) }, { amount: 800 });
  assertEquals([done.refund.status, done.refund.failure_reason], ["failed", "Zoho could not make this refund (insufficient funds)."]);
  assertEquals([done.balance.refunded, done.balance.refundable, (await order(db)).paid], [0, 2000, 2000]);

  // A refund Zoho accepted and reports as failed later.
  const second = await ask(db, { create: zohoSays("pending") }, { amount: 800 });
  const res = await notify(db, "refund.failed", { refund_id: second.refund.zoho_refund_id, amount: "800.00", failure_reason: "unknown" });
  assertEquals([res.body.outcome, refunds(db).find((r) => r.id === second.refund.id)?.status], ["applied", "failed"]);
  assertEquals([refundable(db).refundable, (await order(db)).paid, refunds(db).length], [2000, 2000, 2]);
});

Deno.test("rejected refund: Zoho refuses the request, nothing is refunded or reserved", opts, async () => {
  for (const status of [400, 403, 404, 429]) {
    const db = setup();
    const done = await ask(db, { create: () => ({ status, body: { code: 1, message: "The refund amount exceeds the payment amount." } }) }, { amount: 800 });
    assertEquals([done.refund.status, done.posts, done.balance.refundable], ["rejected", 1, 2000]);
    assertEquals(done.refund.failure_reason, "Zoho refused the refund request. Zoho says: The refund amount exceeds the payment amount.");
    assertEquals((await order(db)).paid, 2000);
  }
});

Deno.test("no answer from Zoho: the request stays open, keeps its amount and is never sent again", opts, async () => {
  for (const answer of ["no_answer" as const, { status: 502, body: {} }]) {
    const db = setup();
    const requestKey = key();
    const done = await ask(db, { create: () => answer }, { amount: 800, requestKey });
    assertEquals([done.refund.status, done.posts, done.balance.refundable, done.balance.refunded], ["requested", 1, 1200, 0]);
    // Asking again, with the same request or a new one, does not reach Zoho.
    assertEquals((await ask(db, { create: zohoSays("succeeded") }, { amount: 800, requestKey })).posts, 0);
    assertEquals(await refused(db, { amount: 800 }), { code: "refund_in_progress", posts: 0 });
    // Zoho's notification, which carries QuickApp's reference, settles it.
    const res = await notify(db, "refund.succeeded", {
      refund_id: "rf-late", amount: "800.00", meta_data: [{ key: "quickapp_refund", value: done.refund.reference_number }],
    });
    assertEquals([res.body.outcome, refunds(db).length, refunds(db)[0].status, refunds(db)[0].zoho_refund_id], ["applied", 1, "succeeded", "rf-late"]);
    assertEquals((await order(db)).paid, 1200);
  }
});

// ---- Notifications --------------------------------------------------------------------

Deno.test("a refund notification delivered twice, or reported twice, refunds once", opts, async () => {
  const db = setup();
  const done = await ask(db, { create: zohoSays("pending") }, { amount: 500 });
  const refund = { refund_id: done.refund.zoho_refund_id, amount: "500.00" };
  assertEquals((await notify(db, "refund.succeeded", refund, { eventId: "9001" })).body.outcome, "applied");
  // The same delivery again, and a second notification about the same refund.
  assertEquals((await notify(db, "refund.succeeded", refund, { eventId: "9001" })).body, { received: true, duplicate: true });
  assertEquals((await notify(db, "refund.succeeded", refund, { eventId: "9002" })).body.outcome, "refund_unchanged");
  assertEquals([refunds(db).length, refundable(db).refunded, (await order(db)).paid], [1, 500, 1500]);
  assertEquals(db.tables.zoho_payment_events.map((e) => [e.event_id, e.outcome, e.refund_id]),
    [["9001", "applied", refund.refund_id], ["9002", "refund_unchanged", refund.refund_id]]);
});

Deno.test("late notifications: a failure after a success, or a success after the answer, changes nothing wrongly", opts, async () => {
  const db = setup();
  const done = await ask(db, { create: zohoSays("succeeded") }, { amount: 500 });
  const refund = { refund_id: done.refund.zoho_refund_id, amount: "500.00" };
  assertEquals((await notify(db, "refund.failed", refund)).body.outcome, "refund_unchanged");
  assertEquals((await notify(db, "refund.succeeded", refund)).body.outcome, "refund_unchanged");
  assertEquals([refunds(db)[0].status, refundable(db).refunded], ["succeeded", 500]);

  // Zoho first reported a failure; its later success is taken, because the money has moved.
  const failed = await ask(db, { create: zohoSays("failed") }, { amount: 700 });
  assertEquals((await notify(db, "refund.succeeded", { refund_id: failed.refund.zoho_refund_id, amount: "700.00" })).body.outcome, "applied");
  assertEquals([refundable(db).refunded, (await order(db)).paid], [1200, 800]);
});

Deno.test("a late success that no longer fits in the payment is stored, not counted", opts, async () => {
  const db = setup();
  const failed = await ask(db, { create: zohoSays("failed") }, { amount: 1500 });
  await ask(db, { create: zohoSays("succeeded") }, { amount: 1000 });
  const res = await notify(db, "refund.succeeded", { refund_id: failed.refund.zoho_refund_id, amount: "1500.00" });
  assertEquals([res.status, res.body.outcome], [200, "refund_not_counted"]);
  assertEquals([refundable(db).refunded, refunds(db).find((r) => r.id === failed.refund.id)?.status], [1000, "failed"]);
  assertEquals(db.tables.zoho_payment_events.at(-1)?.outcome, "refund_not_counted");
});

Deno.test("a refund notification with an invalid signature is refused and stores nothing", opts, async () => {
  const db = setup();
  const done = await ask(db, { create: zohoSays("pending") }, { amount: 500 });
  const refund = { refund_id: done.refund.zoho_refund_id, amount: "500.00" };
  for (const extra of [{ badSignature: true }, { key: "another-key" }]) {
    const res = await notify(db, "refund.succeeded", refund, extra);
    assertEquals([res.status, res.body.error], [401, "Invalid signature"]);
  }
  assertEquals([db.tables.zoho_payment_events.length, refunds(db)[0].status, (await order(db)).paid], [0, "pending", 2000]);
});

Deno.test("a refund notification that is live, from another account or about an unknown payment is stored and ignored", opts, async () => {
  const db = setup();
  const refund = { refund_id: "rf-x", amount: "500.00" };
  assertEquals((await notify(db, "refund.succeeded", refund, { live: true })).body.outcome, "ignored_live_mode");
  assertEquals((await notify(db, "refund.succeeded", refund, { account: "999" })).body.outcome, "ignored_other_account");
  assertEquals((await notify(db, "refund.succeeded", { ...refund, payment_id: "p-unknown" })).body.outcome, "ignored_unknown_payment");
  assertEquals((await notify(db, "refund.succeeded", { amount: "500.00" })).body.outcome, "ignored_no_refund");
  assertEquals([refunds(db).length, (await order(db)).paid, db.tables.zoho_payment_events.length], [0, 2000, 4]);

  const unpaid = setup({ status: "failed" });
  assertEquals((await notify(unpaid, "refund.succeeded", refund)).body.outcome, "ignored_payment_not_counted");
  assertEquals(refunds(unpaid).length, 0);
});

Deno.test("a refund made in Zoho itself is added to the history and stops counting as paid", opts, async () => {
  const db = setup();
  const res = await notify(db, "refund.succeeded", { refund_id: "rf-dash", amount: "600.00", description: "Made in Zoho" });
  assertEquals(res.body.outcome, "applied_from_zoho");
  assertEquals([refunds(db)[0].source, refunds(db)[0].status, refunds(db)[0].zoho_refund_id, refundable(db).refundable], ["zoho", "succeeded", "rf-dash", 1400]);
  assertEquals([(await order(db)).paid, (await order(db)).remaining], [1400, 1600]);
  // More than the payment can never be counted as refunded.
  assertEquals((await notify(db, "refund.succeeded", { refund_id: "rf-dash2", amount: "1500.00" })).body.outcome, "refund_not_counted");
  assertEquals([refunds(db).length, refundable(db).refunded], [1, 600]);
});

// ---- Asking Zoho again, and who may ask -------------------------------------------------

Deno.test("checking a pending refund takes Zoho's record; an unanswered request has nothing to ask", opts, async () => {
  const db = setup();
  const done = await ask(db, { create: zohoSays("pending") }, { amount: 500 });
  const id = done.refund.zoho_refund_id!;
  let zoho = fakeZoho({}, { known: { [id]: { refund_id: id, payment_id: "p1", amount: "500.00", status: "succeeded" } } });
  try {
    const checked = await checkRefund(admin(db), CFG, done.refund.id);
    assertEquals([checked.asked, checked.refund.status, checked.refund.confirmed_via], [true, "succeeded", "api"]);
    assertEquals(zoho.calls.filter((c) => c.startsWith("POST paymentssandbox")).length, 0);
  } finally { zoho.restore(); }

  const silent = setup();
  const open = await ask(silent, { create: () => "no_answer" }, { amount: 500 });
  zoho = fakeZoho({});
  try {
    const checked = await checkRefund(admin(silent), CFG, open.refund.id);
    assertEquals([checked.asked, checked.refund.status, zoho.calls.length], [false, "requested", 0]);
  } finally { zoho.restore(); }
});

Deno.test("only a signed-in system administrator can ask for a refund", opts, async () => {
  const db = setup();
  const zoho = fakeZoho({}, { create: zohoSays("succeeded") });
  const call = async (token: string | null, body: unknown, config: ZohoConfig | null = CFG) => {
    const res = await handleRefund(
      new Request("https://functions.invalid/zoho-payment-refund", {
        method: "POST", body: JSON.stringify(body), headers: token ? { Authorization: `Bearer ${token}` } : {},
      }),
      {
        admin: admin(db), config,
        userIdOf: (t) => Promise.resolve(t === "admin-token" ? ADMIN : t === "rep-token" ? "someone-else" : null),
        mayHandle: (userId, _table, id) => Promise.resolve(userId === ADMIN && id === ATTEMPT),
      },
    );
    return { status: res.status, body: await res.json() };
  };
  const body = { action: "request", attempt_id: ATTEMPT, amount: 500, request_key: key() };
  try {
    assertEquals([(await call(null, body)).status, (await call("unknown", body)).status, (await call("rep-token", body)).body.code], [401, 401, "not_allowed"]);
    assertEquals([refunds(db).length, zoho.calls.length], [0, 0]);
    // A payment or refund of another organization is as good as not there.
    for (const other of [{ ...body, attempt_id: key() }, { action: "check", refund_id: key() }]) {
      assertEquals((await call("admin-token", other)).status, 404);
    }
    assertEquals([refunds(db).length, zoho.calls.length], [0, 0]);
    assertEquals((await call("admin-token", { ...body, amount: -1 })).status, 400);
    assertEquals((await call("admin-token", { ...body, request_key: "not-a-key" })).status, 400);
    assertEquals((await call("admin-token", body, null)).body.code, "not_configured");
    assertEquals(refunds(db).length, 0);

    const ok = await call("admin-token", body);
    assertEquals([ok.status, ok.body.refund.status, ok.body.refund.amount, ok.body.refunded, ok.body.refundable, ok.body.refund_state],
      [200, "succeeded", "500.00", "500.00", "1500.00", "partial"]);
    assertEquals(refunds(db)[0].requested_by, ADMIN);
    const again = await call("admin-token", body);
    assertEquals([again.body.duplicate, refunds(db).length], [true, 1]);
    assertEquals((await call("admin-token", { ...body, request_key: key(), amount: 1500.01 })).body.code, "refund_too_large");
  } finally { zoho.restore(); }
});

Deno.test("a refund request goes to Zoho's Sandbox only, with the amount and QuickApp's reference", opts, async () => {
  const db = setup();
  let sent: Record<string, unknown> = {};
  const done = await ask(db, { create: (paymentId, body) => { sent = { paymentId, ...body }; return zohoSays("succeeded")(paymentId, body); } }, { amount: 500 });
  // Zoho's sign-in (kept between requests) and the Sandbox, nothing else.
  assertEquals(done.calls.filter((c) => c !== "POST accounts.zoho.in/oauth/v2/token"), ["POST paymentssandbox.zoho.in/api/v1/payments/p1/refunds"]);
  assertEquals([sent.paymentId, sent.amount, sent.type, sent.reason], ["p1", 500, "initiated_by_merchant", "requested_by_customer"]);
  assertEquals(sent.meta_data, [{ key: "quickapp_refund", value: done.refund.reference_number }]);
});

Deno.test("the refund history is kept: no refund is deleted or changed in amount, and a confirmed one stays confirmed", opts, async () => {
  const db = setup();
  const done = await ask(db, { create: zohoSays("succeeded") }, { amount: 500 });
  const table = () => admin(db).from("zoho_payment_refunds");
  assertEquals((await table().delete().eq("id", done.refund.id)).error?.message, "ZOHO_REFUND_HISTORY_KEPT");
  assertEquals((await table().update({ amount: 5 }).eq("id", done.refund.id)).error?.message, "ZOHO_REFUND_FIXED");
  assertEquals((await table().update({ status: "failed" }).eq("id", done.refund.id)).error?.message, "ZOHO_REFUND_FINAL");
  assertEquals([refunds(db).length, Number(refunds(db)[0].amount), refunds(db)[0].status], [1, 500, "succeeded"]);
});
