-- =====================================================================
-- Invented records for the browser tests. LOCAL BROWSER-TEST BACKEND ONLY.
-- Run by supabase/tests/e2e/start.sh after the test users exist:
--   psql -v rep_id=<uuid> -v rep2_id=<uuid> -f seed.sql
-- Every name, number and address here is made up.
-- =====================================================================
\set ON_ERROR_STOP on

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN
    RAISE EXCEPTION 'Refusing to run: this is not a local Supabase database';
  END IF;
END $$;

SELECT set_config('e2e.rep_id', :'rep_id', false);
SELECT set_config('e2e.rep2_id', :'rep2_id', false);

DO $$
DECLARE
  rep uuid := current_setting('e2e.rep_id')::uuid;
  rep2 uuid := current_setting('e2e.rep2_id')::uuid;
  dist uuid;
  beat_row uuid;
BEGIN
  INSERT INTO public.companies (name, state, currency) VALUES ('E2E Test Company', 'Karnataka', 'INR');

  INSERT INTO public.distributors (name, contact_person, phone)
    VALUES ('E2E Test Distributor', 'E2E Contact', '9000000101') RETURNING id INTO dist;

  -- The rep serves this distributor (the add-retailer form offers only those).
  INSERT INTO public.user_distributors (user_id, distributor_id, is_primary, is_active) VALUES (rep, dist, true, true);

  INSERT INTO public.beats (beat_id, beat_name, is_active, created_by, owner_id, user_id, distributor_id)
    VALUES ('e2e-beat-1', 'E2E Beat One', true, rep, rep, rep, dist) RETURNING id INTO beat_row;
  INSERT INTO public.distributor_beat_mappings (distributor_id, beat_id, created_by) VALUES (dist, beat_row, rep);

  INSERT INTO public.retailers (user_id, owner_id, beat_id, name, address, phone, distributor_id, pending_amount) VALUES
    (rep, rep, 'e2e-beat-1', 'E2E Retailer Alpha', '1 Test Road', '9000000201', dist, 0),
    (rep, rep, 'e2e-beat-1', 'E2E Retailer Beta', '2 Test Road', '9000000202', dist, 1500),
    (rep, rep, 'e2e-beat-1', 'E2E Retailer Gamma', '3 Test Road', '9000000203', dist, 0);

  -- The second rep's own beat and retailer.
  INSERT INTO public.beats (beat_id, beat_name, is_active, created_by, owner_id, user_id, distributor_id)
    VALUES ('e2e-beat-other', 'E2E Other Beat', true, rep2, rep2, rep2, dist);
  INSERT INTO public.retailers (user_id, owner_id, beat_id, name, address, phone, distributor_id, pending_amount) VALUES
    (rep2, rep2, 'e2e-beat-other', 'E2E Other Rep Shop', '7 Test Road', '9000000301', dist, 800);

  INSERT INTO public.products (sku, name, rate, is_active) VALUES
    ('E2E-TEA-250', 'E2E Tea 250g', 120, true),
    ('E2E-SOAP-100', 'E2E Soap 100g', 35, true),
    ('E2E-OIL-1L', 'E2E Oil 1L', 180, true);

  -- The rep has started the day (order entry asks for today's attendance; the
  -- app's own check-in needs a face photo, which a test browser cannot give).
  -- Both dates: the app compares with the UTC date, people work in India time.
  INSERT INTO public.attendance (user_id, date, check_in_time, status)
    SELECT rep, d, now(), 'present'
    FROM (SELECT DISTINCT unnest(ARRAY[current_date, (now() AT TIME ZONE 'Asia/Kolkata')::date]) AS d) days;
END
$$;
