#!/usr/bin/env bash
# Prints, one per line and in order, the files applied ON TOP OF the live
# structure copy (live-structure-2026-12-18.sql) to make a test database look
# like the live database today. Used by supabase/tests/qa/run.sh (database
# tests) and supabase/tests/e2e/start.sh (browser tests).
#   1. supabase/staging-sync/*.sql, applied to live on 18 Dec 2026
#   2. supabase/migrations/ from FIRST_NEW_MIGRATION on (the migration check)
#   3. supabase/live-fixes/applied/*.sql, fixes applied to live by hand
#   4. with QA_PENDING_FIXES=1 only: supabase/live-fixes/*.sql (not yet live)
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# The first migration file that is not in the live structure copy.
FIRST_NEW_MIGRATION="20261218120000"
shopt -s nullglob
for part in 1_structure 2a_functions 2b_functions 2c_functions 2d_functions 3_triggers_access 4_settings_jobs; do
  echo "$REPO/supabase/staging-sync/$part.sql"
done
for file in "$REPO"/supabase/migrations/*.sql; do
  name="${file##*/}"
  if [[ ! "${name:0:14}" < "$FIRST_NEW_MIGRATION" ]]; then echo "$file"; fi
done
for file in "$REPO"/supabase/live-fixes/applied/*.sql; do echo "$file"; done
if [ "${QA_PENDING_FIXES:-}" = "1" ]; then
  for file in "$REPO"/supabase/live-fixes/*.sql; do echo "$file"; done
fi
