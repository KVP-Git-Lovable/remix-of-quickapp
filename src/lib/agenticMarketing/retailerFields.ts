import type { AgentFieldDef } from "./types";

// Capped to the 3 fields journey-actions/process-journeys actually resolve
// into an audience today (category/territory_id/beat_id, equality only).
export const RETAILER_FIELDS: AgentFieldDef[] = [
  { key: "category", label: "Category", type: "text", operators: ["equals"] },
  { key: "territory_id", label: "Territory", type: "text", operators: ["equals"] },
  { key: "beat_id", label: "Beat", type: "text", operators: ["equals"] },
];
