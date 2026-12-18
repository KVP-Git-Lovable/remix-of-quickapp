-- Staging sync, part 2b: functions, file 2 of 4
-- Generated from a structure comparison of the Remix of QuickApp database and the staging database (17 December 2026).
-- Adds what staging has and replaces changed functions and rules. No table, column with data, or record is removed. Safe to run again.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL check_function_bodies = off;
SET LOCAL search_path = public, extensions;
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('public.tally_agents') IS NULL OR to_regclass('public.retailers') IS NULL THEN
    RAISE EXCEPTION 'This update belongs to the Remix of QuickApp database (the one with the Tally connector). Nothing was changed.';
  END IF;
  IF to_regprocedure('public.track_sync_deletion()') IS NULL THEN
    RAISE EXCEPTION 'Run the earlier parts of the staging sync first. Nothing was changed.';
  END IF;
END $$;


-- ----------------------------------------------------------------------
-- Functions sync_pull_chunk to gam_decide_redemption
-- ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_pull_chunk(p_table text, p_since timestamp with time zone DEFAULT '1970-01-01 00:00:00+00'::timestamp with time zone, p_after_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 500)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  allow text[] := ARRAY['products','product_variants','product_uom_mapping','uom_master',
                        'product_schemes','product_categories','tax_masters','tax_components',
                        'retailers','beats'];
  v_rows jsonb;
  v_sql  text;
  v_lim  int := LEAST(GREATEST(COALESCE(p_limit,500),1),2000);
BEGIN
  IF NOT (p_table = ANY(allow)) THEN
    RAISE EXCEPTION 'sync_pull_chunk: table % not allowed', p_table;
  END IF;
  v_sql := format($f$
    SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.updated_at, t.id), '[]'::jsonb)
    FROM (
      SELECT * FROM public.%I
      WHERE updated_at > $1
        AND ( $2 IS NULL OR updated_at > $2 OR (updated_at = $2 AND id > $3) )
      ORDER BY updated_at, id
      LIMIT %s
    ) t
  $f$, p_table, v_lim);
  EXECUTE v_sql INTO v_rows USING p_since, p_after_updated_at, p_after_id;
  RETURN jsonb_build_object(
    'table', p_table,
    'rows', v_rows,
    'count', jsonb_array_length(v_rows),
    'has_more', jsonb_array_length(v_rows) >= v_lim,
    'server_time', now()
  );
END; $function$;
CREATE OR REPLACE FUNCTION public.beats_autofill_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_name text;
BEGIN
  IF NEW.owner_id IS NULL AND NEW.created_by IS NOT NULL THEN NEW.owner_id := NEW.created_by; END IF;
  IF NEW.user_id  IS NULL AND NEW.created_by IS NOT NULL THEN NEW.user_id  := NEW.created_by; END IF;
  IF COALESCE(NEW.owner_name,'') = '' AND NEW.owner_id IS NOT NULL THEN
    SELECT full_name INTO v_name FROM public.profiles WHERE id = NEW.owner_id;
    NEW.owner_name := v_name;
  END IF;
  RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.tg_help_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $function$;
CREATE OR REPLACE FUNCTION public.match_help_article(p_question text, p_language text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, module text, title text, steps text[], language text, score double precision)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE q text := coalesce(lower(trim(p_question)), '');
BEGIN
  IF q = '' THEN RETURN; END IF;
  RETURN QUERY
  SELECT a.id, a.module, a.title, a.steps, a.language,
    (
      (SELECT count(*)::double precision FROM unnest(a.keywords) k WHERE q ILIKE '%' || lower(k) || '%') * 3.0
      + coalesce(ts_rank(
          to_tsvector('simple', a.title || ' ' || coalesce(a.content, '') || ' ' || array_to_string(a.keywords, ' ')),
          websearch_to_tsquery('simple', q)
        ), 0)::double precision * 4.0
      + similarity(lower(a.title), q)::double precision * 2.0
      + CASE WHEN p_language IS NOT NULL AND a.language = p_language THEN 1.0 ELSE 0 END
      + (a.priority::double precision * 0.1)
    ) AS score
  FROM public.quickapp_help_articles a
  WHERE a.is_active = true
  ORDER BY score DESC
  LIMIT 5;
END; $function$;
CREATE OR REPLACE FUNCTION public.tg_order_supersede_on_replace()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old_inv uuid;
  v_new_inv uuid;
BEGIN
  IF NEW.replaced_by_order_id IS NOT NULL
     AND (OLD.replaced_by_order_id IS DISTINCT FROM NEW.replaced_by_order_id) THEN

    -- 1) the superseded order stops being active (only if not already terminal)
    IF NEW.status IN ('confirmed','pending') THEN
      NEW.status := 'replaced';
    END IF;

    -- 2) supersede its invoice and cross-link to the replacement's invoice
    SELECT id INTO v_old_inv FROM public.invoices
      WHERE order_id = NEW.id ORDER BY created_at DESC LIMIT 1;
    SELECT id INTO v_new_inv FROM public.invoices
      WHERE order_id = NEW.replaced_by_order_id ORDER BY created_at DESC LIMIT 1;

    IF v_old_inv IS NOT NULL THEN
      UPDATE public.invoices
        SET status='superseded', superseded_by_invoice_id = v_new_inv, updated_at = now()
        WHERE id = v_old_inv AND status <> 'superseded';
    END IF;

    IF v_new_inv IS NOT NULL AND v_old_inv IS NOT NULL THEN
      UPDATE public.invoices
        SET revises_invoice_id = v_old_inv, updated_at = now()
        WHERE id = v_new_inv AND revises_invoice_id IS DISTINCT FROM v_old_inv;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.orders_autoattribute_influencer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_inf uuid; v_cnt int;
BEGIN
  IF NEW.influencer_id IS NULL AND NEW.retailer_id IS NOT NULL THEN
    SELECT count(*) INTO v_cnt
    FROM public.influencer_retailer_map
    WHERE retailer_id = NEW.retailer_id AND active;
    IF v_cnt = 1 THEN
      SELECT influencer_id INTO v_inf
      FROM public.influencer_retailer_map
      WHERE retailer_id = NEW.retailer_id AND active
      LIMIT 1;
      NEW.influencer_id := v_inf;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.influencer_rollup_recalc()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  IF TG_OP IN ('INSERT','UPDATE') AND NEW.influencer_id IS NOT NULL THEN
    v_ids := array_append(v_ids, NEW.influencer_id);
  END IF;
  IF TG_OP IN ('UPDATE','DELETE') AND OLD.influencer_id IS NOT NULL THEN
    v_ids := array_append(v_ids, OLD.influencer_id);
  END IF;
  IF array_length(v_ids,1) IS NULL THEN RETURN NULL; END IF;

  UPDATE public.influencers i
  SET influenced_orders_count = COALESCE(agg.cnt,0),
      influenced_orders_value = COALESCE(agg.val,0)
  FROM (
    SELECT influencer_id, count(*)::int AS cnt, sum(COALESCE(total_amount,0))::numeric AS val
    FROM public.orders
    WHERE influencer_id = ANY(v_ids)
    GROUP BY influencer_id
  ) agg
  WHERE i.id = agg.influencer_id;

  UPDATE public.influencers SET influenced_orders_count = 0, influenced_orders_value = 0
  WHERE id = ANY(v_ids)
    AND NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.influencer_id = influencers.id);

  RETURN NULL;
END; $function$;
CREATE OR REPLACE FUNCTION public.emv_touch_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $function$;
CREATE OR REPLACE FUNCTION public.get_attendance_report(p_layout text, p_rows text, p_columns text, p_values text[], p_filters jsonb)
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_default_from DATE := CASE WHEN p_layout = 'tabular' THEN CURRENT_DATE - 14 ELSE CURRENT_DATE - 30 END;
  v_date_from DATE := COALESCE((p_filters->>'date_from')::DATE, v_default_from);
  v_date_to   DATE := COALESCE((p_filters->>'date_to')::DATE,   CURRENT_DATE);
  v_scope_user UUID := NULLIF(p_filters->>'scope_user_id','')::UUID;
  v_user_ids UUID[];
  v_rec JSONB;
  v_measure TEXT := COALESCE(p_values[1], 'present');
  v_row_key TEXT := COALESCE(NULLIF(p_rows,''), 'team_member');
  v_col_key TEXT := COALESCE(NULLIF(p_columns,''), 'date');
  v_sort_key TEXT := NULLIF(p_filters->>'sort_key','');
  v_sort_dir TEXT := lower(COALESCE(p_filters->>'sort_dir','desc'));
BEGIN
  IF v_scope_user IS NOT NULL THEN
    BEGIN
      SELECT ARRAY(SELECT s.subordinate_user_id FROM public.get_all_subordinates(v_scope_user) s) || v_scope_user
        INTO v_user_ids;
    EXCEPTION WHEN OTHERS THEN
      v_user_ids := ARRAY[v_scope_user];
    END;
  END IF;

  v_user_ids := public.report_apply_audience(v_user_ids, p_filters);

  IF p_layout = 'tabular' THEN
    -- Built from a roster crossed with the days in range, not from the
    -- attendance table alone. Reading attendance only meant a person with no
    -- row simply vanished, so an absence was indistinguishable from someone
    -- who was never on the report. Everyone selected now appears every day,
    -- marked present, on leave, or absent.
    FOR v_rec IN
      WITH days AS (SELECT generate_series(v_date_from, v_date_to, '1 day')::date AS d),
      roster AS (
        SELECT pr.id AS user_id, COALESCE(pr.full_name, pr.username, 'Unknown') AS team_member
        FROM public.profiles pr
        WHERE COALESCE(pr.is_active, true) = true
          AND COALESCE(pr.user_status::text, 'active') <> 'inactive'
          AND (v_user_ids IS NULL OR pr.id = ANY(v_user_ids))
      ),
      beat_aov AS (
        SELECT o.beat_id, round(avg(o.total_amount), 2) AS aov
        FROM public.orders o
        WHERE o.beat_id IS NOT NULL
          AND o.cancelled_at IS NULL
          AND o.status NOT IN ('cancelled','replaced')
          AND o.order_date <= v_date_to
        GROUP BY o.beat_id
      )
      SELECT to_jsonb(t) FROM (
        SELECT
          d.d AS date,
          r.team_member,
          CASE
            WHEN a.status IS NOT NULL THEN a.status
            WHEN lv.is_half_day THEN 'half_day_leave'
            WHEN lv.user_id IS NOT NULL THEN 'leave'
            ELSE 'absent'
          END AS status,
          (
            SELECT bp.beat_name FROM public.beat_plans bp
            WHERE bp.user_id = r.user_id AND bp.plan_date = d.d LIMIT 1
          ) AS beat,
          a.check_in_time, a.check_out_time,
          public.attendance_hours(a.total_hours, a.check_in_time, a.check_out_time) AS total_hours,
          (
            SELECT count(DISTINCT rt2.id)
            FROM public.beat_plans bp2
            JOIN public.retailers rt2 ON rt2.beat_id = bp2.beat_id
            WHERE bp2.user_id = r.user_id AND bp2.plan_date = d.d
              AND COALESCE(rt2.status,'active') <> 'inactive'
          )::int AS planned_visits,
          (
            SELECT round(avg(c)::numeric, 1) FROM (
              SELECT bp3.plan_date, count(DISTINCT rt3.id) AS c
              FROM public.beat_plans bp3
              JOIN public.retailers rt3 ON rt3.beat_id = bp3.beat_id
              WHERE bp3.user_id = r.user_id
                AND bp3.plan_date >= d.d - 30
                AND bp3.plan_date <  d.d
                AND COALESCE(rt3.status,'active') <> 'inactive'
              GROUP BY bp3.plan_date
            ) prev
          ) AS planned_visit_avg,
          ba.aov AS beat_avg_order_value
        FROM days d
        CROSS JOIN roster r
        LEFT JOIN public.attendance a
               ON a.user_id = r.user_id AND a.date = d.d
        LEFT JOIN LATERAL (
          SELECT la.user_id, la.is_half_day
          FROM public.leave_applications la
          WHERE la.user_id = r.user_id
            AND lower(la.status) = 'approved'
            AND d.d BETWEEN la.start_date AND la.end_date
          LIMIT 1
        ) lv ON true
        LEFT JOIN LATERAL (
          SELECT bp.beat_id FROM public.beat_plans bp
          WHERE bp.user_id = r.user_id AND bp.plan_date = d.d LIMIT 1
        ) pb ON true
        LEFT JOIN beat_aov ba ON ba.beat_id = pb.beat_id
        LIMIT 5000
      ) t
      ORDER BY
        -- Each line is NULL unless it is the chosen key, so only one of them
        -- ever decides anything; the pair at the end keeps the old order as the
        -- tiebreaker and as the behaviour when nothing is chosen.
        (CASE WHEN v_sort_key = 'status' THEN
           CASE t.status WHEN 'absent' THEN 1 WHEN 'leave' THEN 2
                         WHEN 'half_day_leave' THEN 3 WHEN 'present' THEN 4 ELSE 5 END
         END) * (CASE WHEN v_sort_dir = 'desc' THEN -1 ELSE 1 END) NULLS LAST,
        (CASE WHEN v_sort_key = 'total_hours' THEN t.total_hours END)
          * (CASE WHEN v_sort_dir = 'desc' THEN -1 ELSE 1 END) NULLS LAST,
        (CASE WHEN v_sort_key = 'planned_visits' THEN t.planned_visits END)
          * (CASE WHEN v_sort_dir = 'desc' THEN -1 ELSE 1 END) NULLS LAST,
        (CASE WHEN v_sort_key = 'beat_avg_order_value' THEN t.beat_avg_order_value END)
          * (CASE WHEN v_sort_dir = 'desc' THEN -1 ELSE 1 END) NULLS LAST,
        (CASE WHEN v_sort_key = 'team_member' AND v_sort_dir <> 'desc' THEN t.team_member END) ASC NULLS LAST,
        (CASE WHEN v_sort_key = 'team_member' AND v_sort_dir =  'desc' THEN t.team_member END) DESC NULLS LAST,
        (CASE WHEN v_sort_key = 'beat' AND v_sort_dir <> 'desc' THEN t.beat END) ASC NULLS LAST,
        (CASE WHEN v_sort_key = 'beat' AND v_sort_dir =  'desc' THEN t.beat END) DESC NULLS LAST,
        t.date DESC, t.team_member ASC
    LOOP RETURN NEXT v_rec; END LOOP;

  ELSIF p_layout = 'grouped' THEN
    FOR v_rec IN
      WITH days AS (SELECT generate_series(v_date_from, v_date_to, '1 day')::date AS d),
      roster AS (
        SELECT id AS user_id, COALESCE(full_name, username, 'Unknown') AS team_member
        FROM public.profiles
        WHERE COALESCE(is_active, true) = true
          AND COALESCE(user_status::text, 'active') <> 'inactive'
          AND (v_user_ids IS NULL OR id = ANY(v_user_ids))
      ),
      base AS (
        SELECT d.d AS date, r.user_id, r.team_member,
               CASE
                 WHEN a.status IS NOT NULL THEN a.status
                 WHEN lv.is_half_day THEN 'half_day_leave'
                 WHEN lv.user_id IS NOT NULL THEN 'leave'
                 ELSE 'absent'
               END AS status,
               public.attendance_hours(a.total_hours, a.check_in_time, a.check_out_time) AS total_hours,
          (
            SELECT count(DISTINCT rt2.id)
            FROM public.beat_plans bp2
            JOIN public.retailers rt2 ON rt2.beat_id = bp2.beat_id
            WHERE bp2.user_id = r.user_id AND bp2.plan_date = d.d
              AND COALESCE(rt2.status,'active') <> 'inactive'
          )::int AS planned_visits,
          (
            SELECT round(avg(c)::numeric, 1) FROM (
              SELECT bp3.plan_date, count(DISTINCT rt3.id) AS c
              FROM public.beat_plans bp3
              JOIN public.retailers rt3 ON rt3.beat_id = bp3.beat_id
              WHERE bp3.user_id = r.user_id
                AND bp3.plan_date >= d.d - 30
                AND bp3.plan_date <  d.d
                AND COALESCE(rt3.status,'active') <> 'inactive'
              GROUP BY bp3.plan_date
            ) prev
          ) AS planned_visit_avg,
          ba.aov AS beat_avg_order_value
        FROM days d CROSS JOIN roster r
        LEFT JOIN public.attendance a ON a.user_id=r.user_id AND a.date=d.d
        LEFT JOIN LATERAL (
          SELECT la.user_id, la.is_half_day FROM public.leave_applications la
          WHERE la.user_id = r.user_id AND lower(la.status) = 'approved'
            AND d.d BETWEEN la.start_date AND la.end_date LIMIT 1
        ) lv ON true
      )
      SELECT to_jsonb(t) FROM (
        SELECT
          CASE v_row_key
            WHEN 'date' THEN date::text
            WHEN 'status' THEN status
            ELSE team_member
          END AS grp,
          COALESCE(SUM(total_hours),0)::numeric(10,2) AS total_hours,
          COUNT(*) FILTER (WHERE status='present') AS present,
          COUNT(*) FILTER (WHERE status='absent')  AS absent,
          COUNT(*) FILTER (WHERE status='half_day_leave') AS half_day,
          COUNT(*) FILTER (WHERE status='leave') AS on_leave
        FROM base
        GROUP BY 1 ORDER BY 1 ASC LIMIT 2000
      ) t
    LOOP RETURN NEXT v_rec; END LOOP;

  ELSIF p_layout = 'matrix' THEN
    FOR v_rec IN
      WITH days AS (SELECT generate_series(v_date_from, v_date_to, '1 day')::date AS d),
      roster AS (
        SELECT id AS user_id, COALESCE(full_name, username, 'Unknown') AS team_member
        FROM public.profiles
        WHERE COALESCE(is_active, true) = true
          AND COALESCE(user_status::text, 'active') <> 'inactive'
          AND (v_user_ids IS NULL OR id = ANY(v_user_ids))
      ),
      base AS (
        SELECT d.d AS date, r.user_id, r.team_member,
          CASE
            WHEN a.status IS NOT NULL THEN a.status
            WHEN lv.is_half_day THEN 'half_day_leave'
            WHEN lv.user_id IS NOT NULL THEN 'leave'
            ELSE 'absent'
          END AS status,
          public.attendance_hours(a.total_hours, a.check_in_time, a.check_out_time) AS total_hours,
          (SELECT bp.beat_name FROM public.beat_plans bp
             WHERE bp.user_id = r.user_id AND bp.plan_date = d.d LIMIT 1) AS beat_raw,
          a.check_in_time, a.check_out_time
        FROM days d CROSS JOIN roster r
        LEFT JOIN public.attendance a ON a.user_id = r.user_id AND a.date = d.d
        LEFT JOIN LATERAL (
          SELECT la.user_id, la.is_half_day FROM public.leave_applications la
          WHERE la.user_id = r.user_id AND lower(la.status) = 'approved'
            AND d.d BETWEEN la.start_date AND la.end_date LIMIT 1
        ) lv ON true
      ),
      enriched AS (
        SELECT
          CASE v_row_key
            WHEN 'date' THEN date::text
            WHEN 'status' THEN status
            WHEN 'beat' THEN COALESCE(beat_raw, 'No beat')
            WHEN 'check_in_time' THEN COALESCE(check_in_time::text, '—')
            WHEN 'check_out_time' THEN COALESCE(check_out_time::text, '—')
            ELSE team_member
          END AS row_val,
          CASE v_col_key
            WHEN 'date' THEN date::text
            WHEN 'status' THEN status
            WHEN 'beat' THEN COALESCE(beat_raw, 'No beat')
            WHEN 'check_in_time' THEN COALESCE(check_in_time::text, '—')
            WHEN 'check_out_time' THEN COALESCE(check_out_time::text, '—')
            ELSE team_member
          END AS col_val,
          status, total_hours
        FROM base
      ),
      agg AS (
        SELECT row_val, col_val,
          CASE v_measure
            WHEN 'total_hours' THEN COALESCE(AVG(total_hours), 0)::numeric(10,2)
            WHEN 'absent'      THEN COUNT(*) FILTER (WHERE status='absent')::numeric
            WHEN 'half_day'    THEN COUNT(*) FILTER (WHERE status='half_day_leave')::numeric
            WHEN 'on_leave'    THEN COUNT(*) FILTER (WHERE status='leave')::numeric
            ELSE               COUNT(*) FILTER (WHERE status='present')::numeric
          END AS val
        FROM enriched
        GROUP BY row_val, col_val
      )
      SELECT jsonb_build_object(v_row_key, row_val, v_col_key, col_val, v_measure, val)
      FROM agg WHERE val IS NOT NULL
      ORDER BY row_val, col_val LIMIT 5000
    LOOP RETURN NEXT v_rec; END LOOP;
  END IF;

  RETURN;
END;
$function$;
CREATE OR REPLACE FUNCTION public.create_report_subscription(p_definition jsonb, p_subscription jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_def_id UUID;
  v_sub_id UUID;
  v_uid UUID := auth.uid();
BEGIN
  IF NOT public.is_admin_or_manager() THEN
    RAISE EXCEPTION 'Only admins/managers can create report subscriptions';
  END IF;

  INSERT INTO public.report_definitions (name, dataset_key, layout, config, created_by)
  VALUES (
    p_definition->>'name',
    p_definition->>'dataset_key',
    p_definition->>'layout',
    COALESCE(p_definition->'config', '{}'::jsonb),
    v_uid
  ) RETURNING id INTO v_def_id;

  INSERT INTO public.report_subscriptions (
    name, report_definition_id, cadence, fire_day, fire_time, timezone,
    recipient_user_ids, attachment_format, push_to_phone, scope, status, created_by,
    recipient_mode
  )
  VALUES (
    p_subscription->>'name',
    v_def_id,
    p_subscription->>'cadence',
    p_subscription->>'fire_day',
    COALESCE((p_subscription->>'fire_time')::time, '08:00'::time),
    COALESCE(p_subscription->>'timezone', 'Asia/Kolkata'),
    COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(p_subscription->'recipient_user_ids'))::uuid[],
      '{}'::uuid[]
    ),
    COALESCE(p_subscription->>'attachment_format', 'excel'),
    COALESCE((p_subscription->>'push_to_phone')::boolean, true),
    COALESCE(p_subscription->>'scope', 'shared'),
    COALESCE(p_subscription->>'status', 'active'),
    v_uid,
    COALESCE(p_subscription->>'recipient_mode', 'named_users')
  ) RETURNING id INTO v_sub_id;

  RETURN v_sub_id;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_visits_report(p_layout text, p_rows text, p_columns text, p_values text[], p_filters jsonb)
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_date_from DATE := COALESCE((p_filters->>'date_from')::DATE, CURRENT_DATE - 30);
  v_date_to   DATE := COALESCE((p_filters->>'date_to')::DATE,   CURRENT_DATE);
  v_scope_user UUID := NULLIF(p_filters->>'scope_user_id','')::UUID;
  v_user_ids UUID[];
  v_rec JSONB;
BEGIN
  IF v_scope_user IS NOT NULL THEN
    BEGIN
      SELECT ARRAY(SELECT s.subordinate_user_id FROM public.get_all_subordinates(v_scope_user) s) || v_scope_user
        INTO v_user_ids;
    EXCEPTION WHEN OTHERS THEN
      v_user_ids := ARRAY[v_scope_user];
    END;
  END IF;

  -- Report audience: narrow to the selected users and/or drop inactive ones.
  -- Only ever narrows -- the hierarchy scope above is a hard ceiling, so a
  -- report author cannot widen what a recipient sees. Evaluated on every run,
  -- so someone deactivated since the subscription was created drops out here.
  v_user_ids := public.report_apply_audience(v_user_ids, p_filters);


  IF p_layout = 'tabular' THEN
    FOR v_rec IN
      SELECT to_jsonb(t) FROM (
        SELECT
          v.planned_date AS visit_date,
          COALESCE(p.full_name, p.username, 'Unknown') AS team_member,
          b.beat_name AS beat,
          r.name AS retailer,
          v.status,
          v.check_in_time,
          v.check_out_time,
          1 AS visit_count,
          CASE WHEN v.status = 'productive' OR EXISTS (
            SELECT 1 FROM public.orders o
             WHERE o.visit_id = v.id AND o.status <> 'cancelled'
          ) THEN 1 ELSE 0 END AS productive_visits
        FROM public.visits v
        LEFT JOIN public.profiles p ON p.id = v.user_id
        LEFT JOIN public.retailers r ON r.id = v.retailer_id
        LEFT JOIN public.beats b ON b.beat_id = r.beat_id
        WHERE v.planned_date BETWEEN v_date_from AND v_date_to
          AND (v_user_ids IS NULL OR v.user_id = ANY(v_user_ids))
        ORDER BY v.planned_date ASC, v.check_in_time ASC NULLS LAST
        LIMIT 5000
      ) t
    LOOP RETURN NEXT v_rec; END LOOP;
  ELSE
    FOR v_rec IN
      SELECT to_jsonb(t) FROM (
        SELECT
          CASE p_rows
            WHEN 'beat' THEN b.beat_name
            WHEN 'retailer' THEN r.name
            WHEN 'visit_date' THEN v.planned_date::text
            WHEN 'status' THEN v.status
            ELSE COALESCE(p.full_name, p.username, 'Unknown')
          END AS grp,
          COUNT(*) AS visit_count,
          COUNT(*) FILTER (
            WHERE v.status='productive' OR EXISTS (
              SELECT 1 FROM public.orders o
               WHERE o.visit_id = v.id AND o.status <> 'cancelled'
            )
          ) AS productive_visits
        FROM public.visits v
        LEFT JOIN public.profiles p ON p.id = v.user_id
        LEFT JOIN public.retailers r ON r.id = v.retailer_id
        LEFT JOIN public.beats b ON b.beat_id = r.beat_id
        WHERE v.planned_date BETWEEN v_date_from AND v_date_to
          AND (v_user_ids IS NULL OR v.user_id = ANY(v_user_ids))
        GROUP BY 1
        ORDER BY 1 ASC
        LIMIT 2000
      ) t
    LOOP RETURN NEXT v_rec; END LOOP;
  END IF;
END; $function$;
CREATE OR REPLACE FUNCTION public.get_orders_report(p_layout text, p_rows text, p_columns text, p_values text[], p_filters jsonb)
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_date_from DATE := COALESCE((p_filters->>'date_from')::DATE, CURRENT_DATE - 30);
  v_date_to   DATE := COALESCE((p_filters->>'date_to')::DATE,   CURRENT_DATE);
  v_scope_user UUID := NULLIF(p_filters->>'scope_user_id','')::UUID;
  v_user_ids UUID[];
  v_rec JSONB;
BEGIN
  IF v_scope_user IS NOT NULL THEN
    BEGIN
      SELECT ARRAY(SELECT s.subordinate_user_id FROM public.get_all_subordinates(v_scope_user) s) || v_scope_user
        INTO v_user_ids;
    EXCEPTION WHEN OTHERS THEN
      v_user_ids := ARRAY[v_scope_user];
    END;
  END IF;

  -- Report audience: narrow to the selected users and/or drop inactive ones.
  -- Only ever narrows -- the hierarchy scope above is a hard ceiling, so a
  -- report author cannot widen what a recipient sees. Evaluated on every run,
  -- so someone deactivated since the subscription was created drops out here.
  v_user_ids := public.report_apply_audience(v_user_ids, p_filters);


  IF p_layout = 'tabular' THEN
    FOR v_rec IN
      SELECT to_jsonb(t) FROM (
        SELECT
          o.order_date::date AS order_date,
          o.invoice_number AS order_number,
          COALESCE(p.full_name, p.username, 'Unknown') AS team_member,
          o.retailer_name AS retailer,
          b.beat_name AS beat,
          o.status,
          o.payment_status,
          o.delivery_status,
          o.distributor_name AS distributor,
          1 AS order_count,
          COALESCE(o.total_amount, 0) AS total_amount,
          COALESCE(o.subtotal, 0) AS subtotal,
          COALESCE(o.discount_amount, 0) AS discount_amount
        FROM public.orders o
        LEFT JOIN public.profiles p ON p.id = o.user_id
        LEFT JOIN public.beats b ON b.beat_id = o.beat_id
        WHERE o.order_date::date BETWEEN v_date_from AND v_date_to
          AND (v_user_ids IS NULL OR o.user_id = ANY(v_user_ids))
        ORDER BY o.order_date ASC, o.created_at ASC
        LIMIT 5000
      ) t
    LOOP RETURN NEXT v_rec; END LOOP;
  ELSE
    FOR v_rec IN
      SELECT to_jsonb(t) FROM (
        SELECT
          CASE p_rows
            WHEN 'retailer' THEN o.retailer_name
            WHEN 'order_date' THEN o.order_date::date::text
            WHEN 'status' THEN o.status
            WHEN 'payment_status' THEN o.payment_status
            WHEN 'delivery_status' THEN o.delivery_status
            WHEN 'distributor' THEN o.distributor_name
            WHEN 'beat' THEN b.beat_name
            ELSE COALESCE(p.full_name, p.username, 'Unknown')
          END AS grp,
          COUNT(*) AS order_count,
          COALESCE(SUM(o.total_amount),0)::numeric(14,2) AS total_amount,
          COALESCE(SUM(o.subtotal),0)::numeric(14,2) AS subtotal,
          COALESCE(SUM(o.discount_amount),0)::numeric(14,2) AS discount_amount
        FROM public.orders o
        LEFT JOIN public.profiles p ON p.id = o.user_id
        LEFT JOIN public.beats b ON b.beat_id = o.beat_id
        WHERE o.order_date::date BETWEEN v_date_from AND v_date_to
          AND (v_user_ids IS NULL OR o.user_id = ANY(v_user_ids))
        GROUP BY 1
        ORDER BY 1 ASC
        LIMIT 2000
      ) t
    LOOP RETURN NEXT v_rec; END LOOP;
  END IF;
END; $function$;
CREATE OR REPLACE FUNCTION public.deactivate_user(p_user_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_caller uuid := auth.uid(); v_name text;
BEGIN
  IF v_caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.user_has_permission(v_caller, 'admin_user_activate_deactivate', 'can_edit') THEN
    RAISE EXCEPTION 'Your profile does not have permission to deactivate users';
  END IF;
  IF p_user_id = v_caller THEN RAISE EXCEPTION 'You cannot deactivate your own account'; END IF;

  SELECT full_name INTO v_name FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'User not found'; END IF;

  UPDATE public.profiles
     SET is_active = false, user_status = 'inactive',
         deactivated_at = now(), deactivated_by = v_caller, deactivation_reason = p_reason,
         reactivated_at = NULL
   WHERE id = p_user_id;

  -- revoke login natively (reversible); keep ALL business data intact
  UPDATE auth.users SET banned_until = 'infinity'::timestamptz WHERE id = p_user_id;

  INSERT INTO public.user_status_log(user_id, action, performed_by, reason)
  VALUES (p_user_id, 'deactivate', v_caller, p_reason);

  RETURN jsonb_build_object('success', true, 'action','deactivate','user_id', p_user_id, 'user_name', v_name);
END $function$;
REVOKE ALL ON FUNCTION public.deactivate_user(p_user_id uuid, p_reason text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.deactivate_user(p_user_id uuid, p_reason text) TO authenticated;
CREATE OR REPLACE FUNCTION public.reactivate_user(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_caller uuid := auth.uid(); v_name text;
BEGIN
  IF v_caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.user_has_permission(v_caller, 'admin_user_activate_deactivate', 'can_edit') THEN
    RAISE EXCEPTION 'Your profile does not have permission to reactivate users';
  END IF;

  SELECT full_name INTO v_name FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'User not found'; END IF;

  UPDATE public.profiles
     SET is_active = true, user_status = 'active',
         reactivated_at = now(), deactivation_reason = NULL
   WHERE id = p_user_id;

  UPDATE auth.users SET banned_until = NULL WHERE id = p_user_id;

  INSERT INTO public.user_status_log(user_id, action, performed_by, reason)
  VALUES (p_user_id, 'reactivate', v_caller, NULL);

  RETURN jsonb_build_object('success', true, 'action','reactivate','user_id', p_user_id, 'user_name', v_name);
END $function$;
REVOKE ALL ON FUNCTION public.reactivate_user(p_user_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reactivate_user(p_user_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.tg_block_hard_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF current_setting('app.allow_hard_delete', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION
      'Hard delete of % is blocked by policy. Use Deactivate instead. (A superadmin may set app.allow_hard_delete only after taking a backup.)', TG_TABLE_NAME
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN OLD;
END $function$;
CREATE OR REPLACE FUNCTION public.tg_derive_is_price_edited()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.is_price_edited := (NEW.original_rate IS NOT NULL AND NEW.rate IS DISTINCT FROM NEW.original_rate);
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.notif_managers_up_chain(p_user_id uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH RECURSIVE chain AS (
    SELECT e.manager_id AS mgr FROM public.employees e WHERE e.user_id = p_user_id AND e.manager_id IS NOT NULL
    UNION
    SELECT e.manager_id FROM public.employees e JOIN chain c ON e.user_id = c.mgr WHERE e.manager_id IS NOT NULL
  )
  SELECT DISTINCT mgr FROM chain WHERE mgr IS NOT NULL;
$function$;
CREATE OR REPLACE FUNCTION public.trigger_notification_attendance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    BEGIN
      PERFORM public.emit_notification_event(
        'RECORD_CREATED','attendance', NEW.id::text, NEW.user_id,
        jsonb_build_object(
          'date',   to_char(COALESCE(NEW.date, (now() AT TIME ZONE 'Asia/Kolkata')::date),'DD-Mon-YYYY'),
          'time',   to_char((COALESCE(NEW.check_in_time, now()) AT TIME ZONE 'Asia/Kolkata'),'HH12:MI AM'),
          'status', INITCAP(COALESCE(NEW.status,'Present')),
          'sub_event','checked_in',
          'record_name','attendance'));
    EXCEPTION WHEN others THEN NULL;
    END;
  ELSIF TG_OP = 'UPDATE' THEN
    IF (OLD.check_out_time IS NULL AND NEW.check_out_time IS NOT NULL) THEN
      BEGIN
        PERFORM public.emit_notification_event(
          'RECORD_UPDATED','attendance', NEW.id::text, NEW.user_id,
          jsonb_build_object(
            'date',   to_char(COALESCE(NEW.date, (now() AT TIME ZONE 'Asia/Kolkata')::date),'DD-Mon-YYYY'),
            'time',   to_char((NEW.check_out_time AT TIME ZONE 'Asia/Kolkata'),'HH12:MI AM'),
            'status', 'Checked out',
            'sub_event','checked_out',
            'record_name','attendance'));
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;
  END IF;
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.notify_send_test(p_event_code text, p_source_table text, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_batch uuid := gen_random_uuid(); v_actor uuid := COALESCE(p_actor, auth.uid()); v_recips jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'No actor for test'; END IF;
  PERFORM public.emit_notification_event(
    p_event_code, p_source_table, 'test-'||v_batch::text, v_actor,
    jsonb_build_object('is_test', true, 'test_batch_id', v_batch::text,
      'record_name','Test record', 'date', to_char(now(),'YYYY-MM-DD'), 'time', to_char(now(),'HH12:MI am')));
  SELECT jsonb_agg(x ORDER BY x) INTO v_recips FROM (
    SELECT DISTINCT COALESCE(p.full_name, p.username, n.user_id::text) AS x
    FROM public.notifications n LEFT JOIN public.profiles p ON p.id=n.user_id
    WHERE n.metadata->>'test_batch_id' = v_batch::text) s;
  RETURN jsonb_build_object('success', true,
    'recipient_count', COALESCE(jsonb_array_length(v_recips),0),
    'recipients', COALESCE(v_recips,'[]'::jsonb), 'test_batch_id', v_batch::text);
END $function$;
CREATE OR REPLACE FUNCTION public.notif_fill(p_tmpl text, p_actor_name text, p_module text, p_meta jsonb)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    COALESCE(p_tmpl,''),
    '{user_name}',  COALESCE(p_actor_name,'Unknown')),
    '{module_name}',COALESCE(p_module,'')),
    '{record_name}',COALESCE(p_meta->>'record_name','')),
    '{date}',       COALESCE(p_meta->>'date', to_char((now() AT TIME ZONE 'Asia/Kolkata'),'DD-Mon-YYYY'))),
    '{time}',       COALESCE(p_meta->>'time', to_char((now() AT TIME ZONE 'Asia/Kolkata'),'HH12:MI AM'))),
    '{time_24}',    COALESCE(p_meta->>'time_24', to_char((now() AT TIME ZONE 'Asia/Kolkata'),'HH24:MI'))),
    '{timestamp}',  COALESCE(p_meta->>'timestamp', to_char((now() AT TIME ZONE 'Asia/Kolkata'),'DD-Mon-YYYY HH12:MI AM'))),
    '{datetime}',   COALESCE(p_meta->>'datetime',  to_char((now() AT TIME ZONE 'Asia/Kolkata'),'DD-Mon-YYYY HH12:MI AM'))),
    '{points}',     COALESCE(p_meta->>'points','0')),
    '{beat}',       COALESCE(p_meta->>'beat','')),
    '{status}',     COALESCE(p_meta->>'status',''));
$function$;
CREATE OR REPLACE FUNCTION public.notif_pick_users()
 RETURNS TABLE(id uuid, name text, role text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p.id,
         COALESCE(p.full_name, p.username, 'Unknown') AS name,
         (
           SELECT sp.name
           FROM public.user_profiles up
           JOIN public.security_profiles sp ON sp.id = up.profile_id
           WHERE up.user_id = p.id
           LIMIT 1
         ) AS role
  FROM public.profiles p
  WHERE COALESCE(p.is_active, true) = true
    AND COALESCE(p.user_status::text, 'active') <> 'inactive'
  ORDER BY COALESCE(p.full_name, p.username);
$function$;
CREATE OR REPLACE FUNCTION public.notif_preview_recipients(p_receiver_type text, p_receiver_role text DEFAULT NULL::text, p_receiver_user_id uuid DEFAULT NULL::uuid, p_sample_actor uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, name text, role text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_actor uuid := COALESCE(p_sample_actor, auth.uid());
BEGIN
  RETURN QUERY
  SELECT pr.id,
         COALESCE(pr.full_name, pr.username, 'Unknown'),
         (
           SELECT sp2.name
           FROM public.user_profiles up2
           JOIN public.security_profiles sp2 ON sp2.id = up2.profile_id
           WHERE up2.user_id = pr.id
           LIMIT 1
         )
  FROM public.profiles pr
  WHERE COALESCE(pr.is_active, true)
    AND pr.id IN (
      SELECT CASE
        WHEN p_receiver_type='employee'      THEN v_actor
        WHEN p_receiver_type='manager'       THEN (SELECT e.manager_id FROM public.employees e WHERE e.user_id=v_actor)
        WHEN p_receiver_type='specific_user' THEN p_receiver_user_id
      END
      UNION
      SELECT public.notif_managers_up_chain(v_actor) WHERE p_receiver_type='hierarchy'
      UNION
      SELECT up.user_id
        FROM public.user_profiles up
        JOIN public.security_profiles sp ON sp.id = up.profile_id
       WHERE p_receiver_type='role' AND sp.name = p_receiver_role
      UNION
      SELECT up.user_id
        FROM public.user_profiles up
        JOIN public.security_profiles sp ON sp.id = up.profile_id
       WHERE p_receiver_type='admin' AND sp.name = 'System Administrator'
    )
  ORDER BY 2;
END
$function$;
CREATE OR REPLACE FUNCTION public.report_all_managers()
 RETURNS TABLE(user_id uuid, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT DISTINCT e.manager_id AS user_id,
         COALESCE(p.full_name, p.username, '')::text AS full_name
  FROM public.employees e
  JOIN public.employees me ON me.user_id = e.manager_id
  JOIN public.profiles p ON p.id = e.manager_id
  WHERE e.manager_id IS NOT NULL
    AND p.is_active = true
    AND (e.date_of_exit IS NULL OR e.date_of_exit > now())
    AND (me.date_of_exit IS NULL OR me.date_of_exit > now());
$function$;
CREATE OR REPLACE FUNCTION public.notif_fill(p_template text, p_ctx jsonb)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_result text := coalesce(p_template, '');
  v_now timestamptz := now();
  v_ist timestamp := (v_now AT TIME ZONE 'Asia/Kolkata');
  v_key text;
  v_val text;
BEGIN
  -- Built-in timestamp tokens (IST)
  v_result := replace(v_result, '{time}',          to_char(v_ist, 'HH12:MI AM'));
  v_result := replace(v_result, '{time_24}',       to_char(v_ist, 'HH24:MI'));
  v_result := replace(v_result, '{time_seconds}',  to_char(v_ist, 'HH12:MI:SS AM'));
  v_result := replace(v_result, '{time_hm}',       to_char(v_ist, 'HH24:MI'));
  v_result := replace(v_result, '{date}',          to_char(v_ist, 'DD-Mon-YYYY'));
  v_result := replace(v_result, '{date_long}',     to_char(v_ist, 'DD FMMonth YYYY'));
  v_result := replace(v_result, '{date_numeric}',  to_char(v_ist, 'DD/MM/YYYY'));
  v_result := replace(v_result, '{date_iso}',      to_char(v_ist, 'YYYY-MM-DD'));
  v_result := replace(v_result, '{weekday}',       to_char(v_ist, 'FMDay'));
  v_result := replace(v_result, '{weekday_short}', to_char(v_ist, 'Dy'));
  v_result := replace(v_result, '{month}',         to_char(v_ist, 'FMMonth'));
  v_result := replace(v_result, '{month_short}',   to_char(v_ist, 'Mon'));
  v_result := replace(v_result, '{year}',          to_char(v_ist, 'YYYY'));
  v_result := replace(v_result, '{timestamp}',     to_char(v_ist, 'DD-Mon-YYYY HH12:MI AM'));
  v_result := replace(v_result, '{datetime}',      to_char(v_ist, 'Dy, DD-Mon-YYYY HH12:MI AM'));
  v_result := replace(v_result, '{datetime_long}', to_char(v_ist, 'DD FMMonth YYYY') || ' at ' || to_char(v_ist, 'HH12:MI AM') || ' IST');
  v_result := replace(v_result, '{datetime_iso}',  to_char(v_now AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI:SSOF'));
  v_result := replace(v_result, '{relative_time}', 'just now');

  -- Context-provided tokens override built-ins
  IF p_ctx IS NOT NULL THEN
    FOR v_key, v_val IN SELECT key, value::text FROM jsonb_each_text(p_ctx) LOOP
      v_result := replace(v_result, '{' || v_key || '}', coalesce(v_val, ''));
    END LOOP;
  END IF;

  RETURN v_result;
END;
$function$;
CREATE OR REPLACE FUNCTION public.notif_fill(p_tmpl text, p_actor_name text, p_module text, p_meta jsonb, p_tz text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    COALESCE(p_tmpl,''),
    '{user_name}',  COALESCE(p_actor_name,'Unknown')),
    '{module_name}',COALESCE(p_module,'')),
    '{record_name}',COALESCE(p_meta->>'record_name','')),
    '{date}',       COALESCE(p_meta->>'date',      to_char((now() AT TIME ZONE COALESCE(p_tz,'Asia/Kolkata')),'DD-Mon-YYYY'))),
    '{time}',       COALESCE(p_meta->>'time',      to_char((now() AT TIME ZONE COALESCE(p_tz,'Asia/Kolkata')),'HH12:MI AM'))),
    '{time_24}',    COALESCE(p_meta->>'time_24',   to_char((now() AT TIME ZONE COALESCE(p_tz,'Asia/Kolkata')),'HH24:MI'))),
    '{timestamp}',  COALESCE(p_meta->>'timestamp', to_char((now() AT TIME ZONE COALESCE(p_tz,'Asia/Kolkata')),'DD-Mon-YYYY HH12:MI AM'))),
    '{datetime}',   COALESCE(p_meta->>'datetime',  to_char((now() AT TIME ZONE COALESCE(p_tz,'Asia/Kolkata')),'DD-Mon-YYYY HH12:MI AM'))),
    '{points}',     COALESCE(p_meta->>'points','0')),
    '{beat}',       COALESCE(p_meta->>'beat','')),
    '{status}',     COALESCE(p_meta->>'status',''));
$function$;
CREATE OR REPLACE FUNCTION public.notify_send_test_push(p_user_id uuid, p_title text DEFAULT 'Test push'::text, p_body text DEFAULT 'If you see this, web push works 🎉'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_url text; v_secret text; v_req bigint; v_tokens int;
BEGIN
  SELECT function_url, trigger_secret INTO v_url, v_secret FROM public.push_config WHERE id = true LIMIT 1;
  IF v_url IS NULL OR v_secret IS NULL THEN RAISE EXCEPTION 'push_config not configured'; END IF;
  SELECT count(*) INTO v_tokens FROM public.push_device_tokens WHERE user_id = p_user_id;
  SELECT net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type','application/json','x-push-secret', v_secret),
    body := jsonb_build_object('user_id', p_user_id, 'title', p_title, 'body', p_body)
  ) INTO v_req;
  RETURN jsonb_build_object('request_id', v_req, 'tokens_for_user', v_tokens,
    'note', 'check net._http_response for the send-push result');
END $function$;
CREATE OR REPLACE FUNCTION public.reconcile_retailer_account(p_retailer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_collections numeric := 0; v_legacy numeric := 0; v_total_in numeric := 0;
  v_apply numeric := 0;
  v_live_total numeric := 0; v_pending numeric := 0; v_advance numeric := 0;
  v_order RECORD;
  v_coll_ids uuid[];
  v_coll_rem numeric[];
  v_idx int := 1;
  v_n int := 0;
  v_need numeric := 0;
  v_take numeric := 0;
  v_legacy_pool numeric := 0;
BEGIN
  IF p_retailer_id IS NULL THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.retailers WHERE id = p_retailer_id FOR UPDATE;

  -- Money in, from immutable sources only.
  SELECT COALESCE(SUM(amount),0) INTO v_collections
  FROM public.retailer_payment_collections WHERE retailer_id = p_retailer_id;

  SELECT COALESCE(legacy_direct_paid,0) INTO v_legacy
  FROM public.retailers WHERE id = p_retailer_id;

  v_total_in := v_collections + v_legacy;

  -- Release payment stranded on dead (replaced/cancelled) versions.
  UPDATE public.orders
  SET credit_paid_amount = 0, credit_pending_amount = 0, payment_status = 'pending'
  WHERE retailer_id = p_retailer_id AND is_credit_order = true
    AND COALESCE(status,'') IN ('cancelled','replaced');

  -- Provenance rebuilt from scratch each run -> idempotent, exactly like the
  -- paid/pending figures this function already recomputes.
  DELETE FROM public.retailer_payment_allocations WHERE retailer_id = p_retailer_id;

  SELECT array_agg(id ORDER BY collected_at NULLS LAST, created_at, id),
         array_agg(COALESCE(amount,0) ORDER BY collected_at NULLS LAST, created_at, id)
    INTO v_coll_ids, v_coll_rem
  FROM public.retailer_payment_collections WHERE retailer_id = p_retailer_id;

  v_n := COALESCE(array_length(v_coll_ids,1),0);
  v_legacy_pool := v_legacy;

  -- FIFO oldest-first across LIVE credit orders only.
  FOR v_order IN
    SELECT id, COALESCE(total_amount,0) AS total_amount
    FROM public.orders
    WHERE retailer_id = p_retailer_id AND is_credit_order = true
      AND COALESCE(status,'') NOT IN ('cancelled','replaced')
    ORDER BY order_date ASC NULLS LAST, created_at ASC
    FOR UPDATE
  LOOP
    v_live_total := v_live_total + v_order.total_amount;
    v_need := v_order.total_amount;

    -- legacy_direct_paid has no collection row to point at, so it settles first
    -- and stays untracked. It is only ever non-zero for retailers with no
    -- collections at all, so it never interleaves with real ones.
    IF v_legacy_pool > 0 AND v_need > 0 THEN
      v_take := LEAST(v_legacy_pool, v_need);
      v_legacy_pool := v_legacy_pool - v_take;
      v_need := v_need - v_take;
    END IF;

    WHILE v_need > 0 AND v_idx <= v_n LOOP
      IF COALESCE(v_coll_rem[v_idx],0) <= 0 THEN
        v_idx := v_idx + 1;
        CONTINUE;
      END IF;
      v_take := LEAST(v_coll_rem[v_idx], v_need);
      IF v_take > 0 THEN
        INSERT INTO public.retailer_payment_allocations
          (collection_id, order_id, retailer_id, amount_applied)
        VALUES (v_coll_ids[v_idx], v_order.id, p_retailer_id, v_take);
        v_coll_rem[v_idx] := v_coll_rem[v_idx] - v_take;
        v_need := v_need - v_take;
      END IF;
    END LOOP;

    v_apply := v_order.total_amount - v_need;

    UPDATE public.orders
    SET credit_paid_amount    = v_apply,
        credit_pending_amount = v_order.total_amount - v_apply,
        payment_status = CASE
          WHEN v_order.total_amount - v_apply <= 0 THEN 'paid'
          WHEN v_apply <= 0 THEN 'pending'
          ELSE 'partial' END
    WHERE id = v_order.id;
  END LOOP;

  v_pending := GREATEST(0, v_live_total - v_total_in);   -- rule 1: never negative
  v_advance := GREATEST(0, v_total_in - v_live_total);   -- rule 2: excess -> advance

  UPDATE public.retailers
  SET pending_amount = v_pending, advance_credit = v_advance, updated_at = now()
  WHERE id = p_retailer_id;

  RETURN jsonb_build_object(
    'retailer_id', p_retailer_id, 'collections', v_collections,
    'legacy_direct_paid', v_legacy, 'total_in', v_total_in,
    'live_orders_total', v_live_total, 'pending_amount', v_pending,
    'advance_credit', v_advance);
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_reconcile_retailer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_rid uuid;
BEGIN
  -- The collection RPC owns provenance for its own rows.
  IF COALESCE(current_setting('app.skip_reconcile', true), '') = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- only act on the top-level write; reconcile's own UPDATEs must not re-fire us
  IF pg_trigger_depth() > 1 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_rid := COALESCE(NEW.retailer_id, OLD.retailer_id);
  IF v_rid IS NOT NULL THEN
    BEGIN
      PERFORM public.reconcile_retailer_account(v_rid);
    EXCEPTION WHEN OTHERS THEN
      -- never block the order/payment; the drift cron heals any miss
      NULL;
    END;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_log_payment_to_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(NEW.payment_method,'') <> 'credit_note' THEN
    INSERT INTO public.credit_ledger (retailer_id, amount, type, reference_id, created_by)
    VALUES (NEW.retailer_id, -COALESCE(NEW.amount,0), 'payment', NEW.id, NEW.collected_by_user_id);
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.resolve_retailer_currency(p_retailer_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
           r.currency,
           d.currency,
           (SELECT base_currency FROM public.companies LIMIT 1),
           'INR'
         )
  FROM public.retailers r
  LEFT JOIN public.distributors d ON d.id = r.distributor_id
  WHERE r.id = p_retailer_id;
$function$;
CREATE OR REPLACE FUNCTION public.resolve_fx_to_base(p_currency text)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_base text; v_rate numeric;
BEGIN
  SELECT base_currency INTO v_base FROM public.companies LIMIT 1;
  v_base := COALESCE(v_base, 'INR');
  IF p_currency IS NULL OR p_currency = v_base THEN RETURN 1; END IF;

  -- base -> p_currency (INR->AED = 0.038); txn->base = 1 / that
  SELECT rate INTO v_rate FROM public.exchange_rates
   WHERE base_currency = v_base AND quote_currency = p_currency
   ORDER BY (source='override') DESC, effective_date DESC LIMIT 1;
  IF v_rate IS NOT NULL AND v_rate > 0 THEN RETURN 1 / v_rate; END IF;

  -- direct p_currency -> base
  SELECT rate INTO v_rate FROM public.exchange_rates
   WHERE base_currency = p_currency AND quote_currency = v_base
   ORDER BY (source='override') DESC, effective_date DESC LIMIT 1;
  IF v_rate IS NOT NULL AND v_rate > 0 THEN RETURN v_rate; END IF;

  RETURN 1;  -- unknown rate -> no conversion (safe)
END $function$;
CREATE OR REPLACE FUNCTION public.tg_stamp_order_currency()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_ccy text; v_fx numeric;
BEGIN
  BEGIN
    v_ccy := public.resolve_retailer_currency(NEW.retailer_id);
    v_fx  := public.resolve_fx_to_base(v_ccy);
    NEW.currency_code := COALESCE(v_ccy, 'INR');
    NEW.fx_rate       := COALESCE(v_fx, 1);
    NEW.base_amount   := COALESCE(NEW.total_amount, 0) * COALESCE(v_fx, 1);
  EXCEPTION WHEN OTHERS THEN
    NEW.currency_code := COALESCE(NEW.currency_code, 'INR');
    NEW.fx_rate       := COALESCE(NEW.fx_rate, 1);
    NEW.base_amount   := COALESCE(NEW.base_amount, NEW.total_amount);
  END;
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.resolve_product_price(p_retailer_id uuid, p_product_id uuid, p_variant_id uuid DEFAULT NULL::uuid, p_quantity numeric DEFAULT 1, p_user_id uuid DEFAULT NULL::uuid, p_target_type text DEFAULT 'retailer'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_base text; v_ccy text;
  v_terr uuid; v_beat text; v_dist uuid;
  v_zone text; v_region text; v_state text; v_district text; v_city text;
  v_rtype text; v_rcat text; v_dcat text;
  v_qty numeric := GREATEST(COALESCE(p_quantity,1),1);
  v_price numeric; v_minq numeric; v_fallback numeric; c RECORD;
BEGIN
  IF p_product_id IS NULL THEN RETURN NULL; END IF;
  IF public.price_book_only_mode() THEN
    RETURN public.strict_book_price((SELECT to_jsonb(w) FROM public.winning_price_book_for_retailer(p_retailer_id, p_user_id, NULL, COALESCE(p_target_type,'retailer')) w), p_product_id, p_variant_id, p_quantity, p_target_type);
  END IF;

  SELECT COALESCE(base_currency,'INR') INTO v_base FROM public.companies LIMIT 1;
  v_base := COALESCE(v_base,'INR');
  v_ccy  := COALESCE(public.resolve_retailer_currency(p_retailer_id), v_base);

  SELECT r.territory_id, r.beat_id, r.distributor_id, r.retail_type, r.category,
         r.state, r.district, r.city
    INTO v_terr, v_beat, v_dist, v_rtype, v_rcat, v_state, v_district, v_city
  FROM public.retailers r WHERE r.id = p_retailer_id;
  SELECT t.zone, t.region INTO v_zone, v_region FROM public.territories t WHERE t.id = v_terr;
  SELECT COALESCE(dt.code, dt.name, d.parent_type) INTO v_dcat
  FROM public.distributors d LEFT JOIN public.distributor_types dt ON dt.id = d.type_id
  WHERE d.id = v_dist;

  FOR c IN
    SELECT pb.id, pb.name, s.score, s.matched_on
    FROM public.price_books pb
    CROSS JOIN LATERAL (
      SELECT GREATEST(
          CASE WHEN pb.retailer_id          = p_retailer_id THEN 130 ELSE 0 END,
          CASE WHEN pb.user_id              = p_user_id     THEN 120 ELSE 0 END,
          CASE WHEN pb.beat_id              = v_beat        THEN 110 ELSE 0 END,
          CASE WHEN pb.territory_id         = v_terr        THEN 100 ELSE 0 END,
          CASE WHEN pb.district             = v_district    THEN  90 ELSE 0 END,
          CASE WHEN pb.state                = v_state       THEN  80 ELSE 0 END,
          CASE WHEN pb.region               = v_region      THEN  70 ELSE 0 END,
          CASE WHEN pb.zone                 = v_zone        THEN  60 ELSE 0 END,
          CASE WHEN pb.retail_type          = v_rtype       THEN  55 ELSE 0 END,
          CASE WHEN pb.retailer_category    = v_rcat        THEN  45 ELSE 0 END,
          CASE WHEN pb.distributor_category = v_dcat        THEN  30 ELSE 0 END,
          CASE WHEN EXISTS (SELECT 1 FROM public.distributor_price_books dpb
                            WHERE dpb.price_book_id = pb.id AND dpb.distributor_id = v_dist
                              AND COALESCE(dpb.is_active,true))        THEN 20 ELSE 0 END,
          CASE WHEN COALESCE(pb.is_standard,false)          THEN  10 ELSE 0 END, 1) AS score,
        CASE
          WHEN pb.retailer_id          = p_retailer_id THEN 'retailer'
          WHEN pb.user_id              = p_user_id     THEN 'user'
          WHEN pb.beat_id              = v_beat        THEN 'beat'
          WHEN pb.territory_id         = v_terr        THEN 'territory'
          WHEN pb.district             = v_district    THEN 'district'
          WHEN pb.state                = v_state       THEN 'state'
          WHEN pb.region               = v_region      THEN 'region'
          WHEN pb.zone                 = v_zone        THEN 'zone'
          WHEN pb.retail_type          = v_rtype       THEN 'retail_type'
          WHEN pb.retailer_category    = v_rcat        THEN 'retailer_category'
          WHEN pb.distributor_category = v_dcat        THEN 'distributor_category'
          WHEN COALESCE(pb.is_standard,false)          THEN 'currency_standard'
          ELSE 'currency' END AS matched_on
    ) s
    WHERE COALESCE(pb.is_active,true)
      AND public.price_book_targets(pb.target_type, p_target_type) AND (NOT pb.is_auto_standard OR public.price_book_only_mode())
      AND COALESCE(pb.currency, v_base) = v_ccy
      AND (pb.effective_from IS NULL OR pb.effective_from <= CURRENT_DATE)
      AND (pb.effective_to   IS NULL OR pb.effective_to   >= CURRENT_DATE)
      AND (pb.retailer_id          IS NULL OR pb.retailer_id          = p_retailer_id)
      AND (pb.user_id              IS NULL OR pb.user_id              = p_user_id)
      AND (pb.beat_id              IS NULL OR pb.beat_id              = v_beat)
      AND (pb.district             IS NULL OR pb.district             = v_district)
      AND (pb.state                IS NULL OR pb.state                = v_state)
      AND (pb.zone                 IS NULL OR pb.zone                 = v_zone)
      AND (pb.region               IS NULL OR pb.region               = v_region)
      AND (pb.retail_type          IS NULL OR pb.retail_type          = v_rtype)
      AND (pb.retailer_category    IS NULL OR pb.retailer_category    = v_rcat)
      AND (pb.distributor_category IS NULL OR pb.distributor_category = v_dcat)
      AND (pb.territory_id IS NULL OR pb.territory_id = v_terr
           OR COALESCE(pb.apply_to_all_territories,false))
    ORDER BY s.score DESC, (pb.effective_to IS NOT NULL) DESC,
             pb.effective_from DESC NULLS LAST, pb.created_at DESC
  LOOP
    SELECT COALESCE(e.final_price, e.list_price), COALESCE(e.min_quantity,1)
      INTO v_price, v_minq
    FROM public.price_book_entries e
    WHERE e.price_book_id = c.id AND COALESCE(e.is_active,true)
      AND e.product_id = p_product_id
      AND (p_variant_id IS NOT NULL AND e.variant_id = p_variant_id OR e.variant_id IS NULL)
      AND COALESCE(e.min_quantity,1) <= v_qty
    ORDER BY (e.variant_id IS NOT NULL) DESC, COALESCE(e.min_quantity,1) DESC LIMIT 1;

    IF v_price IS NOT NULL AND v_price > 0 THEN
      RETURN jsonb_build_object('price',v_price,'currency',v_ccy,'source','price_book',
        'price_book_id',c.id,'price_book_name',c.name,
        'matched_on',c.matched_on,'score',c.score,'min_quantity',v_minq,
        'target_type',COALESCE(p_target_type,'retailer'));
    END IF;
  END LOOP;

  IF p_variant_id IS NOT NULL THEN
    SELECT price INTO v_fallback FROM public.product_variants WHERE id = p_variant_id;
  END IF;
  IF v_fallback IS NULL OR v_fallback <= 0 THEN
    SELECT rate INTO v_fallback FROM public.products WHERE id = p_product_id;
  END IF;

  RETURN jsonb_build_object('price',COALESCE(v_fallback,0),'currency',v_base,'source','base',
    'price_book_id',NULL,'price_book_name',NULL,'matched_on','default','score',0,
    'min_quantity',1,'target_type',COALESCE(p_target_type,'retailer'));
END;
$function$;
CREATE OR REPLACE FUNCTION public.export_price_book_entries(p_price_book_id uuid)
 RETURNS TABLE(product_sku text, product_name text, variant_sku text, variant_name text, uom_code text, min_quantity numeric, list_price numeric, discount_percent numeric, final_price numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p.sku::text, p.name::text,
         v.sku::text, v.variant_name::text,
         u.code::text,
         COALESCE(e.min_quantity,1),
         e.list_price, COALESCE(e.discount_percent,0), e.final_price
  FROM public.price_book_entries e
  JOIN public.products p           ON p.id = e.product_id
  LEFT JOIN public.product_variants v ON v.id = e.variant_id
  LEFT JOIN public.uom_master u    ON u.id = e.uom_id
  WHERE e.price_book_id = p_price_book_id
  ORDER BY p.name, v.variant_name NULLS FIRST, COALESCE(e.min_quantity,1);
$function$;
CREATE OR REPLACE FUNCTION public.import_price_book_entries(p_price_book_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r jsonb; i int := 0;
  v_pid uuid; v_vid uuid; v_uid uuid;
  v_minq numeric; v_list numeric; v_disc numeric; v_final numeric;
  v_mrp numeric; v_ptr numeric; v_pts numeric;
  v_ins int := 0; v_upd int := 0; v_err int := 0; v_skip int := 0; v_mrpskip int := 0;
  v_errors jsonb := '[]'::jsonb;
  v_book_ccy text;
begin
  select currency into v_book_ccy from public.price_books where id = p_price_book_id;
  if v_book_ccy is null then
    return jsonb_build_object('ok', false, 'error', 'price book not found');
  end if;

  for r in select * from jsonb_array_elements(coalesce(p_rows,'[]'::jsonb)) loop
    i := i + 1;
    v_pid := null; v_vid := null; v_uid := null;

    -- A template carries every product, and most will have nothing typed
    -- against them. Those are rows left blank, not errors.
    if coalesce(r->>'list_price','') = '' and coalesce(r->>'final_price','') = ''
       and coalesce(r->>'ptr','') = '' and coalesce(r->>'pts','') = '' then
      v_skip := v_skip + 1;
      continue;
    end if;

    select id into v_pid from public.products
     where lower(trim(sku)) = lower(trim(r->>'product_sku')) limit 1;
    if v_pid is null then
      v_err := v_err + 1;
      v_errors := v_errors || jsonb_build_object('row', i, 'sku', r->>'product_sku',
                                                 'reason', 'product SKU not found');
      continue;
    end if;

    if coalesce(r->>'variant_sku','') <> '' then
      select id into v_vid from public.product_variants
       where lower(trim(sku)) = lower(trim(r->>'variant_sku')) and product_id = v_pid limit 1;
      if v_vid is null then
        v_err := v_err + 1;
        v_errors := v_errors || jsonb_build_object('row', i, 'sku', r->>'variant_sku',
                                                   'reason', 'variant SKU not found for this product');
        continue;
      end if;
    end if;

    if coalesce(r->>'uom_code','') <> '' then
      select id into v_uid from public.uom_master
       where upper(trim(code)) = upper(trim(r->>'uom_code')) limit 1;
      if v_uid is null then
        v_err := v_err + 1;
        v_errors := v_errors || jsonb_build_object('row', i, 'uom', r->>'uom_code',
                                                   'reason', 'unknown UOM code');
        continue;
      end if;
    end if;

    v_minq  := greatest(coalesce((nullif(r->>'min_quantity',''))::numeric, 1), 1);
    v_list  := coalesce((nullif(r->>'list_price',''))::numeric, 0);
    v_disc  := coalesce((nullif(r->>'discount_percent',''))::numeric, 0);
    v_final := coalesce((nullif(r->>'final_price',''))::numeric,
                        round(v_list * (1 - v_disc/100.0), 2));
    v_mrp   := (nullif(r->>'mrp',''))::numeric;
    v_ptr   := (nullif(r->>'ptr',''))::numeric;
    v_pts   := (nullif(r->>'pts',''))::numeric;

    -- final_price alone still needs a list_price, or every screen that shows
    -- list_price reads the row as a 100% discount.
    if v_list = 0 and v_final > 0 then v_list := v_final; end if;

    if v_list < 0 or v_final < 0 or v_disc < 0 or v_disc > 100
       or coalesce(v_ptr,0) < 0 or coalesce(v_pts,0) < 0 or coalesce(v_mrp,0) < 0 then
      v_err := v_err + 1;
      v_errors := v_errors || jsonb_build_object('row', i, 'sku', r->>'product_sku',
                                                 'reason', 'negative price or discount out of range');
      continue;
    end if;

    -- the CHECK above: an MRP below the price belongs to a different unit
    -- basis, so keep the price and drop the MRP rather than reject the row
    if v_mrp is not null and v_final is not null and v_mrp < v_final then
      v_mrp := null;
      v_mrpskip := v_mrpskip + 1;
    end if;

    update public.price_book_entries e
       set list_price = v_list, discount_percent = v_disc, final_price = v_final,
           mrp = coalesce(v_mrp, e.mrp), ptr = coalesce(v_ptr, e.ptr), pts = coalesce(v_pts, e.pts),
           is_active = true, updated_at = now()
     where e.price_book_id = p_price_book_id
       and e.product_id = v_pid
       and coalesce(e.variant_id,'00000000-0000-0000-0000-000000000000'::uuid)
           = coalesce(v_vid,'00000000-0000-0000-0000-000000000000'::uuid)
       and coalesce(e.uom_id,'00000000-0000-0000-0000-000000000000'::uuid)
           = coalesce(v_uid,'00000000-0000-0000-0000-000000000000'::uuid)
       and coalesce(e.min_quantity,1) = v_minq;

    if found then
      v_upd := v_upd + 1;
    else
      insert into public.price_book_entries
        (id, price_book_id, product_id, variant_id, uom_id, min_quantity,
         list_price, discount_percent, final_price, mrp, ptr, pts, is_active)
      values (gen_random_uuid(), p_price_book_id, v_pid, v_vid, v_uid, v_minq,
              v_list, v_disc, v_final, v_mrp, v_ptr, v_pts, true);
      v_ins := v_ins + 1;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'price_book_id', p_price_book_id, 'currency', v_book_ccy,
    'rows', i, 'inserted', v_ins, 'updated', v_upd, 'failed', v_err,
    'skipped_blank', v_skip, 'mrp_ignored', v_mrpskip, 'errors', v_errors);
end;
$function$;
CREATE OR REPLACE FUNCTION public.simulate_product_price(p_retailer_id uuid, p_product_id uuid, p_variant_id uuid DEFAULT NULL::uuid, p_quantity numeric DEFAULT 1, p_user_id uuid DEFAULT NULL::uuid, p_target_type text DEFAULT 'retailer'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_base text; v_ccy text; v_terr uuid; v_beat text; v_dist uuid;
  v_zone text; v_region text; v_state text; v_district text; v_city text;
  v_rtype text; v_rcat text; v_dcat text;
  v_qty numeric := GREATEST(COALESCE(p_quantity,1),1);
  v_cands jsonb; v_default numeric;
BEGIN
  SELECT COALESCE(base_currency,'INR') INTO v_base FROM public.companies LIMIT 1;
  v_base := COALESCE(v_base,'INR');
  v_ccy  := COALESCE(public.resolve_retailer_currency(p_retailer_id), v_base);
  SELECT r.territory_id, r.beat_id, r.distributor_id, r.retail_type, r.category,
         r.state, r.district, r.city
    INTO v_terr, v_beat, v_dist, v_rtype, v_rcat, v_state, v_district, v_city
  FROM public.retailers r WHERE r.id = p_retailer_id;
  SELECT t.zone, t.region INTO v_zone, v_region FROM public.territories t WHERE t.id = v_terr;
  SELECT COALESCE(dt.code, dt.name, d.parent_type) INTO v_dcat
  FROM public.distributors d LEFT JOIN public.distributor_types dt ON dt.id = d.type_id
  WHERE d.id = v_dist;

  SELECT COALESCE(jsonb_agg(x ORDER BY x.score DESC), '[]'::jsonb) INTO v_cands
  FROM (
    SELECT pb.id AS price_book_id, pb.name AS price_book_name, pb.target_type,
           s.score, s.matched_on, pb.effective_from, pb.effective_to,
           (e.id IS NOT NULL) AS prices_this_item,
           COALESCE(e.final_price, e.list_price) AS entry_price,
           COALESCE(e.min_quantity,1) AS min_quantity
    FROM public.price_books pb
    CROSS JOIN LATERAL (
      SELECT GREATEST(
          CASE WHEN pb.retailer_id          = p_retailer_id THEN 130 ELSE 0 END,
          CASE WHEN pb.user_id              = p_user_id     THEN 120 ELSE 0 END,
          CASE WHEN pb.beat_id              = v_beat        THEN 110 ELSE 0 END,
          CASE WHEN pb.territory_id         = v_terr        THEN 100 ELSE 0 END,
          CASE WHEN pb.district             = v_district    THEN  90 ELSE 0 END,
          CASE WHEN pb.state                = v_state       THEN  80 ELSE 0 END,
          CASE WHEN pb.region               = v_region      THEN  70 ELSE 0 END,
          CASE WHEN pb.zone                 = v_zone        THEN  60 ELSE 0 END,
          CASE WHEN pb.retail_type          = v_rtype       THEN  55 ELSE 0 END,
          CASE WHEN pb.retailer_category    = v_rcat        THEN  45 ELSE 0 END,
          CASE WHEN pb.distributor_category = v_dcat        THEN  30 ELSE 0 END,
          CASE WHEN EXISTS (SELECT 1 FROM public.distributor_price_books dpb
                            WHERE dpb.price_book_id = pb.id AND dpb.distributor_id = v_dist
                              AND COALESCE(dpb.is_active,true))        THEN 20 ELSE 0 END,
          CASE WHEN COALESCE(pb.is_standard,false)          THEN  10 ELSE 0 END, 1) AS score,
        CASE
          WHEN pb.retailer_id          = p_retailer_id THEN 'retailer'
          WHEN pb.user_id              = p_user_id     THEN 'user'
          WHEN pb.beat_id              = v_beat        THEN 'beat'
          WHEN pb.territory_id         = v_terr        THEN 'territory'
          WHEN pb.district             = v_district    THEN 'district'
          WHEN pb.state                = v_state       THEN 'state'
          WHEN pb.region               = v_region      THEN 'region'
          WHEN pb.zone                 = v_zone        THEN 'zone'
          WHEN pb.retail_type          = v_rtype       THEN 'retail_type'
          WHEN pb.retailer_category    = v_rcat        THEN 'retailer_category'
          WHEN pb.distributor_category = v_dcat        THEN 'distributor_category'
          WHEN COALESCE(pb.is_standard,false)          THEN 'currency_standard'
          ELSE 'currency' END AS matched_on
    ) s
    LEFT JOIN LATERAL (
      SELECT e.* FROM public.price_book_entries e
      WHERE e.price_book_id = pb.id AND COALESCE(e.is_active,true)
        AND e.product_id = p_product_id
        AND (p_variant_id IS NOT NULL AND e.variant_id = p_variant_id OR e.variant_id IS NULL)
        AND COALESCE(e.min_quantity,1) <= v_qty
      ORDER BY (e.variant_id IS NOT NULL) DESC, COALESCE(e.min_quantity,1) DESC LIMIT 1
    ) e ON true
    WHERE COALESCE(pb.is_active,true)
      AND public.price_book_targets(pb.target_type, p_target_type) AND (NOT pb.is_auto_standard OR public.price_book_only_mode())
      AND COALESCE(pb.currency, v_base) = v_ccy
      AND (pb.effective_from IS NULL OR pb.effective_from <= CURRENT_DATE)
      AND (pb.effective_to   IS NULL OR pb.effective_to   >= CURRENT_DATE)
      AND (pb.retailer_id          IS NULL OR pb.retailer_id          = p_retailer_id)
      AND (pb.user_id              IS NULL OR pb.user_id              = p_user_id)
      AND (pb.beat_id              IS NULL OR pb.beat_id              = v_beat)
      AND (pb.district             IS NULL OR pb.district             = v_district)
      AND (pb.state                IS NULL OR pb.state                = v_state)
      AND (pb.zone                 IS NULL OR pb.zone                 = v_zone)
      AND (pb.region               IS NULL OR pb.region               = v_region)
      AND (pb.retail_type          IS NULL OR pb.retail_type          = v_rtype)
      AND (pb.retailer_category    IS NULL OR pb.retailer_category    = v_rcat)
      AND (pb.distributor_category IS NULL OR pb.distributor_category = v_dcat)
      AND (pb.territory_id IS NULL OR pb.territory_id = v_terr
           OR COALESCE(pb.apply_to_all_territories,false))
  ) x;

  SELECT COALESCE((SELECT price FROM public.product_variants WHERE id = p_variant_id),
                  (SELECT rate  FROM public.products         WHERE id = p_product_id))
    INTO v_default;

  RETURN jsonb_build_object(
    'context', jsonb_build_object('retailer_id',p_retailer_id,
      'retailer_name',(SELECT name FROM public.retailers WHERE id=p_retailer_id),
      'transaction_currency',v_ccy,'base_currency',v_base,'territory_id',v_terr,
      'beat_id',v_beat,'zone',v_zone,'region',v_region,'state',v_state,
      'district',v_district,'city',v_city,'quantity',v_qty,
      'target_type',COALESCE(p_target_type,'retailer')),
    'winner', public.resolve_product_price(p_retailer_id,p_product_id,p_variant_id,v_qty,p_user_id,p_target_type),
    'candidates', v_cands,
    'default_price', jsonb_build_object('price',COALESCE(v_default,0),'currency',v_base));
END;
$function$;
CREATE OR REPLACE FUNCTION public.resolve_price_for_distributor(p_distributor_id uuid, p_product_id uuid, p_variant_id uuid DEFAULT NULL::uuid, p_quantity numeric DEFAULT 1)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_base text; v_ccy text; v_terr uuid; v_dcat text;
  v_qty numeric := GREATEST(COALESCE(p_quantity,1),1);
  v_price numeric; v_minq numeric; v_fallback numeric; c RECORD;
BEGIN
  IF p_product_id IS NULL THEN RETURN NULL; END IF;
  IF public.price_book_only_mode() THEN
    RETURN public.strict_book_price((SELECT to_jsonb(w) FROM public.winning_price_book_for_distributor(p_distributor_id) w), p_product_id, p_variant_id, p_quantity, 'distributor');
  END IF;
  SELECT COALESCE(base_currency,'INR') INTO v_base FROM public.companies LIMIT 1;
  v_base := COALESCE(v_base,'INR');
  SELECT COALESCE(d.currency, v_base), d.territory_id, COALESCE(dt.code, dt.name, d.parent_type)
    INTO v_ccy, v_terr, v_dcat
  FROM public.distributors d LEFT JOIN public.distributor_types dt ON dt.id = d.type_id
  WHERE d.id = p_distributor_id;
  v_ccy := COALESCE(v_ccy, v_base);

  FOR c IN
    SELECT pb.id, pb.name, s.assigned, s.score, s.matched_on
    FROM public.price_books pb
    CROSS JOIN LATERAL (
      SELECT
        EXISTS (SELECT 1 FROM public.distributor_price_books dpb
                WHERE dpb.price_book_id=pb.id AND dpb.distributor_id=p_distributor_id
                  AND COALESCE(dpb.is_active,true)) AS assigned
    ) a
    CROSS JOIN LATERAL (
      SELECT GREATEST(
          CASE WHEN a.assigned                       THEN 100 ELSE 0 END,
          CASE WHEN pb.distributor_category = v_dcat THEN  50 ELSE 0 END,
          CASE WHEN pb.territory_id = v_terr         THEN  40 ELSE 0 END,
          CASE WHEN COALESCE(pb.is_standard,false)   THEN  10 ELSE 0 END, 1) AS score,
        CASE
          WHEN a.assigned                            THEN 'distributor_assignment'
          WHEN pb.distributor_category = v_dcat      THEN 'distributor_category'
          WHEN pb.territory_id = v_terr              THEN 'territory'
          WHEN COALESCE(pb.is_standard,false)        THEN 'currency_standard'
          ELSE 'currency' END AS matched_on,
        a.assigned
    ) s
    WHERE COALESCE(pb.is_active,true)
      AND public.price_book_targets(pb.target_type, 'distributor') AND NOT pb.is_auto_standard
      AND COALESCE(pb.currency, v_base) = v_ccy
      AND (pb.effective_from IS NULL OR pb.effective_from <= CURRENT_DATE)
      AND (pb.effective_to   IS NULL OR pb.effective_to   >= CURRENT_DATE)
      AND (
        s.assigned                                    -- explicit assignment bypasses targeting
        OR (
          (pb.distributor_category IS NULL OR pb.distributor_category = v_dcat)
          AND (pb.territory_id IS NULL OR pb.territory_id = v_terr
               OR COALESCE(pb.apply_to_all_territories,false))
        )
      )
    ORDER BY s.score DESC, (pb.effective_to IS NOT NULL) DESC,
             pb.effective_from DESC NULLS LAST, pb.created_at DESC
  LOOP
    SELECT COALESCE(e.final_price, e.list_price), COALESCE(e.min_quantity,1)
      INTO v_price, v_minq
    FROM public.price_book_entries e
    WHERE e.price_book_id = c.id AND COALESCE(e.is_active,true)
      AND e.product_id = p_product_id
      AND (p_variant_id IS NOT NULL AND e.variant_id = p_variant_id OR e.variant_id IS NULL)
      AND COALESCE(e.min_quantity,1) <= v_qty
    ORDER BY (e.variant_id IS NOT NULL) DESC, COALESCE(e.min_quantity,1) DESC LIMIT 1;

    IF v_price IS NOT NULL AND v_price > 0 THEN
      RETURN jsonb_build_object('price',v_price,'currency',v_ccy,'source','price_book',
        'price_book_id',c.id,'price_book_name',c.name,'matched_on',c.matched_on,
        'score',c.score,'min_quantity',v_minq,'target_type','distributor');
    END IF;
  END LOOP;

  IF p_variant_id IS NOT NULL THEN
    SELECT price INTO v_fallback FROM public.product_variants WHERE id = p_variant_id;
  END IF;
  IF v_fallback IS NULL OR v_fallback <= 0 THEN
    SELECT rate INTO v_fallback FROM public.products WHERE id = p_product_id;
  END IF;
  RETURN jsonb_build_object('price',COALESCE(v_fallback,0),'currency',v_base,'source','base',
    'price_book_id',NULL,'price_book_name',NULL,'matched_on','default','score',0,
    'min_quantity',1,'target_type','distributor');
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_one_active_book_per_target_type()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_tt text; v_conflict text;
BEGIN
  IF NOT COALESCE(NEW.is_active, true) THEN RETURN NEW; END IF;

  SELECT COALESCE(target_type,'retailer') INTO v_tt
  FROM public.price_books WHERE id = NEW.price_book_id;

  SELECT pb.name INTO v_conflict
  FROM public.distributor_price_books dpb
  JOIN public.price_books pb ON pb.id = dpb.price_book_id
  WHERE dpb.distributor_id = NEW.distributor_id
    AND dpb.id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
    AND COALESCE(dpb.is_active, true)
    AND COALESCE(pb.target_type,'retailer') = v_tt
  LIMIT 1;

  IF v_conflict IS NOT NULL THEN
    RAISE EXCEPTION
      'This distributor already has an active % price book ("%"). Deactivate it first — a distributor can hold one active primary (distributor) book and one active secondary (retailer) book.',
      v_tt, v_conflict;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.set_notification_read_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.is_read = true AND (OLD.is_read IS DISTINCT FROM true) AND NEW.read_at IS NULL THEN
    NEW.read_at = now();
  END IF;
  IF NEW.is_read = false THEN
    NEW.read_at = NULL;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_period_key(p_scope text, p_ts timestamp with time zone DEFAULT now())
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN p_scope = 'user_month' THEN to_char(p_ts, 'YYYY-MM')
    ELSE to_char(p_ts, 'YYYY-MM-DD')
  END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_fy_end(p_ts timestamp with time zone DEFAULT now())
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT (date_trunc('year', p_ts + interval '9 months') + interval '3 months' - interval '1 second');
$function$;
CREATE OR REPLACE FUNCTION public.gam_compute_expiry(p_expiry_type text, p_expiry_days integer, p_ts timestamp with time zone DEFAULT now())
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN p_expiry_type = 'never' THEN NULL
    WHEN p_expiry_type = 'days' THEN p_ts + make_interval(days => COALESCE(p_expiry_days, 180))
    ELSE public.gam_fy_end(p_ts)
  END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_is_eligible(p_action_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  a public.gamification_actions%ROWTYPE;
  v_inc jsonb;
  v_exc jsonb;
  c jsonb;
  v_included boolean;
BEGIN
  SELECT * INTO a FROM public.gamification_actions WHERE id = p_action_id;
  IF NOT FOUND THEN RETURN false; END IF;

  v_inc := COALESCE(a.eligibility_rules->'include', '[]'::jsonb);
  v_exc := COALESCE(a.eligibility_rules->'exclude', '[]'::jsonb);

  -- ---- new rules, when an admin has actually set any
  IF jsonb_array_length(v_inc) > 0 OR jsonb_array_length(v_exc) > 0 THEN
    -- no include criteria means "everyone", so exclusions alone are usable
    v_included := jsonb_array_length(v_inc) = 0;
    IF NOT v_included THEN
      FOR c IN SELECT * FROM jsonb_array_elements(v_inc) LOOP
        IF public.gam_matches_criterion(
             c->>'type',
             (SELECT array_agg((x)::uuid) FROM jsonb_array_elements_text(COALESCE(c->'ids','[]'::jsonb)) x),
             p_user_id) THEN
          v_included := true;
          EXIT;
        END IF;
      END LOOP;
    END IF;
    IF NOT v_included THEN RETURN false; END IF;

    -- an exclusion always wins over an include
    FOR c IN SELECT * FROM jsonb_array_elements(v_exc) LOOP
      IF public.gam_matches_criterion(
           c->>'type',
           (SELECT array_agg((x)::uuid) FROM jsonb_array_elements_text(COALESCE(c->'ids','[]'::jsonb)) x),
           p_user_id) THEN
        RETURN false;
      END IF;
    END LOOP;
    RETURN true;
  END IF;

  -- ---- legacy single-mode path, untouched
  IF a.eligibility_mode = 'all' THEN
    RETURN true;
  ELSIF a.eligibility_mode = 'users' THEN
    RETURN p_user_id = ANY(a.eligibility_ids);
  ELSIF a.eligibility_mode = 'manager' THEN
    IF p_user_id = ANY(a.eligibility_ids) THEN RETURN true; END IF;
    RETURN EXISTS (
      SELECT 1 FROM unnest(a.eligibility_ids) m(mid),
      LATERAL public.get_all_subordinates(m.mid) s
      WHERE s.subordinate_user_id = p_user_id
    );
  ELSIF a.eligibility_mode = 'territory' THEN
    RETURN EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = p_user_id
        AND p.territories_covered && (SELECT array_agg(x::text) FROM unnest(a.eligibility_ids) x)
    );
  END IF;
  RETURN false;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_conditions_match(p_conditions jsonb, p_context jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  c jsonb;
  fld text; op text; val jsonb; actual jsonb;
  a_num numeric; v_num numeric;
BEGIN
  IF p_conditions IS NULL OR jsonb_typeof(p_conditions) <> 'array' OR jsonb_array_length(p_conditions) = 0 THEN
    RETURN true;
  END IF;

  FOR c IN SELECT * FROM jsonb_array_elements(COALESCE(p_conditions, '[]'::jsonb)) LOOP
    fld := c->>'field';
    op := COALESCE(c->>'operator', '=');
    val := c->'value';
    actual := COALESCE(p_context, '{}'::jsonb)->fld;

    IF actual IS NULL THEN RETURN false; END IF;

    BEGIN
      a_num := (actual #>> '{}')::numeric;
      v_num := (val #>> '{}')::numeric;
    EXCEPTION WHEN others THEN
      a_num := NULL; v_num := NULL;
    END;

    IF op IN ('>', '>=', '<', '<=') THEN
      IF a_num IS NULL OR v_num IS NULL THEN RETURN false; END IF;
      IF op = '>'  AND NOT (a_num >  v_num) THEN RETURN false; END IF;
      IF op = '>=' AND NOT (a_num >= v_num) THEN RETURN false; END IF;
      IF op = '<'  AND NOT (a_num <  v_num) THEN RETURN false; END IF;
      IF op = '<=' AND NOT (a_num <= v_num) THEN RETURN false; END IF;
    ELSIF op = '=' THEN
      IF a_num IS NOT NULL AND v_num IS NOT NULL THEN
        IF a_num <> v_num THEN RETURN false; END IF;
      ELSIF (actual #>> '{}') IS DISTINCT FROM (val #>> '{}') THEN
        RETURN false;
      END IF;
    ELSIF op = '!=' THEN
      IF (actual #>> '{}') IS NOT DISTINCT FROM (val #>> '{}') THEN RETURN false; END IF;
    ELSIF op = 'in' THEN
      IF jsonb_typeof(val) <> 'array' THEN RETURN false; END IF;
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(val) e WHERE (e #>> '{}') = (actual #>> '{}')) THEN
        RETURN false;
      END IF;
    ELSIF op = 'contains' THEN
      IF position(lower(val #>> '{}') in lower(actual #>> '{}')) = 0 THEN RETURN false; END IF;
    ELSIF op = 'is_true' THEN
      IF (actual #>> '{}') NOT IN ('true','t','1') THEN RETURN false; END IF;
    ELSIF op = 'is_false' THEN
      IF (actual #>> '{}') NOT IN ('false','f','0') THEN RETURN false; END IF;
    END IF;
  END LOOP;

  RETURN true;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_consume_cap(p_action_id uuid, p_user_id uuid, p_retailer_id uuid, p_ts timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  a public.gamification_actions%ROWTYPE;
  v_key text;
  v_ret uuid;
  v_count integer;
BEGIN
  SELECT * INTO a FROM public.gamification_actions WHERE id = p_action_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF a.cap_scope = 'none' OR a.cap_value IS NULL OR a.cap_value <= 0 THEN RETURN true; END IF;

  IF a.cap_scope = 'user_month' THEN
    v_key := public.gam_period_key('user_month', p_ts); v_ret := NULL;
  ELSIF a.cap_scope = 'retailer' THEN
    v_key := 'retailer'; v_ret := p_retailer_id;
    IF v_ret IS NULL THEN RETURN true; END IF;
  ELSE
    v_key := public.gam_period_key('user_day', p_ts); v_ret := NULL;
  END IF;

  INSERT INTO public.gamification_daily_tracking (user_id, action_id, tracking_date, period_key, retailer_id, count)
  VALUES (p_user_id, p_action_id, p_ts::date, v_key, v_ret, 1)
  ON CONFLICT (user_id, action_id, period_key, coalesce(retailer_id, '00000000-0000-0000-0000-000000000000'::uuid))
  DO UPDATE SET count = public.gamification_daily_tracking.count + 1, updated_at = now()
  RETURNING count INTO v_count;

  IF v_count > a.cap_value THEN
    -- cap hit: roll the counter back and drop the award entirely
    UPDATE public.gamification_daily_tracking
      SET count = a.cap_value, updated_at = now()
    WHERE user_id = p_user_id AND action_id = p_action_id AND period_key = v_key
      AND coalesce(retailer_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(v_ret, '00000000-0000-0000-0000-000000000000'::uuid);
    RETURN false;
  END IF;

  RETURN true;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_award_event(p_user_id uuid, p_trigger_type text, p_reference_type text DEFAULT NULL::text, p_reference_id uuid DEFAULT NULL::uuid, p_retailer_id uuid DEFAULT NULL::uuid, p_context jsonb DEFAULT '{}'::jsonb, p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS TABLE(action_id uuid, action_name text, points numeric, awarded boolean, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s public.gamification_settings%ROWTYPE;
  a record;
  v_now timestamptz := now();
  v_dry boolean;
  v_expires timestamptz;
BEGIN
  SELECT * INTO s FROM public.gamification_settings LIMIT 1;
  v_dry := COALESCE(p_dry_run, NOT COALESCE(s.engine_enabled, false));

  IF p_user_id IS NULL OR p_trigger_type IS NULL THEN RETURN; END IF;

  FOR a IN
    SELECT act.* FROM public.gamification_actions act
    JOIN public.gamification_games g ON g.id = act.game_id
    WHERE act.is_enabled = true
      AND g.is_active = true
      AND COALESCE(act.trigger_type, act.action_type) = p_trigger_type
      AND COALESCE(act.is_tiered, false) = false
      AND (act.validity_from IS NULL OR act.validity_from <= v_now::date)
      AND (act.validity_to IS NULL OR act.validity_to >= v_now::date)
      AND (g.start_date IS NULL OR g.start_date <= v_now::date)
      AND (g.end_date IS NULL OR g.end_date >= v_now::date)
  LOOP
    action_id := a.id; action_name := a.action_name; points := a.points; awarded := false; reason := NULL;

    IF NOT public.gam_is_eligible(a.id, p_user_id) THEN
      reason := 'not_eligible'; RETURN NEXT; CONTINUE;
    END IF;

    IF NOT public.gam_conditions_match(a.conditions_json, p_context) THEN
      reason := 'conditions_not_met'; RETURN NEXT; CONTINUE;
    END IF;

    -- idempotency: never award the same activity twice for the same reference
    IF p_reference_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.gamification_points gp
      WHERE gp.action_id = a.id AND gp.reference_id = p_reference_id AND gp.user_id = p_user_id
    ) THEN
      reason := 'already_awarded'; RETURN NEXT; CONTINUE;
    END IF;

    IF v_dry THEN
      reason := 'dry_run'; RETURN NEXT; CONTINUE;
    END IF;

    IF NOT public.gam_consume_cap(a.id, p_user_id, p_retailer_id, v_now) THEN
      reason := 'cap_reached'; RETURN NEXT; CONTINUE;
    END IF;

    v_expires := public.gam_compute_expiry(a.expiry_type, a.expiry_days, v_now);

    INSERT INTO public.gamification_points
      (user_id, game_id, action_id, points, reference_type, reference_id, earned_at, expires_at, status, period_key, retailer_id, metadata)
    VALUES
      (p_user_id, a.game_id, a.id, a.points, p_reference_type, p_reference_id, v_now, v_expires, 'active',
       to_char(v_now, 'YYYY-MM'), p_retailer_id, jsonb_build_object('trigger', p_trigger_type, 'context', p_context));

    awarded := true; reason := 'awarded';

    IF COALESCE(s.notifications_enabled, true) THEN
      BEGIN
        INSERT INTO public.notifications (user_id, title, message, type)
        VALUES (p_user_id,
                'You earned ' || a.points || ' points',
                a.action_name,
                'gamification');
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;

    RETURN NEXT;
  END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_expire_points()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_count integer;
BEGIN
  UPDATE public.gamification_points
  SET status = 'expired'
  WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_user_balance(p_user_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(SUM(points), 0)
  FROM public.gamification_points
  WHERE user_id = p_user_id AND status = 'active'
    AND (expires_at IS NULL OR expires_at > now());
$function$;
CREATE OR REPLACE FUNCTION public.gam_evaluate_target_tiers(p_period_key text DEFAULT to_char(now(), 'YYYY-MM'::text), p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  upt record; v_awards integer := 0;
  v_start date := to_date(p_period_key || '-01', 'YYYY-MM-DD');
BEGIN
  FOR upt IN
    SELECT u.user_id, u.kpi_id, u.period_start, u.achievement_percent
    FROM public.user_period_targets u
    WHERE u.period_start >= v_start
      AND u.period_start < (v_start + interval '1 month')
      AND u.kpi_id IS NOT NULL
      AND public.gam_is_active_user(u.user_id)
  LOOP
    v_awards := v_awards + public.gam_award_tiers_for_target(
      upt.user_id, upt.kpi_id, upt.period_start, upt.achievement_percent, p_dry_run);
  END LOOP;

  RETURN v_awards;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_refresh_leaderboard(p_period_type text DEFAULT 'month'::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start timestamptz; v_end timestamptz; v_label text; v_rows integer;
  v_store_type text;
BEGIN
  IF p_period_type IN ('week', 'weekly') THEN
    v_start := date_trunc('week', now()); v_end := v_start + interval '1 week';
    v_label := to_char(v_start, 'IYYY-"W"IW');
    v_store_type := 'weekly';
  ELSIF p_period_type = 'all_time' THEN
    v_start := '-infinity'::timestamptz; v_end := 'infinity'::timestamptz; v_label := 'All time';
    v_store_type := 'all_time';
  ELSE
    v_start := date_trunc('month', now()); v_end := v_start + interval '1 month';
    v_label := to_char(v_start, 'YYYY-MM');
    v_store_type := 'monthly';
  END IF;

  DELETE FROM public.leaderboard_snapshots
  WHERE period_type = v_store_type AND period_label = v_label;

  INSERT INTO public.leaderboard_snapshots
    (period_type, period_start, period_end, period_label, user_id, rank, total_points, full_name, profile_picture_url, captured_at)
  SELECT v_store_type,
         CASE WHEN v_start = '-infinity'::timestamptz THEN now() - interval '100 years' ELSE v_start END,
         CASE WHEN v_end = 'infinity'::timestamptz THEN now() ELSE v_end END,
         v_label,
         r.user_id,
         r.rn,
         r.total,
         r.full_name,
         NULL,
         now()
  FROM (
    SELECT t.user_id,
           t.total,
           p.full_name,
           ROW_NUMBER() OVER (ORDER BY t.total DESC, p.full_name) AS rn
    FROM (
      SELECT gp.user_id, SUM(gp.points) AS total
      FROM (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') gp
      JOIN public.gamification_actions a ON a.id = gp.action_id
      WHERE gp.status = 'active'
        AND (gp.expires_at IS NULL OR gp.expires_at > now())
        AND COALESCE(a.leaderboard, true)
        AND gp.earned_at >= v_start AND gp.earned_at < v_end
      GROUP BY gp.user_id
    ) t
    JOIN public.profiles p ON p.id = t.user_id
    LEFT JOIN public.employees e ON e.user_id = p.id
    -- people who have left do not keep a place on the podium
    WHERE p.is_active IS NOT FALSE
      AND COALESCE(p.user_status::text, 'active') = 'active'
      AND (e.date_of_exit IS NULL OR e.date_of_exit > now())
  ) r
  WHERE r.rn <= 3;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_on_retailer_verified()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid;
BEGIN
  IF COALESCE(NEW.verified, false) = true AND COALESCE(OLD.verified, false) = false THEN
    v_user := COALESCE(NEW.owner_id, NEW.user_id, NEW.created_by);
    IF v_user IS NOT NULL THEN
      BEGIN
        PERFORM public.gam_award_event(
          v_user,
          'retailer_verified',
          'retailer',
          NEW.id,
          NEW.id,
          jsonb_build_object(
            'verification_score', NEW.verification_score,
            'verification_method', NEW.verification_method
          ),
          NULL
        );
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_attendance_compute_hours()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.check_in_time IS NOT NULL AND NEW.check_out_time IS NOT NULL THEN
    IF NEW.check_out_time > NEW.check_in_time THEN
      NEW.total_hours := round(
        (EXTRACT(EPOCH FROM (NEW.check_out_time - NEW.check_in_time)) / 3600.0)::numeric, 2);
    ELSE
      -- check-out at or before check-in is a data error (clock skew / bad edit).
      -- Leave NULL rather than storing a negative or fake zero.
      NEW.total_hours := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_sales_report(p_layout text, p_rows text, p_columns text, p_values text[], p_filters jsonb, p_row_keys text[] DEFAULT NULL::text[])
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_date_from DATE := COALESCE((p_filters->>'date_from')::DATE, CURRENT_DATE - 30);
  v_date_to   DATE := COALESCE((p_filters->>'date_to')::DATE,   CURRENT_DATE);
  v_scope_user UUID := NULLIF(p_filters->>'scope_user_id','')::UUID;
  v_distributor UUID := NULLIF(p_filters->>'distributor_id','')::UUID;
  v_user_ids UUID[];
  v_row_key text := COALESCE(NULLIF(p_rows,''), 'team_member');
  v_col_key text := COALESCE(NULLIF(p_columns,''), 'team_member');
  v_val_key text := COALESCE(p_values[1], 'quantity');
  v_row_sql text; v_col_sql text; v_val_sql text; v_sql text; v_rec JSONB;
  v_dims text[]; v_aliases text[]; v_dim_sql text := ''; v_group_sql text := '';
  v_i int; v_by_day boolean; v_by_beat boolean; v_universe boolean;
  v_sort_key text; v_sort_dir text; v_ordinals text; v_order_sql text; v_order_plain text; v_sortable text[];
BEGIN
  IF v_scope_user IS NOT NULL THEN
    BEGIN
      SELECT ARRAY(SELECT s.subordinate_user_id FROM public.get_all_subordinates(v_scope_user) s) || v_scope_user
        INTO v_user_ids;
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'report scope resolution failed for %: %', v_scope_user, SQLERRM; v_user_ids := ARRAY[v_scope_user];
    END;
  END IF;

  -- Report audience: narrow to the selected users and/or drop inactive ones.
  -- Only ever narrows -- the hierarchy scope above is a hard ceiling, so a
  -- report author cannot widen what a recipient sees. Evaluated on every run,
  -- so someone deactivated since the subscription was created drops out here.
  v_user_ids := public.report_apply_audience(v_user_ids, p_filters);


  IF p_layout = 'tabular' THEN
    FOR v_rec IN
      WITH first_order AS (
        SELECT retailer_id, MIN(order_date::date) AS first_dt FROM public.orders
        WHERE cancelled_at IS NULL AND status NOT IN ('cancelled','replaced')
          AND (v_user_ids IS NULL OR user_id = ANY(v_user_ids))
          AND (v_distributor IS NULL OR distributor_id = v_distributor)
        GROUP BY retailer_id ),
      user_orders AS (
        SELECT user_id, COUNT(DISTINCT id) AS orders FROM public.orders
        WHERE order_date::date BETWEEN v_date_from AND v_date_to
          AND cancelled_at IS NULL AND status NOT IN ('cancelled','replaced')
          AND (v_user_ids IS NULL OR user_id = ANY(v_user_ids))
          AND (v_distributor IS NULL OR distributor_id = v_distributor)
        GROUP BY user_id )
      SELECT to_jsonb(t) FROM (
        SELECT o.order_date::date AS order_date,
          COALESCE(p.full_name, p.username, 'Unknown') AS team_member,
          COALESCE(o.beat_name_snapshot, b.beat_name) AS beat,
          o.retailer_name AS retailer, o.distributor_name AS distributor,
          oi.product_name AS product, oi.category AS category, oi.uom_code AS uom,
          o.status AS status,
          COALESCE(oi.quantity,0)::numeric AS quantity,
          COALESCE(oi.rate,0)::numeric(14,2) AS rate,
          COALESCE(oi.quantity*oi.rate,0)::numeric(14,2) AS revenue,
          COALESCE(uo.orders,0) AS orders,
          CASE WHEN fo.first_dt = o.order_date::date
                AND fo.first_dt BETWEEN v_date_from AND v_date_to THEN 1 ELSE 0 END AS new_retailers
        FROM public.orders o
        JOIN public.order_items oi ON oi.order_id = o.id
        LEFT JOIN public.profiles p ON p.id = o.user_id
        LEFT JOIN public.beats b ON b.beat_id = o.beat_id
        LEFT JOIN first_order fo ON fo.retailer_id = o.retailer_id
        LEFT JOIN user_orders uo ON uo.user_id = o.user_id
        WHERE o.order_date::date BETWEEN v_date_from AND v_date_to
          AND o.cancelled_at IS NULL AND o.status NOT IN ('cancelled','replaced')
          AND (v_user_ids IS NULL OR o.user_id = ANY(v_user_ids))
          AND (v_distributor IS NULL OR o.distributor_id = v_distributor)
        ORDER BY o.order_date DESC, o.created_at DESC LIMIT 5000 ) t
    LOOP RETURN NEXT v_rec; END LOOP;
    RETURN;
  END IF;

  IF p_layout = 'matrix' THEN
    v_row_sql := CASE v_row_key
      WHEN 'beat' THEN 'COALESCE(o.beat_name_snapshot, b.beat_name, ''—'')'
      WHEN 'retailer' THEN 'COALESCE(o.retailer_name, ''—'')'
      WHEN 'distributor' THEN 'COALESCE(o.distributor_name, ''—'')'
      WHEN 'order_date' THEN 'o.order_date::date::text'
      WHEN 'date' THEN 'o.order_date::date::text'
      WHEN 'status' THEN 'COALESCE(o.status, ''—'')'
      WHEN 'product' THEN 'COALESCE(oi.product_name, ''—'')'
      WHEN 'category' THEN 'COALESCE(oi.category, ''—'')'
      WHEN 'uom' THEN 'COALESCE(oi.uom_code, ''—'')'
      ELSE 'COALESCE(p.full_name, p.username, ''Unknown'')' END;
    v_col_sql := CASE v_col_key
      WHEN 'beat' THEN 'COALESCE(o.beat_name_snapshot, b.beat_name, ''—'')'
      WHEN 'retailer' THEN 'COALESCE(o.retailer_name, ''—'')'
      WHEN 'distributor' THEN 'COALESCE(o.distributor_name, ''—'')'
      WHEN 'order_date' THEN 'o.order_date::date::text'
      WHEN 'date' THEN 'o.order_date::date::text'
      WHEN 'status' THEN 'COALESCE(o.status, ''—'')'
      WHEN 'product' THEN 'COALESCE(oi.product_name, ''—'')'
      WHEN 'category' THEN 'COALESCE(oi.category, ''—'')'
      WHEN 'uom' THEN 'COALESCE(oi.uom_code, ''—'')'
      ELSE 'COALESCE(p.full_name, p.username, ''Unknown'')' END;
    v_val_sql := CASE v_val_key
      WHEN 'revenue' THEN 'COALESCE(SUM(oi.quantity*oi.rate),0)::numeric(14,2)'
      WHEN 'rate' THEN 'COALESCE(AVG(oi.rate),0)::numeric(14,2)'
      WHEN 'orders' THEN 'COUNT(DISTINCT o.id)'
      WHEN 'new_retailers' THEN 'COUNT(DISTINCT o.retailer_id)'
      ELSE 'COALESCE(SUM(public.order_line_kg(oi.quantity, oi.unit)),0)::numeric' END;
    v_sql := format($SQL$
      SELECT to_jsonb(t) FROM ( SELECT %s AS %I, %s AS %I, %s AS %I
        FROM public.orders o JOIN public.order_items oi ON oi.order_id = o.id
        LEFT JOIN public.profiles p ON p.id = o.user_id
        LEFT JOIN public.beats b ON b.beat_id = o.beat_id
        WHERE o.order_date::date BETWEEN $1 AND $2
          AND o.cancelled_at IS NULL AND o.status NOT IN ('cancelled','replaced')
          AND ($3::uuid[] IS NULL OR o.user_id = ANY($3::uuid[]))
          AND ($4::uuid IS NULL OR o.distributor_id = $4::uuid)
        GROUP BY 1,2 ORDER BY 1,2 LIMIT 5000 ) t
    $SQL$, v_row_sql, v_row_key, v_col_sql, v_col_key, v_val_sql, v_val_key);
    FOR v_rec IN EXECUTE v_sql USING v_date_from, v_date_to, v_user_ids, v_distributor
    LOOP RETURN NEXT v_rec; END LOOP;
    RETURN;
  END IF;

  IF p_row_keys IS NULL OR COALESCE(array_length(p_row_keys,1),0) = 0 THEN
    v_dims := ARRAY[v_row_key]; v_aliases := ARRAY['grp'];
  ELSE v_dims := p_row_keys; v_aliases := p_row_keys; END IF;

  v_by_day  := ('order_date' = ANY(v_dims)) OR ('date' = ANY(v_dims));
  v_by_beat := ('beat' = ANY(v_dims));
  v_universe := ('team_member' = ANY(v_dims))
                AND (v_dims <@ ARRAY['team_member','order_date','date','beat']::text[]);

  -- Ordering. Default puts rows that actually sold ahead of the rest, so the
  -- full-roster zero rows collect at the end instead of interleaving by name.
  -- An explicit sort_key/sort_dir in the filters replaces that entirely.
  v_ordinals := (SELECT string_agg(i::text, ',') FROM generate_series(1, array_length(v_dims,1)) i);
  v_sort_key := NULLIF(p_filters->>'sort_key','');
  v_sort_dir := CASE WHEN lower(COALESCE(p_filters->>'sort_dir','desc')) = 'asc' THEN 'ASC' ELSE 'DESC' END;
  v_sortable := v_aliases || ARRAY['quantity','rate','revenue','orders','new_retailers','productive','unproductive','pending','planned_visits','beat_avg_order_value','productivity_pct','not_visited','drop_size','revenue_share','aov_vs_beat_pct']::text[];
  IF v_sort_key IS NOT NULL AND v_sort_key = ANY(v_sortable) THEN
    v_order_sql   := format('%I %s NULLS LAST, %s', v_sort_key, v_sort_dir, v_ordinals);
    v_order_plain := v_order_sql;
  ELSE
    v_order_sql   := 'CASE WHEN COALESCE(SUM(ord.orders),0) > 0 THEN 0 ELSE 1 END, ' || v_ordinals;
    v_order_plain := v_ordinals;
  END IF;

  IF v_universe THEN
    FOR v_i IN 1..array_length(v_dims,1) LOOP
      v_dim_sql := v_dim_sql || format('%s AS %I, ',
        CASE WHEN v_dims[v_i] IN ('order_date','date') THEN 'base.day::text'
             WHEN v_dims[v_i] = 'beat' THEN 'COALESCE(base.beat, ''—'')'
             ELSE 'COALESCE(pr.full_name, pr.username, ''Unknown'')' END, v_aliases[v_i]);
      v_group_sql := v_group_sql || v_i::text || ',';
    END LOOP;
    v_group_sql := rtrim(v_group_sql, ',');

    v_sql := format($SQL$
      WITH first_order AS (
        SELECT retailer_id, MIN(order_date::date) AS first_dt FROM public.orders
        WHERE cancelled_at IS NULL AND status NOT IN ('cancelled','replaced')
          AND order_date::date <= $2 GROUP BY retailer_id ),
      sold AS (
        SELECT DISTINCT user_id FROM public.orders
         WHERE order_date::date BETWEEN $1 AND $2 AND cancelled_at IS NULL AND status NOT IN ('cancelled','replaced')
           AND ($3::uuid[] IS NULL OR user_id = ANY($3::uuid[]))
           AND ($4::uuid IS NULL OR distributor_id = $4::uuid) ),
      touched AS (
        SELECT user_id FROM sold
        UNION SELECT user_id FROM public.visits
          WHERE planned_date BETWEEN $1 AND $2
        UNION SELECT user_id FROM public.attendance
          WHERE date BETWEEN $1 AND $2 ),
      base AS (
        SELECT o.user_id, %1$s AS day, %4$s AS beat
          FROM public.orders o LEFT JOIN public.beats b ON b.beat_id = o.beat_id
         WHERE o.order_date::date BETWEEN $1 AND $2
           AND o.cancelled_at IS NULL AND o.status NOT IN ('cancelled','replaced')
           AND ($3::uuid[] IS NULL OR o.user_id = ANY($3::uuid[]))
           AND ($4::uuid IS NULL OR o.distributor_id = $4::uuid)
        UNION
        SELECT v.user_id, %2$s, %8$s
           FROM public.visits v
           LEFT JOIN public.retailers rt ON rt.id = v.retailer_id
           LEFT JOIN public.beats vb ON vb.beat_id = NULLIF(rt.beat_id,'')
          WHERE v.planned_date BETWEEN $1 AND $2
            AND ($3::uuid[] IS NULL OR v.user_id = ANY($3::uuid[]))
        UNION
        SELECT a.user_id, %3$s, NULL::text FROM public.attendance a
         WHERE a.date BETWEEN $1 AND $2
           AND ($3::uuid[] IS NULL OR a.user_id = ANY($3::uuid[]))
           AND NOT EXISTS (SELECT 1 FROM sold s WHERE s.user_id = a.user_id)
           AND NOT EXISTS (
             SELECT 1 FROM public.visits v3
             WHERE v3.user_id = a.user_id AND v3.planned_date BETWEEN $1 AND $2)
        UNION
        -- Full roster: active profiles with no activity at all in the period.
        SELECT pr.id, NULL::date, NULL::text FROM public.profiles pr
         WHERE pr.is_active
           AND ($3::uuid[] IS NULL OR pr.id = ANY($3::uuid[]))
           AND NOT EXISTS (SELECT 1 FROM touched t WHERE t.user_id = pr.id) ),
      ord AS (
        SELECT o.user_id, %1$s AS day, %4$s AS beat, COUNT(DISTINCT o.id) AS orders,
               COALESCE(SUM(public.order_line_kg(oi.quantity, oi.unit)),0)::numeric AS quantity,
               COALESCE(AVG(oi.rate),0)::numeric(14,2) AS rate,
               COALESCE(SUM(oi.quantity*oi.rate),0)::numeric(14,2) AS revenue,
               COUNT(DISTINCT o.retailer_id) FILTER (
                 WHERE fo.first_dt BETWEEN $1 AND $2 AND fo.first_dt = o.order_date::date) AS new_retailers
        FROM public.orders o JOIN public.order_items oi ON oi.order_id = o.id
        LEFT JOIN public.beats b ON b.beat_id = o.beat_id
        LEFT JOIN first_order fo ON fo.retailer_id = o.retailer_id
        WHERE o.order_date::date BETWEEN $1 AND $2 AND o.cancelled_at IS NULL AND o.status NOT IN ('cancelled','replaced')
          AND ($3::uuid[] IS NULL OR o.user_id = ANY($3::uuid[]))
          AND ($4::uuid IS NULL OR o.distributor_id = $4::uuid) GROUP BY 1,2,3 ),
      vis AS (
        SELECT v.user_id, %2$s AS day, %8$s AS beat,
               COUNT(*) AS planned_visits,
               COUNT(*) FILTER (WHERE v.status='productive') AS productive,
               COUNT(*) FILTER (WHERE v.status='unproductive') AS unproductive,
               COUNT(*) FILTER (WHERE v.status='planned') AS pending
        FROM public.visits v
        LEFT JOIN public.retailers rt ON rt.id = v.retailer_id
        LEFT JOIN public.beats vb ON vb.beat_id = NULLIF(rt.beat_id,'')
        WHERE v.planned_date BETWEEN $1 AND $2
          AND ($3::uuid[] IS NULL OR v.user_id = ANY($3::uuid[])) GROUP BY 1,2,3 ),
      beat_aov AS (
        SELECT COALESCE(o.beat_name_snapshot, b2.beat_name) AS beat,
               round(avg(ls.line_sum), 2) AS aov
        FROM public.orders o
        LEFT JOIN public.beats b2 ON b2.beat_id = o.beat_id
        -- The beat benchmark is built the same way revenue is: from the order
        -- lines, before tax. Averaging o.total_amount compared a net AOV against
        -- a gross beat average, understating every aov_vs_beat_pct by the GST rate.
        JOIN LATERAL (SELECT SUM(oi.quantity * oi.rate) AS line_sum
                      FROM public.order_items oi WHERE oi.order_id = o.id) ls ON TRUE
        WHERE o.beat_id IS NOT NULL
          AND o.cancelled_at IS NULL
          AND o.status NOT IN ('cancelled','replaced')
          AND o.order_date <= $2
          AND COALESCE(o.beat_name_snapshot, b2.beat_name) IS NOT NULL
        GROUP BY 1
      )
      SELECT to_jsonb(t) FROM (
        SELECT %5$s
          COALESCE(SUM(ord.quantity),0)::numeric AS quantity,
          COALESCE(AVG(ord.rate),0)::numeric(14,2) AS rate,
          COALESCE(SUM(ord.revenue),0)::numeric(14,2) AS revenue,
          COALESCE(SUM(ord.orders),0) AS orders,
          COALESCE(SUM(ord.new_retailers),0) AS new_retailers,
          COALESCE(SUM(vis.productive),0) AS productive,
          COALESCE(SUM(vis.unproductive),0) AS unproductive,
          COALESCE(SUM(vis.pending),0) AS pending,
          COALESCE(SUM(vis.planned_visits),0) AS planned_visits,
          MAX(bav.aov) AS beat_avg_order_value,
          CASE WHEN COALESCE(SUM(vis.planned_visits),0) > 0
               THEN round(100.0 * COALESCE(SUM(vis.productive),0)
                          / SUM(vis.planned_visits), 1)
               ELSE 0 END::numeric(6,1) AS productivity_pct,
          GREATEST(0, COALESCE(SUM(vis.planned_visits),0)
                      - COALESCE(SUM(vis.productive),0)
                      - COALESCE(SUM(vis.unproductive),0)) AS not_visited,
          CASE WHEN COALESCE(SUM(ord.orders),0) > 0
               THEN round(COALESCE(SUM(ord.revenue),0) / SUM(ord.orders), 2)
               ELSE 0 END::numeric(14,2) AS drop_size,
          CASE WHEN COALESCE(SUM(SUM(ord.revenue)) OVER (), 0) > 0
               THEN round(100.0 * COALESCE(SUM(ord.revenue),0)
                          / SUM(SUM(ord.revenue)) OVER (), 1)
               ELSE 0 END::numeric(6,1) AS revenue_share,
          CASE WHEN COALESCE(MAX(bav.aov), 0) > 0 AND COALESCE(SUM(ord.orders),0) > 0
               -- The whole period's takings on this beat against what ONE
               -- typical order on it is worth: a reading of 300 is three such
               -- orders. Not divided by the order count, so it rises with how
               -- many orders were written as well as how large each one was.
               THEN round(100.0 * COALESCE(SUM(ord.revenue),0)
                          / MAX(bav.aov), 1)
               -- Widened from numeric(8,1): a total multiplied by 100 overflows
               -- eight digits on rows whose line values are inflated.
               ELSE NULL END::numeric(12,1) AS aov_vs_beat_pct
        FROM base LEFT JOIN public.profiles pr ON pr.id = base.user_id
        LEFT JOIN ord ON ord.user_id = base.user_id
                     AND ord.day IS NOT DISTINCT FROM base.day
                     AND ord.beat IS NOT DISTINCT FROM base.beat
        LEFT JOIN vis ON vis.user_id = base.user_id
                     AND vis.day IS NOT DISTINCT FROM base.day
                     AND vis.beat IS NOT DISTINCT FROM base.beat
        LEFT JOIN beat_aov bav ON bav.beat = base.beat
        GROUP BY %6$s ORDER BY %7$s LIMIT 2000 ) t
    $SQL$,
      CASE WHEN v_by_day  THEN 'o.order_date::date' ELSE 'NULL::date' END,
      CASE WHEN v_by_day  THEN 'v.planned_date'     ELSE 'NULL::date' END,
      CASE WHEN v_by_day  THEN 'a.date'             ELSE 'NULL::date' END,
      CASE WHEN v_by_beat THEN 'COALESCE(o.beat_name_snapshot, b.beat_name)' ELSE 'NULL::text' END,
      v_dim_sql, v_group_sql, v_order_sql,
      CASE WHEN v_by_beat THEN 'vb.beat_name' ELSE 'NULL::text' END);

    FOR v_rec IN EXECUTE v_sql USING v_date_from, v_date_to, v_user_ids, v_distributor
    LOOP RETURN NEXT v_rec; END LOOP;
    RETURN;
  END IF;

  FOR v_i IN 1..array_length(v_dims,1) LOOP
    v_dim_sql := v_dim_sql || format('%s AS %I, ',
      CASE v_dims[v_i]
        WHEN 'beat' THEN 'COALESCE(o.beat_name_snapshot, b.beat_name, ''—'')'
        WHEN 'retailer' THEN 'COALESCE(o.retailer_name,''—'')'
        WHEN 'distributor' THEN 'COALESCE(o.distributor_name,''—'')'
        WHEN 'product' THEN 'COALESCE(oi.product_name,''—'')'
        WHEN 'category' THEN 'COALESCE(oi.category,''—'')'
        WHEN 'uom' THEN 'COALESCE(oi.uom_code,''—'')'
        WHEN 'order_date' THEN 'o.order_date::date::text'
        WHEN 'date' THEN 'o.order_date::date::text'
        WHEN 'status' THEN 'COALESCE(o.status,''—'')'
        ELSE 'COALESCE(p.full_name, p.username, ''Unknown'')' END, v_aliases[v_i]);
    v_group_sql := v_group_sql || v_i::text || ',';
  END LOOP;
  v_group_sql := rtrim(v_group_sql, ',');
  v_sql := format($SQL$
    WITH first_order AS (
      SELECT retailer_id, MIN(order_date::date) AS first_dt FROM public.orders
      WHERE cancelled_at IS NULL AND status NOT IN ('cancelled','replaced')
        AND ($3::uuid[] IS NULL OR user_id = ANY($3::uuid[]))
        AND ($4::uuid IS NULL OR distributor_id = $4::uuid) GROUP BY retailer_id )
    SELECT to_jsonb(t) FROM ( SELECT %s
        COALESCE(SUM(public.order_line_kg(oi.quantity, oi.unit)),0)::numeric AS quantity,
        COALESCE(AVG(oi.rate),0)::numeric(14,2) AS rate,
        COALESCE(SUM(oi.quantity*oi.rate),0)::numeric(14,2) AS revenue,
        COUNT(DISTINCT o.id) AS orders,
        COUNT(DISTINCT o.retailer_id) FILTER (
          WHERE fo.first_dt BETWEEN $1 AND $2 AND fo.first_dt = o.order_date::date) AS new_retailers
      FROM public.orders o JOIN public.order_items oi ON oi.order_id = o.id
      LEFT JOIN public.profiles p ON p.id = o.user_id
      LEFT JOIN public.beats b ON b.beat_id = o.beat_id
      LEFT JOIN first_order fo ON fo.retailer_id = o.retailer_id
      WHERE o.order_date::date BETWEEN $1 AND $2
        AND o.cancelled_at IS NULL AND o.status NOT IN ('cancelled','replaced')
        AND ($3::uuid[] IS NULL OR o.user_id = ANY($3::uuid[]))
        AND ($4::uuid IS NULL OR o.distributor_id = $4::uuid)
      GROUP BY %s ORDER BY %s LIMIT 2000 ) t
  $SQL$, v_dim_sql, v_group_sql, v_order_plain);
  FOR v_rec IN EXECUTE v_sql USING v_date_from, v_date_to, v_user_ids, v_distributor
  LOOP RETURN NEXT v_rec; END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_field_activity_report(p_layout text, p_rows text, p_columns text, p_values text[], p_filters jsonb, p_row_keys text[] DEFAULT NULL::text[])
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_date_from  DATE := COALESCE((p_filters->>'date_from')::DATE, CURRENT_DATE - 30);
  v_date_to    DATE := COALESCE((p_filters->>'date_to')::DATE,   CURRENT_DATE);
  v_scope_user UUID := NULLIF(p_filters->>'scope_user_id','')::UUID;
  v_zero_only  BOOLEAN := COALESCE((p_filters->>'zero_sales_only')::boolean, false);
  v_user_ids   UUID[];
  v_rec        JSONB;
BEGIN
  IF v_scope_user IS NOT NULL THEN
    BEGIN
      SELECT ARRAY(SELECT s.subordinate_user_id FROM public.get_all_subordinates(v_scope_user) s) || v_scope_user
        INTO v_user_ids;
    EXCEPTION WHEN OTHERS THEN
      v_user_ids := ARRAY[v_scope_user];
    END;
  END IF;

  -- Report audience: narrow to the selected users and/or drop inactive ones.
  -- Only ever narrows -- the hierarchy scope above is a hard ceiling, so a
  -- report author cannot widen what a recipient sees. Evaluated on every run,
  -- so someone deactivated since the subscription was created drops out here.
  v_user_ids := public.report_apply_audience(v_user_ids, p_filters);


  FOR v_rec IN
    WITH base AS (
      SELECT user_id FROM public.attendance
        WHERE date BETWEEN v_date_from AND v_date_to
          AND (v_user_ids IS NULL OR user_id = ANY(v_user_ids))
      UNION
      SELECT user_id FROM public.visits
        WHERE planned_date BETWEEN v_date_from AND v_date_to
          AND (v_user_ids IS NULL OR user_id = ANY(v_user_ids))
      UNION
      SELECT user_id FROM public.orders
        WHERE order_date::date BETWEEN v_date_from AND v_date_to
          AND cancelled_at IS NULL AND status NOT IN ('cancelled','replaced')
          AND (v_user_ids IS NULL OR user_id = ANY(v_user_ids))
    ),
    att AS (
      SELECT user_id, ROUND(SUM(total_hours)::numeric, 2) AS hours
      FROM public.attendance
      WHERE date BETWEEN v_date_from AND v_date_to GROUP BY user_id
    ),
    vis AS (
      SELECT user_id,
             COUNT(*)                                          AS visits,
             COUNT(*) FILTER (WHERE status = 'productive')      AS productive,
             COUNT(*) FILTER (WHERE status = 'unproductive')    AS unproductive,
             COUNT(*) FILTER (WHERE status = 'planned')         AS pending
      FROM public.visits
      WHERE planned_date BETWEEN v_date_from AND v_date_to GROUP BY user_id
    ),
    ord AS (
      SELECT o.user_id,
             COUNT(DISTINCT o.id)                                  AS orders,
             COALESCE(SUM(public.order_line_kg(oi.quantity, oi.unit)),0)::numeric                 AS quantity,
             COALESCE(SUM(oi.quantity * oi.rate),0)::numeric(14,2) AS revenue
      FROM public.orders o
      JOIN public.order_items oi ON oi.order_id = o.id
      WHERE o.order_date::date BETWEEN v_date_from AND v_date_to
        AND o.cancelled_at IS NULL AND o.status NOT IN ('cancelled','replaced')
      GROUP BY o.user_id
    ),
    bts AS (
      SELECT user_id, COUNT(DISTINCT beat_id) AS active_beats
      FROM public.beat_plans GROUP BY user_id
    ),
    lastord AS (
      SELECT user_id, MAX(order_date)::date AS last_order_date
      FROM public.orders WHERE cancelled_at IS NULL GROUP BY user_id
    )
    SELECT to_jsonb(t) FROM (
      SELECT
        COALESCE(pr.full_name, pr.username, 'Unknown')  AS team_member,
        COALESCE(a.hours, 0)::numeric                   AS hours,
        COALESCE(v.visits, 0)                           AS visits,
        COALESCE(v.productive, 0)                       AS productive,
        COALESCE(v.unproductive, 0)                     AS unproductive,
        COALESCE(v.pending, 0)                          AS pending,
        COALESCE(bt.active_beats, 0)                    AS active_beats,
        COALESCE(lo.last_order_date::text, 'never')     AS last_order,
        COALESCE(o.orders, 0)                           AS orders,
        COALESCE(o.quantity, 0)::numeric                AS quantity,
        COALESCE(o.revenue, 0)::numeric(14,2)           AS revenue
      FROM base b
      LEFT JOIN public.profiles pr ON pr.id = b.user_id
      LEFT JOIN att a     ON a.user_id  = b.user_id
      LEFT JOIN vis v     ON v.user_id  = b.user_id
      LEFT JOIN ord o     ON o.user_id  = b.user_id
      LEFT JOIN bts bt    ON bt.user_id = b.user_id
      LEFT JOIN lastord lo ON lo.user_id = b.user_id
      WHERE (NOT v_zero_only OR COALESCE(o.orders, 0) = 0)
      ORDER BY COALESCE(o.revenue,0) DESC, COALESCE(a.hours,0) DESC
      LIMIT 2000
    ) t
  LOOP RETURN NEXT v_rec; END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_destructive_ddl()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  q text;
BEGIN
  -- Deliberate, explicit opt-in bypasses the guard.
  IF coalesce(current_setting('app.allow_destructive', true), '') = 'on' THEN
    RETURN;
  END IF;

  IF tg_tag = 'DROP TABLE' THEN
    RAISE EXCEPTION 'BLOCKED: DROP TABLE is disabled on this database.'
      USING ERRCODE = '42501',
            HINT = 'Intentional? Run  SET LOCAL app.allow_destructive = ''on'';  in the same transaction, then retry. Never use the Dashboard Table Editor delete button.';
  END IF;

  IF tg_tag = 'ALTER TABLE' THEN
    q := lower(coalesce(current_query(), ''));

    IF q ~ '\mdrop\s+column\M' THEN
      RAISE EXCEPTION 'BLOCKED: ALTER TABLE ... DROP COLUMN is disabled on this database.'
        USING ERRCODE = '42501',
              HINT = 'Intentional? Run  SET LOCAL app.allow_destructive = ''on'';  in the same transaction, then retry.';
    END IF;

    IF q ~ '\mrename\s+(column|to|constraint)\M' THEN
      RAISE EXCEPTION 'BLOCKED: ALTER TABLE ... RENAME is disabled on this database.'
        USING ERRCODE = '42501',
              HINT = 'Renaming a live column silently breaks every query using the old name (see products.rate -> price, prod, 27 Jul). Intentional? SET LOCAL app.allow_destructive = ''on''; then retry.';
    END IF;
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.report_system_admins(p_user_ids uuid[])
 RETURNS TABLE(user_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT u
  FROM unnest(COALESCE(p_user_ids, ARRAY[]::uuid[])) AS u
  WHERE public.is_system_admin(u);
$function$;
CREATE OR REPLACE FUNCTION public.report_can_view_user(_viewer uuid, _target uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT _viewer = _target OR public.is_subordinate_of(_viewer, _target);
$function$;
CREATE OR REPLACE FUNCTION public.guard_retailer_gps_coordinates()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF (NEW.latitude IS NOT NULL AND (NEW.latitude < -90 OR NEW.latitude > 90))
     OR (NEW.longitude IS NOT NULL AND (NEW.longitude < -180 OR NEW.longitude > 180))
  THEN
    INSERT INTO public.data_health_log (check_name, anomaly_count, sample_ids, checked_at)
    VALUES (
      'invalid_gps_coordinates_on_retailer_write',
      1,
      ARRAY[format('retailer_id=%s name=%s lat=%s lng=%s', NEW.id, NEW.name, NEW.latitude, NEW.longitude)],
      now()
    );
    NEW.latitude := NULL;
    NEW.longitude := NULL;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.capture_db_health_snapshot(p_source text DEFAULT 'manual'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '30s'
AS $function$
DECLARE v_id uuid;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.user_has_permission(auth.uid(), 'admin_db_health', 'can_read') THEN
    RAISE EXCEPTION 'Your profile does not have permission to capture a DB health snapshot';
  END IF;
  SELECT public._capture_db_health_snapshot_impl(p_source) INTO v_id;
  RETURN v_id;
END $function$;
CREATE OR REPLACE FUNCTION public.get_db_health_overview()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH latest AS (SELECT * FROM db_health_snapshots ORDER BY captured_at DESC LIMIT 1),
       prev AS (SELECT * FROM db_health_snapshots
                WHERE captured_at < (SELECT captured_at FROM latest)
                ORDER BY captured_at DESC LIMIT 1)
  SELECT jsonb_build_object(
    'snapshot_id',        l.id,
    'captured_at',        l.captured_at,
    'source',             l.source,
    'previous_at',        p.captured_at,
    'db_size_bytes',      l.db_size_bytes,
    'total_row_estimate', l.total_row_estimate,
    'metrics', jsonb_build_array(
      jsonb_build_object('key','tables',          'label','Tables',            'value',l.table_count,              'delta',l.table_count              - p.table_count),
      jsonb_build_object('key','columns',         'label','Columns',           'value',l.column_count,             'delta',l.column_count             - p.column_count),
      jsonb_build_object('key','views',           'label','Views',             'value',l.view_count,               'delta',l.view_count               - p.view_count),
      jsonb_build_object('key','policies',        'label','RLS Policies',      'value',l.rls_policy_count,         'delta',l.rls_policy_count         - p.rls_policy_count),
      jsonb_build_object('key','rls_enabled',     'label','RLS-enabled Tables','value',l.rls_enabled_table_count,  'delta',l.rls_enabled_table_count  - p.rls_enabled_table_count),
      jsonb_build_object('key','rls_disabled',    'label','RLS-DISABLED Tables','value',l.rls_disabled_table_count,'delta',l.rls_disabled_table_count - p.rls_disabled_table_count),
      jsonb_build_object('key','functions',       'label','Functions',         'value',l.function_count,           'delta',l.function_count           - p.function_count),
      jsonb_build_object('key','triggers',        'label','Triggers',          'value',l.trigger_count,            'delta',l.trigger_count            - p.trigger_count),
      jsonb_build_object('key','indexes',         'label','Indexes',           'value',l.index_count,              'delta',l.index_count              - p.index_count),
      jsonb_build_object('key','foreign_keys',    'label','Foreign Keys',      'value',l.foreign_key_count,        'delta',l.foreign_key_count        - p.foreign_key_count),
      jsonb_build_object('key','enums',           'label','Enum Types',        'value',l.enum_count,               'delta',l.enum_count               - p.enum_count),
      jsonb_build_object('key','sequences',       'label','Sequences',         'value',l.sequence_count,           'delta',l.sequence_count           - p.sequence_count),
      jsonb_build_object('key','extensions',      'label','Extensions',        'value',l.extension_count,          'delta',l.extension_count          - p.extension_count),
      jsonb_build_object('key','cron_jobs',       'label','Cron Jobs',         'value',l.cron_job_count,           'delta',l.cron_job_count           - p.cron_job_count),
      jsonb_build_object('key','cron_jobs_active','label','Cron Jobs Active',  'value',l.cron_job_active_count,    'delta',l.cron_job_active_count    - p.cron_job_active_count)
    ))
  FROM latest l LEFT JOIN prev p ON true;
$function$;
CREATE OR REPLACE FUNCTION public.get_db_health_trend(p_days integer DEFAULT 30)
 RETURNS TABLE(captured_at timestamp with time zone, source text, table_count integer, column_count integer, rls_policy_count integer, rls_disabled_table_count integer, function_count integer, trigger_count integer, index_count integer, cron_job_count integer, db_size_bytes bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT s.captured_at, s.source, s.table_count, s.column_count,
         s.rls_policy_count, s.rls_disabled_table_count, s.function_count,
         s.trigger_count, s.index_count, s.cron_job_count, s.db_size_bytes
  FROM db_health_snapshots s
  WHERE s.captured_at >= now() - make_interval(days => GREATEST(p_days,1))
  ORDER BY s.captured_at;
$function$;
CREATE OR REPLACE FUNCTION public.get_db_health_drift(p_days integer DEFAULT 7)
 RETURNS TABLE(change_type text, object_type text, parent_name text, object_name text, detail_before jsonb, detail_after jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH cur AS (SELECT id, captured_at FROM db_health_snapshots ORDER BY captured_at DESC LIMIT 1),
       base AS (SELECT id FROM db_health_snapshots
                WHERE captured_at <= (SELECT captured_at FROM cur) - make_interval(days => GREATEST(p_days,0))
                  AND id <> (SELECT id FROM cur)
                ORDER BY captured_at DESC LIMIT 1),
       ok AS (SELECT EXISTS(SELECT 1 FROM base) AS has_base),
       b AS (SELECT o.* FROM db_health_objects o, ok
             WHERE ok.has_base AND o.snapshot_id = (SELECT id FROM base)),
       c AS (SELECT o.* FROM db_health_objects o, ok
             WHERE ok.has_base AND o.snapshot_id = (SELECT id FROM cur))
  SELECT 'removed', b.object_type, b.parent_name, b.object_name, b.detail, NULL::jsonb
  FROM b LEFT JOIN c
    ON c.object_type=b.object_type AND c.object_name=b.object_name
   AND c.parent_name IS NOT DISTINCT FROM b.parent_name
  WHERE c.id IS NULL
  UNION ALL
  SELECT 'added', c.object_type, c.parent_name, c.object_name, NULL::jsonb, c.detail
  FROM c LEFT JOIN b
    ON b.object_type=c.object_type AND b.object_name=c.object_name
   AND b.parent_name IS NOT DISTINCT FROM c.parent_name
  WHERE b.id IS NULL
  UNION ALL
  SELECT 'modified', c.object_type, c.parent_name, c.object_name, b.detail, c.detail
  FROM c JOIN b
    ON b.object_type=c.object_type AND b.object_name=c.object_name
   AND b.parent_name IS NOT DISTINCT FROM c.parent_name
  WHERE c.object_type IN ('column','policy','trigger','cron_job','function')
    AND b.detail IS DISTINCT FROM c.detail
  ORDER BY 1,2,3,4;
$function$;
CREATE OR REPLACE FUNCTION public.get_db_health_object_history(p_object_type text, p_object_name text, p_parent_name text DEFAULT NULL::text, p_days integer DEFAULT 90)
 RETURNS TABLE(captured_at timestamp with time zone, present boolean, detail jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT s.captured_at,
         (o.id IS NOT NULL) AS present,
         o.detail
  FROM db_health_snapshots s
  LEFT JOIN db_health_objects o
    ON  o.snapshot_id = s.id
    AND o.object_type = p_object_type
    AND o.object_name = p_object_name
    AND (p_parent_name IS NULL OR o.parent_name = p_parent_name)
  WHERE s.captured_at >= now() - make_interval(days => GREATEST(p_days,1))
  ORDER BY s.captured_at;
$function$;
CREATE OR REPLACE FUNCTION public.prune_db_health_snapshots(p_keep_days integer DEFAULT 120)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_deleted integer;
BEGIN
  WITH gone AS (
    DELETE FROM db_health_snapshots
    WHERE captured_at < now() - make_interval(days => GREATEST(p_keep_days,7))
    RETURNING 1)
  SELECT count(*) INTO v_deleted FROM gone;
  RETURN v_deleted;
END $function$;
CREATE OR REPLACE FUNCTION public._capture_db_health_snapshot_impl(p_source text DEFAULT 'manual'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_id uuid;
BEGIN
  INSERT INTO public.db_health_snapshots(source, captured_by)
  VALUES (COALESCE(NULLIF(p_source,''), 'manual'), auth.uid())
  RETURNING id INTO v_id;

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,object_name,detail)
  SELECT v_id,'table',n.nspname,c.relname,
         jsonb_build_object('rls_enabled',c.relrowsecurity,
                            'row_estimate',GREATEST(c.reltuples,0)::bigint,
                            'size_bytes',pg_total_relation_size(c.oid))
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind='r';

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,object_name,detail)
  SELECT v_id,'view',n.nspname,c.relname,jsonb_build_object('materialized',c.relkind='m')
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('v','m');

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,parent_name,object_name,detail)
  SELECT v_id,'column',c.table_schema,c.table_name,c.column_name,
         jsonb_build_object('data_type',c.data_type,'is_nullable',c.is_nullable,
                            'column_default',c.column_default,'ordinal',c.ordinal_position)
  FROM information_schema.columns c WHERE c.table_schema='public';

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,parent_name,object_name,detail)
  SELECT v_id,'policy',p.schemaname,p.tablename,p.policyname,
         jsonb_build_object('cmd',p.cmd,'permissive',p.permissive,'roles',p.roles,
                            'qual',p.qual,'with_check',p.with_check)
  FROM pg_policies p WHERE p.schemaname='public';

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,object_name,detail)
  SELECT v_id,'function',n.nspname,p.oid::regprocedure::text,
         jsonb_build_object('security_definer',p.prosecdef,'language',l.lanname,'kind',p.prokind)
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  JOIN pg_language l ON l.oid=p.prolang WHERE n.nspname='public';

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,parent_name,object_name,detail)
  SELECT v_id,'trigger',n.nspname,c.relname,t.tgname,jsonb_build_object('enabled',t.tgenabled)
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE NOT t.tgisinternal AND n.nspname='public';

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,parent_name,object_name,detail)
  SELECT v_id,'index',i.schemaname,i.tablename,i.indexname,jsonb_build_object('definition',i.indexdef)
  FROM pg_indexes i WHERE i.schemaname='public';

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,parent_name,object_name,detail)
  SELECT v_id,'foreign_key',n.nspname,c.relname,con.conname,
         jsonb_build_object('definition',pg_get_constraintdef(con.oid))
  FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE con.contype='f' AND n.nspname='public';

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,object_name,detail)
  SELECT v_id,'enum',n.nspname,t.typname,
         jsonb_build_object('labels',(SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder)
                                      FROM pg_enum e WHERE e.enumtypid=t.oid))
  FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
  WHERE t.typtype='e' AND n.nspname='public';

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,object_name,detail)
  SELECT v_id,'sequence',n.nspname,c.relname,'{}'::jsonb
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind='S';

  INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,object_name,detail)
  SELECT v_id,'extension',COALESCE(n.nspname,'-'),e.extname,jsonb_build_object('version',e.extversion)
  FROM pg_extension e LEFT JOIN pg_namespace n ON n.oid=e.extnamespace;

  BEGIN
    INSERT INTO public.db_health_objects(snapshot_id,object_type,object_schema,object_name,detail)
    SELECT v_id,'cron_job','cron',j.jobname,
           jsonb_build_object('schedule',j.schedule,'active',j.active,'command',j.command)
    FROM cron.job j;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'db_health: cron.job not readable (%)', SQLERRM;
  END;

  UPDATE public.db_health_snapshots s SET
    table_count              = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='table'),
    view_count               = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='view'),
    column_count             = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='column'),
    rls_policy_count         = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='policy'),
    rls_enabled_table_count  = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='table' AND (o.detail->>'rls_enabled')::boolean),
    rls_disabled_table_count = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='table' AND NOT (o.detail->>'rls_enabled')::boolean),
    function_count           = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='function'),
    trigger_count            = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='trigger'),
    index_count              = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='index'),
    foreign_key_count        = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='foreign_key'),
    enum_count               = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='enum'),
    sequence_count           = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='sequence'),
    extension_count          = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='extension'),
    cron_job_count           = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='cron_job'),
    cron_job_active_count    = (SELECT count(*) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='cron_job' AND (o.detail->>'active')::boolean),
    total_row_estimate       = (SELECT COALESCE(sum((o.detail->>'row_estimate')::bigint),0) FROM db_health_objects o WHERE o.snapshot_id=v_id AND o.object_type='table'),
    db_size_bytes            = pg_database_size(current_database())
  WHERE s.id=v_id;

  RETURN v_id;
END $function$;
REVOKE ALL ON FUNCTION public._capture_db_health_snapshot_impl(p_source text) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.get_retailer_invoices(p_retailer_id uuid)
 RETURNS TABLE(invoice_id uuid, invoice_number text, invoice_date timestamp with time zone, total_amount numeric, status text, order_id uuid, order_status text, storage_path text, has_pdf boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.can_view_retailer_ledger(p_retailer_id) THEN
    RAISE EXCEPTION 'Your profile does not have permission to view this payment history';
  END IF;

  RETURN QUERY
  SELECT i.id, i.invoice_number, i.created_at, i.total_amount, i.status,
         o.id, o.status,
         'invoice-'||i.invoice_number||'.pdf',
         public.invoice_pdf_exists('invoice-'||i.invoice_number||'.pdf')
  FROM invoices i
  JOIN orders o ON o.id = i.order_id
  WHERE o.retailer_id = p_retailer_id
  ORDER BY i.created_at DESC;
END $function$;
CREATE OR REPLACE FUNCTION public.invoice_pdf_exists(p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM storage.objects
                 WHERE bucket_id='invoices' AND name = p_path);
$function$;
CREATE OR REPLACE FUNCTION public.can_view_retailer_ledger(p_retailer_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    -- administrators / credit managers
    public.is_system_admin(auth.uid())
    OR public.user_has_permission(auth.uid(), 'admin_credit_mgmt', 'can_read')
    -- or a genuine working relationship with this retailer
    OR EXISTS (SELECT 1 FROM public.retailers r
               WHERE r.id = p_retailer_id
                 AND (r.user_id = auth.uid()
                      OR public.user_has_beat_access(auth.uid(), r.beat_id)))
    OR EXISTS (SELECT 1 FROM public.visits v
               WHERE v.retailer_id = p_retailer_id AND v.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.orders o
               WHERE o.retailer_id = p_retailer_id AND o.user_id = auth.uid());
$function$;
CREATE OR REPLACE FUNCTION public._sales_cmp_orders(p_from date, p_to date, p_filters jsonb DEFAULT '{}'::jsonb, p_include_cancelled boolean DEFAULT false)
 RETURNS TABLE(order_id uuid, retailer_id uuid, user_id uuid, beat_id text, order_date date, total_amount numeric, is_credit_order boolean, credit_pending_amount numeric, status text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT o.id, o.retailer_id, o.user_id, o.beat_id, o.order_date,
         COALESCE(o.total_amount,0), COALESCE(o.is_credit_order,false),
         COALESCE(o.credit_pending_amount,0), o.status
  FROM public.orders o
  LEFT JOIN public.retailers r ON r.id = o.retailer_id
  WHERE o.order_date >= p_from
    AND o.order_date <= p_to
    AND (p_include_cancelled OR COALESCE(o.status,'') NOT IN ('cancelled','replaced'))
    -- Every filter is "absent means all". Absent = key missing, null, or [].
    AND (p_filters->'user_ids'      IS NULL OR jsonb_array_length(p_filters->'user_ids') = 0
         OR o.user_id::text     IN (SELECT jsonb_array_elements_text(p_filters->'user_ids')))
    AND (p_filters->'beat_ids'      IS NULL OR jsonb_array_length(p_filters->'beat_ids') = 0
         OR COALESCE(o.beat_id, r.beat_id) IN (SELECT jsonb_array_elements_text(p_filters->'beat_ids')))
    AND (p_filters->'territory_ids' IS NULL OR jsonb_array_length(p_filters->'territory_ids') = 0
         OR r.territory_id::text IN (SELECT jsonb_array_elements_text(p_filters->'territory_ids')))
    AND (p_filters->'retailer_ids'  IS NULL OR jsonb_array_length(p_filters->'retailer_ids') = 0
         OR o.retailer_id::text IN (SELECT jsonb_array_elements_text(p_filters->'retailer_ids')))
    AND (p_filters->'retail_types'  IS NULL OR jsonb_array_length(p_filters->'retail_types') = 0
         OR r.retail_type       IN (SELECT jsonb_array_elements_text(p_filters->'retail_types')))
    -- channel: 'field' = ordinary retailer orders, 'counter' = counter sales.
    AND (COALESCE(p_filters->>'channel','all') = 'all'
         OR (p_filters->>'channel' = 'counter' AND o.counter_customer_id IS NOT NULL)
         OR (p_filters->>'channel' = 'field'   AND o.counter_customer_id IS NULL))
    -- category filters on the line, so keep only orders carrying that category.
    AND (p_filters->'categories' IS NULL OR jsonb_array_length(p_filters->'categories') = 0
         OR EXISTS (SELECT 1 FROM public.order_items oi
                     WHERE oi.order_id = o.id
                       AND oi.category IN (SELECT jsonb_array_elements_text(p_filters->'categories'))));
$function$;
CREATE OR REPLACE FUNCTION public._sales_cmp_kg(p_quantity numeric, p_unit text)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE WHEN lower(COALESCE(p_unit,'')) IN ('gram','grams','g')
              THEN COALESCE(p_quantity,0) / 1000.0
              ELSE COALESCE(p_quantity,0) END;
$function$;
CREATE OR REPLACE FUNCTION public.get_sales_comparison_summary(p_periods jsonb, p_filters jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_period jsonb;
  v_from date; v_to date; v_key text;
  m jsonb := '{}'::jsonb;
  sku jsonb := '{}'::jsonb;
  v_row record;
  v_unnamed bigint;
  v_note jsonb := '{}'::jsonb;
BEGIN
  IF NOT (public.user_has_permission(auth.uid(),'analytics_business_summary','can_read')
       OR public.user_has_permission(auth.uid(),'module_analytics','can_read')) THEN
    RAISE EXCEPTION 'Your profile does not have permission to view sales analytics';
  END IF;

  IF p_periods IS NULL OR jsonb_array_length(p_periods) = 0 THEN
    RAISE EXCEPTION 'At least one period is required';
  END IF;

  FOR v_period IN SELECT * FROM jsonb_array_elements(p_periods) LOOP
    v_key  := v_period->>'key';
    v_from := (v_period->>'from')::date;
    v_to   := (v_period->>'to')::date;

    SELECT
      COALESCE(SUM(o.total_amount),0)                                   AS order_value,
      COALESCE(SUM(li.kg),0)                                            AS volume_kg,
      count(*)                                                          AS orders,
      COALESCE(SUM(li.lines),0)                                         AS line_items,
      COALESCE(AVG(o.total_amount),0)                                   AS avg_order_value,
      count(DISTINCT o.retailer_id)                                     AS retailers_billed,
      count(DISTINCT o.user_id)                                         AS active_reps,
      COALESCE(SUM(o.total_amount) FILTER (WHERE o.is_credit_order),0)  AS credit_sales,
      COALESCE(SUM(o.total_amount) FILTER (WHERE NOT o.is_credit_order),0) AS cash_sales,
      COALESCE(SUM(o.credit_pending_amount),0)                          AS unpaid_on_orders,
      COALESCE(SUM(li.kg_cheap),0)                                      AS kg_under_250,
      COALESCE(SUM(li.unnamed),0)                                       AS unnamed_lines
    INTO v_row
    FROM public._sales_cmp_orders(v_from, v_to, p_filters) o
    LEFT JOIN LATERAL (
      SELECT SUM(public._sales_cmp_kg(oi.quantity, oi.unit)) AS kg,
             count(*)                                         AS lines,
             SUM(public._sales_cmp_kg(oi.quantity, oi.unit))
               FILTER (WHERE oi.total / NULLIF(public._sales_cmp_kg(oi.quantity, oi.unit),0) < 250) AS kg_cheap,
             count(*) FILTER (WHERE COALESCE(oi.product_name,'') = '')  AS unnamed
      FROM public.order_items oi WHERE oi.order_id = o.order_id
    ) li ON true;

    v_unnamed := v_row.unnamed_lines;

    m := m
      || jsonb_build_object('order_value',      COALESCE(m->'order_value','{}') || jsonb_build_object(v_key, round(v_row.order_value,2)))
      || jsonb_build_object('volume_kg',        COALESCE(m->'volume_kg','{}') || jsonb_build_object(v_key, round(v_row.volume_kg,2)))
      || jsonb_build_object('orders',           COALESCE(m->'orders','{}') || jsonb_build_object(v_key, v_row.orders))
      || jsonb_build_object('line_items',       COALESCE(m->'line_items','{}') || jsonb_build_object(v_key, v_row.line_items))
      || jsonb_build_object('avg_order_value',  COALESCE(m->'avg_order_value','{}') || jsonb_build_object(v_key, round(v_row.avg_order_value,2)))
      || jsonb_build_object('kg_per_order',     COALESCE(m->'kg_per_order','{}') || jsonb_build_object(v_key, round(v_row.volume_kg/NULLIF(v_row.orders,0),2)))
      || jsonb_build_object('realised_per_kg',  COALESCE(m->'realised_per_kg','{}') || jsonb_build_object(v_key, round(v_row.order_value/NULLIF(v_row.volume_kg,0),2)))
      || jsonb_build_object('volume_under_250_pct', COALESCE(m->'volume_under_250_pct','{}') || jsonb_build_object(v_key, round(100*v_row.kg_under_250/NULLIF(v_row.volume_kg,0),1)))
      || jsonb_build_object('retailers_billed', COALESCE(m->'retailers_billed','{}') || jsonb_build_object(v_key, v_row.retailers_billed))
      || jsonb_build_object('active_reps',      COALESCE(m->'active_reps','{}') || jsonb_build_object(v_key, v_row.active_reps))
      || jsonb_build_object('orders_per_rep',   COALESCE(m->'orders_per_rep','{}') || jsonb_build_object(v_key, round(v_row.orders::numeric/NULLIF(v_row.active_reps,0),1)))
      || jsonb_build_object('value_per_rep',    COALESCE(m->'value_per_rep','{}') || jsonb_build_object(v_key, round(v_row.order_value/NULLIF(v_row.active_reps,0),2)))
      || jsonb_build_object('credit_sales',     COALESCE(m->'credit_sales','{}') || jsonb_build_object(v_key, round(v_row.credit_sales,2)))
      || jsonb_build_object('cash_sales',       COALESCE(m->'cash_sales','{}') || jsonb_build_object(v_key, round(v_row.cash_sales,2)))
      || jsonb_build_object('credit_share_pct', COALESCE(m->'credit_share_pct','{}') || jsonb_build_object(v_key, round(100*v_row.credit_sales/NULLIF(v_row.order_value,0),1)))
      || jsonb_build_object('unpaid_on_orders', COALESCE(m->'unpaid_on_orders','{}') || jsonb_build_object(v_key, round(v_row.unpaid_on_orders,2)));

    m := m || jsonb_build_object('cancelled_orders',
           COALESCE(m->'cancelled_orders','{}') || jsonb_build_object(v_key,
             (SELECT count(*) FROM public._sales_cmp_orders(v_from, v_to, p_filters, true) c
               WHERE c.status = 'cancelled')));

    m := m || jsonb_build_object('new_retailers',
           COALESCE(m->'new_retailers','{}') || jsonb_build_object(v_key,
             (SELECT count(*) FROM public.retailers r
               WHERE r.created_at >= v_from::timestamptz
                 AND r.created_at < (v_to + 1)::timestamptz
                 AND (p_filters->'user_ids' IS NULL OR jsonb_array_length(p_filters->'user_ids') = 0
                      OR COALESCE(r.created_by, r.user_id)::text IN (SELECT jsonb_array_elements_text(p_filters->'user_ids'))))));

    m := m || jsonb_build_object('collections',
           COALESCE(m->'collections','{}') || jsonb_build_object(v_key,
             (SELECT round(COALESCE(SUM(c.amount),0),2) FROM public.retailer_payment_collections c
               WHERE c.collected_at >= v_from::timestamptz
                 AND c.collected_at < (v_to + 1)::timestamptz)));

    FOR v_row IN
      SELECT oi.product_name AS nm,
             SUM(public._sales_cmp_kg(oi.quantity, oi.unit)) AS kg,
             SUM(oi.total) AS val
      FROM public._sales_cmp_orders(v_from, v_to, p_filters) o
      JOIN public.order_items oi ON oi.order_id = o.order_id
      WHERE COALESCE(oi.product_name,'') <> ''
      GROUP BY oi.product_name
    LOOP
      sku := sku || jsonb_build_object(v_row.nm,
               COALESCE(sku->v_row.nm,'{}'::jsonb)
               || jsonb_build_object(v_key, round(v_row.kg,2))
               || jsonb_build_object(v_key || '_per_kg', round(v_row.val/NULLIF(v_row.kg,0),0)));
    END LOOP;

    v_note := v_note || jsonb_build_object(v_key, v_unnamed);
  END LOOP;

  RETURN jsonb_build_object(
    'periods', p_periods,
    'filters', p_filters,
    'metrics', m,
    'sku', sku,
    'unnamed_lines', v_note,
    'generated_at', now()
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.get_sales_comparison_summary(p_periods jsonb, p_filters jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_sales_comparison_summary(p_periods jsonb, p_filters jsonb) TO authenticated;
CREATE OR REPLACE FUNCTION public.get_sales_comparison_detail(p_metric text, p_from date, p_to date, p_filters jsonb DEFAULT '{}'::jsonb, p_compare_from date DEFAULT NULL::date, p_compare_to date DEFAULT NULL::date, p_limit integer DEFAULT 1000)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  cols jsonb;
  rows_out jsonb;
  n numeric := 0;
BEGIN
  IF NOT (public.user_has_permission(auth.uid(),'analytics_business_summary','can_read')
       OR public.user_has_permission(auth.uid(),'module_analytics','can_read')) THEN
    RAISE EXCEPTION 'Your profile does not have permission to view sales analytics';
  END IF;

  IF p_metric IN ('order_value','orders','avg_order_value','credit_sales','cash_sales','unpaid_on_orders','cancelled_orders') THEN
    cols := '[{"key":"order_date","label":"Date"},{"key":"retailer","label":"Retailer"},
              {"key":"rep","label":"Rep"},{"key":"beat","label":"Beat"},
              {"key":"type","label":"Type"},{"key":"status","label":"Status"},
              {"key":"pending","label":"Pending","align":"right"},
              {"key":"amount","label":"Amount","align":"right"}]'::jsonb;
    SELECT COALESCE(jsonb_agg(x ORDER BY x->>'order_date' DESC), '[]'::jsonb), count(*)
    INTO rows_out, n FROM (
      SELECT jsonb_build_object(
               'id', o.order_id, 'order_date', o.order_date,
               'retailer', COALESCE(r.name,'—'), 'rep', COALESCE(p.full_name,'—'),
               'beat', COALESCE(NULLIF(r.beat_name,''),'—'),
               'type', CASE WHEN o.is_credit_order THEN 'Credit' ELSE 'Cash' END,
               'status', o.status, 'pending', o.credit_pending_amount,
               'amount', o.total_amount) AS x
      FROM public._sales_cmp_orders(p_from, p_to, p_filters, p_metric = 'cancelled_orders') o
      LEFT JOIN public.retailers r ON r.id = o.retailer_id
      LEFT JOIN public.profiles  p ON p.id = o.user_id
      WHERE (p_metric <> 'cancelled_orders' OR o.status = 'cancelled')
        AND (p_metric <> 'credit_sales'     OR o.is_credit_order)
        AND (p_metric <> 'cash_sales'       OR NOT o.is_credit_order)
        AND (p_metric <> 'unpaid_on_orders' OR o.credit_pending_amount > 0)
      LIMIT p_limit) s;

  ELSIF p_metric IN ('volume_kg','kg_per_order','realised_per_kg','volume_under_250_pct','line_items') THEN
    cols := '[{"key":"product","label":"Product"},{"key":"orders","label":"Orders","align":"right"},
              {"key":"kg","label":"KG","align":"right"},{"key":"value","label":"Value","align":"right"},
              {"key":"per_kg","label":"₹/KG","align":"right"},{"key":"band","label":"Band"}]'::jsonb;
    SELECT COALESCE(jsonb_agg(x ORDER BY (x->>'kg')::numeric DESC), '[]'::jsonb), count(*)
    INTO rows_out, n FROM (
      SELECT jsonb_build_object(
               'product', COALESCE(NULLIF(oi.product_name,''),'(unnamed line)'),
               'orders', count(DISTINCT oi.order_id),
               'kg', round(SUM(public._sales_cmp_kg(oi.quantity, oi.unit)),2),
               'value', round(SUM(oi.total),2),
               'per_kg', round(SUM(oi.total)/NULLIF(SUM(public._sales_cmp_kg(oi.quantity, oi.unit)),0),0),
               'band', CASE WHEN SUM(oi.total)/NULLIF(SUM(public._sales_cmp_kg(oi.quantity, oi.unit)),0) < 250
                            THEN 'Bulk / HORECA' ELSE 'Core & premium' END) AS x
      FROM public._sales_cmp_orders(p_from, p_to, p_filters) o
      JOIN public.order_items oi ON oi.order_id = o.order_id
      GROUP BY COALESCE(NULLIF(oi.product_name,''),'(unnamed line)')
      HAVING (p_metric <> 'volume_under_250_pct'
              OR SUM(oi.total)/NULLIF(SUM(public._sales_cmp_kg(oi.quantity, oi.unit)),0) < 250)
      LIMIT p_limit) s;

  ELSIF p_metric = 'retailers_billed' THEN
    cols := '[{"key":"retailer","label":"Retailer"},{"key":"beat","label":"Beat"},
              {"key":"orders","label":"Orders","align":"right"},{"key":"kg","label":"KG","align":"right"},
              {"key":"value","label":"Value","align":"right"},{"key":"last_order","label":"Last order"}]'::jsonb;
    SELECT COALESCE(jsonb_agg(x ORDER BY (x->>'value')::numeric DESC), '[]'::jsonb), count(*)
    INTO rows_out, n FROM (
      SELECT jsonb_build_object(
               'id', o.retailer_id, 'retailer', COALESCE(r.name,'—'),
               'beat', COALESCE(NULLIF(r.beat_name,''),'—'),
               'orders', count(*), 'value', round(SUM(o.total_amount),2),
               'kg', round(COALESCE(SUM((SELECT SUM(public._sales_cmp_kg(oi.quantity, oi.unit))
                                          FROM public.order_items oi WHERE oi.order_id = o.order_id)),0),2),
               'last_order', max(o.order_date)) AS x
      FROM public._sales_cmp_orders(p_from, p_to, p_filters) o
      LEFT JOIN public.retailers r ON r.id = o.retailer_id
      GROUP BY o.retailer_id, r.name, r.beat_name
      LIMIT p_limit) s;

  ELSIF p_metric = 'new_retailers' THEN
    cols := '[{"key":"retailer","label":"Retailer"},{"key":"beat","label":"Beat"},
              {"key":"added_by","label":"Added by"},{"key":"added_on","label":"Added on"},
              {"key":"orders","label":"Orders since","align":"right"},
              {"key":"value","label":"Value","align":"right"}]'::jsonb;
    SELECT COALESCE(jsonb_agg(x ORDER BY x->>'added_on' DESC), '[]'::jsonb), count(*)
    INTO rows_out, n FROM (
      SELECT jsonb_build_object(
               'id', r.id, 'retailer', COALESCE(r.name,'—'),
               'beat', COALESCE(NULLIF(r.beat_name,''),'—'),
               'added_by', COALESCE(p.full_name,'Unknown'), 'added_on', r.created_at,
               'orders', COALESCE(q.c,0), 'value', COALESCE(q.v,0)) AS x
      FROM public.retailers r
      LEFT JOIN public.profiles p ON p.id = COALESCE(r.created_by, r.user_id)
      LEFT JOIN LATERAL (SELECT count(*) c, round(SUM(o2.total_amount),2) v FROM public.orders o2
                          WHERE o2.retailer_id = r.id AND COALESCE(o2.status,'') NOT IN ('cancelled','replaced')) q ON true
      WHERE r.created_at >= p_from::timestamptz AND r.created_at < (p_to + 1)::timestamptz
        AND (p_filters->'user_ids' IS NULL OR jsonb_array_length(p_filters->'user_ids') = 0
             OR COALESCE(r.created_by, r.user_id)::text IN (SELECT jsonb_array_elements_text(p_filters->'user_ids')))
      LIMIT p_limit) s;

  ELSIF p_metric IN ('active_reps','orders_per_rep','value_per_rep') THEN
    cols := '[{"key":"rep","label":"Rep"},{"key":"orders","label":"Orders","align":"right"},
              {"key":"retailers","label":"Retailers","align":"right"},
              {"key":"kg","label":"KG","align":"right"},{"key":"value","label":"Value","align":"right"},
              {"key":"aov","label":"Avg order","align":"right"}]'::jsonb;
    SELECT COALESCE(jsonb_agg(x ORDER BY (x->>'value')::numeric DESC), '[]'::jsonb), count(*)
    INTO rows_out, n FROM (
      SELECT jsonb_build_object(
               'id', o.user_id, 'rep', COALESCE(p.full_name,'—'),
               'orders', count(*), 'retailers', count(DISTINCT o.retailer_id),
               'value', round(SUM(o.total_amount),2), 'aov', round(AVG(o.total_amount),2),
               'kg', round(COALESCE(SUM((SELECT SUM(public._sales_cmp_kg(oi.quantity, oi.unit))
                                          FROM public.order_items oi WHERE oi.order_id = o.order_id)),0),2)) AS x
      FROM public._sales_cmp_orders(p_from, p_to, p_filters) o
      LEFT JOIN public.profiles p ON p.id = o.user_id
      GROUP BY o.user_id, p.full_name
      LIMIT p_limit) s;

  ELSIF p_metric = 'collections' THEN
    cols := '[{"key":"collected_at","label":"Collected"},{"key":"retailer","label":"Retailer"},
              {"key":"method","label":"Method"},{"key":"amount","label":"Amount","align":"right"}]'::jsonb;
    SELECT COALESCE(jsonb_agg(x ORDER BY x->>'collected_at' DESC), '[]'::jsonb), count(*)
    INTO rows_out, n FROM (
      SELECT jsonb_build_object('collected_at', c.collected_at, 'retailer', COALESCE(r.name,'—'),
                                'method', COALESCE(c.payment_method,'—'), 'amount', c.amount) AS x
      FROM public.retailer_payment_collections c
      LEFT JOIN public.retailers r ON r.id = c.retailer_id
      WHERE c.collected_at >= p_from::timestamptz AND c.collected_at < (p_to + 1)::timestamptz
      LIMIT p_limit) s;

  -- ---------------- problem lenses ----------------
  ELSIF p_metric IN ('retailers_declining','retailers_stopped') THEN
    IF p_compare_from IS NULL THEN
      RAISE EXCEPTION 'This view needs a comparison period';
    END IF;
    cols := '[{"key":"retailer","label":"Retailer"},{"key":"beat","label":"Beat"},
              {"key":"prev","label":"Previous","align":"right"},{"key":"curr","label":"Current","align":"right"},
              {"key":"change","label":"Change","align":"right"},{"key":"last_order","label":"Last order"}]'::jsonb;
    SELECT COALESCE(jsonb_agg(x ORDER BY (x->>'change')::numeric ASC), '[]'::jsonb), count(*)
    INTO rows_out, n FROM (
      SELECT jsonb_build_object(
               'id', t.rid, 'retailer', COALESCE(r.name,'—'),
               'beat', COALESCE(NULLIF(r.beat_name,''),'—'),
               'prev', round(t.prev,2), 'curr', round(t.curr,2),
               'change', round(t.curr - t.prev,2), 'last_order', t.last_order) AS x
      FROM (
        SELECT COALESCE(a.retailer_id, b.retailer_id) AS rid,
               COALESCE(SUM(b.total_amount),0) AS prev,
               COALESCE(SUM(a.total_amount),0) AS curr,
               max(COALESCE(a.order_date, b.order_date)) AS last_order
        FROM public._sales_cmp_orders(p_compare_from, p_compare_to, p_filters) b
        FULL JOIN public._sales_cmp_orders(p_from, p_to, p_filters) a
               ON a.retailer_id = b.retailer_id
        GROUP BY 1) t
      LEFT JOIN public.retailers r ON r.id = t.rid
      WHERE t.prev > 0
        AND (p_metric = 'retailers_declining' AND t.curr < t.prev
             OR p_metric = 'retailers_stopped' AND t.curr = 0)
      LIMIT p_limit) s;

  ELSIF p_metric = 'reps_underusing' THEN
    cols := '[{"key":"rep","label":"Rep"},{"key":"attendance_days","label":"Days present","align":"right"},
              {"key":"visits","label":"Visits","align":"right"},{"key":"orders","label":"Orders","align":"right"},
              {"key":"visits_no_order","label":"Visits w/o order","align":"right"},
              {"key":"value","label":"Value","align":"right"}]'::jsonb;
    SELECT COALESCE(jsonb_agg(x ORDER BY (x->>'orders')::numeric ASC), '[]'::jsonb), count(*)
    INTO rows_out, n FROM (
      SELECT jsonb_build_object(
               'id', p.id, 'rep', COALESCE(p.full_name, p.username,'—'),
               'attendance_days', COALESCE(att.d,0), 'visits', COALESCE(vis.v,0),
               'orders', COALESCE(ord.c,0), 'value', COALESCE(ord.val,0),
               'visits_no_order', GREATEST(COALESCE(vis.v,0) - COALESCE(ord.c,0), 0)) AS x
      FROM public.profiles p
      LEFT JOIN LATERAL (SELECT count(*) d FROM public.attendance a
                          WHERE a.user_id=p.id AND a.date BETWEEN p_from AND p_to) att ON true
      LEFT JOIN LATERAL (SELECT count(*) v FROM public.visits vv
                          WHERE vv.user_id=p.id AND vv.created_at >= p_from::timestamptz
                            AND vv.created_at < (p_to+1)::timestamptz) vis ON true
      LEFT JOIN LATERAL (SELECT count(*) c, round(SUM(o.total_amount),2) val
                           FROM public._sales_cmp_orders(p_from, p_to, p_filters) o
                          WHERE o.user_id = p.id) ord ON true
      WHERE p.is_active
        AND (COALESCE(att.d,0) > 0 OR COALESCE(vis.v,0) > 0 OR COALESCE(ord.c,0) > 0)
      LIMIT p_limit) s;

  ELSE
    RAISE EXCEPTION 'Unknown drilldown: %', p_metric;
  END IF;

  RETURN jsonb_build_object('metric', p_metric, 'columns', cols,
                            'rows', rows_out, 'row_count', n,
                            'truncated', n >= p_limit);
END;
$function$;
REVOKE ALL ON FUNCTION public.get_sales_comparison_detail(p_metric text, p_from date, p_to date, p_filters jsonb, p_compare_from date, p_compare_to date, p_limit integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_sales_comparison_detail(p_metric text, p_from date, p_to date, p_filters jsonb, p_compare_from date, p_compare_to date, p_limit integer) TO authenticated;
CREATE OR REPLACE FUNCTION public._invoice_setting(p_key text, p_default text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
           NULLIF(
             (SELECT CASE WHEN jsonb_typeof(setting_value) = 'string'
                          THEN setting_value #>> '{}'
                          ELSE setting_value::text END
                FROM public.invoice_document_settings
               WHERE setting_key = p_key LIMIT 1), ''),
           p_default);
$function$;
CREATE OR REPLACE FUNCTION public._invoice_year_part(p_on date DEFAULT CURRENT_DATE)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_mode  text := public._invoice_setting('number_year_mode','calendar');
  v_start int  := COALESCE(NULLIF(public._invoice_setting('number_fy_start_month','4'),'')::int, 4);
  v_y int := EXTRACT(YEAR FROM p_on)::int;
  v_m int := EXTRACT(MONTH FROM p_on)::int;
BEGIN
  IF v_mode = 'none' THEN RETURN ''; END IF;
  IF v_mode = 'financial' THEN
    IF v_m >= v_start THEN
      RETURN v_y::text || '-' || lpad(((v_y + 1) % 100)::text, 2, '0');
    ELSE
      RETURN (v_y - 1)::text || '-' || lpad((v_y % 100)::text, 2, '0');
    END IF;
  END IF;
  RETURN v_y::text;
END $function$;
CREATE OR REPLACE FUNCTION public._invoice_pad(p_value bigint, p_width integer)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE
           WHEN length(p_value::text) >= GREATEST(p_width, 1) THEN p_value::text
           ELSE lpad(p_value::text, GREATEST(p_width, 1), '0')
         END;
$function$;
CREATE OR REPLACE FUNCTION public.create_invoice_for_order(p_order_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order      record;
  v_existing   uuid;
  v_invoice_id uuid;
  v_invoice_no text;
  v_company_id uuid;
  v_sub_total  numeric := 0;
  v_total_tax  numeric := 0;
  v_items      int := 0;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND OR COALESCE(v_order.status,'') <> 'confirmed' THEN RETURN NULL; END IF;

  SELECT id INTO v_existing FROM public.invoices WHERE order_id = p_order_id LIMIT 1;
  IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;

  -- Refuse to create an empty invoice. Without this the old trigger produced
  -- headers with no lines, which is worse than no invoice at all.
  SELECT count(*) INTO v_items FROM public.order_items WHERE order_id = p_order_id;
  IF v_items = 0 THEN RETURN NULL; END IF;

  SELECT COALESCE(SUM(oi.quantity * oi.rate),0),
         COALESCE(SUM(COALESCE(oi.cgst_amount,0)+COALESCE(oi.sgst_amount,0)
                     +COALESCE(oi.igst_amount,0)+COALESCE(oi.cess_amount,0)),0)
    INTO v_sub_total, v_total_tax
  FROM public.order_items oi WHERE oi.order_id = p_order_id;

  SELECT id INTO v_company_id FROM public.companies ORDER BY created_at NULLS LAST LIMIT 1;
  v_invoice_no := public.generate_invoice_number();

  -- customer_id stays NULL: its FK points at the unused customers table, not
  -- retailers. The retailer is reachable through order_id -> orders.retailer_id.
  INSERT INTO public.invoices (invoice_number, company_id, customer_id, order_id,
                               invoice_date, sub_total, total_tax, total_amount,
                               status, created_by, owner_id_snapshot)
  VALUES (v_invoice_no, v_company_id, NULL, p_order_id,
          COALESCE(v_order.order_date::date, CURRENT_DATE),
          v_sub_total, v_total_tax,
          COALESCE(v_order.total_amount, v_sub_total + v_total_tax),
          'generated', v_order.user_id, v_order.user_id)
  RETURNING id INTO v_invoice_id;

  INSERT INTO public.invoice_items (invoice_id, description, hsn_sac, quantity, unit,
                                    price_per_unit, gst_rate, taxable_amount,
                                    cgst_amount, sgst_amount, total_amount)
  SELECT v_invoice_id,
         COALESCE(NULLIF(oi.product_name,''),'Item'),   -- description is NOT NULL
         oi.hsn_code, oi.quantity, oi.unit, oi.rate,
         COALESCE(oi.tax_rate_snapshot,
                  COALESCE(oi.cgst_rate,0)+COALESCE(oi.sgst_rate,0)+COALESCE(oi.igst_rate,0), 0),
         oi.quantity * oi.rate,
         COALESCE(oi.cgst_amount,0), COALESCE(oi.sgst_amount,0),
         (oi.quantity * oi.rate) + COALESCE(oi.cgst_amount,0) + COALESCE(oi.sgst_amount,0)
           + COALESCE(oi.igst_amount,0) + COALESCE(oi.cess_amount,0)
  FROM public.order_items oi WHERE oi.order_id = p_order_id;

  IF v_order.invoice_number IS NULL OR v_order.invoice_number = '' THEN
    UPDATE public.orders SET invoice_number = v_invoice_no WHERE id = p_order_id;
  END IF;

  RETURN v_invoice_id;
END $function$;
CREATE OR REPLACE FUNCTION public.dispatch_ai_summary_for_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_url text;
  v_secret text;
BEGIN
  IF COALESCE(NEW.metadata->>'ai_pending','') <> 'true' THEN
    RETURN NEW;
  END IF;

  SELECT function_url, trigger_secret INTO v_url, v_secret
  FROM public.push_config WHERE id = true LIMIT 1;

  IF v_url IS NULL OR v_secret IS NULL THEN
    RETURN NEW;
  END IF;

  -- Same project, sibling function.
  v_url := regexp_replace(v_url, '/[^/]+$', '/notification-ai-summary');

  INSERT INTO public.notification_ai_log (notification_id, rule_id, status)
  VALUES (NEW.id, NULLIF(NEW.metadata->>'ai_rule_id','')::uuid, 'pending');

  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type','application/json','x-ai-secret', v_secret),
    body := jsonb_build_object('notification_id', NEW.id)
  );

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never let enrichment break the notification itself.
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.report_claim_delivery(p_subscription_id uuid, p_recipient_user_id uuid, p_period text, p_trigger_type text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_claimed boolean;
BEGIN
  IF p_trigger_type IS DISTINCT FROM 'scheduled' THEN
    RETURN true;
  END IF;

  INSERT INTO public.report_delivery_claims
    (subscription_id, recipient_user_id, period, trigger_type)
  VALUES
    (p_subscription_id, p_recipient_user_id, p_period, 'scheduled')
  ON CONFLICT DO NOTHING;

  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  RETURN v_claimed;
END;
$function$;
REVOKE ALL ON FUNCTION public.report_claim_delivery(p_subscription_id uuid, p_recipient_user_id uuid, p_period text, p_trigger_type text) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.prune_report_delivery_claims(p_keep_days integer DEFAULT 90)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_n integer;
BEGIN
  DELETE FROM public.report_delivery_claims
  WHERE claimed_at < now() - make_interval(days => GREATEST(p_keep_days, 1));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_product_schemes_audit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_actor   uuid := auth.uid();
  v_changed text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := COALESCE(NEW.created_by, v_actor);
    NEW.updated_by := COALESCE(NEW.updated_by, v_actor);
    INSERT INTO public.product_scheme_audit
      (scheme_id, action, actor_user_id, scheme_name, scheme_type,
       discount_percentage, discount_amount, applicability_type, is_active, new_row)
    VALUES (NEW.id, 'insert', v_actor, NEW.name, NEW.scheme_type,
            NEW.discount_percentage, NEW.discount_amount, NEW.applicability_type,
            NEW.is_active, to_jsonb(NEW));
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    NEW.updated_by := v_actor;
    SELECT array_agg(key) INTO v_changed
    FROM jsonb_each(to_jsonb(NEW))
    WHERE to_jsonb(NEW) -> key IS DISTINCT FROM to_jsonb(OLD) -> key;

    -- Nothing of substance changed (e.g. an updated_at-only touch).
    IF v_changed IS NULL OR v_changed <@ ARRAY['updated_at','updated_by'] THEN
      RETURN NEW;
    END IF;

    INSERT INTO public.product_scheme_audit
      (scheme_id, action, actor_user_id, scheme_name, scheme_type,
       discount_percentage, discount_amount, applicability_type, is_active,
       changed_fields, old_row, new_row)
    VALUES (NEW.id, 'update', v_actor, NEW.name, NEW.scheme_type,
            NEW.discount_percentage, NEW.discount_amount, NEW.applicability_type,
            NEW.is_active, v_changed, to_jsonb(OLD), to_jsonb(NEW));
    RETURN NEW;
  END IF;

  INSERT INTO public.product_scheme_audit
    (scheme_id, action, actor_user_id, scheme_name, scheme_type,
     discount_percentage, discount_amount, applicability_type, is_active, old_row)
  VALUES (OLD.id, 'delete', v_actor, OLD.name, OLD.scheme_type,
          OLD.discount_percentage, OLD.discount_amount, OLD.applicability_type,
          OLD.is_active, to_jsonb(OLD));
  RETURN OLD;
EXCEPTION WHEN OTHERS THEN
  -- Auditing must never block a legitimate scheme change.
  RAISE WARNING 'tg_product_schemes_audit suppressed: % [%]', SQLERRM, SQLSTATE;
  RETURN COALESCE(NEW, OLD);
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_product_schemes_guard_high_global_discount()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_max numeric;
BEGIN
  IF COALESCE(NEW.is_active, false) IS NOT TRUE
     OR COALESCE(NEW.applicability_type, '') <> 'global'
     OR COALESCE(NEW.discount_percentage, 0) <= 0 THEN
    RETURN NEW;
  END IF;

  IF COALESCE(current_setting('app.allow_high_discount', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  BEGIN
    SELECT NULLIF(policy_value #>> '{}', '')::numeric INTO v_max
    FROM public.scheme_policy_config
    WHERE policy_name = 'global_discount_max_percent' AND is_active = true
    LIMIT 1;
  EXCEPTION WHEN OTHERS THEN
    -- A malformed policy row must not make schemes unsaveable. Fail OPEN and say so.
    RAISE WARNING 'global_discount_max_percent unreadable (%), guard skipped', SQLERRM;
    RETURN NEW;
  END;

  IF v_max IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.discount_percentage > v_max THEN
    RAISE EXCEPTION
      'BLOCKED: % percent is above the % percent limit for an organisation-wide scheme (%).',
      NEW.discount_percentage, v_max, COALESCE(NEW.name, 'unnamed')
      USING ERRCODE = '42501',
            HINT = 'A global scheme applies to every product and every retailer. Either scope it (applicability_type), or if this is genuinely intended run it inside a transaction with SET LOCAL app.allow_high_discount = ''on''. Threshold: scheme_policy_config.global_discount_max_percent.';
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.report_apply_audience(p_scoped_user_ids uuid[], p_filters jsonb)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_audience   uuid[];
  v_excluded   uuid[];
  v_result     uuid[] := p_scoped_user_ids;
  v_restricted boolean := p_scoped_user_ids IS NOT NULL;
  v_exclude    boolean := COALESCE((p_filters->>'exclude_inactive')::boolean, false);
BEGIN
  BEGIN
    IF jsonb_typeof(p_filters->'audience_user_ids') = 'array'
       AND jsonb_array_length(p_filters->'audience_user_ids') > 0 THEN
      SELECT array_agg(x::uuid) INTO v_audience
      FROM jsonb_array_elements_text(p_filters->'audience_user_ids') x
      WHERE x <> '';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'report_apply_audience: bad audience_user_ids (%), ignoring', SQLERRM;
    v_audience := NULL;
  END;

  BEGIN
    IF jsonb_typeof(p_filters->'exclude_user_ids') = 'array'
       AND jsonb_array_length(p_filters->'exclude_user_ids') > 0 THEN
      SELECT array_agg(x::uuid) INTO v_excluded
      FROM jsonb_array_elements_text(p_filters->'exclude_user_ids') x
      WHERE x <> '';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- A malformed exclusion list must fail CLOSED, not silently show people
    -- who were meant to be hidden.
    RAISE WARNING 'report_apply_audience: bad exclude_user_ids (%), excluding nobody but flagging', SQLERRM;
    v_excluded := NULL;
  END;

  IF v_audience IS NOT NULL AND array_length(v_audience, 1) > 0 THEN
    IF v_result IS NULL THEN
      v_result := v_audience;
    ELSE
      SELECT COALESCE(array_agg(u), ARRAY[]::uuid[]) INTO v_result
      FROM unnest(v_result) u WHERE u = ANY(v_audience);
    END IF;
    v_restricted := true;
  END IF;

  -- BOTH flags: is_active is the deactivation switch, user_status is set
  -- elsewhere in user management, and a person can be is_active = true while
  -- user_status = 'inactive'. Checking only one let those people through.
  IF v_exclude THEN
    IF NOT v_restricted THEN
      SELECT COALESCE(array_agg(p.id), ARRAY[]::uuid[]) INTO v_result
      FROM public.profiles p
      WHERE COALESCE(p.is_active, true) = true
        AND COALESCE(p.user_status::text, 'active') <> 'inactive';
    ELSE
      SELECT COALESCE(array_agg(u), ARRAY[]::uuid[]) INTO v_result
      FROM unnest(COALESCE(v_result, ARRAY[]::uuid[])) u
      WHERE EXISTS (SELECT 1 FROM public.profiles p
                    WHERE p.id = u
                      AND COALESCE(p.is_active, true) = true
                      AND COALESCE(p.user_status::text, 'active') <> 'inactive');
    END IF;
    v_restricted := true;
  END IF;

  IF v_excluded IS NOT NULL AND array_length(v_excluded, 1) > 0 THEN
    IF v_result IS NULL THEN
      -- Org-wide report: materialise the roster so the named few can be removed.
      SELECT COALESCE(array_agg(p.id), ARRAY[]::uuid[]) INTO v_result
      FROM public.profiles p
      WHERE NOT (p.id = ANY(v_excluded));
    ELSE
      SELECT COALESCE(array_agg(u), ARRAY[]::uuid[]) INTO v_result
      FROM unnest(v_result) u
      WHERE NOT (u = ANY(v_excluded));
    END IF;
    v_restricted := true;
  END IF;

  IF v_restricted AND v_result IS NULL THEN
    v_result := ARRAY[]::uuid[];
  END IF;

  RETURN v_result;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_grant_new_object_to_sysadmin()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_admin uuid;
BEGIN
  SELECT id INTO v_admin FROM public.security_profiles WHERE name = 'System Administrator' LIMIT 1;
  IF v_admin IS NULL OR NEW.profile_id = v_admin THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.profile_object_permissions
    (profile_id, object_name, permission_type, can_read, can_create, can_edit, can_delete)
  VALUES (v_admin, NEW.object_name, NEW.permission_type, true, true, true, true)
  ON CONFLICT (profile_id, object_name, permission_type) DO NOTHING;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never block a permission edit because the mirror failed.
  RAISE WARNING 'tg_grant_new_object_to_sysadmin suppressed: %', SQLERRM;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.is_event_team_member(p_uid uuid, p_event_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.activity_events ae
     where ae.id = p_event_id
       and (ae.user_id = p_uid or p_uid = any(coalesce(ae.sales_reps, '{}'::uuid[])))
  );
$function$;
REVOKE ALL ON FUNCTION public.is_event_team_member(p_uid uuid, p_event_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_event_team_member(p_uid uuid, p_event_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.is_event_team_member_by_visit(p_uid uuid, p_visit_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.activity_events ae
     where ae.visit_id = p_visit_id
       and (ae.user_id = p_uid or p_uid = any(coalesce(ae.sales_reps, '{}'::uuid[])))
  );
$function$;
REVOKE ALL ON FUNCTION public.is_event_team_member_by_visit(p_uid uuid, p_visit_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_event_team_member_by_visit(p_uid uuid, p_visit_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.event_sync_participants(p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ev       record;
  v_rep      uuid;
  v_added    int := 0;
  v_existing int := 0;
  v_moved    int := 0;
begin
  select ae.id, ae.user_id, ae.visit_id, ae.activity_date, ae.sales_reps
    into v_ev
    from public.activity_events ae
   where ae.id = p_event_id;

  if v_ev.id is null then
    raise exception 'Event not found';
  end if;

  if auth.uid() is null or auth.uid() <> v_ev.user_id then
    raise exception 'Only the event owner can change its team';
  end if;

  -- The owner's own visit is a participant row too.
  update public.visits
     set activity_event_id = v_ev.id
   where id = v_ev.visit_id
     and activity_event_id is distinct from v_ev.id;

  foreach v_rep in array coalesce(v_ev.sales_reps, '{}'::uuid[]) loop
    if v_rep = v_ev.user_id then
      continue;
    end if;

    if exists (
      select 1 from public.visits v
       where v.user_id = v_rep and v.activity_event_id = v_ev.id
    ) then
      v_existing := v_existing + 1;
      continue;
    end if;

    insert into public.visits (user_id, planned_date, status, visit_type, activity_event_id)
    values (v_rep, v_ev.activity_date, 'planned', 'activity', v_ev.id);
    v_added := v_added + 1;
  end loop;

  -- Reps taken off the team KEEP their visit and their orders: the work really
  -- happened and the event totals must stay correct. Losing team membership is
  -- what stops them adding more. Nothing is deleted here, ever.

  -- If the event moved date, move the participants who have not started yet.
  -- Someone already checked in is history and stays where they are.
  update public.visits
     set planned_date = v_ev.activity_date
   where activity_event_id = v_ev.id
     and check_in_time is null
     and planned_date is distinct from v_ev.activity_date;
  get diagnostics v_moved = row_count;

  return jsonb_build_object('added', v_added, 'existing', v_existing, 'moved', v_moved);
end;
$function$;
REVOKE ALL ON FUNCTION public.event_sync_participants(p_event_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.event_sync_participants(p_event_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.get_invoice_seq_preview()
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT CASE WHEN is_called THEN last_value + 1 ELSE last_value END
  FROM public.invoice_number_seq;
$function$;
CREATE OR REPLACE FUNCTION public.get_org_root_managers()
 RETURNS TABLE(user_id uuid, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    e.user_id,
    COALESCE(p.full_name, p.username, 'Unknown') AS full_name
  FROM employees e
  LEFT JOIN profiles p ON p.id = e.user_id
  WHERE e.manager_id IS NULL
  ORDER BY full_name;
$function$;
CREATE OR REPLACE FUNCTION public.adjust_scheme_free_product_stock(p_id uuid, p_quantity numeric, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_new_balance numeric;
begin
  if not public.user_has_permission(auth.uid(), 'action_scheme_edit', 'can_edit') then
    raise exception 'Not permitted to adjust scheme free product stock';
  end if;

  if p_quantity = 0 then
    raise exception 'Adjustment quantity must not be zero';
  end if;

  update public.scheme_free_products
     set stock_quantity = stock_quantity + p_quantity,
         updated_at = now()
   where id = p_id
   returning stock_quantity into v_new_balance;

  if not found then
    raise exception 'Free product not found';
  end if;

  insert into public.scheme_free_product_stock_movements
    (scheme_free_product_id, movement_type, quantity, running_balance, notes, created_by)
  values
    (p_id, case when p_quantity > 0 then 'stock_in' else 'adjustment' end, p_quantity, v_new_balance, p_notes, auth.uid());

  return jsonb_build_object('success', true, 'stock_quantity', v_new_balance);
end;
$function$;
CREATE OR REPLACE FUNCTION public.trg_product_price_audit_log()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE uid uuid := auth.uid(); uname text;
BEGIN
  SELECT COALESCE(full_name, username) INTO uname FROM public.profiles WHERE id = uid;
  IF NEW.rate IS DISTINCT FROM OLD.rate THEN
    INSERT INTO public.product_audit_log(entity_type, entity_id, field_name, old_value, new_value, changed_by, changed_by_name)
    VALUES ('product', NEW.id, 'rate', OLD.rate::text, NEW.rate::text, uid, uname);
  END IF;
  IF NEW.gst_percentage IS DISTINCT FROM OLD.gst_percentage THEN
    INSERT INTO public.product_audit_log(entity_type, entity_id, field_name, old_value, new_value, changed_by, changed_by_name)
    VALUES ('product', NEW.id, 'gst_percentage', OLD.gst_percentage::text, NEW.gst_percentage::text, uid, uname);
  END IF;
  IF NEW.tax_master_id IS DISTINCT FROM OLD.tax_master_id THEN
    INSERT INTO public.product_audit_log(entity_type, entity_id, field_name, old_value, new_value, changed_by, changed_by_name)
    VALUES ('product', NEW.id, 'tax_master_id', OLD.tax_master_id::text, NEW.tax_master_id::text, uid, uname);
  END IF;
  RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.trg_product_variant_price_audit_log()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE uid uuid := auth.uid(); uname text;
BEGIN
  SELECT COALESCE(full_name, username) INTO uname FROM public.profiles WHERE id = uid;
  IF NEW.price IS DISTINCT FROM OLD.price THEN
    INSERT INTO public.product_audit_log(entity_type, entity_id, field_name, old_value, new_value, changed_by, changed_by_name)
    VALUES ('variant', NEW.id, 'price', OLD.price::text, NEW.price::text, uid, uname);
  END IF;
  IF NEW.gst_percentage IS DISTINCT FROM OLD.gst_percentage THEN
    INSERT INTO public.product_audit_log(entity_type, entity_id, field_name, old_value, new_value, changed_by, changed_by_name)
    VALUES ('variant', NEW.id, 'gst_percentage', OLD.gst_percentage::text, NEW.gst_percentage::text, uid, uname);
  END IF;
  IF NEW.tax_master_id IS DISTINCT FROM OLD.tax_master_id THEN
    INSERT INTO public.product_audit_log(entity_type, entity_id, field_name, old_value, new_value, changed_by, changed_by_name)
    VALUES ('variant', NEW.id, 'tax_master_id', OLD.tax_master_id::text, NEW.tax_master_id::text, uid, uname);
  END IF;
  RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.fn_audit_field_changes()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  old_json jsonb;
  new_json jsonb;
  key text;
  old_val text;
  new_val text;
  uid uuid;
  uname text;
BEGIN
  uid := auth.uid();
  IF uid IS NOT NULL THEN
    SELECT full_name INTO uname FROM public.profiles WHERE id = uid;
  END IF;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.product_audit_log(entity_type, entity_id, field_name, old_value, new_value, changed_by, changed_by_name, changed_at)
    VALUES (TG_TABLE_NAME, NEW.id, '__record_created__', NULL, NULL, uid, uname, now());
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    old_json := to_jsonb(OLD);
    new_json := to_jsonb(NEW);
    FOR key IN SELECT jsonb_object_keys(new_json)
    LOOP
      IF key IN ('updated_at','created_at') THEN
        CONTINUE;
      END IF;
      old_val := old_json ->> key;
      new_val := new_json ->> key;
      IF old_val IS DISTINCT FROM new_val THEN
        INSERT INTO public.product_audit_log(entity_type, entity_id, field_name, old_value, new_value, changed_by, changed_by_name, changed_at)
        VALUES (TG_TABLE_NAME, NEW.id, key, old_val, new_val, uid, uname, now());
      END IF;
    END LOOP;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.calculate_order_quantity(p_user_id uuid, p_start date, p_end date)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(SUM(public.order_line_kg(oi.quantity, oi.unit)), 0)
  FROM public.order_items oi
  JOIN public.orders o ON o.id = oi.order_id
  WHERE o.user_id = p_user_id
    AND o.status IN ('confirmed', 'delivered')
    AND o.order_date BETWEEN p_start AND p_end
    AND NOT (COALESCE(oi.rate, 0) = 0 AND oi.category = 'Free Item');
$function$;
CREATE OR REPLACE FUNCTION public.refresh_user_period_actuals(p_user_id uuid, p_date date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  v_actual numeric;
  v_achievement numeric;
BEGIN
  IF p_user_id IS NULL OR p_date IS NULL THEN RETURN; END IF;

  FOR r IN
    SELECT upt.id, upt.kpi_id, upt.period_start, upt.period_end, upt.target_value, k.kpi_key
    FROM public.user_period_targets upt
    JOIN public.target_kpi_definitions k ON k.id = upt.kpi_id
    WHERE upt.user_id = p_user_id
      AND p_date BETWEEN upt.period_start AND upt.period_end
      AND k.kpi_key IN ('quantity', 'revenue')
  LOOP
    v_actual := CASE r.kpi_key
      WHEN 'quantity' THEN public.calculate_order_quantity(p_user_id, r.period_start, r.period_end)
      WHEN 'revenue'  THEN public.calculate_revenue_contribution(p_user_id, r.period_start, r.period_end)
    END;

    v_achievement := CASE WHEN r.target_value > 0
                          THEN ROUND((v_actual / r.target_value) * 100, 2)
                          ELSE 0 END;

    UPDATE public.user_period_targets
    SET actual_value = v_actual,
        achievement_percent = v_achievement,
        last_calculated_at = now()
    WHERE id = r.id;

    PERFORM public.gam_award_tiers_for_target(p_user_id, r.kpi_id, r.period_start, v_achievement);
  END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_refresh_period_actuals_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  BEGIN
    PERFORM public.refresh_user_period_actuals(NEW.user_id, NEW.order_date);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[refresh_user_period_actuals] failed for order % (user %, date %): %',
      NEW.id, NEW.user_id, NEW.order_date, SQLERRM;
  END;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_refresh_period_actuals_order_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid;
  v_date date;
BEGIN
  BEGIN
    SELECT o.user_id, o.order_date INTO v_user, v_date
    FROM public.orders o
    WHERE o.id = COALESCE(NEW.order_id, OLD.order_id);
    PERFORM public.refresh_user_period_actuals(v_user, v_date);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[refresh_user_period_actuals] failed for order_item % : %',
      COALESCE(NEW.id, OLD.id), SQLERRM;
  END;
  RETURN COALESCE(NEW, OLD);
END;
$function$;
CREATE OR REPLACE FUNCTION public.bp_month_targets()
 RETURNS TABLE(user_id uuid, period_start date, period_end date, quantity_target numeric, revenue_target numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT DISTINCT ON (p.user_id, ps.period_start)
         p.user_id,
         ps.period_start,
         (ps.period_start + interval '1 month' - interval '1 day')::date AS period_end,
         COALESCE(m.quantity_target, 0) AS quantity_target,
         COALESCE(m.revenue_target, 0)  AS revenue_target
  FROM public.user_business_plans p
  JOIN public.user_business_plan_months m ON m.business_plan_id = p.id
  CROSS JOIN LATERAL (
    SELECT make_date(
             CASE WHEN m.month_number <= 9 THEN p.year - 1 ELSE p.year END,
             CASE WHEN m.month_number <= 9 THEN m.month_number + 3 ELSE m.month_number - 9 END,
             1) AS period_start
  ) ps
  WHERE COALESCE(p.has_no_target, false) = false
    AND COALESCE(m.is_active, true)
    AND m.month_number BETWEEN 1 AND 12
  ORDER BY p.user_id, ps.period_start, p.updated_at DESC, m.updated_at DESC;
$function$;
CREATE OR REPLACE FUNCTION public.sync_user_period_targets_from_business_plans()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_kpi_quantity uuid;
  v_kpi_revenue uuid;
  v_upserted integer := 0;
  v_n integer;
BEGIN
  SELECT id INTO v_kpi_quantity FROM public.target_kpi_definitions WHERE kpi_key = 'quantity' LIMIT 1;
  SELECT id INTO v_kpi_revenue  FROM public.target_kpi_definitions WHERE kpi_key = 'revenue'  LIMIT 1;
  IF v_kpi_quantity IS NULL AND v_kpi_revenue IS NULL THEN RETURN 0; END IF;

  IF v_kpi_quantity IS NOT NULL THEN
    INSERT INTO public.user_period_targets
      (user_id, kpi_id, period_type, period_start, period_end, target_value, actual_value, achievement_percent, last_calculated_at)
    SELECT b.user_id, v_kpi_quantity, 'month', b.period_start, b.period_end, b.quantity_target,
           a.actual,
           CASE WHEN b.quantity_target > 0 THEN ROUND((a.actual / b.quantity_target) * 100, 2) ELSE 0 END,
           now()
    FROM public.bp_month_targets() b
    CROSS JOIN LATERAL (SELECT public.calculate_order_quantity(b.user_id, b.period_start, b.period_end) AS actual) a
    WHERE b.quantity_target > 0
    ON CONFLICT (user_id, kpi_id, period_type, period_start) DO UPDATE
      SET target_value = EXCLUDED.target_value,
          period_end = EXCLUDED.period_end,
          actual_value = EXCLUDED.actual_value,
          achievement_percent = EXCLUDED.achievement_percent,
          last_calculated_at = now();
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_upserted := v_upserted + v_n;

    -- Remove bridge-owned rows whose source target was revoked/zeroed so
    -- revoked targets can never award points. Only monthly rows of this KPI,
    -- which are written exclusively by this function.
    DELETE FROM public.user_period_targets t
    WHERE t.kpi_id = v_kpi_quantity AND t.period_type = 'month'
      AND NOT EXISTS (
        SELECT 1 FROM public.bp_month_targets() b
        WHERE b.user_id = t.user_id AND b.period_start = t.period_start AND b.quantity_target > 0
      );
  END IF;

  IF v_kpi_revenue IS NOT NULL THEN
    INSERT INTO public.user_period_targets
      (user_id, kpi_id, period_type, period_start, period_end, target_value, actual_value, achievement_percent, last_calculated_at)
    SELECT b.user_id, v_kpi_revenue, 'month', b.period_start, b.period_end, b.revenue_target,
           a.actual,
           CASE WHEN b.revenue_target > 0 THEN ROUND((a.actual / b.revenue_target) * 100, 2) ELSE 0 END,
           now()
    FROM public.bp_month_targets() b
    CROSS JOIN LATERAL (SELECT public.calculate_revenue_contribution(b.user_id, b.period_start, b.period_end) AS actual) a
    WHERE b.revenue_target > 0
    ON CONFLICT (user_id, kpi_id, period_type, period_start) DO UPDATE
      SET target_value = EXCLUDED.target_value,
          period_end = EXCLUDED.period_end,
          actual_value = EXCLUDED.actual_value,
          achievement_percent = EXCLUDED.achievement_percent,
          last_calculated_at = now();
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_upserted := v_upserted + v_n;

    DELETE FROM public.user_period_targets t
    WHERE t.kpi_id = v_kpi_revenue AND t.period_type = 'month'
      AND NOT EXISTS (
        SELECT 1 FROM public.bp_month_targets() b
        WHERE b.user_id = t.user_id AND b.period_start = t.period_start AND b.revenue_target > 0
      );
  END IF;

  RETURN v_upserted;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_sync_upt_from_business_plans()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.sync_user_period_targets_from_business_plans();
  RETURN NULL;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_award_tiers_for_target(p_user_id uuid, p_kpi_id uuid, p_period_start date, p_achievement numeric, p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s public.gamification_settings%ROWTYPE;
  v_dry boolean; a record; t record; v_awards integer := 0;
  v_period_key text; v_month_end date; v_kpi_key text;
  v_target numeric; v_actual numeric; v_achievement numeric;
  v_mode text; v_top numeric; v_n integer;
BEGIN
  IF p_user_id IS NULL OR p_kpi_id IS NULL OR p_period_start IS NULL THEN RETURN 0; END IF;
  v_period_key := to_char(p_period_start, 'YYYY-MM');
  v_month_end  := (p_period_start + interval '1 month' - interval '1 day')::date;

  SELECT * INTO s FROM public.gamification_settings LIMIT 1;
  v_dry := COALESCE(p_dry_run, NOT COALESCE(s.engine_enabled, false));

  -- Pre-go-live periods are test data: no award, and no reinstatement either.
  IF s.points_start_date IS NOT NULL AND v_month_end < s.points_start_date THEN RETURN 0; END IF;

  SELECT k.kpi_key INTO v_kpi_key FROM public.target_kpi_definitions k WHERE k.id = p_kpi_id;
  SELECT u.target_value INTO v_target FROM public.user_period_targets u
   WHERE u.user_id = p_user_id AND u.kpi_id = p_kpi_id AND u.period_start = p_period_start LIMIT 1;

  IF v_kpi_key = 'quantity' THEN
    v_actual := public.calculate_order_quantity(p_user_id, p_period_start, v_month_end);
  ELSIF v_kpi_key = 'revenue' THEN
    v_actual := public.calculate_revenue_contribution(p_user_id, p_period_start, v_month_end);
  END IF;

  IF COALESCE(v_target, 0) <= 0 THEN
    v_achievement := 0;
  ELSIF v_actual IS NOT NULL THEN
    v_achievement := ROUND((v_actual / v_target) * 100, 2);
  ELSE
    v_achievement := COALESCE(p_achievement, 0);
  END IF;

  FOR a IN
    SELECT act.* FROM public.gamification_actions act
    JOIN public.gamification_games g ON g.id = act.game_id
    WHERE act.is_enabled AND g.is_active AND act.is_tiered AND act.kpi_id = p_kpi_id
      AND (act.validity_from IS NULL OR act.validity_from <= v_month_end)
      AND (act.validity_to   IS NULL OR act.validity_to   >= p_period_start)
  LOOP
    IF NOT public.gam_is_eligible(a.id, p_user_id) THEN CONTINUE; END IF;

    v_mode := COALESCE(a.tier_mode, 'cumulative');

    SELECT max(x.threshold_pct) INTO v_top
      FROM public.activity_tiers x
     WHERE x.action_id = a.id AND x.threshold_pct <= v_achievement;

    IF v_dry THEN
      SELECT count(*) INTO v_n FROM public.activity_tiers x
       WHERE x.action_id = a.id AND x.threshold_pct <= v_achievement
         AND (v_mode <> 'highest' OR x.threshold_pct = v_top)
         AND NOT EXISTS (SELECT 1 FROM public.gamification_points gp
                          WHERE gp.action_id = a.id AND gp.user_id = p_user_id
                            AND gp.period_key = v_period_key AND gp.reference_type = 'target_tier'
                            AND gp.status IN ('active','reserved','redeemed')
                            AND (gp.metadata->>'tier_threshold')::numeric = x.threshold_pct);
      v_awards := v_awards + v_n;
      CONTINUE;
    END IF;

    -- Withdraw what the achievement no longer justifies. Reserved and redeemed
    -- points are left alone: a redemption already in flight is not unwound.
    UPDATE public.gamification_points gp
       SET status = 'reversed',
           metadata = COALESCE(gp.metadata, '{}'::jsonb) || jsonb_build_object(
             'reversal', jsonb_build_object(
               'at', now(),
               'by', 'gam_award_tiers_for_target',
               'reason', CASE WHEN (gp.metadata->>'tier_threshold')::numeric > v_achievement
                              THEN 'tier above the quantity actually sold'
                              ELSE 'lower rung superseded by the highest rung (tier_mode=highest)' END,
               'achievement_percent', v_achievement,
               'kept_threshold', v_top))
     WHERE gp.action_id = a.id AND gp.user_id = p_user_id
       AND gp.period_key = v_period_key
       AND gp.reference_type = 'target_tier'
       AND gp.status = 'active'
       AND (gp.metadata ? 'tier_threshold')
       AND ( (gp.metadata->>'tier_threshold')::numeric > v_achievement
             OR (v_mode = 'highest'
                 AND (v_top IS NULL OR (gp.metadata->>'tier_threshold')::numeric <> v_top)) );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_awards := v_awards - v_n;

    FOR t IN
      SELECT * FROM public.activity_tiers
       WHERE action_id = a.id
         AND threshold_pct <= v_achievement
         AND (v_mode <> 'highest' OR threshold_pct = v_top)
       ORDER BY threshold_pct
    LOOP
      IF EXISTS (SELECT 1 FROM public.gamification_points gp
                  WHERE gp.action_id = a.id AND gp.user_id = p_user_id
                    AND gp.period_key = v_period_key AND gp.reference_type = 'target_tier'
                    AND gp.status IN ('active','reserved','redeemed')
                    AND (gp.metadata->>'tier_threshold')::numeric = t.threshold_pct)
      THEN CONTINUE; END IF;

      -- ux_gam_points_target_tier_once permits one row per rung whatever its
      -- status, so a withdrawn rung is reinstated, never inserted twice.
      UPDATE public.gamification_points gp
         SET status = 'active',
             points = t.points,
             expires_at = public.gam_compute_expiry(a.expiry_type, a.expiry_days, now()),
             metadata = (COALESCE(gp.metadata, '{}'::jsonb) - 'reversal')
                        || jsonb_build_object('achievement_percent', v_achievement,
                                              'tier_points', t.points,
                                              'tier_mode', v_mode,
                                              'reinstated_at', now())
       WHERE gp.action_id = a.id AND gp.user_id = p_user_id
         AND gp.period_key = v_period_key AND gp.reference_type = 'target_tier'
         AND gp.status = 'reversed'
         AND (gp.metadata->>'tier_threshold')::numeric = t.threshold_pct;
      GET DIAGNOSTICS v_n = ROW_COUNT;

      IF v_n = 0 THEN
        INSERT INTO public.gamification_points
          (user_id, game_id, action_id, points, reference_type, earned_at, expires_at, status, period_key, metadata)
        VALUES (p_user_id, a.game_id, a.id, t.points, 'target_tier', least(now(), (v_month_end + time '23:59:59')::timestamptz),
                public.gam_compute_expiry(a.expiry_type, a.expiry_days, now()), 'active', v_period_key,
                jsonb_build_object('tier_threshold', t.threshold_pct,
                                   'achievement_percent', v_achievement,
                                   'tier_points', t.points,
                                   'tier_mode', v_mode))
        ON CONFLICT DO NOTHING;
      END IF;

      v_awards := v_awards + 1;
    END LOOP;
  END LOOP;
  RETURN v_awards;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_award_daily_visit_tiers(p_user_id uuid, p_visit_date date, p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s public.gamification_settings%ROWTYPE;
  v_dry boolean; a record; t record; v_awards integer := 0;
  v_productive integer; v_pct numeric; v_period_key text;
  v_mode text; v_top numeric; v_n integer;
BEGIN
  IF p_user_id IS NULL OR p_visit_date IS NULL THEN RETURN 0; END IF;

  v_period_key := to_char(p_visit_date, 'YYYY-MM-DD');

  SELECT * INTO s FROM public.gamification_settings LIMIT 1;
  v_dry := COALESCE(p_dry_run, NOT COALESCE(s.engine_enabled, false));

  IF s.points_start_date IS NOT NULL AND p_visit_date < s.points_start_date THEN RETURN 0; END IF;

  SELECT count(*) INTO v_productive
  FROM public.visits
  WHERE user_id = p_user_id AND planned_date = p_visit_date AND status = 'productive';

  -- No early return on zero: that is exactly when a rung has to be handed back.
  FOR a IN
    SELECT act.* FROM public.gamification_actions act
    JOIN public.gamification_games g ON g.id = act.game_id
    WHERE act.is_enabled AND g.is_active
      AND act.is_tiered AND act.kpi_id IS NULL
      AND COALESCE(act.trigger_type, act.action_type) = 'total_visits'
      AND COALESCE(act.base_daily_target, 0) > 0
      AND (act.validity_from IS NULL OR act.validity_from <= p_visit_date)
      AND (act.validity_to IS NULL OR act.validity_to >= p_visit_date)
  LOOP
    IF NOT public.gam_is_eligible(a.id, p_user_id) THEN CONTINUE; END IF;

    v_pct  := ROUND((COALESCE(v_productive, 0)::numeric / a.base_daily_target) * 100, 2);
    v_mode := COALESCE(a.tier_mode, 'cumulative');

    SELECT max(x.threshold_pct) INTO v_top
      FROM public.activity_tiers x
     WHERE x.action_id = a.id AND x.threshold_pct <= v_pct;

    IF v_dry THEN
      SELECT count(*) INTO v_n FROM public.activity_tiers x
       WHERE x.action_id = a.id AND x.threshold_pct <= v_pct
         AND (v_mode <> 'highest' OR x.threshold_pct = v_top)
         AND NOT EXISTS (SELECT 1 FROM public.gamification_points gp
                          WHERE gp.action_id = a.id AND gp.user_id = p_user_id
                            AND gp.period_key = v_period_key AND gp.reference_type = 'visit_tier'
                            AND gp.status IN ('active','reserved','redeemed')
                            AND (gp.metadata->>'tier_threshold')::numeric = x.threshold_pct);
      v_awards := v_awards + v_n;
      CONTINUE;
    END IF;

    UPDATE public.gamification_points gp
       SET status = 'reversed',
           metadata = COALESCE(gp.metadata, '{}'::jsonb) || jsonb_build_object(
             'reversal', jsonb_build_object(
               'at', now(),
               'by', 'gam_award_daily_visit_tiers',
               'reason', CASE WHEN (gp.metadata->>'tier_threshold')::numeric > v_pct
                              THEN 'tier above the productive visits actually made'
                              ELSE 'lower rung superseded by the highest rung (tier_mode=highest)' END,
               'productive_visits', COALESCE(v_productive, 0),
               'percent', v_pct,
               'kept_threshold', v_top))
     WHERE gp.action_id = a.id AND gp.user_id = p_user_id
       AND gp.period_key = v_period_key
       AND gp.reference_type = 'visit_tier'
       AND gp.status = 'active'
       AND (gp.metadata ? 'tier_threshold')
       AND ( (gp.metadata->>'tier_threshold')::numeric > v_pct
             OR (v_mode = 'highest'
                 AND (v_top IS NULL OR (gp.metadata->>'tier_threshold')::numeric <> v_top)) );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_awards := v_awards - v_n;

    FOR t IN
      SELECT * FROM public.activity_tiers
      WHERE action_id = a.id
        AND threshold_pct <= v_pct
        AND (v_mode <> 'highest' OR threshold_pct = v_top)
      ORDER BY threshold_pct
    LOOP
      IF EXISTS (
        SELECT 1 FROM public.gamification_points gp
        WHERE gp.action_id = a.id AND gp.user_id = p_user_id
          AND gp.period_key = v_period_key
          AND gp.reference_type = 'visit_tier'
          AND gp.status IN ('active','reserved','redeemed')
          AND (gp.metadata->>'tier_threshold')::numeric = t.threshold_pct
      ) THEN CONTINUE; END IF;

      UPDATE public.gamification_points gp
         SET status = 'active',
             points = t.points,
             expires_at = public.gam_compute_expiry(a.expiry_type, a.expiry_days, now()),
             metadata = (COALESCE(gp.metadata, '{}'::jsonb) - 'reversal')
                        || jsonb_build_object('productive_visits', v_productive,
                                              'tier_mode', v_mode,
                                              'reinstated_at', now())
       WHERE gp.action_id = a.id AND gp.user_id = p_user_id
         AND gp.period_key = v_period_key AND gp.reference_type = 'visit_tier'
         AND gp.status = 'reversed'
         AND (gp.metadata->>'tier_threshold')::numeric = t.threshold_pct;
      GET DIAGNOSTICS v_n = ROW_COUNT;

      IF v_n = 0 THEN
        INSERT INTO public.gamification_points
          (user_id, game_id, action_id, points, reference_type, earned_at, expires_at, status, period_key, metadata)
        VALUES
          (p_user_id, a.game_id, a.id, t.points, 'visit_tier', least(now(), (p_visit_date + time '23:59:59')::timestamptz),
           public.gam_compute_expiry(a.expiry_type, a.expiry_days, now()), 'active', v_period_key,
           jsonb_build_object(
             'tier_threshold', t.threshold_pct,
             'productive_visits', v_productive,
             'daily_visit_target', a.base_daily_target,
             'tier_mode', v_mode,
             'visit_date', p_visit_date))
        ON CONFLICT DO NOTHING;
      END IF;

      v_awards := v_awards + 1;
    END LOOP;
  END LOOP;

  RETURN v_awards;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_award_visit_tiers()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.status = 'productive' THEN
    PERFORM public.gam_award_daily_visit_tiers(NEW.user_id, NEW.planned_date);
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_price_book_conflict()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_conflict_id uuid;
  v_conflict_name text;
BEGIN
  -- only the version moved: nothing to check
  IF TG_OP = 'UPDATE' AND NEW.version IS DISTINCT FROM OLD.version
     AND (to_jsonb(NEW) - 'version' - 'updated_at') = (to_jsonb(OLD) - 'version' - 'updated_at') THEN
    RETURN NEW;
  END IF;
  IF NOT COALESCE(NEW.is_active, true) THEN
    RETURN NEW;
  END IF;

  SELECT pb.id, pb.name INTO v_conflict_id, v_conflict_name
  FROM public.price_books pb
  WHERE pb.id <> NEW.id
    AND COALESCE(pb.is_active, true)
    AND COALESCE(pb.target_type,'retailer') = COALESCE(NEW.target_type,'retailer')
    AND COALESCE(pb.currency,'INR') = COALESCE(NEW.currency,'INR')
    AND pb.retailer_id          IS NOT DISTINCT FROM NEW.retailer_id
    AND pb.user_id              IS NOT DISTINCT FROM NEW.user_id
    AND pb.beat_id               IS NOT DISTINCT FROM NEW.beat_id
    AND pb.territory_id          IS NOT DISTINCT FROM NEW.territory_id
    AND pb.zone                  IS NOT DISTINCT FROM NEW.zone
    AND pb.region                IS NOT DISTINCT FROM NEW.region
    AND pb.state                 IS NOT DISTINCT FROM NEW.state
    AND pb.district              IS NOT DISTINCT FROM NEW.district
    AND pb.city                  IS NOT DISTINCT FROM NEW.city
    AND pb.retail_type           IS NOT DISTINCT FROM NEW.retail_type
    AND pb.retailer_category     IS NOT DISTINCT FROM NEW.retailer_category
    AND pb.distributor_category  IS NOT DISTINCT FROM NEW.distributor_category
    AND COALESCE(pb.is_standard,false) = COALESCE(NEW.is_standard,false)
    AND COALESCE(pb.apply_to_all_territories,false) = COALESCE(NEW.apply_to_all_territories,false)
  LIMIT 1;

  IF v_conflict_id IS NOT NULL THEN
    RAISE EXCEPTION 'price_books conflict: "%": (id %) already active with the identical target. Deactivate it first, or narrow this book''s targeting.',
      v_conflict_name, v_conflict_id
      USING ERRCODE = 'unique_violation';
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.rb_can_manage_reports()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    public.has_role(auth.uid(), 'admin'::app_role)
    OR public.is_system_admin(auth.uid()),
    false
  )
$function$;
CREATE OR REPLACE FUNCTION public.get_missed_day_retailers(p_user uuid, p_date date)
 RETURNS TABLE(visit_id uuid, retailer_id uuid, retailer_name text, city text, beat_id text, beat_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT (p_user = auth.uid() OR public.is_subordinate_of(auth.uid(), p_user)) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT v.id, v.retailer_id, r.name, r.city, r.beat_id, r.beat_name
  FROM visits v
  LEFT JOIN retailers r ON r.id = v.retailer_id
  WHERE v.user_id = p_user
    AND v.planned_date = p_date
    AND v.status IN ('planned','cancelled')
  ORDER BY r.name NULLS LAST;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_missed_day_retailers(p_user uuid, p_date date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_missed_day_retailers(p_user uuid, p_date date) TO authenticated;
CREATE OR REPLACE FUNCTION public.reschedule_missed_visits(p_user uuid, p_from_date date, p_visit_ids uuid[], p_to_date date DEFAULT NULL::date)
 RETURNS TABLE(moved integer, to_date date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_to date;
  v_count integer;
BEGIN
  IF NOT (p_user = auth.uid() OR public.is_subordinate_of(auth.uid(), p_user)) THEN
    RETURN;
  END IF;

  v_to := COALESCE(p_to_date, public.next_free_day(p_user, p_from_date));
  IF v_to IS NULL THEN
    RAISE EXCEPTION 'No free day available this month';
  END IF;

  WITH updated AS (
    UPDATE visits v
    SET planned_date = v_to,
        status = 'planned',
        cancel_source = NULL,
        is_rescheduled = true,
        rescheduled_from_date = p_from_date,
        updated_at = now()
    WHERE v.user_id = p_user
      AND v.planned_date = p_from_date
      AND v.status IN ('planned','cancelled')
      AND v.id = ANY(p_visit_ids)
      AND NOT EXISTS (
        SELECT 1 FROM visits v2
        WHERE v2.user_id = p_user
          AND v2.retailer_id = v.retailer_id
          AND v2.planned_date = v_to
          AND v2.status = 'planned'
      )
    RETURNING 1
  )
  SELECT COUNT(*)::integer INTO v_count FROM updated;

  moved := v_count;
  to_date := v_to;
  RETURN NEXT;
END;
$function$;
REVOKE ALL ON FUNCTION public.reschedule_missed_visits(p_user uuid, p_from_date date, p_visit_ids uuid[], p_to_date date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reschedule_missed_visits(p_user uuid, p_from_date date, p_visit_ids uuid[], p_to_date date) TO authenticated;
CREATE OR REPLACE FUNCTION public.order_line_kg(p_quantity numeric, p_unit text)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT CASE lower(regexp_replace(COALESCE(p_unit, ''), '\.', '', 'g'))
    WHEN 'kg' THEN COALESCE(p_quantity, 0)
    WHEN 'kilogram' THEN COALESCE(p_quantity, 0)
    WHEN 'kilograms' THEN COALESCE(p_quantity, 0)
    WHEN 'g' THEN COALESCE(p_quantity, 0) / 1000
    WHEN 'gm' THEN COALESCE(p_quantity, 0) / 1000
    WHEN 'gram' THEN COALESCE(p_quantity, 0) / 1000
    WHEN 'grams' THEN COALESCE(p_quantity, 0) / 1000
    WHEN 'l' THEN COALESCE(p_quantity, 0)
    WHEN 'ltr' THEN COALESCE(p_quantity, 0)
    WHEN 'liter' THEN COALESCE(p_quantity, 0)
    WHEN 'liters' THEN COALESCE(p_quantity, 0)
    WHEN 'litre' THEN COALESCE(p_quantity, 0)
    WHEN 'litres' THEN COALESCE(p_quantity, 0)
    WHEN 'ml' THEN COALESCE(p_quantity, 0) / 1000
    WHEN 'milliliter' THEN COALESCE(p_quantity, 0) / 1000
    WHEN 'milliliters' THEN COALESCE(p_quantity, 0) / 1000
    WHEN 'millilitre' THEN COALESCE(p_quantity, 0) / 1000
    WHEN 'millilitres' THEN COALESCE(p_quantity, 0) / 1000
    ELSE 0
  END;
$function$;
CREATE OR REPLACE FUNCTION public.get_retailer_payment_ledger(p_retailer_id uuid)
 RETURNS TABLE(entry_at timestamp with time zone, entry_type text, reference text, detail text, debit numeric, credit numeric, running_balance numeric, payment_method text, order_id uuid, collection_id uuid, order_status text, payment_status text, is_credit_order boolean, allocations jsonb, order_paid numeric, order_pending numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.can_view_retailer_ledger(p_retailer_id) THEN
    RAISE EXCEPTION 'Your profile does not have permission to view this payment history';
  END IF;

  RETURN QUERY
  WITH entries AS (
    SELECT COALESCE(o.order_date::timestamptz, o.created_at) AS e_at,
           'order'::text AS e_type,
           COALESCE(o.invoice_number, left(o.id::text,8)) AS e_ref,
           CASE WHEN COALESCE(o.is_credit_order,false) THEN 'Credit order'
                ELSE 'Cash order' END AS e_detail,
           CASE WHEN COALESCE(o.is_credit_order,false) THEN COALESCE(o.total_amount,0)
                ELSE 0 END AS e_debit,
           0::numeric AS e_credit, NULL::text AS e_method,
           o.id AS e_order, NULL::uuid AS e_coll,
           o.status AS e_ostatus, o.payment_status AS e_pstatus,
           COALESCE(o.is_credit_order,false) AS e_iscredit,
           COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
                      'collection_id',  a.collection_id,
                      'amount',         a.amount_applied,
                      'paid_at',        c2.collected_at,
                      'payment_method', c2.payment_method)
                    ORDER BY c2.collected_at)
             FROM retailer_payment_allocations a
             JOIN retailer_payment_collections c2 ON c2.id = a.collection_id
             WHERE a.order_id = o.id
           ), '[]'::jsonb) AS e_alloc,
           COALESCE(o.credit_paid_amount,0)    AS e_paid,
           COALESCE(o.credit_pending_amount,0) AS e_pending
    FROM orders o
    WHERE o.retailer_id = p_retailer_id
      AND COALESCE(o.status,'') NOT IN ('cancelled','replaced')
    UNION ALL
    SELECT COALESCE(c.collected_at, c.created_at), 'payment',
           COALESCE(NULLIF(c.upi_last_four,''), ''),
           COALESCE(NULLIF(c.notes,''), 'Payment received'),
           0::numeric, COALESCE(c.amount,0),
           COALESCE(c.payment_method,'unspecified'),
           NULL::uuid, c.id, NULL::text, NULL::text, NULL::boolean,
           COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
                      'order_id',       a.order_id,
                      'invoice_number', COALESCE(o2.invoice_number, left(o2.id::text,8)),
                      'order_date',     o2.order_date,
                      'amount',         a.amount_applied)
                    ORDER BY o2.order_date)
             FROM retailer_payment_allocations a
             JOIN orders o2 ON o2.id = a.order_id
             WHERE a.collection_id = c.id
           ), '[]'::jsonb),
           NULL::numeric, NULL::numeric
    FROM retailer_payment_collections c
    WHERE c.retailer_id = p_retailer_id
  )
  SELECT e_at, e_type, e_ref, e_detail, e_debit, e_credit,
         SUM(e_debit - e_credit) OVER (ORDER BY e_at, e_type
           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW),
         e_method, e_order, e_coll, e_ostatus, e_pstatus, e_iscredit,
         e_alloc, e_paid, e_pending
  FROM entries
  ORDER BY e_at, e_type;
END
$function$;
CREATE OR REPLACE FUNCTION public.try_invoice_compression_lock(p_key integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_locked_at TIMESTAMPTZ;
BEGIN
  INSERT INTO public.invoice_compression_lock (key, locked_at)
  VALUES (p_key, NULL)
  ON CONFLICT (key) DO NOTHING;

  SELECT locked_at INTO v_locked_at
  FROM public.invoice_compression_lock
  WHERE key = p_key
  FOR UPDATE;

  IF v_locked_at IS NOT NULL AND v_locked_at > now() - INTERVAL '10 minutes' THEN
    RETURN FALSE;
  END IF;

  UPDATE public.invoice_compression_lock SET locked_at = now() WHERE key = p_key;
  RETURN TRUE;
END;
$function$;
REVOKE ALL ON FUNCTION public.try_invoice_compression_lock(p_key integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.try_invoice_compression_lock(p_key integer) TO service_role;
CREATE OR REPLACE FUNCTION public.release_invoice_compression_lock(p_key integer)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  UPDATE public.invoice_compression_lock SET locked_at = NULL WHERE key = p_key;
$function$;
REVOKE ALL ON FUNCTION public.release_invoice_compression_lock(p_key integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_invoice_compression_lock(p_key integer) TO service_role;
CREATE OR REPLACE FUNCTION public.list_invoice_files_in_range(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(file_path text, size_bytes bigint, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'storage'
AS $function$
  SELECT o.name::text,
         COALESCE((o.metadata->>'size')::bigint, 0),
         o.created_at
  FROM storage.objects o
  WHERE o.bucket_id = 'invoices'
    AND o.created_at >= p_from
    AND o.created_at < p_to
  ORDER BY o.name
$function$;
REVOKE ALL ON FUNCTION public.list_invoice_files_in_range(p_from timestamp with time zone, p_to timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_invoice_files_in_range(p_from timestamp with time zone, p_to timestamp with time zone) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.count_invoices_in_range(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(invoice_count bigint, invoices_with_file bigint, file_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'storage'
AS $function$
  WITH inv AS (
    SELECT i.invoice_number
    FROM public.invoices i
    WHERE i.created_at >= p_from AND i.created_at < p_to
  ),
  files AS (
    SELECT o.name::text AS name
    FROM storage.objects o
    WHERE o.bucket_id = 'invoices'
      AND o.created_at >= p_from
      AND o.created_at < p_to
  ),
  all_files AS (
    SELECT o.name::text AS name
    FROM storage.objects o
    WHERE o.bucket_id = 'invoices'
  )
  SELECT (SELECT count(*) FROM inv)::bigint,
         (SELECT count(*) FROM inv
           WHERE EXISTS (
             SELECT 1 FROM all_files f
             WHERE f.name = 'invoice-' || inv.invoice_number || '.pdf'
                OR f.name LIKE '%invoice-' || inv.invoice_number || '.pdf'
           ))::bigint,
         (SELECT count(*) FROM files)::bigint
$function$;
REVOKE ALL ON FUNCTION public.count_invoices_in_range(p_from timestamp with time zone, p_to timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.count_invoices_in_range(p_from timestamp with time zone, p_to timestamp with time zone) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.get_invoice_compression_candidates(p_from timestamp with time zone, p_to timestamp with time zone, p_limit integer DEFAULT 10)
 RETURNS TABLE(file_path text, size_bytes bigint, total_remaining bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'storage'
AS $function$
  WITH eligible AS (
    SELECT o.name::text AS file_path,
           COALESCE((o.metadata->>'size')::bigint, 0) AS size_bytes
    FROM storage.objects o
    WHERE o.bucket_id = 'invoices'
      AND o.created_at >= p_from
      AND o.created_at < p_to
      AND COALESCE((o.metadata->>'size')::bigint, 0) > 307200
      AND NOT EXISTS (
        SELECT 1 FROM public.invoice_compression_logs l
        WHERE l.file_path = o.name
          AND l.status IN ('COMPRESSED','SKIPPED_NOT_SMALLER')
      )
  )
  SELECT e.file_path, e.size_bytes, (SELECT count(*) FROM eligible)::bigint
  FROM eligible e
  ORDER BY e.file_path
  LIMIT GREATEST(p_limit, 1)
$function$;
REVOKE ALL ON FUNCTION public.get_invoice_compression_candidates(p_from timestamp with time zone, p_to timestamp with time zone, p_limit integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_invoice_compression_candidates(p_from timestamp with time zone, p_to timestamp with time zone, p_limit integer) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.gamification_program_has_history(p_game_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- game_id covers both FK shapes; action_id additionally catches any row whose
  -- game_id was already nulled but which still belongs to this program.
  SELECT EXISTS (
           SELECT 1 FROM gamification_points p
            WHERE p.game_id = p_game_id
               OR p.action_id IN (SELECT id FROM gamification_actions WHERE game_id = p_game_id)
         )
      OR EXISTS (SELECT 1 FROM gamification_redemptions WHERE game_id = p_game_id);
$function$;
REVOKE ALL ON FUNCTION public.gamification_program_has_history(p_game_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gamification_program_has_history(p_game_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.gamification_program_usage()
 RETURNS TABLE(game_id uuid, points_rows bigint, points_total numeric, redemptions bigint, activities bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT g.id,
         (SELECT count(*) FROM (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') p
           WHERE p.game_id = g.id
              OR p.action_id IN (SELECT id FROM gamification_actions WHERE game_id = g.id)),
         (SELECT coalesce(sum(p.points), 0) FROM (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') p
           WHERE p.game_id = g.id
              OR p.action_id IN (SELECT id FROM gamification_actions WHERE game_id = g.id)),
         (SELECT count(*) FROM gamification_redemptions r WHERE r.game_id = g.id),
         (SELECT count(*) FROM gamification_actions a WHERE a.game_id = g.id)
    FROM gamification_games g;
$function$;
REVOKE ALL ON FUNCTION public.gamification_program_usage() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gamification_program_usage() TO authenticated;
CREATE OR REPLACE FUNCTION public.tg_gamification_games_block_delete_with_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF public.gamification_program_has_history(OLD.id) THEN
    RAISE EXCEPTION
      'Program "%" has awarded points and cannot be deleted. Deactivate it instead.',
      OLD.name
      USING HINT = 'Deactivating stops new awards and keeps the points history intact.';
  END IF;
  RETURN OLD;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gamification_points_rollup(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(game_id uuid, user_id uuid, points numeric, awards bigint, last_earned timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.game_id,
         p.user_id,
         coalesce(sum(p.points), 0)::numeric,
         count(*)::bigint,
         max(p.earned_at)
    from (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') p
   where (p_from is null or p.earned_at >= p_from::timestamptz)
     -- half-open on the upper bound so the caller's "to" day is included whole,
     -- whatever the time component of the rows in it.
     and (p_to   is null or p.earned_at <  (p_to + 1)::timestamptz)
     -- user_id IS NULL is not a person, so it keeps its place: the UI shows it
     -- as "Not linked to a person" and the totals still reconcile with the
     -- ledger. Only real people are tested for being current.
     and (
       p.user_id is null
       or exists (
         select 1
           from public.profiles pr
           left join public.employees e on e.user_id = pr.id
          where pr.id = p.user_id
            and pr.is_active is not false
            and coalesce(pr.user_status::text, 'active') = 'active'
            and (e.date_of_exit is null or e.date_of_exit > now())
       )
     )
   group by p.game_id, p.user_id;
$function$;
REVOKE ALL ON FUNCTION public.gamification_points_rollup(p_from date, p_to date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gamification_points_rollup(p_from date, p_to date) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_eligible_points(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(id uuid, user_id uuid, game_id uuid, action_id uuid, points numeric, earned_at timestamp with time zone, reference_type text, reference_id uuid, retailer_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT gp.id, gp.user_id, gp.game_id, gp.action_id, gp.points, gp.earned_at,
         gp.reference_type, gp.reference_id, gp.retailer_id
  FROM gamification_points gp
  JOIN gamification_actions ga ON ga.id = gp.action_id
  JOIN profiles pr ON pr.id = gp.user_id
  WHERE gp.earned_at >= p_from AND gp.earned_at <= p_to
    AND COALESCE(gp.status, 'active') = 'active'
    AND (gp.expires_at IS NULL OR gp.expires_at > now())
    AND COALESCE(ga.leaderboard, true) = true
    AND pr.is_active IS NOT FALSE
    AND COALESCE(pr.user_status::text, 'active') = 'active'
    AND NOT EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.user_id = pr.id AND e.date_of_exit IS NOT NULL AND e.date_of_exit <= now()
    );
$function$;
REVOKE ALL ON FUNCTION public.gam_eligible_points(p_from timestamp with time zone, p_to timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.gam_person_programs(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(game_id uuid, program text, category text, points numeric, awards bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT e.game_id,
         g.name AS program,
         g.category,
         SUM(e.points) AS points,
         COUNT(*) AS awards
  FROM public.gam_eligible_points(p_from, p_to) e
  JOIN gamification_games g ON g.id = e.game_id
  WHERE e.user_id = p_user
  GROUP BY e.game_id, g.name, g.category
  ORDER BY SUM(e.points) DESC;
$function$;
REVOKE ALL ON FUNCTION public.gam_person_programs(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_person_programs(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_can_view_detail(p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND ( public.is_system_admin(auth.uid())
        OR COALESCE(public.report_can_view_user(auth.uid(), p_user), false) );
$function$;
REVOKE ALL ON FUNCTION public.gam_can_view_detail(p_user uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_can_view_detail(p_user uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_game_rankings(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(game_id uuid, user_id uuid, full_name text, points numeric, rank bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH agg AS (
    SELECT e.game_id, e.user_id, SUM(e.points) AS points
    FROM public.gam_eligible_points(p_from, p_to) e
    WHERE e.user_id IS NOT NULL AND e.game_id IS NOT NULL
    GROUP BY e.game_id, e.user_id
  )
  SELECT a.game_id,
         a.user_id,
         COALESCE(p.full_name, p.username, 'Unknown') AS full_name,
         a.points,
         RANK() OVER (PARTITION BY a.game_id ORDER BY a.points DESC) AS rank
  FROM agg a
  JOIN profiles p ON p.id = a.user_id
  ORDER BY a.game_id, a.points DESC;
$function$;
REVOKE ALL ON FUNCTION public.gam_game_rankings(p_from timestamp with time zone, p_to timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_game_rankings(p_from timestamp with time zone, p_to timestamp with time zone) TO authenticated;
CREATE OR REPLACE FUNCTION public.van_has_history(p_van_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM van_stock            WHERE van_id = p_van_id)
      OR EXISTS (SELECT 1 FROM van_closing_stock    WHERE van_id = p_van_id)
      OR EXISTS (SELECT 1 FROM van_live_inventory   WHERE van_id = p_van_id)
      OR EXISTS (SELECT 1 FROM van_inward_grn       WHERE van_id = p_van_id)
      OR EXISTS (SELECT 1 FROM van_return_grn       WHERE van_id = p_van_id)
      OR EXISTS (SELECT 1 FROM van_order_fulfillment WHERE van_id = p_van_id)
      OR EXISTS (SELECT 1 FROM van_beat_assignments WHERE van_id = p_van_id);
$function$;
REVOKE ALL ON FUNCTION public.van_has_history(p_van_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.van_has_history(p_van_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.tg_vans_block_delete_with_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_days  bigint;
  v_lines bigint;
BEGIN
  IF public.van_has_history(OLD.id) THEN
    SELECT count(*) INTO v_days FROM van_stock WHERE van_id = OLD.id;
    SELECT count(*) INTO v_lines FROM van_stock_items i
      WHERE i.van_stock_id IN (SELECT id FROM van_stock WHERE van_id = OLD.id);

    RAISE EXCEPTION
      'Van "%" has % days of stock history (% stock lines) and cannot be deleted. Deactivate it instead.',
      OLD.registration_number, v_days, v_lines
      USING HINT = 'Switching the van inactive keeps every stock record; deleting would erase them permanently.';
  END IF;
  RETURN OLD;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_retailer_rocr_30d(p_retailer_id uuid, p_user_id uuid)
 RETURNS TABLE(planned_days integer, productive_days integer, rocr_percent numeric, window_start date, window_end date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start date := (current_date - interval '30 days')::date;
  v_end   date := (current_date - interval '1 day')::date;
BEGIN
  IF auth.uid() IS NULL OR NOT (
    auth.uid() = p_user_id
    OR public.is_subordinate_of(auth.uid(), p_user_id)
    OR public.is_system_admin(auth.uid())
  ) THEN
    RAISE EXCEPTION 'insufficient_privilege' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH days AS (
    SELECT generate_series(v_start, v_end, interval '1 day')::date AS d
  ),
  route_days AS (
    SELECT DISTINCT bp.plan_date::date AS d
    FROM beat_plans bp
    JOIN retailers r ON r.beat_id = bp.beat_id AND r.user_id = bp.user_id
    WHERE r.id = p_retailer_id AND bp.user_id = p_user_id
      AND bp.plan_date BETWEEN v_start AND v_end
  ),
  visit_days AS (
    SELECT DISTINCT v.planned_date::date AS d
    FROM visits v
    WHERE v.retailer_id = p_retailer_id AND v.user_id = p_user_id
      AND v.planned_date BETWEEN v_start AND v_end
  ),
  order_days AS (
    SELECT DISTINCT o.order_date::date AS d
    FROM orders o
    WHERE o.retailer_id = p_retailer_id AND o.user_id = p_user_id
      AND o.status = 'confirmed'
      AND o.order_date BETWEEN v_start AND v_end
  ),
  scored AS (
    SELECT d.d,
           (d.d IN (SELECT d FROM route_days)
         OR d.d IN (SELECT d FROM visit_days)
         OR d.d IN (SELECT d FROM order_days)) AS is_planned,
           d.d IN (SELECT d FROM order_days) AS is_productive
    FROM days d
  )
  SELECT
    count(*) FILTER (WHERE is_planned)::int,
    count(*) FILTER (WHERE is_productive)::int,
    CASE WHEN count(*) FILTER (WHERE is_planned) > 0
      THEN round((count(*) FILTER (WHERE is_productive)::numeric
                  / count(*) FILTER (WHERE is_planned)) * 100, 2)
      ELSE 0 END,
    v_start, v_end
  FROM scored;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_retailer_rocr_30d(p_retailer_id uuid, p_user_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_retailer_rocr_30d(p_retailer_id uuid, p_user_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_activity_rankings(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(action_id uuid, user_id uuid, full_name text, points numeric, awards bigint, rank bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH agg AS (
    SELECT e.action_id, e.user_id, SUM(e.points) AS points, COUNT(*) AS awards
    FROM public.gam_eligible_points(p_from, p_to) e
    WHERE e.user_id IS NOT NULL AND e.action_id IS NOT NULL
    GROUP BY e.action_id, e.user_id
  )
  SELECT a.action_id,
         a.user_id,
         COALESCE(p.full_name, p.username, 'Unknown') AS full_name,
         a.points,
         a.awards,
         RANK() OVER (PARTITION BY a.action_id ORDER BY a.points DESC) AS rank
  FROM agg a
  JOIN profiles p ON p.id = a.user_id
  ORDER BY a.action_id, a.points DESC;
$function$;
CREATE OR REPLACE FUNCTION public.gam_matches_criterion(p_type text, p_ids uuid[], p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_type = 'all' THEN
    RETURN true;
  ELSIF p_ids IS NULL OR array_length(p_ids, 1) IS NULL THEN
    -- a criterion naming nobody matches nobody, rather than everybody
    RETURN false;
  ELSIF p_type = 'users' THEN
    RETURN p_user_id = ANY(p_ids);
  ELSIF p_type = 'manager' THEN
    IF p_user_id = ANY(p_ids) THEN RETURN true; END IF;
    RETURN EXISTS (
      SELECT 1 FROM unnest(p_ids) m(mid),
      LATERAL public.get_all_subordinates(m.mid) s
      WHERE s.subordinate_user_id = p_user_id
    );
  ELSIF p_type = 'territory' THEN
    RETURN EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = p_user_id
        AND p.territories_covered && (SELECT array_agg(x::text) FROM unnest(p_ids) x)
    );
  ELSIF p_type = 'role' THEN
    RETURN EXISTS (
      SELECT 1 FROM public.user_profiles up
      WHERE up.user_id = p_user_id AND up.profile_id = ANY(p_ids)
    );
  END IF;
  RETURN false;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_revenue_by_user(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(user_id uuid, revenue numeric, orders bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT o.user_id,
         COALESCE(SUM(o.total_amount), 0)::numeric AS revenue,
         COUNT(*)::bigint AS orders
  FROM public.orders o
  WHERE o.user_id IS NOT NULL
    AND o.status IN ('confirmed','delivered','dispatched','partial_delivery','processing')
    AND o.created_at >= p_from
    AND o.created_at <= p_to
    AND EXISTS (
      SELECT 1
        FROM public.profiles pr
        LEFT JOIN public.employees e ON e.user_id = pr.id
       WHERE pr.id = o.user_id
         AND pr.is_active IS NOT FALSE
         AND COALESCE(pr.user_status::text, 'active') = 'active'
         AND (e.date_of_exit IS NULL OR e.date_of_exit > now())
    )
  GROUP BY o.user_id;
$function$;
CREATE OR REPLACE FUNCTION public.gam_spend_by_month(p_months integer DEFAULT 12)
 RETURNS TABLE(month date, points numeric, rupees numeric, awards bigint, people bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH bounds AS (
    SELECT date_trunc('month', now())::date - ((GREATEST(p_months,1)-1)||' months')::interval AS start_m
  ),
  months AS (
    SELECT generate_series((SELECT start_m FROM bounds), date_trunc('month', now()), '1 month')::date AS month
  ),
  rate AS (
    SELECT g.id AS game_id,
           COALESCE(NULLIF(g.points_to_rupee_conversion,0),
                    (SELECT NULLIF(s.point_conversion,0) FROM public.gamification_settings s LIMIT 1),
                    1) AS r
    FROM public.gamification_games g
  ),
  agg AS (
    SELECT date_trunc('month', gp.earned_at)::date AS month,
           SUM(gp.points) AS points,
           SUM(gp.points * COALESCE(rate.r,1)) AS rupees,
           COUNT(*) AS awards,
           COUNT(DISTINCT gp.user_id) AS people
    FROM (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') gp
    LEFT JOIN rate ON rate.game_id = gp.game_id
    WHERE gp.earned_at >= (SELECT start_m FROM bounds)
      AND EXISTS (
        SELECT 1
          FROM public.profiles pr
          LEFT JOIN public.employees e ON e.user_id = pr.id
         WHERE pr.id = gp.user_id
           AND pr.is_active IS NOT FALSE
           AND COALESCE(pr.user_status::text, 'active') = 'active'
           AND (e.date_of_exit IS NULL OR e.date_of_exit > now())
      )
    GROUP BY 1
  )
  SELECT m.month,
         COALESCE(a.points,0)::numeric,
         COALESCE(a.rupees,0)::numeric,
         COALESCE(a.awards,0)::bigint,
         COALESCE(a.people,0)::bigint
  FROM months m LEFT JOIN agg a ON a.month = m.month
  ORDER BY m.month;
$function$;
-- Its list of result columns has grown, which needs a new function.
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'get_missed_beat_days' LOOP
    EXECUTE 'DROP FUNCTION ' || f.sig;
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.get_missed_beat_days(p_user uuid, p_lookback integer DEFAULT 14)
 RETURNS TABLE(missed_date date, retailer_count integer, on_leave boolean, attended_count integer, day_ended boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT (p_user = auth.uid() OR public.is_subordinate_of(auth.uid(), p_user)) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH day_stats AS (
    SELECT
      v.planned_date AS d,
      COUNT(*) FILTER (WHERE v.status IN ('productive','unproductive','in-progress','in_progress')) AS attended,
      COUNT(DISTINCT v.retailer_id) FILTER (WHERE v.status IN ('planned','cancelled')) AS unvisited
    FROM visits v
    WHERE v.user_id = p_user
      AND v.planned_date BETWEEN (CURRENT_DATE - p_lookback) AND CURRENT_DATE
    GROUP BY v.planned_date
  )
  SELECT
    ds.d,
    ds.unvisited::integer,
    EXISTS (
      SELECT 1 FROM leave_applications la
      WHERE la.user_id = p_user AND la.status = 'approved'
        AND ds.d BETWEEN la.start_date AND la.end_date
    ),
    ds.attended::integer,
    EXISTS (
      SELECT 1 FROM attendance a
      WHERE a.user_id = p_user AND a.date = ds.d AND a.check_out_time IS NOT NULL
    )
  FROM day_stats ds
  WHERE ds.unvisited > 0
    AND (
      ds.d < CURRENT_DATE
      OR EXISTS (
        SELECT 1 FROM attendance a
        WHERE a.user_id = p_user AND a.date = ds.d AND a.check_out_time IS NOT NULL
      )
    )
  ORDER BY ds.d DESC;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_person_detail(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(id uuid, earned_at timestamp with time zone, points numeric, program text, category text, activity text, trigger_type text, reference_type text, retailer_name text, beat_name text, order_value numeric, order_status text, period_key text, tier_pct numeric, achievement_pct numeric, order_id uuid, retailer_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_full boolean;
BEGIN
  IF p_user IS NULL OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authorised to view award detail'
      USING ERRCODE = '42501';
  END IF;

  -- Your own record, someone who reports to you, or anything at all if you
  -- administer the system, comes back whole.
  v_full := public.is_system_admin(auth.uid())
            OR COALESCE(public.report_can_view_user(auth.uid(), p_user), false);

  RETURN QUERY
  WITH src AS (
    SELECT e.id AS eid, e.earned_at AS eat, e.points AS pts,
           e.game_id, e.action_id, e.reference_id, e.reference_type AS rtype,
           gp.metadata, gp.period_key AS pkey,
           COALESCE(
             e.retailer_id,
             NULLIF(gp.metadata->>'retailer_id','')::uuid,
             NULLIF(gp.metadata->'context'->>'retailer_id','')::uuid
           ) AS rid
    FROM public.gam_eligible_points(p_from, p_to) e
    JOIN (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') gp ON gp.id = e.id
    WHERE e.user_id = p_user
  )
  SELECT s.eid, s.eat, s.pts,
         g.name, g.category, ga.action_name,
         ga.trigger_type, s.rtype,
         CASE WHEN v_full THEN COALESCE(o.retailer_name, r.name) END,
         CASE WHEN v_full THEN r.beat_name END,
         CASE WHEN v_full THEN COALESCE(o.total_amount,
                  NULLIF(s.metadata->>'order_value','')::numeric,
                  NULLIF(s.metadata->'context'->>'order_value','')::numeric) END,
         CASE WHEN v_full THEN o.status END,
         s.pkey,
         NULLIF(s.metadata->>'tier_threshold','')::numeric,
         NULLIF(s.metadata->>'achievement_percent','')::numeric,
         CASE WHEN v_full THEN o.id END,
         CASE WHEN v_full THEN s.rid END
  FROM src s
  JOIN gamification_games g ON g.id = s.game_id
  JOIN gamification_actions ga ON ga.id = s.action_id
  LEFT JOIN orders o ON o.id = s.reference_id
  LEFT JOIN retailers r ON r.id = s.rid
  ORDER BY s.eat DESC;
END;
$function$;
REVOKE ALL ON FUNCTION public.gam_person_detail(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_person_detail(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_person_profile(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(points numeric, awards bigint, programs bigint, days bigint, order_count bigint, order_value numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH src AS (
    SELECT e.id, e.earned_at, e.points, e.game_id, e.reference_id,
           COALESCE(o.total_amount,
                    NULLIF(gp.metadata->>'order_value','')::numeric,
                    NULLIF(gp.metadata->'context'->>'order_value','')::numeric) AS val
    FROM public.gam_eligible_points(p_from, p_to) e
    JOIN (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') gp ON gp.id = e.id
    LEFT JOIN orders o ON o.id = e.reference_id
    WHERE e.user_id = p_user AND auth.uid() IS NOT NULL
  )
  SELECT COALESCE(SUM(points), 0),
         COUNT(*),
         COUNT(DISTINCT game_id),
         COUNT(DISTINCT date_trunc('day', earned_at)),
         COUNT(val),
         COALESCE(SUM(val), 0)
  FROM src;
$function$;
REVOKE ALL ON FUNCTION public.gam_person_profile(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_person_profile(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_person_by_activity(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(program text, category text, activity text, points numeric, awards bigint, order_count bigint, order_value numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH src AS (
    SELECT e.id, e.points, e.game_id, e.action_id,
           COALESCE(o.total_amount,
                    NULLIF(gp.metadata->>'order_value','')::numeric,
                    NULLIF(gp.metadata->'context'->>'order_value','')::numeric) AS val
    FROM public.gam_eligible_points(p_from, p_to) e
    JOIN (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') gp ON gp.id = e.id
    LEFT JOIN orders o ON o.id = e.reference_id
    WHERE e.user_id = p_user AND auth.uid() IS NOT NULL
  )
  SELECT g.name, g.category, ga.action_name,
         COALESCE(SUM(s.points), 0),
         COUNT(*),
         COUNT(s.val),
         COALESCE(SUM(s.val), 0)
  FROM src s
  JOIN gamification_games g ON g.id = s.game_id
  JOIN gamification_actions ga ON ga.id = s.action_id
  GROUP BY g.name, g.category, ga.action_name
  ORDER BY 4 DESC;
$function$;
REVOKE ALL ON FUNCTION public.gam_person_by_activity(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_person_by_activity(p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone) TO authenticated;
CREATE OR REPLACE FUNCTION public.feedback_module_max(p_module text)
 RETURNS TABLE(scored_questions bigint, max_points numeric, display_scale numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT count(*)::bigint,
         COALESCE(SUM(
           CASE WHEN q.question_type = 'rating'
                THEN COALESCE(q.scale_max,5) * q.weight
                ELSE COALESCE((SELECT MAX((o->>'points')::numeric)
                               FROM jsonb_array_elements(COALESCE(q.options,'[]'::jsonb)) o), 0) * q.weight
           END), 0),
         (SELECT display_scale FROM public.feedback_module_config c WHERE c.module = p_module)
  FROM public.feedback_questions q
  WHERE q.module = p_module AND q.is_active AND q.scored;
$function$;
CREATE OR REPLACE FUNCTION public.feedback_move_question(p_id uuid, p_direction text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  me      public.feedback_questions%ROWTYPE;
  nbr     public.feedback_questions%ROWTYPE;
BEGIN
  IF NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only an administrator can reorder questions' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO me FROM public.feedback_questions WHERE id = p_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF p_direction = 'up' THEN
    SELECT * INTO nbr FROM public.feedback_questions
     WHERE module = me.module
       AND (sort_order, id) < (me.sort_order, me.id)
     ORDER BY sort_order DESC, id DESC LIMIT 1;
  ELSE
    SELECT * INTO nbr FROM public.feedback_questions
     WHERE module = me.module
       AND (sort_order, id) > (me.sort_order, me.id)
     ORDER BY sort_order ASC, id ASC LIMIT 1;
  END IF;

  IF NOT FOUND THEN RETURN; END IF;  -- already at the end

  -- equal sort_orders would swap to no effect; separate them first
  IF nbr.sort_order = me.sort_order THEN
    UPDATE public.feedback_questions SET sort_order = me.sort_order +
      CASE WHEN p_direction = 'up' THEN 1 ELSE -1 END
     WHERE id = nbr.id;
  ELSE
    UPDATE public.feedback_questions SET sort_order = me.sort_order  WHERE id = nbr.id;
    UPDATE public.feedback_questions SET sort_order = nbr.sort_order WHERE id = me.id;
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.feedback_protect_builtin_module()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_builtin THEN
      RAISE EXCEPTION 'The % feedback type is built in and cannot be removed. Switch it off instead.', OLD.label
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.is_builtin AND NEW.module <> OLD.module THEN
    RAISE EXCEPTION 'The key of a built-in feedback type cannot be changed'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.is_builtin AND NEW.is_builtin = false THEN
    RAISE EXCEPTION 'A built-in feedback type cannot be converted to a custom one'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.feedback_module_usage(p_module text)
 RETURNS TABLE(questions bigint, responses bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT (SELECT count(*) FROM public.feedback_questions  WHERE module = p_module),
         (SELECT count(*) FROM public.feedback_responses  WHERE module = p_module);
$function$;
CREATE OR REPLACE FUNCTION public.feedback_score(p_module text, p_row jsonb, p_subject_table text DEFAULT NULL::text, p_subject_id uuid DEFAULT NULL::uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cfg   public.feedback_module_config%ROWTYPE;
  q     record;
  raw   text;
  pts   numeric;
  qmax  numeric;
  total numeric := 0;
  maxt  numeric := 0;
BEGIN
  SELECT * INTO cfg FROM public.feedback_module_config WHERE module = p_module;
  IF NOT FOUND OR NOT cfg.scored THEN RETURN NULL; END IF;

  FOR q IN
    SELECT * FROM public.feedback_questions
    WHERE module = p_module AND is_active AND scored
  LOOP
    -- the answer comes from the legacy column when there is one, otherwise
    -- from this submission's stored response
    IF q.field_key IS NOT NULL THEN
      raw := NULLIF(p_row ->> q.field_key, '');
    ELSIF p_subject_id IS NOT NULL THEN
      SELECT NULLIF(COALESCE(r.value_option, r.value_text, r.value_number::text), '')
        INTO raw
        FROM public.feedback_responses r
       WHERE r.question_id = q.id
         AND r.subject_id = p_subject_id
         AND (p_subject_table IS NULL OR r.subject_table = p_subject_table)
       LIMIT 1;
    ELSE
      raw := NULL;
    END IF;

    IF q.question_type = 'rating' THEN
      qmax := COALESCE(q.scale_max, 5) * q.weight;
      pts  := CASE
                WHEN raw IS NULL THEN 0
                WHEN raw ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN LEAST(GREATEST(raw::numeric, 0), COALESCE(q.scale_max, 5)) * q.weight
                ELSE 0
              END;

    ELSIF q.question_type IN ('multi_choice','yes_no') THEN
      SELECT COALESCE(MAX((o->>'points')::numeric), 0) * q.weight INTO qmax
      FROM jsonb_array_elements(COALESCE(q.options, '[]'::jsonb)) o;
      SELECT COALESCE(MAX((o->>'points')::numeric), 0) * q.weight INTO pts
      FROM jsonb_array_elements(COALESCE(q.options, '[]'::jsonb)) o
      WHERE o->>'value' = raw;
      pts := COALESCE(pts, 0);

    ELSE
      CONTINUE;
    END IF;

    maxt  := maxt + COALESCE(qmax, 0);
    total := total + COALESCE(pts, 0);
  END LOOP;

  IF maxt <= 0 OR total <= 0 THEN RETURN 0; END IF;
  RETURN round((total / maxt) * cfg.display_scale, cfg.decimals);
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_is_active_user(p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
      from public.profiles p
      left join public.employees e on e.user_id = p.id
     where p.id = p_user
       and p.is_active is not false
       and coalesce(p.user_status::text, 'active') = 'active'
       and (e.date_of_exit is null or e.date_of_exit > now())
  );
$function$;
REVOKE ALL ON FUNCTION public.gam_is_active_user(p_user uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_is_active_user(p_user uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_scope_users(p_scope text DEFAULT 'hierarchy'::text, p_selected uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(user_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with me as (select auth.uid() as uid),
  root as (
    with recursive up as (
      select me.uid as uid, 0 as depth from me where me.uid is not null
      union all
      select e.manager_id, up.depth + 1
      from public.employees e
      join up on e.user_id = up.uid
      where e.manager_id is not null and up.depth < 20
    )
    select up.uid from up order by up.depth desc limit 1
  ),
  tree as (
    select s.subordinate_user_id as uid
    from root, public.get_all_subordinates(root.uid) s
  ),
  reports as (
    select s.subordinate_user_id as uid
    from me, public.get_all_subordinates(me.uid) s
    where s.level > 0
  ),
  candidate as (
    select uid from (
      select uid from tree where p_scope = 'hierarchy'
      union select uid from reports where p_scope = 'mine'
      union select uid from me where p_scope in ('hierarchy', 'mine')
      union select unnest(coalesce(p_selected, '{}'::uuid[])) where p_scope = 'selected'
    ) s where uid is not null
  )
  select c.uid
  from candidate c
  where public.gam_is_active_user(c.uid);
$function$;
REVOKE ALL ON FUNCTION public.gam_scope_users(p_scope text, p_selected uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_scope_users(p_scope text, p_selected uuid[]) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_selectable_users()
 RETURNS TABLE(user_id uuid, full_name text, profile_picture_url text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.id, coalesce(p.full_name, p.username, 'Unknown')::text, p.profile_picture_url
  from public.profiles p
  left join public.employees e on e.user_id = p.id
  where auth.uid() is not null
    and p.is_active is not false
    and coalesce(p.user_status::text, 'active') = 'active'
    and (e.date_of_exit is null or e.date_of_exit > now())
  group by p.id, p.full_name, p.username, p.profile_picture_url
  order by 2;
$function$;
REVOKE ALL ON FUNCTION public.gam_selectable_users() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_selectable_users() TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_rankings(p_from timestamp with time zone, p_to timestamp with time zone, p_scope text DEFAULT 'hierarchy'::text, p_user_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(user_id uuid, full_name text, profile_picture_url text, points numeric, awards bigint, programs bigint, rank bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with scope as (select s.user_id as uid from public.gam_scope_users(p_scope, p_user_ids) s),
  agg as (
    select e.user_id, sum(e.points) as points, count(*) as awards,
           count(distinct e.game_id) as programs
    from public.gam_eligible_points(p_from, p_to) e
    join scope sc on sc.uid = e.user_id
    where e.user_id is not null group by e.user_id
  ),
  rows as (
    select sc.uid as user_id, coalesce(a.points,0) as points,
           coalesce(a.awards,0) as awards, coalesce(a.programs,0) as programs
    from scope sc left join agg a on a.user_id = sc.uid
  )
  select r.user_id, coalesce(p.full_name, p.username, 'Unknown') as full_name,
         p.profile_picture_url, r.points, r.awards, r.programs,
         rank() over (order by r.points desc) as rank
  from rows r join public.profiles p on p.id = r.user_id
  order by r.points desc, full_name;
$function$;
REVOKE ALL ON FUNCTION public.gam_rankings(p_from timestamp with time zone, p_to timestamp with time zone, p_scope text, p_user_ids uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_rankings(p_from timestamp with time zone, p_to timestamp with time zone, p_scope text, p_user_ids uuid[]) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_admin_award_records(p_game uuid DEFAULT NULL::uuid, p_user uuid DEFAULT NULL::uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, earned_at timestamp with time zone, points numeric, user_id uuid, person text, game_id uuid, program text, category text, activity text, trigger_type text, reference_type text, status text, expires_at timestamp with time zone, period_key text, tier_pct numeric, achievement_pct numeric, retailer_name text, beat_name text, order_value numeric, order_status text, order_id uuid, retailer_id uuid, redacted boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_admin boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authorised to view award records'
      USING ERRCODE = '42501';
  END IF;

  v_admin := COALESCE(public.is_admin_or_manager(), false);

  RETURN QUERY
  WITH src AS (
    SELECT gp.id AS eid, gp.earned_at AS eat, gp.points AS pts,
           gp.user_id AS uid, gp.game_id AS gid, gp.action_id,
           gp.reference_id, gp.reference_type AS rtype,
           gp.status AS st, gp.expires_at AS exp,
           gp.metadata, gp.period_key AS pkey,
           COALESCE(
             gp.retailer_id,
             NULLIF(gp.metadata->>'retailer_id','')::uuid,
             NULLIF(gp.metadata->'context'->>'retailer_id','')::uuid
           ) AS rid,
           (v_admin OR COALESCE(public.report_can_view_user(auth.uid(), gp.user_id), false)) AS full_view
    FROM gamification_points gp
    WHERE
      CASE WHEN p_id IS NOT NULL THEN gp.id = p_id
      ELSE
            gp.game_id IS NOT DISTINCT FROM p_game
        AND gp.user_id IS NOT DISTINCT FROM p_user
        AND (p_from IS NULL OR gp.earned_at >= p_from::timestamptz)
        AND (p_to   IS NULL OR gp.earned_at <  (p_to + 1)::timestamptz)
      END
  )
  SELECT s.eid, s.eat, s.pts,
         s.uid,
         COALESCE(pr.full_name, pr.username, 'Unknown user')::text,
         s.gid,
         g.name, g.category, ga.action_name,
         ga.trigger_type, s.rtype,
         s.st, s.exp, s.pkey,
         NULLIF(s.metadata->>'tier_threshold','')::numeric,
         NULLIF(s.metadata->>'achievement_percent','')::numeric,
         CASE WHEN s.full_view THEN COALESCE(o.retailer_name, r.name) END,
         CASE WHEN s.full_view THEN r.beat_name END,
         CASE WHEN s.full_view THEN COALESCE(o.total_amount,
                  NULLIF(s.metadata->>'order_value','')::numeric,
                  NULLIF(s.metadata->'context'->>'order_value','')::numeric) END,
         CASE WHEN s.full_view THEN o.status END,
         CASE WHEN s.full_view THEN o.id END,
         CASE WHEN s.full_view THEN s.rid END,
         (NOT s.full_view) AND (s.rid IS NOT NULL OR o.id IS NOT NULL)
  FROM src s
  LEFT JOIN gamification_games g ON g.id = s.gid
  LEFT JOIN gamification_actions ga ON ga.id = s.action_id
  LEFT JOIN profiles pr ON pr.id = s.uid
  LEFT JOIN orders o ON o.id = s.reference_id
  LEFT JOIN retailers r ON r.id = s.rid
  ORDER BY s.eat DESC;
END;
$function$;
REVOKE ALL ON FUNCTION public.gam_admin_award_records(p_game uuid, p_user uuid, p_from date, p_to date, p_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_admin_award_records(p_game uuid, p_user uuid, p_from date, p_to date, p_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_period_bounds(p_cadence text, p_ts timestamp with time zone DEFAULT now())
 RETURNS TABLE(period_key text, period_start timestamp with time zone, period_end timestamp with time zone)
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
DECLARE s timestamptz; e timestamptz; k text; fy_start timestamptz; q int;
BEGIN
  IF p_cadence = 'monthly' THEN
    s := date_trunc('month', p_ts);
    e := s + interval '1 month';
    k := to_char(s, 'YYYY-MM');

  ELSIF p_cadence = 'quarterly' THEN
    -- calendar quarters
    s := date_trunc('quarter', p_ts);
    e := s + interval '3 months';
    k := to_char(s, 'YYYY') || '-Q' || extract(quarter from s)::int;

  ELSIF p_cadence = 'half_yearly' THEN
    s := CASE WHEN extract(month from p_ts) <= 6
              THEN date_trunc('year', p_ts)
              ELSE date_trunc('year', p_ts) + interval '6 months' END;
    e := s + interval '6 months';
    k := to_char(s, 'YYYY') || CASE WHEN extract(month from s) = 1 THEN '-H1' ELSE '-H2' END;

  ELSIF p_cadence = 'annual' THEN
    s := date_trunc('year', p_ts);
    e := s + interval '1 year';
    k := to_char(s, 'YYYY');

  ELSIF p_cadence = 'financial_year' THEN
    -- FY starts 1 April
    fy_start := CASE WHEN extract(month from p_ts) >= 4
                     THEN date_trunc('year', p_ts) + interval '3 months'
                     ELSE date_trunc('year', p_ts) - interval '9 months' END;
    s := fy_start;
    e := fy_start + interval '1 year';
    k := 'FY' || to_char(s, 'YYYY') || '-' || to_char(e - interval '1 day', 'YY');

  ELSE
    RETURN;  -- 'never' yields no period
  END IF;

  period_key := k; period_start := s; period_end := e;
  RETURN NEXT;
END; $function$;
CREATE OR REPLACE FUNCTION public.gam_user_points_summary(p_user_id uuid)
 RETURNS TABLE(available numeric, reserved numeric, redeemed numeric, expired numeric, lifetime_earned numeric, archived_earned numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    COALESCE(SUM(p.points) FILTER (WHERE p.status='active'
             AND (p.expires_at IS NULL OR p.expires_at > now())), 0),
    COALESCE(SUM(p.points) FILTER (WHERE p.status='reserved'), 0),
    COALESCE(SUM(p.points) FILTER (WHERE p.status='redeemed'), 0),
    COALESCE(SUM(p.points) FILTER (WHERE p.status='expired'), 0),
    -- reversed points were withdrawn, so they are not part of lifetime earnings
    COALESCE(SUM(p.points) FILTER (WHERE p.status <> 'reversed'), 0),
    COALESCE((SELECT SUM(h.points_earned) FROM gamification_points_history h
               WHERE h.user_id = p_user_id), 0)
  FROM gamification_points p WHERE p.user_id = p_user_id;
$function$;
CREATE OR REPLACE FUNCTION public.gam_redeem_request(p_user_id uuid, p_points numeric, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  st          gamification_settings%ROWTYPE;
  v_avail     numeric;
  v_left      numeric;
  v_red_id    uuid;
  v_req_id    uuid;
  v_last      timestamptz;
  r           record;
  v_take      numeric;
  v_pk        text;
BEGIN
  SELECT * INTO st FROM gamification_settings LIMIT 1;
  IF st.engine_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'Gamification is currently disabled';
  END IF;
  IF p_points IS NULL OR p_points <= 0 THEN
    RAISE EXCEPTION 'Redemption amount must be greater than zero';
  END IF;

  -- policy gates
  IF p_points < COALESCE(st.redeem_min_points, 0) THEN
    RAISE EXCEPTION 'You need at least % points to redeem', st.redeem_min_points;
  END IF;
  IF COALESCE(st.redeem_multiple_of, 0) > 0
     AND (p_points::numeric % st.redeem_multiple_of) <> 0 THEN
    RAISE EXCEPTION 'Redemption must be in multiples of % points', st.redeem_multiple_of;
  END IF;
  IF st.redeem_max_per_request IS NOT NULL AND p_points > st.redeem_max_per_request THEN
    RAISE EXCEPTION 'You can redeem at most % points in one request', st.redeem_max_per_request;
  END IF;
  IF COALESCE(st.redeem_cooldown_days, 0) > 0 THEN
    SELECT MAX(requested_at) INTO v_last FROM gamification_redemptions
     WHERE user_id = p_user_id AND status <> 'rejected';
    IF v_last IS NOT NULL AND v_last > now() - make_interval(days => st.redeem_cooldown_days) THEN
      RAISE EXCEPTION 'You can raise another request after % day(s)', st.redeem_cooldown_days;
    END IF;
  END IF;

  -- lock this user's spendable rows so two requests cannot claim the same points
  PERFORM 1 FROM gamification_points
   WHERE user_id = p_user_id AND status = 'active' FOR UPDATE;

  SELECT COALESCE(SUM(points),0) INTO v_avail FROM gamification_points
   WHERE user_id = p_user_id AND status = 'active'
     AND (expires_at IS NULL OR expires_at > now());
  IF v_avail < p_points THEN
    RAISE EXCEPTION 'Insufficient balance: you have % of the % points needed', v_avail, p_points;
  END IF;

  SELECT period_key INTO v_pk FROM gam_period_bounds(st.reset_cadence, now());

  INSERT INTO gamification_redemptions
    (user_id, points_redeemed, voucher_amount, status, requested_at, period_key, policy_snapshot)
  VALUES (p_user_id, p_points, p_points * COALESCE(st.point_conversion,1),
          'pending', now(), v_pk,
          jsonb_build_object('min', st.redeem_min_points, 'multiple_of', st.redeem_multiple_of,
                             'max_per_request', st.redeem_max_per_request,
                             'cooldown_days', st.redeem_cooldown_days,
                             'requires_approval', st.redeem_requires_approval,
                             'conversion', st.point_conversion, 'note', p_note))
  RETURNING id INTO v_red_id;

  -- Reserve oldest-first. The boundary row is SPLIT rather than swallowed, so
  -- a 30-point redemption against a 100-point row leaves 70 spendable.
  v_left := p_points;
  FOR r IN SELECT * FROM gamification_points
            WHERE user_id = p_user_id AND status='active'
              AND (expires_at IS NULL OR expires_at > now())
            ORDER BY earned_at ASC, id ASC
  LOOP
    EXIT WHEN v_left <= 0;
    v_take := LEAST(r.points, v_left);

    IF v_take = r.points THEN
      UPDATE gamification_points
         SET status='reserved', redemption_id=v_red_id WHERE id=r.id;
    ELSE
      UPDATE gamification_points SET points = points - v_take WHERE id = r.id;
      INSERT INTO gamification_points
        (action_id, points, reference_type, reference_id, earned_at, metadata,
         user_id, game_id, expires_at, status, period_key, retailer_id, redemption_id)
      VALUES (r.action_id, v_take, r.reference_type, r.reference_id, r.earned_at,
              COALESCE(r.metadata,'{}'::jsonb) || jsonb_build_object('split_from', r.id),
              r.user_id, r.game_id, r.expires_at, 'reserved', r.period_key,
              r.retailer_id, v_red_id);
    END IF;
    v_left := v_left - v_take;
  END LOOP;

  IF v_left > 0 THEN
    RAISE EXCEPTION 'Could not reserve the full amount (% short)', v_left;
  END IF;

  IF st.redeem_requires_approval THEN
    v_req_id := create_approval_request('gamification_redemption', v_red_id, p_user_id);
    IF v_req_id IS NULL THEN
      -- policy says approve, but no approver could be resolved: fail loudly
      -- rather than silently handing out points.
      RAISE EXCEPTION 'No approver is configured for redemptions. Ask an admin to set the approval policy.';
    END IF;
    UPDATE gamification_redemptions SET approval_request_id = v_req_id WHERE id = v_red_id;
  ELSE
    PERFORM gam_settle_redemption(v_red_id, true, p_user_id, 'Auto-approved by policy');
  END IF;

  RETURN v_red_id;
END; $function$;
CREATE OR REPLACE FUNCTION public.gam_settle_redemption(p_redemption_id uuid, p_approved boolean, p_by uuid DEFAULT NULL::uuid, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_status text; v_uid uuid := auth.uid(); v_user uuid;
BEGIN
  IF v_uid IS NOT NULL AND NOT public.gam_can_settle_redemption(p_redemption_id) THEN
    RAISE EXCEPTION 'Your profile does not have permission to settle this redemption'
      USING ERRCODE = '42501';
  END IF;

  SELECT status, user_id INTO v_status, v_user
    FROM public.gamification_redemptions WHERE id = p_redemption_id;
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Redemption % not found', p_redemption_id;
  END IF;
  IF v_status <> 'pending' THEN RETURN; END IF;

  IF p_approved THEN
    UPDATE public.gamification_redemptions
       SET status = 'approved',
           approved_by = COALESCE(p_by, v_uid),
           approved_at = now(),
           processed_at = now(),
           processed_by = COALESCE(p_by, v_uid)
     WHERE id = p_redemption_id;

    PERFORM public.send_notification(
      v_user, 'Redemption approved',
      'Your redemption was approved. Payment is being arranged.',
      'success', 'gamification_redemptions', p_redemption_id);
  ELSE
    UPDATE public.gamification_points
       SET status = 'active', redemption_id = NULL
     WHERE redemption_id = p_redemption_id AND status = 'reserved';

    UPDATE public.gamification_redemptions
       SET status = 'rejected', processed_at = now(),
           processed_by = COALESCE(p_by, v_uid),
           rejection_reason = COALESCE(p_reason, 'Rejected')
     WHERE id = p_redemption_id;

    PERFORM public.send_notification(
      v_user, 'Redemption rejected', COALESCE(p_reason, 'Rejected'),
      'warning', 'gamification_redemptions', p_redemption_id);
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_gam_redemption_approval_complete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.entity_type <> 'gamification_redemption' THEN RETURN NEW; END IF;
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;

  IF NEW.status = 'approved' THEN
    PERFORM gam_settle_redemption(NEW.entity_id, true, NEW.final_approved_by, NULL);
  ELSIF NEW.status = 'rejected' THEN
    PERFORM gam_settle_redemption(NEW.entity_id, false, NEW.final_approved_by,
             (SELECT rejection_reason FROM approval_steps
               WHERE approval_request_id = NEW.id AND status='rejected'
               ORDER BY action_taken_at DESC LIMIT 1));
  END IF;
  RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.gam_run_period_reset(p_dry_run boolean DEFAULT false)
 RETURNS TABLE(period_key text, users_archived integer, points_expired numeric, note text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  st gamification_settings%ROWTYPE; cur_start timestamptz; b record;
  v_users int := 0; v_exp numeric := 0; u record; v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NOT NULL AND NOT public.is_system_admin(v_uid) THEN
    RAISE EXCEPTION 'Your profile does not have permission to run a points reset';
  END IF;

  SELECT * INTO st FROM gamification_settings LIMIT 1;
  IF st.reset_cadence = 'never' THEN
    RETURN QUERY SELECT NULL::text, 0, 0::numeric, 'points never lapse - nothing to close';
    RETURN;
  END IF;

  SELECT gb.period_start INTO cur_start FROM gam_period_bounds(st.reset_cadence, now()) gb;
  SELECT * INTO b FROM gam_period_bounds(st.reset_cadence, cur_start - interval '1 second');

  IF now() < b.period_end + make_interval(days => COALESCE(st.reset_grace_days,0)) THEN
    RETURN QUERY SELECT b.period_key, 0, 0::numeric,
      format('inside the %s-day grace window after %s',
             COALESCE(st.reset_grace_days,0), b.period_end::date);
    RETURN;
  END IF;

  IF st.last_reset_period IS NOT DISTINCT FROM b.period_key THEN
    RETURN QUERY SELECT b.period_key, 0, 0::numeric, 'already closed';
    RETURN;
  END IF;

  FOR u IN SELECT DISTINCT user_id FROM gamification_points WHERE user_id IS NOT NULL
  LOOP
    DECLARE v_earned numeric; v_red numeric; v_expd numeric;
            v_open numeric; v_close numeric; v_life numeric;
    BEGIN
      SELECT COALESCE(SUM(points) FILTER (WHERE earned_at >= b.period_start
                                            AND earned_at <  b.period_end), 0),
             COALESCE(SUM(points) FILTER (WHERE status='redeemed' AND earned_at < b.period_end), 0),
             COALESCE(SUM(points) FILTER (WHERE status='expired'  AND earned_at < b.period_end), 0),
             COALESCE(SUM(points) FILTER (WHERE earned_at < b.period_start), 0),
             COALESCE(SUM(points), 0)
        INTO v_earned, v_red, v_expd, v_open, v_life
        FROM gamification_points WHERE user_id = u.user_id;

      SELECT COALESCE(SUM(points),0) INTO v_close FROM gamification_points
       WHERE user_id = u.user_id AND status='active' AND earned_at < b.period_end;

      IF NOT p_dry_run THEN
        INSERT INTO gamification_points_history
          (user_id, period_key, period_type, period_start, period_end,
           opening_balance, points_earned, points_redeemed, points_expired,
           closing_balance, lifetime_earned, reset_mode)
        VALUES (u.user_id, b.period_key, st.reset_cadence, b.period_start, b.period_end,
                v_open, v_earned, v_red, v_expd, v_close, v_life, st.reset_mode)
        ON CONFLICT (user_id, period_key) DO UPDATE SET
          points_earned=EXCLUDED.points_earned, points_redeemed=EXCLUDED.points_redeemed,
          points_expired=EXCLUDED.points_expired, closing_balance=EXCLUDED.closing_balance,
          lifetime_earned=EXCLUDED.lifetime_earned, archived_at=now();
      END IF;
      v_users := v_users + 1;
    END;
  END LOOP;

  -- Points RESERVED against an open approval are never lapsed; that request
  -- has to resolve on its own terms first.
  IF st.reset_mode = 'expire' THEN
    IF p_dry_run THEN
      SELECT COALESCE(SUM(points),0) INTO v_exp FROM gamification_points
       WHERE status='active' AND earned_at < b.period_end;
    ELSE
      WITH x AS (UPDATE gamification_points SET status='expired'
                  WHERE status='active' AND earned_at < b.period_end RETURNING points)
      SELECT COALESCE(SUM(points),0) INTO v_exp FROM x;
    END IF;
  END IF;

  IF NOT p_dry_run THEN
    UPDATE gamification_settings SET last_reset_period = b.period_key, updated_at = now();
  END IF;

  RETURN QUERY SELECT b.period_key, v_users, v_exp,
    CASE WHEN p_dry_run THEN 'dry run - nothing written' ELSE 'closed' END;
END; $function$;
CREATE OR REPLACE FUNCTION public.gam_available_to_redeem(p_user uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select greatest(
    0,
    public.gam_user_balance(p_user)
      - coalesce((
          select sum(
                   greatest(
                     0,
                     r.points_redeemed - coalesce((
                       select sum(gp.points)
                       from public.gamification_points gp
                       where gp.redemption_id = r.id
                         and gp.status = 'reserved'
                     ), 0)
                   )
                 )
          from public.gamification_redemptions r
          where r.user_id = p_user
            and r.status in ('pending', 'approved')
        ), 0)
  );
$function$;
REVOKE ALL ON FUNCTION public.gam_available_to_redeem(p_user uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_available_to_redeem(p_user uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_burn_points(p_user uuid, p_amount numeric, p_redemption uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r        record;
  v_left   numeric := p_amount;
  v_take   numeric;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Redemption amount must be positive';
  END IF;

  FOR r IN
    SELECT id, points
    FROM public.gamification_points
    WHERE user_id = p_user
      AND status = 'active'
      AND points > 0
      AND (expires_at IS NULL OR expires_at > now())
    ORDER BY earned_at ASC, id ASC
    FOR UPDATE
  LOOP
    EXIT WHEN v_left <= 0;

    v_take := LEAST(r.points, v_left);

    IF v_take = r.points THEN
      UPDATE public.gamification_points
         SET status = 'redeemed', redemption_id = p_redemption
       WHERE id = r.id;
    ELSE
      UPDATE public.gamification_points
         SET points = r.points - v_take
       WHERE id = r.id;

      INSERT INTO public.gamification_points
        (action_id, points, reference_type, reference_id, earned_at, metadata,
         user_id, game_id, expires_at, status, period_key, retailer_id, redemption_id)
      SELECT action_id, v_take, reference_type, reference_id, earned_at,
             coalesce(metadata, '{}'::jsonb) || jsonb_build_object('split_from', gp.id::text),
             user_id, game_id, expires_at, 'redeemed', period_key, retailer_id, p_redemption
      FROM public.gamification_points gp
      WHERE gp.id = r.id;
    END IF;

    v_left := v_left - v_take;
  END LOOP;

  IF v_left > 0 THEN
    RAISE EXCEPTION 'Not enough redeemable points: short by %', v_left
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN p_amount;
END;
$function$;
REVOKE ALL ON FUNCTION public.gam_burn_points(p_user uuid, p_amount numeric, p_redemption uuid) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.gam_has_redemption_queue()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select auth.uid() is not null
     and (
       coalesce(public.is_admin_or_manager(), false)
       or exists (select 1 from public.get_all_subordinates(auth.uid()) s where s.level > 0)
       or exists (select 1 from public.approval_steps s where s.approver_id = auth.uid())
     );
$function$;
REVOKE ALL ON FUNCTION public.gam_has_redemption_queue() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_has_redemption_queue() TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_decide_redemption(p_id uuid, p_approve boolean, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_me  uuid := auth.uid();
  v_r   record;
  v_req record;
  v_res jsonb;
BEGIN
  SELECT * INTO v_r FROM public.gamification_redemptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption not found'; END IF;

  IF NOT public.gam_can_settle_redemption(p_id) THEN
    RAISE EXCEPTION 'You cannot action this request' USING ERRCODE = '42501';
  END IF;

  IF v_r.status <> 'pending' THEN
    RAISE EXCEPTION 'This request is already %', v_r.status USING ERRCODE = 'check_violation';
  END IF;

  IF NOT p_approve AND (p_reason IS NULL OR btrim(p_reason) = '') THEN
    RAISE EXCEPTION 'Give a reason -- it is the only thing the rep will see';
  END IF;

  IF v_r.approval_request_id IS NOT NULL THEN
    SELECT * INTO v_req FROM public.approval_requests WHERE id = v_r.approval_request_id;

    IF FOUND AND v_req.status = 'pending' THEN
      v_res := public.process_approval_step(
        v_r.approval_request_id, v_me,
        CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
        NULLIF(btrim(COALESCE(p_reason, '')), ''));

      IF NOT COALESCE((v_res->>'success')::boolean, false) THEN
        RAISE EXCEPTION '%', COALESCE(v_res->>'message', 'The approval engine refused this step')
          USING ERRCODE = 'check_violation';
      END IF;

      RETURN;
    END IF;
  END IF;

  PERFORM public.gam_settle_redemption(p_id, p_approve, v_me, p_reason);
END;
$function$;
REVOKE ALL ON FUNCTION public.gam_decide_redemption(p_id uuid, p_approve boolean, p_reason text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_decide_redemption(p_id uuid, p_approve boolean, p_reason text) TO authenticated;
COMMIT;
