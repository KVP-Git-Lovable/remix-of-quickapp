// Shared types, formatting and helpers for the Google Ads module. No data is made up here:
// anything the account does not return is shown as "—" or as an explicit "unavailable" message.
import { supabase } from "@/integrations/supabase/client";

export type ApiOk<T> = { ok: true; data: T };
export type ApiFail = { ok: false; code: string; message: string; missing?: string[]; details?: string[]; hint?: string; existing_campaign_id?: string; google_status?: number };
export type ApiResult<T> = ApiOk<T> | ApiFail;
/** Explicit guards: the project compiles without strict null checks, where `if (result.ok)` does not narrow. */
export const isFail = <T,>(r: ApiResult<T> | undefined | null): r is ApiFail => !!r && r.ok === false;
export const okData = <T,>(r: ApiResult<T> | undefined | null): T | null => (r && r.ok === true ? (r as ApiOk<T>).data : null);

async function invoke<T>(fn: string, body: Record<string, unknown>): Promise<ApiResult<T>> {
  const { data, error } = await supabase.functions.invoke(fn, { body });
  if (error) {
    // A refused call (401/403/429/500) still carries a readable message from our function.
    try {
      const res = (error as { context?: Response }).context;
      if (res && typeof res.json === "function") {
        const j = await res.json();
        if (j && typeof j.message === "string") return { ok: false, code: j.code ?? "error", message: j.message };
      }
    } catch { /* fall through */ }
    return { ok: false, code: "network", message: error.message || "Could not reach the server" };
  }
  return data as ApiResult<T>;
}

export const callReports = <T,>(body: Record<string, unknown>) => invoke<T>("google-ads-reports", body);
export const callCampaigns = <T,>(body: Record<string, unknown>) => invoke<T>("google-ads-campaigns", body);

// ── data shapes returned by the functions ────────────────────────────────────
export interface Metrics { impressions: number; clicks: number; ctr: number; cost: number; conversions: number; average_cpc: number }
export interface Range { preset: string; from?: string; to?: string }
export interface RangeInfo { preset: string; from: string; to: string }
export interface AccountInfo {
  capabilities: { can_manage: boolean };
  configured: boolean;
  connector: { secrets_present: boolean; missing: string[] };
  account: { name: string | null; currency_code: string | null; time_zone: string | null; customer_id: string; last_verified_at: string | null; login_customer_id?: string | null } | null;
  daily_budget_limit: number | null;
  live?: { ok: boolean; name?: string | null; currency_code?: string | null; time_zone?: string | null; manager?: boolean; status?: string | null; code?: string; message?: string; details?: string[]; hint?: string };
}
export interface CampaignRow {
  id: string; name: string; status: string; type: string; type_label: string; bidding: string;
  daily_budget: number | null; budget_shared: boolean; metrics: Metrics | null;
}
export interface DraftRow {
  id: string; campaign_type: string; name: string; status: string; google_campaign_id: string | null;
  last_error: string | null; daily_budget: number | null; updated_at: string; created_at: string;
}

export * from "./form";
