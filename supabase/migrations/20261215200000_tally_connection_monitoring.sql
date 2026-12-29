-- =====================================================================
-- QuickApp notices by itself when the Tally connection is interrupted.
--
-- The connector reports what it sees (TallyPrime closed, wrong company, ...)
-- through the Edge Function tally-agent-status. What it cannot report, because
-- its computer is off, asleep or offline, is found by a check that runs every
-- minute (pg_cron job tally-connection-check).
--
--   tally_connection_status     the last thing each connector reported
--   tally_connection_incidents  one row per interruption: cause, start, end
--   tally_alert_recipients      who is told. Empty: nobody is.
--
-- Additive: no existing table, function, policy, trigger or row is changed, and
-- applying it notifies nobody. The only existing table it writes to is
-- notifications: one new row per alert and chosen person.
-- Works with the classic cloud and after the security hardening migration.
--
-- Rules
--   * One connection per company: a connector that works, or else the one that
--     was seen last. One interruption at a time, however often its cause changes.
--   * An alert is an ordinary row in notifications, so the bell and the push
--     notification that already exist show it.
--   * A new cause is told, unless it is only that the computer went away while
--     the connection was down already. Coming back with the same cause as before
--     is not told again.
--   * A connector that does not report (an older version, or another program)
--     is judged by its polling alone.
--   * A gap in this check itself, such as a database restart, is not silence of
--     the connector.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.tally_connection_status (
  agent_id uuid PRIMARY KEY REFERENCES public.tally_agents(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  -- checking: running, but not sure yet (starting, or a problem that is younger than a minute). NULL: never reported.
  state text CHECK (state IN ('ok', 'interrupted', 'checking', 'closed')),
  reason text,
  reason_since timestamptz,
  connector_version text,
  reported_at timestamptz,
  -- The last sign of life: a report or a poll. A new pairing code clears tally_agents.last_heartbeat_at, this stays.
  seen_at timestamptz,
  checked_at timestamptz NOT NULL DEFAULT now(),
  watching_since timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tally_connection_status_tenant_idx ON public.tally_connection_status (tenant_id, seen_at DESC);

CREATE TABLE IF NOT EXISTS public.tally_connection_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  agent_id uuid REFERENCES public.tally_agents(id) ON DELETE SET NULL,
  agent_name text,
  company_name text,
  -- The current cause, or the last one once it is over.
  reason text NOT NULL CHECK (reason IN (
    'tally_unreachable', 'tally_not_answering', 'tally_error', 'no_company', 'several_companies', 'wrong_company', 'stopped', 'quickapp_error',
    'connector_silent', 'connector_closed', 'connector_disconnected', 'awaiting_pairing', 'quickapp_unreachable')),
  -- Every cause in order: [{"reason": ..., "at": ...}].
  causes jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS tally_connection_incidents_one_open_idx ON public.tally_connection_incidents (tenant_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS tally_connection_incidents_recent_idx ON public.tally_connection_incidents (tenant_id, started_at DESC);

CREATE TABLE IF NOT EXISTS public.tally_alert_recipients (
  tenant_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  added_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

ALTER TABLE public.tally_connection_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tally_connection_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tally_alert_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tally_connection_status, public.tally_connection_incidents, public.tally_alert_recipients FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.tally_connection_status, public.tally_connection_incidents, public.tally_alert_recipients TO authenticated;
GRANT INSERT (tenant_id, user_id), DELETE ON public.tally_alert_recipients TO authenticated;
GRANT ALL ON public.tally_connection_status, public.tally_connection_incidents, public.tally_alert_recipients TO service_role;

DROP POLICY IF EXISTS "System admins read the Tally connection status" ON public.tally_connection_status;
CREATE POLICY "System admins read the Tally connection status" ON public.tally_connection_status
  FOR SELECT TO authenticated USING (public.is_system_admin((SELECT auth.uid())));
DROP POLICY IF EXISTS "System admins read Tally connection incidents" ON public.tally_connection_incidents;
CREATE POLICY "System admins read Tally connection incidents" ON public.tally_connection_incidents
  FOR SELECT TO authenticated USING (public.is_system_admin((SELECT auth.uid())));
DROP POLICY IF EXISTS "System admins choose who gets Tally alerts" ON public.tally_alert_recipients;
CREATE POLICY "System admins choose who gets Tally alerts" ON public.tally_alert_recipients
  FOR ALL TO authenticated USING (public.is_system_admin((SELECT auth.uid()))) WITH CHECK (public.is_system_admin((SELECT auth.uid())));

-- ---------------------------------------------------------------------
-- The words. The connector has its own for the person sitting at it
-- (tally-agent/desktop/src/shared/alerts.ts); these are read elsewhere.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_duration_text(p_duration interval)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN m < 1 THEN 'less than a minute'
    WHEN m < 60 THEN m || CASE m WHEN 1 THEN ' minute' ELSE ' minutes' END
    WHEN m < 1440 THEN m / 60 || CASE m / 60 WHEN 1 THEN ' hour' ELSE ' hours' END
      || CASE m % 60 WHEN 0 THEN '' WHEN 1 THEN ' 1 minute' ELSE ' ' || m % 60 || ' minutes' END
    ELSE m / 1440 || CASE m / 1440 WHEN 1 THEN ' day' ELSE ' days' END
      || CASE m % 1440 / 60 WHEN 0 THEN '' WHEN 1 THEN ' 1 hour' ELSE ' ' || m % 1440 / 60 || ' hours' END
  END FROM (SELECT GREATEST(0, round(extract(epoch FROM p_duration) / 60))::int AS m) d;
$$;

CREATE OR REPLACE FUNCTION public.tally_interruption_text(p_reason text, p_company text, p_since timestamptz, OUT title text, OUT message text)
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_company text := COALESCE(NULLIF(btrim(p_company), ''), 'your company');
  v_local timestamp := p_since AT TIME ZONE 'Asia/Kolkata';
  v_since text := to_char(v_local, CASE WHEN v_local::date = (now() AT TIME ZONE 'Asia/Kolkata')::date THEN 'FMHH12:MI AM' ELSE 'FMDD Mon, FMHH12:MI AM' END);
BEGIN
  title := CASE
    WHEN p_reason IN ('no_company', 'several_companies', 'wrong_company') THEN 'Tally sync paused'
    WHEN p_reason IN ('stopped', 'connector_closed') THEN 'Tally sync stopped'
    WHEN p_reason = 'connector_silent' THEN 'Tally connector not responding'
    WHEN p_reason IN ('connector_disconnected', 'awaiting_pairing') THEN 'Tally connector disconnected'
    ELSE 'Tally sync interrupted' END;
  message := CASE p_reason
    WHEN 'tally_unreachable' THEN 'TallyPrime is closed on the connector PC. Open TallyPrime there to resume.'
    WHEN 'tally_not_answering' THEN 'TallyPrime is open on the connector PC but not responding. Close any message it is showing to resume.'
    WHEN 'tally_error' THEN 'TallyPrime returned an error on the connector PC. Restart TallyPrime there to resume.'
    WHEN 'no_company' THEN 'No company is open in TallyPrime. Open ' || v_company || ' on the connector PC to resume.'
    WHEN 'several_companies' THEN 'More than one company is open in TallyPrime. Keep only ' || v_company || ' open on the connector PC to resume.'
    WHEN 'wrong_company' THEN 'A different company is open in TallyPrime. Open ' || v_company || ' on the connector PC to resume.'
    WHEN 'stopped' THEN 'The agent was stopped in the connector. Start it on the connector PC to resume.'
    WHEN 'connector_closed' THEN 'The Tally connector was closed at ' || v_since || '. Open it on the connector PC to resume.'
    WHEN 'connector_disconnected' THEN 'The connector PC was disconnected from QuickApp. Pair it again to resume.'
    WHEN 'awaiting_pairing' THEN 'A new pairing code was created, but no computer has used it yet. Pair the connector to resume.'
    WHEN 'connector_silent' THEN 'Last contact was at ' || v_since || '. The connector PC may be off, asleep or offline.'
    WHEN 'quickapp_error' THEN 'QuickApp is not answering the connector properly. Sync resumes by itself when it does.'
    ELSE 'The connector PC could not reach QuickApp.' END;
END;
$$;

-- One notification per person. A failure here never undoes what was found out.
CREATE OR REPLACE FUNCTION public.tally_notify_connection(p_incident public.tally_connection_incidents, p_state text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_title text;
  v_message text;
BEGIN
  IF p_state = 'restored' THEN
    v_title := 'Tally sync restored';
    v_message := 'The connection is working again after ' || public.tally_duration_text(p_incident.ended_at - p_incident.started_at) || '.'
      || CASE p_incident.reason WHEN 'quickapp_unreachable' THEN ' The connector PC could not reach QuickApp.' ELSE '' END;
  ELSE
    SELECT t.title, t.message INTO v_title, v_message
    FROM public.tally_interruption_text(p_incident.reason, p_incident.company_name, p_incident.started_at) t;
  END IF;
  INSERT INTO public.notifications (user_id, type, title, message, related_table, related_id, target_portal, metadata)
  SELECT r.user_id, 'tally_connection', v_title, v_message, 'tally_connection_incidents', p_incident.id, 'field_sales_app',
    jsonb_build_object('route', '/admin/connectors', 'state', p_state, 'reason', p_incident.reason, 'incident_id', p_incident.id)
  FROM public.tally_alert_recipients r WHERE r.tenant_id = p_incident.tenant_id;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[tally] the connection alert was not sent: %', SQLERRM;
END;
$$;

-- ---------------------------------------------------------------------
-- What is the state of this company's Tally connection, and is that news?
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_evaluate_connection(p_tenant_id uuid, p_ended_reason text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_gone CONSTANT text[] := ARRAY['connector_silent', 'connector_closed', 'connector_disconnected', 'awaiting_pairing'];
  v_now_at CONSTANT timestamptz := now();
  v record;
  v_open public.tally_connection_incidents%ROWTYPE;
  v_reports boolean;
  v_wait interval;
  v_reason text;
  v_since timestamptz;
  v_told text;
BEGIN
  -- The check and a report can arrive at the same moment.
  PERFORM pg_advisory_xact_lock(hashtextextended('tally_connection:' || p_tenant_id::text, 0));

  INSERT INTO public.tally_connection_status AS s (agent_id, tenant_id, seen_at)
  SELECT a.id, a.tenant_id, a.last_heartbeat_at FROM public.tally_agents a
  WHERE a.tenant_id = p_tenant_id
    AND (a.last_heartbeat_at IS NOT NULL OR EXISTS (SELECT 1 FROM public.tally_connection_status o WHERE o.agent_id = a.id))
  ON CONFLICT (agent_id) DO UPDATE
  SET seen_at = GREATEST(s.seen_at, EXCLUDED.seen_at),
      watching_since = CASE WHEN s.checked_at < v_now_at - interval '5 minutes' THEN v_now_at ELSE s.watching_since END,
      checked_at = v_now_at;

  SELECT i.* INTO v_open FROM public.tally_connection_incidents i WHERE i.tenant_id = p_tenant_id AND i.ended_at IS NULL FOR UPDATE;

  SELECT s.*, a.status AS agent_status, a.last_heartbeat_at, a.agent_name, a.company_name,
    CASE WHEN a.sync_config->>'sync_interval_seconds' ~ '^\d{1,4}$' THEN (a.sync_config->>'sync_interval_seconds')::int ELSE 30 END AS interval_seconds
  INTO v
  FROM public.tally_connection_status s JOIN public.tally_agents a ON a.id = s.agent_id
  -- revoked_at exists only after the security hardening.
  WHERE s.tenant_id = p_tenant_id AND s.seen_at IS NOT NULL AND to_jsonb(a)->>'revoked_at' IS NULL
  ORDER BY (s.seen_at >= v_now_at - interval '2 minutes' AND COALESCE(s.state, 'ok') = 'ok') DESC, s.seen_at DESC LIMIT 1;

  IF NOT FOUND THEN
    -- The connector was removed on purpose: there is no connection to report on.
    UPDATE public.tally_connection_incidents SET ended_at = v_now_at WHERE id = v_open.id;
    RETURN;
  END IF;

  v_reports := v.reported_at IS NOT NULL AND v.reported_at >= COALESCE(v.last_heartbeat_at, '-infinity') - interval '3 minutes';
  v_wait := CASE
    WHEN v.agent_status = 'pending_pair' THEN interval '5 minutes'
    WHEN v_reports THEN interval '2 minutes'
    -- It may be busy with a long round of work, or poll only every few minutes.
    ELSE GREATEST(interval '5 minutes', make_interval(secs => 2 * v.interval_seconds + 60)) END;

  IF GREATEST(v.seen_at, v.watching_since) < v_now_at - v_wait THEN
    v_reason := CASE
      WHEN v.agent_status = 'pending_pair' THEN 'awaiting_pairing'
      WHEN v_reports AND v.state = 'closed' THEN v.reason
      ELSE 'connector_silent' END;
    v_since := v.seen_at;
  ELSIF v.agent_status = 'pending_pair' THEN
    RETURN;
  ELSIF v_reports AND v.state = 'interrupted' THEN
    v_reason := v.reason;
    v_since := v.reason_since;
  ELSIF v_reports AND v.state <> 'ok' THEN
    RETURN;
  END IF;

  IF v_reason IS NULL THEN
    IF v_open.id IS NULL THEN RETURN; END IF;
    -- The connector knows afterwards why it could not be heard.
    IF v_open.reason = 'connector_silent' AND p_ended_reason IS NOT NULL THEN
      v_open.reason := p_ended_reason;
    END IF;
    UPDATE public.tally_connection_incidents SET ended_at = v_now_at, reason = v_open.reason WHERE id = v_open.id RETURNING * INTO v_open;
    PERFORM public.tally_notify_connection(v_open, 'restored');
  ELSIF v_open.id IS NULL THEN
    INSERT INTO public.tally_connection_incidents (tenant_id, agent_id, agent_name, company_name, reason, causes, started_at)
    VALUES (p_tenant_id, v.agent_id, v.agent_name, v.company_name, v_reason, jsonb_build_array(jsonb_build_object('reason', v_reason, 'at', v_since)), v_since)
    RETURNING * INTO v_open;
    PERFORM public.tally_notify_connection(v_open, 'interrupted');
  ELSIF v_open.reason <> v_reason THEN
    SELECT c.value->>'reason' INTO v_told FROM jsonb_array_elements(v_open.causes) WITH ORDINALITY c (value, n)
    WHERE c.value->>'reason' <> ALL (c_gone) ORDER BY c.n DESC LIMIT 1;
    UPDATE public.tally_connection_incidents
    SET reason = v_reason, agent_id = v.agent_id, agent_name = v.agent_name, company_name = COALESCE(v.company_name, company_name),
        causes = CASE WHEN jsonb_array_length(causes) < 100 THEN causes || jsonb_build_object('reason', v_reason, 'at', v_now_at) ELSE causes END
    WHERE id = v_open.id RETURNING * INTO v_open;
    IF v_reason <> ALL (c_gone) AND v_reason IS DISTINCT FROM v_told THEN PERFORM public.tally_notify_connection(v_open, 'interrupted'); END IF;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- The connector reports. Called by the Edge Function tally-agent-status with
-- the hash of the connector's credential; NULL means that it is not accepted.
-- Times arrive as "seconds ago", so a wrong clock on the PC does not matter.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_report_connection(
  p_token_hash text, p_state text, p_reason text DEFAULT NULL, p_since_seconds integer DEFAULT 0,
  p_ended_reason text DEFAULT NULL, p_connector_version text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_agent public.tally_agents%ROWTYPE;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
  SELECT a.* INTO v_agent FROM public.tally_agents a WHERE a.token_hash = p_token_hash AND to_jsonb(a)->>'revoked_at' IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF p_state IS NULL OR NOT (CASE p_state
      WHEN 'ok' THEN p_reason IS NULL
      WHEN 'checking' THEN p_reason IS NULL
      WHEN 'interrupted' THEN COALESCE(p_reason, '') IN ('tally_unreachable', 'tally_not_answering', 'tally_error', 'no_company', 'several_companies', 'wrong_company', 'stopped', 'quickapp_error')
      WHEN 'closed' THEN COALESCE(p_reason, '') IN ('connector_closed', 'connector_disconnected')
      ELSE false END)
     OR COALESCE(p_ended_reason, 'quickapp_error') NOT IN ('quickapp_unreachable', 'quickapp_error') THEN
    RAISE EXCEPTION 'Unknown connection state' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.tally_connection_status AS s (agent_id, tenant_id, state, reason, reason_since, connector_version, reported_at, seen_at)
  VALUES (v_agent.id, v_agent.tenant_id, p_state, p_reason,
    CASE WHEN p_reason IS NOT NULL THEN now() - make_interval(secs => LEAST(GREATEST(COALESCE(p_since_seconds, 0), 0), 30 * 86400)) END,
    left(p_connector_version, 60), now(), now())
  ON CONFLICT (agent_id) DO UPDATE
  SET state = EXCLUDED.state, reason = EXCLUDED.reason, reason_since = EXCLUDED.reason_since,
      connector_version = EXCLUDED.connector_version, reported_at = now(), seen_at = now();
  PERFORM public.tally_evaluate_connection(v_agent.tenant_id, p_ended_reason);
  RETURN jsonb_build_object('agent_id', v_agent.id, 'tenant_id', v_agent.tenant_id);
END;
$$;

-- ---------------------------------------------------------------------
-- The check that runs every minute
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_check_connections()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant_id uuid;
BEGIN
  FOR v_tenant_id IN SELECT DISTINCT t FROM (
    SELECT a.tenant_id AS t FROM public.tally_agents a
    UNION ALL SELECT i.tenant_id FROM public.tally_connection_incidents i WHERE i.ended_at IS NULL) x
  LOOP
    BEGIN
      PERFORM public.tally_evaluate_connection(v_tenant_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[tally] the connection of % was not checked: %', v_tenant_id, SQLERRM;
    END;
  END LOOP;

  -- pg_cron keeps a line for every run: a week of them is enough.
  IF extract(minute FROM now()) = 0 AND to_regclass('cron.job_run_details') IS NOT NULL THEN
    BEGIN
      EXECUTE $q$DELETE FROM cron.job_run_details d USING cron.job j
        WHERE j.jobid = d.jobid AND j.jobname = 'tally-connection-check' AND d.start_time < now() - interval '7 days'$q$;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION
  public.tally_duration_text(interval), public.tally_interruption_text(text, text, timestamptz),
  public.tally_notify_connection(public.tally_connection_incidents, text), public.tally_evaluate_connection(uuid, text),
  public.tally_report_connection(text, text, text, integer, text, text), public.tally_check_connections()
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tally_report_connection(text, text, text, integer, text, text) TO service_role;

DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text, text, text)') IS NOT NULL THEN
    PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'tally-connection-check';
    PERFORM cron.schedule('tally-connection-check', '* * * * *', $cron$SELECT public.tally_check_connections();$cron$);
  END IF;
END;
$$;
