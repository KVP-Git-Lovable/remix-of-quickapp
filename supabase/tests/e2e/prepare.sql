-- =====================================================================
-- LOCAL BROWSER-TEST BACKEND ONLY. NEVER run against a hosted project.
--
-- Run by supabase/tests/e2e/start.sh on the local Supabase it started
-- (Docker, 127.0.0.1), before the live structure is loaded:
--   * scheduled jobs and outgoing web calls get stand-ins that only record
--     (the live structure schedules jobs and calls other systems);
--   * the empty public schema is removed, so the live structure can create it;
--   * pg_trgm is removed so the live structure can create it in public, as live.
-- =====================================================================
\set ON_ERROR_STOP on

DO $$ BEGIN
  -- A local Supabase has these schemas; a hosted database is never reached
  -- here because start.sh connects only to 127.0.0.1.
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN
    RAISE EXCEPTION 'Refusing to run: this is not a local Supabase database';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'public')
     AND EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'retailers') THEN
    RAISE EXCEPTION 'The local database already holds the QuickApp structure: start.sh resets it first';
  END IF;
END $$;

DROP EXTENSION IF EXISTS pg_cron CASCADE;
DROP EXTENSION IF EXISTS pg_net CASCADE;
DROP EXTENSION IF EXISTS pg_trgm CASCADE;
DROP SCHEMA IF EXISTS cron CASCADE;
DROP SCHEMA IF EXISTS net CASCADE;

CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, active boolean DEFAULT true);
CREATE TABLE cron.job_run_details (runid bigserial PRIMARY KEY, jobid bigint, status text, return_message text, start_time timestamptz, end_time timestamptz);
CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS
$$ INSERT INTO cron.job (jobname, schedule, command) VALUES (job_name, schedule, command)
   ON CONFLICT (jobname) DO UPDATE SET schedule = excluded.schedule, command = excluded.command RETURNING jobid $$;
CREATE FUNCTION cron.schedule(schedule text, command text) RETURNS bigint LANGUAGE sql AS
$$ INSERT INTO cron.job (schedule, command) VALUES (schedule, command) RETURNING jobid $$;
CREATE FUNCTION cron.unschedule(job_name text) RETURNS boolean LANGUAGE sql AS
$$ WITH d AS (DELETE FROM cron.job WHERE jobname = job_name RETURNING 1) SELECT exists(SELECT 1 FROM d) $$;
CREATE FUNCTION cron.unschedule(job_id bigint) RETURNS boolean LANGUAGE sql AS
$$ WITH d AS (DELETE FROM cron.job WHERE jobid = job_id RETURNING 1) SELECT exists(SELECT 1 FROM d) $$;

CREATE SCHEMA net;
CREATE TABLE net.calls (id bigserial PRIMARY KEY, url text, body jsonb, headers jsonb, at timestamptz DEFAULT now());
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
  headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE sql AS
$$ INSERT INTO net.calls (url, body, headers) VALUES (url, body, headers) RETURNING id $$;
GRANT USAGE ON SCHEMA cron, net TO postgres, anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA cron, net TO postgres, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA cron, net TO postgres, anon, authenticated, service_role;
GRANT INSERT, SELECT ON net.calls TO anon, authenticated;

DROP SCHEMA public CASCADE;
