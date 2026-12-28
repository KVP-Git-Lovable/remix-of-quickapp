// Which organization a person belongs to, for the functions that manage user
// accounts. They work with the service role key, which skips the row level
// security of the database, so they apply the organization themselves.
//
// The organization always comes from the caller's own profile in the database,
// never from the request or from the token's metadata.
//
// A database whose profiles have no company_id column holds one organization.
// There `separated` is false and nothing is limited, so these functions can be
// deployed before or after the database change.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = any;

export type Organization = { separated: false } | { separated: true; id: string };

type Row = { company_id: string | null };

const NO_SUCH_COLUMN = "42703";
const NOT_A_VALID_ID = "22P02";

export const OUTSIDE_ORGANIZATION = "Your account does not belong to an organization";

async function companyOf(
  admin: Admin,
  table: string,
  id: string,
): Promise<"no column" | Row | null> {
  const { data, error } = await admin.from(table).select("company_id").eq("id", id).maybeSingle();
  if (error?.code === NO_SUCH_COLUMN) return "no column";
  if (error?.code === NOT_A_VALID_ID) return null;
  // Anything else is not an answer. Stop rather than guess.
  if (error) throw new Error(`Could not check the organization: ${error.message}`);
  return data;
}

/** The organization of this person, or null when they belong to none. */
export async function organizationOf(admin: Admin, userId: string): Promise<Organization | null> {
  return await organizationOfRow(admin, "profiles", userId);
}

/** The organization of this row, for example of a shop, or null when it has none. */
export async function organizationOfRow(admin: Admin, table: string, id: string): Promise<Organization | null> {
  const row = await companyOf(admin, table, id);
  if (row === "no column") return { separated: false };
  return row?.company_id ? { separated: true, id: row.company_id } : null;
}

/** Does this person belong to the organization? */
export async function hasPerson(admin: Admin, org: Organization, userId: string): Promise<boolean> {
  if (!org.separated) return true;
  const row = await companyOf(admin, "profiles", userId);
  return row !== null && row !== "no column" && row.company_id === org.id;
}

/** Does this row of a table belong to the organization? A table is shared until it gets the column too. */
export async function hasRow(admin: Admin, org: Organization, table: string, id: string): Promise<boolean> {
  if (!org.separated) return true;
  const row = await companyOf(admin, table, id);
  return row === "no column" || (row !== null && row.company_id === org.id);
}

/** Does this role (security profile) belong to the organization? */
export function hasRole(admin: Admin, org: Organization, securityProfileId: string): Promise<boolean> {
  return hasRow(admin, org, "security_profiles", securityProfileId);
}

/** Limits a query to the organization. The table must have the column. */
export function onlyOrganization<Q>(query: Q, org: Organization): Q {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return org.separated ? (query as any).eq("company_id", org.id) : query;
}

/** A new account gets its first part of the email as username. Is that name free in the organization? */
export async function usernameIsFree(admin: Admin, org: Organization, email: string): Promise<boolean> {
  const username = email.trim().toLowerCase().split("@")[0];
  const { data, error } = await onlyOrganization(
    admin.from("profiles").select("id").eq("username", username),
    org,
  ).limit(1);
  if (error) throw new Error(`Could not check the username: ${error.message}`);
  return data.length === 0;
}

/**
 * Puts an account that was just created into the organization. Returns false,
 * and changes nothing, when the account already belongs to another one.
 */
export async function joinOrganization(admin: Admin, org: Organization, userId: string): Promise<boolean> {
  if (!org.separated) return true;
  const row = await companyOf(admin, "profiles", userId);
  if (row === null || row === "no column") return false;
  if (row.company_id !== null) return row.company_id === org.id;
  const { data, error } = await admin
    .from("profiles")
    .update({ company_id: org.id })
    .eq("id", userId)
    .is("company_id", null)
    .select("id");
  if (error) console.error("Could not set the organization of the new account:", error);
  return !error && data.length === 1;
}
