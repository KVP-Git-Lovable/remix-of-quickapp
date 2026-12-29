-- Connection monitoring (20261215200000). Run by run_details_local.sh and run_local.sh, in a throwaway database only. All data is invented.
\set ON_ERROR_STOP on
SET client_min_messages = notice;

CREATE FUNCTION pg_temp.says(p_state text, p_reason text DEFAULT NULL, p_since int DEFAULT 0, p_ended text DEFAULT NULL, p_token text DEFAULT 'a') RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.tally_report_connection(repeat(p_token, 64), p_state, p_reason, p_since, p_ended, '0.6.0') $$;
CREATE FUNCTION pg_temp.polls(p_agent text DEFAULT 'a1') RETURNS void LANGUAGE sql AS $$
  UPDATE public.tally_agents SET last_heartbeat_at = now(), status = 'online' WHERE id = ('cccccccc-0000-0000-0000-0000000000' || p_agent)::uuid $$;
-- Time passes: everything that was written becomes older.
CREATE FUNCTION pg_temp.older(p interval) RETURNS void LANGUAGE sql AS $$
  UPDATE public.tally_agents SET last_heartbeat_at = last_heartbeat_at - p WHERE tenant_id::text LIKE 'cccccccc%';
  UPDATE public.tally_connection_status SET reason_since = reason_since - p, reported_at = reported_at - p, seen_at = seen_at - p, checked_at = checked_at - p, watching_since = watching_since - p;
  UPDATE public.tally_connection_incidents SET started_at = started_at - p, ended_at = ended_at - p; $$;
-- p_minutes pass with the check running every minute, and meanwhile the connector does what p_does says.
CREATE FUNCTION pg_temp.pass(p_minutes int, p_does text DEFAULT 'SELECT 1') RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  FOR i IN 1..p_minutes LOOP PERFORM pg_temp.older('1 minute'); EXECUTE p_does; PERFORM public.tally_check_connections(); END LOOP; END $$;
CREATE FUNCTION pg_temp.told() RETURNS text[] LANGUAGE sql AS $$ -- what the first person was told, in order, and forgets it
  WITH gone AS (DELETE FROM public.notifications WHERE type = 'tally_connection' AND user_id = '11111111-0000-0000-0000-000000000001' RETURNING ctid, title, message)
  SELECT COALESCE(array_agg(title || ': ' || message ORDER BY ctid), '{}') FROM gone $$;
CREATE FUNCTION pg_temp.open_reason() RETURNS text LANGUAGE sql AS $$
  SELECT reason FROM public.tally_connection_incidents WHERE ended_at IS NULL AND tenant_id = 'cccccccc-0000-0000-0000-000000000001' $$;
CREATE FUNCTION pg_temp.working() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  PERFORM pg_temp.polls(); PERFORM pg_temp.says('ok'); PERFORM public.tally_check_connections(); PERFORM pg_temp.told(); END $$;
CREATE FUNCTION pg_temp.is_told(p_expected text[]) RETURNS void LANGUAGE plpgsql AS $$ DECLARE v text[] := pg_temp.told(); BEGIN
  IF cardinality(v) <> cardinality(p_expected) THEN RAISE EXCEPTION 'expected % messages, got %', cardinality(p_expected), v; END IF;
  FOR i IN 1..cardinality(v) LOOP IF v[i] NOT LIKE p_expected[i] THEN RAISE EXCEPTION 'expected "%", got "%"', p_expected[i], v[i]; END IF; END LOOP; END $$;

DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.notifications) = 0 AND (SELECT count(*) FROM public.tally_connection_incidents) = 0;
  ASSERT (SELECT array_agg(jobname ORDER BY jobid) FROM cron.job) = ARRAY['somebody-elses-job', 'tally-connection-check'];
  -- Not chosen: nobody is told, the history is kept.
  PERFORM public.tally_check_connections();
  PERFORM pg_temp.pass(10);
  ASSERT pg_temp.open_reason() = 'connector_silent' AND (SELECT count(*) FROM public.notifications) = 0;
  PERFORM pg_temp.polls(); PERFORM public.tally_check_connections();
  ASSERT pg_temp.open_reason() IS NULL AND (SELECT count(*) FROM public.notifications) = 0;
  RAISE NOTICE 'PASS  1 applying the file tells nobody, and schedules one check beside the jobs that exist';
END $$;

INSERT INTO public.tally_alert_recipients (tenant_id, user_id) VALUES ('cccccccc-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001');

DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('tally_unreachable', 'Tally sync interrupted: TallyPrime is closed on the connector PC. Open TallyPrime there to resume.'),
    ('tally_not_answering', 'Tally sync interrupted: TallyPrime is open on the connector PC but not responding.%'),
    ('tally_error', 'Tally sync interrupted: TallyPrime returned an error%'),
    ('no_company', 'Tally sync paused: No company is open in TallyPrime. Open Acme_Traders on the connector PC to resume.'),
    ('several_companies', 'Tally sync paused: More than one company is open in TallyPrime. Keep only Acme_Traders open%'),
    ('wrong_company', 'Tally sync paused: A different company is open in TallyPrime. Open Acme_Traders%'),
    ('stopped', 'Tally sync stopped: The agent was stopped in the connector.%'),
    ('quickapp_error', 'Tally sync interrupted: QuickApp is not answering the connector properly.%')) v (reason, message) LOOP
    PERFORM pg_temp.working();
    PERFORM pg_temp.says('interrupted', r.reason, 60);
    PERFORM pg_temp.is_told(ARRAY[r.message]);
    PERFORM pg_temp.pass(11, format('SELECT pg_temp.says(''interrupted'', %L, 60)', r.reason));
    PERFORM pg_temp.is_told('{}');
    PERFORM pg_temp.polls(); PERFORM pg_temp.says('ok');
    PERFORM pg_temp.is_told(ARRAY['Tally sync restored: The connection is working again after 12 minutes.']);
    PERFORM pg_temp.pass(5, 'SELECT pg_temp.polls(), pg_temp.says(''ok'')');
    PERFORM pg_temp.is_told('{}');
  END LOOP;
  RAISE NOTICE 'PASS  2 every cause the connector reports: told once with what to do, and once when it is over';
END $$;

DO $$ DECLARE v public.notifications; BEGIN
  PERFORM pg_temp.working();
  PERFORM pg_temp.pass(1);
  PERFORM pg_temp.is_told('{}');
  PERFORM pg_temp.pass(2);
  ASSERT pg_temp.open_reason() = 'connector_silent';
  SELECT * INTO v FROM public.notifications WHERE type = 'tally_connection' ORDER BY ctid DESC LIMIT 1;
  ASSERT v.metadata->>'route' = '/admin/connectors' AND v.metadata->>'state' = 'interrupted' AND v.target_portal = 'field_sales_app' AND NOT v.is_read
    AND v.related_id = (SELECT id FROM public.tally_connection_incidents WHERE ended_at IS NULL);
  PERFORM pg_temp.is_told(ARRAY['Tally connector not responding: Last contact was at % The connector PC may be off, asleep or offline.']);
  PERFORM pg_temp.pass(600);
  PERFORM pg_temp.is_told('{}');
  PERFORM pg_temp.says('checking');
  ASSERT pg_temp.open_reason() = 'connector_silent', 'not over before it works';
  PERFORM pg_temp.polls(); PERFORM pg_temp.says('ok');
  PERFORM pg_temp.is_told(ARRAY['Tally sync restored: The connection is working again after 10 hours 3 minutes.']);
  RAISE NOTICE 'PASS  3 a connector that goes silent is noticed within three minutes, and told once';
END $$;

DO $$ BEGIN
  PERFORM pg_temp.working();
  PERFORM pg_temp.pass(5);
  PERFORM pg_temp.told();
  PERFORM pg_temp.polls(); PERFORM pg_temp.says('ok', NULL, 0, 'quickapp_unreachable');
  PERFORM pg_temp.is_told(ARRAY['Tally sync restored: The connection is working again after 5 minutes. The connector PC could not reach QuickApp.']);
  ASSERT (SELECT reason FROM public.tally_connection_incidents ORDER BY created_at DESC, started_at DESC LIMIT 1) = 'quickapp_unreachable';
  PERFORM pg_temp.says('ok', NULL, 0, 'quickapp_unreachable');
  PERFORM pg_temp.is_told('{}');
  RAISE NOTICE 'PASS  4 an internet outage on the connector PC gets its reason afterwards';
END $$;

DO $$ BEGIN
  PERFORM pg_temp.working();
  PERFORM pg_temp.says('closed', 'connector_closed');
  PERFORM pg_temp.pass(1); PERFORM pg_temp.polls(); PERFORM pg_temp.says('ok');
  PERFORM pg_temp.is_told('{}'); -- an update, or a restart of the PC
  PERFORM pg_temp.says('closed', 'connector_closed');
  PERFORM pg_temp.pass(4);
  PERFORM pg_temp.is_told(ARRAY['Tally sync stopped: The Tally connector was closed at %. Open it on the connector PC to resume.']);
  PERFORM pg_temp.working();
  PERFORM pg_temp.says('closed', 'connector_disconnected');
  PERFORM pg_temp.pass(4);
  PERFORM pg_temp.is_told(ARRAY['Tally connector disconnected: The connector PC was disconnected from QuickApp. Pair it again to resume.']);
  RAISE NOTICE 'PASS  5 closing or disconnecting the connector is told as such, reopening it at once is not';
END $$;

DO $$ BEGIN
  PERFORM pg_temp.working();
  PERFORM pg_temp.says('interrupted', 'tally_unreachable', 60);
  PERFORM pg_temp.told();
  PERFORM pg_temp.says('interrupted', 'no_company', 60);
  PERFORM pg_temp.is_told(ARRAY['Tally sync paused: No company is open%']);
  -- The PC goes to sleep and comes back with nothing changed: not news.
  PERFORM pg_temp.pass(10);
  ASSERT pg_temp.open_reason() = 'connector_silent';
  PERFORM pg_temp.says('interrupted', 'no_company', 60);
  PERFORM pg_temp.is_told('{}');
  ASSERT pg_temp.open_reason() = 'no_company';
  PERFORM pg_temp.says('interrupted', 'tally_unreachable', 60);
  PERFORM pg_temp.is_told(ARRAY['Tally sync interrupted: TallyPrime is closed%']);
  PERFORM pg_temp.polls(); PERFORM pg_temp.says('ok');
  PERFORM pg_temp.is_told(ARRAY['Tally sync restored: The connection is working again after 11 minutes.']);
  ASSERT (SELECT array_agg(c->>'reason') FROM (SELECT jsonb_array_elements(causes) c FROM (SELECT causes FROM public.tally_connection_incidents WHERE jsonb_array_length(causes) > 1) i) x)
    = ARRAY['tally_unreachable', 'no_company', 'connector_silent', 'no_company', 'tally_unreachable'];
  RAISE NOTICE 'PASS  6 a cause that changes: one interruption, only news is told, every cause is in the history';
END $$;

DO $$ BEGIN
  -- An older connector, or the other program: it polls and never reports.
  UPDATE public.tally_connection_status SET state = NULL, reason = NULL, reported_at = NULL;
  PERFORM pg_temp.working(); UPDATE public.tally_connection_status SET state = NULL, reported_at = NULL;
  PERFORM pg_temp.pass(4);
  PERFORM pg_temp.is_told('{}');
  PERFORM pg_temp.pass(3);
  PERFORM pg_temp.is_told(ARRAY['Tally connector not responding%']);
  PERFORM pg_temp.polls(); PERFORM public.tally_check_connections();
  PERFORM pg_temp.is_told(ARRAY['Tally sync restored%']);
  -- It polls every 5 minutes only.
  UPDATE public.tally_agents SET sync_config = jsonb_set(sync_config, '{sync_interval_seconds}', '300') WHERE agent_name = 'Accounts PC';
  PERFORM pg_temp.pass(10);
  PERFORM pg_temp.is_told('{}');
  UPDATE public.tally_agents SET sync_config = sync_config - 'sync_interval_seconds' WHERE agent_name = 'Accounts PC';
  -- What it reported before it was replaced by an older version no longer counts.
  PERFORM pg_temp.working(); PERFORM pg_temp.says('interrupted', 'stopped', 60); PERFORM pg_temp.told();
  PERFORM pg_temp.pass(6, 'SELECT pg_temp.polls()');
  PERFORM pg_temp.is_told(ARRAY['Tally sync restored%']);
  RAISE NOTICE 'PASS  7 a connector that does not report is judged by its polling';
END $$;

DO $$ BEGIN
  PERFORM pg_temp.working();
  -- The database was down for two hours: nobody could have been heard.
  PERFORM pg_temp.older('2 hours'); PERFORM public.tally_check_connections();
  PERFORM pg_temp.is_told('{}');
  PERFORM pg_temp.polls(); PERFORM pg_temp.says('ok'); PERFORM pg_temp.pass(1);
  PERFORM pg_temp.is_told('{}');
  PERFORM pg_temp.older('2 hours'); PERFORM public.tally_check_connections(); PERFORM pg_temp.pass(6);
  PERFORM pg_temp.is_told(ARRAY['Tally connector not responding%']);
  RAISE NOTICE 'PASS  8 a pause of the check itself is not taken for a silent connector';
END $$;

DO $$ BEGIN
  PERFORM pg_temp.working();
  INSERT INTO public.tally_agents (id, tenant_id, agent_name, token_hash, status, last_heartbeat_at)
  VALUES ('cccccccc-0000-0000-0000-0000000000b1', 'cccccccc-0000-0000-0000-000000000002', 'Other PC', repeat('b', 64), 'online', now());
  PERFORM pg_temp.says('interrupted', 'tally_unreachable', 60, NULL, 'b');
  PERFORM pg_temp.is_told('{}');
  ASSERT pg_temp.open_reason() IS NULL AND (SELECT count(*) FROM public.tally_connection_incidents WHERE ended_at IS NULL) = 1;
  DELETE FROM public.tally_agents WHERE agent_name = 'Other PC';
  PERFORM public.tally_check_connections();
  ASSERT (SELECT count(*) FROM public.tally_connection_incidents WHERE ended_at IS NULL) = 0, 'a removed connector leaves nothing open';
  RAISE NOTICE 'PASS  9 companies are apart, and removing a connector ends its interruption silently';
END $$;

DO $$ DECLARE v_hardened boolean := EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tally_agents' AND column_name = 'revoked_at'); BEGIN
  PERFORM pg_temp.working();
  IF v_hardened THEN
    UPDATE public.tally_agents SET revoked_at = now() WHERE agent_name = 'Accounts PC';
    ASSERT pg_temp.says('ok') IS NULL, 'a revoked connector is not believed';
    UPDATE public.tally_agents SET revoked_at = NULL WHERE agent_name = 'Accounts PC';
  ELSE
    -- Two connectors of one company, one of which works.
    INSERT INTO public.tally_agents (id, tenant_id, agent_name, token_hash, status, last_heartbeat_at)
    VALUES ('cccccccc-0000-0000-0000-0000000000c1', 'cccccccc-0000-0000-0000-000000000001', 'Second PC', repeat('c', 64), 'online', now());
    PERFORM pg_temp.pass(6, $q$SELECT pg_temp.polls(), pg_temp.says('ok'), pg_temp.says('interrupted', 'tally_unreachable', 60, NULL, 'c')$q$);
    PERFORM pg_temp.is_told('{}');
    DELETE FROM public.tally_agents WHERE agent_name = 'Second PC';
    -- A new pairing code stops the connector that is in use.
    PERFORM set_config('request.jwt.claim.sub', '11111111-0000-0000-0000-000000000001', true);
    PERFORM public.tally_generate_agent_pairing('cccccccc-0000-0000-0000-000000000001', 'Accounts PC', 9000, 'cccccccc-0000-0000-0000-0000000000a1');
    ASSERT pg_temp.says('ok') IS NULL;
    PERFORM pg_temp.pass(4);
    PERFORM pg_temp.is_told('{}'); -- someone is just pairing it
    PERFORM pg_temp.pass(2);
    PERFORM pg_temp.is_told(ARRAY['Tally connector disconnected: A new pairing code was created%']);
    UPDATE public.tally_agents SET token_hash = repeat('a', 64) WHERE agent_name = 'Accounts PC';
    PERFORM pg_temp.polls(); PERFORM pg_temp.says('ok');
    PERFORM pg_temp.is_told(ARRAY['Tally sync restored%']);
  END IF;
  RAISE NOTICE 'PASS 10 replaced and additional connectors (hardened database: %)', v_hardened;
END $$;

DO $$ DECLARE v_before int; r record; v_ok boolean; BEGIN
  PERFORM pg_temp.working();
  ASSERT public.tally_report_connection(repeat('d', 64), 'ok') IS NULL AND public.tally_report_connection('a', 'ok') IS NULL AND public.tally_report_connection(NULL, 'ok') IS NULL;
  FOR r IN SELECT * FROM (VALUES (NULL, NULL, NULL), ('ok', 'stopped', NULL), ('interrupted', NULL, NULL), ('interrupted', 'connector_silent', NULL), ('interrupted', 'x', NULL),
    ('closed', 'stopped', NULL), ('closed', NULL, NULL), ('other', NULL, NULL), ('checking', 'stopped', NULL), ('ok', NULL, 'stopped')) v (state, reason, ended) LOOP
    v_ok := false;
    BEGIN PERFORM pg_temp.says(r.state, r.reason, 0, r.ended); EXCEPTION WHEN invalid_parameter_value THEN v_ok := true; END;
    ASSERT v_ok, format('accepted %s', r);
  END LOOP;
  -- A nonsensical time is limited, and a notification that cannot be stored undoes nothing.
  ALTER TABLE public.notifications ADD CONSTRAINT broken CHECK (type <> 'tally_connection') NOT VALID;
  PERFORM pg_temp.says('interrupted', 'stopped', 2000000000);
  ASSERT pg_temp.open_reason() = 'stopped' AND (SELECT started_at FROM public.tally_connection_incidents WHERE ended_at IS NULL) >= now() - interval '31 days';
  PERFORM pg_temp.says('ok');
  ASSERT pg_temp.open_reason() IS NULL;
  ALTER TABLE public.notifications DROP CONSTRAINT broken;
  PERFORM pg_temp.says('interrupted', 'stopped', -5);
  PERFORM pg_temp.says('ok');
  PERFORM pg_temp.told();
  RAISE NOTICE 'PASS 11 only a known connector can report, and only what makes sense';
END $$;

-- Who may see and choose what.
CREATE FUNCTION pg_temp.as_user(p_n int, p_sql text) RETURNS text LANGUAGE plpgsql AS $$ DECLARE v text; BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-0000-0000-0000-00000000000' || p_n, true);
  EXECUTE 'SET LOCAL ROLE ' || CASE p_n WHEN 0 THEN 'anon' ELSE 'authenticated' END;
  BEGIN EXECUTE p_sql INTO v; EXCEPTION WHEN insufficient_privilege THEN v := 'denied'; END;
  RESET ROLE; RETURN v; END $$;
DO $$ DECLARE t text; v_add text := $q$INSERT INTO public.tally_alert_recipients (tenant_id, user_id) VALUES ('cccccccc-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002') RETURNING 'added'$q$; BEGIN
  FOREACH t IN ARRAY ARRAY['tally_connection_status', 'tally_connection_incidents', 'tally_alert_recipients'] LOOP
    ASSERT pg_temp.as_user(1, format('SELECT (count(*) > 0)::text FROM public.%I', t)) = 'true', t;
    ASSERT pg_temp.as_user(3, format('SELECT (count(*) > 0)::text FROM public.%I', t)) = 'false', t;
    ASSERT pg_temp.as_user(0, format('SELECT (count(*) > 0)::text FROM public.%I', t)) = 'denied', t;
  END LOOP;
  ASSERT pg_temp.as_user(1, $q$UPDATE public.tally_connection_incidents SET reason = 'stopped' RETURNING 'changed'$q$) = 'denied';
  ASSERT pg_temp.as_user(1, $q$DELETE FROM public.tally_connection_incidents RETURNING 'deleted'$q$) = 'denied';
  ASSERT pg_temp.as_user(1, $q$SELECT public.tally_report_connection(repeat('a', 64), 'ok')::text$q$) = 'denied';
  ASSERT pg_temp.as_user(1, $q$SELECT public.tally_check_connections()::text$q$) = 'denied';
  ASSERT pg_temp.as_user(1, $q$SELECT public.tally_evaluate_connection('cccccccc-0000-0000-0000-000000000001')::text$q$) = 'denied';
  ASSERT pg_temp.as_user(3, v_add) = 'denied';
  ASSERT pg_temp.as_user(1, v_add) = 'added';
  ASSERT (SELECT added_by FROM public.tally_alert_recipients WHERE user_id = '11111111-0000-0000-0000-000000000002') = '11111111-0000-0000-0000-000000000001';
  PERFORM pg_temp.says('interrupted', 'stopped', 60);
  ASSERT (SELECT count(*) FROM public.notifications WHERE type = 'tally_connection' AND title = 'Tally sync stopped') = 2, 'everyone who was chosen is told, nobody else';
  ASSERT pg_temp.as_user(1, $q$DELETE FROM public.tally_alert_recipients WHERE user_id = '11111111-0000-0000-0000-000000000002' RETURNING 'removed'$q$) = 'removed';
  PERFORM pg_temp.says('ok');
  ASSERT (SELECT count(*) FROM public.notifications WHERE title = 'Tally sync restored') = 1;
  RAISE NOTICE 'PASS 12 administrators see the history and choose who is told; nobody else sees or changes anything';
END $$;

DO $$ DECLARE r text; BEGIN
  ASSERT (SELECT array_agg(public.tally_duration_text(make_interval(mins => m)) ORDER BY n) FROM unnest(ARRAY[0, 1, 12, 60, 61, 125, 1440, 3060]) WITH ORDINALITY x (m, n))
    = ARRAY['less than a minute', '1 minute', '12 minutes', '1 hour', '1 hour 1 minute', '2 hours 5 minutes', '1 day', '2 days 3 hours'];
  FOREACH r IN ARRAY ARRAY['tally_unreachable', 'tally_not_answering', 'tally_error', 'no_company', 'several_companies', 'wrong_company', 'stopped', 'quickapp_error',
    'connector_silent', 'connector_closed', 'connector_disconnected', 'awaiting_pairing', 'quickapp_unreachable'] LOOP
    ASSERT (SELECT length(title) <= 40 AND length(message) <= 170 AND title || message !~ 'null' FROM public.tally_interruption_text(r, NULL, now() - interval '3 days')), r;
  END LOOP;
  ASSERT (SELECT message FROM public.tally_interruption_text('connector_silent', NULL, '2026-12-01 11:32:00+00')) LIKE 'Last contact was at 1 Dec, 5:02 PM.%';
  RAISE NOTICE 'PASS 13 the words: Indian time, a date when it is not today, and never too long';
END $$;

DO $$ BEGIN
  ASSERT (SELECT array_agg(tablename::text) FROM pg_publication_tables WHERE pubname = 'supabase_realtime') = ARRAY['notifications'], 'only notifications was added';
  ASSERT (SELECT rowfilter IS NULL FROM pg_publication_tables WHERE pubname = 'supabase_realtime');
  -- Marking as read and deleting must keep working on a published table.
  UPDATE public.notifications SET is_read = true WHERE type = 'tally_connection';
  ASSERT FOUND;
  DELETE FROM public.notifications WHERE type = 'tally_connection';
  ASSERT FOUND;
  RAISE NOTICE 'PASS 14 new notifications are published live, and can still be read and removed';
END $$;
