// Distributors object descriptor. Per explicit decision, this targets
// marketing_contacts (database_type='distributor') — the already-working
// marketing-contacts journey pipeline — not the real `distributors` master table.
import { MARKETING_CONTACT_FIELDS, countMarketingContacts, sampleMarketingContacts, conditionsToMarketingFilters } from "./agentic-marketing-marketing-fields.ts";

export const DISTRIBUTOR_FIELDS = MARKETING_CONTACT_FIELDS;
export const countDistributors = (supabase: any, conditions: any[]) => countMarketingContacts(supabase, "distributor", conditions);
export const sampleDistributors = (supabase: any, conditions: any[], limit = 4) => sampleMarketingContacts(supabase, "distributor", conditions, limit);
export const conditionsToDistributorFilters = conditionsToMarketingFilters;
