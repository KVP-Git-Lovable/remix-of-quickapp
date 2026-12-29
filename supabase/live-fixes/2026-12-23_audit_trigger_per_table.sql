-- =====================================================================
-- LIVE FIX 2026-12-23: daily beat plans and daily retailer assignments can
-- be stored.
--
-- Both tables share one insert trigger function, set_default_audit_user. It
-- fills in who made the row: assigned_by on daily_beat_plans, created_by on
-- daily_retailer_assignments. It tested the table name and the column in ONE
-- condition, and PostgreSQL looks up every column such a condition names
-- before it runs, so on each table the insert stopped at the column that
-- only the other table has:
--   record "new" has no field "created_by"   (daily_beat_plans)
--   record "new" has no field "assigned_by"  (daily_retailer_assignments)
-- Every insert into either table was refused. On 23 December 2026 both
-- tables were empty on the live database.
--
-- This file asks for the table first and names a column only inside that
-- table's own branch. What the trigger fills in is unchanged.
--
-- HOW TO APPLY: in the SQL editor of the live project, as one run. It is one
-- transaction; it changes one function and no table or record. It stops
-- without changing anything if the function is not as expected.
-- Proved on the test database: PG_BIN=... QA_PENDING_FIXES=1 bash
-- supabase/tests/qa/run.sh (supabase/tests/qa/tests/50_daily_beat_plan.sql).
-- =====================================================================
BEGIN;

DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'public' AND p.proname = 'set_default_audit_user'
                    AND p.prosrc LIKE '%TG_TABLE_NAME = ''daily_beat_plans'' AND NEW.assigned_by IS NULL%'
                    AND p.prosrc LIKE '%TG_TABLE_NAME = ''daily_retailer_assignments'' AND NEW.created_by IS NULL%') THEN
    RAISE EXCEPTION 'public.set_default_audit_user is not as expected (already fixed, or changed since 23 December 2026). Nothing was changed.';
  END IF;
END
$check$;

CREATE OR REPLACE FUNCTION public.set_default_audit_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'daily_beat_plans' THEN
    IF NEW.assigned_by IS NULL THEN NEW.assigned_by := auth.uid(); END IF;
  ELSIF TG_TABLE_NAME = 'daily_retailer_assignments' THEN
    IF NEW.created_by IS NULL THEN NEW.created_by := auth.uid(); END IF;
  END IF;
  RETURN NEW;
END;
$function$;

COMMIT;
