#!/usr/bin/env bash
# =====================================================================
# Database tests on a THROWAWAY local PostgreSQL database with the structure
# of QuickApp's live database. It never connects to Supabase or to any
# existing database: it creates its own cluster in a temporary folder on its
# own port, builds the database, runs the tests and deletes everything.
#
# The database is built from:
#   1. 00_harness.sql                 Supabase-shaped surroundings (stand-ins)
#   2. live-structure-2026-12-18.sql  the live structure on 18 Dec 2026
#   3. the files structure-files.sh lists: the staging-sync files, every
#      newer migration (the migration check: a migration that does not apply
#      fails the run), fixes applied to live, and with QA_PENDING_FIXES=1 the
#      fixes not applied yet, to prove them. Without it the database is as
#      live is today.
# Then every tests/*.sql runs; each test file works in its own transaction
# and rolls it back, so the tests do not depend on each other.
#
# Requirements: PostgreSQL 18 client and server binaries (initdb, pg_ctl,
# psql) with pg_trgm and pgcrypto. Nothing is installed or downloaded.
#
# Usage (Git Bash on Windows, or any POSIX shell):
#   PG_BIN="/c/Program Files/PostgreSQL/18/bin" bash supabase/tests/qa/run.sh
#   ... run.sh tests/10_distributor_isolation.sql   (only the files named)
#   QA_KEEP=1 ... run.sh   (leave the database running afterwards, to look around)
#   QA_PENDING_FIXES=1 ... run.sh   (also apply the pending fixes, see step 3)
# =====================================================================
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
PG_BIN="${PG_BIN:-}"
PORT="${QA_TEST_PORT:-54331}"
WORK="${QA_TEST_DIR:-$(mktemp -d)}"
DATA="$WORK/pgdata"
DB="qa_test"

bin() { if [ -n "$PG_BIN" ]; then echo "$PG_BIN/$1"; else echo "$1"; fi; }
PSQL=("$(bin psql)" -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$PORT" -U postgres)
cleanup() {
  if [ "${QA_KEEP:-}" = "1" ]; then
    echo "Left running: database $DB on 127.0.0.1:$PORT (user postgres). Stop it with:"
    echo "  \"$(bin pg_ctl)\" -D \"$DATA\" -m immediate stop"
    return
  fi
  "$(bin pg_ctl)" -D "$DATA" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$DATA" "$WORK/server.log"
}
trap cleanup EXIT

echo "== Building the test database (port $PORT)"
"$(bin initdb)" -D "$DATA" -U postgres -A trust -E UTF8 --no-locale --no-sync >/dev/null
# Reached over 127.0.0.1 only. No Unix socket: on Linux its default folder
# (/var/run/postgresql) belongs to the system's own PostgreSQL user.
if ! "$(bin pg_ctl)" -D "$DATA" -o "-p $PORT -c listen_addresses=127.0.0.1 -c fsync=off -c unix_socket_directories=" -l "$WORK/server.log" -w start </dev/null >/dev/null 2>&1; then
  echo "FAILED to start the test database:"; tail -5 "$WORK/server.log" 2>/dev/null
  exit 1
fi
"${PSQL[@]}" -d postgres -c "CREATE DATABASE $DB" >/dev/null

apply() {
  local label="$1" file="$2"
  if ! "${PSQL[@]}" -d "$DB" -f "$file" > "$WORK/apply.log" 2>&1; then
    echo "FAILED to apply $label:"
    grep -m5 -E "ERROR|FATAL" "$WORK/apply.log" || tail -5 "$WORK/apply.log"
    exit 1
  fi
  echo "   applied $label"
}
apply "harness" "$HERE/00_harness.sql"
apply "live structure (18 Dec 2026)" "$HERE/live-structure-2026-12-18.sql"
while IFS= read -r file; do
  label="${file#"$REPO"/supabase/}"
  apply "${label%.sql}" "$file"
done < <(bash "$HERE/structure-files.sh")
shopt -s nullglob

if [ "$#" -gt 0 ]; then tests=("$@"); else tests=("$HERE"/tests/*.sql); fi
failed=0
for t in "${tests[@]}"; do
  [ -f "$t" ] || t="$HERE/$t"
  name="$(basename "$t")"
  if "${PSQL[@]}" -d "$DB" -f "$t" > "$WORK/test.log" 2>&1; then
    echo "PASS $name"
    grep -E "NOTICE:  " "$WORK/test.log" | sed -E 's/^.*NOTICE:  /     /' || true
  else
    echo "FAIL $name"
    grep -E "NOTICE:  |ERROR|DETAIL|HINT" "$WORK/test.log" | sed -E 's/^psql:[^:]*:[0-9]+: //; s/^.*NOTICE:  //; s/^/     /' | head -40
    failed=$((failed + 1))
  fi
done
echo "== $(( ${#tests[@]} - failed )) of ${#tests[@]} test file(s) passed"
[ "$failed" -eq 0 ]
