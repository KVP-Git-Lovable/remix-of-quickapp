-- =====================================================================
-- A daily beat plan (the plan a manager assigns to a rep for a day) can be
-- stored. Its insert trigger, set_default_audit_user, is shared with
-- daily_retailer_assignments and names a column of each table in one
-- function; PostgreSQL refuses the insert when the table it fires on lacks
-- the other table's column.
-- Runs in a transaction that is rolled back. Throwaway database only.
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  rep uuid := gen_random_uuid();
  failures text[] := '{}';
BEGIN
  INSERT INTO auth.users (id, email) VALUES (rep, 'plan-rep@example.invalid');
  INSERT INTO public.profiles (id, username, full_name) VALUES (rep, 'qa-plan-rep', 'QA Plan Rep');
  INSERT INTO public.beats (beat_id, beat_name, created_by, owner_id, user_id) VALUES ('qa-plan-beat', 'QA Plan Beat', rep, rep, rep);

  BEGIN
    INSERT INTO public.daily_beat_plans (plan_date, beat_id, assigned_user_id, assigned_by, assignment_type)
      VALUES (current_date, 'qa-plan-beat', rep, rep, 'self');
    RAISE NOTICE 'ok: a daily beat plan is stored';
  EXCEPTION WHEN OTHERS THEN
    failures := failures || format('daily_beat_plans: the insert is refused (%s)', SQLERRM);
  END;

  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'Daily beat plan failed: %', array_to_string(failures, '; ');
  END IF;
END
$$;

ROLLBACK;
