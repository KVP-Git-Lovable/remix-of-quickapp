-- =====================================================================
-- Products sync both ways; distributors, institutional customers and vendors go to TallyPrime.
--
--   products, product_variants  -> STOCK_ITEM   (stock item, with group and units)
--   distributors, inst_accounts -> LEDGER       (under Sundry Debtors)
--   vendors (approved)          -> LEDGER       (under Sundry Creditors)
--
-- Saving a record queues what TallyPrime has not confirmed yet. Stock items
-- pulled from TallyPrime become products and update them (last section). Needs 20261215160000_tally_ledger_detail_sync.sql and a
-- connector from 0.7.0 on (an older one refuses these records; they are sent
-- again with the next save). Additive: applying it queues nothing and changes no
-- record; the next pull links the stock items and adds those QuickApp lacks.
-- Of what existed before, only tally_ledger_pulled() is replaced: a
-- pulled ledger that belongs to one of these parties must not become a retailer.
--
-- Rules
--   * Only fields that QuickApp has are named. A blank is left out, so it never
--     erases a value in TallyPrime. Stock quantities are never sent.
--   * tally_entity_mappings.last_synced_fields holds what TallyPrime confirmed.
--     A field is sent when it differs from that.
--   * A name belongs to one record. One that TallyPrime or another record uses
--     already is not sent and is listed in tally_sync_review.
--   * A record renamed by hand in TallyPrime keeps that name until QuickApp
--     changes its own.
--   * A problem here never stops a record from being saved.
--   * Records saved before this file are sent by tally_send_existing().
-- =====================================================================

CREATE OR REPLACE FUNCTION public.tally_is_party(p_mapping_type text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT p_mapping_type IN ('DISTRIBUTOR', 'INST_CUSTOMER', 'VENDOR');
$$;

-- Does the record behind a mapping still exist?
CREATE OR REPLACE FUNCTION public.tally_record_exists(p_mapping_type text, p_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE p_mapping_type
    WHEN 'RETAILER' THEN EXISTS (SELECT 1 FROM public.retailers r WHERE r.id::text = p_key)
    WHEN 'DISTRIBUTOR' THEN EXISTS (SELECT 1 FROM public.distributors r WHERE r.id::text = p_key)
    WHEN 'INST_CUSTOMER' THEN EXISTS (SELECT 1 FROM public.inst_accounts r WHERE r.id::text = p_key)
    WHEN 'VENDOR' THEN EXISTS (SELECT 1 FROM public.vendors r WHERE r.id::text = p_key)
    WHEN 'STOCK_ITEM' THEN EXISTS (SELECT 1 FROM public.products r WHERE r.id::text = p_key) OR EXISTS (SELECT 1 FROM public.product_variants r WHERE r.id::text = p_key)
    ELSE false END;
$$;

-- ---------------------------------------------------------------------
-- What QuickApp knows about a record, under the names shared with the connector
-- ---------------------------------------------------------------------
-- An SKU or barcode becomes a second name of the item in TallyPrime, where every name must be unique.
CREATE OR REPLACE FUNCTION public.tally_item_code(p_id uuid, p_code text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.id <> p_id AND lower(btrim(p_code)) IN (lower(btrim(p.sku)), lower(btrim(p.name)), lower(btrim(p.barcode))))
                OR EXISTS (SELECT 1 FROM public.product_variants v WHERE v.id <> p_id AND lower(btrim(p_code)) IN (lower(btrim(v.sku)), lower(btrim(v.variant_name)), lower(btrim(v.barcode))))
    THEN NULL ELSE public.tally_detail_text(p_code) END;
$$;

CREATE OR REPLACE FUNCTION public.tally_item_fields(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  -- A variant is an item of its own. What it leaves blank is taken from its product.
  WITH item AS (
    SELECT p.name, p.sku, p.barcode, p.product_number, p.description, p.category_id, p.base_unit, p.unit AS sold_in, p.conversion_factor,
      p.hsn_code, p.gst_percentage AS gst, p.tax_master_id, p.product_type, p.rate AS price, p.price_basis_uom_id, p.standard_cost
    FROM public.products p WHERE p.id = p_id
    UNION ALL
    SELECT v.variant_name, v.sku, v.barcode, NULL, v.description, COALESCE(v.category_id, p.category_id),
      COALESCE(public.tally_detail_text(v.base_unit), p.base_unit), NULL, NULL,
      COALESCE(public.tally_detail_text(v.hsn_code), p.hsn_code), COALESCE(v.gst_percentage, p.gst_percentage),
      CASE WHEN v.gst_percentage IS NULL THEN p.tax_master_id ELSE v.tax_master_id END, COALESCE(v.product_type, p.product_type),
      v.price, v.price_basis_uom_id, COALESCE(NULLIF(v.standard_cost, 0), v.variant_cost)
    FROM public.product_variants v LEFT JOIN public.products p ON p.id = v.product_id WHERE v.id = p_id
  )
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'name', public.tally_detail_text(i.name),
    'sku', public.tally_item_code(p_id, i.sku), 'barcode', public.tally_item_code(p_id, i.barcode),
    'product_number', public.tally_detail_text(i.product_number), 'description', public.tally_detail_text(i.description),
    'parent_group', public.tally_detail_text(c.name),
    'unit', u.unit, 'unit_name', (SELECT m.name FROM public.uom_master m WHERE lower(m.code) = lower(u.unit) LIMIT 1),
    -- 1 sold_in = conversion_factor base units. A factor of 1 is the form's default and says nothing.
    'alternate_unit', CASE WHEN a.named THEN btrim(i.sold_in) END,
    'alternate_unit_name', CASE WHEN a.named THEN (SELECT m.name FROM public.uom_master m WHERE lower(m.code) = lower(btrim(i.sold_in)) LIMIT 1) END,
    'alternate_conversion', CASE WHEN a.named THEN i.conversion_factor END,
    'hsn_code', public.tally_detail_text(i.hsn_code),
    -- Not sent when the product and its GST bracket disagree.
    'gst_rate', CASE WHEN i.gst > 0 AND (t.id IS NULL OR i.gst IN (COALESCE(t.cgst_rate, 0) + COALESCE(t.sgst_rate, 0), t.igst_rate)) THEN i.gst END,
    'supply_type', CASE WHEN i.product_type = 'Service' THEN 'Services' WHEN public.tally_detail_text(i.product_type) IS NOT NULL THEN 'Goods' END,
    -- A price per another unit than the item's own would be read as a price per that one.
    'standard_price', CASE WHEN i.price > 0 AND (b.id IS NULL OR lower(u.unit) IN (lower(b.code), lower(b.name))) THEN round(i.price, 2) END,
    'standard_cost', CASE WHEN i.standard_cost > 0 THEN round(i.standard_cost, 2) END
  ))
  FROM item i
  CROSS JOIN LATERAL (SELECT COALESCE(public.tally_detail_text(i.base_unit), public.tally_detail_text(i.sold_in)) AS unit) u
  CROSS JOIN LATERAL (SELECT i.conversion_factor > 0 AND i.conversion_factor <> 1 AND public.tally_detail_text(i.base_unit) IS NOT NULL
    AND public.tally_detail_text(i.sold_in) IS NOT NULL AND lower(btrim(i.sold_in)) <> lower(u.unit) AS named) a
  LEFT JOIN public.product_categories c ON c.id = i.category_id
  LEFT JOIN public.tax_masters t ON t.id = i.tax_master_id
  LEFT JOIN public.uom_master b ON b.id = i.price_basis_uom_id;
$$;

CREATE OR REPLACE FUNCTION public.tally_party_fields(p_kind text, p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'name', public.tally_detail_text(f.name), 'contact_name', public.tally_detail_text(f.contact), 'phone', public.tally_detail_text(f.phone),
    'email', public.tally_detail_text(f.email), 'address', public.tally_detail_text(f.address), 'state', public.tally_detail_text(f.state),
    'pincode', public.tally_detail_text(f.pincode), 'country', public.tally_detail_text(f.country),
    'gstin', public.tally_detail_text(f.gstin), 'pan', public.tally_detail_text(f.pan)))
  FROM (
    SELECT d.name, d.contact_person AS contact, d.phone, d.email, d.address, d.state, d.pincode, d.country, d.gst_number AS gstin, NULL::text AS pan
    FROM public.distributors d WHERE p_kind = 'DISTRIBUTOR' AND d.id = p_id
    UNION ALL
    SELECT i.account_name, NULL, i.phone, i.email, concat_ws(', ', public.tally_detail_text(i.billing_address), public.tally_detail_text(i.city)), i.state, i.pincode, NULL, i.gst_number, i.pan_number
    FROM public.inst_accounts i WHERE p_kind = 'INST_CUSTOMER' AND i.id = p_id
    UNION ALL
    SELECT v.name, v.contact_name, v.contact_phone, v.contact_email, v.city, v.state, NULL, NULL, NULL, NULL
    FROM public.vendors v WHERE p_kind = 'VENDOR' AND v.id = p_id AND v.is_approved
  ) f;
$$;

-- ---------------------------------------------------------------------
-- Sending one record
-- ---------------------------------------------------------------------
-- Queues what TallyPrime has not confirmed. Says what it did: queued, unchanged, name_in_use, switched_off, not_ready (no
-- connector), or nothing_to_send (no name, not approved, deleted).
CREATE OR REPLACE FUNCTION public.tally_sync_master(p_kind text, p_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant_id uuid;
  v_agent_id uuid;
  v_config jsonb;
  v_item boolean := p_kind = 'STOCK_ITEM';
  v_type text := CASE WHEN p_kind = 'STOCK_ITEM' THEN 'STOCK_ITEM' ELSE 'LEDGER' END;
  v_fields jsonb;
  v_map public.tally_entity_mappings%ROWTYPE;
  v_base jsonb;
  v_changed jsonb;
  v_name text;
  v_owner text;
BEGIN
  IF NOT v_item AND NOT public.tally_is_party(p_kind) THEN RAISE EXCEPTION 'Unknown kind of record: %', p_kind USING ERRCODE = '22023'; END IF;
  -- These records carry no company, so this works in a single-company database only.
  IF (SELECT count(*) FROM (SELECT 1 FROM public.companies LIMIT 2) c) <> 1 THEN RETURN 'not_ready'; END IF;
  SELECT a.tenant_id, a.id, a.sync_config INTO v_tenant_id, v_agent_id, v_config
  FROM public.tally_agents a JOIN public.companies c ON c.id = a.tenant_id
  WHERE a.token_hash IS NOT NULL ORDER BY a.last_heartbeat_at DESC NULLS LAST LIMIT 1;
  IF v_tenant_id IS NULL THEN RETURN 'not_ready'; END IF;
  IF COALESCE(v_config->'rules'->>(CASE WHEN v_item THEN 'products_app_to_tally' ELSE 'retailers_app_to_tally' END), 'true') = 'false' THEN RETURN 'switched_off'; END IF;

  v_fields := CASE WHEN v_item THEN public.tally_item_fields(p_id) ELSE public.tally_party_fields(p_kind, p_id) END;
  v_name := v_fields->>'name';
  IF v_name IS NULL THEN RETURN 'nothing_to_send'; END IF;

  SELECT * INTO v_map FROM public.tally_entity_mappings m
  WHERE m.tenant_id = v_tenant_id AND m.source_product = 'quickapp' AND m.mapping_type = p_kind AND m.app_key = p_id::text;
  -- A link made by hand on the Tally Connector page: the item or ledger keeps the name it has in TallyPrime.
  IF v_map.id IS NOT NULL AND v_map.last_synced_fields IS NULL THEN
    UPDATE public.tally_entity_mappings SET last_synced_fields = jsonb_build_object('name', v_name) WHERE id = v_map.id RETURNING * INTO v_map;
  END IF;
  v_base := COALESCE(v_map.last_synced_fields, '{}'::jsonb);
  SELECT jsonb_object_agg(f.key, f.value) INTO v_changed FROM jsonb_each(v_fields) f WHERE f.value IS DISTINCT FROM v_base->f.key;
  IF v_changed IS NULL THEN RETURN 'unchanged'; END IF;
  -- Renamed by hand in TallyPrime, and not in QuickApp: it is found under the name it has there.
  IF v_base->>'name' = v_name THEN v_name := v_map.tally_ledger_name; END IF;

  -- A new name has to be free.
  IF v_map.last_synced_at IS NULL OR lower(btrim(v_map.tally_ledger_name)) <> lower(v_name) THEN
    SELECT CASE m.mapping_type WHEN 'RETAILER' THEN 'a retailer' WHEN 'DISTRIBUTOR' THEN 'a distributor' WHEN 'INST_CUSTOMER' THEN 'an institutional customer'
                               WHEN 'VENDOR' THEN 'a vendor' ELSE 'another product' END INTO v_owner
    FROM public.tally_entity_mappings m
    WHERE m.tenant_id = v_tenant_id AND lower(btrim(m.tally_ledger_name)) = lower(v_name)
      AND (m.mapping_type = 'STOCK_ITEM') = v_item AND m.mapping_type IN ('STOCK_ITEM', 'RETAILER', 'DISTRIBUTOR', 'INST_CUSTOMER', 'VENDOR')
      AND (m.mapping_type, m.app_key) <> (p_kind, p_id::text) AND public.tally_record_exists(m.mapping_type, m.app_key) LIMIT 1;
    IF v_owner IS NULL AND NOT v_item AND v_map.last_synced_at IS NULL AND EXISTS (
      SELECT 1 FROM public.tally_masters_cache c WHERE c.tenant_id = v_tenant_id AND c.agent_id = v_agent_id AND c.master_type IN ('LEDGER', 'TAX_LEDGER')
        AND lower(btrim(c.name)) = lower(v_name) AND c.tally_guid IS DISTINCT FROM v_map.tally_guid) THEN
      v_owner := 'an account that is already in TallyPrime';
    END IF;
    IF v_owner IS NOT NULL THEN
      PERFORM public.tally_note_review(v_tenant_id, NULL, v_name, lower(p_kind), 'name_in_use', NULL, NULL,
        'Not sent to TallyPrime: ' || v_owner || ' has the same name. Give one of them a name of its own.');
      RETURN 'name_in_use';
    END IF;
  END IF;

  IF v_map.id IS NULL THEN
    INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name, last_synced_fields)
    VALUES (v_tenant_id, 'quickapp', p_kind, p_id::text, v_name, '{}') RETURNING * INTO v_map;
  END IF;

  v_changed := v_changed || jsonb_build_object('name', v_name)
    || CASE WHEN v_item THEN jsonb_strip_nulls(jsonb_build_object('unit', v_fields->'unit', 'unit_name', v_fields->'unit_name',
         'previous_sku', CASE WHEN v_changed ? 'sku' THEN v_base->'sku' END, 'previous_group', CASE WHEN v_changed ? 'parent_group' THEN v_base->'parent_group' END))
       ELSE jsonb_build_object('parent_group', CASE p_kind WHEN 'VENDOR' THEN 'Sundry Creditors' ELSE 'Sundry Debtors' END,
         'party_kind', CASE p_kind WHEN 'VENDOR' THEN 'vendor' WHEN 'DISTRIBUTOR' THEN 'distributor' ELSE 'institutional customer' END) END
    || CASE WHEN v_map.tally_ledger_name IS DISTINCT FROM v_name THEN jsonb_build_object('previous_name', v_map.tally_ledger_name) ELSE '{}'::jsonb END;

  -- A job that no connector has taken yet takes the new values along.
  UPDATE public.tally_sync_queue q SET payload = v_changed || jsonb_build_object('action', 'create')
  WHERE q.id = (SELECT w.id FROM public.tally_sync_queue w
    WHERE w.tenant_id = v_tenant_id AND w.direction = 'APP_TO_TALLY' AND w.record_type = v_type AND w.external_id = p_id::text AND w.status = 'pending'
    ORDER BY w.created_at DESC LIMIT 1 FOR UPDATE);
  IF NOT FOUND THEN
    INSERT INTO public.tally_sync_queue (tenant_id, source_product, direction, record_type, external_id, idempotency_key, payload)
    VALUES (v_tenant_id, 'quickapp', 'APP_TO_TALLY', v_type, p_id::text, 'quickapp:' || lower(p_kind) || ':' || p_id::text || ':' || gen_random_uuid()::text,
      -- "create" is safe for a record that exists: the connector reads first and alters it.
      v_changed || jsonb_build_object('action', 'create'));
  END IF;
  RETURN 'queued';
END;
$$;

-- ---------------------------------------------------------------------
-- A record is saved
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_master_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  -- A change that came from TallyPrime is not sent back.
  IF current_setting('app.tally_sync_origin', true) = 'tally' THEN RETURN NULL; END IF;
  BEGIN
    PERFORM public.tally_sync_master(TG_ARGV[0], NEW.id);
    IF TG_TABLE_NAME = 'products' AND TG_OP = 'UPDATE' THEN
      -- What a variant takes from its product may have changed with it.
      FOR v_id IN SELECT v.id FROM public.product_variants v WHERE v.product_id = NEW.id LOOP
        PERFORM public.tally_sync_master('STOCK_ITEM', v_id);
      END LOOP;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[tally] % % was saved but not queued for Tally: %', TG_TABLE_NAME, NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tally_product_sync ON public.products;
CREATE TRIGGER tally_product_sync AFTER INSERT OR UPDATE OF name, sku, product_number, description, category_id, base_unit, unit, conversion_factor,
  hsn_code, gst_percentage, tax_master_id, product_type, rate, price_basis_uom_id, standard_cost
  ON public.products FOR EACH ROW EXECUTE FUNCTION public.tally_master_changed('STOCK_ITEM');
DROP TRIGGER IF EXISTS tally_variant_sync ON public.product_variants;
CREATE TRIGGER tally_variant_sync AFTER INSERT OR UPDATE OF variant_name, sku, barcode, description, category_id, base_unit,
  hsn_code, gst_percentage, tax_master_id, product_type, price, price_basis_uom_id, standard_cost, variant_cost
  ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.tally_master_changed('STOCK_ITEM');
DROP TRIGGER IF EXISTS tally_distributor_sync ON public.distributors;
CREATE TRIGGER tally_distributor_sync AFTER INSERT OR UPDATE OF name, contact_person, phone, email, address, state, pincode, country, gst_number
  ON public.distributors FOR EACH ROW EXECUTE FUNCTION public.tally_master_changed('DISTRIBUTOR');
DROP TRIGGER IF EXISTS tally_inst_account_sync ON public.inst_accounts;
CREATE TRIGGER tally_inst_account_sync AFTER INSERT OR UPDATE OF account_name, billing_address, city, state, pincode, phone, email, gst_number, pan_number
  ON public.inst_accounts FOR EACH ROW EXECUTE FUNCTION public.tally_master_changed('INST_CUSTOMER');
DROP TRIGGER IF EXISTS tally_vendor_sync ON public.vendors;
CREATE TRIGGER tally_vendor_sync AFTER INSERT OR UPDATE OF name, contact_name, contact_phone, contact_email, city, state, is_approved
  ON public.vendors FOR EACH ROW EXECUTE FUNCTION public.tally_master_changed('VENDOR');

-- ---------------------------------------------------------------------
-- What became of it
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_master_answered()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_map public.tally_entity_mappings%ROWTYPE;
  v_fields jsonb;
BEGIN
  BEGIN
    SELECT * INTO v_map FROM public.tally_entity_mappings m
    WHERE m.tenant_id = NEW.tenant_id AND m.source_product = 'quickapp' AND m.app_key = NEW.external_id
      AND CASE WHEN NEW.record_type = 'STOCK_ITEM' THEN m.mapping_type = 'STOCK_ITEM' ELSE public.tally_is_party(m.mapping_type) END LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF; -- a retailer, or queued by hand

    IF NEW.status = 'failed' THEN
      PERFORM public.tally_note_review(NEW.tenant_id, NULL, COALESCE(NEW.payload->>'name', v_map.tally_ledger_name), lower(v_map.mapping_type), 'error', NULL, NULL, left(NEW.error_message, 500));
      RETURN NULL;
    END IF;
    -- A connector before 0.7.0 answers for a product when only its unit was sent.
    IF NEW.record_type = 'STOCK_ITEM' AND NEW.tally_response->>'stock_item_sent' IS DISTINCT FROM 'true' THEN RETURN NULL; END IF;
    -- A value the connector or TallyPrime did not take is confirmed too: it is sent again when it changes, not at every save.
    v_fields := NEW.payload - ARRAY['action', 'party_kind', 'previous_name', 'previous_sku', 'previous_group']
      - CASE WHEN NEW.record_type = 'LEDGER' THEN 'parent_group' ELSE '' END;
    IF v_map.last_synced_fields ? 'name' AND NOT NEW.payload ? 'previous_name' THEN v_fields := v_fields - 'name'; END IF;
    UPDATE public.tally_entity_mappings
    SET last_synced_fields = COALESCE(last_synced_fields, '{}'::jsonb) || v_fields, last_synced_at = now(), tally_ledger_name = COALESCE(NEW.payload->>'name', tally_ledger_name)
    WHERE id = v_map.id;
    UPDATE public.tally_sync_review SET status = 'resolved', updated_at = now()
    WHERE tenant_id = NEW.tenant_id AND lower(tally_name) = lower(NEW.payload->>'name') AND field = lower(v_map.mapping_type) AND reason IN ('error', 'name_in_use') AND status = 'open';
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[tally] the answer for % % was not followed up: %', NEW.record_type, NEW.external_id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS tally_master_answered ON public.tally_sync_queue;
CREATE TRIGGER tally_master_answered AFTER UPDATE OF status ON public.tally_sync_queue FOR EACH ROW
  WHEN (NEW.direction = 'APP_TO_TALLY' AND NEW.record_type IN ('STOCK_ITEM', 'LEDGER')
        AND NEW.status IN ('synced', 'failed') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.tally_master_answered();

-- ---------------------------------------------------------------------
-- A ledger has one owner
-- ---------------------------------------------------------------------
-- A distributor's ledger sits under Sundry Debtors like a retailer's: without this, the next pull would make a retailer of it.
CREATE OR REPLACE FUNCTION public.tally_ledger_pulled()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_party_id uuid;
BEGIN
  BEGIN
    -- TallyPrime's identifier survives a rename there; the name is the fallback.
    SELECT m.id INTO v_party_id FROM public.tally_entity_mappings m
    WHERE m.tenant_id = NEW.tenant_id AND m.mapping_type IN ('DISTRIBUTOR', 'INST_CUSTOMER', 'VENDOR')
      AND (m.tally_guid = NEW.tally_guid OR lower(btrim(m.tally_ledger_name)) = lower(btrim(NEW.name)))
    ORDER BY (m.tally_guid = NEW.tally_guid) DESC NULLS LAST LIMIT 1;
    IF v_party_id IS NOT NULL THEN
      UPDATE public.tally_entity_mappings m SET tally_guid = COALESCE(NEW.tally_guid, m.tally_guid), tally_ledger_name = btrim(NEW.name)
      WHERE m.id = v_party_id AND (m.tally_guid, m.tally_ledger_name) IS DISTINCT FROM (COALESCE(NEW.tally_guid, m.tally_guid), btrim(NEW.name));
      RETURN NULL;
    END IF;
    PERFORM public.tally_apply_ledger_details(NEW);
  EXCEPTION WHEN OTHERS THEN
    -- The work on this one ledger is undone; the pull and the other ledgers go on.
    PERFORM set_config('app.tally_sync_origin', '', true);
    PERFORM public.tally_note_review(NEW.tenant_id, NULL, NEW.name, '', 'error', NULL, NULL, left(SQLERRM, 500));
  END;
  RETURN NULL;
END;
$$;

-- The other way round: a retailer is never linked to the ledger of a distributor, customer or vendor. Its orders would be booked there.
CREATE OR REPLACE FUNCTION public.tally_ledger_one_owner()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.tally_entity_mappings m
             WHERE m.tenant_id = NEW.tenant_id AND m.mapping_type IN ('DISTRIBUTOR', 'INST_CUSTOMER', 'VENDOR')
               AND lower(btrim(m.tally_ledger_name)) = lower(btrim(NEW.tally_ledger_name)) AND public.tally_record_exists(m.mapping_type, m.app_key)) THEN
    RAISE EXCEPTION 'The TallyPrime account "%" belongs to a distributor, customer or vendor', NEW.tally_ledger_name USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tally_ledger_one_owner ON public.tally_entity_mappings;
CREATE TRIGGER tally_ledger_one_owner BEFORE INSERT OR UPDATE OF tally_ledger_name ON public.tally_entity_mappings FOR EACH ROW
  WHEN (NEW.mapping_type IN ('RETAILER', 'PARTY_LEDGER')) EXECUTE FUNCTION public.tally_ledger_one_owner();

-- ---------------------------------------------------------------------
-- Records that were saved before this file
-- ---------------------------------------------------------------------
-- Sends up to p_limit of them and counts the results. Called again, it goes on with the rest. Discontinued products are left out.
CREATE OR REPLACE FUNCTION public.tally_send_existing(p_kind text, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id uuid;
  v_result text;
  v_counts jsonb := '{}'::jsonb;
BEGIN
  -- Without a user this can only be reached by the service role or the database owner (see the grants).
  IF auth.uid() IS NOT NULL AND NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only system administrators can send records to TallyPrime' USING ERRCODE = '42501';
  END IF;
  IF p_kind <> 'STOCK_ITEM' AND NOT public.tally_is_party(p_kind) THEN RAISE EXCEPTION 'Unknown kind of record: %', p_kind USING ERRCODE = '22023'; END IF;
  FOR v_id IN
    SELECT r.id FROM (
      SELECT p.id, p.created_at FROM public.products p WHERE p_kind = 'STOCK_ITEM' AND p.is_active IS NOT FALSE AND p.is_discontinued IS NOT TRUE
      UNION ALL SELECT v.id, v.created_at FROM public.product_variants v WHERE p_kind = 'STOCK_ITEM' AND v.is_active IS NOT FALSE AND v.is_discontinued IS NOT TRUE
      UNION ALL SELECT d.id, d.created_at FROM public.distributors d WHERE p_kind = 'DISTRIBUTOR'
      UNION ALL SELECT i.id, i.created_at FROM public.inst_accounts i WHERE p_kind = 'INST_CUSTOMER' AND i.is_active IS NOT FALSE
      UNION ALL SELECT v.id, v.created_at FROM public.vendors v WHERE p_kind = 'VENDOR'
    ) r
    WHERE NOT EXISTS (SELECT 1 FROM public.tally_sync_queue q WHERE q.external_id = r.id::text AND q.direction = 'APP_TO_TALLY'
                        AND q.record_type = CASE WHEN p_kind = 'STOCK_ITEM' THEN 'STOCK_ITEM' ELSE 'LEDGER' END AND q.status IN ('pending', 'processing'))
    ORDER BY r.created_at, r.id
  LOOP
    EXIT WHEN COALESCE((v_counts->>'queued')::integer, 0) >= p_limit;
    v_result := public.tally_sync_master(p_kind, v_id);
    v_counts := v_counts || jsonb_build_object(v_result, COALESCE((v_counts->>v_result)::integer, 0) + 1);
  END LOOP;
  RETURN v_counts;
END;
$$;

-- =====================================================================
-- Tally -> QuickApp: stock items
-- =====================================================================
--   * A stock item is found by TallyPrime's identifier, then by the name it is
--     linked under, then by the name or SKU of a product or variant. An item
--     QuickApp does not have becomes a product. One whose product was deleted
--     in QuickApp is left alone.
--   * last_synced_fields._tally holds what TallyPrime showed last. Only a value
--     that has changed there since is taken over, so a value TallyPrime refused
--     or dropped never comes back over the one in QuickApp.
--   * Changed on both sides: QuickApp's value stays and is sent, unless the
--     connector is set to TALLY_WINS.
--   * A blank in TallyPrime never erases a value. The unit of a product and its
--     stock are never changed from here.
CREATE OR REPLACE FUNCTION public.tally_category_for(p_group text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  IF public.tally_detail_text(p_group) IS NULL OR lower(btrim(p_group)) = 'primary' THEN RETURN NULL; END IF;
  SELECT c.id INTO v_id FROM public.product_categories c WHERE lower(btrim(c.name)) = lower(btrim(p_group)) ORDER BY c.id LIMIT 1;
  IF v_id IS NULL THEN INSERT INTO public.product_categories (name) VALUES (btrim(p_group)) RETURNING id INTO v_id; END IF;
  RETURN v_id;
END;
$$;

-- Writes one value TallyPrime has into a product or variant. One field at a time: the tax triggers of products derive one field from another.
CREATE OR REPLACE FUNCTION public.tally_write_item_field(p_id uuid, p_field text, p_value text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  CASE p_field
    WHEN 'name' THEN
      UPDATE public.products SET name = p_value WHERE id = p_id;
      UPDATE public.product_variants SET variant_name = p_value WHERE id = p_id;
    WHEN 'description' THEN
      UPDATE public.products SET description = p_value WHERE id = p_id;
      UPDATE public.product_variants SET description = p_value WHERE id = p_id;
    WHEN 'product_number' THEN
      UPDATE public.products p SET product_number = p_value WHERE p.id = p_id AND NOT EXISTS (SELECT 1 FROM public.products o WHERE o.product_number = p_value);
    WHEN 'hsn_code' THEN
      UPDATE public.products SET hsn_code = p_value WHERE id = p_id;
      UPDATE public.product_variants SET hsn_code = p_value WHERE id = p_id;
    WHEN 'gst_rate' THEN
      -- The bracket is found again from the rate.
      UPDATE public.products SET tax_master_id = NULL, gst_percentage = p_value::numeric WHERE id = p_id;
      UPDATE public.product_variants SET tax_master_id = NULL, gst_percentage = p_value::numeric WHERE id = p_id;
    WHEN 'standard_price' THEN
      UPDATE public.products SET rate = p_value::numeric WHERE id = p_id;
      UPDATE public.product_variants SET price = p_value::numeric WHERE id = p_id;
    WHEN 'standard_cost' THEN
      UPDATE public.products SET standard_cost = p_value::numeric WHERE id = p_id;
      UPDATE public.product_variants SET standard_cost = p_value::numeric WHERE id = p_id;
    WHEN 'parent_group' THEN
      UPDATE public.products SET category_id = public.tally_category_for(p_value) WHERE id = p_id;
      UPDATE public.product_variants SET category_id = public.tally_category_for(p_value) WHERE id = p_id;
  END CASE;
END;
$$;

-- The form in which two values are compared: 5 and 5.00 are the same, and so are "Beverage" and "BEVERAGE" as a group.
CREATE OR REPLACE FUNCTION public.tally_item_key(p_field text, p_value text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_field IN ('gst_rate', 'standard_price', 'standard_cost') THEN round(p_value::numeric, 2)::text
    WHEN p_field = 'parent_group' THEN lower(btrim(p_value)) ELSE regexp_replace(btrim(p_value), '\s+', ' ', 'g') END;
$$;

CREATE OR REPLACE FUNCTION public.tally_apply_stock_item(p_item public.tally_masters_cache)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_fields CONSTANT text[] := ARRAY['parent_group', 'hsn_code', 'gst_rate', 'description', 'product_number', 'standard_price', 'standard_cost'];
  v_meta jsonb := p_item.metadata;
  v_name text := btrim(p_item.name);
  v_config jsonb;
  v_tally_wins boolean;
  v_tally jsonb;
  v_seen jsonb;
  v_base jsonb;
  v_mine jsonb;
  v_map public.tally_entity_mappings%ROWTYPE;
  v_ids uuid[];
  v_id uuid;
  v_unit text;
  v_alternate text;
  v_uom public.uom_master%ROWTYPE;
  v_sku text;
  v_write text[] := '{}';
  v_renamed boolean := false;
  v_blank boolean;
  f text;
  t text; q text; b text; s text;
BEGIN
  -- Connectors before 0.7.0 report a stock item without its details.
  IF v_meta IS NULL OR NOT (v_meta ?& ARRAY['aliases', 'unit', 'hsn_code', 'gst_rate', 'standard_price']) OR v_name = '' THEN RETURN; END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM public.companies LIMIT 2) c) <> 1 THEN RETURN; END IF;
  SELECT a.sync_config INTO v_config FROM public.tally_agents a JOIN public.companies c ON c.id = a.tenant_id WHERE a.id = p_item.agent_id;
  IF NOT FOUND OR COALESCE(v_config->'rules'->>'stock_tally_to_app', 'true') = 'false' THEN RETURN; END IF;
  IF upper(COALESCE(v_config->>'conflict_resolution', '')) = 'APP_WINS' THEN RETURN; END IF;
  v_tally_wins := upper(COALESCE(v_config->>'conflict_resolution', '')) = 'TALLY_WINS';
  v_tally := jsonb_strip_nulls(jsonb_build_object('parent_group', CASE WHEN lower(btrim(p_item.parent_group)) <> 'primary' THEN public.tally_detail_text(p_item.parent_group) END,
    'hsn_code', v_meta->'hsn_code', 'gst_rate', v_meta->'gst_rate', 'description', v_meta->'description', 'product_number', v_meta->'product_number',
    'standard_price', v_meta->'standard_price', 'standard_cost', v_meta->'standard_cost'));

  SELECT * INTO v_map FROM public.tally_entity_mappings m
  WHERE m.tenant_id = p_item.tenant_id AND m.source_product = 'quickapp' AND m.mapping_type = 'STOCK_ITEM'
    AND (m.tally_guid = p_item.tally_guid OR lower(btrim(m.tally_ledger_name)) = lower(v_name))
  -- A product deleted and entered again has two links; the one that leads to a product counts.
  ORDER BY public.tally_record_exists('STOCK_ITEM', m.app_key) DESC, (m.tally_guid = p_item.tally_guid) DESC NULLS LAST, m.created_at LIMIT 1;
  -- Nothing new since the last pull.
  IF v_map.id IS NOT NULL AND v_map.last_synced_fields->'_tally' = v_tally AND v_map.tally_guid IS NOT DISTINCT FROM p_item.tally_guid AND btrim(v_map.tally_ledger_name) = v_name THEN RETURN; END IF;

  -- Two connectors must not create the same product twice.
  PERFORM pg_advisory_xact_lock(hashtextextended('tally_stock_items:' || p_item.tenant_id::text, 0));

  IF v_map.id IS NOT NULL THEN
    IF NOT public.tally_record_exists('STOCK_ITEM', v_map.app_key) THEN RETURN; END IF; -- deleted in QuickApp
    v_id := v_map.app_key::uuid;
  ELSE
    SELECT array_agg(x.id) INTO v_ids FROM (
      SELECT p.id FROM public.products p WHERE lower(btrim(p.name)) = lower(v_name)
      UNION ALL SELECT v.id FROM public.product_variants v WHERE lower(btrim(v.variant_name)) = lower(v_name) LIMIT 2) x;
    IF v_ids IS NULL THEN
      SELECT array_agg(x.id) INTO v_ids FROM (
        SELECT p.id FROM public.products p WHERE lower(btrim(p.sku)) IN (SELECT lower(btrim(a)) FROM jsonb_array_elements_text(v_meta->'aliases') a)
        UNION ALL SELECT v.id FROM public.product_variants v WHERE lower(btrim(v.sku)) IN (SELECT lower(btrim(a)) FROM jsonb_array_elements_text(v_meta->'aliases') a) LIMIT 2) x;
    END IF;
    IF array_length(v_ids, 1) > 1 OR EXISTS (SELECT 1 FROM public.tally_entity_mappings m WHERE m.tenant_id = p_item.tenant_id AND m.mapping_type = 'STOCK_ITEM' AND m.app_key = v_ids[1]::text) THEN
      PERFORM public.tally_note_review(p_item.tenant_id, NULL, v_name, 'stock_item', 'name_in_use', NULL, NULL,
        'This stock item in TallyPrime fits more than one product in QuickApp, or one that is linked to another stock item. It was not linked. Give it a name of its own.');
      RETURN;
    END IF;
    v_id := v_ids[1];
  END IF;

  IF v_map.id IS NULL THEN
    UPDATE public.tally_sync_review SET status = 'resolved', updated_at = now()
    WHERE tenant_id = p_item.tenant_id AND lower(tally_name) = lower(v_name) AND field = 'stock_item' AND reason IN ('error', 'name_in_use') AND status = 'open';
  END IF;
  -- Writes from here on come from TallyPrime: they are not sent back.
  PERFORM set_config('app.tally_sync_origin', 'tally', true);

  IF v_id IS NULL THEN
    v_unit := COALESCE(public.tally_detail_text(v_meta->>'unit'), 'Nos');
    v_alternate := CASE WHEN (v_meta->>'alternate_conversion')::numeric > 0 THEN public.tally_detail_text(v_meta->>'alternate_unit') END;
    SELECT * INTO v_uom FROM public.uom_master u WHERE lower(v_unit) IN (lower(u.code), lower(u.name)) ORDER BY lower(u.code) = lower(v_unit) DESC, u.id LIMIT 1;
    -- A product needs an SKU: TallyPrime's first alias (no record has it, see above), or one made from its identifier.
    v_sku := COALESCE(public.tally_detail_text(v_meta->'aliases'->>0), 'TALLY-' || upper(left(md5(COALESCE(p_item.tally_guid, v_name)), 8)));
    INSERT INTO public.products (name, sku, category_id, base_unit, unit, conversion_factor, base_unit_category, price_basis_uom_id, rate, product_type)
    VALUES (v_name, v_sku, public.tally_category_for(p_item.parent_group), v_unit, COALESCE(v_alternate, v_unit), CASE WHEN v_alternate IS NULL THEN 1 ELSE (v_meta->>'alternate_conversion')::numeric END,
      CASE WHEN v_uom.category IN ('Weight', 'Volume') THEN v_uom.category ELSE 'Quantity' END, v_uom.id, 0,
      CASE WHEN v_meta->>'supply_type' = 'Services' THEN 'Service' ELSE 'Finished Good' END)
    RETURNING id INTO v_id;
    FOREACH f IN ARRAY v_fields LOOP
      IF f <> 'parent_group' AND v_tally ? f THEN PERFORM public.tally_write_item_field(v_id, f, v_tally->>f); END IF;
    END LOOP;
    INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name, tally_guid, last_synced_fields, last_synced_at)
    VALUES (p_item.tenant_id, 'quickapp', 'STOCK_ITEM', v_id::text, v_name, p_item.tally_guid, public.tally_item_fields(v_id) || jsonb_build_object('_tally', v_tally), now());
    PERFORM set_config('app.tally_sync_origin', '', true);
    RETURN;
  END IF;

  v_mine := public.tally_item_fields(v_id);
  IF v_map.id IS NULL THEN
    INSERT INTO public.tally_entity_mappings (tenant_id, source_product, mapping_type, app_key, tally_ledger_name, last_synced_fields)
    VALUES (p_item.tenant_id, 'quickapp', 'STOCK_ITEM', v_id::text, v_name, '{}') RETURNING * INTO v_map;
  END IF;
  v_base := COALESCE(v_map.last_synced_fields, '{}'::jsonb);
  v_seen := v_base->'_tally';

  FOREACH f IN ARRAY v_fields LOOP
    t := public.tally_item_key(f, v_tally->>f); q := public.tally_item_key(f, v_mine->>f); b := public.tally_item_key(f, v_base->>f); s := public.tally_item_key(f, v_seen->>f);
    CONTINUE WHEN t IS NULL;
    IF t = q THEN v_base := v_base || jsonb_build_object(f, v_mine->f); CONTINUE; END IF;
    CONTINUE WHEN v_seen IS NOT NULL AND t IS NOT DISTINCT FROM s; -- not changed in TallyPrime
    -- A value tally_item_fields() holds back is not a blank.
    v_blank := q IS NULL AND NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = v_id AND CASE f WHEN 'standard_price' THEN p.rate > 0 WHEN 'gst_rate' THEN p.gst_percentage > 0 ELSE false END)
      AND NOT EXISTS (SELECT 1 FROM public.product_variants p WHERE p.id = v_id AND CASE f WHEN 'standard_price' THEN p.price > 0 WHEN 'gst_rate' THEN p.gst_percentage > 0 ELSE false END);
    -- Unchanged in QuickApp: as confirmed, or different since the two first met with nothing waiting to be sent.
    IF v_blank OR (q IS NOT NULL AND (v_tally_wins OR (v_seen IS NOT NULL AND (q = b OR (b IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.tally_sync_queue w WHERE w.external_id = v_id::text AND w.record_type = 'STOCK_ITEM' AND w.status IN ('pending', 'processing') AND w.payload ? f)))))) THEN
      v_write := v_write || f;
    END IF;
  END LOOP;
  -- The SKU is one of the names the item has there.
  IF v_mine ? 'sku' AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_meta->'aliases') a WHERE lower(btrim(a)) = lower(v_mine->>'sku')) THEN v_base := v_base || jsonb_build_object('sku', v_mine->'sku'); END IF;
  IF lower(v_mine->>'unit') = lower(v_meta->>'unit') THEN v_base := v_base || jsonb_build_object('unit', v_mine->'unit') || jsonb_strip_nulls(jsonb_build_object('unit_name', v_mine->'unit_name')); END IF;

  -- Renamed in TallyPrime: the product follows, unless it was given another name in QuickApp meanwhile.
  IF lower(btrim(v_map.tally_ledger_name)) <> lower(v_name) THEN
    v_renamed := true;
    IF v_mine->>'name' = COALESCE(v_base->>'name', v_map.tally_ledger_name) AND lower(btrim(v_map.tally_ledger_name)) = lower(v_mine->>'name') THEN
      v_write := v_write || 'name'::text;
      v_tally := v_tally || jsonb_build_object('name', v_name);
    END IF;
  END IF;
  -- Without this, the next save would give the item in TallyPrime the product's name.
  IF NOT v_base ? 'name' THEN v_base := v_base || jsonb_build_object('name', v_mine->'name'); END IF;

  FOREACH f IN ARRAY v_write LOOP PERFORM public.tally_write_item_field(v_id, f, v_tally->>f); END LOOP;
  IF v_write <> '{}' THEN
    v_mine := public.tally_item_fields(v_id);
    SELECT v_base || COALESCE(jsonb_object_agg(w, v_mine->w), '{}'::jsonb) INTO v_base FROM unnest(v_write) w WHERE v_mine ? w;
  END IF;
  UPDATE public.tally_entity_mappings SET tally_guid = COALESCE(p_item.tally_guid, tally_guid), tally_ledger_name = v_name, last_synced_at = COALESCE(last_synced_at, now()),
    last_synced_fields = v_base || jsonb_build_object('_tally', v_tally - 'name') WHERE id = v_map.id;
  PERFORM set_config('app.tally_sync_origin', '', true);
  -- A job that is waiting names the item as it was called before.
  IF v_renamed AND EXISTS (SELECT 1 FROM public.tally_sync_queue w WHERE w.external_id = v_id::text AND w.record_type = 'STOCK_ITEM' AND w.status = 'pending') THEN PERFORM public.tally_sync_master('STOCK_ITEM', v_id); END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.tally_stock_item_pulled()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  BEGIN
    PERFORM public.tally_apply_stock_item(NEW);
  EXCEPTION WHEN OTHERS THEN
    -- The work on this one item is undone; the pull and the other records go on.
    PERFORM set_config('app.tally_sync_origin', '', true);
    PERFORM public.tally_note_review(NEW.tenant_id, NULL, NEW.name, 'stock_item', 'error', NULL, NULL, left(SQLERRM, 500));
  END;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS tally_stock_item_details ON public.tally_masters_cache;
CREATE TRIGGER tally_stock_item_details AFTER INSERT OR UPDATE ON public.tally_masters_cache
  FOR EACH ROW WHEN (NEW.master_type = 'STOCK_ITEM') EXECUTE FUNCTION public.tally_stock_item_pulled();

REVOKE ALL ON FUNCTION
  public.tally_category_for(text), public.tally_write_item_field(uuid, text, text), public.tally_item_key(text, text), public.tally_apply_stock_item(public.tally_masters_cache), public.tally_stock_item_pulled(),
  public.tally_is_party(text), public.tally_record_exists(text, text), public.tally_item_code(uuid, text), public.tally_item_fields(uuid),
  public.tally_party_fields(text, uuid), public.tally_sync_master(text, uuid), public.tally_master_changed(), public.tally_master_answered(),
  public.tally_ledger_pulled(), public.tally_ledger_one_owner(), public.tally_send_existing(text, integer)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_send_existing(text, integer) TO authenticated;
