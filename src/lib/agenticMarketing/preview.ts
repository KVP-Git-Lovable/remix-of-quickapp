import { supabase } from "@/integrations/supabase/client";
import type { AgentCondition, AgentObjectKey } from "./types";

// Client-side mirror of the edge function's per-object filter application —
// read-only preview queries (count + a small sample), pushed down to
// Postgres via query chaining rather than loading all rows into memory.

interface TableSpec {
  table: string;
  nameKey: string;
  baseFilter?: (q: any) => any;
}

const TABLE_SPECS: Record<AgentObjectKey, TableSpec> = {
  retailers: { table: "retailers", nameKey: "name" },
  distributors: { table: "marketing_contacts", nameKey: "name", baseFilter: (q) => q.eq("database_type", "distributor") },
  event_leads: { table: "marketing_contacts", nameKey: "name", baseFilter: (q) => q.eq("database_type", "event") },
  leads: { table: "inst_leads", nameKey: "lead_name" },
};

function applyConditions(query: any, conditions: AgentCondition[]) {
  for (const c of conditions) {
    if (!c.field || !c.operator) continue;
    switch (c.operator) {
      case "equals": query = query.eq(c.field, c.value); break;
      case "not_equals": query = query.neq(c.field, c.value); break;
      case "contains": query = query.ilike(c.field, `%${c.value}%`); break;
      case "is_any_of": query = query.in(c.field, c.values?.length ? c.values : c.value ? [c.value] : []); break;
      case "is_empty": query = query.or(`${c.field}.is.null,${c.field}.eq.`); break;
      case "is_not_empty": query = query.not(c.field, "is", null).neq(c.field, ""); break;
      case "gte": query = query.gte(c.field, c.value); break;
      case "lte": query = query.lte(c.field, c.value); break;
      case "between": query = query.gte(c.field, c.value).lte(c.field, c.value2); break;
    }
  }
  return query;
}

export async function countMatching(object: AgentObjectKey, conditions: AgentCondition[]): Promise<number> {
  const spec = TABLE_SPECS[object];
  let query = supabase.from(spec.table).select("id", { count: "exact", head: true }).not("phone", "is", null);
  if (spec.baseFilter) query = spec.baseFilter(query);
  query = applyConditions(query, conditions);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

export async function sampleMatching(object: AgentObjectKey, conditions: AgentCondition[], limit = 10): Promise<Array<Record<string, unknown>>> {
  const spec = TABLE_SPECS[object];
  let query = supabase.from(spec.table).select("*").not("phone", "is", null).limit(limit);
  if (spec.baseFilter) query = spec.baseFilter(query);
  query = applyConditions(query, conditions);
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

export function nameKeyFor(object: AgentObjectKey): string {
  return TABLE_SPECS[object].nameKey;
}
