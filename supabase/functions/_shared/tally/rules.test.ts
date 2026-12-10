import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { agentIsOnline, DEFAULT_TALLY_RULES, normalizeTallySyncConfig } from "./rules.ts";

Deno.test("Tally sync defaults enable all seven bidirectional rules", () => {
  const config = normalizeTallySyncConfig(undefined);
  assertEquals(config.sync_interval_seconds, 30);
  assertEquals(config.conflict_resolution, "LATEST_TIMESTAMP");
  assertEquals(config.rules, { ...DEFAULT_TALLY_RULES });
  assertEquals(Object.keys(config.rules).length, 7);
});

Deno.test("Tally sync normalization preserves disabled rules and supported intervals", () => {
  const config = normalizeTallySyncConfig({
    sync_interval_seconds: 5,
    conflict_resolution: "TALLY_WINS",
    rules: { stock_tally_to_app: false, receipts_app_to_tally: false },
  });
  assertEquals(config.sync_interval_seconds, 5);
  assertEquals(config.conflict_resolution, "TALLY_WINS");
  assertEquals(config.rules.stock_tally_to_app, false);
  assertEquals(config.rules.receipts_app_to_tally, false);
  assertEquals(config.rules.ledgers_tally_to_app, true);
});

Deno.test("Tally sync rejects unsupported conflict and interval values", () => {
  const config = normalizeTallySyncConfig({ sync_interval_seconds: 1, conflict_resolution: "NEWEST" });
  assertEquals(config.sync_interval_seconds, 30);
  assertEquals(config.conflict_resolution, "LATEST_TIMESTAMP");
});

Deno.test("agent status requires an online heartbeat newer than 90 seconds", () => {
  const now = Date.parse("2026-12-10T06:50:00.000Z");
  assertEquals(agentIsOnline({ status: "online", last_heartbeat_at: "2026-12-10T06:49:00.000Z" }, now), true);
  assertEquals(agentIsOnline({ status: "online", last_heartbeat_at: "2026-12-10T06:48:29.000Z" }, now), false);
  assertEquals(agentIsOnline({ status: "offline", last_heartbeat_at: "2026-12-10T06:49:00.000Z" }, now), false);
  assertEquals(agentIsOnline({ status: "online", last_heartbeat_at: null }, now), false);
});
