import { canMakeLogin } from "./distributorLogin.ts";
import type { Organization } from "./organization.ts";

const ORG: Organization = { separated: true, id: "org-1" };

/** Logins by email, and the usernames in the organization. */
function database(logins: string[], usernames: string[]) {
  const asked: string[] = [];
  return {
    asked,
    rpc: (_name: string, args: { lookup_email: string }) => {
      asked.push(args.lookup_email);
      return Promise.resolve({ data: logins.includes(args.lookup_email) ? "login-id" : null, error: null });
    },
    from: () => {
      let wanted: unknown;
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          if (column === "username") wanted = value;
          return query;
        },
        limit: () => Promise.resolve({ data: usernames.filter((u) => u === wanted).map((id) => ({ id })), error: null }),
      };
      return query;
    },
  };
}

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

Deno.test("a login can be made when its name is free in the organization", async () => {
  equal(await canMakeLogin(database([], ["other"]), ORG, "Shop@one.invalid"), true);
  equal(await canMakeLogin(database([], ["shop"]), ORG, "Shop@one.invalid"), false);
});

Deno.test("an email that has a login is left to the login service", async () => {
  equal(await canMakeLogin(database(["shop@one.invalid"], ["shop"]), ORG, " Shop@one.invalid"), true);
});

Deno.test("without organizations nothing is looked up", async () => {
  const db = database([], ["shop"]);
  equal(await canMakeLogin(db, { separated: false }, "shop@one.invalid"), true);
  equal(db.asked, []);
});
