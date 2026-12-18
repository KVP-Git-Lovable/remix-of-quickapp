// Event leads object descriptor. Targets marketing_contacts (database_type='event').
// marketing_contacts rows of this type can already exist; this feature's migration
// additionally widened marketing_contact_list_views' CHECK to allow 'event', and
// journey-actions.ts / process-journeys.ts recognize a new 'marketing_event'
// segment_type pointing at the same marketing_journey_enrollments pipeline
// Distributors already uses.
import { MARKETING_CONTACT_FIELDS, countMarketingContacts, sampleMarketingContacts, conditionsToMarketingFilters } from "./agentic-marketing-marketing-fields.ts";

export const EVENT_LEAD_FIELDS = MARKETING_CONTACT_FIELDS;
export const countEventLeads = (supabase: any, conditions: any[]) => countMarketingContacts(supabase, "event", conditions);
export const sampleEventLeads = (supabase: any, conditions: any[], limit = 4) => sampleMarketingContacts(supabase, "event", conditions, limit);
export const conditionsToEventLeadFilters = conditionsToMarketingFilters;
