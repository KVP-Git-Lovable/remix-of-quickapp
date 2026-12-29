-- =====================================================================
-- Two-way sync of retailer details with TallyPrime.
--
--   QuickApp -> Tally  a trigger on retailers queues a LEDGER job that names
--                      only the fields that changed.
--   Tally -> QuickApp  a trigger on tally_masters_cache compares each pulled
--                      ledger with its retailer, field by field.
--   Keeping it going   a trigger on tally_agents re-arms one pull job while the
--                      connector is polling. It is always the same queue row.
--
-- Additive only. No existing function, table, policy or row is changed, and
-- applying this file queues nothing and updates no retailer. Everything starts
-- with the next change in QuickApp and the next poll of a connector.
-- Needs a connector that reports ledger details (an older one is ignored).
--
-- Rules
--   * A blank never erases a value, on either side.
--   * Each field is compared with the value both sides last agreed on
--     (last_synced_fields). Changed on one side: copied to the other. Changed
--     on both, different from the start, or refused by Tally: left alone and
--     listed in tally_sync_review. retailers.updated_at is not used: a balance update
--     changes it too.
--   * Retailers that share one ledger name are left alone and listed.
--   * A retailer deleted in QuickApp is not created again from Tally.
--   * A problem here never stops a retailer from being saved, nor a pull.
-- =====================================================================

ALTER TABLE public.retailers
  ADD COLUMN IF NOT EXISTS pincode text,
  ADD COLUMN IF NOT EXISTS country text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS pan_number text,
  ADD COLUMN IF NOT EXISTS gst_registration_type text;

ALTER TABLE public.tally_entity_mappings
  ADD COLUMN IF NOT EXISTS tally_guid text,
  ADD COLUMN IF NOT EXISTS last_synced_fields jsonb,
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz;
CREATE INDEX IF NOT EXISTS tally_entity_mappings_guid_idx
  ON public.tally_entity_mappings (tenant_id, mapping_type, tally_guid) WHERE tally_guid IS NOT NULL;
CREATE INDEX IF NOT EXISTS tally_entity_mappings_lower_name_idx
  ON public.tally_entity_mappings (tenant_id, mapping_type, lower(btrim(tally_ledger_name)));
CREATE INDEX IF NOT EXISTS retailers_lower_name_idx ON public.retailers (lower(btrim(name)));
-- tally_entity_mappings.app_key is text: without this every pulled ledger reads the whole retailers table.
CREATE INDEX IF NOT EXISTS retailers_id_text_idx ON public.retailers ((id::text));

-- ---------------------------------------------------------------------
-- What a person has to decide
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tally_sync_review (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  retailer_id uuid,
  tally_name text NOT NULL,
  -- A field name for a difference; '' when the whole ledger is concerned.
  field text NOT NULL DEFAULT '',
  quickapp_value text,
  tally_value text,
  reason text NOT NULL CHECK (reason IN ('different_values', 'shared_ledger', 'several_retailers', 'name_in_use', 'same_gst_number', 'no_default_beat', 'error')),
  detail text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS tally_sync_review_key
  ON public.tally_sync_review (tenant_id, lower(tally_name), field, reason);
ALTER TABLE public.tally_sync_review ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tally_sync_review FROM anon, authenticated;
GRANT SELECT ON public.tally_sync_review TO authenticated;
GRANT ALL ON public.tally_sync_review TO service_role;
DROP POLICY IF EXISTS "System admins read Tally sync reviews" ON public.tally_sync_review;
CREATE POLICY "System admins read Tally sync reviews" ON public.tally_sync_review
  FOR SELECT TO authenticated USING (public.is_system_admin(auth.uid()));

CREATE OR REPLACE FUNCTION public.tally_note_review(
  p_tenant_id uuid, p_retailer_id uuid, p_tally_name text, p_field text, p_reason text,
  p_quickapp text DEFAULT NULL, p_tally text DEFAULT NULL, p_detail text DEFAULT NULL
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  -- An ignored entry stays ignored until one of its values changes.
  INSERT INTO public.tally_sync_review AS r (tenant_id, retailer_id, tally_name, field, reason, quickapp_value, tally_value, detail)
  VALUES (p_tenant_id, p_retailer_id, p_tally_name, p_field, p_reason, p_quickapp, p_tally, p_detail)
  ON CONFLICT (tenant_id, lower(tally_name), field, reason) DO UPDATE
  SET retailer_id = EXCLUDED.retailer_id, quickapp_value = EXCLUDED.quickapp_value, tally_value = EXCLUDED.tally_value,
      detail = EXCLUDED.detail, status = 'open', updated_at = now()
  WHERE r.status = 'resolved'
     OR (r.retailer_id, r.quickapp_value, r.tally_value, r.detail)
        IS DISTINCT FROM (EXCLUDED.retailer_id, EXCLUDED.quickapp_value, EXCLUDED.tally_value, EXCLUDED.detail);
$$;

-- ---------------------------------------------------------------------
-- Fields
-- ---------------------------------------------------------------------
-- The text of a field, or NULL for anything that means "not filled in".
CREATE OR REPLACE FUNCTION public.tally_detail_text(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN lower(btrim(p_value)) IN ('', 'not applicable', 'imported from tallyprime') THEN NULL ELSE btrim(p_value) END;
$$;

-- The form in which two values are compared: Tally splits addresses into lines, people type phone numbers in many ways.
CREATE OR REPLACE FUNCTION public.tally_detail_key(p_field text, p_value text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN public.tally_detail_text(p_value) IS NULL THEN NULL
    WHEN p_field = 'phone' AND length(regexp_replace(p_value, '\D', '', 'g')) >= 10 THEN right(regexp_replace(p_value, '\D', '', 'g'), 10)
    WHEN p_field IN ('gstin', 'pan', 'pincode') THEN upper(regexp_replace(p_value, '\s', '', 'g'))
    WHEN p_field = 'name' THEN lower(btrim(p_value))
    ELSE lower(btrim(regexp_replace(p_value, '[\s,.;:/-]+', ' ', 'g')))
  END;
$$;

-- A retailer's details under the names shared with the connector. Blanks are left out.
CREATE OR REPLACE FUNCTION public.tally_retailer_fields(p_retailer public.retailers)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'name', public.tally_detail_text(p_retailer.name),
    'address', public.tally_detail_text(p_retailer.address),
    'phone', public.tally_detail_text(p_retailer.phone),
    'state', public.tally_detail_text(p_retailer.state),
    'pincode', public.tally_detail_text(p_retailer.pincode),
    'country', public.tally_detail_text(p_retailer.country),
    'contact_name', public.tally_detail_text(p_retailer.contact_name),
    'email', public.tally_detail_text(p_retailer.email),
    'gstin', public.tally_detail_text(p_retailer.gst_number),
    'gst_registration_type', public.tally_detail_text(p_retailer.gst_registration_type),
    'pan', public.tally_detail_text(p_retailer.pan_number)
  ));
$$;

-- Writes values that came from Tally. The flag keeps the retailer trigger from sending them back.
CREATE OR REPLACE FUNCTION public.tally_write_retailer_fields(p_retailer_id uuid, p_fields jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM set_config('app.tally_sync_origin', 'tally', true);
  UPDATE public.retailers r SET
    name = COALESCE(p_fields->>'name', r.name),
    address = COALESCE(p_fields->>'address', r.address),
    phone = COALESCE(p_fields->>'phone', r.phone),
    state = COALESCE(p_fields->>'state', r.state),
    pincode = COALESCE(p_fields->>'pincode', r.pincode),
    country = COALESCE(p_fields->>'country', r.country),
    contact_name = COALESCE(p_fields->>'contact_name', r.contact_name),
    email = COALESCE(p_fields->>'email', r.email),
    gst_number = COALESCE(p_fields->>'gstin', r.gst_number),
    gst_registration_type = COALESCE(p_fields->>'gst_registration_type', r.gst_registration_type),
    pan_number = COALESCE(p_fields->>'pan', r.pan_number)
  WHERE r.id = p_retailer_id;
  PERFORM set_config('app.tally_sync_origin', '', true);
END;
$$;

-- ---------------------------------------------------------------------
-- QuickApp -> Tally
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_queue_ledger(p_tenant_id uuid, p_retailer_id uuid, p_payload jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- A job that is still waiting takes the new values along. Its own previous_name wins: that is the name Tally knows.
  UPDATE public.tally_sync_queue q
  SET payload = q.payload || p_payload || jsonb_strip_nulls(jsonb_build_object('previous_name', COALESCE(q.payload->>'previous_name', p_payload->>'previous_name')))
  WHERE q.id = (
    SELECT w.id FROM public.tally_sync_queue w
    WHERE w.tenant_id = p_tenant_id AND w.direction = 'APP_TO_TALLY' AND w.record_type = 'LEDGER'
      AND w.external_id = p_retailer_id::text AND w.status = 'pending'
    ORDER BY w.created_at DESC LIMIT 1 FOR UPDATE);
  IF FOUND THEN RETURN; END IF;

  INSERT INTO public.tally_sync_queue (tenant_id, source_product, direction, record_type, external_id, idempotency_key, payload)
  VALUES (p_tenant_id, 'quickapp', 'APP_TO_TALLY', 'LEDGER', p_retailer_id::text,
    -- A key of its own per change: changing a value and changing it back are two jobs.
    'quickapp:ledger:' || p_retailer_id::text || ':' || gen_random_uuid()::text,
    -- "create" is safe for a ledger that exists: the connector reads first and alters it.
    jsonb_build_object('action', 'create', 'parent_group', 'Sundry Debtors') || p_payload);
END;
$$;

CREATE OR REPLACE FUNCTION public.tally_retailer_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant_id uuid;
  v_config jsonb;
  v_new jsonb;
  v_old jsonb;
  v_changed jsonb;
  v_ledger text;
BEGIN
  IF current_setting('app.tally_sync_origin', true) = 'tally' THEN RETURN NULL; END IF;
  BEGIN
    v_new := public.tally_retailer_fields(NEW);
    IF v_new->>'name' IS NULL THEN RETURN NULL; END IF;

    -- Retailers carry no company, so this works in a single-company database only.
    IF (SELECT count(*) FROM (SELECT 1 FROM public.companies LIMIT 2) c) <> 1 THEN RETURN NULL; END IF;
    SELECT a.tenant_id, a.sync_config INTO v_tenant_id, v_config
    FROM public.tally_agents a JOIN public.companies c ON c.id = a.tenant_id
    WHERE a.token_hash IS NOT NULL ORDER BY a.last_heartbeat_at DESC NULLS LAST LIMIT 1;
    IF v_tenant_id IS NULL OR COALESCE(v_config->'rules'->>'retailers_app_to_tally', 'true') = 'false' THEN RETURN NULL; END IF;

    IF TG_OP = 'INSERT' THEN
      IF NEW.entity_type <> 'retailer' THEN RETURN NULL; END IF;
      IF EXISTS (SELECT 1 FROM public.tally_entity_mappings m JOIN public.retailers r ON r.id::text = m.app_key
                 WHERE m.tenant_id = v_tenant_id AND m.mapping_type = 'RETAILER' AND lower(btrim(m.tally_ledger_name)) = lower(v_new->>'name')) THEN
        PERFORM public.tally_note_review(v_tenant_id, NEW.id, v_new->>'name', '', 'shared_ledger', NULL, NULL,
          'A new retailer has the name of one that is already linked to this ledger. Its details are not sent.');
        RETURN NULL;
      END IF;
      INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name)
      VALUES (v_tenant_id, 'quickapp', 'RETAILER', NEW.id::text, v_new->>'name')
      ON CONFLICT (tenant_id, source_product, mapping_type, app_key) DO NOTHING;
      -- Tally may have this ledger already: then the next pull compares the two instead of overwriting one.
      IF NOT EXISTS (SELECT 1 FROM public.tally_masters_cache c
                     WHERE c.tenant_id = v_tenant_id AND c.master_type = 'LEDGER' AND lower(btrim(c.name)) = lower(v_new->>'name')) THEN
        PERFORM public.tally_queue_ledger(v_tenant_id, NEW.id, v_new);
      END IF;
      RETURN NULL;
    END IF;

    v_old := public.tally_retailer_fields(OLD);
    SELECT jsonb_object_agg(n.key, n.value) INTO v_changed
    FROM jsonb_each_text(v_new) n
    WHERE public.tally_detail_key(n.key, n.value) IS DISTINCT FROM public.tally_detail_key(n.key, v_old->>n.key)
       OR (n.key = 'name' AND n.value IS DISTINCT FROM v_old->>'name');
    IF v_changed IS NULL THEN RETURN NULL; END IF;

    SELECT m.tally_ledger_name INTO v_ledger FROM public.tally_entity_mappings m
    WHERE m.tenant_id = v_tenant_id AND m.source_product = 'quickapp' AND m.mapping_type = 'RETAILER' AND m.app_key = NEW.id::text;
    IF v_ledger IS NULL THEN RETURN NULL; END IF; -- not linked to Tally
    IF public.tally_ledger_is_shared(v_tenant_id, v_ledger) THEN
      PERFORM public.tally_note_review(v_tenant_id, NULL, v_ledger, '', 'shared_ledger', NULL, NULL, 'Several retailers are linked to this ledger. None of their details are synced.');
      RETURN NULL;
    END IF;
    PERFORM public.tally_queue_ledger(v_tenant_id, NEW.id, v_changed || jsonb_build_object('name', v_new->>'name')
      || CASE WHEN v_ledger IS DISTINCT FROM v_new->>'name' THEN jsonb_build_object('previous_name', v_ledger) ELSE '{}'::jsonb END);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[tally] retailer % was saved but not queued for Tally: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.tally_ledger_is_shared(p_tenant_id uuid, p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*) > 1 FROM public.tally_entity_mappings m JOIN public.retailers r ON r.id::text = m.app_key
  WHERE m.tenant_id = p_tenant_id AND m.mapping_type = 'RETAILER' AND lower(btrim(m.tally_ledger_name)) = lower(btrim(p_name));
$$;

DROP TRIGGER IF EXISTS tally_retailer_details ON public.retailers;
CREATE TRIGGER tally_retailer_details
  AFTER INSERT OR UPDATE OF name, address, phone, state, pincode, country, contact_name, email, gst_number, gst_registration_type, pan_number
  ON public.retailers FOR EACH ROW EXECUTE FUNCTION public.tally_retailer_changed();

-- ---------------------------------------------------------------------
-- Tally -> QuickApp
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_apply_ledger_details(p_ledger public.tally_masters_cache)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_fields CONSTANT text[] := ARRAY['name', 'address', 'phone', 'state', 'pincode', 'country', 'contact_name', 'email', 'gstin', 'gst_registration_type', 'pan'];
  v_meta jsonb := p_ledger.metadata;
  v_name text := btrim(p_ledger.name);
  v_config jsonb;
  v_tally_wins boolean;
  v_map public.tally_entity_mappings%ROWTYPE;
  v_retailer public.retailers%ROWTYPE;
  v_ids uuid[];
  v_user_id uuid;
  v_beat_id text;
  v_mine jsonb;
  v_base jsonb;
  v_write jsonb := '{}'::jsonb;
  v_send jsonb := '{}'::jsonb;
  f text;
  t text; q text; b text;
BEGIN
  -- Older connectors report an address that is blank even when TallyPrime shows one. Only the new one names the PIN code.
  IF p_ledger.master_type <> 'LEDGER' OR NOT (v_meta ?& ARRAY['address', 'pincode']) THEN RETURN; END IF;
  IF NOT (lower(COALESCE(p_ledger.parent_group, '')) = 'sundry debtors' OR COALESCE(v_meta->>'customer_group', 'false') = 'true') THEN RETURN; END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM public.companies LIMIT 2) c) <> 1 THEN RETURN; END IF;
  SELECT a.sync_config INTO v_config FROM public.tally_agents a JOIN public.companies c ON c.id = a.tenant_id WHERE a.id = p_ledger.agent_id;
  IF NOT FOUND OR COALESCE(v_config->'rules'->>'ledgers_tally_to_app', 'true') = 'false' THEN RETURN; END IF;
  IF upper(COALESCE(v_config->>'conflict_resolution', '')) = 'APP_WINS' THEN RETURN; END IF;
  v_tally_wins := upper(COALESCE(v_config->>'conflict_resolution', '')) = 'TALLY_WINS';

  -- Two connectors, or a pull and an import, must not create the same retailer twice.
  PERFORM pg_advisory_xact_lock(hashtextextended('tally_ledger_details:' || p_ledger.tenant_id::text, 0));

  -- 1. Which retailer is it? Tally's identifier survives a rename there; the name is the fallback.
  SELECT * INTO v_map FROM public.tally_entity_mappings m
  WHERE m.tenant_id = p_ledger.tenant_id AND m.mapping_type = 'RETAILER' AND m.tally_guid = p_ledger.tally_guid LIMIT 1;
  IF NOT FOUND THEN
    SELECT * INTO v_map FROM public.tally_entity_mappings m
    WHERE m.tenant_id = p_ledger.tenant_id AND m.mapping_type = 'RETAILER' AND lower(btrim(m.tally_ledger_name)) = lower(v_name)
    ORDER BY EXISTS (SELECT 1 FROM public.retailers r WHERE r.id::text = m.app_key) DESC, m.created_at LIMIT 1;
  END IF;
  IF public.tally_ledger_is_shared(p_ledger.tenant_id, v_name) THEN
    PERFORM public.tally_note_review(p_ledger.tenant_id, NULL, v_name, '', 'shared_ledger', NULL, NULL, 'Several retailers are linked to this ledger. None of their details are synced.');
    RETURN;
  END IF;

  IF v_map.id IS NULL THEN
    SELECT array_agg(r.id) INTO v_ids FROM (SELECT id FROM public.retailers WHERE lower(btrim(name)) = lower(v_name) LIMIT 2) r;
    IF cardinality(v_ids) > 1 THEN
      PERFORM public.tally_note_review(p_ledger.tenant_id, NULL, v_name, '', 'several_retailers', NULL, NULL, 'More than one retailer has this name. Link the right one, or rename the others.');
      RETURN;
    ELSIF cardinality(v_ids) = 1 THEN
      SELECT * INTO v_map FROM public.tally_entity_mappings m
      WHERE m.tenant_id = p_ledger.tenant_id AND m.source_product = 'quickapp' AND m.mapping_type = 'RETAILER' AND m.app_key = v_ids[1]::text;
      IF FOUND AND v_map.tally_guid IS NOT NULL THEN
        PERFORM public.tally_note_review(p_ledger.tenant_id, v_ids[1], v_name, '', 'name_in_use', NULL, NULL, 'The retailer with this name is linked to another ledger: ' || v_map.tally_ledger_name);
        RETURN;
      ELSIF v_map.id IS NULL THEN
        INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name)
        VALUES (p_ledger.tenant_id, 'quickapp', 'RETAILER', v_ids[1]::text, v_name) RETURNING * INTO v_map;
      END IF;
    ELSE
      -- A ledger QuickApp does not know: a new retailer, unless its GST number says who it is.
      IF COALESCE(v_config->>'import_new_ledgers', 'true') = 'false' THEN RETURN; END IF;
      SELECT array_agg(r.id) INTO v_ids FROM (
        SELECT id FROM public.retailers
        WHERE length(public.tally_detail_key('gstin', v_meta->>'gstin')) = 15
          AND public.tally_detail_key('gstin', gst_number) = public.tally_detail_key('gstin', v_meta->>'gstin') LIMIT 1) r;
      IF v_ids IS NOT NULL THEN
        PERFORM public.tally_note_review(p_ledger.tenant_id, v_ids[1], v_name, 'gstin', 'same_gst_number', NULL, v_meta->>'gstin', 'A retailer with another name has this GST number. No second retailer was created.');
        RETURN;
      END IF;
      -- Where it goes: the configured owner and beat, else those of the ledgers imported before.
      SELECT COALESCE(NULLIF(v_config->>'import_user_id', '')::uuid, r.user_id), COALESCE(NULLIF(v_config->>'import_beat_id', ''), r.beat_id)
      INTO v_user_id, v_beat_id
      FROM (SELECT 1) one LEFT JOIN LATERAL (
        SELECT x.user_id, x.beat_id FROM public.retailers x JOIN public.tally_entity_mappings m ON m.app_key = x.id::text AND m.mapping_type = 'RETAILER'
        WHERE x.address = 'Imported from TallyPrime' ORDER BY x.created_at DESC LIMIT 1) r ON true;
      IF v_user_id IS NULL OR v_beat_id IS NULL THEN
        PERFORM public.tally_note_review(p_ledger.tenant_id, NULL, v_name, '', 'no_default_beat', NULL, NULL, 'Choose an owner and a beat for retailers that come from Tally (import_user_id and import_beat_id).');
        RETURN;
      END IF;
      PERFORM set_config('app.tally_sync_origin', 'tally', true);
      INSERT INTO public.retailers (user_id, beat_id, name, address, status, pending_amount)
      VALUES (v_user_id, v_beat_id, v_name, 'Imported from TallyPrime', 'active', 0) RETURNING * INTO v_retailer;
      PERFORM set_config('app.tally_sync_origin', '', true);
      INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name)
      VALUES (p_ledger.tenant_id, 'quickapp', 'RETAILER', v_retailer.id::text, v_name) RETURNING * INTO v_map;
    END IF;
  END IF;

  SELECT * INTO v_retailer FROM public.retailers r WHERE r.id::text = v_map.app_key FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF; -- deleted in QuickApp

  -- 2. A change that is still on its way to Tally: what was pulled is already out of date.
  IF EXISTS (SELECT 1 FROM public.tally_sync_queue w WHERE w.tenant_id = p_ledger.tenant_id AND w.direction = 'APP_TO_TALLY'
             AND w.record_type = 'LEDGER' AND w.external_id = v_map.app_key AND w.status IN ('pending', 'processing')) THEN RETURN; END IF;

  -- 3. Field by field: t in Tally, q in QuickApp, b what both last agreed on.
  v_mine := public.tally_retailer_fields(v_retailer);
  v_base := COALESCE(v_map.last_synced_fields, '{}'::jsonb);
  IF NOT (v_base ? 'name') THEN v_base := v_base || jsonb_build_object('name', v_map.tally_ledger_name); END IF;
  FOREACH f IN ARRAY v_fields LOOP
    CONTINUE WHEN f <> 'name' AND NOT (v_meta ? f);
    t := CASE WHEN f = 'name' THEN v_name ELSE public.tally_detail_text(v_meta->>f) END;
    q := v_mine->>f;
    b := v_base->>f;
    IF t IS NULL THEN
      IF q IS NOT NULL AND v_map.last_synced_at IS NULL THEN v_send := v_send || jsonb_build_object(f, q); END IF;
    ELSIF q IS NULL THEN
      v_write := v_write || jsonb_build_object(f, t);
      v_base := v_base || jsonb_build_object(f, t);
    ELSIF public.tally_detail_key(f, t) = public.tally_detail_key(f, q) THEN
      v_base := v_base || jsonb_build_object(f, t);
      UPDATE public.tally_sync_review SET status = 'resolved', updated_at = now()
      WHERE tenant_id = p_ledger.tenant_id AND lower(tally_name) = lower(v_name) AND field = f AND reason = 'different_values' AND status = 'open';
    ELSIF v_tally_wins OR public.tally_detail_key(f, b) = public.tally_detail_key(f, q) THEN
      v_write := v_write || jsonb_build_object(f, t);
      v_base := v_base || jsonb_build_object(f, t);
    ELSIF public.tally_detail_key(f, b) = public.tally_detail_key(f, t) THEN
      -- Only QuickApp changed. Nothing is waiting to be sent (step 2), so Tally did not take it.
      PERFORM public.tally_note_review(p_ledger.tenant_id, v_retailer.id, v_name, f, 'different_values', q, t,
        'Changed in QuickApp, but TallyPrime did not take it. ' || COALESCE((SELECT 'Reason: ' || left(w.error_message, 300) FROM public.tally_sync_queue w
          WHERE w.tenant_id = p_ledger.tenant_id AND w.direction = 'APP_TO_TALLY' AND w.record_type = 'LEDGER' AND w.external_id = v_map.app_key
            AND w.status = 'failed' ORDER BY w.created_at DESC LIMIT 1), 'Check that the value is in a form TallyPrime knows.'));
    ELSE
      PERFORM public.tally_note_review(p_ledger.tenant_id, v_retailer.id, v_name, f, 'different_values', q, t, NULL);
    END IF;
  END LOOP;

  IF v_write <> '{}'::jsonb THEN PERFORM public.tally_write_retailer_fields(v_retailer.id, v_write); END IF;
  -- The first time a pair is compared, what only QuickApp has is sent once.
  IF v_send <> '{}'::jsonb AND COALESCE(v_config->'rules'->>'retailers_app_to_tally', 'true') <> 'false' THEN
    PERFORM public.tally_queue_ledger(p_ledger.tenant_id, v_retailer.id, v_send || jsonb_build_object('name', v_name));
  END IF;

  UPDATE public.tally_entity_mappings m
  SET tally_ledger_name = v_name, tally_guid = COALESCE(p_ledger.tally_guid, m.tally_guid), last_synced_fields = v_base, last_synced_at = now()
  WHERE m.id = v_map.id
    AND (m.last_synced_at IS NULL
      OR (m.tally_ledger_name, m.tally_guid, m.last_synced_fields) IS DISTINCT FROM (v_name, COALESCE(p_ledger.tally_guid, m.tally_guid), v_base));
END;
$$;

CREATE OR REPLACE FUNCTION public.tally_ledger_pulled()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  BEGIN
    PERFORM public.tally_apply_ledger_details(NEW);
  EXCEPTION WHEN OTHERS THEN
    -- The work on this one ledger is undone; the pull and the other ledgers go on.
    PERFORM set_config('app.tally_sync_origin', '', true);
    PERFORM public.tally_note_review(NEW.tenant_id, NULL, NEW.name, '', 'error', NULL, NULL, left(SQLERRM, 500));
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tally_ledger_details ON public.tally_masters_cache;
CREATE TRIGGER tally_ledger_details
  AFTER INSERT OR UPDATE ON public.tally_masters_cache
  FOR EACH ROW WHEN (NEW.master_type = 'LEDGER') EXECUTE FUNCTION public.tally_ledger_pulled();

-- ---------------------------------------------------------------------
-- A pull about once a minute while a connector is polling
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_agent_polled()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_seconds integer;
BEGIN
  IF NEW.token_hash IS NULL OR COALESCE(NEW.sync_config->'rules'->>'ledgers_tally_to_app', 'true') = 'false' THEN RETURN NULL; END IF;
  BEGIN
    v_seconds := GREATEST(COALESCE(NULLIF(NEW.sync_config->>'detail_sync_seconds', '')::integer, 60), 15);
    INSERT INTO public.tally_sync_queue AS q (tenant_id, source_product, direction, record_type, idempotency_key, payload)
    VALUES (NEW.tenant_id, 'quickapp', 'TALLY_TO_APP', 'RUN_SYNC', 'auto:run_sync:' || NEW.id::text, '{"auto": true}'::jsonb)
    ON CONFLICT (tenant_id, idempotency_key) DO UPDATE
    -- created_at moves along, so that waiting QuickApp changes are handed out first.
    SET status = 'pending', error_message = NULL, locked_at = NULL, locked_by = NULL, created_at = now(), updated_at = now()
    WHERE q.status IN ('synced', 'failed') AND q.updated_at <= now() - make_interval(secs => v_seconds);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[tally] the next pull was not queued: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tally_agent_keeps_pulling ON public.tally_agents;
CREATE TRIGGER tally_agent_keeps_pulling
  AFTER UPDATE OF last_heartbeat_at ON public.tally_agents
  FOR EACH ROW EXECUTE FUNCTION public.tally_agent_polled();

-- ---------------------------------------------------------------------
-- Deciding a listed difference
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_resolve_review(p_review_id uuid, p_choice text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_row public.tally_sync_review%ROWTYPE;
  v_retailer public.retailers%ROWTYPE;
  v_value text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only system administrators can decide Tally sync differences' USING ERRCODE = '42501';
  END IF;
  IF p_choice IS NULL OR p_choice NOT IN ('quickapp', 'tally', 'ignore') THEN
    RAISE EXCEPTION 'Choose quickapp, tally or ignore' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_row FROM public.tally_sync_review WHERE id = p_review_id AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This entry is no longer open' USING ERRCODE = 'P0002'; END IF;

  IF p_choice <> 'ignore' THEN
    IF v_row.reason <> 'different_values' THEN
      RAISE EXCEPTION 'This entry can only be ignored' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_retailer FROM public.retailers WHERE id = v_row.retailer_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'The retailer no longer exists' USING ERRCODE = 'P0002'; END IF;
    v_value := public.tally_retailer_fields(v_retailer)->>v_row.field;
    -- The other side's value becomes the agreed one: the chosen value then counts as the only change.
    UPDATE public.tally_entity_mappings
    SET last_synced_fields = COALESCE(last_synced_fields, '{}'::jsonb) || jsonb_build_object(v_row.field, v_row.tally_value)
    WHERE tenant_id = v_row.tenant_id AND mapping_type = 'RETAILER' AND app_key = v_row.retailer_id::text;
    IF p_choice = 'tally' THEN
      PERFORM public.tally_write_retailer_fields(v_row.retailer_id, jsonb_build_object(v_row.field, v_row.tally_value));
    ELSIF v_value IS NOT NULL THEN
      PERFORM public.tally_queue_ledger(v_row.tenant_id, v_row.retailer_id,
        jsonb_build_object('name', v_row.tally_name) || jsonb_build_object(v_row.field, v_value)
        || CASE WHEN v_row.field = 'name' THEN jsonb_build_object('previous_name', v_row.tally_name) ELSE '{}'::jsonb END);
    END IF;
  END IF;
  UPDATE public.tally_sync_review SET status = CASE WHEN p_choice = 'ignore' THEN 'ignored' ELSE 'resolved' END, updated_at = now() WHERE id = p_review_id;
END;
$$;

REVOKE ALL ON FUNCTION
  public.tally_note_review(uuid, uuid, text, text, text, text, text, text), public.tally_detail_text(text), public.tally_detail_key(text, text),
  public.tally_retailer_fields(public.retailers), public.tally_write_retailer_fields(uuid, jsonb), public.tally_queue_ledger(uuid, uuid, jsonb),
  public.tally_retailer_changed(), public.tally_ledger_is_shared(uuid, text), public.tally_apply_ledger_details(public.tally_masters_cache),
  public.tally_ledger_pulled(), public.tally_agent_polled(), public.tally_resolve_review(uuid, text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_resolve_review(uuid, text) TO authenticated;
