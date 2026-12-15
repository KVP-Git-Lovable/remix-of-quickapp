-- =====================================================================
-- Tally Connector - Phase 1: backend security & authentication hardening
--
-- Additive migration. No table or column is dropped and existing rows are
-- preserved. Three functions are dropped and recreated because their
-- signature or return type changes (PostgreSQL cannot alter those in place).
--
-- Contents
--   1. tally_agents: hashed + expiring pairing codes, revocation columns
--   2. tally_sync_queue: audit columns (who enqueued, through which pathway)
--   3. tally_pairing_attempts: rate-limit ledger for the public pair endpoint
--   4. Least-privilege grants for browser (authenticated) sessions
--   5. Entity-mapping validation trigger
--   6. Security functions (pairing, device auth, revocation, queue, ack)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. tally_agents
-- ---------------------------------------------------------------------
ALTER TABLE public.tally_agents
  ADD COLUMN IF NOT EXISTS pairing_code_hash text,
  ADD COLUMN IF NOT EXISTS pairing_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS pairing_consumed_at timestamptz,
  ADD COLUMN IF NOT EXISTS token_issued_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_by uuid;

COMMENT ON COLUMN public.tally_agents.pairing_code IS
  'DEPRECATED: plaintext pairing codes are no longer stored. Always NULL; see pairing_code_hash.';
COMMENT ON COLUMN public.tally_agents.pairing_code_hash IS
  'SHA-256 (hex) of the canonical one-time pairing code. NULL once consumed, expired-and-regenerated, or revoked.';
COMMENT ON COLUMN public.tally_agents.revoked_at IS
  'Set when the device credential is revoked. A revoked agent cannot poll, claim or acknowledge.';

-- Convert any plaintext pairing code that is still outstanding into a hash.
-- Legacy codes never expired; they now get a short window from migration time.
UPDATE public.tally_agents a
SET pairing_code_hash = encode(extensions.digest(upper(regexp_replace(a.pairing_code, '\s', '', 'g')), 'sha256'), 'hex'),
    pairing_expires_at = now() + interval '15 minutes',
    pairing_code = NULL
WHERE a.pairing_code IS NOT NULL;

UPDATE public.tally_agents a
SET token_issued_at = a.updated_at
WHERE a.token_hash IS NOT NULL AND a.token_issued_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tally_agents_no_plaintext_pairing_code' AND conrelid = 'public.tally_agents'::regclass
  ) THEN
    ALTER TABLE public.tally_agents
      ADD CONSTRAINT tally_agents_no_plaintext_pairing_code CHECK (pairing_code IS NULL);
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS tally_agents_pairing_code_hash_idx
  ON public.tally_agents(pairing_code_hash) WHERE pairing_code_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tally_agents_token_hash_idx
  ON public.tally_agents(token_hash) WHERE token_hash IS NOT NULL;

-- ---------------------------------------------------------------------
-- 2. tally_sync_queue audit columns
-- ---------------------------------------------------------------------
ALTER TABLE public.tally_sync_queue
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'legacy';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tally_sync_queue_origin_check' AND conrelid = 'public.tally_sync_queue'::regclass
  ) THEN
    ALTER TABLE public.tally_sync_queue
      ADD CONSTRAINT tally_sync_queue_origin_check
      CHECK (origin IN ('legacy', 'admin_manual', 'product_event'));
  END IF;
END;
$$;

COMMENT ON COLUMN public.tally_sync_queue.origin IS
  'Pathway that created the job: admin_manual (tally_enqueue_manual_command), product_event (tally_enqueue_product_event), legacy (before hardening).';

-- ---------------------------------------------------------------------
-- 3. Pairing attempt ledger (rate limiting). Service-side only.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tally_pairing_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_key text NOT NULL,
  succeeded boolean NOT NULL DEFAULT false,
  attempted_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.tally_pairing_attempts IS
  'Rate-limit ledger for tally-agent-pair. client_key is a SHA-256 of the caller address, never the raw address. Rows older than one day are pruned on use.';
CREATE INDEX IF NOT EXISTS tally_pairing_attempts_client_idx
  ON public.tally_pairing_attempts(client_key, attempted_at DESC);
CREATE INDEX IF NOT EXISTS tally_pairing_attempts_time_idx
  ON public.tally_pairing_attempts(attempted_at);
ALTER TABLE public.tally_pairing_attempts ENABLE ROW LEVEL SECURITY;
-- No policies on purpose: only the service role (which bypasses RLS) may touch it.
REVOKE ALL ON public.tally_pairing_attempts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.tally_pairing_attempts TO service_role;

-- ---------------------------------------------------------------------
-- 4. Least-privilege grants for browser sessions
--    RLS (system administrators only) still applies on top of these.
-- ---------------------------------------------------------------------
-- tally_agents: credential columns (token_hash, pairing_code_hash, pairing_code)
-- are not readable or writable from the browser. Credentials change only
-- through the audited RPCs below.
REVOKE ALL ON public.tally_agents FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id, tenant_id, agent_name, company_name, tally_port, status, last_heartbeat_at,
  sync_config, created_at, updated_at, pairing_expires_at, pairing_consumed_at,
  token_issued_at, revoked_at, revoked_by
) ON public.tally_agents TO authenticated;
GRANT UPDATE (agent_name, tally_port, sync_config) ON public.tally_agents TO authenticated;
GRANT DELETE ON public.tally_agents TO authenticated;

-- tally_sync_queue: read-only from the browser. Jobs are created only by
-- tally_enqueue_manual_command / tally_enqueue_product_event and retried only
-- by tally_retry_failed_jobs.
REVOKE ALL ON public.tally_sync_queue FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.tally_sync_queue TO authenticated;

-- tally_masters_cache: written only by the acknowledgement function.
REVOKE ALL ON public.tally_masters_cache FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.tally_masters_cache TO authenticated;

-- tally_entity_mappings: unchanged (system administrators manage mappings in
-- the Admin Panel); writes are validated by the trigger in section 5.

-- ---------------------------------------------------------------------
-- 5. Entity-mapping validation
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_validate_entity_mapping()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uuid uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'Unknown tenant' USING ERRCODE = '22023';
  END IF;

  IF NEW.mapping_type IN ('STOCK_ITEM', 'RETAILER', 'PARTY_LEDGER') THEN
    IF NEW.app_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Mapping app_key must be the id of an existing record' USING ERRCODE = '22023';
    END IF;
    v_uuid := NEW.app_key::uuid;
    IF NEW.mapping_type = 'STOCK_ITEM' THEN
      IF NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = v_uuid)
         AND NOT EXISTS (SELECT 1 FROM public.product_variants pv WHERE pv.id = v_uuid) THEN
        RAISE EXCEPTION 'Mapping app_key does not match a product or variant' USING ERRCODE = '22023';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.retailers r WHERE r.id = v_uuid) THEN
      RAISE EXCEPTION 'Mapping app_key does not match a retailer' USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_validate_entity_mapping() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tally_entity_mappings_validate ON public.tally_entity_mappings;
CREATE TRIGGER tally_entity_mappings_validate
  BEFORE INSERT OR UPDATE ON public.tally_entity_mappings
  FOR EACH ROW EXECUTE FUNCTION public.tally_validate_entity_mapping();

-- ---------------------------------------------------------------------
-- 6. Security functions
-- ---------------------------------------------------------------------

-- 6.1 Single place that decides whether a tenant may write QuickApp core
--     data (products, retailers, payment collections).
--
--     QuickApp core tables carry no company/tenant column and there is no
--     user-to-company or record-to-company relationship in the schema. Until
--     one exists, imported Tally data may be applied to core tables only when
--     the database holds exactly one company, i.e. when "the tenant" and "the
--     whole dataset" are provably the same thing. In any multi-company
--     database the import is cached but NOT applied (fail closed).
--     When an authoritative relationship is added, change only this function.
CREATE OR REPLACE FUNCTION public.tally_tenant_owns_core_data(p_tenant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT (SELECT count(*) FROM public.companies) = 1
     AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_tenant_id);
$$;
REVOKE ALL ON FUNCTION public.tally_tenant_owns_core_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_tenant_owns_core_data(uuid) TO service_role;

-- 6.2 Generate pairing code + device token (system administrators only).
--     Only hashes are stored. The plaintext values are returned once.
DROP FUNCTION IF EXISTS public.tally_generate_agent_pairing(uuid, text, integer, uuid);
DROP FUNCTION IF EXISTS public.tally_generate_agent_pairing(uuid, text, integer, uuid, integer);
CREATE FUNCTION public.tally_generate_agent_pairing(
  p_tenant_id uuid,
  p_agent_name text DEFAULT 'TallyPrime Windows Agent',
  p_tally_port integer DEFAULT 9000,
  p_agent_id uuid DEFAULT NULL,
  p_pairing_ttl_minutes integer DEFAULT 15
)
RETURNS TABLE(agent_id uuid, pairing_code text, agent_token text, pairing_expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_agent_id uuid;
  v_raw text;
  v_pairing_code text;
  v_agent_token text;
  v_expires timestamptz;
  v_ttl integer;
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

  v_ttl := LEAST(GREATEST(COALESCE(p_pairing_ttl_minutes, 15), 1), 1440);
  v_expires := now() + make_interval(mins => v_ttl);

  -- 48 random bits, shown as TALLY-XXXXXXXXXXXX: short enough to type by hand.
  -- That is enough because a code works once, expires within minutes, is stored
  -- only as a hash and redemption is rate limited (tally_redeem_pairing_code).
  v_raw := upper(encode(extensions.gen_random_bytes(6), 'hex'));
  v_pairing_code := 'TALLY-' || v_raw;
  -- 256 random bits.
  v_agent_token := 'tally_agent_' || encode(extensions.gen_random_bytes(32), 'hex');

  IF p_agent_id IS NOT NULL THEN
    UPDATE public.tally_agents a
    SET pairing_code = NULL,
        pairing_code_hash = encode(extensions.digest(v_pairing_code, 'sha256'), 'hex'),
        pairing_expires_at = v_expires,
        pairing_consumed_at = NULL,
        token_hash = encode(extensions.digest(v_agent_token, 'sha256'), 'hex'),
        token_issued_at = now(),
        revoked_at = NULL,
        revoked_by = NULL,
        agent_name = COALESCE(NULLIF(btrim(p_agent_name), ''), a.agent_name),
        tally_port = p_tally_port,
        company_name = NULL,
        status = 'pending_pair',
        last_heartbeat_at = NULL
    WHERE a.id = p_agent_id AND a.tenant_id = p_tenant_id
    RETURNING a.id INTO v_agent_id;
    IF v_agent_id IS NULL THEN
      RAISE EXCEPTION 'Tally agent not found for this tenant' USING ERRCODE = 'P0002';
    END IF;
  ELSE
    INSERT INTO public.tally_agents AS a (
      tenant_id, agent_name, token_hash, token_issued_at,
      pairing_code_hash, pairing_expires_at, tally_port, status
    ) VALUES (
      p_tenant_id,
      COALESCE(NULLIF(btrim(p_agent_name), ''), 'TallyPrime Windows Agent'),
      encode(extensions.digest(v_agent_token, 'sha256'), 'hex'),
      now(),
      encode(extensions.digest(v_pairing_code, 'sha256'), 'hex'),
      v_expires,
      p_tally_port,
      'pending_pair'
    ) RETURNING a.id INTO v_agent_id;
  END IF;

  RETURN QUERY SELECT v_agent_id, v_pairing_code, v_agent_token, v_expires;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_generate_agent_pairing(uuid, text, integer, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tally_generate_agent_pairing(uuid, text, integer, uuid, integer) TO authenticated, service_role;

-- 6.3 Revoke credentials (system administrators only). The device token and
--     the pairing code can be revoked independently.
CREATE OR REPLACE FUNCTION public.tally_revoke_agent_credentials(
  p_agent_id uuid,
  p_revoke_device_token boolean DEFAULT true,
  p_revoke_pairing_code boolean DEFAULT true
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_found uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only system administrators can manage Tally agents' USING ERRCODE = '42501';
  END IF;

  SELECT a.id INTO v_found FROM public.tally_agents a WHERE a.id = p_agent_id FOR UPDATE;
  IF v_found IS NULL THEN
    RAISE EXCEPTION 'Tally agent not found' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(p_revoke_pairing_code, false) THEN
    UPDATE public.tally_agents a
    SET pairing_code = NULL, pairing_code_hash = NULL, pairing_expires_at = NULL
    WHERE a.id = p_agent_id;
  END IF;

  IF COALESCE(p_revoke_device_token, false) THEN
    UPDATE public.tally_agents a
    SET token_hash = NULL, revoked_at = now(), revoked_by = auth.uid(), status = 'offline'
    WHERE a.id = p_agent_id;
    -- Hand back anything the revoked device was holding.
    UPDATE public.tally_sync_queue q
    SET status = 'pending', locked_at = NULL, locked_by = NULL
    WHERE q.locked_by = p_agent_id AND q.status = 'processing';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_revoke_agent_credentials(uuid, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tally_revoke_agent_credentials(uuid, boolean, boolean) TO authenticated, service_role;

-- 6.4 Redeem a pairing code (called by tally-agent-pair with the service role).
--     The Edge Function sends only hashes. Returns a jsonb with
--     result = 'paired' | 'invalid' | 'rate_limited'. Unknown, expired,
--     consumed and revoked codes are indistinguishable ('invalid').
--     The single conditional UPDATE makes redemption atomic: of any number of
--     concurrent callers exactly one can match the row.
CREATE OR REPLACE FUNCTION public.tally_redeem_pairing_code(
  p_code_hash text,
  p_new_token_hash text,
  p_client_key text,
  p_agent_name text DEFAULT NULL,
  p_company_name text DEFAULT NULL,
  p_tally_port integer DEFAULT NULL,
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
  -- Serialise attempts per caller so the count below cannot be raced.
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
        pairing_code = NULL,
        pairing_code_hash = NULL,
        pairing_expires_at = NULL,
        pairing_consumed_at = now(),
        agent_name = COALESCE(NULLIF(btrim(p_agent_name), ''), a.agent_name),
        company_name = COALESCE(NULLIF(btrim(p_company_name), ''), a.company_name),
        tally_port = CASE WHEN p_tally_port BETWEEN 1 AND 65535 THEN p_tally_port ELSE a.tally_port END,
        status = 'online',
        last_heartbeat_at = now()
    WHERE a.pairing_code_hash = p_code_hash
      AND a.pairing_expires_at > now()
      AND a.revoked_at IS NULL
    RETURNING a.id, a.tenant_id, a.sync_config INTO v_agent_id, v_tenant_id, v_sync_config;
  END IF;

  INSERT INTO public.tally_pairing_attempts (client_key, succeeded) VALUES (v_key, v_agent_id IS NOT NULL);

  IF v_agent_id IS NULL THEN
    RETURN jsonb_build_object('result', 'invalid');
  END IF;
  RETURN jsonb_build_object(
    'result', 'paired', 'agent_id', v_agent_id, 'tenant_id', v_tenant_id, 'sync_config', v_sync_config
  );
END;
$$;
REVOKE ALL ON FUNCTION public.tally_redeem_pairing_code(text, text, text, text, text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_redeem_pairing_code(text, text, text, text, text, integer, integer, integer) TO service_role;

-- 6.5 Authenticate a device by token hash. Returns NULL for unknown or
--     revoked credentials. Never returns credential columns.
CREATE OR REPLACE FUNCTION public.tally_authenticate_agent(p_token_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', a.id, 'tenant_id', a.tenant_id, 'agent_name', a.agent_name,
    'company_name', a.company_name, 'tally_port', a.tally_port, 'status', a.status,
    'last_heartbeat_at', a.last_heartbeat_at, 'sync_config', a.sync_config
  )
  FROM public.tally_agents a
  WHERE p_token_hash ~ '^[0-9a-f]{64}$'
    AND a.token_hash = p_token_hash
    AND a.revoked_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.tally_authenticate_agent(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_authenticate_agent(text) TO service_role;

-- 6.6 Claim jobs. p_agent_id always comes from tally_authenticate_agent, never
--     from the request body. Revoked agents are rejected. The first Tally
--     company an agent reports is bound to it; a different company later is
--     rejected (SQLSTATE TL001) until an administrator regenerates pairing.
DROP FUNCTION IF EXISTS public.tally_claim_agent_jobs(uuid, integer);
DROP FUNCTION IF EXISTS public.tally_claim_agent_jobs(uuid, integer, text);
CREATE FUNCTION public.tally_claim_agent_jobs(
  p_agent_id uuid,
  p_limit integer DEFAULT 20,
  p_company_name text DEFAULT NULL
)
RETURNS SETOF public.tally_sync_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agent public.tally_agents%ROWTYPE;
  v_company text := NULLIF(btrim(p_company_name), '');
BEGIN
  SELECT * INTO v_agent FROM public.tally_agents a WHERE a.id = p_agent_id FOR UPDATE;
  IF NOT FOUND OR v_agent.revoked_at IS NOT NULL OR v_agent.token_hash IS NULL THEN
    RAISE EXCEPTION 'Tally agent not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_company IS NOT NULL AND v_agent.company_name IS NOT NULL
     AND lower(btrim(v_agent.company_name)) <> lower(v_company) THEN
    RAISE EXCEPTION 'Tally company does not match the company bound to this agent' USING ERRCODE = 'TL001';
  END IF;

  UPDATE public.tally_agents a
  SET status = 'online', last_heartbeat_at = now(), company_name = COALESCE(a.company_name, v_company)
  WHERE a.id = p_agent_id;

  RETURN QUERY
  WITH candidates AS (
    SELECT q.id
    FROM public.tally_sync_queue q
    WHERE q.tenant_id = v_agent.tenant_id
      AND (
        q.status = 'pending'
        OR (q.status = 'processing' AND q.locked_at < now() - interval '5 minutes')
      )
    ORDER BY q.created_at
    FOR UPDATE SKIP LOCKED
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100)
  ), claimed AS (
    UPDATE public.tally_sync_queue q
    SET status = 'processing', locked_at = now(), locked_by = p_agent_id, error_message = NULL
    FROM candidates c
    WHERE q.id = c.id
    RETURNING q.*
  )
  SELECT * FROM claimed ORDER BY created_at;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_claim_agent_jobs(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_claim_agent_jobs(uuid, integer, text) TO service_role;

-- 6.7 Manual administrative commands (the three Admin Panel buttons).
--     Called by tally-enqueue with the service role after it has verified the
--     caller's JWT; p_user_id is the verified subject. Authorisation is
--     re-checked here. Only pull/sync commands can be created on this pathway:
--     a browser can never submit APP_TO_TALLY records or a free-form payload.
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

  IF p_command IS NULL OR p_command NOT IN ('PULL_MASTERS', 'PULL_OUTSTANDING', 'RUN_SYNC') THEN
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

  INSERT INTO public.tally_sync_queue AS q (
    tenant_id, source_product, direction, record_type, external_id, idempotency_key, payload, created_by, origin
  ) VALUES (
    v_tenant_id, 'quickapp', 'TALLY_TO_APP', p_command, p_agent_id::text, v_key,
    jsonb_build_object('requested_at', now(), 'requested_by', p_user_id), p_user_id, 'admin_manual'
  )
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
  RETURNING q.* INTO v_row;

  IF v_row.id IS NULL THEN
    SELECT * INTO v_row FROM public.tally_sync_queue q
    WHERE q.tenant_id = v_tenant_id AND q.idempotency_key = v_key;
    IF v_row.id IS NULL OR v_row.origin <> 'admin_manual' OR v_row.record_type <> p_command THEN
      RAISE EXCEPTION 'idempotency_key is already used by a different job' USING ERRCODE = '22023';
    END IF;
    v_duplicate := true;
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

-- 6.8 Trusted server-side pathway for automated product events.
--     Executable only by the service role (Edge Functions holding the service
--     key, or database triggers owned by the migration role). It is not
--     reachable from a browser session. This is where future product
--     integrations enqueue APP_TO_TALLY financial records.
CREATE OR REPLACE FUNCTION public.tally_enqueue_product_event(
  p_tenant_id uuid,
  p_source_product text,
  p_direction text,
  p_record_type text,
  p_idempotency_key text,
  p_external_id text DEFAULT NULL,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text := btrim(COALESCE(p_idempotency_key, ''));
  v_payload jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_row public.tally_sync_queue%ROWTYPE;
  v_duplicate boolean := false;
BEGIN
  IF p_tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_tenant_id) THEN
    RAISE EXCEPTION 'Unknown tenant' USING ERRCODE = '22023';
  END IF;
  IF p_source_product IS NULL OR p_source_product !~ '^[a-z0-9_-]{1,60}$' THEN
    RAISE EXCEPTION 'Invalid source_product' USING ERRCODE = '22023';
  END IF;
  IF p_direction IS NULL OR p_direction NOT IN ('APP_TO_TALLY', 'TALLY_TO_APP') THEN
    RAISE EXCEPTION 'Invalid direction' USING ERRCODE = '22023';
  END IF;
  IF p_record_type IS NULL OR p_record_type !~ '^[A-Z0-9_-]{1,80}$' THEN
    RAISE EXCEPTION 'Invalid record_type' USING ERRCODE = '22023';
  END IF;
  IF p_record_type IN ('PULL_MASTERS', 'PULL_OUTSTANDING', 'RUN_SYNC') THEN
    RAISE EXCEPTION 'record_type is reserved for manual commands' USING ERRCODE = '22023';
  END IF;
  IF length(v_key) < 1 OR length(v_key) > 200 THEN
    RAISE EXCEPTION 'idempotency_key must be 1 to 200 characters' USING ERRCODE = '22023';
  END IF;
  IF p_external_id IS NOT NULL AND length(p_external_id) > 200 THEN
    RAISE EXCEPTION 'external_id is too long' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(v_payload) <> 'object' OR octet_length(v_payload::text) > 1000000 THEN
    RAISE EXCEPTION 'payload must be a JSON object of at most 1 MB' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.tally_sync_queue AS q (
    tenant_id, source_product, direction, record_type, external_id, idempotency_key, payload, origin
  ) VALUES (
    p_tenant_id, p_source_product, p_direction, p_record_type, NULLIF(btrim(p_external_id), ''), v_key,
    v_payload, 'product_event'
  )
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
  RETURNING q.* INTO v_row;

  IF v_row.id IS NULL THEN
    SELECT * INTO v_row FROM public.tally_sync_queue q
    WHERE q.tenant_id = p_tenant_id AND q.idempotency_key = v_key;
    IF v_row.id IS NULL OR v_row.source_product <> p_source_product
       OR v_row.record_type <> p_record_type OR v_row.direction <> p_direction THEN
      RAISE EXCEPTION 'idempotency_key is already used by a different job' USING ERRCODE = '22023';
    END IF;
    v_duplicate := true;
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id, 'tenant_id', v_row.tenant_id, 'idempotency_key', v_row.idempotency_key,
    'status', v_row.status, 'record_type', v_row.record_type, 'direction', v_row.direction,
    'duplicate', v_duplicate
  );
END;
$$;
REVOKE ALL ON FUNCTION public.tally_enqueue_product_event(uuid, text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_enqueue_product_event(uuid, text, text, text, text, text, jsonb) TO service_role;

-- 6.9 Retry failed jobs (system administrators only). Replaces the direct
--     browser UPDATE on tally_sync_queue.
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
  SET status = 'pending', error_message = NULL, locked_at = NULL, locked_by = NULL
  WHERE q.tenant_id = p_tenant_id AND q.status = 'failed'
    AND (p_job_id IS NULL OR q.id = p_job_id);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_retry_failed_jobs(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tally_retry_failed_jobs(uuid, uuid) TO authenticated, service_role;

-- 6.10 Acknowledge a job and apply pulled records.
--      Isolation rules enforced here (not in the Edge Function or the UI):
--        * the agent must exist and not be revoked;
--        * the job must belong to the agent's tenant AND be claimed by it;
--        * the reported Tally company must match the company bound to the agent;
--        * pulled records are attributed to the job's source_product, and a
--          record naming a different product is rejected;
--        * a record touches core data only through exactly one mapping owned
--          by the agent's tenant (ambiguous or missing mappings are rejected);
--        * core tables are written only when tally_tenant_owns_core_data().
--      Returns a jsonb summary of what was cached, applied and rejected.
DROP FUNCTION IF EXISTS public.tally_ack_agent_job(uuid, uuid, text, text, text, jsonb, text, jsonb);
DROP FUNCTION IF EXISTS public.tally_ack_agent_job(uuid, uuid, text, text, text, jsonb, text, jsonb, text);
CREATE FUNCTION public.tally_ack_agent_job(
  p_agent_id uuid,
  p_job_id uuid,
  p_status text,
  p_tally_guid text DEFAULT NULL,
  p_tally_alter_id text DEFAULT NULL,
  p_tally_response jsonb DEFAULT NULL,
  p_error_message text DEFAULT NULL,
  p_records jsonb DEFAULT '[]'::jsonb,
  p_company_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_agent public.tally_agents%ROWTYPE;
  v_job public.tally_sync_queue%ROWTYPE;
  v_records jsonb := COALESCE(p_records, '[]'::jsonb);
  v_company text := NULLIF(btrim(p_company_name), '');
  v_record record;
  v_name text;
  v_master_type text;
  v_metadata jsonb;
  v_record_product text;
  v_conflict text;
  v_can_apply boolean;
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
  v_cached integer := 0;
  v_applied integer := 0;
  v_rejected integer := 0;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('synced', 'failed') THEN
    RAISE EXCEPTION 'Acknowledgement status must be synced or failed' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(v_records) <> 'array' THEN
    RAISE EXCEPTION 'Pulled records must be an array' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_agent FROM public.tally_agents a WHERE a.id = p_agent_id FOR UPDATE;
  IF NOT FOUND OR v_agent.revoked_at IS NOT NULL OR v_agent.token_hash IS NULL THEN
    RAISE EXCEPTION 'Tally agent not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_company IS NOT NULL AND v_agent.company_name IS NOT NULL
     AND lower(btrim(v_agent.company_name)) <> lower(v_company) THEN
    RAISE EXCEPTION 'Tally company does not match the company bound to this agent' USING ERRCODE = 'TL001';
  END IF;

  SELECT * INTO v_job
  FROM public.tally_sync_queue q
  WHERE q.id = p_job_id AND q.tenant_id = v_agent.tenant_id
    AND q.locked_by = p_agent_id AND q.status = 'processing'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Queue job is not claimed by this agent' USING ERRCODE = 'TL003';
  END IF;

  IF p_status = 'synced' AND v_job.direction = 'TALLY_TO_APP'
     AND jsonb_array_length(v_records) > 0 AND v_company IS NULL THEN
    RAISE EXCEPTION 'company_name is required when pulled records are sent' USING ERRCODE = 'TL002';
  END IF;

  UPDATE public.tally_sync_queue q
  SET status = p_status,
      retry_count = CASE WHEN p_status = 'failed' THEN q.retry_count + 1 ELSE q.retry_count END,
      tally_guid = COALESCE(p_tally_guid, q.tally_guid),
      tally_alter_id = COALESCE(p_tally_alter_id, q.tally_alter_id),
      tally_response = p_tally_response,
      error_message = CASE WHEN p_status = 'failed' THEN COALESCE(NULLIF(btrim(p_error_message), ''), 'Unknown Tally error') ELSE NULL END,
      last_synced_hash = CASE WHEN p_status = 'synced' THEN encode(extensions.digest(COALESCE(p_tally_response::text, '{}'), 'sha256'), 'hex') ELSE q.last_synced_hash END,
      locked_at = NULL,
      synced_at = CASE WHEN p_status = 'synced' THEN now() ELSE q.synced_at END
  WHERE q.id = p_job_id;

  UPDATE public.tally_agents a
  SET status = 'online', last_heartbeat_at = now(), company_name = COALESCE(a.company_name, v_company)
  WHERE a.id = p_agent_id;

  v_can_apply := public.tally_tenant_owns_core_data(v_agent.tenant_id);

  IF p_status <> 'synced' OR v_job.direction <> 'TALLY_TO_APP' THEN
    RETURN jsonb_build_object(
      'cached', 0, 'applied', 0, 'rejected', 0, 'core_apply_enabled', v_can_apply
    );
  END IF;

  v_conflict := upper(COALESCE(v_agent.sync_config->>'conflict_resolution', 'LATEST_TIMESTAMP'));

  FOR v_record IN SELECT value FROM jsonb_array_elements(v_records) LOOP
    IF jsonb_typeof(v_record.value) <> 'object' THEN
      v_rejected := v_rejected + 1;
      CONTINUE;
    END IF;
    v_name := NULLIF(btrim(v_record.value->>'name'), '');
    v_master_type := upper(COALESCE(v_record.value->>'master_type', 'LEDGER'));
    v_metadata := CASE WHEN jsonb_typeof(v_record.value->'metadata') = 'object'
                       THEN v_record.value->'metadata' ELSE '{}'::jsonb END;
    v_record_product := NULLIF(btrim(v_record.value->>'source_product'), '');

    IF v_name IS NULL OR v_master_type NOT IN ('LEDGER', 'STOCK_ITEM', 'TAX_LEDGER', 'UNIT', 'GODOWN') THEN
      v_rejected := v_rejected + 1;
      CONTINUE;
    END IF;
    -- A record may not claim to belong to a different product than its job.
    IF v_record_product IS NOT NULL AND v_record_product <> v_job.source_product THEN
      v_rejected := v_rejected + 1;
      CONTINUE;
    END IF;

    INSERT INTO public.tally_masters_cache AS mc (
      tenant_id, agent_id, master_type, name, parent_group, tally_guid, tally_alter_id, metadata
    ) VALUES (
      v_agent.tenant_id, p_agent_id, v_master_type, v_name,
      NULLIF(btrim(v_record.value->>'parent_group'), ''),
      NULLIF(btrim(v_record.value->>'tally_guid'), ''),
      NULLIF(btrim(v_record.value->>'tally_alter_id'), ''),
      v_metadata
    )
    ON CONFLICT (tenant_id, agent_id, master_type, name) DO UPDATE
    SET parent_group = EXCLUDED.parent_group,
        tally_guid = EXCLUDED.tally_guid,
        tally_alter_id = EXCLUDED.tally_alter_id,
        metadata = EXCLUDED.metadata;
    v_cached := v_cached + 1;

    -- Nothing below runs unless this tenant provably owns the core data.
    IF NOT v_can_apply OR v_conflict = 'APP_WINS' THEN
      CONTINUE;
    END IF;

    v_source_updated_at := NULL;
    BEGIN
      v_source_updated_at := NULLIF(v_metadata->>'source_updated_at', '')::timestamptz;
    EXCEPTION WHEN others THEN
      v_source_updated_at := NULL;
    END;

    -- ---- Stock ----------------------------------------------------------
    IF v_master_type = 'STOCK_ITEM' AND COALESCE((v_agent.sync_config->'rules'->>'stock_tally_to_app')::boolean, true) THEN
      v_quantity := NULL;
      BEGIN
        v_quantity := COALESCE(NULLIF(v_metadata->>'closing_stock', '')::numeric, NULLIF(v_metadata->>'quantity', '')::numeric);
      EXCEPTION WHEN others THEN
        v_quantity := NULL;
      END;
      IF v_quantity IS NOT NULL THEN
        SELECT count(*), min(m.app_key) INTO v_match_count, v_app_key
        FROM public.tally_entity_mappings m
        WHERE m.tenant_id = v_agent.tenant_id AND m.source_product = v_job.source_product
          AND m.mapping_type = 'STOCK_ITEM' AND m.tally_ledger_name = v_name;
        IF v_match_count > 1 OR (v_match_count = 1 AND v_app_key !~* c_uuid_re) OR abs(v_quantity) >= 2000000000 THEN
          v_rejected := v_rejected + 1;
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
          v_applied := v_applied + v_rows;
        END IF;
      END IF;
    END IF;

    -- ---- Outstanding ----------------------------------------------------
    IF v_master_type = 'LEDGER' AND COALESCE((v_agent.sync_config->'rules'->>'outstandings_tally_to_app')::boolean, true) THEN
      v_outstanding := NULL;
      BEGIN
        v_outstanding := COALESCE(NULLIF(v_metadata->>'outstanding_amount', '')::numeric, NULLIF(v_metadata->>'closing_balance', '')::numeric);
      EXCEPTION WHEN others THEN
        v_outstanding := NULL;
      END;
      IF v_outstanding IS NOT NULL THEN
        SELECT count(*), min(m.app_key) INTO v_match_count, v_app_key
        FROM public.tally_entity_mappings m
        WHERE m.tenant_id = v_agent.tenant_id AND m.source_product = v_job.source_product
          AND m.mapping_type IN ('RETAILER', 'PARTY_LEDGER') AND m.tally_ledger_name = v_name;
        IF v_match_count > 1 OR (v_match_count = 1 AND v_app_key !~* c_uuid_re) THEN
          v_rejected := v_rejected + 1;
        ELSIF v_match_count = 1 THEN
          v_app_uuid := v_app_key::uuid;
          UPDATE public.retailers r
          SET pending_amount = v_outstanding, updated_at = now()
          WHERE r.id = v_app_uuid
            AND r.pending_amount IS DISTINCT FROM v_outstanding
            AND (v_conflict = 'TALLY_WINS' OR v_source_updated_at IS NULL OR r.updated_at IS NULL OR r.updated_at <= v_source_updated_at);
          GET DIAGNOSTICS v_rows = ROW_COUNT;
          v_applied := v_applied + v_rows;
        END IF;
      END IF;
    END IF;

    -- ---- Receipts -------------------------------------------------------
    IF v_master_type = 'LEDGER'
       AND COALESCE(v_metadata->>'record_type', '') = 'RECEIPT'
       AND COALESCE((v_agent.sync_config->'rules'->>'receipts_tally_to_app')::boolean, true) THEN
      v_tally_guid := COALESCE(NULLIF(v_record.value->>'tally_guid', ''), NULLIF(v_metadata->>'tally_guid', ''));
      v_party_name := COALESCE(NULLIF(v_metadata->>'party_name', ''), v_name);
      v_receipt_amount := NULL;
      BEGIN
        v_receipt_amount := NULLIF(v_metadata->>'amount', '')::numeric;
      EXCEPTION WHEN others THEN
        v_receipt_amount := NULL;
      END;
      IF v_tally_guid IS NULL OR v_receipt_amount IS NULL OR v_receipt_amount <= 0 THEN
        v_rejected := v_rejected + 1;
      ELSE
        PERFORM pg_advisory_xact_lock(hashtextextended(v_agent.tenant_id::text || ':' || v_tally_guid, 0));
        IF NOT EXISTS (
          SELECT 1 FROM public.tally_entity_mappings m
          WHERE m.tenant_id = v_agent.tenant_id AND m.source_product = v_job.source_product
            AND m.mapping_type = 'TALLY_RECEIPT' AND m.app_key = v_tally_guid
        ) THEN
          SELECT count(*), min(m.app_key) INTO v_match_count, v_app_key
          FROM public.tally_entity_mappings m
          WHERE m.tenant_id = v_agent.tenant_id AND m.source_product = v_job.source_product
            AND m.mapping_type IN ('RETAILER', 'PARTY_LEDGER') AND m.tally_ledger_name = v_party_name;
          IF v_match_count <> 1 OR v_app_key !~* c_uuid_re THEN
            v_rejected := v_rejected + 1;
          ELSE
            v_app_uuid := v_app_key::uuid;
            v_retailer_user_id := NULL;
            SELECT r.user_id INTO v_retailer_user_id FROM public.retailers r WHERE r.id = v_app_uuid;
            IF v_retailer_user_id IS NULL THEN
              v_rejected := v_rejected + 1;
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
                v_agent.tenant_id, v_job.source_product, 'TALLY_RECEIPT', v_tally_guid, v_payment_id::text
              ) ON CONFLICT DO NOTHING;
              v_applied := v_applied + 1;
            END IF;
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'cached', v_cached, 'applied', v_applied, 'rejected', v_rejected, 'core_apply_enabled', v_can_apply
  );
END;
$$;
REVOKE ALL ON FUNCTION public.tally_ack_agent_job(uuid, uuid, text, text, text, jsonb, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_ack_agent_job(uuid, uuid, text, text, text, jsonb, text, jsonb, text) TO service_role;
