-- Products, distributors, institutional customers and vendors (20261216140000). Run by run_details_local.sh, in a throwaway database only. All data is invented.
\set ON_ERROR_STOP on
SET client_min_messages = notice;
CREATE FUNCTION pg_temp.job(p_id uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT payload FROM public.tally_sync_queue WHERE external_id = p_id::text AND status = 'pending' ORDER BY created_at DESC LIMIT 1 $$;
CREATE FUNCTION pg_temp.waiting(p_id uuid) RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM public.tally_sync_queue WHERE external_id = p_id::text AND status = 'pending' $$;
-- The connector's answer to a job.
CREATE FUNCTION pg_temp.answer(p_id uuid, p_status text DEFAULT 'synced', p_response jsonb DEFAULT '{"stock_item_sent":true}', p_error text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE j uuid; BEGIN
  SELECT id INTO STRICT j FROM public.tally_sync_queue WHERE external_id = p_id::text AND status = 'pending';
  UPDATE public.tally_sync_queue SET status = 'processing', locked_by = 'aaaaaaaa-0000-0000-0000-0000000000a1' WHERE id = j;
  PERFORM public.tally_ack_agent_job('aaaaaaaa-0000-0000-0000-0000000000a1', j, p_status, NULL, p_error, p_response, NULL, '[]');
END $$;
CREATE FUNCTION pg_temp.map(p_id uuid) RETURNS public.tally_entity_mappings LANGUAGE sql AS $$ SELECT * FROM public.tally_entity_mappings WHERE app_key = p_id::text $$;
CREATE FUNCTION pg_temp.pull(p_name text, p_guid text, p_parent text DEFAULT 'Sundry Debtors') RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.tally_masters_cache (tenant_id, agent_id, master_type, name, parent_group, tally_guid, metadata)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-0000000000a1', 'LEDGER', p_name, p_parent, p_guid, '{"phone":"999","address":"9 Other Road","pincode":"670009","closing_balance":0,"outstanding_amount":0}') $$;
CREATE FUNCTION pg_temp.note(p_name text) RETURNS text LANGUAGE sql AS $$ SELECT reason || ':' || field || ':' || status FROM public.tally_sync_review WHERE lower(tally_name) = lower(p_name) AND field <> '' ORDER BY updated_at DESC LIMIT 1 $$;

DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.tally_sync_queue) = 0, 'applying the migration queues nothing';
  ASSERT (SELECT count(*) FROM public.products WHERE updated_at > '2026-01-02') = 0, 'applying the migration changes no product';
  RAISE NOTICE 'PASS  1 applying the migration changes and queues nothing, twice';
END $$;

DO $$ DECLARE p uuid; j jsonb; BEGIN
  INSERT INTO public.products (name, sku, product_number, description, category_id, base_unit, unit, conversion_factor, hsn_code, gst_percentage, tax_master_id, product_type, rate, price_basis_uom_id, standard_cost)
  VALUES ('Tea', 'T1', 'PN1', 'Strong', 'c0000000-0000-0000-0000-000000000001', 'kg', 'Box', 5, '090230', 5, 'e0000000-0000-0000-0000-000000000001', 'Finished Good', 333.333, 'd0000000-0000-0000-0000-000000000001', 200) RETURNING id INTO p;
  j := pg_temp.job(p);
  ASSERT j = '{"name":"Tea","sku":"T1","product_number":"PN1","description":"Strong","parent_group":"Beverage","unit":"kg","unit_name":"Kilogram","alternate_unit":"Box","alternate_unit_name":"Box","alternate_conversion":5,
    "hsn_code":"090230","gst_rate":5,"supply_type":"Goods","standard_price":333.33,"standard_cost":200,"action":"create"}', j::text;
  UPDATE public.products SET closing_stock = 50 WHERE id = p;
  ASSERT pg_temp.job(p) = j, 'stock is never sent';

  PERFORM pg_temp.answer(p);
  UPDATE public.products SET name = name, rate = rate WHERE id = p;
  ASSERT pg_temp.waiting(p) = 0, 'saving without a change sends nothing';
  UPDATE public.products SET rate = 350 WHERE id = p;
  UPDATE public.products SET description = '', sku = 'T2' WHERE id = p;
  ASSERT pg_temp.waiting(p) = 1, 'a waiting job takes later changes along';
  ASSERT pg_temp.job(p) = '{"name":"Tea","unit":"kg","unit_name":"Kilogram","standard_price":350.00,"sku":"T2","previous_sku":"T1","action":"create"}', pg_temp.job(p)::text;
  RAISE NOTICE 'PASS  2 a product is sent with the fields QuickApp has; later only what changed; blanks and stock never';
END $$;

DO $$ DECLARE p uuid; v uuid; j jsonb; BEGIN
  INSERT INTO public.products (name, sku, barcode, category_id, base_unit, unit, hsn_code, gst_percentage, tax_master_id, rate, price_basis_uom_id)
  VALUES ('Coffee', 'CF', 'B-1', 'c0000000-0000-0000-0000-000000000001', 'kg', 'kg', '0901', 12, 'e0000000-0000-0000-0000-000000000001', 10, 'd0000000-0000-0000-0000-000000000002') RETURNING id INTO p;
  j := pg_temp.job(p);
  ASSERT NOT j ?| ARRAY['gst_rate', 'standard_price', 'alternate_unit', 'standard_cost', 'supply_type'], 'a rate its GST bracket contradicts and a price per another unit are not sent: ' || j::text;
  ASSERT j->>'barcode' = 'B-1';
  INSERT INTO public.product_variants (variant_name, sku, price, product_id, hsn_code, barcode) VALUES ('Coffee 250G', 'CF', 99, p, '', 'B-2') RETURNING id INTO v;
  j := pg_temp.job(v);
  ASSERT j->>'hsn_code' = '0901' AND j->>'parent_group' = 'Beverage' AND j->>'unit' = 'kg' AND (j->>'standard_price')::numeric = 99, 'a variant inherits what it leaves blank: ' || j::text;
  ASSERT NOT j ? 'sku' AND j->>'barcode' = 'B-2', 'a code another item uses is not sent';
  PERFORM pg_temp.answer(p); PERFORM pg_temp.answer(v);
  UPDATE public.products SET category_id = 'c0000000-0000-0000-0000-000000000002' WHERE id = p;
  ASSERT pg_temp.job(v)->>'parent_group' = 'Snacks' AND pg_temp.job(v)->>'previous_group' = 'Beverage', 'the variant moves with its product';
  RAISE NOTICE 'PASS  3 variants are items of their own and inherit from the product; contradictory values are held back';
END $$;

DO $$ DECLARE p uuid; BEGIN
  SELECT id INTO p FROM public.products WHERE name = 'Tea';
  PERFORM pg_temp.answer(p);
  UPDATE public.products SET name = 'Tea Gold' WHERE id = p;
  ASSERT pg_temp.job(p)->>'previous_name' = 'Tea' AND pg_temp.job(p)->>'name' = 'Tea Gold';
  PERFORM pg_temp.answer(p);
  ASSERT (pg_temp.map(p)).tally_ledger_name = 'Tea Gold' AND (pg_temp.map(p)).last_synced_fields->>'name' = 'Tea Gold';
  UPDATE public.products SET rate = 360 WHERE id = p;
  PERFORM pg_temp.answer(p, 'synced', '{"stock_item_sent":false}');
  UPDATE public.products SET rate = rate WHERE id = p;
  ASSERT (pg_temp.job(p)->>'standard_price')::numeric = 360, 'an older connector that sent only the unit does not count';
  PERFORM pg_temp.answer(p, 'failed', '{}', 'Refused');
  ASSERT pg_temp.note('Tea Gold') = 'error:stock_item:open', COALESCE(pg_temp.note('Tea Gold'), 'no note');
  UPDATE public.products SET rate = rate WHERE id = p;
  PERFORM pg_temp.answer(p);
  ASSERT pg_temp.note('Tea Gold') = 'error:stock_item:resolved';
  INSERT INTO public.products (name, unit) VALUES ('TEA GOLD ', 'kg');
  ASSERT EXISTS (SELECT 1 FROM public.tally_sync_review WHERE lower(tally_name) = 'tea gold' AND reason = 'name_in_use' AND status = 'open');
  ASSERT (SELECT count(*) FROM public.tally_sync_queue WHERE status = 'pending' AND payload->>'name' = 'TEA GOLD') = 0;
  RAISE NOTICE 'PASS  4 renaming, refusals and repeated names';
END $$;

DO $$ DECLARE d uuid; i uuid; v uuid; r uuid; n int; BEGIN
  INSERT INTO public.distributors (name, contact_person, phone, email, address, state, pincode, country, gst_number, credit_limit)
  VALUES ('North Depot', 'Asha', '98765', 'a@example.com', '1 Road', 'Kerala', '670001', 'India', '32ABCDE1234F1Z5', 5000) RETURNING id INTO d;
  ASSERT pg_temp.job(d) = '{"name":"North Depot","contact_name":"Asha","phone":"98765","email":"a@example.com","address":"1 Road","state":"Kerala","pincode":"670001","country":"India","gstin":"32ABCDE1234F1Z5",
    "parent_group":"Sundry Debtors","party_kind":"distributor","action":"create"}', pg_temp.job(d)::text;
  INSERT INTO public.inst_accounts (account_name, billing_address, city, pan_number) VALUES ('City Hospital', '2 Street', 'Kannur', 'ABCDE1234F') RETURNING id INTO i;
  ASSERT pg_temp.job(i)->>'address' = '2 Street, Kannur' AND pg_temp.job(i)->>'pan' = 'ABCDE1234F' AND pg_temp.job(i)->>'parent_group' = 'Sundry Debtors';
  INSERT INTO public.vendors (name, contact_phone) VALUES ('Box Maker', '55') RETURNING id INTO v;
  ASSERT pg_temp.waiting(v) = 0, 'a vendor waits for approval';
  UPDATE public.vendors SET is_approved = true WHERE id = v;
  ASSERT pg_temp.job(v)->>'parent_group' = 'Sundry Creditors' AND pg_temp.job(v)->>'phone' = '55';
  PERFORM pg_temp.answer(d, 'synced', '{}'); PERFORM pg_temp.answer(i, 'synced', '{}'); PERFORM pg_temp.answer(v, 'synced', '{}');
  ASSERT NOT (pg_temp.map(d)).last_synced_fields ?| ARRAY['parent_group', 'party_kind', 'action'];

  -- The ledgers come back with the next pull.
  SELECT count(*) INTO n FROM public.retailers;
  PERFORM pg_temp.pull('North Depot', 'g-north'); PERFORM pg_temp.pull('City Hospital', 'g-city'); PERFORM pg_temp.pull('Box Maker', 'g-box', 'Sundry Creditors');
  ASSERT (SELECT count(*) FROM public.retailers) = n, 'a distributor never becomes a retailer';
  ASSERT (pg_temp.map(d)).tally_guid = 'g-north';
  ASSERT (SELECT phone FROM public.distributors WHERE id = d) = '98765', 'and is not changed from Tally';
  -- Renamed by hand in TallyPrime.
  UPDATE public.tally_masters_cache SET name = 'North Depot Pvt Ltd' WHERE tally_guid = 'g-north';
  ASSERT (SELECT count(*) FROM public.retailers) = n;
  UPDATE public.distributors SET phone = '777' WHERE id = d;
  ASSERT pg_temp.job(d)->>'name' = 'North Depot Pvt Ltd' AND NOT pg_temp.job(d) ? 'previous_name', pg_temp.job(d)::text;
  PERFORM pg_temp.answer(d, 'synced', '{}');
  UPDATE public.distributors SET phone = phone WHERE id = d;
  ASSERT pg_temp.waiting(d) = 0, 'the name given in Tally is kept';

  -- A retailer of the same name is saved, and not linked to the distributor's ledger.
  INSERT INTO public.retailers (user_id, beat_id, name, address) VALUES ('11111111-0000-0000-0000-000000000001', 'beat-1', 'City Hospital', 'x') RETURNING id INTO r;
  ASSERT (pg_temp.map(r)).id IS NULL AND pg_temp.waiting(r) = 0;
  BEGIN
    INSERT INTO public.tally_entity_mappings (tenant_id, mapping_type, app_key, tally_ledger_name) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'RETAILER', r::text, 'city hospital');
    ASSERT false, 'linked to a ledger of somebody else';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  -- An unknown ledger still becomes a retailer, as before (needs a default beat; without one it is listed).
  PERFORM pg_temp.pull('Brand New Shop', 'g-new');
  ASSERT EXISTS (SELECT 1 FROM public.retailers WHERE name = 'Brand New Shop') OR EXISTS (SELECT 1 FROM public.tally_sync_review WHERE tally_name = 'Brand New Shop');
  RAISE NOTICE 'PASS  5 distributors, customers and approved vendors get ledgers of their own, and never become retailers';
END $$;

DO $$ DECLARE c jsonb; d uuid; BEGIN
  INSERT INTO public.distributors (name) VALUES ('Brand New Shop') RETURNING id INTO d;
  ASSERT pg_temp.waiting(d) = 0 AND pg_temp.note('Brand New Shop') = 'name_in_use:distributor:open', 'a name TallyPrime has already is not taken over';

  c := public.tally_send_existing('DISTRIBUTOR', 1);
  ASSERT c = '{"queued":1}' OR c = '{"queued":1,"name_in_use":1}', c::text;
  ASSERT pg_temp.waiting('f1000000-0000-0000-0000-000000000001') = 1;
  c := public.tally_send_existing('DISTRIBUTOR');
  ASSERT NOT c ? 'queued' AND (c->>'name_in_use')::int = 2, 'Alpha is a retailer: ' || c::text;

  c := public.tally_send_existing('STOCK_ITEM');
  ASSERT pg_temp.waiting('f0000000-0000-0000-0000-000000000002') = 0, 'discontinued products stay out';
  ASSERT pg_temp.job('f0000000-0000-0000-0000-000000000001')->>'name' = 'Old Tea (Tally)', 'a link made by hand keeps the name in Tally';
  PERFORM pg_temp.answer('f0000000-0000-0000-0000-000000000001');
  UPDATE public.products SET name = name WHERE name = 'Old Tea';
  ASSERT pg_temp.waiting('f0000000-0000-0000-0000-000000000001') = 0;
  BEGIN PERFORM public.tally_send_existing('RETAILER'); ASSERT false; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;

  ASSERT NOT has_function_privilege('anon', 'public.tally_send_existing(text, integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.tally_sync_master(text, uuid)', 'EXECUTE');
  PERFORM set_config('request.jwt.claim.sub', '99999999-0000-0000-0000-000000000009', true);
  BEGIN PERFORM public.tally_send_existing('STOCK_ITEM'); ASSERT false, 'not an administrator'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RAISE NOTICE 'PASS  6 records from before are sent on request, in batches, by administrators only';
END $$;

-- =====================================================================
-- Tally -> QuickApp
-- =====================================================================
-- The tax triggers of the live products table: one field derives another.
CREATE FUNCTION public.sync_product_tax_from_hsn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.hsn_code IS NOT NULL AND NEW.hsn_code != '' AND (OLD.hsn_code IS DISTINCT FROM NEW.hsn_code OR NEW.tax_master_id IS NULL) THEN
    SELECT tax_master_id INTO NEW.tax_master_id FROM public.hsn_master WHERE hsn_code = NEW.hsn_code AND is_active = true ORDER BY effective_from DESC LIMIT 1;
  END IF; RETURN NEW; END $$;
CREATE FUNCTION public.sync_product_tax_link() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE v_rate numeric; v_tax_id uuid; BEGIN
  IF NEW.tax_master_id IS NOT NULL THEN SELECT total_rate INTO v_rate FROM public.tax_masters WHERE id = NEW.tax_master_id; IF v_rate IS NOT NULL THEN NEW.gst_percentage := v_rate; END IF;
  ELSIF NEW.gst_percentage IS NOT NULL THEN SELECT id INTO v_tax_id FROM public.tax_masters WHERE is_active = true AND total_rate = NEW.gst_percentage ORDER BY created_at LIMIT 1; IF v_tax_id IS NOT NULL THEN NEW.tax_master_id := v_tax_id; END IF; END IF;
  RETURN NEW; END $$;
CREATE TRIGGER a_hsn BEFORE INSERT OR UPDATE OF hsn_code ON public.products FOR EACH ROW EXECUTE FUNCTION public.sync_product_tax_from_hsn();
CREATE TRIGGER b_tax BEFORE INSERT OR UPDATE OF tax_master_id, gst_percentage ON public.products FOR EACH ROW EXECUTE FUNCTION public.sync_product_tax_link();

-- One stock item arrives, through the function the live cloud uses. A blank is named, as the connector does.
CREATE FUNCTION pg_temp.item(p_name text, p_guid text, p_meta jsonb DEFAULT '{}', p_group text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE j uuid; BEGIN
  INSERT INTO public.tally_sync_queue (tenant_id, source_product, direction, record_type, idempotency_key, payload, status, locked_by)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'quickapp', 'TALLY_TO_APP', 'RUN_SYNC', gen_random_uuid()::text, '{}', 'processing', 'aaaaaaaa-0000-0000-0000-0000000000a1') RETURNING id INTO j;
  PERFORM public.tally_ack_agent_job('aaaaaaaa-0000-0000-0000-0000000000a1', j, 'synced', NULL, NULL, '{}', NULL, jsonb_build_array(jsonb_build_object(
    'master_type', 'STOCK_ITEM', 'name', p_name, 'parent_group', p_group, 'tally_guid', p_guid, 'tally_alter_id', '1',
    'metadata', '{"aliases":[],"product_number":null,"description":null,"unit":"Nos","alternate_unit":null,"alternate_conversion":null,"hsn_code":null,"gst_rate":null,"supply_type":null,"standard_price":null,"standard_cost":null}'::jsonb || p_meta)));
END $$;
CREATE FUNCTION pg_temp.prod(p_name text) RETURNS public.products LANGUAGE sql AS $$ SELECT * FROM public.products WHERE name = p_name $$;

DO $$ DECLARE p public.products; n int; m jsonb := '{"aliases":["NT-1"],"product_number":"N1","description":"From Tally","unit":"kg","alternate_unit":"Box","alternate_conversion":12,"hsn_code":"090240","gst_rate":5,"supply_type":"Goods","standard_price":410.5,"standard_cost":300}'; BEGIN
  SELECT count(*) INTO n FROM public.tally_sync_queue WHERE direction = 'APP_TO_TALLY';
  PERFORM pg_temp.item('New From Tally', 'i-new', m, 'Green Teas');
  p := pg_temp.prod('New From Tally');
  ASSERT (p.sku, p.product_number, p.description, p.base_unit, p.unit, p.conversion_factor, p.hsn_code, p.rate, p.standard_cost) = ('NT-1', 'N1', 'From Tally', 'kg', 'Box', 12, '090240', 410.5, 300), to_jsonb(p)::text;
  ASSERT p.gst_percentage = 5 AND p.tax_master_id = 'e0000000-0000-0000-0000-000000000001' AND p.base_unit_category = 'Weight' AND p.is_active AND p.product_type = 'Finished Good', to_jsonb(p)::text;
  ASSERT (SELECT name FROM public.product_categories WHERE id = p.category_id) = 'Green Teas', 'a stock group becomes a category';
  PERFORM pg_temp.item('New From Tally', 'i-new', m, 'Green Teas');
  ASSERT (SELECT count(*) FROM public.products WHERE name = 'New From Tally') = 1, 'once';
  PERFORM pg_temp.item('Plain Item', 'i-plain', '{"aliases":["nt-1"]}', 'Primary');
  ASSERT pg_temp.prod('Plain Item') IS NULL AND pg_temp.note('Plain Item') = 'name_in_use:stock_item:open', 'an SKU of another product is for a person to decide';
  PERFORM pg_temp.item('Plain Item', 'i-plain', '{}', 'Primary');
  ASSERT pg_temp.note('Plain Item') = 'name_in_use:stock_item:resolved';
  p := pg_temp.prod('Plain Item');
  ASSERT p.sku LIKE 'TALLY-________' AND p.category_id IS NULL AND p.unit = 'Nos' AND p.rate = 0, 'without an alias the SKU is made up: ' || to_jsonb(p)::text;
  ASSERT (SELECT count(*) FROM public.tally_sync_queue WHERE direction = 'APP_TO_TALLY') = n, 'nothing is sent back';
  UPDATE public.products SET name = name, rate = rate WHERE name IN ('New From Tally', 'Plain Item');
  ASSERT (SELECT count(*) FROM public.tally_sync_queue WHERE direction = 'APP_TO_TALLY') = n, 'nor when it is saved without a change: ' || COALESCE(pg_temp.job(p.id)::text, pg_temp.job((pg_temp.prod('New From Tally')).id)::text, '');
  -- A connector before 0.7.0: no details.
  INSERT INTO public.tally_masters_cache (tenant_id, agent_id, master_type, name, tally_guid, metadata) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-0000000000a1', 'STOCK_ITEM', 'Bare', 'i-bare', '{}');
  ASSERT pg_temp.prod('Bare') IS NULL;
  RAISE NOTICE 'PASS  7 a stock item added in Tally becomes a product, once, and is not sent back';
END $$;

DO $$ DECLARE p public.products; m jsonb := '{"aliases":["NT-1"],"product_number":"N1","description":"From Tally","unit":"kg","alternate_unit":"Box","alternate_conversion":12,"hsn_code":"090240","gst_rate":5,"supply_type":"Goods","standard_price":410.5,"standard_cost":300}'; BEGIN
  UPDATE public.products SET closing_stock = 77 WHERE name = 'New From Tally';
  PERFORM pg_temp.item('New From Tally', 'i-new', m || '{"standard_price":420,"description":null,"hsn_code":null}', 'Green Teas');
  p := pg_temp.prod('New From Tally');
  ASSERT p.rate = 420 AND p.description = 'From Tally' AND p.hsn_code = '090240' AND p.gst_percentage = 5, 'a changed price is taken over, a blank is not: ' || to_jsonb(p)::text;
  ASSERT p.closing_stock = 77, 'stock stays as it is in QuickApp';
  ASSERT pg_temp.waiting(p.id) = 0;
  -- Changed in QuickApp; the pull that still shows the old price must not undo it.
  UPDATE public.products SET rate = 430 WHERE id = p.id;
  PERFORM pg_temp.item('New From Tally', 'i-new', m || '{"standard_price":420}', 'Green Teas');
  ASSERT (pg_temp.prod('New From Tally')).rate = 430 AND (pg_temp.job(p.id)->>'standard_price')::numeric = 430;
  -- Changed on both sides: QuickApp's stays and is sent.
  PERFORM pg_temp.item('New From Tally', 'i-new', m || '{"standard_price":425}', 'Green Teas');
  ASSERT (pg_temp.prod('New From Tally')).rate = 430 AND pg_temp.waiting(p.id) = 1;
  PERFORM pg_temp.answer(p.id);
  PERFORM pg_temp.item('New From Tally', 'i-new', m || '{"standard_price":430}', 'Green Teas');
  PERFORM pg_temp.item('New From Tally', 'i-new', m || '{"standard_price":440}', 'Green Teas');
  ASSERT (pg_temp.prod('New From Tally')).rate = 440 AND pg_temp.waiting(p.id) = 0, 'and afterwards Tally can change it again';
  -- An HSN code changed in Tally: the live trigger looks it up, finds nothing, and clears the tax bracket.
  PERFORM pg_temp.item('New From Tally', 'i-new', m || '{"standard_price":440,"hsn_code":"090230"}', 'Green Teas');
  p := pg_temp.prod('New From Tally');
  ASSERT p.hsn_code = '090230' AND p.gst_percentage = 5 AND p.tax_master_id = 'e0000000-0000-0000-0000-000000000001', 'the product keeps its GST bracket: ' || to_jsonb(p)::text;
  PERFORM pg_temp.item('New From Tally', 'i-new', m || '{"standard_price":440}', 'Green Teas');
  -- TallyPrime refused or dropped a value QuickApp sent: it does not come back over it.
  UPDATE public.products SET hsn_code = '0902' WHERE id = p.id;
  PERFORM pg_temp.answer(p.id);
  PERFORM pg_temp.item('New From Tally', 'i-new', m || '{"standard_price":440}', 'Green Teas');
  ASSERT (pg_temp.prod('New From Tally')).hsn_code = '0902', (pg_temp.prod('New From Tally')).hsn_code;

  PERFORM pg_temp.item('Renamed In Tally', 'i-new', m || '{"standard_price":440}', 'Green Teas');
  p := pg_temp.prod('Renamed In Tally');
  ASSERT p.id IS NOT NULL AND pg_temp.prod('New From Tally') IS NULL AND pg_temp.waiting(p.id) = 0, 'a new name in Tally reaches the product';
  UPDATE public.products SET rate = 450 WHERE id = p.id;
  ASSERT pg_temp.job(p.id)->>'name' = 'Renamed In Tally' AND NOT pg_temp.job(p.id) ? 'previous_name', pg_temp.job(p.id)::text;
  PERFORM pg_temp.item('Renamed Again', 'i-new', m || '{"standard_price":440}', 'Green Teas');
  ASSERT pg_temp.job(p.id)->>'name' = 'Renamed Again' AND (pg_temp.job(p.id)->>'standard_price')::numeric = 450 AND pg_temp.waiting(p.id) = 1, 'a waiting job finds the item under its new name: ' || pg_temp.job(p.id)::text;
  PERFORM pg_temp.answer(p.id);

  -- Deleted in QuickApp: not created again. Entered again by hand: linked.
  DELETE FROM public.products WHERE id = p.id;
  PERFORM pg_temp.item('Renamed Again', 'i-new', m || '{"standard_price":460}', 'Green Teas');
  ASSERT pg_temp.prod('Renamed Again') IS NULL, 'a product deleted in QuickApp stays deleted';
  INSERT INTO public.products (name, sku, base_unit, unit, rate) VALUES ('Renamed Again', 'RA', 'kg', 'kg', 460) RETURNING * INTO p;
  PERFORM pg_temp.answer(p.id);
  PERFORM pg_temp.item('Renamed Again', 'i-new', m || '{"standard_price":460}', 'Green Teas');
  PERFORM pg_temp.item('Renamed Again', 'i-new', m || '{"standard_price":470}', 'Green Teas');
  ASSERT (pg_temp.prod('Renamed Again')).rate = 470;
  RAISE NOTICE 'PASS  8 changes made in Tally are taken over; blanks, stock and QuickApp''s own changes are safe';
END $$;

DO $$ DECLARE p uuid; v uuid; n int; BEGIN
  -- Already in both, never linked: the state of every variant before the first pull.
  PERFORM set_config('app.tally_sync_origin', 'tally', true);
  INSERT INTO public.products (name, sku, base_unit, unit, hsn_code, gst_percentage, rate) VALUES ('Masala', 'MS', 'kg', 'kg', '90230', 5, 200) RETURNING id INTO p;
  INSERT INTO public.product_variants (variant_name, sku, price, product_id) VALUES ('Masala 100G', 'MS100', 25, p) RETURNING id INTO v;
  PERFORM set_config('app.tally_sync_origin', '', true);
  SELECT count(*) INTO n FROM public.products;
  PERFORM pg_temp.item('MASALA', 'i-m', '{"aliases":["MS"],"unit":"kg","gst_rate":5,"standard_price":200}');
  PERFORM pg_temp.item('Masala 100G', 'i-m100', '{"aliases":["MS100"],"unit":"kg","gst_rate":5,"standard_price":30}');
  ASSERT (SELECT count(*) FROM public.products) = n, 'no second product';
  ASSERT (pg_temp.map(p)).tally_guid = 'i-m' AND (pg_temp.map(v)).tally_guid = 'i-m100';
  ASSERT (SELECT price FROM public.product_variants WHERE id = v) = 25, 'at the first meeting QuickApp''s value stays';
  PERFORM pg_temp.item('Masala 100G', 'i-m100', '{"aliases":["MS100"],"unit":"kg","gst_rate":5,"standard_price":35}');
  ASSERT (SELECT price FROM public.product_variants WHERE id = v) = 35 AND pg_temp.waiting(v) = 0, 'a later change in Tally reaches the variant';
  UPDATE public.products SET description = 'x' WHERE id = p;
  ASSERT pg_temp.job(p) = '{"name":"MASALA","unit":"kg","unit_name":"Kilogram","hsn_code":"90230","supply_type":"Goods","description":"x","action":"create"}'::jsonb - CASE WHEN pg_temp.job(p) ? 'supply_type' THEN '' ELSE 'supply_type' END, 'only what Tally lacks is sent: ' || pg_temp.job(p)::text;
  PERFORM pg_temp.item('Masala 100G', 'i-m100', '{"aliases":["MS100"],"unit":"kg","gst_rate":5,"standard_price":35,"hsn_code":"0902"}');
  UPDATE public.product_variants SET hsn_code = '090210' WHERE id = v;
  PERFORM pg_temp.item('Masala 100G', 'i-m100', '{"aliases":["MS100"],"unit":"kg","gst_rate":5,"standard_price":35,"hsn_code":"0903"}');
  ASSERT (SELECT hsn_code FROM public.product_variants WHERE id = v) = '090210' AND pg_temp.job(v)->>'hsn_code' = '090210', 'a change that waits to be sent stays';
  -- Found by its SKU although the name differs.
  INSERT INTO public.products (name, sku, unit) VALUES ('Kept Name', 'KEEP-1', 'Nos') RETURNING id INTO p;
  DELETE FROM public.tally_entity_mappings WHERE app_key = p::text;
  DELETE FROM public.tally_sync_queue WHERE external_id = p::text;
  PERFORM pg_temp.item('Other Name', 'i-k', '{"aliases":["keep-1"]}');
  ASSERT pg_temp.prod('Other Name') IS NULL AND (pg_temp.map(p)).tally_ledger_name = 'Other Name' AND (SELECT name FROM public.products WHERE id = p) = 'Kept Name';
  UPDATE public.products SET rate = 5 WHERE id = p;
  ASSERT pg_temp.job(p)->>'name' = 'Other Name', 'neither side is renamed';
  -- Two records fit, or the only one is taken: a person decides.
  PERFORM set_config('app.tally_sync_origin', 'tally', true);
  INSERT INTO public.products (name, sku, unit) VALUES ('Twin', 'TW1', 'Nos'), ('Twin', 'TW2', 'Nos');
  PERFORM set_config('app.tally_sync_origin', '', true);
  PERFORM pg_temp.item('Twin', 'i-t');
  ASSERT pg_temp.note('Twin') = 'name_in_use:stock_item:open' AND (SELECT count(*) FROM public.products WHERE name = 'Twin') = 2;
  UPDATE public.products SET name = 'Twin Two' WHERE sku = 'TW2';
  PERFORM pg_temp.item('Twin', 'i-t');
  ASSERT pg_temp.note('Twin') = 'name_in_use:stock_item:resolved' AND (pg_temp.map((pg_temp.prod('Twin')).id)).tally_guid = 'i-t';
  RAISE NOTICE 'PASS  9 items that are in both are linked, not doubled, and nothing is overwritten';
END $$;

DO $$ DECLARE n int; BEGIN
  SELECT count(*) INTO n FROM public.products;
  UPDATE public.tally_agents SET sync_config = jsonb_set(COALESCE(sync_config, '{}'), '{rules}', '{"stock_tally_to_app":false}');
  PERFORM pg_temp.item('Not Wanted', 'i-nw');
  UPDATE public.tally_agents SET sync_config = jsonb_set(sync_config, '{rules}', '{}') || '{"conflict_resolution":"APP_WINS"}';
  PERFORM pg_temp.item('Not Wanted', 'i-nw');
  ASSERT (SELECT count(*) FROM public.products) = n, 'switched off';
  UPDATE public.tally_agents SET sync_config = sync_config - 'conflict_resolution';
  -- One item QuickApp cannot store does not stop the pull.
  ALTER TABLE public.products ADD CONSTRAINT no_bad CHECK (name <> 'Bad');
  PERFORM pg_temp.item('Bad', 'i-bad');
  ASSERT pg_temp.note('Bad') = 'error:stock_item:open' AND pg_temp.prod('Bad') IS NULL AND COALESCE(current_setting('app.tally_sync_origin', true), '') = '';
  PERFORM pg_temp.item('Good', 'i-good');
  ASSERT (SELECT count(*) FROM public.products) = n + 1;
  ASSERT NOT has_function_privilege('authenticated', 'public.tally_write_item_field(uuid, text, text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.tally_category_for(text)', 'EXECUTE');
  RAISE NOTICE 'PASS 10 switches, and an item QuickApp cannot store stops nothing';
END $$;

DO $$ DECLARE p uuid; BEGIN
  UPDATE public.tally_agents SET sync_config = jsonb_set(COALESCE(sync_config, '{}'), '{rules}', '{"products_app_to_tally":false,"retailers_app_to_tally":false}');
  INSERT INTO public.products (name, unit) VALUES ('Switched Off', 'kg') RETURNING id INTO p;
  ASSERT pg_temp.waiting(p) = 0;
  UPDATE public.tally_agents SET sync_config = jsonb_set(sync_config, '{rules}', '{}');
  UPDATE public.products SET name = name WHERE id = p;
  ASSERT pg_temp.waiting(p) = 1, 'saved again, it is sent';
  ALTER TABLE public.tally_sync_queue RENAME TO away;
  INSERT INTO public.products (name, unit) VALUES ('Still Saved', 'kg');
  ASSERT EXISTS (SELECT 1 FROM public.products WHERE name = 'Still Saved');
  ALTER TABLE public.away RENAME TO tally_sync_queue;
  INSERT INTO public.companies (name) VALUES ('Second company');
  INSERT INTO public.products (name, unit) VALUES ('Two Companies', 'kg') RETURNING id INTO p;
  ASSERT pg_temp.waiting(p) = 0;
  RAISE NOTICE 'PASS 11 switches, two companies, and a problem never stops a save';
END $$;
