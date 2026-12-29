import { supabase } from "@/integrations/supabase/client";
import type {
  AgentCondition, AgentObjectKey, AgentSettings, ApproveResponse, PlanResponse,
} from "./types";

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("agentic-marketing", { body });
  if (error) {
    const msg = (data as { error?: string } | null)?.error ?? error.message ?? "Request failed";
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export function planPrompt(
  object: AgentObjectKey, prompt: string, baseFilters: AgentCondition[],
  attachment?: { url: string; mimeType: string },
): Promise<PlanResponse> {
  return invoke<PlanResponse>({
    action: "plan", object, prompt, base_filters: baseFilters,
    attachment_url: attachment?.url, attachment_mime_type: attachment?.mimeType,
  });
}

export function approveRun(runId: string, confirmOverCap: boolean): Promise<ApproveResponse> {
  return invoke<ApproveResponse>({ action: "approve", run_id: runId, confirm_over_cap: confirmOverCap });
}

export function rejectRun(runId: string): Promise<{ ok: true }> {
  return invoke<{ ok: true }>({ action: "reject", run_id: runId });
}

export function saveAgentSettings(settings: AgentSettings): Promise<{ ok: true }> {
  return invoke<{ ok: true }>({ action: "save-settings", ...settings });
}
