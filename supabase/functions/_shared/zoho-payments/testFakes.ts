// Stand-ins for the tests of the Zoho Payments functions: a database kept in
// memory and a Zoho that answers from a script. Nothing here reaches a
// network or a real database. Not imported by any function.
type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null };

const OPEN = ["created", "pending"];

const HOLDS = ["requested", "pending", "succeeded"];

/**
 * The payment tables, with the unique rules of the real ones and, for
 * refunds, the rules of the database trigger zoho_payment_refund_guard.
 */
export class FakeDb {
  tables: Record<string, Row[]> = { zoho_payment_attempts: [], zoho_payment_events: [], zoho_payment_refunds: [] };
  /** The people is_system_admin answers yes for. */
  admins = new Set<string>();

  rpc(name: string, args: Row): Promise<Result> {
    if (name !== "is_system_admin") throw new Error(`A database function outside the payment tests was called: ${name}`);
    return Promise.resolve({ data: this.admins.has(String(args._user_id)), error: null });
  }

  /** What zoho_payment_refund_guard would refuse, if anything. */
  refundGuard(op: string, before: Row | null, after: Row | null, others: Row[]): string | null {
    if (op === "delete") return "ZOHO_REFUND_HISTORY_KEPT";
    const n = after!;
    if (before) {
      if (["attempt_id", "amount", "payment_id", "request_key", "reference_number"].some((k) => before[k] !== n[k])) return "ZOHO_REFUND_FIXED";
      if (before.zoho_refund_id && before.zoho_refund_id !== n.zoho_refund_id) return "ZOHO_REFUND_FIXED";
      if (before.status === "succeeded" && n.status !== "succeeded") return "ZOHO_REFUND_FINAL";
    }
    if (!HOLDS.includes(String(n.status))) return null;
    if (before && HOLDS.includes(String(before.status))) return null;
    const paid = this.tables.zoho_payment_attempts.find((a) => a.id === n.attempt_id);
    if (!paid || paid.status !== "succeeded") return "ZOHO_REFUND_NOT_PAID";
    if (String(paid.payment_id) !== String(n.payment_id)) return "ZOHO_REFUND_WRONG_PAYMENT";
    const held = others.filter((r) => r.attempt_id === n.attempt_id && r.id !== n.id && HOLDS.includes(String(r.status)))
      .reduce((sum, r) => sum + Number(r.amount), 0);
    return held + Number(n.amount) > Number(paid.amount) + 0.005 ? "ZOHO_REFUND_EXCEEDS" : null;
  }
  /** Every write, in order: "update zoho_payment_attempts" and so on. */
  writes: string[] = [];

  from(table: string): FakeQuery {
    if (!this.tables[table]) throw new Error(`A table outside the payment tables was used: ${table}`);
    return new FakeQuery(this, table);
  }

  /** The unique rule a set of rows would break, if any. */
  violation(table: string, rows: Row[]): string | null {
    const twice = (key: (r: Row) => unknown) => {
      const seen = new Set<unknown>();
      for (const r of rows) {
        const k = key(r);
        if (k === null || k === undefined) continue;
        if (seen.has(k)) return true;
        seen.add(k);
      }
      return false;
    };
    if (table === "zoho_payment_events") return twice((r) => r.event_id) ? "event_id" : null;
    if (table === "zoho_payment_refunds") {
      if (twice((r) => r.request_key)) return "request_key";
      if (twice((r) => r.reference_number)) return "reference_number";
      if (twice((r) => r.zoho_refund_id)) return "zoho_refund_id";
      // zoho_payment_refunds_one_open_per_payment_idx
      return twice((r) => (["requested", "pending"].includes(String(r.status)) ? r.attempt_id : null)) ? "one_open_per_payment" : null;
    }
    if (twice((r) => r.payments_session_id)) return "payments_session_id";
    if (twice((r) => r.payment_id)) return "payment_id";
    // zoho_payment_attempts_one_open_per_order_idx
    if (twice((r) => (r.order_id && OPEN.includes(String(r.status)) ? r.order_id : null))) return "one_open_per_order";
    return null;
  }
}

class FakeQuery implements PromiseLike<Result> {
  #op: "select" | "insert" | "update" | "delete" = "select";
  #filters: ((r: Row) => boolean)[] = [];
  #payload: Row = {};
  #returning = false;
  constructor(private db: FakeDb, private table: string) {}

  select(_columns?: string) { if (this.#op !== "select") this.#returning = true; return this; }
  insert(row: Row) { this.#op = "insert"; this.#payload = row; return this; }
  update(values: Row) { this.#op = "update"; this.#payload = values; return this; }
  delete() { this.#op = "delete"; return this; }
  eq(c: string, v: unknown) { this.#filters.push((r) => r[c] === v); return this; }
  neq(c: string, v: unknown) { this.#filters.push((r) => r[c] !== v); return this; }
  is(c: string, v: unknown) { this.#filters.push((r) => (r[c] ?? null) === v); return this; }
  in(c: string, v: unknown[]) { this.#filters.push((r) => v.includes(r[c])); return this; }
  gte(c: string, v: string) { this.#filters.push((r) => String(r[c]) >= v); return this; }
  order() { return this; }
  limit() { return this; }
  maybeSingle(): Promise<Result> { return Promise.resolve(this.#one(false)); }
  single(): Promise<Result> { return Promise.resolve(this.#one(true)); }
  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, no?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return Promise.resolve(this.#run()).then(ok, no);
  }

  #one(required: boolean): Result {
    const r = this.#run();
    if (r.error) return r;
    const rows = (r.data ?? []) as Row[];
    if (rows.length > 1 || (required && rows.length === 0)) return { data: null, error: { message: "not exactly one row" } };
    return { data: rows[0] ?? null, error: null };
  }

  #run(): Result {
    const all = this.db.tables[this.table];
    const hit = (r: Row) => this.#filters.every((f) => f(r));
    if (this.#op === "select") return { data: all.filter(hit).map((r) => ({ ...r })), error: null };
    this.db.writes.push(`${this.#op} ${this.table}`);
    let next: Row[];
    let touched: Row[] = [];
    const pairs: [Row | null, Row | null][] = [];
    if (this.#op === "insert") {
      touched = [{ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...this.#payload }];
      next = [...all, ...touched];
      pairs.push([null, touched[0]]);
    } else if (this.#op === "update") {
      next = all.map((r) => {
        if (!hit(r)) return r;
        const changed = { ...r, ...this.#payload };
        touched.push(changed);
        pairs.push([r, changed]);
        return changed;
      });
    } else {
      next = all.filter((r) => !hit(r));
      for (const r of all.filter(hit)) pairs.push([r, null]);
    }
    if (this.table === "zoho_payment_refunds") {
      for (const [before, after] of pairs) {
        const refused = this.db.refundGuard(this.#op, before, after, next);
        if (refused) return { data: null, error: { code: "P0001", message: refused } };
      }
    }
    const broken = this.db.violation(this.table, next);
    if (broken) return { data: null, error: { code: "23505", message: `duplicate key value violates unique constraint (${broken})` } };
    this.db.tables[this.table] = next;
    return { data: this.#returning ? touched.map((r) => ({ ...r })) : null, error: null };
  }
}

/** Zoho's answer to a refund request in a test: an HTTP status with a body, or "no answer". */
export type FakeRefundAnswer = { status: number; body: unknown } | "no_answer";
export interface FakeZohoRefunds {
  /** Called for POST /payments/{id}/refunds. Without it, a refund request fails the test. */
  create?: (paymentId: string, body: Record<string, unknown>) => FakeRefundAnswer;
  /** Zoho's records for GET /refunds/{id}. */
  known?: Record<string, Record<string, unknown>>;
}

export interface FakeTry { payment_id: string; status: string; amount?: number | string; currency?: string; live_mode?: boolean }
export interface FakeSession { status?: string; payments: FakeTry[]; live_mode?: boolean }

/**
 * Replaces fetch by a Zoho that knows the given payment sessions. Only the
 * token address and reads of Zoho's Sandbox are answered: any other address,
 * and any request that would create or change something at Zoho, fails the
 * test. The one exception is a refund request when the test scripts Zoho's
 * answer to it (`refunds.create`); it still never leaves this computer.
 */
export function fakeZoho(sessions: Record<string, FakeSession>, refunds: FakeZohoRefunds = {}) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url.host}${url.pathname}`);
    const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
    if (url.host === "accounts.zoho.in" && url.pathname === "/oauth/v2/token") {
      return reply({ access_token: "test-token", expires_in: 3600 });
    }
    if (url.host !== "paymentssandbox.zoho.in") throw new Error(`A call left Zoho's Sandbox: ${url.host}`);
    const refundRequest = url.pathname.match(/^\/api\/v1\/payments\/([^/]+)\/refunds$/);
    if (method === "POST" && refundRequest && refunds.create) {
      const said = refunds.create(decodeURIComponent(refundRequest[1]), JSON.parse(String(init?.body ?? "{}")));
      if (said === "no_answer") return Promise.reject(new TypeError("network error (test)"));
      return reply(said.body, said.status);
    }
    if (method !== "GET") throw new Error(`Something would be created or changed at Zoho: ${method} ${url.pathname}`);
    const refundRead = url.pathname.match(/^\/api\/v1\/refunds\/([^/]+)$/);
    if (refundRead) {
      const r = refunds.known?.[decodeURIComponent(refundRead[1])];
      return r ? reply({ code: 0, refund: r }) : reply({ message: "not found" }, 404);
    }
    const session = url.pathname.match(/^\/api\/v1\/paymentsessions\/([^/]+)$/);
    if (session) {
      const s = sessions[decodeURIComponent(session[1])];
      if (!s) return reply({ message: "not found" }, 404);
      return reply({
        payments_session: {
          payments_session_id: decodeURIComponent(session[1]), status: s.status ?? "created",
          payments: s.payments.map((p) => ({ payment_id: p.payment_id, status: p.status })),
          ...(s.live_mode === undefined ? {} : { live_mode: s.live_mode }),
        },
      });
    }
    const payment = url.pathname.match(/^\/api\/v1\/payments\/([^/]+)$/);
    if (payment) {
      for (const [sessionId, s] of Object.entries(sessions)) {
        const p = s.payments.find((x) => x.payment_id === decodeURIComponent(payment[1]));
        if (p) return reply({ payment: { ...p, currency: p.currency ?? "INR", payments_session_id: sessionId } });
      }
      return reply({ message: "not found" }, 404);
    }
    throw new Error(`An unexpected Zoho address was called: ${url.pathname}`);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}
