import type { AgentFieldDef } from "./types";

// Leads object (inst_leads) — mirrors the edge function's LEAD_FIELDS exactly.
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
