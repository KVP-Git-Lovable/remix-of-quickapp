CREATE OR REPLACE FUNCTION public.tally_generate_agent_pairing(
  p_tenant_id uuid,
  p_agent_name text DEFAULT 'TallyPrime Windows Agent',
  p_tally_port integer DEFAULT 9000,
  p_agent_id uuid DEFAULT NULL
)
RETURNS TABLE(agent_id uuid, pairing_code text, agent_token text)
LANGUAGE plpgsql
SECURITY INVOKER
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
    SET pairing_code = v_pairing_code, token_hash = encode(extensions.digest(v_agent_token, 'sha256'), 'hex'),
        agent_name = NULLIF(btrim(p_agent_name), ''), tally_port = p_tally_port,
        status = 'pending_pair', last_heartbeat_at = NULL
    WHERE a.id = p_agent_id AND a.tenant_id = p_tenant_id
    RETURNING a.id INTO v_agent_id;
    IF v_agent_id IS NULL THEN
      RAISE EXCEPTION 'Tally agent not found for this tenant' USING ERRCODE = 'P0002';
    END IF;
  ELSE
    INSERT INTO public.tally_agents (tenant_id, agent_name, token_hash, pairing_code, tally_port, status)
    VALUES (p_tenant_id, COALESCE(NULLIF(btrim(p_agent_name), ''), 'TallyPrime Windows Agent'),
      encode(extensions.digest(v_agent_token, 'sha256'), 'hex'), v_pairing_code, p_tally_port, 'pending_pair')
    RETURNING id INTO v_agent_id;
  END IF;
  RETURN QUERY SELECT v_agent_id, v_pairing_code, v_agent_token;
END;
$$;
REVOKE ALL ON FUNCTION public.tally_generate_agent_pairing(uuid, text, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tally_generate_agent_pairing(uuid, text, integer, uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS "System admins manage Tally agents" ON public.tally_agents;
CREATE POLICY "System admins manage Tally agents" ON public.tally_agents FOR ALL TO authenticated
  USING (public.is_system_admin((select auth.uid()))) WITH CHECK (public.is_system_admin((select auth.uid())));
DROP POLICY IF EXISTS "System admins manage Tally masters cache" ON public.tally_masters_cache;
CREATE POLICY "System admins manage Tally masters cache" ON public.tally_masters_cache FOR ALL TO authenticated
  USING (public.is_system_admin((select auth.uid()))) WITH CHECK (public.is_system_admin((select auth.uid())));
DROP POLICY IF EXISTS "System admins manage Tally entity mappings" ON public.tally_entity_mappings;
CREATE POLICY "System admins manage Tally entity mappings" ON public.tally_entity_mappings FOR ALL TO authenticated
  USING (public.is_system_admin((select auth.uid()))) WITH CHECK (public.is_system_admin((select auth.uid())));
DROP POLICY IF EXISTS "System admins manage Tally sync queue" ON public.tally_sync_queue;
CREATE POLICY "System admins manage Tally sync queue" ON public.tally_sync_queue FOR ALL TO authenticated
  USING (public.is_system_admin((select auth.uid()))) WITH CHECK (public.is_system_admin((select auth.uid())));

CREATE INDEX IF NOT EXISTS tally_masters_cache_agent_id_idx ON public.tally_masters_cache(agent_id);
CREATE INDEX IF NOT EXISTS tally_sync_queue_locked_by_idx ON public.tally_sync_queue(locked_by);