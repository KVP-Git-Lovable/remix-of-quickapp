-- =====================================================================
-- Van stock: how dms_settle_van_day accounts for stock coming back from a
-- van (supabase/tests/dms_settle_van_day_returns.sql), run on the test
-- database. That file needs one user and one product; they are added here
-- first, and its own ROLLBACK removes them again with everything else.
-- Throwaway database only.
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;
INSERT INTO auth.users (id, email) VALUES (gen_random_uuid(), 'van-test@example.invalid');
INSERT INTO public.products (sku, name, rate) VALUES ('QA-VAN-1', 'QA Van Product', 40);
-- The included file starts its own transaction; inside this one that is only
-- a warning, and its ROLLBACK ends both.
\ir ../../dms_settle_van_day_returns.sql
