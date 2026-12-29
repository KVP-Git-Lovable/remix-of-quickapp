import {
  databaseForCaller, databaseForRow, databaseWhere, type DbOptions, forEachOrganization, organizationHeader, ownsOutsideAccounts, workingOrganization,
} from "./organizationDb.ts";
import { readState, signState } from "./signedState.ts";

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

const A = "aaaaaaaa-0000-0000-0000-000000000000";
const B = "bbbbbbbb-0000-0000-0000-000000000000";
Object.defineProperty(Deno.env, "get", {
  value: (name: string) => ({ SUPABASE_SERVICE_ROLE_KEY: "server-key", SUPABASE_ANON_KEY: "public-key" } as Record<string, string>)[name],
});

/** Stands for a database with these organizations. Null: a database without organizations. */
function practice(companies: string[] | null) {
  const people: Record<string, string | null> = { "anna": A, "bela": B, "nobody": null };
  const make = (options?: DbOptions) => {
    const org = options?.global?.headers["x-organization"] ?? null;
    return {
      org,
      auth: { getUser: (token: string) => Promise.resolve({ data: { user: token in people ? { id: token } : null } }) },
      from: (table: string) => {
        let id = "";
        const noColumn = { data: null, error: { code: "42703", message: "no such column" } };
        const query = {
          select: () => query,
          limit: () => Promise.resolve(companies ? { data: [], error: null } : noColumn),
          order: () => Promise.resolve({ data: (companies ?? []).map((c) => ({ id: c })), error: null }),
          eq: (_: string, value: string) => { id = value; return query; },
          maybeSingle: () => Promise.resolve(companies ? { data: table === "profiles" && id in people ? { company_id: people[id] } : null, error: null } : noColumn),
        };
        return query;
      },
    };
  };
  return make;
}
const request = (token?: string, headers: Record<string, string> = {}) =>
  new Request("http://x/", { method: "POST", body: "{}", headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } });
const orgOf = (db: unknown) => (db instanceof Response ? db.status : (db as { org: string | null }).org);

Deno.test("a signed-in person works in their own organization, whatever the request says", async () => {
  const make = practice([A, B]);
  equal(orgOf(await databaseForCaller(request("bela"), make)), B);
  equal(orgOf(await databaseForCaller(request("bela", { "x-organization": A }), make)), B);
  equal(orgOf(await databaseForCaller(request("nobody"), make)), 403);
});

Deno.test("a request without a person is refused when there are several organizations", async () => {
  for (const token of [undefined, "public-key", "not a login", "server-key"]) {
    equal(orgOf(await databaseForCaller(request(token), practice([A, B]))), 403);
    equal(orgOf(await databaseForCaller(request(token), practice([A]))), A);
    equal(orgOf(await databaseForCaller(request(token), practice(null))), null);
  }
  equal(orgOf(await databaseForCaller(request("public-key", { "x-organization": A }), practice([A, B]))), 403);
});

Deno.test("another function names the organization with the server key", async () => {
  const make = practice([A, B]);
  equal(orgOf(await databaseForCaller(request("server-key", { "x-organization": B }), make)), B);
  equal(orgOf(await databaseForCaller(request("server-key", { "x-organization": "x' or 1=1" }), make)), 403);
  const db = await databaseForCaller(request("bela"), make);
  equal(organizationHeader(db), { "x-organization": B });
  equal(organizationHeader({}), {});
  equal(workingOrganization(db), { separated: true, id: B });
});

Deno.test("the organization of a record", async () => {
  equal(orgOf(await databaseForRow(practice([A, B]), "profiles", "bela")), B);
  equal(await databaseForRow(practice([A, B]), "profiles", "somebody else"), null);
  equal(orgOf(await databaseForRow(practice(null), "profiles", "bela")), null);
});

Deno.test("found in more than one organization is not found", async () => {
  const make = practice([A, B]);
  equal((await databaseWhere(make, (db) => Promise.resolve(db.org === B ? "shop" : null)))?.db.org, B);
  equal(await databaseWhere(make, () => Promise.resolve("shop")), null);
  equal(await databaseWhere(make, () => Promise.resolve(null)), null);
  equal((await databaseWhere(practice(null), () => Promise.resolve("shop")))?.found, "shop");
});

Deno.test("a timer works for each organization, a person only for their own", async () => {
  const work = async (db: { org: string | null }, req: Request) => {
    await req.json();
    return Response.json({ org: db.org });
  };
  const run = async (token: string, companies: string[] | null) => await (await forEachOrganization(request(token), practice(companies), {}, work)).json();
  equal(await run("public-key", [A, B]), { organizations: [{ org: A }, { org: B }] });
  equal(await run("anna", [A, B]), { org: A });
  equal(await run("public-key", [A]), { org: A });
  equal(await run("public-key", null), { org: null });
  const read = request("public-key");
  await read.json();
  equal(await (await forEachOrganization(read, practice([A, B]), {}, (db) => Promise.resolve(Response.json(db.org)))).json(), { organizations: [A, B] });
  const res = await forEachOrganization(request("public-key"), practice([A, B]), {}, (db) => db.org === A ? Promise.reject(new Error("no")) : Promise.resolve(Response.json("ok")));
  equal([res.status, await res.json()], [500, { organizations: [{ error: "no" }, "ok"] }]);
});

Deno.test("accounts of the project belong to the first organization", async () => {
  for (const [person, companies, expected] of [["anna", [A, B], true], ["bela", [A, B], false], ["bela", null, true]] as const) {
    const make = practice(companies ? [...companies] : null);
    const db = await databaseForCaller(request(person), make);
    equal(await ownsOutsideAccounts(make, db as ReturnType<typeof make>), expected);
  }
});

Deno.test("a signed state cannot be changed and does not last", async () => {
  const state = await signState("anna", "secret", 1000);
  equal(await readState(state, "secret", 2000), "anna");
  equal(await readState(state.replace("anna", "bela"), "secret", 2000), null);
  equal(await readState(state, "other", 2000), null);
  equal(await readState(state, "secret", 1000 + 2 * 60 * 60 * 1000), null);
  equal(await readState(btoa(JSON.stringify({ uid: "anna" })), "secret", 2000), null);
});
