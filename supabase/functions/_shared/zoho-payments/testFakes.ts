// Stand-ins for the tests of the Zoho Payments functions: a database kept in
// memory and a Zoho that answers from a script. Nothing here reaches a
// network or a real database. Not imported by any function.
type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null };

const OPEN = ["created", "pending"];

/** The two payment tables, with the unique rules of the real ones. */
export class FakeDb {
  tables: Record<string, Row[]> = { zoho_payment_attempts: [], zoho_payment_events: [] };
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
    if (this.#op === "insert") {
      touched = [{ id: crypto.randomUUID(), ...this.#payload }];
      next = [...all, ...touched];
    } else if (this.#op === "update") {
      next = all.map((r) => {
        if (!hit(r)) return r;
        const changed = { ...r, ...this.#payload };
        touched.push(changed);
        return changed;
      });
    } else {
      next = all.filter((r) => !hit(r));
    }
    const broken = this.db.violation(this.table, next);
    if (broken) return { data: null, error: { code: "23505", message: `duplicate key value violates unique constraint (${broken})` } };
    this.db.tables[this.table] = next;
    return { data: this.#returning ? touched.map((r) => ({ ...r })) : null, error: null };
  }
}

export interface FakeTry { payment_id: string; status: string; amount?: number | string; currency?: string; live_mode?: boolean }
export interface FakeSession { status?: string; payments: FakeTry[]; live_mode?: boolean }

/**
 * Replaces fetch by a Zoho that knows the given payment sessions. Only the
 * token address and reads of Zoho's Sandbox are answered: any other address,
 * and any request that would create or change something at Zoho (a payment,
 * a refund), fails the test.
 */
export function fakeZoho(sessions: Record<string, FakeSession>) {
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
    if (method !== "GET") throw new Error(`Something would be created or changed at Zoho: ${method} ${url.pathname}`);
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
