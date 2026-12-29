#!/usr/bin/env bash
# Tests 20261215160000_tally_ledger_detail_sync.sql, 20261215180000_tally_order_payment_sync.sql,
# 20261215200000_tally_connection_monitoring.sql, 20261215220000_tally_alerts_live.sql and 20261216140000_tally_products_parties_sync.sql on a THROWAWAY local PostgreSQL, on top of the Tally migrations the deployed (classic) cloud has.
# It never connects to Supabase. Usage:
#   PG_BIN="/c/Program Files/PostgreSQL/18/bin" bash supabase/tests/tally/run_details_local.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MIGRATIONS="$(cd "$HERE/../../migrations" && pwd)"
PG_BIN="${PG_BIN:-}"
PORT="${TALLY_TEST_PORT:-54331}"
WORK="${TALLY_TEST_DIR:-$(mktemp -d)}"
DATA="$WORK/pgdata_details"
bin() { if [ -n "$PG_BIN" ]; then echo "$PG_BIN/$1"; else echo "$1"; fi; }
PSQL=("$(bin psql)" -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$PORT" -U postgres)
cleanup() { "$(bin pg_ctl)" -D "$DATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$DATA"; }
trap cleanup EXIT
"$(bin initdb)" -D "$DATA" -U postgres -A trust -E UTF8 --no-locale --no-sync >/dev/null
# Reached over 127.0.0.1 only. No Unix socket: on Linux its default folder
# (/var/run/postgresql) belongs to the system's own PostgreSQL user.
if ! "$(bin pg_ctl)" -D "$DATA" -o "-p $PORT -c listen_addresses=127.0.0.1 -c fsync=off -c unix_socket_directories=" -l "$WORK/pg_details.log" -w start >/dev/null; then
  echo "FAILED to start the test database:"; tail -5 "$WORK/pg_details.log" 2>/dev/null
  exit 1
fi
"${PSQL[@]}" -d postgres -c "CREATE DATABASE tally_test"
export PGOPTIONS="-c client_min_messages=warning"
"${PSQL[@]}" -d tally_test -f "$HERE/00_local_harness.sql"
for f in $(ls "$MIGRATIONS" | grep -E '^(20261210065241|20261210065412|20261210070059)_' | sort); do "${PSQL[@]}" -d tally_test -f "$MIGRATIONS/$f" >/dev/null; done
# The columns of the real retailers table this migration touches, and rows that exist before it.
"${PSQL[@]}" -d tally_test >/dev/null <<'SQL'
ALTER TABLE public.retailers ADD COLUMN beat_id text NOT NULL, ADD COLUMN address text NOT NULL, ADD COLUMN phone text, ADD COLUMN state text, ADD COLUMN gst_number text,
  ADD COLUMN contact_name text, ADD COLUMN status text, ADD COLUMN entity_type text NOT NULL DEFAULT 'retailer', ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(), ALTER COLUMN user_id SET NOT NULL;
CREATE TRIGGER update_retailers_updated_at BEFORE UPDATE ON public.retailers FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
INSERT INTO public.companies (id, name) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme');
INSERT INTO public.security_profiles (id, name, is_system) VALUES ('33333333-0000-0000-0000-000000000003', 'Admin', true);
INSERT INTO public.user_profiles VALUES ('11111111-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000003');
INSERT INTO public.tally_agents (id, tenant_id, agent_name, token_hash, status) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1', 'aaaaaaaa-0000-0000-0000-000000000001', 'PC', 'hash', 'online');
INSERT INTO public.retailers (id, user_id, beat_id, name, address, phone, updated_at)
SELECT ('00000000-0000-0000-0000-00000000000' || n)::uuid, '11111111-0000-0000-0000-000000000001', 'beat-1', name, address, phone, '2026-01-01'
FROM (VALUES (1, 'Alpha', '1 Old Road', '+91 98765 43210'), (2, 'Shared', 'Imported from TallyPrime', NULL), (3, 'Shared', 'Imported from TallyPrime', NULL), (4, 'Twin', 'x', '1'), (5, 'Twin', 'y', '2')) v (n, name, address, phone);
INSERT INTO public.tally_entity_mappings (tenant_id, mapping_type, app_key, tally_ledger_name)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001', 'RETAILER', id::text, name FROM public.retailers WHERE name IN ('Alpha', 'Shared');
SQL
for i in 1 2; do "${PSQL[@]}" -d tally_test -f "$MIGRATIONS/20261215160000_tally_ledger_detail_sync.sql" >/dev/null; done
unset PGOPTIONS
"${PSQL[@]}" -d postgres -c "CREATE DATABASE tally_test_start TEMPLATE tally_test"
"${PSQL[@]}" -d tally_test -f "$HERE/02_ledger_details_tests.sql" 2>&1 | sed -E 's/^psql:[^ ]+ NOTICE:  //'
echo "All retailer detail tests passed"

# Orders and payments: a database of its own, made from the same start.
"${PSQL[@]}" -d postgres -c "CREATE DATABASE tally_test_vouchers TEMPLATE tally_test_start"
export PGOPTIONS="-c client_min_messages=warning"
"${PSQL[@]}" -d tally_test_vouchers -f "$HERE/03_orders_payments_setup.sql" >/dev/null
for i in 1 2; do "${PSQL[@]}" -d tally_test_vouchers -f "$MIGRATIONS/20261215180000_tally_order_payment_sync.sql" >/dev/null; done
unset PGOPTIONS
"${PSQL[@]}" -d postgres -c "CREATE DATABASE tally_test_vouchers_start TEMPLATE tally_test_vouchers"
"${PSQL[@]}" -d tally_test_vouchers -f "$HERE/03_orders_payments_tests.sql" 2>&1 | sed -E 's/^psql:[^ ]+ NOTICE:  //'
echo "All order and payment tests passed"

# Connection monitoring, on top of both.
"${PSQL[@]}" -d postgres -c "CREATE DATABASE tally_test_connection TEMPLATE tally_test_vouchers"
export PGOPTIONS="-c client_min_messages=warning"
"${PSQL[@]}" -d tally_test_connection -f "$HERE/04_connection_setup.sql" >/dev/null
for i in 1 2; do "${PSQL[@]}" -d tally_test_connection -f "$MIGRATIONS/20261215200000_tally_connection_monitoring.sql" >/dev/null; done
for i in 1 2; do "${PSQL[@]}" -d tally_test_connection -f "$MIGRATIONS/20261215220000_tally_alerts_live.sql" >/dev/null; done
unset PGOPTIONS
"${PSQL[@]}" -d tally_test_connection -f "$HERE/04_connection_tests.sql" 2>&1 | sed -E 's/^psql:[^ ]+ NOTICE:  //'
echo "All connection monitoring tests passed"

# Products, distributors, institutional customers and vendors, on top of everything.
"${PSQL[@]}" -d postgres -c "CREATE DATABASE tally_test_masters TEMPLATE tally_test_vouchers_start"
export PGOPTIONS="-c client_min_messages=warning"
"${PSQL[@]}" -d tally_test_masters -f "$HERE/05_products_parties_setup.sql" >/dev/null
for i in 1 2; do "${PSQL[@]}" -d tally_test_masters -f "$MIGRATIONS/20261216140000_tally_products_parties_sync.sql" -f "$MIGRATIONS/20261217110000_tally_hsn_keeps_tax_bracket.sql" >/dev/null; done
unset PGOPTIONS
"${PSQL[@]}" -d tally_test_masters -f "$HERE/05_products_parties_tests.sql" 2>&1 | sed -E 's/^psql:[^ ]+ NOTICE:  //'
echo "All product and party tests passed"
