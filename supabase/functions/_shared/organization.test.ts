import { hasPerson, hasRole, joinOrganization, organizationOf, type Organization, usernameIsFree } from "./organization.ts";

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

type Tables = Record<string, Record<string, unknown>[]>;

/** Just enough of the Supabase client: rows in memory, and tables without a company_id column. */
function database(tables: Tables, without: string[] = [], failWith?: { code: string; message: string }) {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      let change: Record<string, unknown> | null = null;
      let usesCompany = false;
      const answer = () => {
        if (failWith) return { data: null, error: failWith };
        if (usesCompany && without.includes(table)) {
          return { data: null, error: { code: "42703", message: `column ${table}.company_id does not exist` } };
        }
        if (change) rows.forEach((row) => Object.assign(row, change));
        return { data: rows, error: null };
      };
      const query = {
        select(columns: string) {
          usesCompany ||= columns.includes("company_id");
          return query;
        },
        update(values: Record<string, unknown>) {
          change = values;
          return query;
        },
        eq(column: string, value: unknown) {
          usesCompany ||= column === "company_id";
          rows = rows.filter((row) => row[column] === value);
          return query;
        },
        is: (column: string, value: null) => query.eq(column, value),
        limit: () => query,
        maybeSingle: () => {
          const { data, error } = answer();
          return Promise.resolve({ data: data?.[0] ?? null, error });
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        then: (done: any, failed: any) => Promise.resolve(answer()).then(done, failed),
      };
      return query;
    },
  };
}

const people = () => ({
  profiles: [
    { id: "ravi", username: "ravi", company_id: "one" },
    { id: "bina", username: "bina", company_id: "two" },
    { id: "new", username: "info", company_id: null },
  ],
  security_profiles: [{ id: "role-one", company_id: "one" }, { id: "role-two", company_id: "two" }],
});
const one: Organization = { separated: true, id: "one" };

Deno.test("the organization comes from the person's own profile", async () => {
  const db = database(people());
  equal(await organizationOf(db, "ravi"), one);
  equal(await organizationOf(db, "new"), null);
  equal(await organizationOf(db, "nobody"), null);
});

Deno.test("people and roles count only in their own organization", async () => {
  const db = database(people());
  equal(await hasPerson(db, one, "ravi"), true);
  for (const id of ["bina", "new", "nobody"]) equal(await hasPerson(db, one, id), false);
  equal(await hasRole(db, one, "role-one"), true);
  for (const id of ["role-two", "nothing"]) equal(await hasRole(db, one, id), false);
});

Deno.test("roles are shared until they have the column", async () => {
  equal(await hasRole(database(people(), ["security_profiles"]), one, "role-two"), true);
});

Deno.test("a database without organizations is not limited", async () => {
  const db = database(people(), ["profiles", "security_profiles"]);
  const org = await organizationOf(db, "ravi") as Organization;
  equal(org, { separated: false });
  equal(await hasPerson(db, org, "bina"), true);
  equal(await hasRole(db, org, "role-two"), true);
  equal(await joinOrganization(db, org, "new"), true);
  equal(await usernameIsFree(db, org, "Bina@example.invalid"), false);
});

Deno.test("any other error stops instead of guessing", async () => {
  const db = database(people(), [], { code: "57014", message: "timeout" });
  for (const check of [() => organizationOf(db, "ravi"), () => hasPerson(db, one, "ravi"), () => hasRole(db, one, "role-one")]) {
    let stopped = false;
    await check().catch(() => (stopped = true));
    equal(stopped, true);
  }
  equal(await organizationOf(database(people(), [], { code: "22P02", message: "not an id" }), "x"), null);
});

Deno.test("a new account joins once and is never taken from another organization", async () => {
  const tables = people();
  const db = database(tables);
  equal(await joinOrganization(db, one, "new"), true);
  equal(tables.profiles[2].company_id, "one");
  equal(await joinOrganization(db, one, "new"), true);
  equal(await joinOrganization(db, one, "bina"), false);
  equal(await joinOrganization(db, one, "nobody"), false);
  equal(tables.profiles[1].company_id, "two");
});

Deno.test("a username counts per organization", async () => {
  const db = database(people());
  equal(await usernameIsFree(db, one, "Ravi@example.invalid"), false);
  equal(await usernameIsFree(db, one, "bina@example.invalid"), true);
});
