// Retailers object descriptor. Capped to the 3 fields journey-actions.ts's
// matchingRetailerIds() / process-journeys.ts actually resolve into an audience
// today (category/territory_id/beat_id, plain equality only) — richer retailer
// filtering would need a new retailer_list_views table, out of scope for v1.
import type { AgentCondition, AgentFieldDef } from "./agentic-marketing-objects.ts";

export const RETAILER_FIELDS: AgentFieldDef[] = [
  { key: "category", label: "Category", type: "text", operators: ["equals"] },
  { key: "territory_id", label: "Territory", type: "text", operators: ["equals"] },
  { key: "beat_id", label: "Beat", type: "text", operators: ["equals"] },
];

export interface RetailerFilters { category?: string; territory_id?: string; beat_id?: string }

/** The flat shape journey-actions/process-journeys read off journeys.filters for segment_type='retailers'. */
export function conditionsToRetailerFilters(conditions: AgentCondition[]): RetailerFilters {
  const out: RetailerFilters = {};
  for (const c of conditions) {
    if (c.operator !== "equals" || !c.value) continue;
    if (c.field === "category") out.category = c.value;
    if (c.field === "territory_id") out.territory_id = c.value;
    if (c.field === "beat_id") out.beat_id = c.value;
  }
  return out;
}

function applyRetailerFilters(query: any, filters: RetailerFilters) {
  if (filters.category) query = query.eq("category", filters.category);
  if (filters.territory_id) query = query.eq("territory_id", filters.territory_id);
  if (filters.beat_id) query = query.eq("beat_id", filters.beat_id);
  return query;
}

export async function countRetailers(supabase: any, conditions: AgentCondition[]): Promise<number> {
  const filters = conditionsToRetailerFilters(conditions);
  let query = supabase.from("retailers").select("id", { count: "exact", head: true }).not("phone", "is", null);
  query = applyRetailerFilters(query, filters);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

export async function sampleRetailers(supabase: any, conditions: AgentCondition[], limit = 4): Promise<Array<{ name: string; phone: string }>> {
  const filters = conditionsToRetailerFilters(conditions);
  let query = supabase.from("retailers").select("name, phone").not("phone", "is", null).limit(limit);
  query = applyRetailerFilters(query, filters);
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}
