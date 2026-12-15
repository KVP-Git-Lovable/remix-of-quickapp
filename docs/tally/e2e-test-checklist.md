# Tally connector — first end-to-end test checklist

Prepared 2026-12-10; not yet run. Do the staging deployment first
(`staging-deployment.md`). SQL below is read-only and is run in the Supabase
SQL editor by an administrator. Do not paste pairing codes, tokens or real
company data into tickets or chats.

Agent commands are run in `tally-agent/` on the Windows computer that runs
TallyPrime.

## Preparation

- [ ] TallyPrime is open with exactly one company, and no dialog or error
      window is showing (an open error window stops TallyPrime answering).
- [ ] `%APPDATA%\QuickAppTallyConnector\config.json` contains `supabaseUrl`
      for the staging project.
- [ ] `node --test "test/**/*.test.ts"` passes.
- [ ] `node src/cli.ts probe` exits 0. Note the company GUID and the master
      counts it prints: they are the expected values below.
- [ ] You are signed in to QuickApp as a system administrator.

## Sequence

| # | Step | Action | Expected | Check |
|---|------|--------|----------|-------|
| 1 | Generate pairing code | Admin > `/admin/connectors` > "Generate pairing code" | Dialog shows one `TALLY-XXXXXXXXXXXX` code and its expiry; no token is shown | Q1: `has_code = true`; for a first-time agent also `status = pending_pair`, `has_token = false` |
| 2 | Pair the agent | `node src/cli.ts pair`, type the code | "Paired. Agent <id>…"; exit code 0; the token is not printed | Q1: `has_code = false`, `has_token = true`, `paired_at` set |
| 3 | Credential storage | PowerShell checks P1 below | `credential.dat` exists with scheme `windows-dpapi-user`; no plaintext token in any file | P1 prints nothing for the token search |
| 4 | Heartbeat | `node src/cli.ts run` (leave running) | Log: "QuickApp connection: online", "TallyPrime connection: connected" | Q2: `last_heartbeat_at` within 30 s, `tally_status = connected`, `agent_version = 0.1.0` |
| 5 | Company GUID binding | — | Admin page shows Online, the company name and "connected" | Q2: `tally_company_guid` equals the GUID from `probe` |
| 6 | Queue PULL_MASTERS | Admin > "Pull Masters Now" | Toast "Master pull queued" | Q3: newest row `PULL_MASTERS`, `origin = admin_manual`, `status = pending`, `attempt_count = 0`, `max_attempts = 3` |
| 7 | Retrieve the job | wait up to 30 s | Agent log: "Processing job … attempt 1" | Q3 (if caught in time): `status = processing`, `locked_by` = agent id, `attempt_count = 1` |
| 8 | Request masters | — | No warning lines in the agent log; TallyPrime shows no error window | Agent log has no "could not read from TallyPrime" |
| 9 | Submit in batches | — | Up to 500 records per call. **With 500 records or fewer there is only the final call**; batching is exercised only by a company with more than 500 masters | Edge Function log for `tally-agent-ack`: one call per batch, all HTTP 200 |
| 10 | Acknowledge | — | Agent log: "Job finished … status synced, snapshotComplete true" | Q3: `status = synced`, `synced_at` set, `records_received` = record count from `probe`, `error_message` null |
| 11 | Records in cache | — | Counts per type equal the `probe` counts (ledgers split into LEDGER and TAX_LEDGER; groups are not stored) | Q4 totals = `records_received`; Q5 returns 0 |
| 12 | Admin Panel result | Reload `/admin/connectors` | Queue row "synced" with "N records received"; masters appear in the mapping choices; agent card Online / connected | Visual |

### Q1 — agent credentials (SQL editor)

```sql
select id, status, paired_at, revoked_at,
       pairing_code_hash is not null as has_code,
       token_hash is not null        as has_token,
       pairing_code is null          as no_plaintext_code
from public.tally_agents order by created_at desc limit 3;
```

### Q2 — heartbeat and company binding

```sql
select status, tally_status, tally_company_guid, company_name, agent_version,
       last_heartbeat_at, now() - last_heartbeat_at as age, last_error
from public.tally_agents where revoked_at is null;
```

### Q3 — the job

```sql
select id, record_type, origin, status, attempt_count, max_attempts, locked_by,
       records_received, next_attempt_at, synced_at, error_message,
       tally_response -> 'server_summary' as server_summary
from public.tally_sync_queue order by created_at desc limit 3;
```

### Q4 — cached masters

```sql
select master_type, count(*) from public.tally_masters_cache group by 1 order by 1;
```

### Q5 — every cached row belongs to this pull (after a complete snapshot)

```sql
select count(*) from public.tally_masters_cache mc
where mc.last_seen_job_id is distinct from
      (select id from public.tally_sync_queue where status = 'synced' order by synced_at desc limit 1);
```

### P1 — credential storage (PowerShell, on the agent computer)

```powershell
Get-Content "$env:APPDATA\QuickAppTallyConnector\credential.dat" | Select-String '"scheme"'
```

```powershell
Get-ChildItem "$env:APPDATA\QuickAppTallyConnector" -Recurse -File | Select-String -Pattern 'tally_agent_[0-9a-f]{64}'
```

The second command must print nothing.

## Pass criteria

All twelve rows pass, the job is `synced` on attempt 1, and Q4/Q5 agree with
`probe`.

## If something fails

- Agent prints `QuickApp returned HTTP 401` on every call: the functions were
  deployed with JWT verification on.
- `invalid_pairing_code`: the code expired, was used, or was replaced by a
  newer one. Five wrong attempts lock pairing from that address for 15 minutes.
- Agent status `disconnected` while TallyPrime is open: look for an error
  window in TallyPrime and close it.
- Job goes back to `pending` with `next_attempt_at`: read `error_message` in
  Q3; it is retried up to 3 attempts, then use "Retry" in the Admin page.
- `company_mismatch`: a different company is open than the one bound at step 5.
  Re-pair to bind another company.

## Follow-up checks (after the main sequence passes)

- [ ] Close TallyPrime: within 30 s the Admin page shows "disconnected"; the
      agent keeps running; re-open and it returns to "connected".
- [ ] Queue a pull while TallyPrime is closed: the job stays `pending` and is
      not consumed; it completes after TallyPrime is opened.
- [ ] Stop and restart the agent (`run`): it resumes without pairing again.
- [ ] "Revoke credentials": the agent logs that it must be paired again, stops,
      and `credential.dat` is removed.
- [ ] A company with more than 500 masters, units, and ledgers under
      "Duties & Taxes" (covers batching, unit records and tax ledgers).
