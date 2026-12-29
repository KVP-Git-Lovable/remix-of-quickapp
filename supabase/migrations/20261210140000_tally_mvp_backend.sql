-- =====================================================================
-- Tally Connector - MVP backend (builds on 20261210130000 hardening)
--
-- Additive: no table or column is dropped, existing rows are preserved.
-- Functions whose signature or return type changes are dropped and recreated.
--
--   1. Columns: Tally company GUID binding, agent/Tally status, bounded retries
--   2. One active agent per tenant (duplicates are revoked, never deleted)
--   3. Pairing: administrators get a pairing code only; the device token is
--      created at redemption; a connected agent keeps working until then
--   4. Agent protocol: authenticate, heartbeat, claim, submit records, ack
--   5. Manual commands: PULL_MASTERS only (the other two are refused)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------
ALTER TABLE public.tally_agents
  ADD COLUMN IF NOT EXISTS tally_company_guid text,
  ADD COLUMN IF NOT EXISTS agent_version text,
  ADD COLUMN IF NOT EXISTS tally_version text,
  ADD COLUMN IF NOT EXISTS tally_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS tally_status_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS paired_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tally_agents_tally_status_check' AND conrelid = 'public.tally_agents'::regclass
  ) THEN
    ALTER TABLE public.tally_agents
      ADD CONSTRAINT tally_agents_tally_status_check
      CHECK (tally_status IN ('unknown', 'connected', 'disconnected', 'no_company', 'company_mismatch', 'error'));
  END IF;
END;
$$;

-- Agents that already hold a device credential count as paired.
UPDATE public.tally_agents
SET paired_at = COALESCE(token_issued_at, created_at)
WHERE paired_at IS NULL AND token_hash IS NOT NULL;

COMMENT ON COLUMN public.tally_agents.tally_company_guid IS
  'Stable identifier (Tally company GUID) of the company this agent is bound to. Set by the first heartbeat/poll after pairing; a different GUID is refused until the agent is paired again.';
COMMENT ON COLUMN public.tally_agents.company_name IS
  'Display name of the bound Tally company. Informational only: binding is enforced on tally_company_guid.';

ALTER TABLE public.tally_sync_queue
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS records_received integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.tally_sync_queue.attempt_count IS 'Number of times the job has been claimed by an agent.';
COMMENT ON COLUMN public.tally_sync_queue.next_attempt_at IS 'Earliest time a pending job may be claimed again (retry backoff).';

ALTER TABLE public.tally_masters_cache
  ADD COLUMN IF NOT EXISTS last_seen_job_id uuid;

-- ---------------------------------------------------------------------
-- 2. One active agent per tenant
-- ---------------------------------------------------------------------
-- If a tenant already has several non-revoked agents, keep the one most
-- likely to be the live connection and revoke the others. Nothing is deleted.
WITH ranked AS (
  SELECT a.id,
         row_number() OVER (
           PARTITION BY a.tenant_id
           ORDER BY (a.token_hash IS NOT NULL) DESC, a.last_heartbeat_at DESC NULLS LAST, a.created_at DESC
         ) AS rn
  FROM public.tally_agents a
  WHERE a.revoked_at IS NULL
)
UPDATE public.tally_agents a
SET revoked_at = now(), token_hash = NULL, pairing_code_hash = NULL, pairing_expires_at = NULL, status = 'offline'
FROM ranked r
WHERE a.id = r.id AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS tally_agents_one_active_per_tenant_idx
  ON public.tally_agents(tenant_id) WHERE revoked_at IS NULL;

-- Browser-readable columns (credential columns stay hidden).
GRANT SELECT (
  tally_company_guid, agent_version, tally_version, tally_status, tally_status_at, last_error, paired_at
) ON public.tally_agents TO authenticated;

-- ---------------------------------------------------------------------
-- 3. Pairing
-- ---------------------------------------------------------------------

-- 3.1 Generate a pairing code (system administrators only).
--     No device token is created or returned here. An agent that is already
--     connected is left untouched: its token, status and company binding
--     change only when the new code is successfully redeemed.
DROP FUNCTION IF EXISTS public.tally_generate_agent_pairing(uuid, text, integer, uuid, integer);
CREATE FUNCTION public.tally_generate_agent_pairing(
  p_tenant_id uuid,
  p_agent_name text DEFAULT NULL,
  p_tally_port integer DEFAULT 9000,
  p_agent_id uuid DEFAULT NULL,
  p_pairing_ttl_minutes integer DEFAULT 15
)
RETURNS TABLE(agent_id uuid, pairing_code text, pairing_expires_at timestamptz, replaces_connected_agent boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_agent_id uuid;
  v_connected boolean := false;
  v_raw text;
  v_pairing_code text;
  v_expires timestamptz;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only system administrators can manage Tally agents' USING ERRCODE = '42501';
  END IF;
  IF p_tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_tenant_id) THEN
    RAISE EXCEPTION 'Unknown tenant' USING ERRCODE = '22023';
  END IF;
  IF p_tally_port IS NULL OR p_tally_port < 1 OR p_tally_port > 65535 THEN
    RAISE EXCEPTION 'Tally port must be between 1 and 65535' USING ERRCODE = '22023';
  END IF;
  IF p_agent_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.tally_agents a WHERE a.id = p_agent_id AND a.tenant_id = p_tenant_id
  ) THEN
    RAISE EXCEPTION 'Tally agent not found for this tenant' USING ERRCODE = 'P0002';
  END IF;

  -- One pairing operation per tenant at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended('tally_agent:' || p_tenant_id::text, 0));

  v_expires := now() + make_interval(mins => LEAST(GREATEST(COALESCE(p_pairing_ttl_minutes, 15), 1), 1440));
  -- TALLY-XXXXXXXXXXXX (48 random bits): single-use, short-lived, hashed, rate limited on redemption.
  v_raw := upper(encode(extensions.gen_random_bytes(6), 'hex'));
  v_pairing_code := 'TALLY-' || v_raw;

  -- The tenant's single agent row: the active one, else the most recent revoked one.
  SELECT a.id, (a.revoked_at IS NULL AND a.token_hash IS NOT NULL)
    INTO v_agent_id, v_connected
  FROM public.tally_agents a
  WHERE a.tenant_id = p_tenant_id
  ORDER BY (a.revoked_at IS NULL) DESC, a.created_at DESC
  LIMIT 1;

  IF v_agent_id IS NULL THEN
    INSERT INTO public.tally_agents AS a (
      tenant_id, agent_name, pairing_code_hash, pairing_expires_at, tally_port, status
    ) VALUES (
      p_tenant_id,
      COALESCE(NULLIF(btrim(p_agent_name), ''), 'TallyPrime Windows Agent'),
      encode(extensions.digest(v_pairing_code, 'sha256'), 'hex'),
      v_expires, p_tally_port, 'pending_pair'
    ) RETURNING a.id INTO v_agent_id;
    v_connected := false;
  ELSE
    UPDATE public.tally_agents a
    SET pairing_code = NULL,
        pairing_code_hash = encode(extensions.digest(v_pairing_code, 'sha256'), 'hex'),
        pairing_expires_at = v_expires,
        pairing_consumed_at = NULL,
        agent_name = COALESCE(NULLIF(btrim(p_agent_name), ''), a.agent_name),
        tally_port = p_tally_port
    WHERE a.id = v_agent_id;
  END IF;

  -- Only one outstanding pairing code per tenant.
  UPDATE public.tally_agents a
  SET pairing_code_hash = NULL, pairing_expires_at = NULL
  WHERE a.tenant_id = p_tenant_id AND a.id <> v_agent_id AND a.pairing_code_hash IS NOT NULL;

  RETURN QUERY SELECT v_agent_id, v_pairing_code, v_expires, COALESCE(v_connected, false);
END;
$$;
REVOKE ALL ON FUNCTION public.tally_generate_agent_pairing(uuid, text, integer, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tally_generate_agent_pairing(uuid, text, integer, uuid, integer) TO authenticated, service_role;

-- 3.2 Redeem a pairing code. This is the only place a device token is issued.
--     Success replaces the previous device credential (if any), clears a
--     previous revocation and the old Tally company binding, and returns any
--     job the previous device was holding to the queue.
DROP FUNCTION IF EXISTS public.tally_redeem_pairing_code(text, text, text, text, text, integer, integer, integer);
DROP FUNCTION IF EXISTS public.tally_redeem_pairing_code(text, text, text, text, integer, text, integer, integer);
CREATE FUNCTION public.tally_redeem_pairing_code(
  p_code_hash text,
  p_new_token_hash text,
  p_client_key text,
  p_agent_name text DEFAULT NULL,
  p_tally_port integer DEFAULT NULL,
  p_agent_version text DEFAULT NULL,
  p_max_failed_attempts integer DEFAULT 5,
  p_window_minutes integer DEFAULT 15
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text := COALESCE(NULLIF(btrim(p_client_key), ''), 'unknown');
  v_max integer := LEAST(GREATEST(COALESCE(p_max_failed_attempts, 5), 1), 100);
  v_window interval := make_interval(mins => LEAST(GREATEST(COALESCE(p_window_minutes, 15), 1), 1440));
  v_failed integer;
  v_agent_id uuid;
  v_tenant_id uuid;
  v_sync_config jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('tally_pair:' || v_key, 0));

  DELETE FROM public.tally_pairing_attempts t WHERE t.attempted_at < now() - interval '1 day';

  SELECT count(*) INTO v_failed
  FROM public.tally_pairing_attempts t
  WHERE t.client_key = v_key AND NOT t.succeeded AND t.attempted_at > now() - v_window;
  IF v_failed >= v_max THEN
    RETURN jsonb_build_object('result', 'rate_limited');
  END IF;

  IF p_code_hash ~ '^[0-9a-f]{64}$' AND p_new_token_hash ~ '^[0-9a-f]{64}$' THEN
    UPDATE public.tally_agents a
    SET token_hash = p_new_token_hash,
        token_issued_at = now(),
        paired_at = now(),
        pairing_code = NULL,
        pairing_code_hash = NULL,
        pairing_expires_at = NULL,
        pairing_consumed_at = now(),
        revoked_at = NULL,
        revoked_by = NULL,
        agent_name = COALESCE(NULLIF(btrim(p_agent_name), ''), a.agent_name),
        tally_port = CASE WHEN p_tally_port BETWEEN 1 AND 65535 THEN p_tally_port ELSE a.tally_port END,
        agent_version = left(NULLIF(btrim(p_agent_version), ''), 60),
        -- A new device may sit on a different Tally company: bind again on first contact.
        tally_company_guid = NULL,
        company_name = NULL,
        tally_status = 'unknown',
        tally_status_at = NULL,
        tally_version = NULL,
        last_error = NULL,
        status = 'online',
        last_heartbeat_at = now()
    WHERE a.pairing_code_hash = p_code_hash
      AND a.pairing_expires_at > now()
      -- Never produce a second active agent for a tenant.
      AND NOT EXISTS (
        SELECT 1 FROM public.tally_agents o
        WHERE o.tenant_id = a.tenant_id AND o.id <> a.id AND o.revoked_at IS NULL
      )
    RETURNING a.id, a.tenant_id, a.sync_config INTO v_agent_id, v_tenant_id, v_sync_config;
  END IF;

  INSERT INTO public.tally_pairing_attempts (client_key, succeeded) VALUES (v_key, v_agent_id IS NOT NULL);

  IF v_agent_id IS NULL THEN
    RETURN jsonb_build_object('result', 'invalid');
  END IF;

  -- Jobs the replaced device was working on go back to the queue.
  UPDATE public.tally_sync_queue q
  SET status = 'pending', locked_at = NULL, locked_by = NULL, next_attempt_at = NULL
  WHERE q.locked_by = v_agent_id AND q.status = 'processing';

  RETURN jsonb_build_object(
    'result', 'paired', 'agent_id', v_agent_id, 'tenant_id', v_tenant_id, 'sync_config', v_sync_config
  );
END;
$$;
REVOKE ALL ON FUNCTION public.tally_redeem_pairing_code(text, text, text, text, integer, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_redeem_pairing_code(text, text, text, text, integer, text, integer, integer) TO service_role;

-- ---------------------------------------------------------------------
-- 4. Agent protocol
-- ---------------------------------------------------------------------

-- 4.1 Authenticate (adds the bound company to the result).
CREATE OR REPLACE FUNCTION public.tally_authenticate_agent(p_token_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', a.id, 'tenant_id', a.tenant_id, 'agent_name', a.agent_name,
    'company_name', a.company_name, 'tally_company_guid', a.tally_company_guid,
    'tally_port', a.tally_port, 'status', a.status,
    'last_heartbeat_at', a.last_heartbeat_at, 'sync_config', a.sync_config
  )
  FROM public.tally_agents a
  WHERE p_token_hash ~ '^[0-9a-f]{64}$'
    AND a.token_hash = p_token_hash
    AND a.revoked_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.tally_authenticate_agent(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_authenticate_agent(text) TO service_role;

-- 4.2 Heartbeat: liveness + Tally connection status, without claiming work.
--     Binds the agent to the first Tally company GUID it reports as connected.
--     A different GUID later does not raise (the heartbeat must still be
--     recorded) but is stored and returned as 'company_mismatch'.
CREATE OR REPLACE FUNCTION public.tally_agent_heartbeat(
  p_agent_id uuid,
  p_tally_status text DEFAULT 'unknown',
  p_company_guid text DEFAULT NULL,
  p_company_name text DEFAULT NULL,
  p_agent_version text DEFAULT NULL,
  p_tally_version text DEFAULT NULL,
  p_last_error text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agent public.tally_agents%ROWTYPE;
  v_status text := CASE WHEN p_tally_status IN ('connected', 'disconnected', 'no_company', 'error')
                        THEN p_tally_status ELSE 'unknown' END;
  v_guid text := NULLIF(btrim(p_company_guid), '');
  v_name text := left(NULLIF(btrim(p_company_name), ''), 200);
  v_match boolean := true;
  v_pending integer;
BEGIN
  SELECT * INTO v_agent FROM public.tally_agents a WHERE a.id = p_agent_id FOR UPDATE;
  IF NOT FOUND OR v_agent.revoked_at IS NOT NULL OR v_agent.token_hash IS NULL THEN
    RAISE EXCEPTION 'Tally agent not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_status = 'connected' THEN
    IF v_guid IS NULL OR length(v_guid) > 200 THEN
      v_status := 'no_company';           -- "connected" is only meaningful with an identified company
    ELSIF v_agent.tally_company_guid IS NULL THEN
      v_agent.tally_company_guid := v_guid;
      v_agent.company_name := v_name;
    ELSIF lower(v_agent.tally_company_guid) <> lower(v_guid) THEN
      v_status := 'company_mismatch';
      v_match := false;
    ELSE
      v_agent.company_name := COALESCE(v_name, v_agent.company_name);  -- a rename keeps the binding
    END IF;
  END IF;

  UPDATE public.tally_agents a
  SET status = 'online',
      last_heartbeat_at = now(),
      tally_status = v_status,
      tally_status_at = now(),
      tally_company_guid = v_agent.tally_company_guid,
      company_name = v_agent.company_name,
      agent_version = COALESCE(left(NULLIF(btrim(p_agent_version), ''), 60), a.agent_version),
      tally_version = COALESCE(left(NULLIF(btrim(p_tally_version), ''), 120), a.tally_version),
      last_error = left(NULLIF(btrim(p_last_error), ''), 1000)
  WHERE a.id = p_agent_id;

  SELECT count(*) INTO v_pending
  FROM public.tally_sync_queue q
  WHERE q.tenant_id = v_agent.tenant_id AND q.origin <> 'legacy' AND q.status = 'pending'
    AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= now());

  RETURN jsonb_build_object(
    'agent_id', v_agent.id,
    'tenant_id', v_agent.tenant_id,
    'tally_status', v_status,
    'company_match', v_match,
    'bound_company', CASE WHEN v_agent.tally_company_guid IS NULL THEN NULL ELSE
      jsonb_build_object('guid', v_agent.tally_company_guid, 'name', v_agent.company_name) END,
    'pending_jobs', v_pending,
    'sync_config', v_agent.sync_config,
    'server_time', now()
  );
END;
$$;
REVOKE ALL ON FUNCTION public.tally_agent_heartbeat(uuid, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_agent_heartbeat(uuid, text, text, text, text, text, text) TO service_role;

-- 4.3 Claim jobs for the authenticated agent.
--     * the agent must state which Tally company it has open (GUID) and it
--       must be the bound one (TL002 missing, TL001 different);
--     * only this tenant's jobs, never pre-hardening 'legacy' rows, and only
--       the record types the agent says it supports;
--     * each claim counts as an attempt; a job whose lease expired after its
--       last allowed attempt is failed instead of being handed out again;
--     * FOR UPDATE SKIP LOCKED keeps claiming atomic.
DROP FUNCTION IF EXISTS public.tally_claim_agent_jobs(uuid, integer, text);
DROP FUNCTION IF EXISTS public.tally_claim_agent_jobs(uuid, text, text, integer, text[]);
CREATE FUNCTION public.tally_claim_agent_jobs(
  p_agent_id uuid,
  p_company_guid text,
  p_company_name text DEFAULT NULL,
  p_limit integer DEFAULT 5,
  p_record_types text[] DEFAULT NULL
)
RETURNS SETOF public.tally_sync_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agent public.tally_agents%ROWTYPE;
  v_guid text := NULLIF(btrim(p_company_guid), '');
BEGIN
  SELECT * INTO v_agent FROM public.tally_agents a WHERE a.id = p_agent_id FOR UPDATE;
  IF NOT FOUND OR v_agent.revoked_at IS NOT NULL OR v_agent.token_hash IS NULL THEN
    RAISE EXCEPTION 'Tally agent not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_guid IS NULL OR length(v_guid) > 200 THEN
    RAISE EXCEPTION 'The Tally company identifier is required' USING ERRCODE = 'TL002';
  END IF;
  IF v_agent.tally_company_guid IS NOT NULL AND lower(v_agent.tally_company_guid) <> lower(v_guid) THEN
    RAISE EXCEPTION 'Tally company does not match the company bound to this agent' USING ERRCODE = 'TL001';
  END IF;

  UPDATE public.tally_agents a
  SET status = 'online', last_heartbeat_at = now(),
      tally_status = 'connected', tally_status_at = now(),
      tally_company_guid = COALESCE(a.tally_company_guid, v_guid),
      company_name = COALESCE(left(NULLIF(btrim(p_company_name), ''), 200), a.company_name)
  WHERE a.id = p_agent_id;

  -- Out of attempts and the last lease ran out: terminal failure.
  UPDATE public.tally_sync_queue q
  SET status = 'failed', locked_at = NULL, retry_count = q.retry_count + 1,
      error_message = 'The agent stopped responding and the retry limit was reached'
  WHERE q.tenant_id = v_agent.tenant_id AND q.status = 'processing'
    AND q.locked_at < now() - interval '5 minutes' AND q.attempt_count >= q.max_attempts;

  RETURN QUERY
  WITH candidates AS (
    SELECT q.id
    FROM public.tally_sync_queue q
    WHERE q.tenant_id = v_agent.tenant_id
      AND q.origin <> 'legacy'
      AND (p_record_types IS NULL OR q.record_type = ANY (p_record_types))
      AND (
        (q.status = 'pending' AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= now()))
        OR (q.status = 'processing' AND q.locked_at < now() - interval '5 minutes' AND q.attempt_count < q.max_attempts)
      )
    ORDER BY q.created_at
    FOR UPDATE SKIP LOCKED
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 5), 1), 100)
  ), claimed AS (
    UPDATE public.tally_sync_queue q
    SET status = 'processing', locked_at = now(), locked_by = p_agent_id,
        attempt_count = q.attempt_count + 1, next_attempt_at = NULL,
        records_received = 0, error_message = NULL
    FROM candidates c
    WHERE q.id = c.id
    RETURNING q.*
  )
  SELECT * FROM claimed ORDER BY created_at;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_claim_agent_jobs(uuid, text, text, integer, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_claim_agent_jobs(uuid, text, text, integer, text[]) TO service_role;

-- 4.4 Internal: validate and cache a batch of pulled master records.
CREATE OR REPLACE FUNCTION public.tally_cache_master_records(
  p_tenant_id uuid,
  p_agent_id uuid,
  p_job_id uuid,
  p_source_product text,
  p_records jsonb,
  OUT o_cached integer,
  OUT o_rejected integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_record record;
  v_name text;
  v_master_type text;
  v_record_product text;
BEGIN
  o_cached := 0;
  o_rejected := 0;
  FOR v_record IN SELECT value FROM jsonb_array_elements(COALESCE(p_records, '[]'::jsonb)) LOOP
    IF jsonb_typeof(v_record.value) <> 'object' THEN
      o_rejected := o_rejected + 1;
      CONTINUE;
    END IF;
    v_name := NULLIF(btrim(v_record.value->>'name'), '');
    v_master_type := upper(COALESCE(v_record.value->>'master_type', 'LEDGER'));
    v_record_product := NULLIF(btrim(v_record.value->>'source_product'), '');
    IF v_name IS NULL OR length(v_name) > 300
       OR v_master_type NOT IN ('LEDGER', 'STOCK_ITEM', 'TAX_LEDGER', 'UNIT', 'GODOWN')
       -- A record may not claim to belong to a different product than its job.
       OR (v_record_product IS NOT NULL AND v_record_product <> p_source_product) THEN
      o_rejected := o_rejected + 1;
      CONTINUE;
    END IF;

    INSERT INTO public.tally_masters_cache AS mc (
      tenant_id, agent_id, master_type, name, parent_group, tally_guid, tally_alter_id, metadata, last_seen_job_id
    ) VALUES (
      p_tenant_id, p_agent_id, v_master_type, v_name,
      NULLIF(btrim(v_record.value->>'parent_group'), ''),
      NULLIF(btrim(v_record.value->>'tally_guid'), ''),
      NULLIF(btrim(v_record.value->>'tally_alter_id'), ''),
      CASE WHEN jsonb_typeof(v_record.value->'metadata') = 'object' THEN v_record.value->'metadata' ELSE '{}'::jsonb END,
      p_job_id
    )
    ON CONFLICT (tenant_id, agent_id, master_type, name) DO UPDATE
    SET parent_group = EXCLUDED.parent_group,
        tally_guid = EXCLUDED.tally_guid,
        tally_alter_id = EXCLUDED.tally_alter_id,
        metadata = EXCLUDED.metadata,
        last_seen_job_id = EXCLUDED.last_seen_job_id;
    o_cached := o_cached + 1;
  END LOOP;
END;
$$;
-- Internal helper: reachable only from the SECURITY DEFINER functions in this file.
REVOKE ALL ON FUNCTION public.tally_cache_master_records(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- 4.5 Internal: apply ONE pulled record to QuickApp core tables through this
--     tenant's own, unambiguous mapping. Same rules as the Phase 1
--     acknowledgement; only reachable when tally_tenant_owns_core_data().
CREATE OR REPLACE FUNCTION public.tally_apply_record_to_core(
  p_tenant_id uuid,
  p_source_product text,
  p_sync_config jsonb,
  p_record jsonb,
  OUT o_applied integer,
  OUT o_rejected integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_name text := NULLIF(btrim(p_record->>'name'), '');
  v_master_type text := upper(COALESCE(p_record->>'master_type', 'LEDGER'));
  v_metadata jsonb := CASE WHEN jsonb_typeof(p_record->'metadata') = 'object' THEN p_record->'metadata' ELSE '{}'::jsonb END;
  v_conflict text := upper(COALESCE(p_sync_config->>'conflict_resolution', 'LATEST_TIMESTAMP'));
  v_app_key text;
  v_match_count integer;
  v_app_uuid uuid;
  v_quantity numeric;
  v_outstanding numeric;
  v_receipt_amount numeric;
  v_source_updated_at timestamptz;
  v_rows integer;
  v_party_name text;
  v_tally_guid text;
  v_payment_id uuid;
  v_retailer_user_id uuid;
BEGIN
  o_applied := 0;
  o_rejected := 0;
  IF v_name IS NULL OR v_conflict = 'APP_WINS' THEN
    RETURN;
  END IF;

  BEGIN
    v_source_updated_at := NULLIF(v_metadata->>'source_updated_at', '')::timestamptz;
  EXCEPTION WHEN others THEN
    v_source_updated_at := NULL;
  END;

  -- ---- Stock ------------------------------------------------------------
  IF v_master_type = 'STOCK_ITEM' AND COALESCE(p_sync_config->'rules'->>'stock_tally_to_app', 'true') <> 'false' THEN
    BEGIN
      v_quantity := COALESCE(NULLIF(v_metadata->>'closing_stock', '')::numeric, NULLIF(v_metadata->>'quantity', '')::numeric);
    EXCEPTION WHEN others THEN
      v_quantity := NULL;
    END;
    IF v_quantity IS NOT NULL THEN
      SELECT count(*), min(m.app_key) INTO v_match_count, v_app_key
      FROM public.tally_entity_mappings m
      WHERE m.tenant_id = p_tenant_id AND m.source_product = p_source_product
        AND m.mapping_type = 'STOCK_ITEM' AND m.tally_ledger_name = v_name;
      IF v_match_count > 1 OR (v_match_count = 1 AND v_app_key !~* c_uuid_re) OR abs(v_quantity) >= 2000000000 THEN
        o_rejected := o_rejected + 1;
      ELSIF v_match_count = 1 THEN
        v_app_uuid := v_app_key::uuid;
        UPDATE public.products p
        SET closing_stock = trunc(v_quantity)::integer, updated_at = now()
        WHERE p.id = v_app_uuid
          AND p.closing_stock IS DISTINCT FROM trunc(v_quantity)::integer
          AND (v_conflict = 'TALLY_WINS' OR v_source_updated_at IS NULL OR p.updated_at IS NULL OR p.updated_at <= v_source_updated_at);
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        IF v_rows = 0 THEN
          UPDATE public.product_variants pv
          SET stock_quantity = trunc(v_quantity)::integer, updated_at = now()
          WHERE pv.id = v_app_uuid
            AND pv.stock_quantity IS DISTINCT FROM trunc(v_quantity)::integer
            AND (v_conflict = 'TALLY_WINS' OR v_source_updated_at IS NULL OR pv.updated_at IS NULL OR pv.updated_at <= v_source_updated_at);
          GET DIAGNOSTICS v_rows = ROW_COUNT;
        END IF;
        o_applied := o_applied + v_rows;
      END IF;
    END IF;
  END IF;

  -- ---- Outstanding --------------------------------------------------------
  IF v_master_type = 'LEDGER' AND COALESCE(p_sync_config->'rules'->>'outstandings_tally_to_app', 'true') <> 'false' THEN
    BEGIN
      v_outstanding := COALESCE(NULLIF(v_metadata->>'outstanding_amount', '')::numeric, NULLIF(v_metadata->>'closing_balance', '')::numeric);
    EXCEPTION WHEN others THEN
      v_outstanding := NULL;
    END;
    IF v_outstanding IS NOT NULL THEN
      SELECT count(*), min(m.app_key) INTO v_match_count, v_app_key
      FROM public.tally_entity_mappings m
      WHERE m.tenant_id = p_tenant_id AND m.source_product = p_source_product
        AND m.mapping_type IN ('RETAILER', 'PARTY_LEDGER') AND m.tally_ledger_name = v_name;
      IF v_match_count > 1 OR (v_match_count = 1 AND v_app_key !~* c_uuid_re) THEN
        o_rejected := o_rejected + 1;
      ELSIF v_match_count = 1 THEN
        v_app_uuid := v_app_key::uuid;
        UPDATE public.retailers r
        SET pending_amount = v_outstanding, updated_at = now()
        WHERE r.id = v_app_uuid
          AND r.pending_amount IS DISTINCT FROM v_outstanding
          AND (v_conflict = 'TALLY_WINS' OR v_source_updated_at IS NULL OR r.updated_at IS NULL OR r.updated_at <= v_source_updated_at);
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        o_applied := o_applied + v_rows;
      END IF;
    END IF;
  END IF;

  -- ---- Receipts -------------------------------------------------------------
  IF v_master_type = 'LEDGER'
     AND COALESCE(v_metadata->>'record_type', '') = 'RECEIPT'
     AND COALESCE(p_sync_config->'rules'->>'receipts_tally_to_app', 'true') <> 'false' THEN
    v_tally_guid := COALESCE(NULLIF(p_record->>'tally_guid', ''), NULLIF(v_metadata->>'tally_guid', ''));
    v_party_name := COALESCE(NULLIF(v_metadata->>'party_name', ''), v_name);
    BEGIN
      v_receipt_amount := NULLIF(v_metadata->>'amount', '')::numeric;
    EXCEPTION WHEN others THEN
      v_receipt_amount := NULL;
    END;
    IF v_tally_guid IS NULL OR v_receipt_amount IS NULL OR v_receipt_amount <= 0 THEN
      o_rejected := o_rejected + 1;
    ELSE
      PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || ':' || v_tally_guid, 0));
      IF NOT EXISTS (
        SELECT 1 FROM public.tally_entity_mappings m
        WHERE m.tenant_id = p_tenant_id AND m.source_product = p_source_product
          AND m.mapping_type = 'TALLY_RECEIPT' AND m.app_key = v_tally_guid
      ) THEN
        SELECT count(*), min(m.app_key) INTO v_match_count, v_app_key
        FROM public.tally_entity_mappings m
        WHERE m.tenant_id = p_tenant_id AND m.source_product = p_source_product
          AND m.mapping_type IN ('RETAILER', 'PARTY_LEDGER') AND m.tally_ledger_name = v_party_name;
        IF v_match_count <> 1 OR v_app_key !~* c_uuid_re THEN
          o_rejected := o_rejected + 1;
        ELSE
          v_app_uuid := v_app_key::uuid;
          SELECT r.user_id INTO v_retailer_user_id FROM public.retailers r WHERE r.id = v_app_uuid;
          IF v_retailer_user_id IS NULL THEN
            o_rejected := o_rejected + 1;
          ELSE
            INSERT INTO public.retailer_payment_collections (
              retailer_id, amount, payment_method, notes, collected_by_user_id, revenue_owner_id, collected_at
            ) VALUES (
              v_app_uuid, v_receipt_amount, 'TALLY', 'Tally receipt ' || v_tally_guid,
              v_retailer_user_id, v_retailer_user_id, COALESCE(v_source_updated_at, now())
            ) RETURNING id INTO v_payment_id;
            INSERT INTO public.tally_entity_mappings (
              tenant_id, source_product, mapping_type, app_key, tally_ledger_name
            ) VALUES (
              p_tenant_id, p_source_product, 'TALLY_RECEIPT', v_tally_guid, v_payment_id::text
            ) ON CONFLICT DO NOTHING;
            o_applied := o_applied + 1;
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;
END;
$$;
-- Internal helper: reachable only from the SECURITY DEFINER functions in this file.
REVOKE ALL ON FUNCTION public.tally_apply_record_to_core(uuid, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- 4.6 Internal: shared checks for anything that touches a claimed job.
--     Returns the job row locked FOR UPDATE, or raises:
--       P0002 agent unknown/revoked, TL001 wrong company, TL002 company
--       missing, TL003 job not claimed by this agent.
CREATE OR REPLACE FUNCTION public.tally_lock_claimed_job(
  p_agent_id uuid,
  p_job_id uuid,
  p_company_guid text,
  p_company_required boolean
)
RETURNS public.tally_sync_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agent public.tally_agents%ROWTYPE;
  v_job public.tally_sync_queue%ROWTYPE;
  v_guid text := NULLIF(btrim(p_company_guid), '');
BEGIN
  SELECT * INTO v_agent FROM public.tally_agents a WHERE a.id = p_agent_id FOR UPDATE;
  IF NOT FOUND OR v_agent.revoked_at IS NOT NULL OR v_agent.token_hash IS NULL THEN
    RAISE EXCEPTION 'Tally agent not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_guid IS NOT NULL
     AND (v_agent.tally_company_guid IS NULL OR lower(v_agent.tally_company_guid) <> lower(v_guid)) THEN
    RAISE EXCEPTION 'Tally company does not match the company bound to this agent' USING ERRCODE = 'TL001';
  END IF;
  IF v_guid IS NULL AND p_company_required THEN
    RAISE EXCEPTION 'The Tally company identifier is required' USING ERRCODE = 'TL002';
  END IF;

  SELECT * INTO v_job
  FROM public.tally_sync_queue q
  WHERE q.id = p_job_id AND q.tenant_id = v_agent.tenant_id
    AND q.locked_by = p_agent_id AND q.status = 'processing'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Queue job is not claimed by this agent' USING ERRCODE = 'TL003';
  END IF;

  UPDATE public.tally_agents a SET status = 'online', last_heartbeat_at = now() WHERE a.id = p_agent_id;
  RETURN v_job;
END;
$$;
-- Internal helper: reachable only from the SECURITY DEFINER functions in this file.
REVOKE ALL ON FUNCTION public.tally_lock_claimed_job(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- 4.7 Submit a batch of pulled records for a job that is still in progress.
--     Lets an agent deliver large master lists in several calls; every batch
--     renews the job lease. The job is finished with tally_ack_agent_job.
CREATE OR REPLACE FUNCTION public.tally_submit_job_records(
  p_agent_id uuid,
  p_job_id uuid,
  p_company_guid text,
  p_records jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job public.tally_sync_queue%ROWTYPE;
  v_cached integer;
  v_rejected integer;
  v_total integer;
BEGIN
  IF jsonb_typeof(COALESCE(p_records, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'Pulled records must be an array' USING ERRCODE = '22023';
  END IF;
  v_job := public.tally_lock_claimed_job(p_agent_id, p_job_id, p_company_guid, true);
  IF v_job.direction <> 'TALLY_TO_APP' THEN
    RAISE EXCEPTION 'Records can only be submitted for TALLY_TO_APP jobs' USING ERRCODE = '22023';
  END IF;

  SELECT c.o_cached, c.o_rejected INTO v_cached, v_rejected
  FROM public.tally_cache_master_records(v_job.tenant_id, p_agent_id, v_job.id, v_job.source_product, p_records) c;

  UPDATE public.tally_sync_queue q
  SET records_received = q.records_received + v_cached, locked_at = now()
  WHERE q.id = v_job.id
  RETURNING q.records_received INTO v_total;

  RETURN jsonb_build_object('cached', v_cached, 'rejected', v_rejected, 'records_received', v_total);
END;
$$;
REVOKE ALL ON FUNCTION public.tally_submit_job_records(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_submit_job_records(uuid, uuid, text, jsonb) TO service_role;

-- 4.8 Finish a job.
--     synced: the job is done. For PULL_MASTERS the records are cached only
--             (never applied to core tables); with p_snapshot_complete the
--             masters that were not part of this pull are removed.
--     failed: retried with exponential backoff until max_attempts, then
--             terminal. p_retryable = false fails immediately.
DROP FUNCTION IF EXISTS public.tally_ack_agent_job(uuid, uuid, text, text, text, jsonb, text, jsonb, text);
DROP FUNCTION IF EXISTS public.tally_ack_agent_job(uuid, uuid, text, text, text, text, jsonb, text, jsonb, boolean, boolean);
CREATE FUNCTION public.tally_ack_agent_job(
  p_agent_id uuid,
  p_job_id uuid,
  p_status text,
  p_company_guid text DEFAULT NULL,
  p_tally_guid text DEFAULT NULL,
  p_tally_alter_id text DEFAULT NULL,
  p_tally_response jsonb DEFAULT NULL,
  p_error_message text DEFAULT NULL,
  p_records jsonb DEFAULT '[]'::jsonb,
  p_retryable boolean DEFAULT true,
  p_snapshot_complete boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job public.tally_sync_queue%ROWTYPE;
  v_sync_config jsonb;
  v_records jsonb := COALESCE(p_records, '[]'::jsonb);
  v_record record;
  v_cached integer := 0;
  v_rejected integer := 0;
  v_applied integer := 0;
  v_removed integer := 0;
  v_a integer;
  v_r integer;
  v_total integer;
  v_can_apply boolean;
  v_apply_core boolean;
  v_next timestamptz;
  v_final_status text;
  v_summary jsonb;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('synced', 'failed') THEN
    RAISE EXCEPTION 'Acknowledgement status must be synced or failed' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(v_records) <> 'array' THEN
    RAISE EXCEPTION 'Pulled records must be an array' USING ERRCODE = '22023';
  END IF;

  -- A successful result must say which Tally company it came from.
  v_job := public.tally_lock_claimed_job(p_agent_id, p_job_id, p_company_guid, p_status = 'synced');
  v_can_apply := public.tally_tenant_owns_core_data(v_job.tenant_id);

  -- ---------------- failed ----------------
  IF p_status = 'failed' THEN
    IF COALESCE(p_retryable, true) AND v_job.attempt_count < v_job.max_attempts THEN
      v_final_status := 'pending';
      -- 30 s, 60 s, 120 s ... capped at 15 minutes.
      v_next := now() + make_interval(secs => LEAST(30 * power(2, GREATEST(v_job.attempt_count, 1) - 1), 900)::integer);
    ELSE
      v_final_status := 'failed';
    END IF;
    UPDATE public.tally_sync_queue q
    SET status = v_final_status,
        retry_count = q.retry_count + 1,
        tally_response = p_tally_response,
        error_message = left(COALESCE(NULLIF(btrim(p_error_message), ''), 'Unknown Tally error'), 4000),
        locked_at = NULL,
        locked_by = CASE WHEN v_final_status = 'pending' THEN NULL ELSE q.locked_by END,
        next_attempt_at = v_next
    WHERE q.id = v_job.id;
    RETURN jsonb_build_object(
      'job_status', v_final_status, 'next_attempt_at', v_next,
      'attempts', v_job.attempt_count, 'max_attempts', v_job.max_attempts,
      'cached', 0, 'applied', 0, 'rejected', 0, 'removed', 0,
      'records_received', v_job.records_received, 'core_apply_enabled', v_can_apply
    );
  END IF;

  -- ---------------- synced ----------------
  IF v_job.direction = 'TALLY_TO_APP' AND jsonb_array_length(v_records) > 0 THEN
    SELECT c.o_cached, c.o_rejected INTO v_cached, v_rejected
    FROM public.tally_cache_master_records(v_job.tenant_id, p_agent_id, v_job.id, v_job.source_product, v_records) c;

    -- PULL_MASTERS only refreshes the cache. Core tables are written solely by
    -- other (product-event) record types, and only for a tenant that provably
    -- owns the data.
    v_apply_core := v_can_apply AND v_job.record_type NOT IN ('PULL_MASTERS', 'PULL_OUTSTANDING', 'RUN_SYNC');
    IF v_apply_core THEN
      SELECT a.sync_config INTO v_sync_config FROM public.tally_agents a WHERE a.id = p_agent_id;
      FOR v_record IN SELECT value FROM jsonb_array_elements(v_records) LOOP
        IF jsonb_typeof(v_record.value) = 'object'
           AND COALESCE(NULLIF(btrim(v_record.value->>'source_product'), ''), v_job.source_product) = v_job.source_product
           AND upper(COALESCE(v_record.value->>'master_type', 'LEDGER')) IN ('LEDGER', 'STOCK_ITEM', 'TAX_LEDGER', 'UNIT', 'GODOWN') THEN
          SELECT c.o_applied, c.o_rejected INTO v_a, v_r
          FROM public.tally_apply_record_to_core(v_job.tenant_id, v_job.source_product, v_sync_config, v_record.value) c;
          v_applied := v_applied + v_a;
          v_rejected := v_rejected + v_r;
        END IF;
      END LOOP;
    END IF;
  END IF;

  v_total := v_job.records_received + v_cached;

  -- A complete master snapshot replaces the cache: drop what Tally no longer has.
  -- Guarded by v_total > 0 so an empty (broken) pull can never wipe the cache.
  IF v_job.record_type = 'PULL_MASTERS' AND COALESCE(p_snapshot_complete, false) AND v_total > 0 THEN
    DELETE FROM public.tally_masters_cache mc
    WHERE mc.tenant_id = v_job.tenant_id AND mc.last_seen_job_id IS DISTINCT FROM v_job.id;
    GET DIAGNOSTICS v_removed = ROW_COUNT;
  END IF;

  v_summary := jsonb_build_object(
    'job_status', 'synced', 'next_attempt_at', NULL,
    'attempts', v_job.attempt_count, 'max_attempts', v_job.max_attempts,
    'cached', v_cached, 'applied', v_applied, 'rejected', v_rejected, 'removed', v_removed,
    'records_received', v_total, 'core_apply_enabled', v_can_apply
  );

  UPDATE public.tally_sync_queue q
  SET status = 'synced',
      tally_guid = COALESCE(p_tally_guid, q.tally_guid),
      tally_alter_id = COALESCE(p_tally_alter_id, q.tally_alter_id),
      tally_response = COALESCE(p_tally_response, '{}'::jsonb) || jsonb_build_object('server_summary', v_summary),
      error_message = NULL,
      last_synced_hash = encode(extensions.digest(COALESCE(p_tally_response::text, '{}'), 'sha256'), 'hex'),
      records_received = v_total,
      locked_at = NULL,
      next_attempt_at = NULL,
      synced_at = now()
  WHERE q.id = v_job.id;

  RETURN v_summary;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_ack_agent_job(uuid, uuid, text, text, text, text, jsonb, text, jsonb, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_ack_agent_job(uuid, uuid, text, text, text, text, jsonb, text, jsonb, boolean, boolean) TO service_role;

-- ---------------------------------------------------------------------
-- 5. Manual commands
-- ---------------------------------------------------------------------
-- PULL_MASTERS is the only command available in the MVP. PULL_OUTSTANDING and
-- RUN_SYNC are recognised but refused (SQLSTATE TL004) so that nothing
-- undefined can be queued. A PULL_MASTERS job that is still waiting or running
-- is returned instead of stacking a second one.
CREATE OR REPLACE FUNCTION public.tally_enqueue_manual_command(
  p_user_id uuid,
  p_tenant_id uuid,
  p_command text,
  p_idempotency_key text,
  p_agent_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant_id uuid := p_tenant_id;
  v_key text := btrim(COALESCE(p_idempotency_key, ''));
  v_row public.tally_sync_queue%ROWTYPE;
  v_duplicate boolean := false;
BEGIN
  IF p_user_id IS NULL OR NOT public.is_system_admin(p_user_id) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  IF v_tenant_id IS NULL THEN
    IF (SELECT count(*) FROM public.companies) <> 1 THEN
      RAISE EXCEPTION 'tenant_id is required' USING ERRCODE = '22023';
    END IF;
    SELECT c.id INTO v_tenant_id FROM public.companies c;
  ELSIF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = v_tenant_id) THEN
    RAISE EXCEPTION 'Unknown tenant' USING ERRCODE = '22023';
  END IF;

  IF p_command IN ('PULL_OUTSTANDING', 'RUN_SYNC') THEN
    RAISE EXCEPTION 'This command is not available yet' USING ERRCODE = 'TL004';
  END IF;
  IF p_command IS NULL OR p_command <> 'PULL_MASTERS' THEN
    RAISE EXCEPTION 'Unsupported manual command' USING ERRCODE = '22023';
  END IF;
  IF length(v_key) < 1 OR length(v_key) > 200 THEN
    RAISE EXCEPTION 'idempotency_key must be 1 to 200 characters' USING ERRCODE = '22023';
  END IF;
  IF p_agent_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.tally_agents a
    WHERE a.id = p_agent_id AND a.tenant_id = v_tenant_id AND a.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Tally agent not found for this tenant' USING ERRCODE = '22023';
  END IF;

  -- Serialise per tenant + command so two clicks cannot both create a job.
  PERFORM pg_advisory_xact_lock(hashtextextended('tally_cmd:' || v_tenant_id::text || ':' || p_command, 0));

  SELECT * INTO v_row FROM public.tally_sync_queue q
  WHERE q.tenant_id = v_tenant_id AND q.idempotency_key = v_key;
  IF v_row.id IS NOT NULL THEN
    IF v_row.origin <> 'admin_manual' OR v_row.record_type <> p_command THEN
      RAISE EXCEPTION 'idempotency_key is already used by a different job' USING ERRCODE = '22023';
    END IF;
    v_duplicate := true;
  ELSE
    SELECT * INTO v_row FROM public.tally_sync_queue q
    WHERE q.tenant_id = v_tenant_id AND q.origin = 'admin_manual' AND q.record_type = p_command
      AND q.status IN ('pending', 'processing')
    ORDER BY q.created_at
    LIMIT 1;
    IF v_row.id IS NOT NULL THEN
      v_duplicate := true;
    ELSE
      INSERT INTO public.tally_sync_queue AS q (
        tenant_id, source_product, direction, record_type, external_id, idempotency_key, payload,
        created_by, origin, max_attempts
      ) VALUES (
        v_tenant_id, 'quickapp', 'TALLY_TO_APP', p_command, p_agent_id::text, v_key,
        jsonb_build_object('requested_at', now(), 'requested_by', p_user_id), p_user_id, 'admin_manual', 3
      )
      RETURNING q.* INTO v_row;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id, 'tenant_id', v_row.tenant_id, 'idempotency_key', v_row.idempotency_key,
    'status', v_row.status, 'record_type', v_row.record_type, 'direction', v_row.direction,
    'duplicate', v_duplicate
  );
END;
$$;
REVOKE ALL ON FUNCTION public.tally_enqueue_manual_command(uuid, uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_enqueue_manual_command(uuid, uuid, text, text, uuid) TO service_role;

-- Administrator retry starts a fresh set of attempts.
CREATE OR REPLACE FUNCTION public.tally_retry_failed_jobs(
  p_tenant_id uuid,
  p_job_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only system administrators can manage the Tally sync queue' USING ERRCODE = '42501';
  END IF;
  IF p_tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_tenant_id) THEN
    RAISE EXCEPTION 'Unknown tenant' USING ERRCODE = '22023';
  END IF;

  UPDATE public.tally_sync_queue q
  SET status = 'pending', error_message = NULL, locked_at = NULL, locked_by = NULL,
      attempt_count = 0, next_attempt_at = NULL
  WHERE q.tenant_id = p_tenant_id AND q.status = 'failed' AND q.origin <> 'legacy'
    AND (p_job_id IS NULL OR q.id = p_job_id);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_retry_failed_jobs(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tally_retry_failed_jobs(uuid, uuid) TO authenticated, service_role;
