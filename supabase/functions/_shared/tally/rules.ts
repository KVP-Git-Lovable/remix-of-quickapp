export const DEFAULT_TALLY_RULES = {
  invoices_app_to_tally: true,
  retailers_app_to_tally: true,
  receipts_app_to_tally: true,
  ledgers_tally_to_app: true,
  stock_tally_to_app: true,
  outstandings_tally_to_app: true,
  receipts_tally_to_app: true,
} as const;

export function normalizeTallySyncConfig(value: unknown) {
  const input = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const interval = Number(input.sync_interval_seconds);
  const conflict = String(input.conflict_resolution ?? "LATEST_TIMESTAMP");
  const inputRules = (input.rules && typeof input.rules === "object" ? input.rules : {}) as Record<string, unknown>;
  const rules = Object.fromEntries(Object.entries(DEFAULT_TALLY_RULES).map(([key, fallback]) => [
    key,
    typeof inputRules[key] === "boolean" ? inputRules[key] : fallback,
  ]));
  return {
    sync_interval_seconds: [5, 30, 300].includes(interval) ? interval : 30,
    conflict_resolution: ["APP_WINS", "TALLY_WINS", "LATEST_TIMESTAMP"].includes(conflict)
      ? conflict
      : "LATEST_TIMESTAMP",
    rules,
  };
}

export function agentIsOnline(
  agent: { status: string; last_heartbeat_at: string | null },
  now = Date.now(),
) {
  if (agent.status !== "online" || !agent.last_heartbeat_at) return false;
  const heartbeat = new Date(agent.last_heartbeat_at).getTime();
  return Number.isFinite(heartbeat) && now - heartbeat >= 0 && now - heartbeat < 90_000;
}
