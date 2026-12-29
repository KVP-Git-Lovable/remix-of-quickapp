#!/usr/bin/env bash
# =====================================================================
# Runs the Tally security + MVP backend tests against a THROWAWAY local PostgreSQL
# cluster. It never connects to Supabase or to any existing database:
# it creates its own cluster in a temp directory on its own port,
# applies the Tally migrations to it, runs the tests, and deletes it.
#
# Requirements: PostgreSQL client+server binaries (initdb, pg_ctl, psql)
# with the pgcrypto contrib module. Nothing is installed or downloaded.
#
# Usage (Git Bash on Windows, or any POSIX shell):
#   PG_BIN="/c/Program Files/PostgreSQL/18/bin" bash supabase/tests/tally/run_local.sh
# =====================================================================
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
MIGRATIONS="$REPO/supabase/migrations"
PG_BIN="${PG_BIN:-}"
PORT="${TALLY_TEST_PORT:-54329}"
WORK="${TALLY_TEST_DIR:-$(mktemp -d)}"
DATA="$WORK/pgdata"
DB="tally_test"

bin() { if [ -n "$PG_BIN" ]; then echo "$PG_BIN/$1"; else echo "$1"; fi; }
PSQL=("$(bin psql)" -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$PORT" -U postgres)

cleanup() {
  "$(bin pg_ctl)" -D "$DATA" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$DATA"
}
trap cleanup EXIT

echo "== Creating throwaway cluster in $DATA (port $PORT)"
"$(bin initdb)" -D "$DATA" -U postgres -A trust -E UTF8 --no-sync >/dev/null
# Reached over 127.0.0.1 only. No Unix socket: on Linux its default folder
# (/var/run/postgresql) belongs to the system's own PostgreSQL user.
if ! "$(bin pg_ctl)" -D "$DATA" -o "-p $PORT -c listen_addresses=127.0.0.1 -c fsync=off -c unix_socket_directories=" -l "$WORK/pg.log" -w start >/dev/null; then
  echo "FAILED to start the test database:"; tail -5 "$WORK/pg.log" 2>/dev/null
  exit 1
fi
"${PSQL[@]}" -d postgres -c "CREATE DATABASE $DB"

echo "== Applying local harness (stubs of Supabase/QuickApp objects)"
"${PSQL[@]}" -d "$DB" -f "$HERE/00_local_harness.sql"

export PGOPTIONS="-c client_min_messages=warning"
echo "== Applying the existing Tally migrations in order"
for f in $(ls "$MIGRATIONS" | grep -E '^(20261210065241|20261210065412|20261210070059)_' | sort); do
  echo "   $f"
  "${PSQL[@]}" -d "$DB" -f "$MIGRATIONS/$f" >/dev/null
done

echo "== Seeding a pre-hardening agent (plaintext pairing code, as the old schema stored it)"
"${PSQL[@]}" -d "$DB" -c "INSERT INTO public.companies (id, name) VALUES ('ffffffff-0000-0000-0000-000000000001', 'Legacy Co')" \
  -c "INSERT INTO public.tally_agents (id, tenant_id, agent_name, pairing_code, token_hash)
      VALUES ('ffffffff-0000-0000-0000-0000000000a1', 'ffffffff-0000-0000-0000-000000000001', 'Legacy agent',
              'TALLY-ABCDEF123456', encode(extensions.digest('legacy-device-token', 'sha256'), 'hex'))"

HARDENING="$MIGRATIONS/$(ls "$MIGRATIONS" | grep -E '^20261210130000_')"
echo "== Applying the hardening migration"
"${PSQL[@]}" -d "$DB" -f "$HARDENING" >/dev/null
echo "== Re-applying the hardening migration (must be idempotent)"
"${PSQL[@]}" -d "$DB" -f "$HARDENING" >/dev/null

echo "== Checking existing data survived the migration"
"${PSQL[@]}" -d "$DB" -c "DO \$\$
BEGIN
  ASSERT (SELECT pairing_code IS NULL
                 AND pairing_code_hash = encode(extensions.digest('TALLY-ABCDEF123456', 'sha256'), 'hex')
                 AND pairing_expires_at > now()
          FROM public.tally_agents WHERE id = 'ffffffff-0000-0000-0000-0000000000a1'),
    'legacy plaintext code must be converted to a hash with an expiry';
  ASSERT (public.tally_authenticate_agent(encode(extensions.digest('legacy-device-token', 'sha256'), 'hex'))->>'id')
         = 'ffffffff-0000-0000-0000-0000000000a1', 'an already-issued device token must keep working';
  ASSERT (SELECT count(*) FROM public.tally_agents) = 1;
END;
\$\$"
echo "PASS  0a hardening migration preserves existing agents and removes plaintext pairing codes"

echo "== Seeding a second active agent for the same tenant (possible before the MVP migration)"
"${PSQL[@]}" -d "$DB" -c "INSERT INTO public.tally_agents (id, tenant_id, agent_name, token_hash, status, last_heartbeat_at)
      VALUES ('ffffffff-0000-0000-0000-0000000000a2', 'ffffffff-0000-0000-0000-000000000001', 'Newer agent',
              encode(extensions.digest('newer-device-token', 'sha256'), 'hex'), 'online', now())" \
  -c "INSERT INTO public.tally_masters_cache (tenant_id, agent_id, master_type, name)
      VALUES ('ffffffff-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-0000000000a1', 'LEDGER', 'Kept ledger')"

MVP="$MIGRATIONS/$(ls "$MIGRATIONS" | grep -E '^20261210140000_')"
echo "== Applying the MVP backend migration"
"${PSQL[@]}" -d "$DB" -f "$MVP" >/dev/null
echo "== Re-applying the MVP backend migration (must be idempotent)"
"${PSQL[@]}" -d "$DB" -f "$MVP" >/dev/null

"${PSQL[@]}" -d "$DB" -c "DO \$\$
BEGIN
  ASSERT (SELECT count(*) FROM public.tally_agents) = 2, 'no agent row may be deleted';
  ASSERT (SELECT count(*) FROM public.tally_agents WHERE revoked_at IS NULL) = 1, 'exactly one active agent per tenant';
  ASSERT (SELECT revoked_at IS NULL AND paired_at IS NOT NULL AND tally_status = 'unknown'
          FROM public.tally_agents WHERE id = 'ffffffff-0000-0000-0000-0000000000a2'),
    'the most recently connected agent stays active and counts as paired';
  ASSERT public.tally_authenticate_agent(encode(extensions.digest('newer-device-token', 'sha256'), 'hex')) IS NOT NULL;
  ASSERT public.tally_authenticate_agent(encode(extensions.digest('legacy-device-token', 'sha256'), 'hex')) IS NULL,
    'the duplicate agent is revoked';
  ASSERT (SELECT count(*) FROM public.tally_masters_cache) = 1, 'cached masters are preserved';
END;
\$\$" -c "DELETE FROM public.tally_masters_cache" -c "DELETE FROM public.tally_agents" -c "DELETE FROM public.companies"
echo "PASS  0b MVP migration is idempotent, keeps all rows and leaves one active agent per tenant"
unset PGOPTIONS

echo "== Running security and MVP backend scenarios"
"${PSQL[@]}" -d "$DB" -f "$HERE/01_security_tests.sql" 2>&1 | sed -E 's/^psql:[^ ]+ NOTICE:  //'

echo "== Concurrent pairing attempts"
ADMIN="11111111-0000-0000-0000-000000000001"
TENANT="aaaaaaaa-0000-0000-0000-000000000001"
CODE="$("${PSQL[@]}" -d "$DB" -At -c "SELECT set_config('request.jwt.claim.sub', '$ADMIN', false)" \
  -c "SELECT pairing_code FROM public.tally_generate_agent_pairing('$TENANT', 'Race agent')" | tail -n 1)"
N=8
OUT="$WORK/race"
mkdir -p "$OUT"
for i in $(seq 1 "$N"); do
  # Every session holds its transaction open briefly so the attempts truly overlap.
  "${PSQL[@]}" -d "$DB" -At \
    -c "BEGIN" \
    -c "SELECT public.tally_redeem_pairing_code(encode(extensions.digest('$CODE', 'sha256'), 'hex'), encode(extensions.digest('race-token-$i', 'sha256'), 'hex'), 'race-client-$i')->>'result'" \
    -c "SELECT pg_sleep(0.5)" \
    -c "COMMIT" > "$OUT/$i.txt" 2>&1 &
done
wait
PAIRED="$(cat "$OUT"/*.txt | grep -c '^paired$' || true)"
INVALID="$(cat "$OUT"/*.txt | grep -c '^invalid$' || true)"
WORKING="$("${PSQL[@]}" -d "$DB" -At -c "SELECT count(*) FROM generate_series(1, $N) i WHERE public.tally_authenticate_agent(encode(extensions.digest('race-token-' || i, 'sha256'), 'hex')) IS NOT NULL")"
echo "   $N simultaneous redemptions of one code -> paired=$PAIRED invalid=$INVALID working_tokens=$WORKING"
if [ "$PAIRED" != "1" ] || [ "$INVALID" != "$((N - 1))" ] || [ "$WORKING" != "1" ]; then
  echo "FAIL 13  concurrent pairing must succeed exactly once"
  cat "$OUT"/*.txt
  exit 1
fi
ACTIVE="$("${PSQL[@]}" -d "$DB" -At -c "SELECT count(*) FROM public.tally_agents WHERE tenant_id = '$TENANT' AND revoked_at IS NULL")"
if [ "$ACTIVE" != "1" ]; then echo "FAIL 13  expected one active agent, found $ACTIVE"; exit 1; fi
echo "PASS 13  concurrent pairing attempts: exactly one succeeds, one active agent remains"

echo "== Concurrent job claims"
AGENT="$("${PSQL[@]}" -d "$DB" -At -c "SELECT id FROM public.tally_agents WHERE tenant_id = '$TENANT' AND revoked_at IS NULL")"
JOBS=6
"${PSQL[@]}" -d "$DB" -c "DELETE FROM public.tally_sync_queue" \
  -c "SELECT public.tally_enqueue_product_event('$TENANT', 'quickapp', 'TALLY_TO_APP', 'MASTERS', 'race-job-' || i) FROM generate_series(1, $JOBS) i" >/dev/null
OUT2="$WORK/claims"
mkdir -p "$OUT2"
for i in $(seq 1 "$N"); do
  "${PSQL[@]}" -d "$DB" -At \
    -c "BEGIN" \
    -c "SELECT id FROM public.tally_claim_agent_jobs('$AGENT', 'GUID-RACE-0001', 'Race Co', 2)" \
    -c "SELECT pg_sleep(0.3)" \
    -c "COMMIT" > "$OUT2/$i.txt" 2>&1 &
done
wait
CLAIMED="$(cat "$OUT2"/*.txt | grep -cE '^[0-9a-f]{8}-' || true)"
DISTINCT="$(cat "$OUT2"/*.txt | grep -E '^[0-9a-f]{8}-' | sort -u | wc -l | tr -d ' ')"
STATE="$("${PSQL[@]}" -d "$DB" -At -c "SELECT count(*) FILTER (WHERE status = 'processing' AND locked_by = '$AGENT' AND attempt_count = 1) FROM public.tally_sync_queue")"
echo "   $N simultaneous polls for $JOBS jobs -> claims=$CLAIMED distinct=$DISTINCT processing_once=$STATE"
if [ "$CLAIMED" != "$JOBS" ] || [ "$DISTINCT" != "$JOBS" ] || [ "$STATE" != "$JOBS" ]; then
  echo "FAIL 14  every job must be claimed exactly once"
  cat "$OUT2"/*.txt
  exit 1
fi
echo "PASS 14  concurrent polls: every job is claimed exactly once"

echo "== Connection monitoring on the hardened database"
export PGOPTIONS="-c client_min_messages=warning"
"${PSQL[@]}" -d "$DB" -c "DELETE FROM public.user_profiles" -c "DELETE FROM public.tally_agents" \
  -c "INSERT INTO public.security_profiles (id, name, is_system) VALUES ('33333333-0000-0000-0000-000000000003', 'Monitoring admin', true)" \
  -c "INSERT INTO public.user_profiles VALUES ('11111111-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000003')"
"${PSQL[@]}" -d "$DB" -f "$HERE/04_connection_setup.sql" >/dev/null
for i in 1 2; do "${PSQL[@]}" -d "$DB" -f "$MIGRATIONS/20261215200000_tally_connection_monitoring.sql" >/dev/null; done
for i in 1 2; do "${PSQL[@]}" -d "$DB" -f "$MIGRATIONS/20261215220000_tally_alerts_live.sql" >/dev/null; done
unset PGOPTIONS
"${PSQL[@]}" -d "$DB" -f "$HERE/04_connection_tests.sql" 2>&1 | sed -E 's/^psql:[^ ]+ NOTICE:  //'

echo "== ALL TALLY SECURITY AND MVP BACKEND SCENARIOS PASSED (local PostgreSQL only; nothing was run against Supabase)"
