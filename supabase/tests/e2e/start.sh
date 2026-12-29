#!/usr/bin/env bash
# =====================================================================
# Starts the LOCAL Supabase for the browser tests (Docker, 127.0.0.1 only)
# and gives it the structure of QuickApp's live database plus invented test
# records. It never connects to a hosted project: the Supabase tool runs
# with its own settings in supabase/tests/e2e/stack/ (never linked), and
# every database command goes to the address that tool reports, which must
# be 127.0.0.1.
#
# Steps: start (or reset) the local Supabase; prepare.sql (stand-ins for
# scheduled jobs and outgoing web calls); the live structure copy without its
# storage tables (the local Supabase has its own); the files that
# supabase/tests/qa/structure-files.sh lists; then the test users
# (seed-users.mjs) and invented records (seed.sql).
#
# Requirements: Docker running, PostgreSQL client (psql) 17 or newer, and
# npm packages installed (npm install --legacy-peer-deps).
# Usage:
#   PG_BIN="/c/Program Files/PostgreSQL/18/bin" bash supabase/tests/e2e/start.sh
#   QA_PENDING_FIXES=1 ... start.sh   (also apply fixes not yet live)
# Stop it with: npx supabase stop --workdir supabase/tests/e2e/stack
# =====================================================================
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
PG_BIN="${PG_BIN:-}"
bin() { if [ -n "$PG_BIN" ]; then echo "$PG_BIN/$1"; else echo "$1"; fi; }
supa() { (cd "$REPO" && npx --no-install supabase --workdir supabase/tests/e2e/stack "$@"); }

# The Tally connector's server functions run in the local Supabase too: a
# fresh copy of them and of their shared code, nothing else.
rm -rf "$HERE/stack/supabase/functions"
mkdir -p "$HERE/stack/supabase/functions"
cp -r "$REPO/supabase/functions/_shared" "$HERE/stack/supabase/functions/_shared"
for fn in "$REPO"/supabase/functions/tally-*; do cp -r "$fn" "$HERE/stack/supabase/functions/"; done

echo "== Starting the local Supabase"
supa start > /dev/null
# A fresh, empty database every time (the settings switch migrations and seed off).
supa db reset --no-seed > "${TMPDIR:-/tmp}/e2e-reset.log" 2>&1 || { echo "FAILED to reset the local database:"; tail -5 "${TMPDIR:-/tmp}/e2e-reset.log"; exit 1; }

# The local addresses and keys, kept in this shell only; never printed.
eval "$(supa status -o env | grep -E '^(API_URL|DB_URL)=')"
case "$DB_URL" in
  postgresql://*@127.0.0.1:*|postgresql://*@localhost:*) ;;
  *) echo "Refusing: the database address is not on this PC."; exit 1 ;;
esac
case "$API_URL" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *) echo "Refusing: the API address is not on this PC."; exit 1 ;;
esac

PSQL=("$(bin psql)" -X -q -v ON_ERROR_STOP=1 "$DB_URL")
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
apply() {
  if ! "${PSQL[@]}" -f "$2" > "$WORK/apply.log" 2>&1; then
    echo "FAILED to apply $1:"
    grep -m5 -E "ERROR|FATAL" "$WORK/apply.log" || tail -5 "$WORK/apply.log"
    exit 1
  fi
  echo "   applied $1"
}

apply "stand-ins (prepare.sql)" "$HERE/prepare.sql"
# The local Supabase has its own storage tables: keep only the access rules
# (policies) of the storage part of the live structure.
node "$HERE/without-storage-tables.mjs" "$REPO/supabase/tests/qa/live-structure-2026-12-18.sql" "$WORK/structure.sql"
apply "live structure (18 Dec 2026)" "$WORK/structure.sql"
while IFS= read -r file; do
  label="${file#"$REPO"/supabase/}"
  apply "${label%.sql}" "$file"
done < <(bash "$REPO/supabase/tests/qa/structure-files.sh")

# The test users first (their ids are needed by seed.sql); passwords go to
# the git-ignored supabase/tests/e2e/.auth/users.json only.
eval "$(cd "$REPO" && node "$HERE/seed-users.mjs" | grep -E '^E2E_[A-Z0-9]+_ID=[0-9a-f-]+$')"
if ! "${PSQL[@]}" -v rep_id="$E2E_REP_ID" -v rep2_id="$E2E_REP2_ID" -f "$HERE/seed.sql" > "$WORK/apply.log" 2>&1; then
  echo "FAILED to apply seed.sql:"; grep -m5 -E "ERROR|FATAL" "$WORK/apply.log"; exit 1
fi
echo "   applied invented records (seed.sql)"
"${PSQL[@]}" -c "NOTIFY pgrst, 'reload schema'" > /dev/null
echo "== Local Supabase ready at $API_URL"
