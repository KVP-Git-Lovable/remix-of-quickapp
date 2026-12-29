import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The service role key skips the row level security of the database. A server
// function that uses it must say for which organization it works.
const FUNCTIONS = resolve(__dirname, "../../supabase/functions");

/** Functions that work for no single organization, and why that is right. */
const NEED_NO_ORGANIZATION: Record<string, string> = {
  "bolna-help-webhook": "reads the help articles, which are the same for everybody",
  "district-intelligence": "keeps public facts about districts",
  "generate-event-summary-insights": "reads no table, the page sends the figures",
  "get-pincode-top-retailers": "keeps public facts about pincodes",
  "madad-help-call": "reads only the phone number of the person who is signed in",
  "meta-oauth-start": "reads no table, it only checks who is signed in",
  "portal-login": "logs a shop in; which shop, and so which organization, is known only once its code is checked",
  "notify-teams-lead": "reads one lead of the public website",
  "reset-password-with-token": "reads the one person the secret link belongs to",
  "send-password-reset-sms": "finds one person, and nobody when two share the phone number",
  "super-admin-create-organization": "creates an organization, for super admins only",
  "validate-invitation": "reads the one invitation the secret link belongs to",
  "validate-reset-email": "reads no table",
};

describe("server functions with the service role key", () => {
  const names = readdirSync(FUNCTIONS).filter((n) => !n.startsWith("_") && existsSync(`${FUNCTIONS}/${n}/index.ts`));
  const source = (n: string) => readFileSync(`${FUNCTIONS}/${n}/index.ts`, "utf8");
  const usesServiceKey = names.filter((n) => /createClient\(/.test(source(n)) && /SERVICE_ROLE/.test(source(n)));

  it.each(usesServiceKey)("%s works for one organization", (name) => {
    const limited = /_shared\/organization(Db)?\.ts/.test(source(name));
    expect(limited).toBe(!(name in NEED_NO_ORGANIZATION));
  });
});
