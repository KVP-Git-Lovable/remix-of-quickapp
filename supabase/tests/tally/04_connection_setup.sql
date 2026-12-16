-- What 20261215200000 needs around it: people, notifications and pg_cron. Throwaway database only.
CREATE TABLE auth.users (id uuid PRIMARY KEY);
INSERT INTO auth.users SELECT ('11111111-0000-0000-0000-00000000000' || n)::uuid FROM generate_series(1, 4) n;
INSERT INTO public.security_profiles (id, name, is_system) VALUES ('44444444-0000-0000-0000-000000000004', 'Sales', false), ('55555555-0000-0000-0000-000000000005', 'Second admin', true);
INSERT INTO public.user_profiles VALUES ('11111111-0000-0000-0000-000000000002', '55555555-0000-0000-0000-000000000005'), ('11111111-0000-0000-0000-000000000003', '44444444-0000-0000-0000-000000000004');
CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE, title text NOT NULL, message text NOT NULL, type text DEFAULT 'info',
  is_read boolean DEFAULT false, related_table text, related_id uuid, created_at timestamptz NOT NULL DEFAULT now(), retailer_id uuid, target_portal text, metadata jsonb NOT NULL DEFAULT '{}');
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text);
CREATE TABLE cron.job_run_details (jobid bigint, start_time timestamptz);
CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job (jobname, schedule, command) VALUES ($1, $2, $3) RETURNING jobid $$;
CREATE FUNCTION cron.unschedule(bigint) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobid = $1 RETURNING true $$;
INSERT INTO cron.job (jobname, schedule, command) VALUES ('somebody-elses-job', '0 2 * * *', 'SELECT 1');
INSERT INTO public.companies (id, name) VALUES ('cccccccc-0000-0000-0000-000000000001', 'Monitored'), ('cccccccc-0000-0000-0000-000000000002', 'Other');
-- A connector that polled just now, and one that has been gone for days: the situation when this file is applied.
INSERT INTO public.tally_agents (id, tenant_id, agent_name, company_name, token_hash, status, last_heartbeat_at)
VALUES ('cccccccc-0000-0000-0000-0000000000a1', 'cccccccc-0000-0000-0000-000000000001', 'Accounts PC', 'Acme_Traders', repeat('a', 64), 'online', now());
-- Supabase has this publication from the start; this is what 20261215220000 adds to.
CREATE PUBLICATION supabase_realtime;
