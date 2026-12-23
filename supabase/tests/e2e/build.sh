#!/usr/bin/env bash
# Builds the app for the browser tests (mode "e2e", folder dist-e2e): the
# same app, but talking to the LOCAL Supabase that start.sh prepared. The
# local address and key are read from the Supabase tool and passed to the
# build in the environment only; vite.config.ts refuses any address that is
# not on this PC and checks that the build no longer names the live backend.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO"
eval "$(npx --no-install supabase --workdir supabase/tests/e2e/stack status -o env | grep -E '^(API_URL|ANON_KEY|PUBLISHABLE_KEY)=')"
export VITE_SUPABASE_URL="$API_URL"
export VITE_SUPABASE_PUBLISHABLE_KEY="${ANON_KEY:-${PUBLISHABLE_KEY:-}}"
export VITE_SUPABASE_PROJECT_ID="local-e2e"
npx --no-install vite build --mode e2e --outDir dist-e2e --emptyOutDir
