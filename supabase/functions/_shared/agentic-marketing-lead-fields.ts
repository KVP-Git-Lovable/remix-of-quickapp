// Leads object descriptor (inst_leads). New plumbing — unlike Retailers/Distributors/
// Event leads, inst_leads has no existing journey audience resolution anywhere in this
// codebase, so this file is the single source of truth for it: imported by the new
// agentic-marketing edge function (for preview/counting) AND by journey-actions.ts /
// process-journeys.ts (for real publish-time enrollment and the scheduled sweep), so
// all three always agree on what a stored `{conditions}` filter actually matches.
import type { AgentCondition, AgentFieldDef } from "./agentic-marketing-objects.ts";

export const LEAD_FIELDS: AgentFieldDef[] = [
  { key: "lead_name", label: "Lead name", type: "text", operators: ["equals", "not_equals", "contains", "is_empty", "is_not_empty"] },
  { key: "company_name", label: "Company name", type: "text", operators: ["equals", "not_equals", "contains", "is_empty", "is_not_empty"] },
  { key: "email", label: "Email", type: "text", operators: ["equals", "not_equals", "contains", "is_empty", "is_not_empty"] },
  { key: "phone", label: "Phone", type: "text", operators: ["equals", "not_equals", "contains", "is_empty", "is_not_empty"] },
  { key: "city", label: "City", type: "text", operators: ["equals", "not_equals", "contains", "is_any_of", "is_empty", "is_not_empty"] },
  { key: "state", label: "State", type: "text", operators: ["equals", "not_equals", "contains", "is_any_of", "is_empty", "is_not_empty"] },
  { key: "pincode", label: "Pincode", type: "text", operators: ["equals", "is_any_of", "is_empty", "is_not_empty"] },
  { key: "lead_source", label: "Lead source", type: "text", operators: ["equals", "not_equals", "is_any_of", "is_empty", "is_not_empty"] },
  { key: "lead_status", label: "Lead status", type: "text", operators: ["equals", "not_equals", "is_any_of", "is_empty", "is_not_empty"] },
  { key: "industry_type", label: "Industry type", type: "text", operators: ["equals", "contains", "is_any_of", "is_empty", "is_not_empty"] },
  { key: "annual_potential_value", label: "Annual potential value", type: "number", operators: ["gte", "lte", "equals", "between"] },
  { key: "created_at", label: "Created at", type: "date", operators: ["gte", "lte", "between"] },
];

export interface LeadFilterRow extends AgentCondition {}

function applyInstLeadsFilters(query: any, filters: LeadFilterRow[]) {
  for (const f of filters) {
    switch (f.operator) {
      case 'equals': query = query.eq(f.field, f.value); break;
      case 'not_equals': query = query.neq(f.field, f.value); break;
      case 'contains': query = query.ilike(f.field, `%${f.value}%`); break;
      case 'is_any_of': query = query.in(f.field, f.values && f.values.length ? f.values : f.value ? [f.value] : []); break;
      case 'is_empty': query = query.or(`${f.field}.is.null,${f.field}.eq.`); break;
      case 'is_not_empty': query = query.not(f.field, 'is', null).neq(f.field, ''); break;
      case 'gte': query = query.gte(f.field, f.value); break;
      case 'lte': query = query.lte(f.field, f.value); break;
      case 'between': query = query.gte(f.field, f.value).lte(f.field, f.value2); break;
    }
  }
  return query;
}

/** Row ids matching the given conditions, excluding leads with no usable phone. Used at
 *  journey publish time and by the scheduled re-fire sweep — the real audience, not a preview. */
export async function matchingInstLeadIds(supabase: any, conditions: LeadFilterRow[]): Promise<string[]> {
  let query = supabase.from('inst_leads').select('id').not('phone', 'is', null);
  query = applyInstLeadsFilters(query, conditions || []);
  const { data, error } = await query;
  if (error) throw error;
  return (data || []).map((r: { id: string }) => r.id);
}

export async function countLeads(supabase: any, conditions: LeadFilterRow[]): Promise<number> {
  let query = supabase.from('inst_leads').select('id', { count: 'exact', head: true }).not('phone', 'is', null);
  query = applyInstLeadsFilters(query, conditions || []);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

export async function sampleLeads(supabase: any, conditions: LeadFilterRow[], limit = 4): Promise<Array<{ lead_name: string; phone: string }>> {
  let query = supabase.from('inst_leads').select('lead_name, phone').not('phone', 'is', null).limit(limit);
  query = applyInstLeadsFilters(query, conditions || []);
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}
