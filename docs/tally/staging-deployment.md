# Tally connector — staging deployment sequence

Prepared 2026-12-10. **Nothing in this document has been executed.** No
migration has been applied to a hosted database and no Edge Function has been
deployed. Commands are for the person doing the deployment; `<project-ref>`
stands for the target Supabase project.

## 0. Decisions to make first

1. **Which project is "staging"?** The repository points at one Supabase
   project (`supabase/config.toml`, `.env`). No separate staging project is
   visible. Options, safest first: a Supabase preview branch; a separate
   staging project; the existing project in a quiet window. The Tally change
   only adds Tally tables, columns and functions; `PULL_MASTERS` writes only
   `tally_masters_cache`.
2. **Who deploys: Supabase CLI or Lovable?** Use one path only, so the
   migration history does not drift. The steps below are written for the CLI.
3. Take a database backup (or confirm point-in-time recovery) before step 2.
   There is no down-migration.

## 1. Read-only checks before changing anything

```bash
supabase migration list --linked
```

- Note which of the five Tally migrations (section 2) the remote already has.
- **If any non-Tally migration is listed as local-only, stop.** `db push`
  would apply it too.

In the SQL editor (read-only):

```sql
select count(*) from public.companies;                              -- expected: 1
select to_regprocedure('public.is_system_admin(uuid)') is not null; -- true
select to_regprocedure('public.update_updated_at_column()') is not null; -- true
select exists (select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace
               where e.extname = 'pgcrypto' and n.nspname = 'extensions');  -- true
-- Only if the tally tables already exist:
select tenant_id, count(*) filter (where revoked_at is null) as active_agents
from public.tally_agents group by 1;   -- more than 1 active: the extra ones get revoked in step 2
select status, count(*) from public.tally_sync_queue group by 1; -- existing rows become 'legacy' and are never delivered
```

## 2. Migrations, in this order

| # | File | What it does |
|---|------|--------------|
| 1 | `20261210065241_f7b0c602-….sql` | Tables `tally_agents`, `tally_masters_cache`, `tally_entity_mappings`, `tally_sync_queue`, RLS, first functions |
| 2 | `20261210065412_e7f8f13a-….sql` | Pairing function and policy corrections |
| 3 | `20261210070059_67197ece-….sql` | Table grants |
| 4 | `20261210130000_tally_security_hardening.sql` | Hashed credentials, pairing attempts, queue `origin`, admin-only RPCs |
| 5 | `20261210140000_tally_mvp_backend.sql` | Company GUID binding, heartbeat, per-agent claims, retries, batching, `PULL_MASTERS` only |

```bash
supabase db push --linked --dry-run   # review: only the pending Tally files may be listed
supabase db push --linked
```

Migrations 4 and 5 are idempotent and keep existing rows (tested locally on a
throwaway PostgreSQL). Migration 5 **revokes** (does not delete) all but one
active agent per tenant.

## 3. Database permissions (set by the migrations; verify, do not grant by hand)

- Edge Functions use the service role. `service_role` may execute:
  `tally_redeem_pairing_code`, `tally_authenticate_agent`,
  `tally_agent_heartbeat`, `tally_claim_agent_jobs`, `tally_submit_job_records`,
  `tally_ack_agent_job`, `tally_enqueue_manual_command`,
  `tally_enqueue_product_event`.
- `authenticated` may execute only `tally_generate_agent_pairing`,
  `tally_revoke_agent_credentials`, `tally_retry_failed_jobs`; each checks
  `is_system_admin(auth.uid())` itself.
- Nobody but the function owner may execute `tally_cache_master_records`,
  `tally_apply_record_to_core`, `tally_lock_claimed_job`.
- `anon` has no access to any Tally table or function.
- The person testing must be a system administrator
  (`user_profiles.profile_id` → `security_profiles.is_system = true`).

```sql
select p.proname,
       has_function_privilege('anon', p.oid, 'execute')          as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
       has_function_privilege('service_role', p.oid, 'execute')  as service_role
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like 'tally\_%' order by 1;
-- anon must be false on every row.
select indexname from pg_indexes where indexname = 'tally_agents_one_active_per_tenant_idx';
```

## 4. Edge Functions (five)

```bash
supabase functions deploy tally-agent-pair tally-agent-heartbeat tally-agent-poll tally-agent-ack tally-enqueue --project-ref <project-ref>
```

- All five need `verify_jwt = false` (already in `supabase/config.toml`). The
  four agent functions authenticate the device token in code; `tally-enqueue`
  verifies the user's session and system-administrator status in code. If the
  gateway verifies JWTs, the agent gets HTTP 401 from the gateway on every call.
- Each function bundles `supabase/functions/_shared/tally/*`.
- These functions have **never been executed** (no Deno locally). Watch the
  function logs during the first calls.

Smoke checks (no credentials involved):

```bash
curl -s -X POST https://<project-ref>.supabase.co/functions/v1/tally-agent-pair -H "Content-Type: application/json" -d '{"pairing_code":"TALLY-000000000000"}'
# expected: HTTP 401 {"error":"Pairing code is invalid or has expired","code":"invalid_pairing_code"}
curl -s -X POST https://<project-ref>.supabase.co/functions/v1/tally-agent-heartbeat -H "Content-Type: application/json" -d '{"tally_status":"disconnected"}'
# expected: HTTP 401 {"error":"Invalid or revoked agent token","code":"invalid_agent_token"}
```

Each bad pairing attempt counts toward the rate limit (5 per 15 minutes per
caller address): run the first check once.

## 5. Environment variables (names only)

- Edge Functions, provided by the platform, nothing new to set:
  `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`.
- Frontend build, existing: `VITE_SUPABASE_URL`,
  `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID`.
- Windows agent (`config.json` or environment): `QTC_SUPABASE_URL` (required),
  `QTC_SUPABASE_ANON_KEY` (optional), `QTC_TALLY_PORT`, `QTC_TALLY_COMPANY`,
  `QTC_DATA_DIR`, `QTC_LOG_LEVEL`. The device token is never an environment
  variable.

No new secret is required.

## 6. Regenerate Supabase types

`src/integrations/supabase/types.ts` was edited by hand for the new columns
and functions. After step 2:

```bash
supabase gen types typescript --project-id <project-ref> --schema public > src/integrations/supabase/types.ts
```

Review the diff (it should only confirm the hand edits), then type-check the
frontend (needs `npm ci`, which has not been run locally).

## 7. Frontend

- The Admin page is `/admin/connectors` (`src/pages/admin/TallyConnector.tsx`).
- Deploy it **after** steps 2 and 4 and as close to them as possible: the new
  page expects the new `tally_generate_agent_pairing` result (pairing code
  only) and the new agent columns; the old page does not work with the new
  functions.
- It has not been built or type-checked locally (no `node_modules`).

## 8. Rollback

- Edge Functions: redeploy the previous version.
- Database: additive only (new columns, tables, index; functions replaced).
  There is no rollback script; restore from the backup taken in section 0 if
  the schema must be reverted.
- Agent: `node src/cli.ts unpair` on the computer, and "Revoke credentials" in
  the Admin page.
