// The logins of distributors' people, for the functions that make them and set
// their passwords. Everything stays in the organization of the admin who asks.
import { type Organization, usernameIsFree } from "./organization.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = any;

export const EMAIL_IN_USE = "This email is already used by another login. Use a different email.";
export const NAME_IN_USE = "Somebody already uses the part of this email before the @. Use a different email.";
export const NOT_JOINED = "The login was created but could not be linked. Use a different email.";

/**
 * Checked before a login is made, because a login that was made cannot simply
 * be removed again. True as well when the email has a login already: the caller
 * finds that out from the login service and handles it.
 */
export async function canMakeLogin(admin: Admin, org: Organization, email: string): Promise<boolean> {
  if (!org.separated) return true;
  const { data: existing, error } = await admin.rpc("get_auth_user_id_by_email", { lookup_email: email.trim().toLowerCase() });
  if (error) throw new Error(`Could not check the email: ${error.message}`);
  return existing ? true : await usernameIsFree(admin, org, email);
}
