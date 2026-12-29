-- Two-way retailer details (20261215160000). Run by run_details_local.sh, in a throwaway database only. All data is invented.
\set ON_ERROR_STOP on
SET client_min_messages = notice;

CREATE FUNCTION pg_temp.poll() RETURNS SETOF public.tally_sync_queue LANGUAGE sql AS $$
  SELECT * FROM public.tally_claim_agent_jobs('aaaaaaaa-0000-0000-0000-0000000000a1', 50) $$;
-- What the connector does: claims its jobs, acknowledges the pushes, and answers a pull with the ledgers Tally has.
CREATE TABLE pg_temp.tally (name text PRIMARY KEY, guid text, parent text DEFAULT 'Sundry Debtors', d jsonb);
CREATE TABLE pg_temp.sent (n serial, payload jsonb);
CREATE FUNCTION pg_temp.cycle(p_keep boolean DEFAULT true) RETURNS int LANGUAGE plpgsql AS $$
DECLARE j record; v jsonb; n int := 0; keep text[] := ARRAY['address','phone','state','pincode','country','contact_name','email','gstin','gst_registration_type','pan'];
BEGIN
  UPDATE public.tally_sync_queue SET updated_at = now() WHERE false;
  ALTER TABLE public.tally_sync_queue DISABLE TRIGGER USER;
  UPDATE public.tally_sync_queue SET updated_at = now() - interval '5 minutes' WHERE idempotency_key LIKE 'auto:%';
  ALTER TABLE public.tally_sync_queue ENABLE TRIGGER USER;
  FOR j IN SELECT * FROM pg_temp.poll() LOOP
    IF j.direction = 'APP_TO_TALLY' THEN
      n := n + 1; INSERT INTO pg_temp.sent (payload) VALUES (j.payload);
      IF p_keep THEN
        IF j.payload ? 'previous_name' THEN UPDATE pg_temp.tally SET name = j.payload->>'name' WHERE lower(name) = lower(j.payload->>'previous_name'); END IF;
        INSERT INTO pg_temp.tally VALUES (j.payload->>'name', 'guid-' || md5(j.payload->>'name'), 'Sundry Debtors', '{}') ON CONFLICT (name) DO NOTHING;
        UPDATE pg_temp.tally t SET d = t.d || (SELECT COALESCE(jsonb_object_agg(key, value), '{}') FROM jsonb_each(j.payload) WHERE key = ANY (keep)) WHERE t.name = j.payload->>'name';
      END IF;
      PERFORM public.tally_ack_agent_job('aaaaaaaa-0000-0000-0000-0000000000a1', j.id, 'synced', NULL, NULL, '{}', NULL, '[]');
    ELSE
      SELECT jsonb_agg(jsonb_build_object('master_type', 'LEDGER', 'name', t.name, 'parent_group', t.parent, 'tally_guid', t.guid, 'metadata',
        (SELECT jsonb_object_agg(k, t.d->k) FROM unnest(keep) k) || jsonb_build_object('closing_balance', 10, 'outstanding_amount', 10))) INTO v FROM pg_temp.tally t;
      PERFORM public.tally_ack_agent_job('aaaaaaaa-0000-0000-0000-0000000000a1', j.id, 'synced', NULL, NULL, '{}', NULL, COALESCE(v, '[]'));
    END IF;
  END LOOP;
  RETURN n;
END $$;
CREATE FUNCTION pg_temp.r(p text) RETURNS public.retailers LANGUAGE sql AS $$ SELECT * FROM public.retailers WHERE name = p $$;

-- Retailers and links that were there before the migration.
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.tally_sync_queue) = 0, 'applying the migration queues nothing';
  ASSERT (SELECT count(*) FROM public.retailers) = 5 AND (SELECT count(*) FROM public.retailers WHERE updated_at > '2026-01-02') = 0, 'applying the migration changes no retailer';
  RAISE NOTICE 'PASS  1 applying the migration changes and queues nothing, twice';
END $$;

DO $$ DECLARE n int; BEGIN
  INSERT INTO pg_temp.tally VALUES
    ('Alpha', 'g1', 'Sundry Debtors', '{"phone":"9876543210","state":"Kerala","pincode":"670001","gstin":"32ABCDE1234F1Z5"}'),
    ('Shared', 'g2', 'Sundry Debtors', '{"phone":"1"}'), ('Rent', 'g3', 'Indirect Expenses', '{"address":"x"}');
  n := pg_temp.cycle();
  ASSERT (pg_temp.r('Alpha')).state = 'Kerala' AND (pg_temp.r('Alpha')).pincode = '670001' AND (pg_temp.r('Alpha')).gst_number = '32ABCDE1234F1Z5', 'blanks in QuickApp are filled from Tally';
  ASSERT (pg_temp.r('Alpha')).address = '1 Old Road' AND (pg_temp.r('Alpha')).phone = '+91 98765 43210', 'what QuickApp has is kept';
  ASSERT (pg_temp.r('Alpha')).pending_amount = 10, 'balances still arrive';
  ASSERT NOT EXISTS (SELECT 1 FROM public.retailers WHERE name = 'Rent'), 'other ledgers are not retailers';
  RAISE NOTICE 'PASS  2 the first pull fills blanks, keeps values and still sets balances';
  ASSERT pg_temp.cycle() = 1; ASSERT (SELECT payload FROM pg_temp.sent ORDER BY sent.n DESC LIMIT 1) @> '{"name":"Alpha","address":"1 Old Road"}', 'what only QuickApp has is sent';
  ASSERT (SELECT NOT payload ? 'phone' FROM pg_temp.sent ORDER BY sent.n DESC LIMIT 1), 'and nothing else';
  ASSERT pg_temp.cycle() = 0; ASSERT pg_temp.cycle() = 0, 'then nothing more: no loop';
  RAISE NOTICE 'PASS  3 what only QuickApp has is sent once, and nothing loops';
  ASSERT (SELECT count(*) FROM public.tally_sync_queue WHERE direction = 'TALLY_TO_APP') = 1, 'one pull row, re-used';
  RAISE NOTICE 'PASS  4 automatic pulls re-use one queue row';
  ASSERT (SELECT count(*) FROM public.retailers WHERE name = 'Shared' AND phone IS NULL) = 2 AND EXISTS (SELECT 1 FROM public.tally_sync_review WHERE reason = 'shared_ledger' AND tally_name = 'Shared');
  UPDATE public.retailers SET phone = '77' WHERE id = '00000000-0000-0000-0000-000000000002';
  ASSERT pg_temp.cycle() = 0;
  RAISE NOTICE 'PASS  5 retailers that share a ledger are listed and not synced';
END $$;

DO $$ BEGIN
  UPDATE public.retailers SET address = '2 New Road', updated_at = now() WHERE name = 'Alpha';
  UPDATE public.retailers SET pending_amount = 99, status = 'x', address = address, name = name WHERE name = 'Alpha';
  UPDATE public.retailers SET contact_name = 'Asha' WHERE name = 'Alpha';
  ASSERT (SELECT count(*) FROM public.tally_sync_queue WHERE status = 'pending' AND direction = 'APP_TO_TALLY') = 1, 'two edits, one waiting job';
  ASSERT pg_temp.cycle() = 1;
  ASSERT (SELECT d->>'address' = '2 New Road' AND d->>'contact_name' = 'Asha' AND d->>'phone' = '9876543210' FROM pg_temp.tally WHERE name = 'Alpha');
  ASSERT pg_temp.cycle() = 0;
  UPDATE public.retailers SET address = '1 Old Road' WHERE name = 'Alpha'; ASSERT pg_temp.cycle() = 1;
  UPDATE public.retailers SET address = '2 New Road' WHERE name = 'Alpha'; ASSERT pg_temp.cycle() = 1; ASSERT pg_temp.cycle() = 0, 'changing back is sent too';
  RAISE NOTICE 'PASS  6 a QuickApp edit reaches Tally once; balance and status changes send nothing';

  UPDATE pg_temp.tally SET d = d || '{"address":"3 Tally Road","email":"a@example.com","gst_registration_type":"Regular"}' WHERE name = 'Alpha';
  ASSERT pg_temp.cycle() = 0;
  ASSERT (pg_temp.r('Alpha')).address = '3 Tally Road' AND (pg_temp.r('Alpha')).email = 'a@example.com' AND (pg_temp.r('Alpha')).contact_name = 'Asha';
  ASSERT pg_temp.cycle() = 0, 'a value from Tally is not sent back';
  RAISE NOTICE 'PASS  7 a Tally edit reaches QuickApp and is not sent back';

  UPDATE pg_temp.tally SET d = d - 'address' - 'phone' WHERE name = 'Alpha'; PERFORM pg_temp.cycle();
  ASSERT (pg_temp.r('Alpha')).address = '3 Tally Road' AND (pg_temp.r('Alpha')).phone IS NOT NULL;
  UPDATE pg_temp.tally SET d = d || '{"address":"3 Tally Road","phone":"9876543210"}' WHERE name = 'Alpha';
  RAISE NOTICE 'PASS  8 a blank in Tally erases nothing';
END $$;

DO $$ DECLARE v uuid; BEGIN
  -- Both sides change while the connector keeps nothing of the push: a real difference.
  UPDATE public.retailers SET address = '4 QuickApp Road' WHERE name = 'Alpha';
  UPDATE pg_temp.tally SET d = d || '{"address":"5 Tally Road"}' WHERE name = 'Alpha';
  PERFORM pg_temp.cycle(false); PERFORM pg_temp.cycle(false);
  SELECT id INTO v FROM public.tally_sync_review WHERE reason = 'different_values' AND field = 'address' AND status = 'open' AND quickapp_value = '4 QuickApp Road' AND tally_value = '5 Tally Road';
  ASSERT v IS NOT NULL AND (pg_temp.r('Alpha')).address = '4 QuickApp Road', 'listed, neither value lost';
  BEGIN PERFORM public.tally_resolve_review(v, 'tally'); ASSERT false, 'must refuse'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claim.sub', '11111111-0000-0000-0000-000000000001', true);
  PERFORM public.tally_resolve_review(v, 'quickapp');
  ASSERT pg_temp.cycle() = 1; ASSERT pg_temp.cycle() = 0; ASSERT (SELECT d->>'address' FROM pg_temp.tally WHERE name = 'Alpha') = '4 QuickApp Road';
  UPDATE public.retailers SET address = '6 QuickApp Road' WHERE name = 'Alpha'; UPDATE pg_temp.tally SET d = d || '{"address":"7 Tally Road"}' WHERE name = 'Alpha';
  PERFORM pg_temp.cycle(false); PERFORM pg_temp.cycle(false);
  PERFORM public.tally_resolve_review((SELECT id FROM public.tally_sync_review WHERE reason = 'different_values' AND status = 'open'), 'tally');
  ASSERT (pg_temp.r('Alpha')).address = '7 Tally Road'; ASSERT pg_temp.cycle() = 0; ASSERT NOT EXISTS (SELECT 1 FROM public.tally_sync_review WHERE reason = 'different_values' AND status = 'open');
  RAISE NOTICE 'PASS  9 changed on both sides: listed, and an administrator decides';
END $$;

DO $$ BEGIN
  -- Tally refuses a change: it is listed, and no longer once it got through.
  UPDATE public.retailers SET state = 'Keralaa' WHERE name = 'Alpha';
  PERFORM pg_temp.cycle(false); PERFORM pg_temp.cycle(false);
  ASSERT (pg_temp.r('Alpha')).state = 'Keralaa' AND EXISTS (SELECT 1 FROM public.tally_sync_review WHERE field = 'state' AND status = 'open' AND detail LIKE 'Changed in QuickApp, but%');
  UPDATE public.retailers SET state = 'Goa' WHERE name = 'Alpha';
  PERFORM pg_temp.cycle(); PERFORM pg_temp.cycle();
  ASSERT (SELECT d->>'state' FROM pg_temp.tally WHERE name = 'Alpha') = 'Goa' AND NOT EXISTS (SELECT 1 FROM public.tally_sync_review WHERE field = 'state' AND status = 'open');
  RAISE NOTICE 'PASS  9b a change Tally refuses is listed until it gets through';
END $$;

DO $$ BEGIN
  -- A group below Sundry Debtors counts; the connector marks it.
  PERFORM public.tally_apply_ledger_details(jsonb_populate_record(c, '{"metadata":{"address":null,"pincode":null,"customer_group":true},"name":"City Shop","parent_group":"City","tally_guid":"g-city"}')) FROM public.tally_masters_cache c WHERE c.name = 'Alpha';
  ASSERT (SELECT count(*) FROM public.retailers WHERE name = 'City Shop') = 1;
  DELETE FROM public.tally_entity_mappings WHERE tally_ledger_name = 'City Shop'; DELETE FROM public.retailers WHERE name = 'City Shop';
  RAISE NOTICE 'PASS  9c customers in a group below Sundry Debtors are included';
END $$;

DO $$ DECLARE v_id uuid; BEGIN
  INSERT INTO pg_temp.tally VALUES ('New From Tally', 'g9', 'Sundry Debtors', '{"address":"8 Hill","phone":"9000000001","gstin":"29ABCDE1234F1Z5"}');
  PERFORM pg_temp.cycle(); PERFORM pg_temp.cycle();
  ASSERT (SELECT count(*) FROM public.retailers WHERE name = 'New From Tally') = 1 AND (pg_temp.r('New From Tally')).address = '8 Hill' AND (pg_temp.r('New From Tally')).gst_number = '29ABCDE1234F1Z5' AND (pg_temp.r('New From Tally')).beat_id = 'beat-1';
  ASSERT pg_temp.cycle() = 0;
  RAISE NOTICE 'PASS 10 a new ledger in Tally becomes one retailer with its details';
  INSERT INTO public.retailers (user_id, beat_id, name, address, phone) VALUES ('11111111-0000-0000-0000-000000000001', 'beat-1', 'New From App', '9 Lake', '9000000002');
  ASSERT pg_temp.cycle() = 1; ASSERT (SELECT d FROM pg_temp.tally WHERE name = 'New From App') @> '{"address":"9 Lake","phone":"9000000002"}'; ASSERT pg_temp.cycle() = 0;
  ASSERT (SELECT count(*) FROM public.retailers WHERE name = 'New From App') = 1;
  RAISE NOTICE 'PASS 11 a new retailer in QuickApp becomes a ledger with its details';

  UPDATE pg_temp.tally SET name = 'Renamed In Tally' WHERE name = 'New From Tally'; ASSERT pg_temp.cycle() = 0;
  ASSERT (pg_temp.r('Renamed In Tally')).address = '8 Hill' AND NOT EXISTS (SELECT 1 FROM public.retailers WHERE name = 'New From Tally');
  UPDATE public.retailers SET name = 'Renamed In App' WHERE name = 'New From App';
  ASSERT pg_temp.cycle() = 1; ASSERT pg_temp.cycle() = 0;
  ASSERT EXISTS (SELECT 1 FROM pg_temp.tally WHERE name = 'Renamed In App') AND NOT EXISTS (SELECT 1 FROM pg_temp.tally WHERE name = 'New From App') AND (SELECT count(*) FROM public.retailers WHERE name IN ('New From App', 'Renamed In App')) = 1;
  RAISE NOTICE 'PASS 12 a rename on either side follows, without a second record';

  DELETE FROM public.retailers WHERE name = 'Renamed In Tally'; PERFORM pg_temp.cycle();
  ASSERT NOT EXISTS (SELECT 1 FROM public.retailers WHERE name = 'Renamed In Tally');
  RAISE NOTICE 'PASS 13 a retailer deleted in QuickApp is not created again';

  INSERT INTO pg_temp.tally VALUES ('Twin', 'g20', 'Sundry Debtors', '{"phone":"5"}'), ('Solo', 'g21', 'City', '{"phone":"9000000003"}'), ('Same GST', 'g22', 'Sundry Debtors', '{"gstin":"32abcde1234f1z5"}');
  PERFORM pg_temp.cycle();
  ASSERT (SELECT count(*) FROM public.retailers WHERE name = 'Twin') = 2 AND EXISTS (SELECT 1 FROM public.tally_sync_review WHERE reason = 'several_retailers' AND tally_name = 'Twin');
  ASSERT NOT EXISTS (SELECT 1 FROM public.retailers WHERE name = 'Same GST') AND EXISTS (SELECT 1 FROM public.tally_sync_review WHERE reason = 'same_gst_number');
  RAISE NOTICE 'PASS 14 unclear matches are listed instead of creating duplicates';
  UPDATE public.retailers SET phone = '9000000009' WHERE name = 'Twin'; ASSERT pg_temp.cycle() = 0;
  RAISE NOTICE 'PASS 15 a retailer that is not linked to Tally is not sent when edited';
END $$;

DO $$ DECLARE j record; BEGIN
  -- Something goes wrong inside: the save and the pull still work.
  ALTER TABLE public.tally_sync_queue ADD CONSTRAINT broken CHECK (record_type <> 'LEDGER') NOT VALID;
  UPDATE public.retailers SET address = '10 Saved' WHERE name = 'Alpha';
  ASSERT (pg_temp.r('Alpha')).address = '10 Saved';
  ALTER TABLE public.tally_sync_queue DROP CONSTRAINT broken;
  ALTER TABLE public.retailers ADD CONSTRAINT broken CHECK (email IS DISTINCT FROM 'bad@example.com');
  UPDATE pg_temp.tally SET d = d || '{"email":"bad@example.com"}' WHERE name = 'Renamed In App';
  UPDATE pg_temp.tally SET d = d || '{"contact_name":"Still Works"}' WHERE name = 'Alpha';
  PERFORM pg_temp.cycle();
  ASSERT (pg_temp.r('Alpha')).contact_name = 'Still Works' AND EXISTS (SELECT 1 FROM public.tally_sync_review WHERE reason = 'error');
  ASSERT NOT EXISTS (SELECT 1 FROM public.tally_sync_queue WHERE status IN ('pending', 'processing'));
  RAISE NOTICE 'PASS 16 a fault stops neither saving a retailer nor the pull';

  -- An older connector reports no details.
  PERFORM public.tally_apply_ledger_details(jsonb_populate_record(c, '{"metadata":{"closing_balance":1,"address":"","phone":"","state":"","gstin":""},"name":"Unknown Ledger","tally_guid":"zz"}')) FROM public.tally_masters_cache c WHERE c.name = 'Alpha';
  ASSERT NOT EXISTS (SELECT 1 FROM public.retailers WHERE name = 'Unknown Ledger');
  UPDATE public.tally_agents SET sync_config = jsonb_set(jsonb_set(sync_config, '{rules,retailers_app_to_tally}', 'false'), '{rules,ledgers_tally_to_app}', 'false');
  UPDATE public.retailers SET address = '11 Quiet' WHERE name = 'Alpha'; UPDATE pg_temp.tally SET d = d || '{"contact_name":"No"}' WHERE name = 'Alpha';
  ASSERT pg_temp.cycle() = 0; ASSERT (pg_temp.r('Alpha')).contact_name = 'Still Works';
  RAISE NOTICE 'PASS 17 older connectors and switched-off rules are respected';
END $$;

-- The size of the real company: 5,000 retailers, 130 of them linked.
DO $$ DECLARE t timestamptz; ms numeric; BEGIN
  UPDATE public.tally_agents SET sync_config = jsonb_set(jsonb_set(sync_config, '{rules,retailers_app_to_tally}', 'true'), '{rules,ledgers_tally_to_app}', 'true');
  PERFORM set_config('app.tally_sync_origin', 'tally', true);
  INSERT INTO public.retailers (user_id, beat_id, name, address, phone) SELECT '11111111-0000-0000-0000-000000000001', 'beat-1', 'Bulk ' || n, n || ' Street', (9100000000 + n)::text FROM generate_series(1, 5000) n;
  PERFORM set_config('app.tally_sync_origin', '', true);
  INSERT INTO pg_temp.tally SELECT name, 'b-' || name, 'Sundry Debtors', jsonb_build_object('address', address, 'phone', phone) FROM public.retailers WHERE name ~ '^Bulk [0-9]{1,2}$|^Bulk 1[0-3][0-9]$';
  PERFORM pg_temp.cycle(); PERFORM pg_temp.cycle();
  ASSERT (SELECT count(*) FROM public.tally_entity_mappings m WHERE m.tally_ledger_name LIKE 'Bulk %') = 139 AND (SELECT count(*) FROM public.retailers WHERE name LIKE 'Bulk %') = 5000;
  t := clock_timestamp(); PERFORM pg_temp.cycle(); ms := extract(epoch FROM clock_timestamp() - t) * 1000;
  ASSERT ms < 2000, 'a pull took ' || ms || ' ms';
  RAISE NOTICE 'PASS 17b a pull of 140 ledgers with 5,000 retailers takes % ms', round(ms);
END $$;

SET ROLE authenticated;
DO $$ BEGIN
  BEGIN PERFORM public.tally_queue_ledger(gen_random_uuid(), gen_random_uuid(), '{}'); ASSERT false; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN INSERT INTO public.tally_sync_review (tenant_id, tally_name, reason) VALUES (gen_random_uuid(), 'x', 'error'); ASSERT false; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claim.sub', '22222222-0000-0000-0000-000000000002', true);
  ASSERT (SELECT count(*) FROM public.tally_sync_review) = 0, 'not for other users';
  PERFORM set_config('request.jwt.claim.sub', '11111111-0000-0000-0000-000000000001', true);
  ASSERT (SELECT count(*) FROM public.tally_sync_review) > 0;
  RAISE NOTICE 'PASS 18 only administrators see and decide differences';
END $$;
RESET ROLE;
