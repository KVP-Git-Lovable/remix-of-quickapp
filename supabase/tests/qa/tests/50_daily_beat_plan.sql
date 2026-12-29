-- =====================================================================
-- A daily beat plan (the plan a manager assigns to a rep for a day) and a
-- daily retailer assignment can be stored, and each gets the signed-in user
-- as its author when none is given. Their insert trigger,
-- set_default_audit_user, is shared and names a column of each table;
-- PostgreSQL refuses the insert when the table it fires on lacks the other
-- table's column (fix: supabase/live-fixes/2026-12-23_audit_trigger_per_table.sql).
-- Runs in a transaction that is rolled back. Throwaway database only.
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  rep uuid := gen_random_uuid();
  shop uuid;
  author uuid;
  failures text[] := '{}';
BEGIN
  INSERT INTO auth.users (id, email) VALUES (rep, 'plan-rep@example.invalid');
  INSERT INTO public.profiles (id, username, full_name) VALUES (rep, 'qa-plan-rep', 'QA Plan Rep');
  INSERT INTO public.beats (beat_id, beat_name, created_by, owner_id, user_id) VALUES ('qa-plan-beat', 'QA Plan Beat', rep, rep, rep);

  BEGIN
    INSERT INTO public.daily_beat_plans (plan_date, beat_id, assigned_user_id, assigned_by, assignment_type)
      VALUES (current_date, 'qa-plan-beat', rep, rep, 'permanent');
    RAISE NOTICE 'ok: a daily beat plan is stored';
  EXCEPTION WHEN OTHERS THEN
    failures := failures || format('daily_beat_plans: the insert is refused (%s)', SQLERRM);
  END;

  INSERT INTO public.retailers (name, address, user_id, beat_id) VALUES ('QA Plan Shop', 'QA Street 1', rep, 'qa-plan-beat') RETURNING id INTO shop;
  BEGIN
    INSERT INTO public.daily_retailer_assignments (plan_date, retailer_id, beat_id, assigned_to, assignment_type, created_by)
      VALUES (current_date, shop, 'qa-plan-beat', rep, 'permanent', rep);
    RAISE NOTICE 'ok: a daily retailer assignment is stored';
  EXCEPTION WHEN OTHERS THEN
    failures := failures || format('daily_retailer_assignments: the insert is refused (%s)', SQLERRM);
  END;

  -- Without an author, the trigger fills in the signed-in user.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', rep, 'role', 'authenticated')::text, true);
  BEGIN
    INSERT INTO public.daily_beat_plans (plan_date, beat_id, assigned_user_id, assignment_type)
      VALUES (current_date + 1, 'qa-plan-beat', rep, 'permanent') RETURNING assigned_by INTO author;
    IF author IS DISTINCT FROM rep THEN
      failures := failures || format('daily_beat_plans: the author was not filled in (%s)', coalesce(author::text, 'empty'));
    END IF;
    INSERT INTO public.daily_retailer_assignments (plan_date, retailer_id, beat_id, assigned_to, assignment_type)
      VALUES (current_date + 1, shop, 'qa-plan-beat', rep, 'permanent') RETURNING created_by INTO author;
    IF author IS DISTINCT FROM rep THEN
      failures := failures || format('daily_retailer_assignments: the author was not filled in (%s)', coalesce(author::text, 'empty'));
    END IF;
    RAISE NOTICE 'ok: the signed-in user is filled in as the author';
  EXCEPTION WHEN OTHERS THEN
    failures := failures || format('author fill-in: the insert is refused (%s)', SQLERRM);
  END;

  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'Daily beat plan failed: %', array_to_string(failures, '; ');
  END IF;
END
$$;

ROLLBACK;
