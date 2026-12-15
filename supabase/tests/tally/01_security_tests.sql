-- =====================================================================
-- Tally Connector - security + MVP backend tests (local PostgreSQL only).
-- Run through run_local.sh. Each DO block is one numbered scenario; a failed
-- ASSERT aborts the run (ON_ERROR_STOP) so "PASS" lines are real passes.
-- =====================================================================
\set ON_ERROR_STOP on
\set QUIET on
SET client_min_messages = notice;

-- ---------- Fixtures ----------
--   tenant A  = aaaaaaaa-0000-0000-0000-000000000001
--   tenant B  = bbbbbbbb-0000-0000-0000-000000000001
--   admin     = 11111111-0000-0000-0000-000000000001 (System Administrator profile)
--   ordinary  = 22222222-0000-0000-0000-000000000001 (non-system profile)
--   no profile= 33333333-0000-0000-0000-000000000001
INSERT INTO public.companies (id, name) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Tenant A');
INSERT INTO public.security_profiles (id, name, is_system) VALUES
  ('5a000000-0000-0000-0000-000000000001', 'System Administrator', true),
  ('5a000000-0000-0000-0000-000000000002', 'Sales Rep', false);
INSERT INTO public.user_profiles (user_id, profile_id) VALUES
  ('11111111-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001'),
  ('22222222-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000002');
INSERT INTO public.products (id, name, closing_stock, updated_at) VALUES
  ('d0000000-0000-0000-0000-000000000001', 'Widget', 10, now() - interval '1 day');
INSERT INTO public.retailers (id, user_id, name, pending_amount, updated_at) VALUES
  ('e0000000-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001', 'Retailer One', 0, now() - interval '1 day');

-- Helpers (test-only; a real schema so they stay callable after SET ROLE).
CREATE SCHEMA tally_test;
GRANT USAGE ON SCHEMA tally_test TO anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION tally_test.h(p text) RETURNS text LANGUAGE sql AS $$
  SELECT encode(extensions.digest(p, 'sha256'), 'hex');
$$;
CREATE OR REPLACE FUNCTION tally_test.as_user(p uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', COALESCE(p::text, ''), false);
$$;
-- Returns the SQLSTATE raised by a statement, or 'OK'.
CREATE OR REPLACE FUNCTION tally_test.state_of(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN 'OK';
EXCEPTION WHEN others THEN
  RETURN SQLSTATE;
END;
$$;
-- Admin generates a code, a device redeems it with the given (plaintext) token.
CREATE OR REPLACE FUNCTION tally_test.pair(p_tenant uuid, p_token text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_code text; r jsonb;
BEGIN
  PERFORM tally_test.as_user('11111111-0000-0000-0000-000000000001');
  SELECT g.pairing_code INTO v_code FROM public.tally_generate_agent_pairing(p_tenant, 'Test agent') g;
  PERFORM tally_test.as_user(NULL);
  r := public.tally_redeem_pairing_code(tally_test.h(v_code), tally_test.h(p_token), 'pair-' || p_token, NULL, NULL, '0.1.0');
  ASSERT r->>'result' = 'paired', format('pairing failed: %s', r);
  RETURN (r->>'agent_id')::uuid;
END;
$$;
CREATE OR REPLACE FUNCTION tally_test.active_agents(p_tenant uuid) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM public.tally_agents WHERE tenant_id = p_tenant AND revoked_at IS NULL;
$$;

-- =====================================================================
-- 1. Unauthorized users cannot enqueue jobs
-- =====================================================================
DO $$
BEGIN
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_manual_command(
    '22222222-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'k-ordinary')$q$) = '42501',
    'ordinary authenticated user must be refused';
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_manual_command(
    '33333333-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'k-noprofile')$q$) = '42501',
    'user without a profile must be refused';
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_manual_command(
    NULL, 'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'k-null')$q$) = '42501',
    'missing user must be refused';
  ASSERT (SELECT count(*) FROM public.tally_sync_queue) = 0, 'no job may have been created';

  -- The browser role cannot reach the queue or the service-only functions at all.
  SET LOCAL ROLE authenticated;
  ASSERT tally_test.state_of($q$INSERT INTO public.tally_sync_queue (tenant_id, direction, record_type, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'APP_TO_TALLY', 'INVOICE', 'direct')$q$) = '42501',
    'direct INSERT into the queue must be denied to browser sessions';
  ASSERT tally_test.state_of($q$UPDATE public.tally_sync_queue SET status = 'synced'$q$) = '42501',
    'direct UPDATE of the queue must be denied to browser sessions';
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_manual_command(
    '11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'k-direct')$q$) = '42501',
    'browser sessions may not call the enqueue function directly (they could pass any user id)';
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_product_event(
    'aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'APP_TO_TALLY', 'INVOICE', 'k-direct2')$q$) = '42501',
    'browser sessions may not call the product-event pathway';
  RESET ROLE;
  RAISE NOTICE 'PASS  1  unauthorized users cannot enqueue jobs';
END;
$$;

-- =====================================================================
-- 2. PULL_MASTERS job creation (and the commands that are not available)
-- =====================================================================
DO $$
DECLARE r jsonb; r2 jsonb;
BEGIN
  r := public.tally_enqueue_manual_command(
    '11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'k-admin-1');
  ASSERT (r->>'duplicate')::boolean = false AND r->>'status' = 'pending'
     AND r->>'direction' = 'TALLY_TO_APP' AND r->>'record_type' = 'PULL_MASTERS';
  ASSERT (SELECT origin = 'admin_manual' AND created_by = '11111111-0000-0000-0000-000000000001'
                 AND source_product = 'quickapp' AND attempt_count = 0 AND max_attempts = 3
                 AND payload ? 'requested_at' AND NOT (payload ? 'voucher')
          FROM public.tally_sync_queue WHERE id = (r->>'id')::uuid),
    'job must record who enqueued it, carry a server-built payload and a bounded attempt budget';

  -- Same key again is idempotent.
  r2 := public.tally_enqueue_manual_command(
    '11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'k-admin-1');
  ASSERT (r2->>'duplicate')::boolean = true AND r2->>'id' = r->>'id', 'duplicate key must return the existing job';

  -- A second click (new key) while the first pull is still waiting does not stack another job.
  r2 := public.tally_enqueue_manual_command(
    '11111111-0000-0000-0000-000000000001', NULL, 'PULL_MASTERS', 'k-admin-1b');
  ASSERT (r2->>'duplicate')::boolean = true AND r2->>'id' = r->>'id', 'an unfinished pull is reused';
  ASSERT r2->>'tenant_id' = 'aaaaaaaa-0000-0000-0000-000000000001', 'single-company workspace: tenant may be omitted';
  ASSERT (SELECT count(*) FROM public.tally_sync_queue) = 1;

  -- Deferred / undefined commands can never be queued.
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_manual_command(
    '11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'RUN_SYNC', 'k-admin-2')$q$) = 'TL004',
    'RUN_SYNC must be refused';
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_manual_command(
    '11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_OUTSTANDING', 'k-admin-3')$q$) = 'TL004',
    'PULL_OUTSTANDING is deferred';
  -- Even an administrator cannot push financial records or free-form types here.
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_manual_command(
    '11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'INVOICE', 'k-admin-4')$q$) = '22023';
  ASSERT (SELECT count(*) FROM public.tally_sync_queue) = 1, 'refused commands leave nothing in the queue';

  -- Retry RPC is admin-only.
  PERFORM tally_test.as_user('22222222-0000-0000-0000-000000000001');
  ASSERT tally_test.state_of($q$SELECT public.tally_retry_failed_jobs('aaaaaaaa-0000-0000-0000-000000000001')$q$) = '42501';
  PERFORM tally_test.as_user('11111111-0000-0000-0000-000000000001');
  ASSERT public.tally_retry_failed_jobs('aaaaaaaa-0000-0000-0000-000000000001') = 0;
  PERFORM tally_test.as_user(NULL);
  DELETE FROM public.tally_sync_queue;
  RAISE NOTICE 'PASS  2  PULL_MASTERS is queued once, audited; RUN_SYNC / PULL_OUTSTANDING are refused';
END;
$$;

-- =====================================================================
-- 3. Forged tenant IDs
-- =====================================================================
DO $$
BEGIN
  INSERT INTO public.companies (id, name) VALUES ('bbbbbbbb-0000-0000-0000-000000000001', 'Tenant B');

  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_manual_command(
    '22222222-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', 'PULL_MASTERS', 'k-forge-1')$q$) = '42501',
    'a non-admin naming another tenant must be refused';
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_manual_command(
    '11111111-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-000000000001', 'PULL_MASTERS', 'k-forge-2')$q$) = '22023',
    'a tenant id that does not exist must be refused';
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_manual_command(
    '11111111-0000-0000-0000-000000000001', NULL, 'PULL_MASTERS', 'k-forge-3')$q$) = '22023',
    'tenant must be explicit once more than one company exists';
  ASSERT tally_test.state_of($q$SELECT public.tally_enqueue_product_event(
    'cccccccc-0000-0000-0000-000000000001', 'quickapp', 'APP_TO_TALLY', 'INVOICE', 'k-forge-4')$q$) = '22023',
    'product-event pathway must also validate the tenant';

  PERFORM tally_test.as_user('22222222-0000-0000-0000-000000000001');
  ASSERT tally_test.state_of($q$SELECT * FROM public.tally_generate_agent_pairing('bbbbbbbb-0000-0000-0000-000000000001')$q$) = '42501';
  PERFORM tally_test.as_user('11111111-0000-0000-0000-000000000001');
  ASSERT tally_test.state_of($q$SELECT * FROM public.tally_generate_agent_pairing('cccccccc-0000-0000-0000-000000000001')$q$) = '22023';
  -- An agent id from another tenant cannot be used to steer pairing.
  PERFORM tally_test.as_user(NULL);
  ASSERT tally_test.state_of($q$SELECT * FROM public.tally_generate_agent_pairing('aaaaaaaa-0000-0000-0000-000000000001')$q$) = '42501',
    'no signed-in user means no pairing';
  ASSERT (SELECT count(*) FROM public.tally_agents) = 0;
  RAISE NOTICE 'PASS  3  forged, unknown and missing tenant ids are refused';
END;
$$;

-- =====================================================================
-- 4. Pairing: code only for the administrator, token only for the device
-- =====================================================================
DO $$
DECLARE g record; r jsonb; v_cols text; i integer; v_a uuid;
BEGIN
  PERFORM tally_test.as_user('11111111-0000-0000-0000-000000000001');
  SELECT * INTO g FROM public.tally_generate_agent_pairing('aaaaaaaa-0000-0000-0000-000000000001', 'Agent A');
  PERFORM tally_test.as_user(NULL);
  v_a := g.agent_id;

  -- The administrator never receives a device credential.
  SELECT string_agg(key, ',' ORDER BY key) INTO v_cols FROM jsonb_object_keys(to_jsonb(g)) key;
  ASSERT v_cols = 'agent_id,pairing_code,pairing_expires_at,replaces_connected_agent',
    format('generation must return a pairing code only, got: %s', v_cols);
  ASSERT g.replaces_connected_agent = false;
  ASSERT g.pairing_code ~ '^TALLY-[0-9A-F]{12}$', 'pairing code is TALLY- followed by 12 characters';
  ASSERT (SELECT token_hash IS NULL AND paired_at IS NULL AND status = 'pending_pair'
                 AND pairing_code IS NULL AND pairing_code_hash = tally_test.h(g.pairing_code)
                 AND pairing_expires_at BETWEEN now() + interval '14 minutes' AND now() + interval '16 minutes'
          FROM public.tally_agents WHERE id = v_a),
    'no device credential exists before pairing; only the code hash is stored; default expiry 15 minutes';

  -- An agent that has not paired cannot do anything.
  ASSERT tally_test.state_of(format($q$SELECT public.tally_agent_heartbeat(%L, 'connected', 'guid-x')$q$, v_a)) = 'P0002';
  ASSERT tally_test.state_of(format($q$SELECT * FROM public.tally_claim_agent_jobs(%L, 'guid-x')$q$, v_a)) = 'P0002';

  -- The browser role cannot read or write credential columns or call the agent protocol.
  SET LOCAL ROLE authenticated;
  ASSERT tally_test.state_of('SELECT token_hash FROM public.tally_agents') = '42501';
  ASSERT tally_test.state_of('SELECT pairing_code_hash FROM public.tally_agents') = '42501';
  ASSERT tally_test.state_of('SELECT tally_status, tally_company_guid, paired_at FROM public.tally_agents') = 'OK';
  ASSERT tally_test.state_of($q$UPDATE public.tally_agents SET token_hash = 'x'$q$) = '42501';
  ASSERT tally_test.state_of($q$UPDATE public.tally_agents SET tally_company_guid = 'x'$q$) = '42501';
  ASSERT tally_test.state_of($q$UPDATE public.tally_agents SET revoked_at = NULL$q$) = '42501';
  ASSERT tally_test.state_of($q$UPDATE public.tally_agents SET tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001'$q$) = '42501';
  ASSERT tally_test.state_of($q$SELECT public.tally_authenticate_agent('x')$q$) = '42501';
  ASSERT tally_test.state_of($q$SELECT public.tally_redeem_pairing_code('x', 'y', 'z')$q$) = '42501';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_agent_heartbeat(%L)$q$, v_a)) = '42501';
  ASSERT tally_test.state_of(format($q$SELECT * FROM public.tally_claim_agent_jobs(%L, 'g')$q$, v_a)) = '42501';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'synced')$q$, v_a, v_a)) = '42501';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_submit_job_records(%L, %L, 'g', '[]')$q$, v_a, v_a)) = '42501';
  RESET ROLE;
  -- Internal helpers are not callable even with the service role.
  SET LOCAL ROLE service_role;
  ASSERT tally_test.state_of(format($q$SELECT public.tally_apply_record_to_core(%L, 'quickapp', '{}', '{}')$q$,
    'aaaaaaaa-0000-0000-0000-000000000001')) = '42501';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_lock_claimed_job(%L, %L, 'g', true)$q$, v_a, v_a)) = '42501';
  RESET ROLE;

  -- Invalid codes: one generic result, rate limited per caller.
  r := public.tally_redeem_pairing_code(tally_test.h('TALLY-000000000000'), tally_test.h('tok-x'), 'client-bad');
  ASSERT r = '{"result": "invalid"}'::jsonb, 'unknown code must return only a generic result';
  r := public.tally_redeem_pairing_code('not-a-hash', tally_test.h('tok-x'), 'client-bad');
  ASSERT r = '{"result": "invalid"}'::jsonb, 'malformed input must look the same as an unknown code';
  FOR i IN 1..3 LOOP
    PERFORM public.tally_redeem_pairing_code(tally_test.h('guess-' || i), tally_test.h('tok-x'), 'client-bad');
  END LOOP;
  r := public.tally_redeem_pairing_code(tally_test.h(g.pairing_code), tally_test.h('tok-x'), 'client-bad');
  ASSERT r = '{"result": "rate_limited"}'::jsonb, 'a rate-limited caller is refused even with a VALID code';
  ASSERT (SELECT pairing_code_hash IS NOT NULL AND token_hash IS NULL FROM public.tally_agents WHERE id = v_a),
    'the valid code must not have been consumed by the blocked attempt';

  -- Expired code.
  UPDATE public.tally_agents SET pairing_expires_at = now() - interval '1 second' WHERE id = v_a;
  r := public.tally_redeem_pairing_code(tally_test.h(g.pairing_code), tally_test.h('tok-expired'), 'client-exp');
  ASSERT r = '{"result": "invalid"}'::jsonb, 'expired code must be refused with the same generic result';
  ASSERT public.tally_authenticate_agent(tally_test.h('tok-expired')) IS NULL, 'no credential may be issued';

  -- A fresh code (configurable expiry) pairs exactly once and reuses the same agent row.
  PERFORM tally_test.as_user('11111111-0000-0000-0000-000000000001');
  SELECT * INTO g FROM public.tally_generate_agent_pairing('aaaaaaaa-0000-0000-0000-000000000001', 'Agent A', 9000, NULL, 1);
  PERFORM tally_test.as_user(NULL);
  ASSERT g.agent_id = v_a AND g.pairing_expires_at <= now() + interval '61 seconds';
  r := public.tally_redeem_pairing_code(tally_test.h(g.pairing_code), tally_test.h('device-token-A'), 'client-A', 'Front desk PC', 9001, '0.1.0');
  ASSERT r->>'result' = 'paired' AND (r->>'agent_id')::uuid = v_a
     AND r->>'tenant_id' = 'aaaaaaaa-0000-0000-0000-000000000001', 'valid code pairs';
  ASSERT NOT (r ? 'token_hash') AND NOT (r ? 'agent_token'), 'no credential material in the database response';
  ASSERT (SELECT pairing_code_hash IS NULL AND pairing_consumed_at IS NOT NULL AND paired_at IS NOT NULL
                 AND status = 'online' AND token_hash = tally_test.h('device-token-A')
                 AND agent_name = 'Front desk PC' AND tally_port = 9001 AND agent_version = '0.1.0'
                 AND tally_company_guid IS NULL AND tally_status = 'unknown'
          FROM public.tally_agents WHERE id = v_a), 'only the token hash is stored';
  r := public.tally_redeem_pairing_code(tally_test.h(g.pairing_code), tally_test.h('device-token-A2'), 'client-A');
  ASSERT r = '{"result": "invalid"}'::jsonb, 'a consumed code cannot be reused';
  ASSERT public.tally_authenticate_agent(tally_test.h('device-token-A2')) IS NULL;
  RAISE NOTICE 'PASS  4  pairing: code-only generation, hashed storage, expiry, single use, rate limit';
END;
$$;

-- =====================================================================
-- 5. Authentication
-- =====================================================================
DO $$
DECLARE v_auth jsonb;
BEGIN
  ASSERT public.tally_authenticate_agent(tally_test.h('tally_agent_wrong')) IS NULL;
  ASSERT public.tally_authenticate_agent(NULL) IS NULL;
  ASSERT public.tally_authenticate_agent('') IS NULL;
  -- Presenting the stored hash itself (e.g. from a database leak) is not a credential.
  ASSERT public.tally_authenticate_agent(tally_test.h(tally_test.h('device-token-A'))) IS NULL;
  v_auth := public.tally_authenticate_agent(tally_test.h('device-token-A'));
  ASSERT v_auth->>'tenant_id' = 'aaaaaaaa-0000-0000-0000-000000000001';
  ASSERT NOT (v_auth ? 'token_hash') AND NOT (v_auth ? 'pairing_code_hash'),
    'authentication result never contains credential columns';
  ASSERT tally_test.state_of($q$SELECT * FROM public.tally_claim_agent_jobs('99999999-0000-0000-0000-000000000001', 'g')$q$) = 'P0002',
    'an unknown agent id cannot claim';
  ASSERT tally_test.state_of($q$SELECT public.tally_agent_heartbeat('99999999-0000-0000-0000-000000000001')$q$) = 'P0002';
  RAISE NOTICE 'PASS  5  device authentication accepts only the paired token';
END;
$$;

-- =====================================================================
-- 6. Heartbeat, Tally status and company binding by GUID
-- =====================================================================
DO $$
DECLARE v_a uuid; r jsonb; v_job uuid;
BEGIN
  SELECT id INTO v_a FROM public.tally_agents WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  v_job := (public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'hb-1')->>'id')::uuid;
  UPDATE public.tally_agents SET last_heartbeat_at = now() - interval '1 hour', status = 'offline' WHERE id = v_a;

  -- Tally not running.
  r := public.tally_agent_heartbeat(v_a, 'disconnected', NULL, NULL, '0.1.1', NULL, 'ECONNREFUSED 127.0.0.1:9000');
  ASSERT r->>'tally_status' = 'disconnected' AND r->'bound_company' = 'null'::jsonb AND (r->>'pending_jobs')::integer = 1;
  ASSERT (SELECT status = 'online' AND last_heartbeat_at > now() - interval '5 seconds' AND tally_status = 'disconnected'
                 AND last_error = 'ECONNREFUSED 127.0.0.1:9000' AND agent_version = '0.1.1' AND tally_company_guid IS NULL
          FROM public.tally_agents WHERE id = v_a);
  -- A heartbeat never claims work.
  ASSERT (SELECT status = 'pending' AND locked_by IS NULL AND attempt_count = 0 FROM public.tally_sync_queue WHERE id = v_job);

  -- "connected" without an identified company is not a connection.
  r := public.tally_agent_heartbeat(v_a, 'connected');
  ASSERT r->>'tally_status' = 'no_company' AND (SELECT tally_company_guid IS NULL FROM public.tally_agents WHERE id = v_a);
  -- Unknown status values are not stored verbatim.
  r := public.tally_agent_heartbeat(v_a, 'pwned');
  ASSERT r->>'tally_status' = 'unknown';

  -- First identified company binds the agent (by GUID).
  r := public.tally_agent_heartbeat(v_a, 'connected', 'GUID-ACME-0001', 'Acme Traders', NULL, 'TallyPrime 5.1');
  ASSERT r->>'tally_status' = 'connected' AND (r->>'company_match')::boolean
     AND r->'bound_company'->>'guid' = 'GUID-ACME-0001' AND r->'bound_company'->>'name' = 'Acme Traders';
  ASSERT (SELECT tally_company_guid = 'GUID-ACME-0001' AND company_name = 'Acme Traders' AND last_error IS NULL
                 AND tally_version = 'TallyPrime 5.1' AND agent_version = '0.1.1'
          FROM public.tally_agents WHERE id = v_a);

  -- Renaming the company in Tally keeps the binding (same GUID, compared case-insensitively).
  r := public.tally_agent_heartbeat(v_a, 'connected', 'guid-acme-0001', 'Acme Traders Pvt Ltd');
  ASSERT (r->>'company_match')::boolean AND (SELECT company_name = 'Acme Traders Pvt Ltd' FROM public.tally_agents WHERE id = v_a);

  -- A different company with the SAME NAME is still a different company.
  r := public.tally_agent_heartbeat(v_a, 'connected', 'GUID-OTHER-0002', 'Acme Traders Pvt Ltd');
  ASSERT r->>'tally_status' = 'company_mismatch' AND NOT (r->>'company_match')::boolean
     AND r->'bound_company'->>'guid' = 'GUID-ACME-0001', 'binding must not move to another GUID';
  ASSERT (SELECT tally_company_guid = 'GUID-ACME-0001' AND tally_status = 'company_mismatch' FROM public.tally_agents WHERE id = v_a);
  ASSERT tally_test.state_of(format($q$SELECT * FROM public.tally_claim_agent_jobs(%L, 'GUID-OTHER-0002', 'Acme Traders Pvt Ltd')$q$, v_a)) = 'TL001',
    'the wrong company cannot claim jobs, even with the right name';
  ASSERT tally_test.state_of(format($q$SELECT * FROM public.tally_claim_agent_jobs(%L, NULL, 'Acme Traders Pvt Ltd')$q$, v_a)) = 'TL002',
    'a company name alone is not enough to claim jobs';
  ASSERT (SELECT status = 'pending' FROM public.tally_sync_queue WHERE id = v_job);
  PERFORM public.tally_agent_heartbeat(v_a, 'connected', 'GUID-ACME-0001');
  DELETE FROM public.tally_sync_queue;
  RAISE NOTICE 'PASS  6  heartbeat records agent + Tally status and binds the company by GUID';
END;
$$;

-- =====================================================================
-- 7. One active agent per tenant; replacement pairing keeps the old agent alive
-- =====================================================================
DO $$
DECLARE v_a uuid; g1 record; g2 record; r jsonb; v_job uuid;
BEGIN
  SELECT id INTO v_a FROM public.tally_agents WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  v_job := (public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'rep-1')->>'id')::uuid;
  PERFORM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  ASSERT (SELECT locked_by = v_a AND status = 'processing' FROM public.tally_sync_queue WHERE id = v_job);

  PERFORM tally_test.as_user('11111111-0000-0000-0000-000000000001');
  SELECT * INTO g1 FROM public.tally_generate_agent_pairing('aaaaaaaa-0000-0000-0000-000000000001');
  SELECT * INTO g2 FROM public.tally_generate_agent_pairing('aaaaaaaa-0000-0000-0000-000000000001', NULL, 9000, v_a);
  PERFORM tally_test.as_user(NULL);
  ASSERT g1.agent_id = v_a AND g2.agent_id = v_a AND g1.replaces_connected_agent AND g2.replaces_connected_agent,
    'generating never creates a second agent for the tenant';
  ASSERT (SELECT count(*) FROM public.tally_agents WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1;
  ASSERT tally_test.state_of($q$INSERT INTO public.tally_agents (tenant_id, agent_name)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'Second active agent')$q$) = '23505',
    'the database itself refuses a second active agent';

  -- The connected agent is untouched while the replacement code is outstanding.
  ASSERT (public.tally_authenticate_agent(tally_test.h('device-token-A'))->>'id')::uuid = v_a, 'existing agent keeps its credential';
  r := public.tally_agent_heartbeat(v_a, 'connected', 'GUID-ACME-0001');
  ASSERT (r->>'company_match')::boolean AND (SELECT status = 'online' AND agent_name = 'Front desk PC' FROM public.tally_agents WHERE id = v_a);

  -- Only the newest code is valid.
  r := public.tally_redeem_pairing_code(tally_test.h(g1.pairing_code), tally_test.h('device-token-old-code'), 'client-rep-1');
  ASSERT r = '{"result": "invalid"}'::jsonb, 'a superseded pairing code is dead';
  ASSERT public.tally_authenticate_agent(tally_test.h('device-token-A')) IS NOT NULL, 'a failed replacement changes nothing';

  -- Successful replacement: old credential dies, new one works, same agent row, binding reset.
  r := public.tally_redeem_pairing_code(tally_test.h(g2.pairing_code), tally_test.h('device-token-A-new'), 'client-rep-2');
  ASSERT r->>'result' = 'paired' AND (r->>'agent_id')::uuid = v_a;
  ASSERT public.tally_authenticate_agent(tally_test.h('device-token-A')) IS NULL, 'replaced device is disconnected';
  ASSERT (public.tally_authenticate_agent(tally_test.h('device-token-A-new'))->>'id')::uuid = v_a;
  ASSERT (SELECT tally_company_guid IS NULL AND company_name IS NULL AND tally_status = 'unknown' FROM public.tally_agents WHERE id = v_a),
    'the new device must bind its own Tally company';
  ASSERT (SELECT status = 'pending' AND locked_by IS NULL FROM public.tally_sync_queue WHERE id = v_job),
    'work held by the replaced device returns to the queue';
  ASSERT tally_test.active_agents('aaaaaaaa-0000-0000-0000-000000000001') = 1;

  PERFORM public.tally_agent_heartbeat(v_a, 'connected', 'GUID-ACME-0001', 'Acme Traders');
  DELETE FROM public.tally_sync_queue;
  RAISE NOTICE 'PASS  7  one active agent per tenant; replacement pairing preserves the connected agent until it succeeds';
END;
$$;

-- =====================================================================
-- 8. Agent-specific job claiming and duplicate prevention
-- =====================================================================
DO $$
DECLARE v_a uuid; v_job uuid; v_other uuid; v_legacy uuid; n integer; j record;
BEGIN
  SELECT id INTO v_a FROM public.tally_agents WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  v_job := (public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'claim-1')->>'id')::uuid;
  v_other := (public.tally_enqueue_product_event('aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'APP_TO_TALLY', 'INVOICE', 'claim-inv')->>'id')::uuid;
  -- A row queued before the hardening (could have been created by any signed-in user).
  INSERT INTO public.tally_sync_queue (tenant_id, direction, record_type, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'APP_TO_TALLY', 'INVOICE', 'claim-legacy') RETURNING id INTO v_legacy;

  -- The agent only receives record types it says it can execute.
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001', NULL, 5, ARRAY['PULL_MASTERS']);
  ASSERT n = 1;
  SELECT * INTO j FROM public.tally_sync_queue WHERE id = v_job;
  ASSERT j.status = 'processing' AND j.locked_by = v_a AND j.attempt_count = 1 AND j.locked_at > now() - interval '5 seconds',
    'the claim is recorded against the authenticated agent';
  ASSERT (SELECT status = 'pending' AND locked_by IS NULL FROM public.tally_sync_queue WHERE id = v_other),
    'unsupported record types stay queued';

  -- Polling again does not hand the same job out twice.
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001', NULL, 5, ARRAY['PULL_MASTERS']);
  ASSERT n = 0, 'a job in progress is not claimed again';
  ASSERT (SELECT attempt_count = 1 FROM public.tally_sync_queue WHERE id = v_job);

  -- Without a filter the product event is claimed, the legacy row never is.
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  ASSERT n = 1 AND (SELECT locked_by = v_a FROM public.tally_sync_queue WHERE id = v_other);
  ASSERT (SELECT status = 'pending' AND locked_by IS NULL AND origin = 'legacy' FROM public.tally_sync_queue WHERE id = v_legacy),
    'pre-hardening rows are never delivered';
  PERFORM tally_test.as_user('11111111-0000-0000-0000-000000000001');
  UPDATE public.tally_sync_queue SET status = 'failed' WHERE id = v_legacy;
  ASSERT public.tally_retry_failed_jobs('aaaaaaaa-0000-0000-0000-000000000001') = 0, 'legacy rows cannot be revived by retry';
  PERFORM tally_test.as_user(NULL);

  -- Lease expiry: the job is handed out again and the attempt is counted...
  UPDATE public.tally_sync_queue SET locked_at = now() - interval '6 minutes' WHERE id = v_job;
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001', NULL, 5, ARRAY['PULL_MASTERS']);
  ASSERT n = 1 AND (SELECT attempt_count = 2 FROM public.tally_sync_queue WHERE id = v_job);
  UPDATE public.tally_sync_queue SET locked_at = now() - interval '6 minutes' WHERE id = v_job;
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001', NULL, 5, ARRAY['PULL_MASTERS']);
  ASSERT n = 1 AND (SELECT attempt_count = 3 FROM public.tally_sync_queue WHERE id = v_job);
  -- ...but only up to max_attempts (3 for manual commands); then it fails for good.
  UPDATE public.tally_sync_queue SET locked_at = now() - interval '6 minutes' WHERE id = v_job;
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001', NULL, 5, ARRAY['PULL_MASTERS']);
  ASSERT n = 0, 'an exhausted job is not handed out again';
  ASSERT (SELECT status = 'failed' AND attempt_count = 3 AND error_message LIKE '%retry limit%' FROM public.tally_sync_queue WHERE id = v_job);

  DELETE FROM public.tally_sync_queue;
  RAISE NOTICE 'PASS  8  jobs are claimed per agent, never twice, with bounded lease retries';
END;
$$;

-- =====================================================================
-- 9. PULL_MASTERS delivery, acknowledgement and bounded retries
-- =====================================================================
DO $$
DECLARE v_a uuid; v_job uuid; r jsonb; n integer; v_next timestamptz;
BEGIN
  SELECT id INTO v_a FROM public.tally_agents WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  -- Mappings exist, yet a master pull must never write core tables.
  INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name) VALUES
    ('aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'STOCK_ITEM', 'd0000000-0000-0000-0000-000000000001', 'Widget'),
    ('aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'RETAILER', 'e0000000-0000-0000-0000-000000000001', 'Retailer One');

  v_job := (public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'pm-1')->>'id')::uuid;

  -- Nothing can be delivered for a job that is not claimed.
  ASSERT tally_test.state_of(format($q$SELECT public.tally_submit_job_records(%L, %L, 'GUID-ACME-0001', '[{"master_type":"LEDGER","name":"X"}]')$q$, v_a, v_job)) = 'TL003';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'synced', 'GUID-ACME-0001')$q$, v_a, v_job)) = 'TL003';

  PERFORM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001', NULL, 5, ARRAY['PULL_MASTERS']);

  -- Wrong / missing company, bad status, bad shape: refused, job unchanged.
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'synced', 'GUID-OTHER-0002')$q$, v_a, v_job)) = 'TL001';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'synced')$q$, v_a, v_job)) = 'TL002';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_submit_job_records(%L, %L, NULL, '[]')$q$, v_a, v_job)) = 'TL002';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_submit_job_records(%L, %L, 'GUID-OTHER-0002', '[]')$q$, v_a, v_job)) = 'TL001';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'pending', 'GUID-ACME-0001')$q$, v_a, v_job)) = '22023';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_submit_job_records(%L, %L, 'GUID-ACME-0001', '{"a":1}')$q$, v_a, v_job)) = '22023';
  ASSERT (SELECT status = 'processing' AND records_received = 0 FROM public.tally_sync_queue WHERE id = v_job);
  ASSERT (SELECT count(*) = 0 FROM public.tally_masters_cache);

  -- Attempt 1 fails (Tally closed): retried with backoff, not claimable before its time.
  r := public.tally_ack_agent_job(v_a, v_job, 'failed', NULL, NULL, NULL, '{}', 'Tally is not running');
  ASSERT r->>'job_status' = 'pending' AND (r->>'attempts')::integer = 1 AND (r->>'max_attempts')::integer = 3;
  SELECT next_attempt_at INTO v_next FROM public.tally_sync_queue WHERE id = v_job;
  ASSERT v_next BETWEEN now() + interval '25 seconds' AND now() + interval '35 seconds', 'first retry waits about 30 seconds';
  ASSERT (SELECT status = 'pending' AND locked_by IS NULL AND error_message = 'Tally is not running' AND retry_count = 1
          FROM public.tally_sync_queue WHERE id = v_job);
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  ASSERT n = 0, 'a job waiting for its retry time is not claimable';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'synced', 'GUID-ACME-0001')$q$, v_a, v_job)) = 'TL003',
    'a released job cannot be acknowledged';

  -- Attempt 2: delivered in batches, then finished.
  UPDATE public.tally_sync_queue SET next_attempt_at = now() - interval '1 second' WHERE id = v_job;
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  ASSERT n = 1 AND (SELECT attempt_count = 2 AND error_message IS NULL FROM public.tally_sync_queue WHERE id = v_job);

  -- A stale master from an earlier pull, to prove a complete snapshot replaces the cache.
  INSERT INTO public.tally_masters_cache (tenant_id, agent_id, master_type, name) VALUES
    ('aaaaaaaa-0000-0000-0000-000000000001', v_a, 'LEDGER', 'Deleted In Tally');

  UPDATE public.tally_sync_queue SET locked_at = now() - interval '4 minutes' WHERE id = v_job;
  r := public.tally_submit_job_records(v_a, v_job, 'GUID-ACME-0001', $j$[
    {"master_type":"LEDGER","name":"Retailer One","parent_group":"Sundry Debtors","tally_guid":"g-1","metadata":{"closing_balance":"5000"}},
    {"master_type":"LEDGER","name":"Sales","parent_group":"Sales Accounts"},
    {"master_type":"TAX_LEDGER","name":"CGST 9%","parent_group":"Duties & Taxes"},
    {"master_type":"BOGUS","name":"Nope"},
    {"master_type":"LEDGER","name":"Other product","source_product":"otherproduct"},
    "not-an-object"
  ]$j$::jsonb);
  ASSERT (r->>'cached')::integer = 3 AND (r->>'rejected')::integer = 3 AND (r->>'records_received')::integer = 3, format('batch 1: %s', r);
  ASSERT (SELECT status = 'processing' AND locked_at > now() - interval '5 seconds' FROM public.tally_sync_queue WHERE id = v_job),
    'each batch renews the lease and leaves the job in progress';

  r := public.tally_ack_agent_job(v_a, v_job, 'synced', 'GUID-ACME-0001', NULL, NULL, '{"masters":5}', NULL, $j$[
    {"master_type":"STOCK_ITEM","name":"Widget","parent_group":"Finished Goods","metadata":{"closing_stock":"999"}},
    {"master_type":"UNIT","name":"Nos"},
    {"master_type":"LEDGER","name":"Sales","parent_group":"Sales Accounts (renamed)"}
  ]$j$::jsonb, true, true);
  ASSERT r->>'job_status' = 'synced' AND (r->>'cached')::integer = 3 AND (r->>'records_received')::integer = 6
     AND (r->>'removed')::integer = 1 AND (r->>'applied')::integer = 0, format('final ack: %s', r);

  ASSERT (SELECT status = 'synced' AND synced_at IS NOT NULL AND records_received = 6 AND locked_at IS NULL
                 AND error_message IS NULL AND locked_by = v_a
                 AND tally_response->'server_summary'->>'records_received' = '6'
          FROM public.tally_sync_queue WHERE id = v_job), 'the result is visible on the queue row';
  -- Masters are stored for this tenant; re-sent names are updated, not duplicated; stale ones are gone.
  ASSERT (SELECT count(*) = 5 AND bool_and(tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND agent_id = v_a
                                           AND last_seen_job_id = v_job) FROM public.tally_masters_cache);
  ASSERT (SELECT parent_group = 'Sales Accounts (renamed)' FROM public.tally_masters_cache WHERE name = 'Sales');
  ASSERT NOT EXISTS (SELECT 1 FROM public.tally_masters_cache WHERE name IN ('Deleted In Tally', 'Nope', 'Other product'));
  -- A master pull only fills the cache.
  ASSERT (SELECT closing_stock = 10 FROM public.products WHERE id = 'd0000000-0000-0000-0000-000000000001'), 'stock untouched by PULL_MASTERS';
  ASSERT (SELECT pending_amount = 0 FROM public.retailers WHERE id = 'e0000000-0000-0000-0000-000000000001'), 'outstanding untouched by PULL_MASTERS';

  -- Duplicate processing: a finished job cannot be acknowledged or fed again, and is never re-claimed.
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'synced', 'GUID-ACME-0001')$q$, v_a, v_job)) = 'TL003';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'failed', NULL, NULL, NULL, '{}', 'late')$q$, v_a, v_job)) = 'TL003';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_submit_job_records(%L, %L, 'GUID-ACME-0001', '[{"master_type":"LEDGER","name":"Late"}]')$q$, v_a, v_job)) = 'TL003';
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  ASSERT n = 0;

  -- An empty "complete" snapshot must not wipe the cache.
  v_job := (public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'pm-2')->>'id')::uuid;
  PERFORM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  r := public.tally_ack_agent_job(v_a, v_job, 'synced', 'GUID-ACME-0001', NULL, NULL, '{}', NULL, '[]', true, true);
  ASSERT (r->>'removed')::integer = 0 AND (SELECT count(*) = 5 FROM public.tally_masters_cache);

  -- Retry budget: three failures and the job is terminal; an administrator can restart it.
  v_job := (public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'pm-3')->>'id')::uuid;
  FOR n IN 1..3 LOOP
    UPDATE public.tally_sync_queue SET next_attempt_at = NULL WHERE id = v_job;
    PERFORM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
    r := public.tally_ack_agent_job(v_a, v_job, 'failed', NULL, NULL, NULL, '{}', 'still broken');
    ASSERT r->>'job_status' = CASE WHEN n < 3 THEN 'pending' ELSE 'failed' END, format('attempt %s: %s', n, r);
  END LOOP;
  ASSERT (SELECT status = 'failed' AND attempt_count = 3 AND next_attempt_at IS NULL FROM public.tally_sync_queue WHERE id = v_job);
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  ASSERT n = 0, 'a failed job is not retried automatically';
  PERFORM tally_test.as_user('11111111-0000-0000-0000-000000000001');
  ASSERT public.tally_retry_failed_jobs('aaaaaaaa-0000-0000-0000-000000000001', v_job) = 1;
  PERFORM tally_test.as_user(NULL);
  ASSERT (SELECT status = 'pending' AND attempt_count = 0 AND locked_by IS NULL FROM public.tally_sync_queue WHERE id = v_job);

  -- A non-retryable failure ends the job at once.
  PERFORM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  r := public.tally_ack_agent_job(v_a, v_job, 'failed', NULL, NULL, NULL, '{}', 'Unsupported Tally version', '[]', false);
  ASSERT r->>'job_status' = 'failed' AND (SELECT status = 'failed' AND attempt_count = 1 FROM public.tally_sync_queue WHERE id = v_job);

  DELETE FROM public.tally_sync_queue;
  RAISE NOTICE 'PASS  9  PULL_MASTERS: batched delivery, cache refresh, single acknowledgement, bounded retries';
END;
$$;

-- =====================================================================
-- 10. Tenant isolation
-- =====================================================================
DO $$
DECLARE v_a uuid; v_b uuid; v_job_a uuid; v_job_b uuid; r jsonb; n integer;
BEGIN
  SELECT id INTO v_a FROM public.tally_agents WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  v_b := tally_test.pair('bbbbbbbb-0000-0000-0000-000000000001', 'device-token-B');
  ASSERT v_b <> v_a AND tally_test.active_agents('bbbbbbbb-0000-0000-0000-000000000001') = 1;
  -- Both tenants happen to use the same Tally company GUID: still isolated.
  PERFORM public.tally_agent_heartbeat(v_b, 'connected', 'GUID-ACME-0001', 'Acme copy');

  v_job_a := (public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'iso-a')->>'id')::uuid;
  v_job_b := (public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'bbbbbbbb-0000-0000-0000-000000000001', 'PULL_MASTERS', 'iso-b')->>'id')::uuid;
  -- An agent id from another tenant cannot be attached to a command.
  ASSERT tally_test.state_of(format($q$SELECT public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'iso-x', %L)$q$, v_b)) = '22023';

  -- Each agent only ever receives its own tenant's jobs.
  SELECT count(*) INTO n FROM public.tally_claim_agent_jobs(v_b, 'GUID-ACME-0001', NULL, 20) j
    WHERE j.tenant_id <> 'bbbbbbbb-0000-0000-0000-000000000001';
  ASSERT n = 0, 'agent B must not be handed tenant A jobs';
  ASSERT (SELECT status = 'pending' AND locked_by IS NULL FROM public.tally_sync_queue WHERE id = v_job_a);
  ASSERT (SELECT status = 'processing' AND locked_by = v_b FROM public.tally_sync_queue WHERE id = v_job_b);

  -- Agent B cannot deliver to or acknowledge tenant A's job, unclaimed or claimed by A.
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'synced', 'GUID-ACME-0001')$q$, v_b, v_job_a)) = 'TL003';
  PERFORM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'synced', 'GUID-ACME-0001')$q$, v_b, v_job_a)) = 'TL003',
    'only the owning agent can acknowledge';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'failed', NULL, NULL, NULL, '{}', 'x')$q$, v_b, v_job_a)) = 'TL003';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_submit_job_records(%L, %L, 'GUID-ACME-0001', '[{"master_type":"LEDGER","name":"Injected"}]')$q$, v_b, v_job_a)) = 'TL003';
  ASSERT (SELECT status = 'processing' AND locked_by = v_a FROM public.tally_sync_queue WHERE id = v_job_a);

  -- B's masters land only under tenant B and do not disturb tenant A's cache (5 rows from scenario 9).
  r := public.tally_ack_agent_job(v_b, v_job_b, 'synced', 'GUID-ACME-0001', NULL, NULL, '{}', NULL, $j$[
    {"master_type":"LEDGER","name":"Sales"},
    {"master_type":"LEDGER","name":"B only ledger"}
  ]$j$::jsonb, true, true);
  ASSERT (r->>'cached')::integer = 2 AND (r->>'removed')::integer = 0 AND NOT (r->>'core_apply_enabled')::boolean;
  ASSERT (SELECT count(*) = 2 AND bool_and(agent_id = v_b) FROM public.tally_masters_cache WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001');
  ASSERT (SELECT count(*) = 5 AND bool_and(agent_id = v_a) FROM public.tally_masters_cache WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'),
    'a complete snapshot for tenant B must not remove tenant A masters';
  PERFORM public.tally_ack_agent_job(v_a, v_job_a, 'failed', NULL, NULL, NULL, '{}', 'cleanup', '[]', false);

  -- With more than one company, no pulled record of any type reaches shared core tables.
  INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name) VALUES
    ('bbbbbbbb-0000-0000-0000-000000000001', 'quickapp', 'STOCK_ITEM', 'd0000000-0000-0000-0000-000000000001', 'Widget'),
    ('bbbbbbbb-0000-0000-0000-000000000001', 'quickapp', 'RETAILER', 'e0000000-0000-0000-0000-000000000001', 'Retailer One');
  v_job_b := (public.tally_enqueue_product_event('bbbbbbbb-0000-0000-0000-000000000001', 'quickapp', 'TALLY_TO_APP', 'MASTERS', 'iso-b2')->>'id')::uuid;
  PERFORM public.tally_claim_agent_jobs(v_b, 'GUID-ACME-0001');
  r := public.tally_ack_agent_job(v_b, v_job_b, 'synced', 'GUID-ACME-0001', NULL, NULL, '{}', NULL, $j$[
    {"master_type":"STOCK_ITEM","name":"Widget","metadata":{"closing_stock":"999"}},
    {"master_type":"LEDGER","name":"Retailer One","metadata":{"outstanding_amount":"5000"}},
    {"master_type":"LEDGER","name":"Retailer One","tally_guid":"rcpt-b-1","metadata":{"record_type":"RECEIPT","amount":"700"}}
  ]$j$::jsonb);
  ASSERT NOT (r->>'core_apply_enabled')::boolean AND (r->>'applied')::integer = 0;
  ASSERT (SELECT closing_stock = 10 FROM public.products WHERE id = 'd0000000-0000-0000-0000-000000000001'), 'product untouched';
  ASSERT (SELECT pending_amount = 0 FROM public.retailers WHERE id = 'e0000000-0000-0000-0000-000000000001'), 'retailer untouched';
  ASSERT (SELECT count(*) = 0 FROM public.retailer_payment_collections), 'no payment collection created';

  -- Mappings cannot point at records or tenants that do not exist.
  ASSERT tally_test.state_of($q$INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000001', 'quickapp', 'STOCK_ITEM', 'd0000000-0000-0000-0000-00000000dead', 'Ghost')$q$) = '22023';
  ASSERT tally_test.state_of($q$INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name)
    VALUES ('cccccccc-0000-0000-0000-000000000001', 'quickapp', 'SALES_LEDGER', 'default', 'Sales')$q$) = '22023';
  RAISE NOTICE 'PASS 10  tenant isolation: claim, delivery, acknowledgement, cache and core data';
END;
$$;

-- =====================================================================
-- 11. Product-event pulls still apply through mappings (single company only)
-- =====================================================================
DO $$
DECLARE v_a uuid; v_job uuid; r jsonb;
BEGIN
  SELECT id INTO v_a FROM public.tally_agents WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  DELETE FROM public.tally_sync_queue WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001';
  DELETE FROM public.tally_masters_cache WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001';
  DELETE FROM public.tally_entity_mappings WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001';
  DELETE FROM public.tally_agents WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001';
  DELETE FROM public.companies WHERE id = 'bbbbbbbb-0000-0000-0000-000000000001';  -- back to a single company

  INSERT INTO public.products (id, name, closing_stock) VALUES ('d0000000-0000-0000-0000-000000000002', 'Gadget', 3);
  INSERT INTO public.retailers (id, user_id, name) VALUES
    ('e0000000-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000001', 'Retailer Two');
  INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name) VALUES
    ('aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'RETAILER', 'e0000000-0000-0000-0000-000000000002', 'Shared Name'),
    ('aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'PARTY_LEDGER', 'e0000000-0000-0000-0000-000000000001', 'Shared Name'),
    ('aaaaaaaa-0000-0000-0000-000000000001', 'otherproduct', 'STOCK_ITEM', 'd0000000-0000-0000-0000-000000000002', 'Gadget');

  v_job := (public.tally_enqueue_product_event('aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'TALLY_TO_APP', 'MASTERS', 'core-1')->>'id')::uuid;
  PERFORM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  r := public.tally_ack_agent_job(v_a, v_job, 'synced', 'GUID-ACME-0001', NULL, NULL, '{}', NULL, $j$[
    {"master_type":"STOCK_ITEM","name":"Widget","metadata":{"closing_stock":"42"}},
    {"master_type":"LEDGER","name":"Retailer One","metadata":{"outstanding_amount":"1500.50"}},
    {"master_type":"LEDGER","name":"Retailer One","tally_guid":"rcpt-a-1","metadata":{"record_type":"RECEIPT","amount":"250"}},
    {"master_type":"LEDGER","name":"Retailer One","tally_guid":"rcpt-a-1","metadata":{"record_type":"RECEIPT","amount":"250"}},
    {"master_type":"STOCK_ITEM","name":"Gadget","source_product":"otherproduct","metadata":{"closing_stock":"77"}},
    {"master_type":"LEDGER","name":"Shared Name","metadata":{"outstanding_amount":"9"}},
    {"master_type":"BOGUS","name":"Nope"},
    "not-an-object"
  ]$j$::jsonb);
  ASSERT (r->>'core_apply_enabled')::boolean, 'single-company database applies imports';
  ASSERT (SELECT closing_stock = 42 FROM public.products WHERE id = 'd0000000-0000-0000-0000-000000000001'), 'own stock applied';
  ASSERT (SELECT pending_amount = 1500.50 FROM public.retailers WHERE id = 'e0000000-0000-0000-0000-000000000001'), 'own outstanding applied';
  ASSERT (SELECT count(*) = 1 AND min(amount) = 250 FROM public.retailer_payment_collections), 'the same receipt is applied once';
  ASSERT (r->>'applied')::integer = 3, format('expected 3 applied, got %s', r);
  ASSERT (SELECT closing_stock = 3 FROM public.products WHERE id = 'd0000000-0000-0000-0000-000000000002'),
    'a record claiming another product must not use that product''s mappings';
  -- other product's record, bogus type, non-object (cache) + ambiguous mapping (apply)
  ASSERT (r->>'rejected')::integer = 4, format('expected 4 rejected, got %s', r);
  DELETE FROM public.tally_sync_queue;
  RAISE NOTICE 'PASS 11  mapped product-event pulls apply once in a single-company database';
END;
$$;

-- =====================================================================
-- 12. Credential revocation  (run last: it revokes agent A)
-- =====================================================================
DO $$
DECLARE v_a uuid; v_job uuid; g record; r jsonb;
BEGIN
  SELECT id INTO v_a FROM public.tally_agents WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  v_job := (public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'rev-1')->>'id')::uuid;
  PERFORM public.tally_claim_agent_jobs(v_a, 'GUID-ACME-0001');
  ASSERT (SELECT status = 'processing' AND locked_by = v_a FROM public.tally_sync_queue WHERE id = v_job);

  -- Only administrators can revoke.
  PERFORM tally_test.as_user('22222222-0000-0000-0000-000000000001');
  ASSERT tally_test.state_of(format('SELECT public.tally_revoke_agent_credentials(%L)', v_a)) = '42501';
  ASSERT public.tally_authenticate_agent(tally_test.h('device-token-A-new')) IS NOT NULL;

  -- Independent revocation: pairing code only leaves the device working.
  PERFORM tally_test.as_user('11111111-0000-0000-0000-000000000001');
  PERFORM public.tally_revoke_agent_credentials(v_a, false, true);
  ASSERT public.tally_authenticate_agent(tally_test.h('device-token-A-new')) IS NOT NULL, 'pairing-only revocation keeps the device';

  PERFORM public.tally_revoke_agent_credentials(v_a, true, false);
  ASSERT public.tally_authenticate_agent(tally_test.h('device-token-A-new')) IS NULL, 'revoked device cannot authenticate';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_agent_heartbeat(%L, 'connected', 'GUID-ACME-0001')$q$, v_a)) = 'P0002', 'revoked device cannot heartbeat';
  ASSERT tally_test.state_of(format($q$SELECT * FROM public.tally_claim_agent_jobs(%L, 'GUID-ACME-0001')$q$, v_a)) = 'P0002', 'revoked device cannot poll';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_ack_agent_job(%L, %L, 'synced', 'GUID-ACME-0001')$q$, v_a, v_job)) = 'P0002', 'revoked device cannot acknowledge';
  ASSERT tally_test.state_of(format($q$SELECT public.tally_submit_job_records(%L, %L, 'GUID-ACME-0001', '[]')$q$, v_a, v_job)) = 'P0002', 'revoked device cannot deliver records';
  ASSERT (SELECT status = 'pending' AND locked_by IS NULL FROM public.tally_sync_queue WHERE id = v_job),
    'jobs held by a revoked device return to the queue';
  ASSERT (SELECT revoked_at IS NOT NULL AND revoked_by = '11111111-0000-0000-0000-000000000001' AND status = 'offline'
          FROM public.tally_agents WHERE id = v_a);
  -- Commands cannot be addressed to a revoked agent.
  ASSERT tally_test.state_of(format($q$SELECT public.tally_enqueue_manual_command('11111111-0000-0000-0000-000000000001',
    'aaaaaaaa-0000-0000-0000-000000000001', 'PULL_MASTERS', 'rev-2', %L)$q$, v_a)) = '22023';

  -- A new pairing code does not by itself lift the revocation; only a successful pairing does.
  SELECT * INTO g FROM public.tally_generate_agent_pairing('aaaaaaaa-0000-0000-0000-000000000001');
  PERFORM tally_test.as_user(NULL);
  ASSERT g.agent_id = v_a AND NOT g.replaces_connected_agent;
  ASSERT (SELECT revoked_at IS NOT NULL AND token_hash IS NULL FROM public.tally_agents WHERE id = v_a);
  ASSERT public.tally_authenticate_agent(tally_test.h('device-token-A-new')) IS NULL, 'the revoked token stays dead';
  r := public.tally_redeem_pairing_code(tally_test.h(g.pairing_code), tally_test.h('device-token-A-3'), 'client-rev');
  ASSERT r->>'result' = 'paired';
  ASSERT public.tally_authenticate_agent(tally_test.h('device-token-A-new')) IS NULL;
  ASSERT (public.tally_authenticate_agent(tally_test.h('device-token-A-3'))->>'id')::uuid = v_a;
  ASSERT (SELECT revoked_at IS NULL AND revoked_by IS NULL AND tally_company_guid IS NULL FROM public.tally_agents WHERE id = v_a);
  ASSERT (SELECT count(*) = 1 FROM public.tally_agents WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001');
  DELETE FROM public.tally_sync_queue;
  RAISE NOTICE 'PASS 12  revoked credentials cannot heartbeat, poll, deliver or acknowledge';
END;
$$;
