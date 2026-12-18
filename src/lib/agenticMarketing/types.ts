// Shared types for the Agentic Marketing frontend — mirrors the edge function's
// own agentic-marketing-objects.ts shapes so the UI and server always agree on
// what a condition/plan looks like.

export type AgentFieldType = "text" | "picklist" | "number" | "date";

export interface AgentFieldDef {
  key: string;
  label: string;
  type: AgentFieldType;
  operators: string[];
  picklistValues?: string[];
}

export interface AgentCondition {
  field: string;
  operator: string;
  value?: string;
  value2?: string;
  values?: string[];
}

export type AgentObjectKey = "retailers" | "distributors" | "event_leads" | "leads";

export const OBJECT_LABELS: Record<AgentObjectKey, string> = {
  retailers: "Retailers",
  distributors: "Distributors",
  event_leads: "Event leads",
  leads: "Leads",
};

export interface AgentCheck {
  level: "ok" | "warn" | "bad" | "info";
  message: string;
}

export interface JourneyPlan {
  kind: "journey";
  object: AgentObjectKey;
  template: { id: string; name: string; category: string; status: string; body: string } | null;
  template_name: string;
  start_iso: string;
  start_label: string;
  matching: number;
  sample: string[];
  cost_estimate: number;
  journey_name: string;
  filters_text: string[];
  checks: AgentCheck[];
  blocked: boolean;
  needs_second_confirmation: boolean;
  followups?: string[];
}

export interface QuestionPlan {
  kind: "question";
  question: string;
}

export interface TemplatePlan {
  kind: "template";
  name: string;
  category: "UTILITY" | "MARKETING" | "AUTHENTICATION";
  language: string;
  body: string;
  content_type: "text" | "media";
  media_url: string | null;
  checks: AgentCheck[];
  blocked: boolean;
  followups?: string[];
}

export type AgentPlan = JourneyPlan | QuestionPlan | TemplatePlan;

export interface ToolCallLogEntry {
  name: string;
  args: Record<string, unknown>;
  result?: unknown;
  error?: string;
}

export interface PlanResponse {
  run_id: string;
  plan: AgentPlan;
  tool_calls: ToolCallLogEntry[];
}

export type ApproveResponse =
  | { ok: true; kind: "journey"; journey_id: string }
  | { ok: true; kind: "template"; template_id: string };

export interface AgentSettings {
  audience_cap: number;
  send_window_start: number;
  send_window_end: number;
  ad_spend_cap: number;
  cost_per_message: number;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  audience_cap: 1000,
  send_window_start: 9,
  send_window_end: 21,
  ad_spend_cap: 1500,
  cost_per_message: 0.85,
};

export function describeCondition(fields: AgentFieldDef[], c: AgentCondition): string {
  const label = fields.find((f) => f.key === c.field)?.label ?? c.field;
  const vals = c.values?.length ? c.values.join(" or ") : c.value;
  const rng = c.value2 ? ` and ${c.value2}` : "";
  return `${label} ${c.operator.replace(/_/g, " ")} ${vals ?? ""}${rng}`.trim();
}

export function formatIstStart(startIso: string): string {
  const m = startIso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return startIso;
  const date = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const weekday = date.toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
  return `${weekday} ${m[3]}/${m[2]}/${m[1]}, ${m[4]}:${m[5]} IST`;
}
