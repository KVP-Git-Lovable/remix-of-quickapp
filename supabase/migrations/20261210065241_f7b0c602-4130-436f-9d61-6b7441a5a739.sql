CREATE TABLE IF NOT EXISTS public.tally_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  agent_name text NOT NULL DEFAULT 'TallyPrime Windows Agent',
  token_hash text,
  pairing_code text,
  company_name text,
  tally_port integer NOT NULL DEFAULT 9000,
  status text NOT NULL DEFAULT 'pending_pair' CHECK (status IN ('pending_pair', 'online', 'offline')),
  last_heartbeat_at timestamptz,
  sync_config jsonb NOT NULL DEFAULT '{"sync_interval_seconds":30,"conflict_resolution":"LATEST_TIMESTAMP","rules":{"invoices_app_to_tally":true,"retailers_app_to_tally":true,"receipts_app_to_tally":true,"ledgers_tally_to_app":true,"stock_tally_to_app":true,"outstandings_tally_to_app":true,"receipts_tally_to_app":true}}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tally_agents TO authenticated;
GRANT ALL ON public.tally_agents TO service_role;
ALTER TABLE public.tally_agents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "System admins manage Tally agents" ON public.tally_agents;
CREATE POLICY "System admins manage Tally agents" ON public.tally_agents
  FOR ALL TO authenticated
  USING (public.is_system_admin(auth.uid()))
  WITH CHECK (public.is_system_admin(auth.uid()));

CREATE TABLE IF NOT EXISTS public.tally_masters_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  agent_id uuid NOT NULL REFERENCES public.tally_agents(id) ON DELETE CASCADE,
  master_type text NOT NULL CHECK (master_type IN ('LEDGER', 'STOCK_ITEM', 'TAX_LEDGER', 'UNIT', 'GODOWN')),
  name text NOT NULL,
  parent_group text,
  tally_guid text,
  tally_alter_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, agent_id, master_type, name)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tally_masters_cache TO authenticated;
GRANT ALL ON public.tally_masters_cache TO service_role;
ALTER TABLE public.tally_masters_cache ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "System admins manage Tally masters cache" ON public.tally_masters_cache;
CREATE POLICY "System admins manage Tally masters cache" ON public.tally_masters_cache
  FOR ALL TO authenticated
  USING (public.is_system_admin(auth.uid()))
  WITH CHECK (public.is_system_admin(auth.uid()));

CREATE TABLE IF NOT EXISTS public.tally_entity_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  source_product text NOT NULL DEFAULT 'quickapp',
  mapping_type text NOT NULL,
  app_key text NOT NULL,
  tally_ledger_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, source_product, mapping_type, app_key)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tally_entity_mappings TO authenticated;
GRANT ALL ON public.tally_entity_mappings TO service_role;
ALTER TABLE public.tally_entity_mappings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "System admins manage Tally entity mappings" ON public.tally_entity_mappings;
CREATE POLICY "System admins manage Tally entity mappings" ON public.tally_entity_mappings
  FOR ALL TO authenticated
  USING (public.is_system_admin(auth.uid()))
  WITH CHECK (public.is_system_admin(auth.uid()));

CREATE TABLE IF NOT EXISTS public.tally_sync_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  source_product text NOT NULL DEFAULT 'quickapp',
  direction text NOT NULL CHECK (direction IN ('APP_TO_TALLY', 'TALLY_TO_APP')),
  record_type text NOT NULL,
  external_id text,
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'synced', 'failed')),
  retry_count integer NOT NULL DEFAULT 0,
  tally_guid text,
  tally_alter_id text,
  last_synced_hash text,
  tally_response jsonb,
  error_message text,
  locked_at timestamptz,
  locked_by uuid REFERENCES public.tally_agents(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  synced_at timestamptz,
  UNIQUE (tenant_id, idempotency_key)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tally_sync_queue TO authenticated;
GRANT ALL ON public.tally_sync_queue TO service_role;
ALTER TABLE public.tally_sync_queue ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "System admins manage Tally sync queue" ON public.tally_sync_queue;
CREATE POLICY "System admins manage Tally sync queue" ON public.tally_sync_queue
  FOR ALL TO authenticated
  USING (public.is_system_admin(auth.uid()))
  WITH CHECK (public.is_system_admin(auth.uid()));

CREATE UNIQUE INDEX IF NOT EXISTS tally_agents_pairing_code_idx ON public.tally_agents(pairing_code) WHERE pairing_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS tally_agents_tenant_idx ON public.tally_agents(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tally_masters_cache_lookup_idx ON public.tally_masters_cache(tenant_id, master_type, name);
CREATE INDEX IF NOT EXISTS tally_entity_mappings_lookup_idx ON public.tally_entity_mappings(tenant_id, source_product, mapping_type, tally_ledger_name);
CREATE INDEX IF NOT EXISTS tally_sync_queue_claim_idx ON public.tally_sync_queue(tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS tally_sync_queue_filter_idx ON public.tally_sync_queue(tenant_id, source_product, direction, record_type, status);

DROP TRIGGER IF EXISTS update_tally_agents_updated_at ON public.tally_agents;
CREATE TRIGGER update_tally_agents_updated_at BEFORE UPDATE ON public.tally_agents
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS update_tally_masters_cache_updated_at ON public.tally_masters_cache;
CREATE TRIGGER update_tally_masters_cache_updated_at BEFORE UPDATE ON public.tally_masters_cache
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS update_tally_entity_mappings_updated_at ON public.tally_entity_mappings;
CREATE TRIGGER update_tally_entity_mappings_updated_at BEFORE UPDATE ON public.tally_entity_mappings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS update_tally_sync_queue_updated_at ON public.tally_sync_queue;
CREATE TRIGGER update_tally_sync_queue_updated_at BEFORE UPDATE ON public.tally_sync_queue
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.tally_generate_agent_pairing(
  p_tenant_id uuid,
  p_agent_name text DEFAULT 'TallyPrime Windows Agent',
  p_tally_port integer DEFAULT 9000,
  p_agent_id uuid DEFAULT NULL
)
RETURNS TABLE(agent_id uuid, pairing_code text, agent_token text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agent_id uuid;
  v_pairing_code text;
  v_agent_token text;
BEGIN
  IF NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only system administrators can manage Tally agents' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_tenant_id) THEN
    RAISE EXCEPTION 'Unknown tenant' USING ERRCODE = '22023';
  END IF;
  IF p_tally_port < 1 OR p_tally_port > 65535 THEN
    RAISE EXCEPTION 'Tally port must be between 1 and 65535' USING ERRCODE = '22023';
  END IF;

  v_pairing_code := 'TALLY-' || upper(encode(extensions.gen_random_bytes(6), 'hex'));
  v_agent_token := 'tally_agent_' || encode(extensions.gen_random_bytes(32), 'hex');

  IF p_agent_id IS NOT NULL THEN
    UPDATE public.tally_agents a
    SET pairing_code = v_pairing_code,
        token_hash = encode(extensions.digest(v_agent_token, 'sha256'), 'hex'),
        agent_name = NULLIF(btrim(p_agent_name), ''),
        tally_port = p_tally_port,
        status = 'pending_pair',
        last_heartbeat_at = NULL
    WHERE a.id = p_agent_id AND a.tenant_id = p_tenant_id
    RETURNING a.id INTO v_agent_id;
    IF v_agent_id IS NULL THEN
      RAISE EXCEPTION 'Tally agent not found for this tenant' USING ERRCODE = 'P0002';
    END IF;
  ELSE
    INSERT INTO public.tally_agents (
      tenant_id, agent_name, token_hash, pairing_code, tally_port, status
    ) VALUES (
      p_tenant_id,
      COALESCE(NULLIF(btrim(p_agent_name), ''), 'TallyPrime Windows Agent'),
      encode(extensions.digest(v_agent_token, 'sha256'), 'hex'),
      v_pairing_code,
      p_tally_port,
      'pending_pair'
    ) RETURNING id INTO v_agent_id;
  END IF;

  RETURN QUERY SELECT v_agent_id, v_pairing_code, v_agent_token;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_generate_agent_pairing(uuid, text, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tally_generate_agent_pairing(uuid, text, integer, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.tally_claim_agent_jobs(
  p_agent_id uuid,
  p_limit integer DEFAULT 20
)
RETURNS SETOF public.tally_sync_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant_id uuid;
BEGIN
  UPDATE public.tally_agents a
  SET status = 'online', last_heartbeat_at = now()
  WHERE a.id = p_agent_id
  RETURNING a.tenant_id INTO v_tenant_id;
  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Tally agent not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT q.id
    FROM public.tally_sync_queue q
    WHERE q.tenant_id = v_tenant_id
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
REVOKE ALL ON FUNCTION public.tally_claim_agent_jobs(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_claim_agent_jobs(uuid, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.tally_ack_agent_job(
  p_agent_id uuid,
  p_job_id uuid,
  p_status text,
  p_tally_guid text DEFAULT NULL,
  p_tally_alter_id text DEFAULT NULL,
  p_tally_response jsonb DEFAULT NULL,
  p_error_message text DEFAULT NULL,
  p_records jsonb DEFAULT '[]'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agent public.tally_agents%ROWTYPE;
  v_job public.tally_sync_queue%ROWTYPE;
  v_record record;
  v_name text;
  v_master_type text;
  v_metadata jsonb;
  v_source_product text;
  v_conflict text;
  v_app_key text;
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
  IF p_status NOT IN ('synced', 'failed') THEN
    RAISE EXCEPTION 'Acknowledgement status must be synced or failed' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_agent FROM public.tally_agents WHERE id = p_agent_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tally agent not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_job
  FROM public.tally_sync_queue
  WHERE id = p_job_id AND tenant_id = v_agent.tenant_id AND locked_by = p_agent_id AND status = 'processing'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Queue job is not claimed by this agent' USING ERRCODE = 'P0002';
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
  SET status = 'online', last_heartbeat_at = now(), company_name = COALESCE(a.company_name, p_tally_response->>'company_name')
  WHERE a.id = p_agent_id;

  IF p_status <> 'synced' OR v_job.direction <> 'TALLY_TO_APP' THEN
    RETURN;
  END IF;

  v_conflict := upper(COALESCE(v_agent.sync_config->>'conflict_resolution', 'LATEST_TIMESTAMP'));

  FOR v_record IN SELECT value FROM jsonb_array_elements(COALESCE(p_records, '[]'::jsonb)) LOOP
    v_name := NULLIF(btrim(v_record.value->>'name'), '');
    v_master_type := upper(COALESCE(v_record.value->>'master_type', 'LEDGER'));
    v_metadata := COALESCE(v_record.value->'metadata', '{}'::jsonb);
    v_source_product := COALESCE(NULLIF(btrim(v_record.value->>'source_product'), ''), 'quickapp');
    IF v_name IS NULL OR v_master_type NOT IN ('LEDGER', 'STOCK_ITEM', 'TAX_LEDGER', 'UNIT', 'GODOWN') THEN
      CONTINUE;
    END IF;

    INSERT INTO public.tally_masters_cache (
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

    IF v_conflict = 'APP_WINS' THEN
      CONTINUE;
    END IF;

    v_source_updated_at := NULL;
    BEGIN
      v_source_updated_at := NULLIF(v_metadata->>'source_updated_at', '')::timestamptz;
    EXCEPTION WHEN invalid_datetime_format THEN
      v_source_updated_at := NULL;
    END;

    IF v_master_type = 'STOCK_ITEM' AND COALESCE((v_agent.sync_config->'rules'->>'stock_tally_to_app')::boolean, true) THEN
      v_quantity := NULL;
      BEGIN
        v_quantity := COALESCE(NULLIF(v_metadata->>'closing_stock', '')::numeric, NULLIF(v_metadata->>'quantity', '')::numeric);
      EXCEPTION WHEN invalid_text_representation THEN
        v_quantity := NULL;
      END;
      SELECT m.app_key INTO v_app_key
      FROM public.tally_entity_mappings m
      WHERE m.tenant_id = v_agent.tenant_id AND m.source_product = v_source_product
        AND m.mapping_type = 'STOCK_ITEM' AND m.tally_ledger_name = v_name
      LIMIT 1;
      IF v_app_key IS NOT NULL AND v_quantity IS NOT NULL THEN
        BEGIN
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
          END IF;
        EXCEPTION WHEN invalid_text_representation THEN
          v_app_uuid := NULL;
        END;
      END IF;
    END IF;

    IF v_master_type = 'LEDGER' AND COALESCE((v_agent.sync_config->'rules'->>'outstandings_tally_to_app')::boolean, true) THEN
      v_outstanding := NULL;
      BEGIN
        v_outstanding := COALESCE(NULLIF(v_metadata->>'outstanding_amount', '')::numeric, NULLIF(v_metadata->>'closing_balance', '')::numeric);
      EXCEPTION WHEN invalid_text_representation THEN
        v_outstanding := NULL;
      END;
      SELECT m.app_key INTO v_app_key
      FROM public.tally_entity_mappings m
      WHERE m.tenant_id = v_agent.tenant_id AND m.source_product = v_source_product
        AND m.mapping_type IN ('RETAILER', 'PARTY_LEDGER') AND m.tally_ledger_name = v_name
      LIMIT 1;
      IF v_app_key IS NOT NULL AND v_outstanding IS NOT NULL THEN
        BEGIN
          v_app_uuid := v_app_key::uuid;
          UPDATE public.retailers r
          SET pending_amount = v_outstanding, updated_at = now()
          WHERE r.id = v_app_uuid
            AND r.pending_amount IS DISTINCT FROM v_outstanding
            AND (v_conflict = 'TALLY_WINS' OR v_source_updated_at IS NULL OR r.updated_at IS NULL OR r.updated_at <= v_source_updated_at);
        EXCEPTION WHEN invalid_text_representation THEN
          v_app_uuid := NULL;
        END;
      END IF;
    END IF;

    IF v_master_type = 'LEDGER'
       AND COALESCE(v_metadata->>'record_type', '') = 'RECEIPT'
       AND COALESCE((v_agent.sync_config->'rules'->>'receipts_tally_to_app')::boolean, true) THEN
      v_tally_guid := COALESCE(NULLIF(v_record.value->>'tally_guid', ''), NULLIF(v_metadata->>'tally_guid', ''));
      v_party_name := COALESCE(NULLIF(v_metadata->>'party_name', ''), v_name);
      v_receipt_amount := NULL;
      BEGIN
        v_receipt_amount := NULLIF(v_metadata->>'amount', '')::numeric;
      EXCEPTION WHEN invalid_text_representation THEN
        v_receipt_amount := NULL;
      END;
      IF v_tally_guid IS NOT NULL AND v_receipt_amount IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(v_agent.tenant_id::text || ':' || v_tally_guid, 0));
        IF NOT EXISTS (
          SELECT 1 FROM public.tally_entity_mappings m
          WHERE m.tenant_id = v_agent.tenant_id AND m.source_product = v_source_product
            AND m.mapping_type = 'TALLY_RECEIPT' AND m.app_key = v_tally_guid
        ) THEN
          SELECT m.app_key INTO v_app_key
          FROM public.tally_entity_mappings m
          WHERE m.tenant_id = v_agent.tenant_id AND m.source_product = v_source_product
            AND m.mapping_type IN ('RETAILER', 'PARTY_LEDGER') AND m.tally_ledger_name = v_party_name
          LIMIT 1;
          BEGIN
            v_app_uuid := v_app_key::uuid;
            SELECT r.user_id INTO v_retailer_user_id FROM public.retailers r WHERE r.id = v_app_uuid;
            IF v_retailer_user_id IS NOT NULL THEN
              INSERT INTO public.retailer_payment_collections (
                retailer_id, amount, payment_method, notes, collected_by_user_id, revenue_owner_id, collected_at
              ) VALUES (
                v_app_uuid, v_receipt_amount, 'TALLY', 'Tally receipt ' || v_tally_guid,
                v_retailer_user_id, v_retailer_user_id, COALESCE(v_source_updated_at, now())
              ) RETURNING id INTO v_payment_id;
              INSERT INTO public.tally_entity_mappings (
                tenant_id, source_product, mapping_type, app_key, tally_ledger_name
              ) VALUES (
                v_agent.tenant_id, v_source_product, 'TALLY_RECEIPT', v_tally_guid, v_payment_id::text
              ) ON CONFLICT DO NOTHING;
            END IF;
          EXCEPTION WHEN invalid_text_representation THEN
            v_app_uuid := NULL;
          END;
        END IF;
      END IF;
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_ack_agent_job(uuid, uuid, text, text, text, jsonb, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_ack_agent_job(uuid, uuid, text, text, text, jsonb, text, jsonb) TO service_role;