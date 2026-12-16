# Tally functions for the hardened database

These functions need the Tally security hardening migration. On a database
without it every request fails with `agent_lookup_failed`, and the connector
stops synchronising.

They are kept outside `supabase/functions/` on purpose: Lovable deploys
everything in that folder to the live project after a push to the connected
branch. On 16 December 2026 that replaced the working functions.

When the hardening migration is applied, in the same step:

1. Copy these folders over the ones in `supabase/functions/`.
2. Remove `supabase/functions/_shared/tally-classic/`.
3. Deploy, and check that the connector polls.
