// Shared helpers for the two marketing_contacts-backed objects (Distributors,
// Event leads) — same 6-field allowlist and operator vocabulary journey-actions.ts /
// process-journeys.ts already use for marketing_contacts (MarketingFilterRow),
// so conditions built here stay resolvable by that existing machinery unchanged.
import type { AgentCondition, AgentFieldDef } from "./agentic-marketing-objects.ts";

export const MARKETING_CONTACT_FIELDS: AgentFieldDef[] = [
  { key: "name", label: "Name", type: "text", operators: ["equals", "not_equals", "contains", "is_any_of", "is_empty", "is_not_empty"] },
  { key: "phone", label: "Phone", type: "text", operators: ["equals", "not_equals", "contains", "is_empty", "is_not_empty"] },
  { key: "email", label: "Email", type: "text", operators: ["equals", "not_equals", "contains", "is_empty", "is_not_empty"] },
  { key: "website", label: "Website", type: "text", operators: ["equals", "not_equals", "contains", "is_empty", "is_not_empty"] },
  { key: "state", label: "State", type: "text", operators: ["equals", "not_equals", "contains", "is_any_of", "is_empty", "is_not_empty"] },
  { key: "country", label: "Country", type: "text", operators: ["equals", "not_equals", "contains", "is_any_of", "is_empty", "is_not_empty"] },
];

/** Exact shape journey-actions'/process-journeys' MarketingFilterRow + applyMarketingFilters expect. */
export interface MarketingFilterRow {
  field: 'name' | 'phone' | 'email' | 'website' | 'state' | 'country';
  operator: 'equals' | 'not_equals' | 'contains' | 'is_any_of' | 'is_empty' | 'is_not_empty';
  value?: string | string[];
}

export function conditionsToMarketingFilters(conditions: AgentCondition[]): MarketingFilterRow[] {
  return conditions.map((c) => ({
    field: c.field as MarketingFilterRow['field'],
    operator: (c.operator === 'is_any_of' ? 'is_any_of' : c.operator) as MarketingFilterRow['operator'],
    value: c.values && c.values.length ? c.values : c.value,
  }));
}

function applyMarketingFilters(query: any, filters: MarketingFilterRow[]) {
  for (const f of filters) {
    switch (f.operator) {
      case 'equals': query = query.eq(f.field, f.value); break;
      case 'not_equals': query = query.neq(f.field, f.value); break;
      case 'contains': query = query.ilike(f.field, `%${f.value}%`); break;
      case 'is_any_of': query = query.in(f.field, Array.isArray(f.value) ? f.value : [f.value]); break;
      case 'is_empty': query = query.or(`${f.field}.is.null,${f.field}.eq.`); break;
      case 'is_not_empty': query = query.not(f.field, 'is', null).neq(f.field, ''); break;
    }
  }
  return query;
}

export async function countMarketingContacts(supabase: any, databaseType: 'distributor' | 'event', conditions: AgentCondition[]): Promise<number> {
  const filters = conditionsToMarketingFilters(conditions);
  let query = supabase.from('marketing_contacts').select('id', { count: 'exact', head: true }).eq('database_type', databaseType).not('phone', 'is', null);
  query = applyMarketingFilters(query, filters);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

export async function sampleMarketingContacts(supabase: any, databaseType: 'distributor' | 'event', conditions: AgentCondition[], limit = 4): Promise<Array<{ name: string; phone: string }>> {
  const filters = conditionsToMarketingFilters(conditions);
  let query = supabase.from('marketing_contacts').select('name, phone').eq('database_type', databaseType).not('phone', 'is', null).limit(limit);
  query = applyMarketingFilters(query, filters);
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}
