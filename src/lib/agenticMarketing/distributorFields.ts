import type { AgentFieldDef } from "./types";

// Distributors object (marketing_contacts, database_type='distributor') —
// same 6-field allowlist journey-actions/process-journeys already resolve.
export const DISTRIBUTOR_FIELDS: AgentFieldDef[] = [
  { key: "name", label: "Name", type: "text", operators: ["equals", "not_equals", "contains", "is_any_of", "is_empty", "is_not_empty"] },
  { key: "phone", label: "Phone", type: "text", operators: ["equals", "not_equals", "contains", "is_empty", "is_not_empty"] },
  { key: "email", label: "Email", type: "text", operators: ["equals", "not_equals", "contains", "is_empty", "is_not_empty"] },
  { key: "website", label: "Website", type: "text", operators: ["equals", "not_equals", "contains", "is_empty", "is_not_empty"] },
  { key: "state", label: "State", type: "text", operators: ["equals", "not_equals", "contains", "is_any_of", "is_empty", "is_not_empty"] },
  { key: "country", label: "Country", type: "text", operators: ["equals", "not_equals", "contains", "is_any_of", "is_empty", "is_not_empty"] },
];
