// A database client that works for one organization.
//
// The service role key skips the row level security of the database. A client
// made here says for which organization it works (header x-organization), and
// the database then applies its organization rules to every query and every
// database function it runs. Files are not covered: check to whom a file
// belongs before reading, signing or removing it.
//
// A database without organizations ignores the header, and nothing is limited.
// So these functions can be deployed before or after the database change.
//
// Usage, where a signed-in person calls the function:
//
//   const make = (o?: DbOptions) => createClient(url, serviceKey, o);
//   const db = await databaseForCaller(req, make, corsHeaders);
//   if (db instanceof Response) return db;
//
// Without a signed-in person, take the organization from the record the
// request is about (databaseForRow), or work through all of them in turn
// (everyOrganization).

import { organizationOf, organizationOfRow, OUTSIDE_ORGANIZATION, type Organization } from "./organization.ts";

export type DbOptions = { global?: { headers: Record<string, string> } };

/** Makes a service role client. The options must reach createClient. */
export type MakeDb<T> = (options?: DbOptions) => T;

// The parts of a client used here. The functions import different versions of the library.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any;

/** A client whose version of the library does not matter. */
export type Db = Client;

const HEADER = "x-organization";
const AN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_SUCH_COLUMN = "42703";

const organizationOfClient = new WeakMap<object, Organization>();

/** Header for calling another function with the service role key, on behalf of the organization of this client. */
export function organizationHeader(client: object): Record<string, string> {
  const org = organizationOfClient.get(client);
  return org?.separated ? { [HEADER]: org.id } : {};
}

/** The organization this client works for. Not separated when it was not made here. */
export const workingOrganization = (client: object): Organization => organizationOfClient.get(client) ?? { separated: false };

/** A client that works for this organization only. */
export function databaseFor<T>(make: MakeDb<T>, org: Organization): T {
  const client = org.separated ? make({ global: { headers: { [HEADER]: org.id } } }) : make();
  organizationOfClient.set(client as object, org);
  return client;
}

/** Every organization, or one entry without a limit when the database is not separated. */
export async function everyOrganization<T>(make: MakeDb<T>): Promise<Organization[]> {
  const all = make() as Client;
  const { error: noColumn } = await all.from("profiles").select("company_id").limit(1);
  if (noColumn?.code === NO_SUCH_COLUMN) return [{ separated: false }];
  if (noColumn) throw new Error(`Could not check the organization: ${noColumn.message}`);
  const { data, error } = await all.from("companies").select("id").order("created_at");
  if (error) throw new Error(`Could not read the organizations: ${error.message}`);
  return data.map((c: { id: string }) => ({ separated: true, id: c.id }));
}

/** The person who is signed in, the organization named by another function, or nobody. */
async function sender<T>(req: Request, make: MakeDb<T>): Promise<{ person: string } | { named: string } | null> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token || token === Deno.env.get("SUPABASE_ANON_KEY")) return null;
  if (token === Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) {
    const named = req.headers.get(HEADER);
    return named ? { named } : null;
  }
  const { data } = await (make() as Client).auth.getUser(token);
  return data?.user ? { person: data.user.id } : null;
}

async function organizationOfSender<T>(from: { person: string } | { named: string }, make: MakeDb<T>): Promise<Organization | null> {
  if ("person" in from) return await organizationOf(make(), from.person);
  return AN_ID.test(from.named) ? { separated: true, id: from.named } : null;
}

/**
 * The organization a request works for, or null when that is not clear.
 *
 * - A signed-in person: the organization of their profile.
 * - Another function, with the service role key: the one it names.
 * - Nobody: the only organization, while there is just one.
 */
export async function organizationOfRequest<T>(req: Request, make: MakeDb<T>): Promise<Organization | null> {
  const from = await sender(req, make);
  if (from) return await organizationOfSender(from, make);
  const all = await everyOrganization(make);
  return all.length === 1 ? all[0] : null;
}

const answer = (body: unknown, status: number, corsHeaders: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

/** The database for the organization of this request, or the answer that refuses it. */
export async function databaseForCaller<T>(
  req: Request,
  make: MakeDb<T>,
  corsHeaders?: Record<string, string>,
): Promise<T | Response> {
  const org = await organizationOfRequest(req, make);
  return org ? databaseFor(make, org) : answer({ error: OUTSIDE_ORGANIZATION }, 403, corsHeaders);
}

/** The database for the organization of a record, for example of a shop, or null when there is no such record. */
export async function databaseForRow<T>(make: MakeDb<T>, table: string, id: string): Promise<T | null> {
  const org = await organizationOfRow(make(), table, id);
  return org ? databaseFor(make, org) : null;
}

/**
 * The one organization in which `find` finds something, with what it found.
 * Null when it is found nowhere, or in more than one organization: then it is
 * not clear for whom the request is.
 */
export async function databaseWhere<T, F>(
  make: MakeDb<T>,
  find: (db: T) => Promise<F | null>,
): Promise<{ db: T; found: F } | null> {
  const databases = (await everyOrganization(make)).map((org) => databaseFor(make, org));
  const answers = await Promise.all(databases.map(async (db) => ({ db, found: await find(db) })));
  const hits = answers.filter((a): a is { db: T; found: NonNullable<Awaited<F>> & F } => Boolean(a.found));
  return hits.length === 1 ? hits[0] : null;
}

/**
 * For work that also runs on a timer. A signed-in person, or a function that
 * names an organization, starts it for that organization. A timer starts it for
 * each organization in turn; a problem in one does not stop the others.
 */
export async function forEachOrganization<T>(
  req: Request,
  make: MakeDb<T>,
  corsHeaders: Record<string, string>,
  work: (db: T, req: Request) => Promise<Response>,
): Promise<Response> {
  const from = await sender(req, make);
  if (from) {
    const org = await organizationOfSender(from, make);
    return org ? await work(databaseFor(make, org), req) : answer({ error: OUTSIDE_ORGANIZATION }, 403, corsHeaders);
  }
  const all = await everyOrganization(make);
  if (all.length === 1) return await work(databaseFor(make, all[0]), req);

  const results: unknown[] = [];
  let failed = false;
  for (const org of all) {
    try {
      // A function that already read the body cannot read it again, in either case.
      const res = await work(databaseFor(make, org), req.bodyUsed ? req : req.clone());
      failed ||= res.status >= 500;
      results.push(await res.json());
    } catch (e) {
      failed = true;
      console.error("Failed for one organization:", e);
      results.push({ error: e instanceof Error ? e.message : String(e) });
    }
  }
  return answer({ organizations: results }, failed ? 500 : 200, corsHeaders);
}

/**
 * Some outside accounts are set up once, in the secrets of the project, and
 * belong to the first organization: Google Ads, Zoho Books, Twilio. What is
 * read from such an account may only be shown to that organization.
 */
export async function ownsOutsideAccounts<T>(make: MakeDb<T>, client: T): Promise<boolean> {
  const org = workingOrganization(client as object);
  if (!org.separated) return true;
  const [first] = await everyOrganization(make);
  return first.separated && first.id === org.id;
}

export const NOT_YOUR_ACCOUNT = "This is not set up for your organization yet";
