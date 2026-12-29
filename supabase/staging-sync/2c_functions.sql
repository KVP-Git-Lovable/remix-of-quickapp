-- Staging sync, part 2c: functions, file 3 of 4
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
  IF to_regprocedure('public.gam_decide_redemption(uuid,boolean,text)') IS NULL THEN
    RAISE EXCEPTION 'Run the earlier parts of the staging sync first. Nothing was changed.';
  END IF;
END $$;


-- ----------------------------------------------------------------------
-- Functions gam_mark_redemption_paid to tg_enforce_order_limits
-- ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gam_mark_redemption_paid(p_id uuid, p_mode text, p_reference text, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_r  record;
  v_reserved numeric;
BEGIN
  SELECT * INTO v_r FROM public.gamification_redemptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption not found'; END IF;

  IF NOT public.gam_can_settle_redemption(p_id) THEN
    RAISE EXCEPTION 'You cannot action this request' USING ERRCODE = '42501';
  END IF;

  IF v_r.status <> 'approved' THEN
    RAISE EXCEPTION 'Only an approved request can be marked paid (this one is %)', v_r.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_mode IS NULL OR btrim(p_mode) = '' OR p_reference IS NULL OR btrim(p_reference) = '' THEN
    RAISE EXCEPTION 'Record how it was paid and a reference';
  END IF;

  SELECT COALESCE(sum(points), 0) INTO v_reserved
  FROM public.gamification_points
  WHERE redemption_id = p_id AND status = 'reserved';

  IF v_reserved > 0 THEN
    UPDATE public.gamification_points
       SET status = 'redeemed'
     WHERE redemption_id = p_id AND status = 'reserved';
  ELSE
    PERFORM public.gam_burn_points(v_r.user_id, v_r.points_redeemed, p_id);
  END IF;

  UPDATE public.gamification_redemptions
     SET status = 'paid', paid_by = v_me, paid_at = now(),
         payment_mode = btrim(p_mode),
         payment_reference = btrim(p_reference),
         payment_note = nullif(btrim(coalesce(p_note, '')), ''),
         voucher_code = coalesce(voucher_code, btrim(p_reference))
   WHERE id = p_id;

  PERFORM public.send_notification(
    v_r.user_id, 'Reward sent',
    format('%s%s redemption has been sent.', '₹', trunc(v_r.voucher_amount)),
    'success', 'gamification_redemptions', p_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.gam_mark_redemption_paid(p_id uuid, p_mode text, p_reference text, p_note text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_mark_redemption_paid(p_id uuid, p_mode text, p_reference text, p_note text) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_cancel_redemption(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_r record;
BEGIN
  SELECT * INTO v_r FROM public.gamification_redemptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption not found'; END IF;
  IF v_r.user_id <> auth.uid() THEN
    RAISE EXCEPTION 'That is not your request' USING ERRCODE = '42501';
  END IF;
  IF v_r.status <> 'pending' THEN
    RAISE EXCEPTION 'Once a manager has actioned it, it is no longer yours to withdraw'
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.gamification_points
     SET status = 'active', redemption_id = NULL
   WHERE redemption_id = p_id AND status = 'reserved';

  UPDATE public.gamification_redemptions
     SET status = 'cancelled', cancelled_at = now()
   WHERE id = p_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.gam_cancel_redemption(p_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_cancel_redemption(p_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_my_redemptions()
 RETURNS TABLE(id uuid, points_redeemed numeric, voucher_amount numeric, status text, requested_at timestamp with time zone, approved_at timestamp with time zone, approved_by_name text, paid_at timestamp with time zone, paid_by_name text, payment_mode text, payment_reference text, rejection_reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select r.id, r.points_redeemed, r.voucher_amount, r.status,
         r.requested_at, r.approved_at,
         coalesce(ap.full_name, ap.username)::text,
         r.paid_at,
         coalesce(pp.full_name, pp.username)::text,
         r.payment_mode, r.payment_reference, r.rejection_reason
  from public.gamification_redemptions r
  left join public.profiles ap on ap.id = r.approved_by
  left join public.profiles pp on pp.id = coalesce(r.paid_by, r.processed_by)
  where r.user_id = auth.uid()
  order by r.requested_at desc;
$function$;
REVOKE ALL ON FUNCTION public.gam_my_redemptions() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_my_redemptions() TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_can_settle_redemption(p_redemption uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select auth.uid() is not null
     and exists (
       select 1
       from public.gamification_redemptions r
       where r.id = p_redemption
         and r.user_id <> auth.uid()
         and (
           coalesce(public.is_admin_or_manager(), false)
           or (r.approval_request_id is not null
               and coalesce(public.is_approver_for_request(r.approval_request_id, auth.uid()), false))
           or exists (
             select 1 from public.get_all_subordinates(auth.uid()) s
             where s.subordinate_user_id = r.user_id and s.level > 0
           )
         )
     );
$function$;
REVOKE ALL ON FUNCTION public.gam_can_settle_redemption(p_redemption uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_can_settle_redemption(p_redemption uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_approver_roles()
 RETURNS TABLE(id uuid, name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select sp.id, sp.name::text
  from public.security_profiles sp
  where auth.uid() is not null
  order by sp.name;
$function$;
REVOKE ALL ON FUNCTION public.gam_approver_roles() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_approver_roles() TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_redemption_queue(p_statuses text[] DEFAULT NULL::text[])
 RETURNS TABLE(id uuid, user_id uuid, person text, points_redeemed numeric, voucher_amount numeric, status text, requested_at timestamp with time zone, approved_at timestamp with time zone, approved_by_name text, paid_at timestamp with time zone, paid_by_name text, payment_mode text, payment_reference text, payment_note text, rejection_reason text, balance numeric, available numeric, approval_request_id uuid, my_turn boolean, routed_to text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select r.id, r.user_id,
         coalesce(p.full_name, p.username, 'Unknown user')::text,
         r.points_redeemed, r.voucher_amount, r.status,
         r.requested_at, r.approved_at,
         coalesce(ap.full_name, ap.username)::text,
         r.paid_at,
         coalesce(pp.full_name, pp.username)::text,
         r.payment_mode, r.payment_reference, r.payment_note, r.rejection_reason,
         public.gam_user_balance(r.user_id),
         public.gam_available_to_redeem(r.user_id),
         r.approval_request_id,
         (coalesce(public.is_admin_or_manager(), false)
          or r.approval_request_id is null
          or exists (select 1 from public.approval_steps s
                      where s.approval_request_id = r.approval_request_id
                        and s.approver_id = auth.uid() and s.status = 'pending')),
         (select string_agg(coalesce(m.full_name, m.username), ', ' order by s.level, m.full_name)
            from public.approval_steps s
            join public.profiles m on m.id = s.approver_id
           where s.approval_request_id = r.approval_request_id
             and s.status = 'pending')::text
  from public.gamification_redemptions r
  join public.profiles p on p.id = r.user_id
  left join public.profiles ap on ap.id = r.approved_by
  left join public.profiles pp on pp.id = coalesce(r.paid_by, r.processed_by)
  where public.gam_can_settle_redemption(r.id)
    and (p_statuses is null or r.status = any(p_statuses))
  order by
    case r.status when 'pending' then 0 when 'approved' then 1 else 2 end,
    r.requested_at asc;
$function$;
REVOKE ALL ON FUNCTION public.gam_redemption_queue(p_statuses text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_redemption_queue(p_statuses text[]) TO authenticated;
CREATE OR REPLACE FUNCTION public.loyalty_period_bounds(p_period text, p_ts timestamp with time zone DEFAULT now())
 RETURNS TABLE(period_key text, period_start timestamp with time zone, period_end timestamp with time zone)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_period = 'lifetime' THEN
    period_key := 'lifetime'; period_start := '-infinity'::timestamptz;
    period_end := 'infinity'::timestamptz; RETURN NEXT; RETURN;
  END IF;
  RETURN QUERY SELECT b.period_key, b.period_start, b.period_end
               FROM public.gam_period_bounds(p_period, p_ts) b;
END; $function$;
CREATE OR REPLACE FUNCTION public.loyalty_record_tier_awards()
 RETURNS TABLE(for_entity text, badges_awarded integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  WITH ins AS (
    INSERT INTO public.loyalty_tier_awards AS w
      (entity_type, entity_id, tier_name, tier_rank, period_key, points_at_award)
    SELECT s.entity_type, s.entity_id, t.tier_name, t.sort_order, s.period_key, s.period_points
    FROM public.v_loyalty_status s
    JOIN public.retailer_loyalty_tiers t
      ON t.entity_type = s.entity_type AND t.is_active
     AND s.period_points >= t.min_points
    ON CONFLICT (entity_type, entity_id, tier_name) DO NOTHING
    RETURNING w.entity_type AS et
  )
  SELECT i.et, count(*)::int FROM ins i GROUP BY i.et;
END; $function$;
CREATE OR REPLACE FUNCTION public.tg_guard_locked_tiers()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_locked boolean;
BEGIN
  SELECT is_locked INTO v_locked FROM loyalty_tier_config
   WHERE entity_type = COALESCE(NEW.entity_type, OLD.entity_type);

  IF COALESCE(v_locked, false) THEN
    -- Renaming, recolouring or reordering a badge is cosmetic and stays open.
    -- Only the numbers that move retailers between badges are held.
    IF TG_OP = 'DELETE'
       OR (TG_OP = 'INSERT')
       OR (TG_OP = 'UPDATE' AND (NEW.min_points IS DISTINCT FROM OLD.min_points
                              OR NEW.max_points IS DISTINCT FROM OLD.max_points
                              OR NEW.is_active  IS DISTINCT FROM OLD.is_active)) THEN
      RAISE EXCEPTION
        'Badge levels for % are locked. Unlock them before changing the point ranges.',
        COALESCE(NEW.entity_type, OLD.entity_type);
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $function$;
CREATE OR REPLACE FUNCTION public.loyalty_set_tier_lock(p_entity text, p_locked boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NOT NULL AND NOT public.is_system_admin(v_uid) THEN
    RAISE EXCEPTION 'Your profile does not have permission to unlock badge levels';
  END IF;
  UPDATE loyalty_tier_config
     SET is_locked = p_locked,
         locked_at = CASE WHEN p_locked THEN now() ELSE locked_at END,
         locked_by = CASE WHEN p_locked THEN v_uid ELSE locked_by END,
         updated_at = now()
   WHERE entity_type = p_entity;
  RETURN p_locked;
END; $function$;
CREATE OR REPLACE FUNCTION public.loyalty_overview(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(retailer_id uuid, retailer_name text, beat_name text, city text, category text, phone text, owner_id uuid, assigned_user text, orders bigint, revenue numeric, last_order date, points_earned numeric, points_redeemed numeric, points_balance numeric, points_value_rs numeric, loyalty_cost_pct numeric, gifts_given bigint, tier_name text, tier_colour text, tier_icon text, tier_rank integer, next_tier text, points_to_next numeric, has_badge boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH conv AS (
    SELECT COALESCE(MAX(points_to_rupee_conversion),10) AS c
    FROM retailer_loyalty_programs WHERE is_active
  ),
  s AS (
    SELECT o.retailer_id, count(*) AS orders, COALESCE(SUM(o.total_amount),0) AS revenue,
           MAX(o.order_date) AS last_order
    FROM orders o
    WHERE o.status='confirmed' AND o.retailer_id IS NOT NULL
      AND (p_from IS NULL OR o.order_date >= p_from)
      AND (p_to   IS NULL OR o.order_date <= p_to)
    GROUP BY o.retailer_id
  ),
  p AS (
    SELECT x.retailer_id, COALESCE(SUM(x.points),0) AS pts
    FROM retailer_loyalty_points x
    WHERE (p_from IS NULL OR x.earned_at >= p_from::timestamptz)
      AND (p_to   IS NULL OR x.earned_at <  (p_to + 1)::timestamptz)
    GROUP BY x.retailer_id
  ),
  g AS (
    SELECT x.retailer_id,
           count(*) FILTER (WHERE x.status IN ('approved','fulfilled','completed')) AS given,
           COALESCE(SUM(x.points_redeemed) FILTER (
             WHERE x.status IN ('approved','fulfilled','completed')),0) AS redeemed
    FROM retailer_gift_redemptions x GROUP BY x.retailer_id
  )
  SELECT r.id, r.name, r.beat_name, r.city, r.category, r.phone, r.owner_id,
         pr.full_name,
         COALESCE(s.orders,0), COALESCE(s.revenue,0), s.last_order,
         COALESCE(p.pts,0), COALESCE(g.redeemed,0), COALESCE(p.pts,0)-COALESCE(g.redeemed,0),
         ROUND(COALESCE(p.pts,0)/NULLIF(c.c,0),2),
         CASE WHEN COALESCE(s.revenue,0)>0
              THEN ROUND(100*(COALESCE(p.pts,0)/NULLIF(c.c,0))/s.revenue,2) END,
         COALESCE(g.given,0),
         st.effective_tier, st.tier_colour, st.tier_icon, st.tier_rank,
         st.next_tier, st.points_to_next,
         -- "has a badge" means they have actually earned one, not that they
         -- happen to sit in the entry band at zero points.
         EXISTS (SELECT 1 FROM loyalty_tier_awards w
                  WHERE w.entity_type='retailer' AND w.entity_id=r.id AND w.tier_rank > 1)
  FROM retailers r
  CROSS JOIN conv c
  LEFT JOIN s ON s.retailer_id=r.id
  LEFT JOIN p ON p.retailer_id=r.id
  LEFT JOIN g ON g.retailer_id=r.id
  LEFT JOIN profiles pr ON pr.id=r.owner_id
  LEFT JOIN v_loyalty_status st ON st.entity_type='retailer' AND st.entity_id=r.id;
$function$;
CREATE OR REPLACE FUNCTION public.tg_van_sync_odometer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Only ever moves forward: a tracker reporting a stale or lower value must
  -- not wind the vehicle back.
  UPDATE public.vans
     SET current_odometer_km = NEW.reading_km,
         odometer_updated_at = NEW.recorded_at,
         updated_at = now()
   WHERE id = NEW.van_id
     AND (current_odometer_km IS NULL
          OR NEW.reading_km >= current_odometer_km
          OR odometer_updated_at IS NULL
          OR NEW.recorded_at > odometer_updated_at);
  RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.van_ingest_odometer(p_device_id text, p_reading_km numeric, p_recorded_at timestamp with time zone DEFAULT now(), p_latitude numeric DEFAULT NULL::numeric, p_longitude numeric DEFAULT NULL::numeric, p_raw jsonb DEFAULT NULL::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_van uuid; v_id uuid;
BEGIN
  SELECT id INTO v_van FROM public.vans WHERE device_id = p_device_id;
  IF v_van IS NULL THEN
    RAISE EXCEPTION 'No van is registered against tracker %', p_device_id
      USING ERRCODE = 'no_data_found';
  END IF;
  IF p_reading_km IS NULL OR p_reading_km < 0 THEN
    RAISE EXCEPTION 'Odometer reading must be zero or more';
  END IF;
  INSERT INTO public.van_odometer_readings
    (van_id, reading_km, recorded_at, source, device_id, latitude, longitude, raw)
  VALUES (v_van, p_reading_km, p_recorded_at, 'device', p_device_id,
          p_latitude, p_longitude, p_raw)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $function$;
CREATE OR REPLACE FUNCTION public.van_autofill_day_km(p_van uuid, p_date date)
 RETURNS TABLE(start_km numeric, end_km numeric, total_km numeric, note text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_start numeric; v_end numeric; v_had_start numeric; v_had_end numeric;
BEGIN
  SELECT NULLIF(vs.start_km,0), NULLIF(vs.end_km,0) INTO v_had_start, v_had_end
    FROM van_stock vs WHERE vs.van_id = p_van AND vs.stock_date = p_date;

  SELECT min(r.reading_km), max(r.reading_km) INTO v_start, v_end
  FROM van_odometer_readings r
  WHERE r.van_id = p_van
    AND r.recorded_at >= p_date::timestamptz
    AND r.recorded_at <  (p_date + 1)::timestamptz;

  IF v_start IS NULL THEN
    RETURN QUERY SELECT vs.start_km, vs.end_km, vs.total_km,
                        'no tracker readings for that day'::text
                 FROM van_stock vs WHERE vs.van_id=p_van AND vs.stock_date=p_date;
    RETURN;
  END IF;

  UPDATE van_stock vs
     SET start_km = COALESCE(NULLIF(vs.start_km,0), v_start),
         end_km   = COALESCE(NULLIF(vs.end_km,0),   v_end),
         updated_at = now()
   WHERE vs.van_id = p_van AND vs.stock_date = p_date;

  RETURN QUERY
    SELECT vs.start_km, vs.end_km, vs.total_km,
           CASE WHEN v_had_start IS NOT NULL AND v_had_end IS NOT NULL
                     THEN 'kept the keyed values'::text
                WHEN v_had_start IS NOT NULL OR v_had_end IS NOT NULL
                     THEN 'filled the missing end from tracker'::text
                ELSE 'filled from tracker'::text END
    FROM van_stock vs WHERE vs.van_id=p_van AND vs.stock_date=p_date;
END; $function$;
CREATE OR REPLACE FUNCTION public.van_service_due()
 RETURNS TABLE(van_id uuid, registration_number text, service_type text, due_reason text, km_remaining numeric, days_remaining integer, next_due_km numeric, next_due_date date, urgency text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT * FROM (
    SELECT s.van_id, v.registration_number, s.service_type,
           CASE WHEN s.next_due_km IS NOT NULL AND v.current_odometer_km IS NOT NULL
                     AND v.current_odometer_km >= s.next_due_km THEN 'distance reached'
                WHEN s.next_due_date IS NOT NULL AND s.next_due_date <= current_date THEN 'date reached'
                WHEN s.next_due_km IS NOT NULL AND v.current_odometer_km IS NOT NULL
                     AND (s.next_due_km - v.current_odometer_km) <= COALESCE(s.alert_before_km,500)
                     THEN 'distance approaching'
                ELSE 'date approaching' END AS due_reason,
           CASE WHEN s.next_due_km IS NOT NULL AND v.current_odometer_km IS NOT NULL
                THEN s.next_due_km - v.current_odometer_km END AS km_remaining,
           CASE WHEN s.next_due_date IS NOT NULL
                THEN (s.next_due_date - current_date) END AS days_remaining,
           s.next_due_km, s.next_due_date,
           CASE WHEN (s.next_due_km IS NOT NULL AND v.current_odometer_km IS NOT NULL
                      AND v.current_odometer_km >= s.next_due_km)
                  OR (s.next_due_date IS NOT NULL AND s.next_due_date <= current_date)
                THEN 'overdue' ELSE 'due soon' END AS urgency
    FROM public.van_service_schedule s
    JOIN public.vans v ON v.id = s.van_id
    WHERE s.is_active AND v.is_active
      AND (
        (s.next_due_km IS NOT NULL AND v.current_odometer_km IS NOT NULL
         AND (s.next_due_km - v.current_odometer_km) <= COALESCE(s.alert_before_km,500))
        OR
        (s.next_due_date IS NOT NULL
         AND (s.next_due_date - current_date) <= COALESCE(s.alert_before_days,7))
      )
  ) q
  ORDER BY q.urgency, q.km_remaining NULLS LAST, q.days_remaining NULLS LAST;
$function$;
CREATE OR REPLACE FUNCTION public.van_complete_service(p_schedule uuid, p_done_km numeric, p_done_date date, p_amount numeric DEFAULT NULL::numeric, p_vendor text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM van_service_schedule WHERE id = p_schedule;
  IF NOT FOUND THEN RAISE EXCEPTION 'Service schedule not found'; END IF;

  UPDATE van_service_schedule
     SET last_done_km   = p_done_km,
         last_done_date = p_done_date,
         next_due_km    = CASE WHEN s.interval_km   IS NOT NULL THEN p_done_km + s.interval_km END,
         next_due_date  = CASE WHEN s.interval_days IS NOT NULL
                               THEN p_done_date + s.interval_days END,
         updated_at = now()
   WHERE id = p_schedule;

  IF p_amount IS NOT NULL AND p_amount > 0 THEN
    INSERT INTO van_expenses
      (van_id, expense_date, category, amount, odometer_km, vendor, notes, recorded_by)
    VALUES (s.van_id, p_done_date, 'service', p_amount, p_done_km, p_vendor,
            COALESCE(p_notes, s.service_type), auth.uid());
  END IF;
END; $function$;
CREATE OR REPLACE FUNCTION public.van_performance(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(van_id uuid, registration_number text, make_model text, ownership_type text, assigned_user text, days_run integer, total_km numeric, orders bigint, sales numeric, fuel_litres numeric, fuel_cost numeric, actual_kmpl numeric, expected_kmpl numeric, recorded_cost numeric, standing_cost numeric, total_cost numeric, sales_per_km numeric, cost_per_km numeric, margin_per_km numeric, cost_as_pct_of_sales numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH bounds AS (
    SELECT COALESCE(p_from, '-infinity'::date) AS f,
           COALESCE(p_to,   'infinity'::date)  AS t,
           -- days charged for standing cost; an open-ended window charges none,
           -- because prorating "all time" against a monthly rent is meaningless
           CASE WHEN p_from IS NOT NULL AND p_to IS NOT NULL
                THEN (p_to - p_from) + 1 ELSE NULL END AS days
  ),
  km AS (
    SELECT vs.van_id, COUNT(*) FILTER (WHERE COALESCE(vs.total_km,0) > 0) AS days_run,
           COALESCE(SUM(vs.total_km),0) AS total_km
    FROM van_stock vs, bounds b
    WHERE vs.stock_date BETWEEN b.f AND b.t
    GROUP BY vs.van_id
  ),
  sold AS (
    SELECT o.assigned_van_id AS van_id, COUNT(*) AS orders,
           COALESCE(SUM(o.total_amount),0) AS sales
    FROM orders o, bounds b
    WHERE o.assigned_van_id IS NOT NULL
      AND o.status = 'confirmed'
      AND o.order_date BETWEEN b.f AND b.t
    GROUP BY o.assigned_van_id
  ),
  spend AS (
    SELECT e.van_id,
           COALESCE(SUM(e.amount) FILTER (
             WHERE e.category NOT IN ('rent','driver_salary')),0) AS recorded_cost,
           COALESCE(SUM(e.amount) FILTER (WHERE e.category='fuel'),0)   AS fuel_cost,
           COALESCE(SUM(e.quantity) FILTER (WHERE e.category='fuel'),0) AS fuel_litres
    FROM van_expenses e, bounds b
    WHERE e.expense_date BETWEEN b.f AND b.t
    GROUP BY e.van_id
  )
  SELECT v.id, v.registration_number, v.make_model, v.ownership_type,
         COALESCE(p.full_name, p.username),
         COALESCE(k.days_run,0)::int,
         COALESCE(k.total_km,0),
         COALESCE(s.orders,0),
         COALESCE(s.sales,0),
         COALESCE(x.fuel_litres,0),
         COALESCE(x.fuel_cost,0),
         CASE WHEN COALESCE(x.fuel_litres,0) > 0
              THEN ROUND(COALESCE(k.total_km,0) / x.fuel_litres, 2) END,
         v.expected_kmpl,
         COALESCE(x.recorded_cost,0),
         ROUND(COALESCE(
           (COALESCE(v.monthly_rent,0) + COALESCE(v.monthly_driver_salary,0))
           * (b.days::numeric / 30.0), 0), 2),
         ROUND(COALESCE(x.recorded_cost,0) + COALESCE(
           (COALESCE(v.monthly_rent,0) + COALESCE(v.monthly_driver_salary,0))
           * (b.days::numeric / 30.0), 0), 2),
         -- per-km figures are NULL rather than zero when nothing was driven:
         -- dividing by no distance says nothing, and a zero would read as free
         CASE WHEN COALESCE(k.total_km,0) > 0
              THEN ROUND(COALESCE(s.sales,0) / k.total_km, 2) END,
         CASE WHEN COALESCE(k.total_km,0) > 0
              THEN ROUND((COALESCE(x.recorded_cost,0) + COALESCE(
                   (COALESCE(v.monthly_rent,0) + COALESCE(v.monthly_driver_salary,0))
                   * (b.days::numeric / 30.0), 0)) / k.total_km, 2) END,
         CASE WHEN COALESCE(k.total_km,0) > 0
              THEN ROUND((COALESCE(s.sales,0) - COALESCE(x.recorded_cost,0) - COALESCE(
                   (COALESCE(v.monthly_rent,0) + COALESCE(v.monthly_driver_salary,0))
                   * (b.days::numeric / 30.0), 0)) / k.total_km, 2) END,
         CASE WHEN COALESCE(s.sales,0) > 0
              THEN ROUND(100 * (COALESCE(x.recorded_cost,0) + COALESCE(
                   (COALESCE(v.monthly_rent,0) + COALESCE(v.monthly_driver_salary,0))
                   * (b.days::numeric / 30.0), 0)) / s.sales, 2) END
  FROM vans v
  CROSS JOIN bounds b
  LEFT JOIN km    k ON k.van_id = v.id
  LEFT JOIN sold  s ON s.van_id = v.id
  LEFT JOIN spend x ON x.van_id = v.id
  LEFT JOIN profiles p ON p.id = v.assigned_user_id
  WHERE v.is_active
  ORDER BY COALESCE(s.sales,0) DESC;
$function$;
CREATE OR REPLACE FUNCTION public.van_beat_performance(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(beat_id text, beat_name text, vans bigint, total_km numeric, orders bigint, sales numeric, sales_per_km numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH bounds AS (
    SELECT COALESCE(p_from,'-infinity'::date) AS f, COALESCE(p_to,'infinity'::date) AS t
  ),
  km AS (
    SELECT vs.beat_id::text AS bid, COUNT(DISTINCT vs.van_id) AS vans,
           COALESCE(SUM(vs.total_km),0) AS total_km
    FROM van_stock vs, bounds b
    WHERE vs.stock_date BETWEEN b.f AND b.t AND vs.beat_id IS NOT NULL
    GROUP BY vs.beat_id::text
  ),
  sold AS (
    SELECT o.beat_id AS bid, COUNT(*) AS orders, COALESCE(SUM(o.total_amount),0) AS sales
    FROM orders o, bounds b
    WHERE o.assigned_van_id IS NOT NULL AND o.status='confirmed'
      AND o.order_date BETWEEN b.f AND b.t AND o.beat_id IS NOT NULL
    GROUP BY o.beat_id
  )
  SELECT COALESCE(k.bid, s.bid),
         COALESCE(bt.beat_name, COALESCE(k.bid, s.bid)),
         COALESCE(k.vans,0), COALESCE(k.total_km,0),
         COALESCE(s.orders,0), COALESCE(s.sales,0),
         CASE WHEN COALESCE(k.total_km,0) > 0
              THEN ROUND(COALESCE(s.sales,0)/k.total_km, 2) END
  FROM km k
  FULL OUTER JOIN sold s ON s.bid = k.bid
  LEFT JOIN beats bt ON bt.beat_id = COALESCE(k.bid, s.bid)
  ORDER BY COALESCE(s.sales,0) DESC;
$function$;
CREATE OR REPLACE FUNCTION public.fleet_ingest_reading(p_provider text, p_device_id text, p_value numeric, p_recorded_at timestamp with time zone DEFAULT now(), p_lat numeric DEFAULT NULL::numeric, p_lng numeric DEFAULT NULL::numeric, p_raw jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cfg   fleet_api_config%ROWTYPE;
  v_van uuid;
  v_km  numeric;
  v_last numeric;
BEGIN
  SELECT * INTO cfg FROM fleet_api_config WHERE provider = p_provider;
  IF NOT FOUND OR NOT cfg.is_enabled THEN
    INSERT INTO fleet_api_log (provider, device_id, status, message, payload)
    VALUES (p_provider, p_device_id, 'rejected', 'provider not configured or disabled', p_raw);
    RETURN jsonb_build_object('ok', false, 'reason', 'provider not configured or disabled');
  END IF;

  SELECT id INTO v_van FROM vans WHERE device_id = p_device_id;
  IF v_van IS NULL THEN
    -- Not an error: a fleet often carries trackers on vehicles this system does
    -- not manage. Logged as ignored so it is visible without raising alarms.
    INSERT INTO fleet_api_log (provider, device_id, status, message, payload)
    VALUES (p_provider, p_device_id, 'ignored', 'no van registered against this device', p_raw);
    RETURN jsonb_build_object('ok', false, 'reason', 'unknown device');
  END IF;

  v_km := CASE cfg.odometer_unit
            WHEN 'm'     THEN p_value / 1000.0
            WHEN 'miles' THEN p_value * 1.609344
            ELSE p_value END;

  IF cfg.reading_mode = 'trip' THEN
    -- a trip distance is meaningless alone; add it to where the van already was
    SELECT COALESCE(current_odometer_km, 0) INTO v_last FROM vans WHERE id = v_van;
    v_km := v_last + v_km;
  END IF;

  INSERT INTO van_odometer_readings
    (van_id, reading_km, recorded_at, source, device_id, latitude, longitude, raw)
  VALUES (v_van, v_km, p_recorded_at, 'device', p_device_id, p_lat, p_lng, p_raw);

  INSERT INTO fleet_api_log (provider, device_id, van_id, status, message, payload)
  VALUES (p_provider, p_device_id, v_van, 'ok',
          format('%s km', round(v_km, 1)), p_raw);

  UPDATE fleet_api_config SET last_sync_at = now(), last_error = NULL
   WHERE provider = p_provider;

  RETURN jsonb_build_object('ok', true, 'van_id', v_van, 'odometer_km', v_km);
END; $function$;
REVOKE ALL ON FUNCTION public.fleet_ingest_reading(p_provider text, p_device_id text, p_value numeric, p_recorded_at timestamp with time zone, p_lat numeric, p_lng numeric, p_raw jsonb) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.fleet_check_secret(p_provider text, p_secret text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM fleet_api_config
    WHERE provider = p_provider AND is_enabled
      AND webhook_secret IS NOT NULL AND webhook_secret = p_secret
  );
$function$;
REVOKE ALL ON FUNCTION public.fleet_check_secret(p_provider text, p_secret text) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.get_company_top_sellers(p_days integer DEFAULT 30)
 RETURNS TABLE(product_id uuid, variant_id uuid, product_name text, total_value numeric, total_qty numeric, order_count bigint, unit_lines jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH active_lines AS (
    SELECT oi.product_id, oi.variant_id,
           COALESCE(pv.variant_name, p.name, oi.product_name) AS display_name,
           oi.total, oi.quantity, COALESCE(oi.unit, '') AS unit, oi.order_id
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    JOIN public.products p ON p.id = oi.product_id
    LEFT JOIN public.product_variants pv ON pv.id = oi.variant_id
    WHERE lower(o.status) = 'confirmed'
      AND o.created_at >= now() - make_interval(days => p_days)
      AND ((oi.variant_id IS NULL AND COALESCE(p.is_active, true))
        OR (oi.variant_id IS NOT NULL AND pv.id IS NOT NULL AND COALESCE(pv.is_active, true)))
      AND NOT (COALESCE(p.is_focused_product, false) OR COALESCE(pv.is_focused_product, false))
  ),
  per_unit AS (
    SELECT product_id, variant_id, unit, jsonb_agg(quantity) AS qtys
    FROM active_lines GROUP BY product_id, variant_id, unit
  ),
  agg AS (
    SELECT product_id, variant_id, max(display_name) AS product_name,
           sum(total) AS total_value, sum(quantity) AS total_qty,
           count(DISTINCT order_id) AS order_count
    FROM active_lines GROUP BY product_id, variant_id
  )
  SELECT a.product_id, a.variant_id, a.product_name, a.total_value, a.total_qty, a.order_count,
         (SELECT jsonb_object_agg(u.unit, u.qtys) FROM per_unit u
           WHERE u.product_id = a.product_id AND u.variant_id IS NOT DISTINCT FROM a.variant_id) AS unit_lines
  FROM agg a
  ORDER BY a.order_count DESC, a.total_qty DESC, a.total_value DESC
  LIMIT 2;
$function$;
REVOKE ALL ON FUNCTION public.get_company_top_sellers(p_days integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_company_top_sellers(p_days integer) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_milestone_met(p_retailer uuid, p_ordinal integer, p_basis text, p_operator text, p_threshold numeric)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce((
    select case coalesce(p_operator, '>=')
             when '>='  then actual >= p_threshold
             when '>'   then actual >  p_threshold
             when '<='  then actual <= p_threshold
             when '<'   then actual <  p_threshold
             when '='   then actual =  p_threshold
             else false
           end
    from (
      select case coalesce(p_basis, 'order_value')
               when 'order_quantity' then e.order_quantity
               when 'order_weight'   then e.order_weight_kg
               else e.order_value
             end as actual
      from public.gam_retailer_purchase_events(p_retailer) e
      where e.ordinal = p_ordinal
    ) hit
  ), false);
$function$;
REVOKE ALL ON FUNCTION public.gam_milestone_met(p_retailer uuid, p_ordinal integer, p_basis text, p_operator text, p_threshold numeric) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_milestone_met(p_retailer uuid, p_ordinal integer, p_basis text, p_operator text, p_threshold numeric) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_award_order_milestones(p_user uuid, p_retailer uuid, p_order_id uuid, p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS TABLE(action_id uuid, action_name text, milestone integer, points numeric, awarded boolean, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s public.gamification_settings%ROWTYPE;
  v_dry boolean; v_now timestamptz := now();
  a record; t record;
  v_key text; v_ordinal integer; v_value numeric; v_qty numeric; v_age integer;
  v_kg numeric; v_unweighed integer;
  v_ctx jsonb; v_expires timestamptz; v_pay numeric; v_paid numeric;
  v_blocked boolean; v_complete boolean; v_last integer;
BEGIN
  IF p_user IS NULL OR p_retailer IS NULL OR p_order_id IS NULL THEN RETURN; END IF;

  SELECT * INTO s FROM public.gamification_settings LIMIT 1;
  v_dry := COALESCE(p_dry_run, NOT COALESCE(s.engine_enabled, false));

  SELECT COALESCE(o.visit_id::text, 'day:' || o.order_date::text) INTO v_key
  FROM public.orders o
  WHERE o.id = p_order_id AND o.retailer_id = p_retailer
    AND COALESCE(o.status, '') NOT IN ('cancelled', 'replaced')
    AND COALESCE(o.is_backorder, false) = false
    AND (s.points_start_date IS NULL OR o.order_date >= s.points_start_date);

  IF v_key IS NULL THEN RETURN; END IF;

  SELECT e.ordinal, e.order_value, e.order_quantity, e.order_weight_kg, e.unweighed_lines
    INTO v_ordinal, v_value, v_qty, v_kg, v_unweighed
  FROM public.gam_retailer_purchase_events(p_retailer) e WHERE e.event_key = v_key;

  IF v_ordinal IS NULL THEN RETURN; END IF;

  SELECT GREATEST(0, (v_now::date - r.created_at::date)) INTO v_age
  FROM public.retailers r WHERE r.id = p_retailer;

  v_ctx := jsonb_build_object(
    'order_ordinal', v_ordinal, 'order_value', v_value, 'order_quantity', v_qty,
    'order_weight', v_kg, 'unweighed_lines', COALESCE(v_unweighed, 0),
    'retailer_age_days', COALESCE(v_age, 0), 'event_key', v_key);

  FOR a IN
    SELECT act.* FROM public.gamification_actions act
    JOIN public.gamification_games g ON g.id = act.game_id
    WHERE act.is_enabled = true AND g.is_active = true
      AND COALESCE(act.trigger_type, act.action_type) = 'new_retailer_activation'
      AND COALESCE(act.is_tiered, false) = true
      AND (act.validity_from IS NULL OR act.validity_from <= v_now::date)
      AND (act.validity_to   IS NULL OR act.validity_to   >= v_now::date)
      AND (g.start_date IS NULL OR g.start_date <= v_now::date)
      AND (g.end_date   IS NULL OR g.end_date   >= v_now::date)
  LOOP
    IF NOT public.gam_is_eligible(a.id, p_user) THEN
      action_id := a.id; action_name := a.action_name; milestone := NULL; points := 0;
      awarded := false; reason := 'not_eligible'; RETURN NEXT; CONTINUE;
    END IF;

    IF NOT public.gam_conditions_match(a.conditions_json, v_ctx) THEN
      action_id := a.id; action_name := a.action_name; milestone := NULL; points := 0;
      awarded := false; reason := 'conditions_not_met'; RETURN NEXT; CONTINUE;
    END IF;

    SELECT MAX(x.order_ordinal) INTO v_last
    FROM public.activity_tiers x WHERE x.action_id = a.id AND x.order_ordinal IS NOT NULL;

    FOR t IN
      SELECT tt.* FROM public.activity_tiers tt
      WHERE tt.action_id = a.id AND tt.order_ordinal = v_ordinal
      ORDER BY tt.sort, tt.order_ordinal
    LOOP
      action_id := a.id; action_name := a.action_name;
      milestone := t.order_ordinal; points := t.points; awarded := false; reason := NULL;

      IF NOT public.gam_milestone_met(p_retailer, t.order_ordinal, t.basis, t.operator, t.threshold) THEN
        -- Said apart from a plain miss: the order may well be heavy enough,
        -- but some of its products have no net weight to prove it.
        IF COALESCE(t.basis, '') = 'order_weight' AND COALESCE(v_unweighed, 0) > 0 THEN
          reason := 'threshold_not_met_unweighed_items';
        ELSE
          reason := 'threshold_not_met';
        END IF;
        RETURN NEXT; CONTINUE;
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.gamification_points gp
        WHERE gp.action_id = a.id AND gp.user_id = p_user AND gp.retailer_id = p_retailer
          AND gp.reference_type = 'order_milestone' AND gp.status IN ('active','reserved','redeemed')
          AND (gp.metadata->>'milestone_ordinal')::integer = t.order_ordinal
      ) THEN
        reason := 'already_awarded'; RETURN NEXT; CONTINUE;
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.gamification_points gp
        WHERE gp.action_id = a.id AND gp.retailer_id = p_retailer
          AND gp.reference_type = 'order_milestone' AND gp.status IN ('active','reserved','redeemed')
          AND gp.metadata->>'event_key' = v_key
      ) THEN
        reason := 'event_already_rewarded'; RETURN NEXT; CONTINUE;
      END IF;

      v_pay := t.points;

      IF COALESCE(a.tier_mode, 'cumulative') = 'sequential' THEN
        SELECT EXISTS (
          SELECT 1 FROM public.activity_tiers pr
          WHERE pr.action_id = a.id AND pr.order_ordinal IS NOT NULL
            AND pr.order_ordinal < t.order_ordinal
            AND NOT public.gam_milestone_met(p_retailer, pr.order_ordinal, pr.basis, pr.operator, pr.threshold)
        ) INTO v_blocked;
        IF v_blocked THEN reason := 'earlier_milestone_unmet'; RETURN NEXT; CONTINUE; END IF;

      ELSIF COALESCE(a.tier_mode, 'cumulative') = 'all_or_nothing' THEN
        IF t.order_ordinal IS DISTINCT FROM v_last THEN
          reason := 'ladder_incomplete'; RETURN NEXT; CONTINUE;
        END IF;
        SELECT NOT EXISTS (
          SELECT 1 FROM public.activity_tiers pr
          WHERE pr.action_id = a.id AND pr.order_ordinal IS NOT NULL
            AND NOT public.gam_milestone_met(p_retailer, pr.order_ordinal, pr.basis, pr.operator, pr.threshold)
        ) INTO v_complete;
        IF NOT v_complete THEN reason := 'ladder_incomplete'; RETURN NEXT; CONTINUE; END IF;

        SELECT COALESCE(SUM(pr.points), 0) INTO v_pay
        FROM public.activity_tiers pr WHERE pr.action_id = a.id AND pr.order_ordinal IS NOT NULL;

        SELECT COALESCE(SUM(p2.points), 0) INTO v_paid
        FROM public.gamification_points p2
        WHERE p2.action_id = a.id AND p2.user_id = p_user AND p2.retailer_id = p_retailer
          AND p2.reference_type = 'order_milestone';

        v_pay := v_pay - v_paid;
        IF v_pay <= 0 THEN
          points := 0; reason := 'ladder_already_paid'; RETURN NEXT; CONTINUE;
        END IF;
        points := v_pay;
      END IF;

      IF v_dry THEN reason := 'dry_run'; RETURN NEXT; CONTINUE; END IF;

      IF NOT public.gam_consume_cap(a.id, p_user, p_retailer, v_now) THEN
        reason := 'cap_reached'; RETURN NEXT; CONTINUE;
      END IF;

      v_expires := public.gam_compute_expiry(a.expiry_type, a.expiry_days, v_now);

      INSERT INTO public.gamification_points
        (user_id, game_id, action_id, points, reference_type, reference_id, earned_at,
         expires_at, status, period_key, retailer_id, metadata)
      VALUES
        (p_user, a.game_id, a.id, v_pay, 'order_milestone', p_order_id, v_now,
         v_expires, 'active', to_char(v_now, 'YYYY-MM'), p_retailer,
         jsonb_build_object('trigger', 'new_retailer_activation', 'milestone_ordinal', t.order_ordinal,
           'tier_id', t.id, 'basis', COALESCE(t.basis, 'order_value'),
           'operator', COALESCE(t.operator, '>='), 'threshold', t.threshold,
           'tier_mode', COALESCE(a.tier_mode, 'cumulative'), 'event_key', v_key, 'context', v_ctx));

      awarded := true; reason := 'awarded';

      IF COALESCE(s.notifications_enabled, true) THEN
        BEGIN
          INSERT INTO public.notifications (user_id, title, message, type)
          VALUES (p_user, 'You earned ' || v_pay || ' points', a.action_name, 'gamification');
        EXCEPTION WHEN others THEN NULL;
        END;
      END IF;

      RETURN NEXT;
    END LOOP;
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION public.gam_award_order_milestones(p_user uuid, p_retailer uuid, p_order_id uuid, p_dry_run boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_award_order_milestones(p_user uuid, p_retailer uuid, p_order_id uuid, p_dry_run boolean) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_award_explanation(p_award_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  gp record; act record;
  v_full boolean; v_key text; v_ordinal integer; v_basis text;
  v_award jsonb; v_ladder jsonb := '[]'::jsonb; v_events jsonb := '[]'::jsonb;
  v_changed boolean := false;
  t record; e record;
BEGIN
  IF p_award_id IS NULL OR auth.uid() IS NULL THEN
    RETURN jsonb_build_object('error', 'not_authorised');
  END IF;

  SELECT * INTO gp FROM (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') WHERE id = p_award_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'not_found'); END IF;

  v_full := gp.user_id = auth.uid()
         OR COALESCE(public.report_can_view_user(auth.uid(), gp.user_id), false)
         OR COALESCE(public.is_admin_or_manager(), false);

  SELECT a.*, g.name AS game_name INTO act
  FROM public.gamification_actions a
  JOIN public.gamification_games g ON g.id = a.game_id
  WHERE a.id = gp.action_id;

  v_award := jsonb_build_object(
    'id', gp.id, 'earned_at', gp.earned_at, 'points', gp.points,
    'is_correction', gp.points < 0,
    'activity', COALESCE(act.action_name, 'Activity'),
    'game', COALESCE(act.game_name, ''),
    'reference_type', gp.reference_type,
    'reference_id', CASE WHEN v_full THEN gp.reference_id END,
    'retailer_id', CASE WHEN v_full THEN gp.retailer_id END,
    'retailer_name', CASE WHEN v_full THEN
        (SELECT r.name FROM public.retailers r WHERE r.id = gp.retailer_id) END,
    'expires_at', gp.expires_at, 'status', gp.status);

  IF gp.reference_type IS DISTINCT FROM 'order_milestone' OR gp.retailer_id IS NULL THEN
    RETURN jsonb_build_object(
      'kind', 'simple', 'full_detail', v_full, 'award', v_award,
      'metadata', CASE WHEN v_full THEN gp.metadata ELSE '{}'::jsonb END);
  END IF;

  v_key     := gp.metadata->>'event_key';
  v_ordinal := NULLIF(gp.metadata->>'milestone_ordinal', '')::integer;
  v_basis   := COALESCE(NULLIF(gp.metadata->>'basis', ''), 'order_value');

  FOR t IN
    SELECT tt.order_ordinal, tt.operator, tt.threshold, tt.points, tt.sort,
           COALESCE(tt.basis, 'order_value') AS basis
    FROM public.activity_tiers tt
    WHERE tt.action_id = gp.action_id AND tt.order_ordinal IS NOT NULL
    ORDER BY tt.sort, tt.order_ordinal
  LOOP
    v_ladder := v_ladder || jsonb_build_object(
      'ordinal', t.order_ordinal, 'operator', t.operator, 'threshold', t.threshold,
      'points', t.points, 'basis', t.basis,
      'is_award_rung', t.order_ordinal = v_ordinal,
      'met', public.gam_milestone_met(gp.retailer_id, t.order_ordinal, t.basis,
                                      t.operator, t.threshold),
      'event_value', CASE WHEN v_full THEN
          (SELECT CASE t.basis
                    WHEN 'order_quantity' THEN x.order_quantity
                    WHEN 'order_weight'   THEN x.order_weight_kg
                    ELSE x.order_value END
             FROM public.gam_retailer_purchase_events(gp.retailer_id) x
            WHERE x.ordinal = t.order_ordinal) END,
      'awarded', EXISTS (
        SELECT 1 FROM (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') p2
        WHERE p2.action_id = gp.action_id AND p2.user_id = gp.user_id
          AND p2.retailer_id = gp.retailer_id
          AND p2.reference_type = 'order_milestone'
          AND (p2.metadata->>'milestone_ordinal')::integer = t.order_ordinal));

    IF t.order_ordinal = v_ordinal THEN
      IF t.threshold IS DISTINCT FROM NULLIF(gp.metadata->>'threshold','')::numeric
         OR t.operator IS DISTINCT FROM gp.metadata->>'operator'
         OR t.basis IS DISTINCT FROM v_basis THEN
        v_changed := true;
      END IF;
    END IF;
  END LOOP;

  IF COALESCE(act.tier_mode, 'cumulative') IS DISTINCT FROM gp.metadata->>'tier_mode' THEN
    v_changed := true;
  END IF;

  IF v_full THEN
    FOR e IN
      SELECT x.ordinal, x.event_key, x.first_at, x.order_value, x.order_quantity,
             x.order_weight_kg, x.unweighed_lines
      FROM public.gam_retailer_purchase_events(gp.retailer_id) x
      ORDER BY x.ordinal
    LOOP
      v_events := v_events || jsonb_build_object(
        'ordinal', e.ordinal, 'event_key', e.event_key,
        'grouped_by', CASE WHEN e.event_key LIKE 'day:%' THEN 'day' ELSE 'visit' END,
        'first_at', e.first_at,
        'value', e.order_value,
        'quantity', e.order_quantity,
        'weight_kg', e.order_weight_kg,
        'unweighed_lines', e.unweighed_lines,
        'is_award_event', e.event_key = v_key,
        'units', COALESCE((
          SELECT jsonb_agg(u ORDER BY u->>'unit')
          FROM (
            SELECT jsonb_build_object(
                     'unit', UPPER(COALESCE(NULLIF(TRIM(oi.unit), ''), 'unspecified')),
                     'quantity', SUM(oi.quantity)) AS u
            FROM public.orders o
            JOIN public.order_items oi ON oi.order_id = o.id
            WHERE o.retailer_id = gp.retailer_id
              AND COALESCE(o.visit_id::text, 'day:' || o.order_date::text) = e.event_key
              AND COALESCE(o.status, '') NOT IN ('cancelled', 'replaced')
              AND COALESCE(o.is_backorder, false) = false
            GROUP BY UPPER(COALESCE(NULLIF(TRIM(oi.unit), ''), 'unspecified'))
          ) z), '[]'::jsonb),
        -- Named, so a miss on a weight ladder points at the product master
        -- rather than looking like an engine fault.
        'unweighed_items', COALESCE((
          SELECT jsonb_agg(DISTINCT oi.product_name)
          FROM public.orders o
          JOIN public.order_items oi ON oi.order_id = o.id
          WHERE o.retailer_id = gp.retailer_id
            AND COALESCE(o.visit_id::text, 'day:' || o.order_date::text) = e.event_key
            AND COALESCE(o.status, '') NOT IN ('cancelled', 'replaced')
            AND COALESCE(o.is_backorder, false) = false
            AND oi.net_weight_g IS NULL), '[]'::jsonb),
        'orders', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id', o.id, 'order_date', o.order_date,
                   'amount', o.total_amount, 'status', o.status)
                 ORDER BY o.created_at)
          FROM public.orders o
          WHERE o.retailer_id = gp.retailer_id
            AND COALESCE(o.visit_id::text, 'day:' || o.order_date::text) = e.event_key
            AND COALESCE(o.status, '') NOT IN ('cancelled', 'replaced')
            AND COALESCE(o.is_backorder, false) = false
        ), '[]'::jsonb));
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'kind', 'milestone', 'full_detail', v_full, 'award', v_award, 'basis', v_basis,
    'rule', jsonb_build_object(
      'milestone_ordinal', v_ordinal,
      'threshold', NULLIF(gp.metadata->>'threshold','')::numeric,
      'operator', gp.metadata->>'operator',
      'basis', v_basis,
      'tier_mode', gp.metadata->>'tier_mode',
      'event_key', v_key,
      'event_value_at_award', NULLIF(gp.metadata->'context'->>(
        CASE v_basis WHEN 'order_quantity' THEN 'order_quantity'
                     WHEN 'order_weight'   THEN 'order_weight'
                     ELSE 'order_value' END),'')::numeric),
    'ladder', v_ladder, 'events', v_events,
    'ladder_total', (SELECT COALESCE(SUM(tt.points), 0) FROM public.activity_tiers tt
                      WHERE tt.action_id = gp.action_id AND tt.order_ordinal IS NOT NULL),
    'rules_changed', v_changed);
END;
$function$;
REVOKE ALL ON FUNCTION public.gam_award_explanation(p_award_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_award_explanation(p_award_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.order_items_capture_net_weight()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.net_weight_g IS NULL THEN
    SELECT NULLIF(pv.net_weight_g, 0) INTO NEW.net_weight_g
    FROM public.product_variants pv WHERE pv.id = NEW.variant_id;
  END IF;

  IF NEW.net_weight_g IS NULL THEN
    SELECT NULLIF(p.net_weight_g, 0) INTO NEW.net_weight_g
    FROM public.products p WHERE p.id = NEW.product_id;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_retailer_purchase_events(p_retailer uuid)
 RETURNS TABLE(ordinal integer, event_key text, first_at timestamp with time zone, order_value numeric, order_quantity numeric, order_weight_kg numeric, unweighed_lines integer, weighed_lines integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with o as (
    select ord.id,
           coalesce(ord.visit_id::text, 'day:' || ord.order_date::text) as event_key,
           ord.order_date,
           ord.created_at,
           coalesce(ord.total_amount, 0)::numeric as val
    from public.orders ord
    where ord.retailer_id = p_retailer
      and coalesce(ord.status, '') not in ('cancelled', 'replaced')
      -- The remainder of a purchase already counted, not a new one.
      and coalesce(ord.is_backorder, false) = false
  ),
  li as (
    select o.event_key,
           coalesce(sum(oi.quantity), 0)::numeric as qty,
           coalesce(sum(oi.quantity * oi.net_weight_g) filter (where oi.net_weight_g is not null), 0)::numeric / 1000 as kg,
           count(*) filter (where oi.net_weight_g is null)::integer as unweighed,
           count(*) filter (where oi.net_weight_g is not null)::integer as weighed
    from o join public.order_items oi on oi.order_id = o.id
    group by o.event_key
  ),
  ev as (
    select o.event_key,
           min(o.order_date) as d,
           min(o.created_at) as first_at,
           sum(o.val) as order_value
    from o group by o.event_key
  )
  select (row_number() over (order by ev.d, ev.first_at, ev.event_key))::integer,
         ev.event_key, ev.first_at, ev.order_value,
         coalesce(li.qty, 0), coalesce(li.kg, 0),
         coalesce(li.unweighed, 0), coalesce(li.weighed, 0)
  from ev left join li on li.event_key = ev.event_key;
$function$;
REVOKE ALL ON FUNCTION public.gam_retailer_purchase_events(p_retailer uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_retailer_purchase_events(p_retailer uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.attendance_hours(p_total numeric, p_in timestamp with time zone, p_out timestamp with time zone)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE
    WHEN p_total IS NOT NULL AND p_total > 0 THEN round(p_total, 2)
    WHEN p_in IS NOT NULL AND p_out IS NOT NULL AND p_out > p_in
      THEN round((extract(epoch from (p_out - p_in)) / 3600.0)::numeric, 2)
    ELSE 0
  END;
$function$;
CREATE OR REPLACE FUNCTION public.get_report_scope_users()
 RETURNS TABLE(user_id uuid, full_name text, level integer, is_active boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if user_has_permission(auth.uid(), 'analytics_user_filter', 'can_view_all') then
    return query
      select p.id,
             coalesce(p.full_name, p.username, 'Unknown')::text,
             1,
             (coalesce(p.is_active, true)
              and coalesce(p.user_status::text, 'active') <> 'inactive')
        from profiles p
       where p.id <> auth.uid()
       order by 2;
  else
    return query
      select s.subordinate_user_id,
             s.full_name,
             s.level,
             (coalesce(pr.is_active, true)
              and coalesce(pr.user_status::text, 'active') <> 'inactive')
        from get_all_subordinates(auth.uid()) s
        join profiles pr on pr.id = s.subordinate_user_id
       where s.level > 0
       order by s.level, s.full_name;
  end if;
end;
$function$;
CREATE OR REPLACE FUNCTION public.get_category_starter_products(p_category text, p_days integer DEFAULT 30)
 RETURNS TABLE(product_id uuid, variant_id uuid, product_name text, store_count bigint, total_qty numeric, total_value numeric, unit_lines jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH active_lines AS (
    SELECT oi.product_id, oi.variant_id,
           COALESCE(pv.variant_name, p.name, oi.product_name) AS display_name,
           oi.total, oi.quantity, COALESCE(oi.unit, '') AS unit, o.retailer_id
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    JOIN public.retailers r ON r.id = o.retailer_id
    JOIN public.products p ON p.id = oi.product_id
    LEFT JOIN public.product_variants pv ON pv.id = oi.variant_id
    WHERE lower(o.status) = 'confirmed'
      AND o.created_at >= now() - make_interval(days => p_days)
      AND lower(trim(r.category)) = lower(trim(p_category))
      AND length(trim(coalesce(p_category, ''))) > 0
      AND ((oi.variant_id IS NULL AND COALESCE(p.is_active, true))
        OR (oi.variant_id IS NOT NULL AND pv.id IS NOT NULL AND COALESCE(pv.is_active, true)))
  ),
  per_unit AS (
    SELECT product_id, variant_id, unit, jsonb_agg(quantity) AS qtys
    FROM active_lines GROUP BY product_id, variant_id, unit
  ),
  agg AS (
    SELECT product_id, variant_id, max(display_name) AS product_name,
           count(DISTINCT retailer_id) AS store_count,
           sum(quantity) AS total_qty, sum(total) AS total_value
    FROM active_lines GROUP BY product_id, variant_id
  )
  SELECT a.product_id, a.variant_id, a.product_name, a.store_count, a.total_qty, a.total_value,
         (SELECT jsonb_object_agg(u.unit, u.qtys) FROM per_unit u
           WHERE u.product_id = a.product_id AND u.variant_id IS NOT DISTINCT FROM a.variant_id) AS unit_lines
  FROM agg a
  WHERE a.store_count >= 3
  ORDER BY a.store_count DESC, a.total_qty DESC, a.total_value DESC
  LIMIT 10;
$function$;
REVOKE ALL ON FUNCTION public.get_category_starter_products(p_category text, p_days integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_category_starter_products(p_category text, p_days integer) TO authenticated;
CREATE OR REPLACE FUNCTION public.van_stock_capture_distributor()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_van_distributor uuid;
  v_van_label       text;
BEGIN
  -- An explicitly supplied distributor is honoured and never second-guessed.
  IF NEW.distributor_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT v.distributor_id, coalesce(v.registration_number, v.id::text)
    INTO v_van_distributor, v_van_label
  FROM public.vans v
  WHERE v.id = NEW.van_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot create a van day: van % does not exist.', NEW.van_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF v_van_distributor IS NULL THEN
    RAISE EXCEPTION
      'Cannot create a van day for van %: it is not linked to a distributor, so its stock could never be settled. Link the van to a distributor first.',
      v_van_label
      USING ERRCODE = 'not_null_violation';
  END IF;

  NEW.distributor_id := v_van_distributor;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.assign_van_stock_challan(p_van_stock_id uuid)
 RETURNS TABLE(challan_number text, challan_generated_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing text;
  v_stamp    timestamptz;
  v_year     text;
  v_scope    text;
  v_n        bigint;
  v_num      text;
BEGIN
  -- Lock the row so two devices printing at once cannot both allocate.
  SELECT vs.challan_number, vs.challan_generated_at
    INTO v_existing, v_stamp
    FROM public.van_stock vs
   WHERE vs.id = p_van_stock_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'van_stock % not found', p_van_stock_id;
  END IF;

  -- Already numbered: reprinting must never renumber.
  IF v_existing IS NOT NULL THEN
    challan_number := v_existing; challan_generated_at := v_stamp;
    RETURN NEXT; RETURN;
  END IF;

  v_year  := to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY');
  v_scope := 'van_challan:' || v_year;

  LOOP
    UPDATE public.document_counters
       SET next_value = next_value + 1, updated_at = now()
     WHERE scope = v_scope
     RETURNING next_value - 1 INTO v_n;
    EXIT WHEN FOUND;
    BEGIN
      INSERT INTO public.document_counters (scope, next_value) VALUES (v_scope, 2);
      v_n := 1;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      -- Another session created it first; go round and take the next value.
      NULL;
    END;
  END LOOP;

  -- lpad TRUNCATES once the number outgrows the width - lpad(1000000,6,'0') is
  -- '100000', which is how a previous series produced duplicates - and to_char
  -- returns '######'. So the width is only applied while it genuinely fits.
  v_num := 'DC' || v_year || '-' ||
           CASE WHEN v_n < 1000000 THEN lpad(v_n::text, 6, '0') ELSE v_n::text END;

  v_stamp := now();

  -- No EXCEPTION handler here on purpose: a unique violation must surface.
  UPDATE public.van_stock
     SET challan_number = v_num, challan_generated_at = v_stamp
   WHERE id = p_van_stock_id;

  challan_number := v_num; challan_generated_at := v_stamp;
  RETURN NEXT;
END;
$function$;
CREATE OR REPLACE FUNCTION public.normalise_unit(p_unit text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case lower(trim(coalesce(p_unit, '')))
    when ''           then null
    -- count
    when 'piece'      then 'piece'
    when 'pieces'     then 'piece'
    when 'pc'         then 'piece'
    when 'pcs'        then 'piece'
    when 'unit'       then 'piece'
    when 'units'      then 'piece'
    when 'nos'        then 'piece'
    when 'no'         then 'piece'
    -- mass
    when 'kg'         then 'kg'
    when 'kgs'        then 'kg'
    when 'kilogram'   then 'kg'
    when 'kilograms'  then 'kg'
    when 'g'          then 'gram'
    when 'gm'         then 'gram'
    when 'gms'        then 'gram'
    when 'gram'       then 'gram'
    when 'grams'      then 'gram'
    -- volume
    when 'l'          then 'litre'
    when 'ltr'        then 'litre'
    when 'litre'      then 'litre'
    when 'litres'     then 'litre'
    when 'liter'      then 'litre'
    when 'liters'     then 'litre'
    when 'ml'         then 'ml'
    when 'millilitre' then 'ml'
    when 'milliliter' then 'ml'
    -- anything unrecognised keeps its own lowercased form, so two unknown
    -- units still have to match each other exactly
    else lower(trim(p_unit))
  end;
$function$;
CREATE OR REPLACE FUNCTION public.get_distributor_descendants(p_root uuid)
 RETURNS TABLE(distributor_id uuid, depth integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with recursive tree as (
    select d.id, 1 as depth, array[d.id] as path
    from public.distributors d
    where d.parent_id = p_root

    union all

    select c.id, t.depth + 1, t.path || c.id
    from public.distributors c
    join tree t on c.parent_id = t.id
    where not c.id = any(t.path)   -- a node already seen is not followed again
      and t.depth < 20             -- belt and braces against a malformed tree
  )
  select id, depth from tree;
$function$;
REVOKE ALL ON FUNCTION public.get_distributor_descendants(p_root uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_distributor_descendants(p_root uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributors_reject_cycle()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;

  IF NEW.parent_id = NEW.id THEN
    RAISE EXCEPTION 'A distributor cannot be its own parent';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.get_distributor_descendants(NEW.id) d
    WHERE d.distributor_id = NEW.parent_id
  ) THEN
    RAISE EXCEPTION 'Cannot set parent: % is already below % in the hierarchy',
      NEW.parent_id, NEW.id;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.distributors_mirror_level_from_type()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE v_mapping text;
BEGIN
  IF NEW.type_id IS NULL THEN RETURN NEW; END IF;

  SELECT t.legacy_mapping INTO v_mapping
  FROM public.distributor_types t WHERE t.id = NEW.type_id;

  -- A type with no mapping configured leaves the legacy column alone rather
  -- than blanking it, so adding a type cannot wipe a column the UI still reads.
  IF v_mapping IS NOT NULL THEN
    NEW.distribution_level := v_mapping;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.distributors_validate_parent_type()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_type record;
  v_parent_code text;
BEGIN
  IF NEW.type_id IS NULL THEN RETURN NEW; END IF;

  SELECT t.code, t.parent_allowed, t.parent_type_code INTO v_type
  FROM public.distributor_types t WHERE t.id = NEW.type_id;

  IF NOT FOUND THEN RETURN NEW; END IF;

  IF NOT v_type.parent_allowed AND NEW.parent_id IS NOT NULL THEN
    RAISE EXCEPTION '% sits at the top of the hierarchy and cannot have a parent', v_type.code;
  END IF;

  IF v_type.parent_allowed AND NEW.parent_id IS NOT NULL AND v_type.parent_type_code IS NOT NULL THEN
    SELECT pt.code INTO v_parent_code
    FROM public.distributors p
    JOIN public.distributor_types pt ON pt.id = p.type_id
    WHERE p.id = NEW.parent_id;

    -- An untyped parent is permitted while the data is still being migrated;
    -- a typed one must be the right type.
    IF v_parent_code IS NOT NULL AND v_parent_code IS DISTINCT FROM v_type.parent_type_code THEN
      RAISE EXCEPTION 'A % must sit under a %, not under a %',
        v_type.code, v_type.parent_type_code, v_parent_code;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_oem_distributor_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select d.id
  from public.distributors d
  join public.distributor_types t on t.id = d.type_id
  where t.code = 'OEM'
    and d.archived_at is null
  order by d.created_at
  limit 1;
$function$;
REVOKE ALL ON FUNCTION public.get_oem_distributor_id() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_oem_distributor_id() TO authenticated;
CREATE OR REPLACE FUNCTION public.beats_enforce_name_length()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.beat_name IS DISTINCT FROM OLD.beat_name THEN
    IF char_length(COALESCE(NEW.beat_name, '')) > 25 THEN
      RAISE EXCEPTION
        'Beat name must be 25 characters or fewer, including spaces and punctuation (got %).',
        char_length(NEW.beat_name)
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_retailer_count(p_distributor_id uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select count(*) from public.retailers r where r.distributor_id = p_distributor_id;
$function$;
REVOKE ALL ON FUNCTION public.distributor_retailer_count(p_distributor_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_retailer_count(p_distributor_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_active_people()
 RETURNS TABLE(id uuid, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.id,
         coalesce(nullif(btrim(p.full_name), ''), 'Unnamed')
    from public.profiles p
    left join public.employees e on e.user_id = p.id
   where p.is_active is not false
     and coalesce(p.user_status::text, 'active') = 'active'
     and (e.date_of_exit is null or e.date_of_exit > now())
   -- a person with more than one employee row must still be one row here
   group by p.id, p.full_name
   order by 2;
$function$;
REVOKE ALL ON FUNCTION public.gam_active_people() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_active_people() TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_delete_blockers(p_distributor_id uuid)
 RETURNS TABLE(referencing_table text, referencing_column text, row_count bigint, sample_names text, via text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  queue jsonb;
  item jsonb;
  r record;
  child_rows text;
  n bigint;
  s text;
  depth int;
BEGIN
  IF p_distributor_id IS NULL THEN RETURN; END IF;

  -- Each entry carries the SQL that selects the rows of that table which the
  -- delete would remove, so a child's set is built from its parent's.
  queue := jsonb_build_array(jsonb_build_object(
    'tbl', 'public.distributors',
    'rows', 'select * from public.distributors where id = $1',
    'depth', 0
  ));

  WHILE jsonb_array_length(queue) > 0 LOOP
    item  := queue -> 0;
    queue := queue - 0;
    depth := (item ->> 'depth')::int;

    FOR r IN
      SELECT con.conrelid::regclass::text AS child,
             ca.attname::text AS ccol,
             pa.attname::text AS refcol,
             con.confdeltype AS dtype,
             EXISTS (
               SELECT 1 FROM pg_attribute na
               WHERE na.attrelid = con.conrelid
                 AND na.attname = 'name' AND na.attnum > 0 AND NOT na.attisdropped
             ) AS has_name
      FROM pg_constraint con
      JOIN pg_attribute ca ON ca.attrelid = con.conrelid  AND ca.attnum = con.conkey[1]
      JOIN pg_attribute pa ON pa.attrelid = con.confrelid AND pa.attnum = con.confkey[1]
      WHERE con.confrelid = (item ->> 'tbl')::regclass
        AND con.contype = 'f'
        AND array_length(con.conkey, 1) = 1
      ORDER BY 1
    LOOP
      child_rows := format(
        'select * from %s where %I in (select t.%I from (%s) t)',
        r.child, r.ccol, r.refcol, item ->> 'rows');

      EXECUTE format('select count(*) from (%s) x', child_rows)
        INTO n USING p_distributor_id;

      CONTINUE WHEN n = 0;

      IF r.dtype IN ('a', 'r') THEN
        s := NULL;
        -- Three is enough to recognise what is meant; past that the count says
        -- more than a truncated list would.
        IF r.has_name AND n <= 3 THEN
          EXECUTE format(
            'select string_agg(q.name, '', '' order by q.name)
               from (select name from (%s) z where name is not null
                     order by name limit 3) q', child_rows)
          INTO s USING p_distributor_id;
        END IF;

        referencing_table  := r.child;
        referencing_column := r.ccol;
        row_count          := n;
        sample_names       := s;
        via := CASE WHEN depth = 0 THEN NULL
                    ELSE replace(item ->> 'tbl', 'public.', '') END;
        RETURN NEXT;

      ELSIF r.dtype = 'c' AND depth < 4 THEN
        queue := queue || jsonb_build_object(
          'tbl', r.child,
          'rows', child_rows,
          'depth', depth + 1
        );
      END IF;
    END LOOP;
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION public.distributor_delete_blockers(p_distributor_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_delete_blockers(p_distributor_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.delete_distributor_with_retailers(p_distributor_id uuid, p_retailer_action text, p_reassign_to uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_name text;
  v_target_name text;
  v_count integer;
  v_blockers text;
  v_deleted integer;
BEGIN
  IF NOT public.user_has_permission(auth.uid(), 'module_distributor_master', 'can_delete') THEN
    RAISE EXCEPTION 'NOT_PERMITTED';
  END IF;

  SELECT name INTO v_name FROM public.distributors WHERE id = p_distributor_id;
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'NO_SUCH_DISTRIBUTOR';
  END IF;

  IF p_retailer_action NOT IN ('reassign', 'archive') THEN
    RAISE EXCEPTION 'BAD_ACTION: %', p_retailer_action;
  END IF;

  IF p_retailer_action = 'reassign' THEN
    IF p_reassign_to IS NULL OR p_reassign_to = p_distributor_id THEN
      RAISE EXCEPTION 'BAD_TARGET';
    END IF;
    SELECT name INTO v_target_name FROM public.distributors WHERE id = p_reassign_to;
    IF v_target_name IS NULL THEN
      RAISE EXCEPTION 'NO_SUCH_TARGET';
    END IF;

    UPDATE public.retailers
       SET distributor_id = p_reassign_to
     WHERE distributor_id = p_distributor_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
  ELSE
    -- Detached and marked inactive. Every row, and everything pointing at it,
    -- stays exactly as it was.
    UPDATE public.retailers
       SET distributor_id = NULL,
           status = 'inactive'
     WHERE distributor_id = p_distributor_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
  END IF;

  -- Retailers are rarely the only thing in the way. Checking here, rather than
  -- letting the delete fail on a constraint, means the caller is told what is
  -- left in the same words the screen uses everywhere else — and the whole
  -- transaction rolls back, so the retailers are not left moved.
  SELECT string_agg(b.referencing_table || '=' || b.row_count
                    || coalesce(' via ' || b.via, ''), ', ' ORDER BY b.row_count DESC)
    INTO v_blockers
    FROM public.distributor_delete_blockers(p_distributor_id) b;

  IF v_blockers IS NOT NULL THEN
    RAISE EXCEPTION 'STILL_BLOCKED: %', v_blockers;
  END IF;

  DELETE FROM public.distributors WHERE id = p_distributor_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  IF v_deleted <> 1 THEN
    RAISE EXCEPTION 'NOT_DELETED';
  END IF;

  RETURN jsonb_build_object(
    'distributor', v_name,
    'action', p_retailer_action,
    'retailers', v_count,
    'moved_to', v_target_name
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.delete_distributor_with_retailers(p_distributor_id uuid, p_retailer_action text, p_reassign_to uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_distributor_with_retailers(p_distributor_id uuid, p_retailer_action text, p_reassign_to uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.validate_journey_schedule()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if new.schedule_type = 'one_time' and new.start_at is null then
    raise exception 'one_time journey schedules require start_at';
  end if;
  if new.schedule_type = 'recurring' and new.recurrence_rule is null then
    raise exception 'recurring journey schedules require recurrence_rule';
  end if;
  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.archive_distributor(p_distributor_id uuid, p_retailer_action text DEFAULT 'leave'::text, p_reassign_to uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_name text;
  v_target_name text;
  v_count integer := 0;
BEGIN
  IF NOT public.user_has_permission(auth.uid(), 'module_distributor_master', 'can_delete') THEN
    RAISE EXCEPTION 'NOT_PERMITTED';
  END IF;

  SELECT name INTO v_name FROM public.distributors
   WHERE id = p_distributor_id AND archived_at IS NULL;
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'NO_SUCH_DISTRIBUTOR';
  END IF;

  IF p_retailer_action NOT IN ('leave', 'reassign', 'archive') THEN
    RAISE EXCEPTION 'BAD_ACTION: %', p_retailer_action;
  END IF;

  IF p_retailer_action = 'reassign' THEN
    IF p_reassign_to IS NULL OR p_reassign_to = p_distributor_id THEN
      RAISE EXCEPTION 'BAD_TARGET';
    END IF;
    SELECT name INTO v_target_name FROM public.distributors
     WHERE id = p_reassign_to AND archived_at IS NULL;
    IF v_target_name IS NULL THEN
      RAISE EXCEPTION 'NO_SUCH_TARGET';
    END IF;

    UPDATE public.retailers SET distributor_id = p_reassign_to
     WHERE distributor_id = p_distributor_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;

  ELSIF p_retailer_action = 'archive' THEN
    UPDATE public.retailers SET distributor_id = NULL, status = 'inactive'
     WHERE distributor_id = p_distributor_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
  END IF;

  UPDATE public.distributors
     SET archived_at = now(), archived_by = auth.uid()
   WHERE id = p_distributor_id;

  RETURN jsonb_build_object(
    'distributor', v_name,
    'retailer_action', p_retailer_action,
    'retailers', v_count,
    'moved_to', v_target_name
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.archive_distributor(p_distributor_id uuid, p_retailer_action text, p_reassign_to uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.archive_distributor(p_distributor_id uuid, p_retailer_action text, p_reassign_to uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.unarchive_distributor(p_distributor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_name text;
BEGIN
  IF NOT public.user_has_permission(auth.uid(), 'module_distributor_master', 'can_delete') THEN
    RAISE EXCEPTION 'NOT_PERMITTED';
  END IF;

  UPDATE public.distributors
     SET archived_at = NULL, archived_by = NULL
   WHERE id = p_distributor_id AND archived_at IS NOT NULL
  RETURNING name INTO v_name;

  IF v_name IS NULL THEN
    RAISE EXCEPTION 'NOT_ARCHIVED';
  END IF;

  RETURN jsonb_build_object('distributor', v_name);
END;
$function$;
REVOKE ALL ON FUNCTION public.unarchive_distributor(p_distributor_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.unarchive_distributor(p_distributor_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_network_summary()
 RETURNS TABLE(distributor_id uuid, retailers bigint, warehouses bigint, orders_placed bigint, children bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select d.id,
         (select count(*) from public.retailers r      where r.distributor_id = d.id),
         (select count(*) from public.warehouses w     where w.distributor_id = d.id),
         (select count(*) from public.primary_orders o where o.source_distributor_id = d.id),
         (select count(*) from public.distributors c   where c.parent_id = d.id)
  from public.distributors d;
$function$;
REVOKE ALL ON FUNCTION public.distributor_network_summary() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_network_summary() TO authenticated;
CREATE OR REPLACE FUNCTION public.get_gamification_report(p_layout text, p_rows text, p_columns text, p_values text[], p_filters jsonb, p_row_keys text[] DEFAULT NULL::text[])
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_date_from  DATE := COALESCE((p_filters->>'date_from')::DATE, CURRENT_DATE - 30);
  v_date_to    DATE := COALESCE((p_filters->>'date_to')::DATE,   CURRENT_DATE);
  v_scope_user UUID := NULLIF(p_filters->>'scope_user_id','')::UUID;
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

  -- Same audience contract as every other dataset: narrows only, never widens.
  v_user_ids := public.report_apply_audience(v_user_ids, p_filters);

  FOR v_rec IN
    WITH
    -- Who the report is about. Points are sparse, so the roster is what makes a
    -- rep who earned nothing appear at zero instead of vanishing from the page.
    roster AS (
      SELECT pr.id,
             COALESCE(pr.full_name, pr.username, 'Unknown') AS team_member,
             COALESCE((
               SELECT sp.name FROM public.user_profiles up
               JOIN public.security_profiles sp ON sp.id = up.profile_id
               WHERE up.user_id = pr.id LIMIT 1
             ), 'No role') AS role
      FROM public.profiles pr
      WHERE (v_user_ids IS NULL OR pr.id = ANY(v_user_ids))
        AND COALESCE(pr.is_active, true) = true
        AND COALESCE(pr.user_status::text, 'active') <> 'inactive'
    ),
    -- One row per award day, so a line chart over time has something to plot.
    earned AS (
      SELECT
        p.user_id,
        COALESCE(g.name, 'Unassigned')                              AS game,
        COALESCE(a.action_name, p.reference_type, 'Other')          AS action,
        p.earned_at::date                                           AS award_date,
        to_char(p.earned_at, 'YYYY-MM')                             AS month,
        to_char(p.earned_at, 'IYYY-"W"IW')                          AS week,
        SUM(p.points)::numeric                                      AS points,
        COUNT(*)                                                    AS awards,
        COALESCE(SUM(p.points) FILTER (WHERE p.status = 'active'), 0)::numeric   AS points_active,
        COALESCE(SUM(p.points) FILTER (WHERE p.status = 'redeemed'), 0)::numeric AS points_redeemed,
        COALESCE(SUM(p.points) FILTER (WHERE p.status = 'expired'), 0)::numeric  AS points_expired
      FROM public.gamification_points p
      LEFT JOIN public.gamification_actions a ON a.id = p.action_id
      LEFT JOIN public.gamification_games   g ON g.id = COALESCE(p.game_id, a.game_id)
      WHERE p.earned_at::date BETWEEN v_date_from AND v_date_to
        AND p.user_id IN (SELECT id FROM roster)
      GROUP BY 1, 2, 3, 4, 5, 6
    ),
    -- The denominator for share %. Every row's share sums back to 100.
    whole AS (SELECT NULLIF(SUM(points), 0) AS total FROM earned),
    -- Per person, not per award, so these repeat down a person's rows. They are
    -- marked non-summable on the dataset so nothing totals them.
    balance AS (
      SELECT user_id, SUM(points)::numeric AS balance
      FROM public.gamification_points
      WHERE status = 'active' AND (expires_at IS NULL OR expires_at > now())
      GROUP BY user_id
    ),
    redeemed AS (
      SELECT user_id,
             COUNT(*)                                   AS redemptions,
             COALESCE(SUM(voucher_amount), 0)::numeric  AS voucher_value
      FROM public.gamification_redemptions
      WHERE requested_at::date BETWEEN v_date_from AND v_date_to
        AND COALESCE(status, '') <> 'rejected'
      GROUP BY user_id
    ),
    ranked AS (
      SELECT user_id, RANK() OVER (ORDER BY SUM(points) DESC) AS rank
      FROM public.gamification_points
      WHERE earned_at::date BETWEEN v_date_from AND v_date_to
        AND user_id IN (SELECT id FROM roster)
      GROUP BY user_id
    ),
    combined AS (
      SELECT r.id AS user_id, r.team_member, r.role,
             e.game, e.action, e.award_date::text AS award_date, e.month, e.week,
             e.points, e.awards, e.points_active, e.points_redeemed, e.points_expired
      FROM roster r
      JOIN earned e ON e.user_id = r.id
      UNION ALL
      -- One zero row for anyone who earned nothing in the window. Its date is a
      -- dash, not a made-up day, so a time chart cannot read it as an award.
      SELECT r.id, r.team_member, r.role,
             '—', 'No points in this period', '—',
             to_char(v_date_to, 'YYYY-MM'), to_char(v_date_to, 'IYYY-"W"IW'),
             0, 0, 0, 0, 0
      FROM roster r
      WHERE NOT EXISTS (SELECT 1 FROM earned e WHERE e.user_id = r.id)
    )
    SELECT to_jsonb(t) FROM (
      SELECT
        c.team_member                                AS team_member,
        c.role                                       AS role,
        c.game                                       AS game,
        c.action                                     AS action,
        c.award_date                                 AS award_date,
        c.week                                       AS week,
        c.month                                      AS month,
        COALESCE(c.points, 0)::numeric               AS points,
        COALESCE(c.awards, 0)                        AS awards,
        COALESCE(c.points_active, 0)::numeric        AS points_active,
        COALESCE(c.points_redeemed, 0)::numeric      AS points_redeemed,
        COALESCE(c.points_expired, 0)::numeric       AS points_expired,
        CASE WHEN COALESCE(c.awards, 0) = 0 THEN 0
             ELSE ROUND(c.points / c.awards, 1) END::numeric  AS points_per_award,
        ROUND(COALESCE(c.points, 0) * 100.0 / COALESCE(w.total, 1), 2)::numeric AS share_pct,
        COALESCE(b.balance, 0)::numeric              AS balance,
        COALESCE(rd.redemptions, 0)                  AS redemptions,
        COALESCE(rd.voucher_value, 0)::numeric(14,2) AS voucher_value,
        COALESCE(rk.rank, 0)                         AS rank
      FROM combined c
      CROSS JOIN whole w
      LEFT JOIN balance  b  ON b.user_id  = c.user_id
      LEFT JOIN redeemed rd ON rd.user_id = c.user_id
      LEFT JOIN ranked   rk ON rk.user_id = c.user_id
      ORDER BY COALESCE(c.points, 0) DESC, c.team_member, c.game
      LIMIT 2000
    ) t
  LOOP RETURN NEXT v_rec; END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.apply_inventory_movement(p_distributor_id uuid, p_product_id uuid, p_movement text, p_quantity numeric, p_unit text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_created_by uuid DEFAULT NULL::uuid, p_warehouse_id uuid DEFAULT NULL::uuid, p_reference_type text DEFAULT NULL::text, p_reference_id uuid DEFAULT NULL::uuid, p_reference_number text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_inv       record;
  v_wh_id     uuid;
  v_wh_count  integer;
  v_qty       integer;
  v_available integer;
  v_new_qty   integer;
  v_signed    integer;
  v_txn_type  text;
  v_unit      text;
  v_name      text;
  v_seen      integer;
begin
  if p_quantity is null or p_quantity <= 0 then
    return jsonb_build_object('success', false, 'error', 'Quantity must be positive');
  end if;
  v_qty := round(p_quantity)::integer;

  if v_qty = 0 then
    return jsonb_build_object('success', false,
      'error', 'Quantity rounds to zero in the base unit');
  end if;

  if p_movement not in ('ADJUST_INCREASE', 'ADJUST_DECREASE', 'RETURN_IN', 'RETURN_OUT') then
    return jsonb_build_object('success', false,
      'error', 'Unknown movement: ' || coalesce(p_movement, 'null'));
  end if;

  -- A location is only used when it is unambiguous; is_default is never consulted.
  if p_warehouse_id is not null then
    if not exists (
      select 1 from public.warehouses
      where id = p_warehouse_id and distributor_id = p_distributor_id
    ) then
      return jsonb_build_object('success', false, 'error', 'Invalid warehouse for this distributor');
    end if;
    v_wh_id := p_warehouse_id;
  else
    select count(distinct warehouse_id), (array_agg(distinct warehouse_id))[1]
      into v_wh_count, v_wh_id
    from public.distributor_inventory
    where distributor_id = p_distributor_id
      and product_id = p_product_id
      and warehouse_id is not null;

    if v_wh_count > 1 then
      return jsonb_build_object('success', false,
        'error', format('This product is held in %s warehouses. Choose which one this movement applies to.', v_wh_count),
        'ambiguous_warehouses', v_wh_count);
    end if;

    if v_wh_count = 0 then
      select count(*), (array_agg(id))[1] into v_wh_count, v_wh_id
      from public.warehouses
      where distributor_id = p_distributor_id;

      if v_wh_count <> 1 then
        return jsonb_build_object('success', false,
          'error', case when v_wh_count = 0
                        then 'This distributor has no warehouse to record stock against.'
                        else format('This distributor has %s warehouses. Choose which one this movement applies to.', v_wh_count)
                   end);
      end if;
    end if;
  end if;

  -- Taken before the key is checked, so two simultaneous retries queue here and
  -- the second sees the first one's committed ledger row.
  select * into v_inv
  from public.distributor_inventory
  where distributor_id = p_distributor_id
    and product_id = p_product_id
    and warehouse_id = v_wh_id
  for update;

  if p_idempotency_key is not null then
    select 1 into v_seen
    from public.distributor_inventory_transactions
    where idempotency_key = p_idempotency_key
    limit 1;

    if found then
      return jsonb_build_object(
        'success', true, 'already_applied', true, 'movement', p_movement,
        'applied_qty', 0, 'new_quantity', coalesce(v_inv.quantity, 0),
        'warehouse_id', v_wh_id
      );
    end if;
  end if;

  v_txn_type := case p_movement
                  when 'ADJUST_INCREASE' then 'ADJUSTMENT_IN'
                  when 'ADJUST_DECREASE' then 'ADJUSTMENT_OUT'
                  when 'RETURN_IN'       then 'RETURN'
                  when 'RETURN_OUT'      then 'RETURN_TO_COMPANY'
                end;

  -- Both writes sit in one subtransaction: if the ledger insert loses a race on
  -- the key, the inventory change rolls back with it, so a duplicate retry
  -- cannot leave stock moved and the movement unrecorded.
  begin
    if v_inv.id is null then
      if p_movement in ('ADJUST_DECREASE', 'RETURN_OUT') then
        return jsonb_build_object('success', false, 'error', 'Product not found in inventory');
      end if;

      select coalesce(p.name, 'Product') into v_name
      from public.products p where p.id = p_product_id;

      insert into public.distributor_inventory (
        distributor_id, product_id, product_name, quantity,
        reserved_quantity, damaged_quantity, expired_quantity,
        unit, warehouse_id
      ) values (
        p_distributor_id, p_product_id, coalesce(v_name, 'Product'), v_qty,
        0, 0, 0, coalesce(p_unit, 'pcs'), v_wh_id
      )
      returning * into v_inv;

      v_new_qty := v_qty;
      v_signed  := v_qty;
    else
      v_available := v_inv.quantity
                   - coalesce(v_inv.reserved_quantity, 0)
                   - coalesce(v_inv.damaged_quantity, 0)
                   - coalesce(v_inv.expired_quantity, 0);

      if p_movement in ('ADJUST_DECREASE', 'RETURN_OUT') then
        if v_available < v_qty then
          return jsonb_build_object(
            'success', false,
            'error', format('Insufficient stock: %s available, %s requested', v_available, v_qty),
            'available', v_available, 'requested', v_qty
          );
        end if;
        v_new_qty := v_inv.quantity - v_qty;
        v_signed  := -v_qty;
      else
        v_new_qty := v_inv.quantity + v_qty;
        v_signed  := v_qty;
      end if;

      -- total_value is GENERATED (quantity * unit_cost); writing it raises 428C9.
      update public.distributor_inventory
         set quantity = v_new_qty, updated_at = now()
       where id = v_inv.id;
    end if;

    v_unit := coalesce(p_unit, v_inv.unit, 'pcs');

    insert into public.distributor_inventory_transactions (
      distributor_id, product_id, product_name, transaction_type,
      balance_qty, running_balance, unit, notes, created_by,
      batch_number, reference_type, reference_id, reference_number,
      warehouse_id, idempotency_key
    ) values (
      p_distributor_id, p_product_id, coalesce(v_inv.product_name, 'Product'), v_txn_type,
      v_signed, v_new_qty, v_unit, p_notes, p_created_by,
      v_inv.batch_number, p_reference_type, p_reference_id, p_reference_number,
      v_wh_id, p_idempotency_key
    );

  exception when unique_violation then
    -- Only a lost race on the key is "already applied"; anything else is a real
    -- failure and must not be dressed up as success.
    if p_idempotency_key is not null and exists (
      select 1 from public.distributor_inventory_transactions
      where idempotency_key = p_idempotency_key
    ) then
      select quantity into v_new_qty
      from public.distributor_inventory
      where distributor_id = p_distributor_id
        and product_id = p_product_id
        and warehouse_id = v_wh_id;

      return jsonb_build_object(
        'success', true, 'already_applied', true, 'movement', p_movement,
        'applied_qty', 0, 'new_quantity', coalesce(v_new_qty, 0),
        'warehouse_id', v_wh_id
      );
    end if;
    raise;
  end;

  return jsonb_build_object(
    'success', true,
    'already_applied', false,
    'movement', p_movement,
    'applied_qty', v_qty,
    'unit', v_unit,
    'warehouse_id', v_wh_id,
    'new_quantity', v_new_qty,
    'new_available', v_new_qty
                     - coalesce(v_inv.reserved_quantity, 0)
                     - coalesce(v_inv.damaged_quantity, 0)
                     - coalesce(v_inv.expired_quantity, 0)
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.validate_ai_pitch_feedback()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.feedback NOT IN ('like','dislike') THEN RAISE EXCEPTION 'invalid feedback'; END IF;
  IF NEW.reason IS NOT NULL AND length(NEW.reason) > 200 THEN RAISE EXCEPTION 'reason too long'; END IF;
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.dms_auto_settle_van_day(p_van_stock_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  vs record; po record; inv record; r record;
  v_wh uuid; v_ref text;
begin
  perform pg_advisory_xact_lock(hashtextextended('van_settle:' || p_van_stock_id::text, 0));

  select * into vs from public.van_stock where id = p_van_stock_id;
  if not found then
    return;
  end if;

  for r in select * from public.dms_settle_van_day(p_van_stock_id, false) loop
    if not r.applied and r.reason not in ('already_settled') then
      insert into public.van_settlement_log
        (van_stock_id, product_name, reason, available_delta, on_van_delta, damaged_delta,
         expired_delta)
      values
        (p_van_stock_id, r.product_name, r.reason, r.available_delta, r.on_van_delta,
         r.damaged_delta, r.expired_delta);
    end if;
  end loop;

  if vs.distributor_id is null then
    return;
  end if;

  v_wh := vs.warehouse_id;
  if v_wh is null then
    select w.id into v_wh from public.warehouses w
    where w.distributor_id = vs.distributor_id and w.is_default = true limit 1;
  end if;
  v_ref := 'van:' || p_van_stock_id::text;

  for po in
    select p.* from public.van_day_postings p
    where p.van_stock_id = p_van_stock_id
      and not exists (select 1 from public.van_stock_items i
                      where i.van_stock_id = p.van_stock_id and i.product_id = p.product_id)
      and (p.available_posted <> 0 or p.on_van_posted <> 0 or p.damaged_posted <> 0
           or p.expired_posted <> 0)
  loop
    select di.* into inv
    from public.distributor_inventory di
    where di.distributor_id = vs.distributor_id
      and (di.variant_id::text = po.product_id
           or (di.variant_id is null and di.product_id::text = po.product_id))
      and (v_wh is null or di.warehouse_id = v_wh)
    order by (di.variant_id::text = po.product_id) desc
    limit 1;

    if not found then
      insert into public.van_settlement_log (van_stock_id, product_name, reason)
      values (p_van_stock_id, po.product_id, 'deleted_item_no_inventory_row');
      continue;
    end if;

    if coalesce(inv.quantity, 0) - po.available_posted < 0 then
      insert into public.van_settlement_log
        (van_stock_id, product_name, reason, available_delta)
      values (p_van_stock_id, inv.product_name, 'insufficient_stock_in_warehouse', -po.available_posted);
      continue;
    end if;

    update public.distributor_inventory
    set quantity         = coalesce(quantity, 0) - po.available_posted,
        on_van_quantity  = coalesce(on_van_quantity, 0) - po.on_van_posted,
        damaged_quantity = coalesce(damaged_quantity, 0) - po.damaged_posted,
        expired_quantity = coalesce(expired_quantity, 0) - po.expired_posted,
        updated_at = now()
    where id = inv.id;

    insert into public.distributor_inventory_transactions
      (distributor_id, product_id, variant_id, product_name, warehouse_id,
       transaction_type, reference_type, reference_number, unit, notes, created_at,
       balance_qty)
    values
      (vs.distributor_id, inv.product_id, inv.variant_id, inv.product_name, inv.warehouse_id,
       'VAN_SETTLE', 'adjustment', v_ref, inv.unit,
       format('van %s %s: item removed, available %s, on van %s, damaged %s, expired %s',
              vs.van_id, vs.stock_date, -po.available_posted, -po.on_van_posted,
              -po.damaged_posted, -po.expired_posted),
       now(), -po.available_posted);

    update public.van_day_postings
    set available_posted = 0, on_van_posted = 0, damaged_posted = 0, expired_posted = 0,
        last_settled_at = now()
    where id = po.id;
  end loop;
exception when others then
  insert into public.van_settlement_log (van_stock_id, reason)
  values (p_van_stock_id, 'error: ' || sqlerrm);
end;
$function$;
REVOKE ALL ON FUNCTION public.dms_auto_settle_van_day(p_van_stock_id uuid) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.tg_van_items_auto_settle()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_id uuid;
begin
  if tg_op = 'DELETE' then
    for v_id in select distinct van_stock_id from old_rows where van_stock_id is not null loop
      perform public.dms_auto_settle_van_day(v_id);
    end loop;
  else
    for v_id in select distinct van_stock_id from new_rows where van_stock_id is not null loop
      perform public.dms_auto_settle_van_day(v_id);
    end loop;
  end if;
  return null;
end;
$function$;
REVOKE ALL ON FUNCTION public.tg_van_items_auto_settle() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.tg_van_stock_auto_settle()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_id uuid;
begin
  for v_id in select n.id from new_rows n join old_rows o on o.id = n.id
              where n.status is distinct from o.status
                 or n.distributor_id is distinct from o.distributor_id
                 or n.warehouse_id is distinct from o.warehouse_id loop
    perform public.dms_auto_settle_van_day(v_id);
  end loop;
  return null;
end;
$function$;
REVOKE ALL ON FUNCTION public.tg_van_stock_auto_settle() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.ledger_movement(p_type text, p_qty integer, p_notes text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select case
    when p_type in ('RESERVE', 'RELEASE', 'MARK_DAMAGED', 'MARK_EXPIRED') then 0
    when p_type = 'UOM_CORRECTION' then
      coalesce(p_qty, 0) - coalesce(
        substring(p_notes from ': (\d+) \S+ recorded as')::integer,
        0)
    when p_type in ('GRN', 'OPENING_STOCK', 'RETURN', 'ADJUSTMENT_IN',
                    'inward', 'PRODUCT_MERGE')
      then abs(coalesce(p_qty, 0))
    when p_type in ('DISPATCH', 'ADJUSTMENT_OUT', 'RETURN_TO_COMPANY', 'primary_order')
      then -abs(coalesce(p_qty, 0))
    else coalesce(p_qty, 0)
  end
$function$;
CREATE OR REPLACE FUNCTION public.dms_order_routes(p_order_ids uuid[])
 RETURNS TABLE(order_id uuid, route text, van_id uuid, van_registration text, packing_list_id uuid, packing_list_number text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    o.id,
    case
      when o.packing_list_id is not null then 'packing_list'
      when o.assigned_van_id is not null or vd.van_count > 0 then 'van'
      else 'none'
    end,
    case when o.packing_list_id is not null then null
         else coalesce(o.assigned_van_id, case when vd.van_count = 1 then vd.van_id end) end,
    v.registration_number,
    o.packing_list_id,
    pl.packing_list_number
  from public.orders o
  left join lateral (
    select count(distinct vs.van_id) as van_count, min(vs.van_id::text)::uuid as van_id
    from public.van_stock vs
    where vs.user_id = o.user_id and vs.stock_date = o.order_date
  ) vd on true
  left join public.vans v
    on v.id = coalesce(o.assigned_van_id, case when vd.van_count = 1 then vd.van_id end)
   and o.packing_list_id is null
  left join public.packing_lists pl on pl.id = o.packing_list_id
  where o.id = any(p_order_ids)
    and (
      public.portal_can_read_order(o.id)
      or public.has_role(auth.uid(), 'admin'::app_role)
      or o.user_id = auth.uid()
      or public.is_subordinate_of(auth.uid(), o.user_id)
    )
$function$;
REVOKE ALL ON FUNCTION public.dms_order_routes(p_order_ids uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dms_order_routes(p_order_ids uuid[]) TO authenticated;
CREATE OR REPLACE FUNCTION public.purge_deleted_journeys(p_retention_days integer DEFAULT 30)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_deleted integer;
BEGIN
  WITH gone AS (
    DELETE FROM journeys
    WHERE deleted_at IS NOT NULL
      AND deleted_at < now() - make_interval(days => GREATEST(p_retention_days, 1))
    RETURNING 1)
  SELECT count(*) INTO v_deleted FROM gone;
  RETURN v_deleted;
END $function$;
-- Its list of result columns has grown, which needs a new function.
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'get_returnable_lines' LOOP
    EXECUTE 'DROP FUNCTION ' || f.sig;
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.get_returnable_lines(p_retailer_id uuid, p_product_id uuid, p_variant_id uuid)
 RETURNS TABLE(order_id uuid, invoice_number text, order_date date, sold_qty numeric, rate numeric, line_taxable numeric, cgst_amount numeric, sgst_amount numeric, returnable numeric, unit text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select o.id, o.invoice_number, o.order_date,
         oi.quantity, oi.rate, oi.total, oi.cgst_amount, oi.sgst_amount,
         public.returnable_qty(o.id, oi.product_id, oi.variant_id),
         oi.unit
  from orders o
  join order_items oi on oi.order_id = o.id
  where o.retailer_id = p_retailer_id
    and oi.product_id = p_product_id
    and (p_variant_id is null or oi.variant_id = p_variant_id)
    and coalesce(o.status,'') <> 'cancelled'
    and public.returnable_qty(o.id, oi.product_id, oi.variant_id) > 0
  order by o.order_date desc nulls last;
$function$;
CREATE OR REPLACE FUNCTION public.get_company_top_sellers_with_share(p_days integer DEFAULT 30)
 RETURNS TABLE(product_id uuid, variant_id uuid, product_name text, total_value numeric, total_qty numeric, order_count bigint, retailer_count bigint, total_active_retailers bigint, unit_lines jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH active_lines AS (
    SELECT oi.product_id, oi.variant_id,
           COALESCE(pv.variant_name, p.name, oi.product_name) AS display_name,
           oi.total, oi.quantity, COALESCE(oi.unit, '') AS unit, oi.order_id, o.retailer_id
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    JOIN public.products p ON p.id = oi.product_id
    LEFT JOIN public.product_variants pv ON pv.id = oi.variant_id
    WHERE lower(o.status) = 'confirmed'
      AND o.created_at >= now() - make_interval(days => p_days)
      AND ((oi.variant_id IS NULL AND COALESCE(p.is_active, true))
        OR (oi.variant_id IS NOT NULL AND pv.id IS NOT NULL AND COALESCE(pv.is_active, true)))
      AND NOT (COALESCE(p.is_focused_product, false) OR COALESCE(pv.is_focused_product, false))
  ),
  per_unit AS (
    SELECT product_id, variant_id, unit, jsonb_agg(quantity) AS qtys
    FROM active_lines GROUP BY product_id, variant_id, unit
  ),
  agg AS (
    SELECT product_id, variant_id, max(display_name) AS product_name,
           sum(total) AS total_value, sum(quantity) AS total_qty,
           count(DISTINCT order_id) AS order_count,
           count(DISTINCT retailer_id) AS retailer_count
    FROM active_lines GROUP BY product_id, variant_id
  ),
  active_retailer_total AS (
    SELECT count(*) AS n FROM public.retailers WHERE status = 'active'
  )
  SELECT a.product_id, a.variant_id, a.product_name, a.total_value, a.total_qty, a.order_count, a.retailer_count,
         art.n AS total_active_retailers,
         (SELECT jsonb_object_agg(u.unit, u.qtys) FROM per_unit u
           WHERE u.product_id = a.product_id AND u.variant_id IS NOT DISTINCT FROM a.variant_id) AS unit_lines
  FROM agg a, active_retailer_total art
  ORDER BY a.order_count DESC, a.total_qty DESC, a.total_value DESC
  LIMIT 2;
$function$;
REVOKE ALL ON FUNCTION public.get_company_top_sellers_with_share(p_days integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_company_top_sellers_with_share(p_days integer) TO authenticated;
CREATE OR REPLACE FUNCTION public.dms_settle_van_day(p_van_stock_id uuid, p_dry_run boolean DEFAULT true)
 RETURNS TABLE(product_name text, available_delta numeric, on_van_delta numeric, damaged_delta numeric, expired_delta numeric, applied boolean, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  vs record; it record; inv record;
  v_closed boolean; v_wh uuid; v_candidates integer;
  v_good numeric; v_damaged numeric; v_expired numeric; v_onvan numeric;
  v_want_avail numeric; v_want_onvan numeric; v_want_damaged numeric; v_want_expired numeric;
  v_d_avail numeric; v_d_onvan numeric; v_d_damaged numeric; v_d_expired numeric;
  v_prev record; v_ref text;
BEGIN
  SELECT * INTO vs FROM public.van_stock WHERE id = p_van_stock_id;
  IF NOT FOUND THEN
    product_name := NULL; available_delta := 0; on_van_delta := 0; damaged_delta := 0;
    expired_delta := 0;
    applied := false; reason := 'van_day_not_found'; RETURN NEXT; RETURN;
  END IF;

  IF vs.distributor_id IS NULL THEN
    product_name := NULL; available_delta := 0; on_van_delta := 0; damaged_delta := 0;
    expired_delta := 0;
    applied := false; reason := 'van_has_no_distributor'; RETURN NEXT; RETURN;
  END IF;

  v_wh := vs.warehouse_id;
  IF v_wh IS NULL THEN
    SELECT w.id INTO v_wh FROM public.warehouses w
    WHERE w.distributor_id = vs.distributor_id AND w.is_default = true LIMIT 1;
  END IF;

  v_closed := COALESCE(vs.status, '') = 'closing_verified';
  v_ref := 'van:' || p_van_stock_id::text;

  FOR it IN
    SELECT i.*, COALESCE(i.start_qty,0) AS s, COALESCE(i.ordered_qty,0) AS o,
           COALESCE(i.returned_qty,0) AS r, COALESCE(i.left_qty,0) AS l
    FROM public.van_stock_items i
    WHERE i.van_stock_id = p_van_stock_id
  LOOP
    -- No fallback to returned_qty: that column means the opposite direction.
    v_good    := COALESCE(it.returned_good_qty, 0);
    v_damaged := COALESCE(it.returned_damaged_qty, 0);
    -- CHANGE: the third bucket. Previously an expired return had to be entered
    -- as damaged, so expired_quantity was never written by a van.
    v_expired := COALESCE(it.returned_expired_qty, 0);

    -- What is still on the van. After close the counted figure wins; the gap
    -- between it and left_qty is the variance, and sits in no bucket.
    v_onvan   := CASE WHEN v_closed AND it.counted_qty IS NOT NULL
                      THEN it.counted_qty ELSE it.l END;

    -- Goods that come back damaged or expired are physically in the warehouse
    -- again and belong in quantity; damaged_quantity and expired_quantity then
    -- mark them unusable. Crediting only v_good subtracted them from
    -- availability without ever adding them to it.
    -- The van is emptied at close: what was counted comes back to the
    -- warehouse with the returns, and nothing stays against the van.
    IF v_closed THEN
      v_want_avail := -it.s + v_good + v_damaged + v_expired + v_onvan;
      v_want_onvan := 0;
    ELSE
      v_want_avail := -it.s + v_good + v_damaged + v_expired;
      v_want_onvan := v_onvan;
    END IF;
    v_want_damaged := v_damaged;
    v_want_expired := v_expired;

    SELECT di.* INTO inv
    FROM public.distributor_inventory di
    WHERE di.distributor_id = vs.distributor_id
      AND (di.variant_id::text = it.product_id
           OR (di.variant_id IS NULL AND di.product_id::text = it.product_id))
      AND (v_wh IS NULL OR di.warehouse_id = v_wh)
    ORDER BY (di.variant_id::text = it.product_id) DESC
    LIMIT 1;

    IF NOT FOUND THEN
      product_name := it.product_name; available_delta := 0; on_van_delta := 0;
      damaged_delta := 0; expired_delta := 0; applied := false;
      reason := CASE WHEN v_wh IS NULL THEN 'no_inventory_row'
                     ELSE 'not_stocked_in_that_warehouse' END;
      RETURN NEXT; CONTINUE;
    END IF;

    IF v_wh IS NULL THEN
      SELECT count(*) INTO v_candidates
      FROM public.distributor_inventory di
      WHERE di.distributor_id = vs.distributor_id
        AND (di.variant_id::text = it.product_id
             OR (di.variant_id IS NULL AND di.product_id::text = it.product_id));
      IF v_candidates > 1 THEN
        product_name := it.product_name; available_delta := 0; on_van_delta := 0;
        damaged_delta := 0; expired_delta := 0; applied := false;
        reason := 'warehouse_ambiguous';
        RETURN NEXT; CONTINUE;
      END IF;
    END IF;

    IF COALESCE(public.normalise_unit(it.unit), 'x')
       IS DISTINCT FROM COALESCE(public.normalise_unit(inv.unit), 'x') THEN
      product_name := it.product_name; available_delta := 0; on_van_delta := 0;
      damaged_delta := 0; expired_delta := 0; applied := false;
      reason := 'unit_mismatch'; RETURN NEXT; CONTINUE;
    END IF;

    SELECT * INTO v_prev FROM public.van_day_postings
    WHERE van_stock_id = p_van_stock_id AND product_id = it.product_id;

    v_d_avail   := v_want_avail   - COALESCE(v_prev.available_posted, 0);
    v_d_onvan   := v_want_onvan   - COALESCE(v_prev.on_van_posted, 0);
    v_d_damaged := v_want_damaged - COALESCE(v_prev.damaged_posted, 0);
    v_d_expired := v_want_expired - COALESCE(v_prev.expired_posted, 0);

    IF v_d_avail = 0 AND v_d_onvan = 0 AND v_d_damaged = 0 AND v_d_expired = 0 THEN
      product_name := it.product_name; available_delta := 0; on_van_delta := 0;
      damaged_delta := 0; expired_delta := 0; applied := false;
      reason := 'already_settled'; RETURN NEXT; CONTINUE;
    END IF;

    -- A warehouse cannot hold less than nothing. Refusing leaves the day
    -- visible as unsettled on the reconciliation screen, which is recoverable;
    -- a negative balance quietly corrupts every figure derived from it.
    --
    -- This runs in dry run too. It writes nothing -- the branch returns and
    -- continues before any UPDATE -- but a preview that skips it reports a day
    -- as settleable when it is not.
    IF COALESCE(inv.quantity,0) + v_d_avail < 0 THEN
      product_name := it.product_name;
      available_delta := v_d_avail; on_van_delta := 0; damaged_delta := 0;
      expired_delta := 0;
      applied := false; reason := 'insufficient_stock_in_warehouse'; RETURN NEXT; CONTINUE;
    END IF;

    product_name := it.product_name;
    available_delta := v_d_avail; on_van_delta := v_d_onvan;
    damaged_delta := v_d_damaged; expired_delta := v_d_expired;

    IF p_dry_run THEN
      applied := false; reason := 'dry_run'; RETURN NEXT; CONTINUE;
    END IF;

    UPDATE public.distributor_inventory
    SET quantity         = COALESCE(quantity,0) + v_d_avail,
        on_van_quantity  = COALESCE(on_van_quantity,0) + v_d_onvan,
        damaged_quantity = COALESCE(damaged_quantity,0) + v_d_damaged,
        expired_quantity = COALESCE(expired_quantity,0) + v_d_expired,
        updated_at = now()
    WHERE id = inv.id;

    -- balance_qty carries the warehouse delta, so the movement is a number in
    -- the ledger rather than a sentence in notes.
    INSERT INTO public.distributor_inventory_transactions
      (distributor_id, product_id, variant_id, product_name, warehouse_id,
       transaction_type, reference_type, reference_number, unit, notes, created_at,
       balance_qty)
    VALUES
      (vs.distributor_id, inv.product_id, inv.variant_id, it.product_name, inv.warehouse_id,
       CASE WHEN v_closed THEN 'VAN_SETTLE' ELSE 'VAN_LOADOUT' END,
       'adjustment', v_ref, it.unit,
       format('van %s %s: available %s, on van %s, damaged %s, expired %s',
              vs.van_id, vs.stock_date, v_d_avail, v_d_onvan, v_d_damaged, v_d_expired),
       now(),
       v_d_avail);

    INSERT INTO public.van_day_postings
      (van_stock_id, product_id, variant_id, distributor_id,
       available_posted, on_van_posted, damaged_posted, expired_posted, last_settled_at)
    VALUES
      (p_van_stock_id, it.product_id, inv.variant_id, vs.distributor_id,
       v_want_avail, v_want_onvan, v_want_damaged, v_want_expired, now())
    ON CONFLICT (van_stock_id, product_id) DO UPDATE
      SET available_posted = EXCLUDED.available_posted,
          on_van_posted    = EXCLUDED.on_van_posted,
          damaged_posted   = EXCLUDED.damaged_posted,
          expired_posted   = EXCLUDED.expired_posted,
          last_settled_at  = now();

    applied := true; reason := CASE WHEN v_closed THEN 'settled_closed' ELSE 'settled_open' END;
    RETURN NEXT;
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION public.dms_settle_van_day(p_van_stock_id uuid, p_dry_run boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dms_settle_van_day(p_van_stock_id uuid, p_dry_run boolean) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_overview_summary(p_distributor_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'primary_orders_count', (
      select count(*) from primary_orders po
      where po.distributor_id = p_distributor_id and coalesce(po.status,'') <> 'cancelled'),
    'primary_orders_value', (
      select coalesce(sum(po.total_amount),0) from primary_orders po
      where po.distributor_id = p_distributor_id and coalesce(po.status,'') <> 'cancelled'),
    'primary_last_order_date', (
      select max(po.order_date) from primary_orders po
      where po.distributor_id = p_distributor_id and coalesce(po.status,'') <> 'cancelled'),
    'secondary_orders_count', (
      select count(*) from orders o
      where coalesce(o.status,'') not in ('cancelled','replaced')
        and (o.distributor_id = p_distributor_id
             or o.retailer_id in (
               select r.id from retailers r where r.distributor_id = p_distributor_id
               union
               select m.retailer_id from distributor_retailer_mappings m
               where m.distributor_id = p_distributor_id))),
    'secondary_orders_value', (
      select coalesce(sum(o.total_amount),0) from orders o
      where coalesce(o.status,'') not in ('cancelled','replaced')
        and (o.distributor_id = p_distributor_id
             or o.retailer_id in (
               select r.id from retailers r where r.distributor_id = p_distributor_id
               union
               select m.retailer_id from distributor_retailer_mappings m
               where m.distributor_id = p_distributor_id))),
    'retailers_count', (
      select count(*) from retailers r where r.distributor_id = p_distributor_id),
    'portal_users_count', (
      select count(*) from distributor_users du where du.distributor_id = p_distributor_id),
    'portal_users_active', (
      select count(*) from distributor_users du
      where du.distributor_id = p_distributor_id and du.is_active is true),
    -- Our reps serving this distributor's shops.
    'salesmen_count', (
      select count(*) from public.distributor_salesmen(p_distributor_id)),
    'salesmen_assigned', (
      select count(*) from public.distributor_salesmen(p_distributor_id) s where s.assigned),
    'sales_team_claimed', (
      select d.sales_team_size from distributors d where d.id = p_distributor_id),
    'vans_count', (
      select count(*) from vans v
      where v.distributor_id = p_distributor_id and v.is_active is true),
    'onboarding_total', (
      select count(*) from distributor_evaluation_tasks t where t.distributor_id = p_distributor_id),
    'onboarding_done', (
      select count(*) from distributor_evaluation_tasks t
      where t.distributor_id = p_distributor_id and t.status in ('completed','not_applicable')),
    'onboarding_blocked', (
      select count(*) from distributor_evaluation_tasks t
      where t.distributor_id = p_distributor_id and t.status = 'blocked')
  )
  where auth.uid() is not null;
$function$;
REVOKE ALL ON FUNCTION public.distributor_overview_summary(p_distributor_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_overview_summary(p_distributor_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.dms_van_reconciliation(p_distributor uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(van_stock_id uuid, stock_date date, van_id uuid, van_registration text, rep_name text, status text, loaded numeric, sold numeric, returned_good numeric, returned_damaged numeric, returned_expired numeric, counted numeric, expected numeric, variance numeric, variance_reason text, lines integer, lines_counted integer, settled_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    vs.id, vs.stock_date, vs.van_id, v.registration_number, p.full_name, vs.status,
    agg.loaded, agg.sold, agg.returned_good, agg.returned_damaged, agg.returned_expired,
    agg.counted, agg.expected, agg.variance, vs.variance_reason,
    agg.lines, agg.lines_counted,
    (select max(dp.last_settled_at) from public.van_day_postings dp
      where dp.van_stock_id = vs.id)
  from public.van_stock vs
  join public.vans v on v.id = vs.van_id
  left join public.profiles p on p.id = vs.user_id
  -- One row per van-day. Aggregating items in the same query as the postings
  -- multiplied every figure by that day's posting count.
  left join lateral (
    select
      coalesce(sum(i.start_qty), 0) as loaded,
      coalesce(sum(i.ordered_qty), 0) as sold,
      coalesce(sum(coalesce(i.returned_good_qty, i.returned_qty, 0)), 0) as returned_good,
      coalesce(sum(coalesce(i.returned_damaged_qty, 0)), 0) as returned_damaged,
      coalesce(sum(coalesce(i.returned_expired_qty, 0)), 0) as returned_expired,
      sum(i.counted_qty) as counted,
      coalesce(sum(coalesce(i.start_qty,0) - coalesce(i.ordered_qty,0)
                 + coalesce(i.returned_qty,0)), 0) as expected,
      -- expected = counted + good + damaged + expired + variance. No fallback to
      -- returned_qty on the three buckets: it is already inside expected, so
      -- adding it again would manufacture a variance. Only counted lines
      -- contribute, so a day nobody counted shows null, not a confident zero.
      sum(coalesce(i.counted_qty, 0)
          + coalesce(i.returned_good_qty, 0)
          + coalesce(i.returned_damaged_qty, 0)
          + coalesce(i.returned_expired_qty, 0)
          - (coalesce(i.start_qty,0) - coalesce(i.ordered_qty,0) + coalesce(i.returned_qty,0)))
        filter (where i.counted_qty is not null) as variance,
      count(i.id)::integer as lines,
      count(i.counted_qty)::integer as lines_counted
    from public.van_stock_items i
    where i.van_stock_id = vs.id
  ) agg on true
  where coalesce(vs.distributor_id, v.distributor_id) = p_distributor
    and (p_from is null or vs.stock_date >= p_from)
    and (p_to   is null or vs.stock_date <= p_to)
    and (
      exists (
        select 1 from public.distributor_users du
        where du.auth_user_id = auth.uid()
          and du.distributor_id = p_distributor
          and du.is_active = true
      )
      or public.has_role(auth.uid(), 'admin'::app_role)
      or public.is_system_admin(auth.uid())
      or public.can_view_distributor(p_distributor)
    )
  order by vs.stock_date desc, v.registration_number;
$function$;
REVOKE ALL ON FUNCTION public.dms_van_reconciliation(p_distributor uuid, p_from date, p_to date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dms_van_reconciliation(p_distributor uuid, p_from date, p_to date) TO authenticated;
CREATE OR REPLACE FUNCTION public.get_active_subordinates(manager_user_id uuid)
 RETURNS TABLE(subordinate_user_id uuid, level integer, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select s.subordinate_user_id, s.level, s.full_name
  from public.get_all_subordinates(manager_user_id) s
  join public.profiles p on p.id = s.subordinate_user_id
  where p.user_status = 'active'
    and p.is_active is not false
  order by s.level, s.full_name;
$function$;
REVOKE ALL ON FUNCTION public.get_active_subordinates(manager_user_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_active_subordinates(manager_user_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_network(p_distributor_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
with dist as (
  select id, name from distributors where id = p_distributor_id
),
rows_ as (
  select
    r.id            as retailer_id,
    r.name          as retailer_name,
    r.status        as retailer_status,
    r.phone,
    r.beat_id       as beat_code,
    b.id            as beat_uuid,
    b.beat_name,
    coalesce(b.territory_id, r.territory_id) as territory_id,
    r.user_id       as rep_id,
    coalesce(p.full_name, p.username)        as rep_name
  from dist d
  join retailers r
    on r.distributor_id = d.id
    or (r.parent_name = d.name
        and (r.parent_type = 'Distributor' or r.parent_type is null))
  left join beats b on b.beat_id = r.beat_id
  left join profiles p on p.id = r.user_id
),
beat_level as (
  select
    territory_id, beat_uuid, beat_code, beat_name,
    count(*) as retailer_count,
    count(distinct rep_id) filter (where rep_id is not null) as rep_count,
    -- Who covers this beat, biggest share first.
    (select jsonb_agg(jsonb_build_object('id', x.rep_id, 'name', x.rep_name, 'count', x.n)
            order by x.n desc, x.rep_name)
     from (select rep_id, coalesce(rep_name, 'Unassigned') rep_name, count(*) n
           from rows_ r2
           where r2.beat_uuid is not distinct from rows_.beat_uuid
             and r2.beat_code is not distinct from rows_.beat_code
             and r2.territory_id is not distinct from rows_.territory_id
           group by 1,2) x) as reps,
    jsonb_agg(jsonb_build_object(
      'id', retailer_id, 'name', retailer_name, 'status', retailer_status,
      'phone', phone, 'rep_id', rep_id, 'rep_name', rep_name
    ) order by retailer_name) as retailers
  from rows_
  group by territory_id, beat_uuid, beat_code, beat_name
),
territory_level as (
  select
    bl.territory_id, t.name as territory_name, t.region, t.zone,
    sum(bl.retailer_count) as retailer_count,
    count(*) as beat_count,
    (select count(distinct r3.rep_id) from rows_ r3
      where r3.territory_id is not distinct from bl.territory_id
        and r3.rep_id is not null) as rep_count,
    jsonb_agg(jsonb_build_object(
      'id', bl.beat_uuid, 'code', bl.beat_code, 'name', bl.beat_name,
      'retailer_count', bl.retailer_count, 'rep_count', bl.rep_count,
      'reps', bl.reps, 'retailers', bl.retailers
    ) order by bl.beat_name nulls last) as beats
  from beat_level bl
  left join territories t on t.id = bl.territory_id
  group by bl.territory_id, t.name, t.region, t.zone
)
select jsonb_build_object(
  'retailer_total',  (select count(*) from rows_),
  'beat_total',      (select count(distinct coalesce(beat_code,'~none')) from rows_),
  'territory_total', (select count(distinct territory_id) from rows_ where territory_id is not null),
  'rep_total',       (select count(distinct rep_id) from rows_ where rep_id is not null),
  'retailers_without_beat',      (select count(*) from rows_ where beat_uuid is null),
  'retailers_without_territory', (select count(*) from rows_ where territory_id is null),
  'retailers_without_rep',       (select count(*) from rows_ where rep_id is null),
  'territories', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', territory_id, 'name', territory_name, 'region', region, 'zone', zone,
      'beat_count', beat_count, 'retailer_count', retailer_count,
      'rep_count', rep_count, 'beats', beats
    ) order by territory_name nulls last) from territory_level), '[]'::jsonb),
  -- The same shops, flat, so the page can group them by salesman instead.
  'flat', coalesce((
    select jsonb_agg(jsonb_build_object(
      'retailer_id', retailer_id, 'retailer_name', retailer_name,
      'status', retailer_status, 'phone', phone,
      'beat_id', beat_uuid, 'beat_code', beat_code, 'beat_name', beat_name,
      'territory_id', territory_id,
      'territory_name', (select t2.name from territories t2 where t2.id = rows_.territory_id),
      'rep_id', rep_id, 'rep_name', rep_name
    ) order by rep_name nulls last, retailer_name) from rows_), '[]'::jsonb)
)
where auth.uid() is not null;
$function$;
REVOKE ALL ON FUNCTION public.distributor_network(p_distributor_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_network(p_distributor_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_addresses(p_distributor_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'billing', jsonb_build_object(
      'address', coalesce(nullif(btrim(d.billing_address), ''), d.address),
      'city',    d.billing_city,
      'state',   coalesce(d.billing_state, d.state),
      'pincode', d.billing_pincode,
      'is_fallback', nullif(btrim(d.billing_address), '') is null
    ),
    'delivery', case
      when d.delivery_same_as_billing then jsonb_build_object(
        'address', coalesce(nullif(btrim(d.billing_address), ''), d.address),
        'city',    d.billing_city,
        'state',   coalesce(d.billing_state, d.state),
        'pincode', d.billing_pincode,
        'contact_person', d.contact_person,
        'contact_phone',  d.phone,
        'same_as_billing', true
      )
      else jsonb_build_object(
        'address', d.delivery_address,
        'city',    d.delivery_city,
        'state',   d.delivery_state,
        'pincode', d.delivery_pincode,
        'contact_person', coalesce(d.delivery_contact_person, d.contact_person),
        'contact_phone',  coalesce(d.delivery_contact_phone, d.phone),
        'same_as_billing', false
      )
    end
  )
  from distributors d
  where d.id = p_distributor_id
    and auth.uid() is not null;
$function$;
REVOKE ALL ON FUNCTION public.distributor_addresses(p_distributor_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_addresses(p_distributor_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_invoice_display_settings(p_distributor_id uuid)
 RETURNS TABLE(setting_key text, setting_category text, display_label text, sort_order integer, company_enabled boolean, enabled boolean, overridden boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select s.setting_key, s.setting_category, s.display_label, s.sort_order,
         s.enabled                      as company_enabled,
         coalesce(o.enabled, s.enabled) as enabled,
         (o.setting_key is not null)    as overridden
  from invoice_display_settings s
  left join distributor_invoice_settings o
    on o.setting_key = s.setting_key
   and o.distributor_id = p_distributor_id
  where auth.uid() is not null
  order by s.setting_category, s.sort_order;
$function$;
REVOKE ALL ON FUNCTION public.distributor_invoice_display_settings(p_distributor_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_invoice_display_settings(p_distributor_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.invoice_identity_for_retailer(p_retailer_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
with co as (
  select * from companies order by created_at desc limit 1
),
d as (
  select dist.*
  from retailers r
  join distributors dist
    on dist.id = r.distributor_id
    or (dist.name = r.parent_name
        and (r.parent_type = 'Distributor' or r.parent_type is null))
  where r.id = p_retailer_id
  limit 1
)
select jsonb_build_object(
  'source', case
      when (select count(*) from d) = 0 then 'company'
      when (select invoice_identity_source from d) = 'company' then 'company'
      else 'distributor' end,
  'distributor_id',   (select id from d),
  'distributor_name', (select name from d),
  'name',    case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select name from co) else (select name from d) end,
  'address', case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select address from co)
                  else coalesce(nullif(btrim((select billing_address from d)), ''),
                                (select address from d), (select address from co)) end,
  'phone',   case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select contact_phone from co) else coalesce((select phone from d), (select contact_phone from co)) end,
  'email',   case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select email from co) else coalesce((select email from d), (select email from co)) end,
  'gstin',   case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select gstin from co) else coalesce((select gst_number from d), (select gstin from co)) end,
  'state',   case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select state from co)
                  else coalesce((select billing_state from d), (select state from d), (select state from co)) end,
  'bank_name',           case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select bank_name from co) else coalesce((select bank_name from d), (select bank_name from co)) end,
  'bank_account',        case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select bank_account from co) else coalesce((select bank_account from d), (select bank_account from co)) end,
  'ifsc',                case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select ifsc from co) else coalesce((select ifsc from d), (select ifsc from co)) end,
  'account_holder_name', case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select account_holder_name from co) else coalesce((select account_holder_name from d), (select account_holder_name from co)) end,
  'qr_upi',              case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select qr_upi from co) else coalesce((select qr_upi from d), (select qr_upi from co)) end,
  'qr_code_url',         case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select qr_code_url from co) else coalesce((select qr_code_url from d), (select qr_code_url from co)) end,
  -- Changed: no company fallback. Their logo, or null.
  'logo_url',            case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select logo_url from co) else (select logo_url from d) end,
  'terms_conditions',    case when (select count(*) from d) = 0 or (select invoice_identity_source from d) = 'company'
                  then (select terms_conditions from co) else coalesce((select terms_conditions from d), (select terms_conditions from co)) end
)
where auth.uid() is not null;
$function$;
REVOKE ALL ON FUNCTION public.invoice_identity_for_retailer(p_retailer_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.invoice_identity_for_retailer(p_retailer_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributors_for_user(p_user_id uuid)
 RETURNS TABLE(id uuid, name text, is_primary boolean, restricted boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with mine as (
    select ud.distributor_id, ud.is_primary
    from user_distributors ud
    where ud.user_id = p_user_id and ud.is_active
  )
  select d.id, d.name,
         coalesce(m.is_primary, false) as is_primary,
         (select count(*) from mine) > 0 as restricted
  from distributors d
  left join mine m on m.distributor_id = d.id
  where d.status = 'active'
    and ((select count(*) from mine) = 0 or m.distributor_id is not null)
    and auth.uid() is not null
  order by coalesce(m.is_primary, false) desc, d.name;
$function$;
REVOKE ALL ON FUNCTION public.distributors_for_user(p_user_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributors_for_user(p_user_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_salesmen(p_distributor_id uuid)
 RETURNS TABLE(user_id uuid, full_name text, retailer_count bigint, assigned boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with from_retailers as (
    select r.user_id, count(*) as retailer_count
    from retailers r
    where r.distributor_id = p_distributor_id and r.user_id is not null
    group by r.user_id
  ),
  assigned as (
    select ud.user_id
    from user_distributors ud
    where ud.distributor_id = p_distributor_id and ud.is_active
  )
  select p.id,
         coalesce(p.full_name, p.username, 'Unknown'),
         coalesce(fr.retailer_count, 0),
         (a.user_id is not null)
  from profiles p
  left join from_retailers fr on fr.user_id = p.id
  left join assigned a on a.user_id = p.id
  where (fr.user_id is not null or a.user_id is not null)
    and p.user_status = 'active'
    and p.is_active is not false
    and auth.uid() is not null
  order by coalesce(fr.retailer_count, 0) desc, 2;
$function$;
REVOKE ALL ON FUNCTION public.distributor_salesmen(p_distributor_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_salesmen(p_distributor_id uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_secondary_summary(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_include_cancelled boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
with dist as (select id, name from distributors where id = p_distributor_id),
b as (
  select coalesce(p_from, (date_trunc('month', current_date) - interval '11 months')::date) as d_from,
         coalesce(p_to, current_date) as d_to
),
p as (select (d_from - (d_to - d_from + 1))::date as d_from, (d_from - 1)::date as d_to from b),
mine as (
  select r.id from retailers r where r.distributor_id = p_distributor_id
  union
  select r.id from retailers r join dist d on lower(btrim(r.parent_name)) = lower(btrim(d.name))
  union
  select m.retailer_id from distributor_retailer_mappings m where m.distributor_id = p_distributor_id
),
o as (
  select o.id, o.retailer_id, o.retailer_name, o.user_id, o.total_amount, o.status,
         o.is_credit_order, coalesce(o.order_date, o.created_at::date) as d
  from orders o
  where (o.retailer_id in (select id from mine) or o.distributor_id = p_distributor_id)
    and (p_include_cancelled or o.status is distinct from 'cancelled')
),
cur as (select o.* from o cross join b where o.d between b.d_from and b.d_to),
pre as (select o.* from o cross join p where o.d between p.d_from and p.d_to),
li as (
  select c.id as order_id, btrim(oi.product_name) as product_name, oi.total,
         case when lower(btrim(oi.unit)) in ('kg','kgs','kilogram','kilograms') then oi.quantity
              when lower(btrim(oi.unit)) in ('gram','grams','g','gm','gms') then oi.quantity/1000.0
              else 0 end as kg,
         case when lower(btrim(oi.unit)) in ('kg','kgs','kilogram','kilograms',
                                             'gram','grams','g','gm','gms') then 0
              else oi.quantity end as qty_other
  from order_items oi join cur c on c.id = oi.order_id
),
ok as (select order_id, sum(kg) as kg from li group by order_id),
c2 as (select cur.*, coalesce(ok.kg,0) as kg from cur left join ok on ok.order_id = cur.id)
select jsonb_build_object(
  'range', jsonb_build_object('from', (select d_from from b), 'to', (select d_to from b)),
  'previous_range', jsonb_build_object('from', (select d_from from p), 'to', (select d_to from p)),
  'totals', (select jsonb_build_object(
      'orders', count(*), 'value', coalesce(sum(total_amount),0),
      'kg', round(coalesce(sum(kg),0)::numeric,2),
      'retailers', count(distinct retailer_id), 'reps', count(distinct user_id),
      'pending_orders', count(*) filter (where status = 'pending'),
      'pending_value', coalesce(sum(total_amount) filter (where status = 'pending'),0),
      'credit_value', coalesce(sum(total_amount) filter (where is_credit_order),0),
      'avg_order_value', case when count(*) > 0 then round(sum(total_amount)/count(*),2) else 0 end
    ) from c2),
  'previous', (select jsonb_build_object(
      'orders', count(*), 'value', coalesce(sum(total_amount),0),
      'retailers', count(distinct retailer_id)) from pre),
  'trend', coalesce((select jsonb_agg(x order by x.m) from (
      select to_char(date_trunc('month', d),'YYYY-MM') as m, count(*) as orders,
             coalesce(sum(total_amount),0) as value, round(coalesce(sum(kg),0)::numeric,2) as kg,
             count(distinct retailer_id) as retailers
      from c2 group by 1) x), '[]'::jsonb),
  'by_rep', coalesce((select jsonb_agg(x order by x.value desc) from (
      select c2.user_id as id, coalesce(pr.full_name,'Unassigned') as name,
             count(*) as orders, coalesce(sum(c2.total_amount),0) as value,
             round(coalesce(sum(c2.kg),0)::numeric,2) as kg,
             count(distinct c2.retailer_id) as retailers
      from c2 left join profiles pr on pr.id = c2.user_id
      group by c2.user_id, pr.full_name) x), '[]'::jsonb),
  'by_retailer', coalesce((select jsonb_agg(x order by x.value desc) from (
      select retailer_id as id, coalesce(max(retailer_name),'(unnamed)') as name,
             count(*) as orders, coalesce(sum(total_amount),0) as value,
             round(coalesce(sum(kg),0)::numeric,2) as kg, max(d) as last_order
      from c2 group by retailer_id) x), '[]'::jsonb),
  'by_product', coalesce((select jsonb_agg(x order by x.value desc) from (
      select product_name as name, count(distinct order_id) as orders,
             coalesce(sum(total),0) as value,
             round(coalesce(sum(kg),0)::numeric,2) as kg,
             round(coalesce(sum(qty_other),0)::numeric,2) as qty_other
      from li group by product_name) x), '[]'::jsonb)
);
$function$;
REVOKE ALL ON FUNCTION public.distributor_secondary_summary(p_distributor_id uuid, p_from date, p_to date, p_include_cancelled boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_secondary_summary(p_distributor_id uuid, p_from date, p_to date, p_include_cancelled boolean) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_secondary_drilldown(p_distributor_id uuid, p_dim text, p_key text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_include_cancelled boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
with dist as (select id, name from distributors where id = p_distributor_id),
b as (
  select coalesce(p_from, (date_trunc('month', current_date) - interval '11 months')::date) as d_from,
         coalesce(p_to, current_date) as d_to
),
mine as (
  select r.id from retailers r where r.distributor_id = p_distributor_id
  union
  select r.id from retailers r join dist d on lower(btrim(r.parent_name)) = lower(btrim(d.name))
  union
  select m.retailer_id from distributor_retailer_mappings m where m.distributor_id = p_distributor_id
),
scoped as (
  select o.id, o.retailer_id, o.retailer_name, o.user_id, o.total_amount, o.status,
         o.invoice_number, coalesce(o.order_date, o.created_at::date) as d
  from orders o cross join b
  where (o.retailer_id in (select id from mine) or o.distributor_id = p_distributor_id)
    and (p_include_cancelled or o.status is distinct from 'cancelled')
    and coalesce(o.order_date, o.created_at::date) between b.d_from and b.d_to
),
-- Orders kept for this row. A product narrows to the orders that contain it.
cur as (
  select s.* from scoped s
  where case p_dim
          when 'rep' then (case when p_key = 'unassigned' then s.user_id is null
                                else s.user_id = nullif(p_key,'')::uuid end)
          when 'retailer' then s.retailer_id = nullif(p_key,'')::uuid
          when 'product' then exists (
            select 1 from order_items oi
            where oi.order_id = s.id and btrim(oi.product_name) = btrim(p_key))
          else false
        end
),
li as (
  select c.id as order_id, c.user_id, c.retailer_id, c.retailer_name, c.d,
         btrim(oi.product_name) as product_name, oi.total, oi.quantity, oi.unit,
         case when lower(btrim(oi.unit)) in ('kg','kgs','kilogram','kilograms') then oi.quantity
              when lower(btrim(oi.unit)) in ('gram','grams','g','gm','gms') then oi.quantity/1000.0
              else 0 end as kg
  from order_items oi join cur c on c.id = oi.order_id
),
-- For a product the money is the product's own lines, not the whole basket
-- those lines happened to arrive in.
lif as (select * from li where p_dim <> 'product' or product_name = btrim(p_key)),
ok as (select order_id, sum(kg) kg, sum(total) val from lif group by order_id),
c2 as (select cur.*, coalesce(ok.kg,0) kg, coalesce(ok.val, cur.total_amount) line_val
       from cur left join ok on ok.order_id = cur.id)
select jsonb_build_object(
  'dim', p_dim,
  'totals', (select jsonb_build_object(
      'orders', count(*),
      'value', coalesce(sum(case when p_dim = 'product' then line_val else total_amount end),0),
      'kg', round(coalesce(sum(kg),0)::numeric,2),
      'retailers', count(distinct retailer_id),
      'reps', count(distinct user_id),
      'first_order', min(d), 'last_order', max(d)) from c2),
  'trend', coalesce((select jsonb_agg(x order by x.m) from (
      select to_char(date_trunc('month', d),'YYYY-MM') m, count(*) orders,
             coalesce(sum(case when p_dim = 'product' then line_val else total_amount end),0) value,
             round(coalesce(sum(kg),0)::numeric,2) kg
      from c2 group by 1) x), '[]'::jsonb),
  'retailers', coalesce((select jsonb_agg(x order by x.value desc) from (
      select retailer_id id, coalesce(max(retailer_name),'(unnamed)') name, count(*) orders,
             coalesce(sum(case when p_dim = 'product' then line_val else total_amount end),0) value,
             round(coalesce(sum(kg),0)::numeric,2) kg, max(d) last_order
      from c2 group by retailer_id) x), '[]'::jsonb),
  'reps', coalesce((select jsonb_agg(x order by x.value desc) from (
      select c2.user_id id, coalesce(pr.full_name,'Unassigned') name, count(*) orders,
             coalesce(sum(case when p_dim = 'product' then c2.line_val else c2.total_amount end),0) value,
             round(coalesce(sum(c2.kg),0)::numeric,2) kg
      from c2 left join profiles pr on pr.id = c2.user_id
      group by c2.user_id, pr.full_name) x), '[]'::jsonb),
  'products', coalesce((select jsonb_agg(x order by x.value desc) from (
      select product_name name, count(distinct order_id) orders,
             coalesce(sum(total),0) value, round(coalesce(sum(kg),0)::numeric,2) kg
      from lif group by product_name) x), '[]'::jsonb),
  'recent_orders', coalesce((select jsonb_agg(x order by x.d desc) from (
      select id, d, retailer_name, invoice_number, status,
             case when p_dim = 'product' then line_val else total_amount end value
      from c2 order by d desc limit 25) x), '[]'::jsonb)
);
$function$;
REVOKE ALL ON FUNCTION public.distributor_secondary_drilldown(p_distributor_id uuid, p_dim text, p_key text, p_from date, p_to date, p_include_cancelled boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_secondary_drilldown(p_distributor_id uuid, p_dim text, p_key text, p_from date, p_to date, p_include_cancelled boolean) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_primary_summary(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
with dist as (select id, name, credit_limit, outstanding_amount from distributors where id = p_distributor_id),
b as (
  select coalesce(p_from, (date_trunc('month', current_date) - interval '11 months')::date) as d_from,
         coalesce(p_to, current_date) as d_to
),
mine as (
  select r.id from retailers r where r.distributor_id = p_distributor_id
  union
  select r.id from retailers r join dist d on lower(btrim(r.parent_name)) = lower(btrim(d.name))
  union
  select m.retailer_id from distributor_retailer_mappings m where m.distributor_id = p_distributor_id
),
-- Primary: what the distributor bought from us.
po as (
  select o.*, coalesce(o.order_date, o.created_at::date) as d
  from primary_orders o
  where (o.distributor_id = p_distributor_id or o.target_distributor_id = p_distributor_id)
    and o.status is distinct from 'cancelled'
),
po_win as (select po.* from po cross join b where po.d between b.d_from and b.d_to),
-- Secondary: what their shops sold on.
so as (
  select coalesce(o.order_date, o.created_at::date) as d, o.total_amount, o.id
  from orders o
  where o.retailer_id in (select id from mine) and o.status is distinct from 'cancelled'
),
so_win as (select so.* from so cross join b where so.d between b.d_from and b.d_to),
-- Stock on hand, folded to a comparable base so pieces are not added to kilos.
inv as (
  select lower(btrim(i.product_name)) as pn,
         max(i.product_name) as display,
         case when lower(btrim(max(i.unit))) in ('kg','kgs','kilogram','kilograms',
                                                 'gram','grams','g','gm','gms') then 'KG'
              when lower(btrim(max(i.unit))) in ('ml','l','litre','litres','liter') then 'L'
              else 'PIECE' end as base,
         sum(case when lower(btrim(i.unit)) in ('gram','grams','g','gm','gms') then i.quantity/1000.0
                  when lower(btrim(i.unit)) in ('ml') then i.quantity/1000.0
                  else i.quantity end) as stock,
         max(i.reorder_level) as reorder_level
  from distributor_inventory i
  where i.distributor_id = p_distributor_id
  group by 1
),
-- Ninety days of sell-through on the same base.
burn as (
  select lower(btrim(oi.product_name)) as pn,
         case when lower(btrim(max(oi.unit))) in ('kg','kgs','kilogram','kilograms',
                                                  'gram','grams','g','gm','gms') then 'KG'
              when lower(btrim(max(oi.unit))) in ('ml','l','litre','litres','liter') then 'L'
              else 'PIECE' end as base,
         sum(case when lower(btrim(oi.unit)) in ('gram','grams','g','gm','gms') then oi.quantity/1000.0
                  when lower(btrim(oi.unit)) in ('ml') then oi.quantity/1000.0
                  else oi.quantity end) as sold90
  from order_items oi
  join orders o on o.id = oi.order_id
  where o.retailer_id in (select id from mine)
    and o.status is distinct from 'cancelled'
    and coalesce(o.order_date, o.created_at::date) >= current_date - 90
  group by 1
),
cover as (
  select inv.pn, inv.display, inv.base, inv.stock, inv.reorder_level,
         coalesce(burn.sold90, 0) as sold90,
         case when burn.base is distinct from inv.base then null
              else coalesce(burn.sold90,0) / 90.0 end as daily,
         case when burn.base is distinct from inv.base or coalesce(burn.sold90,0) = 0 then null
              else inv.stock / (burn.sold90 / 90.0) end as days_cover
  from inv left join burn on burn.pn = inv.pn
)
select jsonb_build_object(
  'range', jsonb_build_object('from', (select d_from from b), 'to', (select d_to from b)),
  'primary', (select jsonb_build_object(
      'orders', count(*), 'value', coalesce(sum(total_amount),0),
      'unpaid_value', coalesce(sum(total_amount) filter (
          where payment_status is distinct from 'paid'),0),
      'last_order', (select max(d) from po),
      'days_since_last', (select current_date - max(d) from po),
      'avg_value', case when count(*) > 0 then round(sum(total_amount)/count(*),2) else 0 end
    ) from po_win),
  'secondary', (select jsonb_build_object(
      'orders', count(*), 'value', coalesce(sum(total_amount),0)) from so_win),
  'credit', (select jsonb_build_object(
      'limit', coalesce((select credit_limit_at_order from po order by d desc limit 1), d.credit_limit, 0),
      'outstanding', coalesce((select outstanding_at_order from po order by d desc limit 1), d.outstanding_amount, 0),
      'available', coalesce((select available_credit_at_order from po order by d desc limit 1),
                            d.credit_limit - d.outstanding_amount, 0)) from dist d),
  -- In against out, month by month. A distributor whose secondary keeps
  -- running while primary has stopped is the one about to order.
  'flow', coalesce((select jsonb_agg(x order by x.m) from (
      select m, sum(pv) primary_value, sum(sv) secondary_value from (
        select to_char(date_trunc('month', d),'YYYY-MM') m, total_amount pv, 0 sv from po_win
        union all
        select to_char(date_trunc('month', d),'YYYY-MM'), 0, total_amount from so_win
      ) u group by m) x), '[]'::jsonb),
  'inventory', (select jsonb_build_object(
      'skus', count(*),
      'below_reorder', count(*) filter (where reorder_level is not null and stock <= reorder_level),
      'critical', count(*) filter (where days_cover is not null and days_cover < 14),
      'soon', count(*) filter (where days_cover is not null and days_cover >= 14 and days_cover < 30),
      'healthy', count(*) filter (where days_cover is not null and days_cover >= 30),
      'no_signal', count(*) filter (where days_cover is null)) from cover),
  'replenishment', coalesce((select jsonb_agg(x order by x.days_cover nulls last) from (
      select display as product, base as unit,
             round(stock::numeric,2) stock, reorder_level,
             round(coalesce(daily,0)::numeric,3) daily_run,
             round(sold90::numeric,2) sold_90d,
             round(days_cover::numeric,1) days_cover,
             case when days_cover is null then 'no_signal'
                  when days_cover < 14 then 'critical'
                  when days_cover < 30 then 'soon'
                  else 'healthy' end as status,
             case when daily is null or daily = 0 then null
                  else greatest(0, round((daily * 45 - stock)::numeric, 0)) end as suggest_qty
      from cover) x), '[]'::jsonb)
);
$function$;
REVOKE ALL ON FUNCTION public.distributor_primary_summary(p_distributor_id uuid, p_from date, p_to date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_primary_summary(p_distributor_id uuid, p_from date, p_to date) TO authenticated;
CREATE OR REPLACE FUNCTION public.distributor_portal_can_manage_branding()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from distributor_users
    where auth_user_id = auth.uid()
      and is_active = true
      and role in ('owner', 'manager')
  );
$function$;
REVOKE ALL ON FUNCTION public.distributor_portal_can_manage_branding() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.distributor_portal_can_manage_branding() TO authenticated;
CREATE OR REPLACE FUNCTION public.guard_distributor_branding_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- Only portal users are constrained here; staff and admin paths have no
  -- distributor_users row and are governed by their own policies.
  if get_distributor_id_for_auth_user() is null then
    return new;
  end if;

  if (new.logo_url is distinct from old.logo_url
      or new.qr_code_url is distinct from old.qr_code_url
      or new.qr_upi is distinct from old.qr_upi
      or new.terms_conditions is distinct from old.terms_conditions)
     and not distributor_portal_can_manage_branding() then
    raise exception
      'Only an owner or manager can change this distributor''s branding'
      using errcode = '42501';
  end if;

  return new;
end $function$;
CREATE OR REPLACE FUNCTION public.price_book_setup_status()
 RETURNS TABLE(measure_key text, done numeric, total numeric, detail text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_active_products int;
begin
  if not public.user_has_permission(auth.uid(), 'admin_price_book', 'can_read') then
    raise exception 'Your profile does not have permission to view price book setup.';
  end if;
  select count(*) into v_active_products from products where is_active;
  return query
  select 'unit_categories_have_base'::text,
         count(*) filter (where has_base)::numeric, count(*)::numeric,
         nullif(string_agg(category, ', ') filter (where not has_base), '')
  from (select um.category, bool_or(coalesce(um.is_base,false)) as has_base
        from uom_master um group by um.category) c
  union all
  select 'units_enabled', (select count(*) from enabled_units)::numeric,
         (select count(*) from uom_master)::numeric, null
  union all
  select 'product_unit_in_master',
         count(*) filter (where exists (select 1 from uom_master um where um.code = p.base_unit))::numeric,
         count(*)::numeric,
         nullif(string_agg(distinct p.base_unit, ', ')
                filter (where not exists (select 1 from uom_master um where um.code = p.base_unit)), '')
  from products p where p.is_active
  union all
  select 'product_unit_category_agrees',
         count(*) filter (where p.base_unit_category is not distinct from
            (select um.category from uom_master um where um.code = p.base_unit))::numeric,
         count(*)::numeric, null from products p where p.is_active
  union all
  select 'product_sales_uom', count(*) filter (where p.default_sales_uom_id is not null)::numeric,
         count(*)::numeric, null from products p where p.is_active
  union all
  select 'product_purchase_uom', count(*) filter (where p.default_purchase_uom_id is not null)::numeric,
         count(*)::numeric, null from products p where p.is_active
  union all
  select 'product_price_basis_uom', count(*) filter (where p.price_basis_uom_id is not null)::numeric,
         count(*)::numeric, null from products p where p.is_active
  union all
  select 'product_net_weight', count(*) filter (where coalesce(p.net_weight_g,0) > 0)::numeric,
         count(*)::numeric, null from products p where p.is_active
  union all
  select 'product_mrp', count(*) filter (where coalesce(p.mrp,0) > 0)::numeric,
         count(*)::numeric, null from products p where p.is_active
  union all
  select 'product_rate', count(*) filter (where coalesce(p.rate,0) > 0)::numeric,
         count(*)::numeric, null from products p where p.is_active
  union all
  select 'variants_mapped_to_tax',
         (select count(distinct product_variant_id) from tax_product_map where coalesce(is_applicable,true))::numeric,
         (select count(*) from product_variants)::numeric, null
  union all
  select 'primary_standard_book_exists',
         least((select count(*) from price_books where is_active and target_type='distributor'
                and coalesce(is_standard,false)),1)::numeric, 1::numeric, null
  union all
  select 'secondary_standard_book_exists',
         least((select count(*) from price_books where is_active and target_type='retailer'
                and coalesce(is_standard,false)),1)::numeric, 1::numeric, null
  union all
  select 'primary_book_coverage',
         coalesce((select max(cnt) from (select count(distinct e.product_id) as cnt
            from price_books pb join price_book_entries e on e.price_book_id=pb.id
            where pb.is_active and pb.target_type='distributor' group by pb.id) x),0)::numeric,
         v_active_products::numeric, null
  union all
  select 'secondary_book_coverage',
         coalesce((select max(cnt) from (select count(distinct e.product_id) as cnt
            from price_books pb join price_book_entries e on e.price_book_id=pb.id
            where pb.is_active and pb.target_type='retailer' group by pb.id) x),0)::numeric,
         v_active_products::numeric, null
  union all
  select 'no_competing_standard_books',
         case when (select count(*) from (
            select pb.target_type, pb.territory_id, pb.retailer_id,
                   case when not exists (select 1 from distributor_types dt
                        where coalesce(dt.code,dt.name) = pb.distributor_category)
                        then null else pb.distributor_category end as eff
            from price_books pb where pb.is_active and coalesce(pb.is_standard,false)
            group by 1,2,3,4 having count(*) > 1) y) = 0 then 1 else 0 end::numeric,
         1::numeric, null
  union all
  select 'book_categories_are_real',
         count(*) filter (where pb.distributor_category is null or exists (
            select 1 from distributor_types dt where coalesce(dt.code,dt.name)=pb.distributor_category))::numeric,
         count(*)::numeric,
         nullif(string_agg(pb.name, ', ') filter (where pb.distributor_category is not null
            and not exists (select 1 from distributor_types dt
                            where coalesce(dt.code,dt.name)=pb.distributor_category)), '')
  from price_books pb where pb.is_active
  union all
  select 'books_not_expired',
         count(*) filter (where pb.effective_to is null or pb.effective_to >= current_date)::numeric,
         count(*)::numeric, null from price_books pb where pb.is_active
  union all
  select 'distributors_have_type', count(*) filter (where d.type_id is not null)::numeric,
         count(*)::numeric,
         nullif(string_agg(d.name, ', ') filter (where d.type_id is null), '')
  from distributors d
  union all
  select 'distributors_have_book',
         count(*) filter (where exists (select 1 from distributor_price_books l
            join price_books pb on pb.id=l.price_book_id
            where l.distributor_id=d.id and l.is_active and pb.is_active))::numeric,
         count(*)::numeric, null from distributors d
  union all
  select 'retailers_have_distributor', count(*) filter (where r.distributor_id is not null)::numeric,
         count(*)::numeric, null from retailers r;
end $function$;
REVOKE ALL ON FUNCTION public.price_book_setup_status() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.price_book_setup_status() TO authenticated;
CREATE OR REPLACE FUNCTION public.price_book_setup_tasks_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  if new.status in ('completed','not_applicable')
     and (old.status is null or old.status not in ('completed','not_applicable')) then
    new.completed_date := coalesce(new.completed_date, current_date);
  elsif new.status not in ('completed','not_applicable') then
    new.completed_date := null;
  end if;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION public.resolve_prices_for_distributor(p_distributor_id uuid)
 RETURNS TABLE(product_id uuid, variant_id uuid, min_quantity numeric, price numeric, currency text, price_book_id uuid, price_book_name text, matched_on text, score integer, uom_id uuid, uom_code text, conversion_to_base numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_base text; v_ccy text; v_terr uuid; v_dcat text;
BEGIN
  SELECT COALESCE(base_currency,'INR') INTO v_base FROM public.companies LIMIT 1;
  v_base := COALESCE(v_base,'INR');
  SELECT COALESCE(d.currency, v_base), d.territory_id, COALESCE(dt.code, dt.name, d.parent_type)
    INTO v_ccy, v_terr, v_dcat
  FROM public.distributors d LEFT JOIN public.distributor_types dt ON dt.id = d.type_id
  WHERE d.id = p_distributor_id;
  v_ccy := COALESCE(v_ccy, v_base);

  IF public.price_book_only_mode() THEN
    RETURN QUERY SELECT q.* FROM public.winning_price_book_for_distributor(p_distributor_id) w
      CROSS JOIN LATERAL public.orderable_price_book_rows(w.id, w.currency, w.matched_on, w.score) q;
    RETURN;
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT pb.id, pb.name,
      EXISTS (SELECT 1 FROM public.distributor_price_books dpb
              WHERE dpb.price_book_id=pb.id AND dpb.distributor_id=p_distributor_id
                AND COALESCE(dpb.is_active,true)) AS assigned,
      pb.distributor_category, pb.territory_id, pb.apply_to_all_territories, pb.is_standard
    FROM public.price_books pb
    WHERE COALESCE(pb.is_active,true)
      AND public.price_book_targets(pb.target_type, 'distributor') AND NOT pb.is_auto_standard
      AND COALESCE(pb.currency, v_base) = v_ccy
      AND (pb.effective_from IS NULL OR pb.effective_from <= CURRENT_DATE)
      AND (pb.effective_to   IS NULL OR pb.effective_to   >= CURRENT_DATE)
  ), scoped AS (
    SELECT c.id, c.name,
      GREATEST(
        CASE WHEN c.assigned THEN 100 ELSE 0 END,
        CASE WHEN c.distributor_category = v_dcat THEN 50 ELSE 0 END,
        CASE WHEN c.territory_id = v_terr THEN 40 ELSE 0 END,
        CASE WHEN COALESCE(c.is_standard,false) THEN 10 ELSE 0 END, 1) AS score,
      CASE
        WHEN c.assigned THEN 'distributor_assignment'
        WHEN c.distributor_category = v_dcat THEN 'distributor_category'
        WHEN c.territory_id = v_terr THEN 'territory'
        WHEN COALESCE(c.is_standard,false) THEN 'currency_standard'
        ELSE 'currency' END AS matched_on
    FROM candidates c
    WHERE c.assigned
       OR ((c.distributor_category IS NULL OR c.distributor_category = v_dcat)
           AND (c.territory_id IS NULL OR c.territory_id = v_terr
                OR COALESCE(c.apply_to_all_territories,false)))
  )
  SELECT DISTINCT ON (e.product_id, e.variant_id, e.uom_id, COALESCE(e.min_quantity,1))
         e.product_id, e.variant_id, COALESCE(e.min_quantity,1)::numeric,
         COALESCE(e.final_price,e.list_price)::numeric, v_ccy,
         s.id, s.name, s.matched_on, s.score,
         e.uom_id,
         COALESCE(um.code, e.uom)::text,
         m.conversion_to_base::numeric
  FROM scoped s
  JOIN public.price_book_entries e ON e.price_book_id = s.id
  LEFT JOIN public.uom_master um ON um.id = e.uom_id
  LEFT JOIN public.product_uom_mapping m
         ON m.product_id = e.product_id AND m.uom_id = e.uom_id
  WHERE COALESCE(e.is_active,true) AND COALESCE(e.final_price,e.list_price) > 0
  ORDER BY e.product_id, e.variant_id, e.uom_id, COALESCE(e.min_quantity,1), s.score DESC;
END;
$function$;
REVOKE ALL ON FUNCTION public.resolve_prices_for_distributor(p_distributor_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_prices_for_distributor(p_distributor_id uuid) TO authenticated;
-- The app calls this with one or two values.
CREATE OR REPLACE FUNCTION public.resolve_prices_for_retailer(p_retailer_id uuid, p_user_id uuid DEFAULT NULL::uuid, p_target_type text DEFAULT 'retailer'::text)
 RETURNS TABLE(product_id uuid, variant_id uuid, min_quantity numeric, price numeric, currency text, price_book_id uuid, price_book_name text, matched_on text, score integer, uom_id uuid, uom_code text, conversion_to_base numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_base text; v_ccy text; v_terr uuid; v_beat text; v_dist uuid;
  v_zone text; v_region text; v_state text; v_district text; v_city text;
  v_rtype text; v_rcat text; v_dcat text;
BEGIN
  SELECT COALESCE(base_currency,'INR') INTO v_base FROM public.companies LIMIT 1;
  v_base := COALESCE(v_base,'INR');
  v_ccy  := COALESCE(public.resolve_retailer_currency(p_retailer_id), v_base);
  SELECT r.territory_id, r.beat_id, r.distributor_id, r.retail_type, r.category,
         r.state, r.district, r.city
    INTO v_terr, v_beat, v_dist, v_rtype, v_rcat, v_state, v_district, v_city
  FROM public.retailers r WHERE r.id = p_retailer_id;
  SELECT t.zone, t.region INTO v_zone, v_region
  FROM public.territories t WHERE t.id = v_terr;
  SELECT COALESCE(dt.code, dt.name, d.parent_type) INTO v_dcat
  FROM public.distributors d LEFT JOIN public.distributor_types dt ON dt.id = d.type_id
  WHERE d.id = v_dist;

  IF public.price_book_only_mode() THEN
    RETURN QUERY SELECT q.* FROM public.winning_price_book_for_retailer(p_retailer_id, p_user_id, NULL, COALESCE(p_target_type,'retailer')) w
      CROSS JOIN LATERAL public.orderable_price_book_rows(w.id, w.currency, w.matched_on, w.score) q;
    RETURN;
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT pb.id, pb.name,
      GREATEST(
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
        WHEN pb.retailer_id       = p_retailer_id THEN 'retailer'
        WHEN pb.user_id           = p_user_id     THEN 'user'
        WHEN pb.beat_id           = v_beat        THEN 'beat'
        WHEN pb.territory_id      = v_terr        THEN 'territory'
        WHEN pb.district          = v_district    THEN 'district'
        WHEN pb.state             = v_state       THEN 'state'
        WHEN pb.region            = v_region      THEN 'region'
        WHEN pb.zone              = v_zone        THEN 'zone'
        WHEN pb.retail_type       = v_rtype       THEN 'retail_type'
        WHEN pb.retailer_category = v_rcat        THEN 'retailer_category'
        WHEN pb.distributor_category = v_dcat     THEN 'distributor_category'
        WHEN COALESCE(pb.is_standard,false)       THEN 'currency_standard'
        ELSE 'currency' END AS matched_on
    FROM public.price_books pb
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
  )
  SELECT DISTINCT ON (e.product_id, e.variant_id, e.uom_id, COALESCE(e.min_quantity,1))
         e.product_id, e.variant_id, COALESCE(e.min_quantity,1)::numeric,
         COALESCE(e.final_price, e.list_price)::numeric, v_ccy,
         c.id, c.name, c.matched_on, c.score,
         e.uom_id,
         COALESCE(um.code, e.uom)::text,
         m.conversion_to_base::numeric
  FROM candidates c
  JOIN public.price_book_entries e ON e.price_book_id = c.id
  LEFT JOIN public.uom_master um ON um.id = e.uom_id
  LEFT JOIN public.product_uom_mapping m
         ON m.product_id = e.product_id AND m.uom_id = e.uom_id
  WHERE COALESCE(e.is_active,true)
    AND COALESCE(e.final_price, e.list_price) > 0
  ORDER BY e.product_id, e.variant_id, e.uom_id, COALESCE(e.min_quantity,1), c.score DESC;
END;
$function$;
REVOKE ALL ON FUNCTION public.resolve_prices_for_retailer(p_retailer_id uuid, p_user_id uuid, p_target_type text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_prices_for_retailer(p_retailer_id uuid, p_user_id uuid, p_target_type text) TO authenticated;
CREATE OR REPLACE FUNCTION public.tg_price_book_entry_audit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_fields text[] := '{}';
  v_old jsonb := '{}'::jsonb;
  v_new jsonb := '{}'::jsonb;
  v_tracked text[] := array['list_price','discount_percent','final_price','mrp',
                            'ptr','pts','distributor_price','min_quantity',
                            'uom_id','uom','is_active'];
  f text;
  ov jsonb; nv jsonb;
begin
  if TG_OP = 'INSERT' then
    insert into public.price_book_entry_audit
      (price_book_id, entry_id, product_id, variant_id, action, changed_fields, new_values, changed_by)
    values (new.price_book_id, new.id, new.product_id, new.variant_id, 'created', v_tracked,
            to_jsonb(new) - 'created_at' - 'updated_at', auth.uid());
    return new;
  end if;

  if TG_OP = 'DELETE' then
    insert into public.price_book_entry_audit
      (price_book_id, entry_id, product_id, variant_id, action, changed_fields, old_values, changed_by)
    values (old.price_book_id, old.id, old.product_id, old.variant_id, 'removed', v_tracked,
            to_jsonb(old) - 'created_at' - 'updated_at', auth.uid());
    return old;
  end if;

  -- UPDATE: record only what moved, or an untouched save would read as a change.
  foreach f in array v_tracked loop
    ov := to_jsonb(old) -> f;
    nv := to_jsonb(new) -> f;
    if ov is distinct from nv then
      v_fields := v_fields || f;
      v_old := v_old || jsonb_build_object(f, ov);
      v_new := v_new || jsonb_build_object(f, nv);
    end if;
  end loop;

  if array_length(v_fields, 1) is null then
    return new;
  end if;

  insert into public.price_book_entry_audit
    (price_book_id, entry_id, product_id, variant_id, action, changed_fields, old_values, new_values, changed_by)
  values (new.price_book_id, new.id, new.product_id, new.variant_id, 'updated', v_fields, v_old, v_new, auth.uid());
  return new;
end $function$;
CREATE OR REPLACE FUNCTION public.scheme_product_ids(p_scheme_id uuid)
 RETURNS TABLE(product_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT DISTINCT x.product_id FROM (
    SELECT s.product_id FROM product_schemes s
     WHERE s.id = p_scheme_id AND s.product_id IS NOT NULL
    UNION
    SELECT unnest(s.target_product_ids) FROM product_schemes s
     WHERE s.id = p_scheme_id AND s.target_product_ids IS NOT NULL
    UNION
    SELECT p.id FROM product_schemes s
      JOIN products p ON p.category_id = s.category_id
     WHERE s.id = p_scheme_id AND s.category_id IS NOT NULL
  ) x WHERE x.product_id IS NOT NULL;
$function$;
CREATE OR REPLACE FUNCTION public.scheme_retailer_fit(p_scheme_id uuid, p_days integer DEFAULT 90)
 RETURNS TABLE(retailer_id uuid, retailer_name text, territory_name text, beat_name text, orders_count bigint, total_kg numeric, best_order_kg numeric, revenue numeric, qualifies boolean, last_order date)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH sch AS (SELECT buy_quantity, condition_quantity FROM product_schemes WHERE id = p_scheme_id),
  prods AS (SELECT product_id FROM public.scheme_product_ids(p_scheme_id)),
  -- The threshold, whichever field the scheme type uses.
  thr AS (SELECT GREATEST(COALESCE((SELECT buy_quantity FROM sch),0),
                          COALESCE((SELECT condition_quantity FROM sch),0))::numeric AS q),
  lines AS (
    SELECT o.id AS order_id, o.retailer_id, o.order_date,
           SUM(CASE WHEN oi.unit = 'KG' THEN oi.quantity
                    WHEN oi.unit = 'GRAM' THEN oi.quantity/1000.0
                    ELSE oi.quantity END)      AS kg,
           SUM(oi.quantity * oi.rate)          AS value
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    JOIN prods ON prods.product_id = oi.product_id
    WHERE o.status NOT IN ('cancelled','draft','replaced')
      AND o.order_date >= CURRENT_DATE - p_days
    GROUP BY o.id, o.retailer_id, o.order_date)
  SELECT r.id, r.name,
         COALESCE(t.name,'—'), COALESCE(b.beat_name,'—'),
         COUNT(*)::bigint,
         ROUND(SUM(l.kg)::numeric, 2),
         ROUND(MAX(l.kg)::numeric, 2),
         ROUND(SUM(l.value)::numeric),
         MAX(l.kg) >= (SELECT q FROM thr) AND (SELECT q FROM thr) > 0,
         MAX(l.order_date)::date
  FROM lines l
  JOIN retailers r ON r.id = l.retailer_id
  LEFT JOIN territories t ON t.id = r.territory_id
  LEFT JOIN beats b ON b.id::text = r.beat_id::text
  GROUP BY r.id, r.name, t.name, b.beat_name
  ORDER BY SUM(l.value) DESC;
$function$;
CREATE OR REPLACE FUNCTION public.scheme_scoreboard(p_days integer DEFAULT 90)
 RETURNS TABLE(scheme_id uuid, scheme_name text, scheme_type text, applies_to text, is_active boolean, start_date date, end_date date, status text, products_covered integer, retailers_reached integer, retailers_qualifying integer, qualify_rate numeric, revenue numeric, threshold numeric, score integer, verdict text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH active_retailers AS (
    SELECT GREATEST(COUNT(*), 1)::numeric AS n
    FROM retailers r WHERE COALESCE(r.status, 'active') = 'active'
  ),
  sp AS (
    SELECT s.id AS sid, x.pid
    FROM product_schemes s
    CROSS JOIN LATERAL (
      SELECT s.product_id AS pid WHERE s.product_id IS NOT NULL
      UNION
      SELECT unnest(s.target_product_ids) WHERE s.target_product_ids IS NOT NULL
      UNION
      SELECT pr.id FROM products pr
       WHERE s.category_id IS NOT NULL AND pr.category_id = s.category_id
    ) x
    WHERE x.pid IS NOT NULL
  ),
  prod_count AS (
    SELECT sid, COUNT(DISTINCT pid)::int AS prods FROM sp GROUP BY sid
  ),
  lines AS (
    SELECT o.id AS order_id, o.retailer_id, oi.product_id,
           SUM(CASE WHEN oi.unit = 'KG'   THEN oi.quantity
                    WHEN oi.unit = 'GRAM' THEN oi.quantity / 1000.0
                    ELSE oi.quantity END)  AS kg,
           SUM(oi.quantity * oi.rate)      AS val
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    WHERE o.status NOT IN ('cancelled','draft','replaced')
      AND o.order_date >= CURRENT_DATE - p_days
    GROUP BY o.id, o.retailer_id, oi.product_id
  ),
  per_order AS (
    SELECT DISTINCT sp.sid, l.order_id, l.retailer_id
    FROM sp JOIN lines l ON l.product_id = sp.pid
  ),
  -- One row per (scheme, order): the scheme's products summed within that
  -- order, so a scheme covering 56 products still counts the order once.
  order_totals AS (
    SELECT po.sid, po.order_id, po.retailer_id,
           SUM(l.kg) AS kg, SUM(l.val) AS val
    FROM per_order po
    JOIN sp ON sp.sid = po.sid
    JOIN lines l ON l.order_id = po.order_id AND l.product_id = sp.pid
    GROUP BY po.sid, po.order_id, po.retailer_id
  ),
  -- A retailer qualifies on their biggest single order, not their total.
  per_ret AS (
    SELECT sid, retailer_id, MAX(kg) AS best_kg, SUM(val) AS revenue
    FROM order_totals GROUP BY sid, retailer_id
  ),
  reach AS (
    SELECT pr.sid,
           COUNT(*)::int AS reached,
           COUNT(*) FILTER (
             WHERE pr.best_kg >= GREATEST(COALESCE(s.buy_quantity,0),
                                          COALESCE(s.condition_quantity,0))
               AND GREATEST(COALESCE(s.buy_quantity,0),
                            COALESCE(s.condition_quantity,0)) > 0)::int AS qualifying,
           SUM(pr.revenue) AS rev
    FROM per_ret pr JOIN product_schemes s ON s.id = pr.sid
    GROUP BY pr.sid
  )
  SELECT
    s.id, s.name, s.scheme_type, COALESCE(s.applies_to,'both'),
    COALESCE(s.is_active,false), s.start_date::date, s.end_date::date, st.status,
    COALESCE(pc.prods, 0),
    COALESCE(r.reached, 0),
    COALESCE(r.qualifying, 0),
    CASE WHEN COALESCE(r.reached,0) > 0
         THEN ROUND(100.0 * r.qualifying / r.reached, 1) ELSE 0 END,
    COALESCE(r.rev, 0),
    GREATEST(COALESCE(s.buy_quantity,0), COALESCE(s.condition_quantity,0)),
    LEAST(100,
        (CASE WHEN COALESCE(pc.prods,0) > 0 THEN 20 ELSE 0 END)
      + (CASE WHEN st.status = 'Live' THEN 15 ELSE 0 END)
      + LEAST(30, (COALESCE(r.reached,0) * 30) / (SELECT n FROM active_retailers))::int
      + CASE WHEN COALESCE(r.reached,0) > 0
             THEN LEAST(35, (r.qualifying * 35) / r.reached) ELSE 0 END
    )::int,
    CASE
      WHEN COALESCE(pc.prods,0) = 0               THEN 'No products — it can never fire'
      WHEN st.status <> 'Live'                    THEN st.status || ' — not running'
      WHEN COALESCE(r.reached,0) = 0              THEN 'Nobody buys these products'
      WHEN COALESCE(r.qualifying,0) = 0           THEN 'Nobody orders enough to qualify'
      WHEN r.qualifying * 2 < r.reached           THEN 'Threshold is out of reach for most'
      ELSE 'Well matched to who is buying' END
  FROM product_schemes s
  LEFT JOIN prod_count pc ON pc.sid = s.id
  LEFT JOIN reach r       ON r.sid  = s.id
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN NOT COALESCE(s.is_active,false)                          THEN 'Inactive'
      WHEN s.end_date IS NOT NULL AND s.end_date < CURRENT_DATE     THEN 'Expired'
      WHEN s.start_date IS NOT NULL AND s.start_date > CURRENT_DATE THEN 'Scheduled'
      ELSE 'Live' END AS status
  ) st
  ORDER BY s.name;
$function$;
CREATE OR REPLACE FUNCTION public.tg_scheme_applications_touch()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN NEW.updated_at := now(); RETURN NEW; END $function$;
CREATE OR REPLACE FUNCTION public.record_scheme_application(p_scheme_id uuid, p_order_level text, p_order_id uuid, p_order_item_id uuid DEFAULT NULL::uuid, p_retailer_id uuid DEFAULT NULL::uuid, p_distributor_id uuid DEFAULT NULL::uuid, p_qualifying_qty numeric DEFAULT NULL::numeric, p_qualifying_unit text DEFAULT NULL::text, p_order_value numeric DEFAULT NULL::numeric, p_benefit_type text DEFAULT 'free_quantity'::text, p_free_quantity numeric DEFAULT 0, p_free_product_id uuid DEFAULT NULL::uuid, p_discount_amount numeric DEFAULT 0, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE v_id uuid; v_name text; v_type text;
BEGIN
  SELECT name, scheme_type INTO v_name, v_type
    FROM product_schemes WHERE id = p_scheme_id;
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'Scheme % does not exist', p_scheme_id;
  END IF;

  INSERT INTO scheme_applications (
    scheme_id, order_level, order_id, order_item_id, retailer_id, distributor_id,
    qualifying_qty, qualifying_unit, order_value, scheme_name, scheme_type,
    benefit_type, free_quantity, free_product_id, discount_amount,
    idempotency_key, created_by)
  VALUES (
    p_scheme_id, p_order_level, p_order_id, p_order_item_id, p_retailer_id, p_distributor_id,
    p_qualifying_qty, p_qualifying_unit, p_order_value, v_name, v_type,
    p_benefit_type, COALESCE(p_free_quantity,0), p_free_product_id, COALESCE(p_discount_amount,0),
    p_idempotency_key, auth.uid())
  ON CONFLICT (order_id, scheme_id,
               COALESCE(order_item_id, '00000000-0000-0000-0000-000000000000'::uuid))
  DO UPDATE SET
    -- A re-send after the order was edited carries the new figures; an
    -- identical replay simply writes the same values back.
    qualifying_qty  = EXCLUDED.qualifying_qty,
    order_value     = EXCLUDED.order_value,
    free_quantity   = EXCLUDED.free_quantity,
    discount_amount = EXCLUDED.discount_amount,
    benefit_type    = EXCLUDED.benefit_type,
    status          = 'applied',
    reversed_at     = NULL,
    reversal_reason = NULL
  RETURNING id INTO v_id;

  RETURN v_id;
END $function$;
CREATE OR REPLACE FUNCTION public.tg_reverse_scheme_applications()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_dead boolean;
BEGIN
  v_dead := LOWER(COALESCE(NEW.status, '')) IN ('cancelled','canceled','replaced','rejected');

  IF v_dead AND LOWER(COALESCE(OLD.status,'')) IS DISTINCT FROM LOWER(COALESCE(NEW.status,'')) THEN
    UPDATE scheme_applications
       SET status = 'reversed', reversed_at = now(),
           reversal_reason = 'order ' || NEW.status
     WHERE order_id = NEW.id AND status = 'applied';
  ELSIF NOT v_dead AND LOWER(COALESCE(OLD.status,'')) IN ('cancelled','canceled','replaced','rejected') THEN
    -- An order brought back to life reinstates what it had earned.
    UPDATE scheme_applications
       SET status = 'applied', reversed_at = NULL, reversal_reason = NULL
     WHERE order_id = NEW.id AND status = 'reversed';
  END IF;

  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.scheme_catalogue_gaps(p_product_ids uuid[])
 RETURNS TABLE(distributor_id uuid, distributor_name text, price_book_name text, products_missing integer, products_total integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH wanted AS (
    SELECT DISTINCT unnest(p_product_ids) AS product_id
  ),
  -- Only books that actually gate the catalogue can hide a product; a book
  -- that merely prices things leaves the whole catalogue orderable.
  gating AS (
    SELECT dpb.distributor_id, pb.id AS book_id, pb.name AS book_name
    FROM distributor_price_books dpb
    JOIN price_books pb ON pb.id = dpb.price_book_id
    WHERE dpb.is_active AND pb.is_active AND pb.restricts_catalogue
  )
  SELECT g.distributor_id,
         d.name,
         g.book_name,
         (SELECT COUNT(*)::int FROM wanted w
           WHERE NOT EXISTS (
             SELECT 1 FROM price_book_entries e
             WHERE e.price_book_id = g.book_id
               AND e.product_id = w.product_id)),
         (SELECT COUNT(*)::int FROM wanted)
  FROM gating g
  JOIN distributors d ON d.id = g.distributor_id
  WHERE d.archived_at IS NULL
    AND EXISTS (
      SELECT 1 FROM wanted w
      WHERE NOT EXISTS (
        SELECT 1 FROM price_book_entries e
        WHERE e.price_book_id = g.book_id
          AND e.product_id = w.product_id))
  ORDER BY d.name;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_gamification_summary(p_distributor_id uuid, p_days integer DEFAULT 90)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with allowed as (
    select (
      exists (
        select 1 from distributor_users du
        where du.auth_user_id = auth.uid()
          and du.distributor_id = p_distributor_id
          and du.is_active is true)
      or has_role(auth.uid(), 'admin'::app_role)
      or is_system_admin(auth.uid())
      or can_view_distributor(p_distributor_id)
    ) as ok
  ),
  team as (
    select s.user_id, s.full_name, s.retailer_count
    from distributor_salesmen(p_distributor_id) s
    where (select ok from allowed)
  ),
  team_ids as (select coalesce(array_agg(user_id), '{}'::uuid[]) as ids from team),
  -- The enabled actions that reach at least one of our salesmen.
  our_actions as (
    select a.id, a.game_id, a.action_name, a.eligibility_mode, a.eligibility_ids,
           a.validity_from, a.validity_to
    from gamification_actions a
    where a.is_enabled is true
      and (
        coalesce(a.eligibility_mode, 'all') = 'all'
        or (a.eligibility_mode = 'users'
            and a.eligibility_ids && (select ids from team_ids))
      )
  ),
  assigned_games as (
    select g.*
    from gamification_games g
    where (select ok from allowed)
      and exists (select 1 from our_actions oa where oa.game_id = g.id)
  ),
  per_person as (
    select t.user_id, t.full_name, t.retailer_count,
           coalesce(sum(gp.points), 0) as earned,
           coalesce(sum(gp.points) filter (where gp.status = 'active'), 0) as available,
           coalesce(sum(gp.points) filter (where gp.status = 'redeemed'), 0) as redeemed,
           count(gp.id) as awards
    from team t
    left join gamification_points gp
      on gp.user_id = t.user_id
     and gp.game_id in (select id from assigned_games)
     and (p_days is null or gp.earned_at >= now() - make_interval(days => p_days))
    group by t.user_id, t.full_name, t.retailer_count
  ),
  per_game as (
    select g.id, g.name, g.description, g.category, g.icon, g.color,
           g.start_date, g.end_date, g.is_active,
           (select count(*) from our_actions oa where oa.game_id = g.id) as actions_count,
           -- How many of OUR salesmen this game can actually pay.
           (select count(*) from team t
             where exists (
               select 1 from our_actions oa
               where oa.game_id = g.id
                 and (coalesce(oa.eligibility_mode,'all') = 'all'
                      or t.user_id = any(oa.eligibility_ids)))) as eligible_people,
           coalesce((
             select sum(gp.points) from gamification_points gp
             where gp.game_id = g.id
               and gp.user_id in (select user_id from team)
               and (p_days is null or gp.earned_at >= now() - make_interval(days => p_days))
           ), 0) as team_points,
           coalesce((
             select count(distinct gp.user_id) from gamification_points gp
             where gp.game_id = g.id
               and gp.user_id in (select user_id from team)
               and (p_days is null or gp.earned_at >= now() - make_interval(days => p_days))
           ), 0) as people_earning
    from assigned_games g
  )
  select case when (select ok from allowed) then jsonb_build_object(
    'days', p_days,
    'salesmen_count', (select count(*) from team),
    'people_earning', (select count(*) from per_person where earned > 0),
    'total_earned',   (select coalesce(sum(earned), 0) from per_person),
    'total_available',(select coalesce(sum(available), 0) from per_person),
    'total_redeemed', (select coalesce(sum(redeemed), 0) from per_person),
    'leaderboard', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', user_id, 'full_name', full_name,
        'retailer_count', retailer_count, 'earned', earned,
        'available', available, 'redeemed', redeemed, 'awards', awards)
        order by earned desc, full_name)
      from per_person), '[]'::jsonb),
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'description', description, 'category', category,
        'icon', icon, 'color', color, 'start_date', start_date, 'end_date', end_date,
        'is_active', is_active, 'team_points', team_points,
        'people_earning', people_earning, 'eligible_people', eligible_people,
        'actions_count', actions_count)
        order by team_points desc, is_active desc, name)
      from per_game), '[]'::jsonb)
  ) else null end;
$function$;
CREATE OR REPLACE FUNCTION public.banner_top_performer(p_days integer DEFAULT 30)
 RETURNS TABLE(name text, points numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(p.full_name, p.username, 'Unknown'), round(sum(gp.points))
  from (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') gp
  join profiles p on p.id = gp.user_id
  where gp.earned_at >= now() - make_interval(days => greatest(coalesce(p_days, 30), 1))
    and p.user_status = 'active'
    and p.is_active is not false
    and auth.uid() is not null
  group by coalesce(p.full_name, p.username, 'Unknown')
  order by sum(gp.points) desc
  limit 1;
$function$;
CREATE OR REPLACE FUNCTION public.banner_target_achievers(p_days integer DEFAULT 45, p_min_percent numeric DEFAULT 100, p_limit integer DEFAULT 5)
 RETURNS TABLE(names text, achiever_count integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select string_agg(x.full_name, ', '), count(*)::integer
  from (
    select distinct coalesce(p.full_name, p.username, 'Unknown') as full_name
    from user_period_targets t
    join profiles p on p.id = t.user_id
    where t.achievement_percent >= coalesce(p_min_percent, 100)
      and t.period_end >= current_date - greatest(coalesce(p_days, 45), 1)
      and p.user_status = 'active'
      and p.is_active is not false
      and auth.uid() is not null
    limit greatest(coalesce(p_limit, 5), 1)
  ) x;
$function$;
CREATE OR REPLACE FUNCTION public.leaderboard_standings(p_period_type text DEFAULT 'monthly'::text, p_limit integer DEFAULT 5, p_scope text DEFAULT 'hierarchy'::text)
 RETURNS TABLE(rank bigint, user_id uuid, full_name text, profile_picture_url text, points numeric, is_me boolean, total_people bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_from timestamptz;
  v_to   timestamptz := now();
  v_tz   text := coalesce((select timezone from gamification_settings limit 1), 'Asia/Kolkata');
  v_today date := (now() at time zone v_tz)::date;
  v_scope text := CASE WHEN lower(coalesce(p_scope,'hierarchy'))
                         IN ('hierarchy','mine','selected')
                       THEN lower(p_scope) ELSE 'hierarchy' END;
BEGIN
  IF auth.uid() IS NULL THEN RETURN; END IF;

  v_from := CASE lower(coalesce(p_period_type, 'monthly'))
    WHEN 'weekly'  THEN (date_trunc('week',  v_today)::date)::timestamptz
    WHEN 'yearly'  THEN (date_trunc('year',  v_today)::date)::timestamptz
    WHEN 'all'     THEN '-infinity'::timestamptz
    ELSE                (date_trunc('month', v_today)::date)::timestamptz
  END;

  RETURN QUERY
  WITH board AS (
    SELECT r.rank, r.user_id, r.full_name, r.profile_picture_url, r.points,
           row_number() over (order by r.points desc, r.full_name) AS pos
    FROM gam_rankings(v_from, v_to, v_scope, NULL) r
  ),
  counted AS (SELECT count(*) AS n FROM board)
  SELECT b.rank, b.user_id, b.full_name, b.profile_picture_url, b.points,
         (b.user_id = auth.uid()) AS is_me,
         (SELECT n FROM counted)
  FROM board b
  WHERE coalesce(p_limit, 0) <= 0
     OR b.pos <= p_limit
     OR b.user_id = auth.uid()
  ORDER BY b.pos;
END;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_business_position(p_distributor_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with allowed as (
    select (
      exists (select 1 from distributor_users du
               where du.auth_user_id = auth.uid()
                 and du.distributor_id = p_distributor_id
                 and du.is_active is true)
      or has_role(auth.uid(), 'admin'::app_role)
      or is_system_admin(auth.uid())
      or can_view_distributor(p_distributor_id)
    ) as ok
  ),
  my_retailers as (
    select r.id from retailers r where r.distributor_id = p_distributor_id
    union
    select m.retailer_id from distributor_retailer_mappings m
     where m.distributor_id = p_distributor_id
  ),
  po as (
    select p.*,
           p.order_date + make_interval(days => case
             when coalesce(p.payment_terms, p.payment_term, '') ilike '%60%' then 60
             when coalesce(p.payment_terms, p.payment_term, '') ilike '%45%' then 45
             when coalesce(p.payment_terms, p.payment_term, '') ilike '%30%' then 30
             when coalesce(p.payment_terms, p.payment_term, '') ilike '%15%' then 15
             when coalesce(p.payment_terms, p.payment_term, '') ilike '%7%'  then 7
             else 0 end) as due_on
    from primary_orders p
    where p.distributor_id = p_distributor_id
      and coalesce(p.status,'') <> 'cancelled'
      and (select ok from allowed)
  ),
  so as (
    select o.*
    from orders o
    where o.retailer_id in (select id from my_retailers)
      and coalesce(o.status,'') not in ('cancelled','replaced')
      and (select ok from allowed)
  )
  select case when (select ok from allowed) then jsonb_build_object(
    'payable', jsonb_build_object(
      'orders',       (select count(*) from po),
      'bought_total', (select coalesce(round(sum(total_amount)),0) from po),
      'paid',         (select coalesce(round(sum(total_amount)
                                 filter (where coalesce(payment_status,'') = 'paid')),0) from po),
      'outstanding',  (select coalesce(round(sum(total_amount)
                                 filter (where coalesce(payment_status,'') <> 'paid')),0) from po),
      'overdue',      (select coalesce(round(sum(total_amount)
                                 filter (where coalesce(payment_status,'') <> 'paid'
                                           and due_on < current_date)),0) from po),
      'next_due_on',  (select min(due_on) from po
                        where coalesce(payment_status,'') <> 'paid' and due_on >= current_date),
      'terms',        (select string_agg(distinct coalesce(payment_terms, payment_term), ', ')
                         from po where coalesce(payment_status,'') <> 'paid')
    ),
    'receivable', jsonb_build_object(
      'orders',      (select count(*) from so),
      'sold_total',  (select coalesce(round(sum(total_amount)),0) from so),
      'settled',     (select coalesce(round(sum(total_amount)
                                filter (where coalesce(payment_status,'') = 'paid')),0) from so),
      'outstanding', (select coalesce(round(sum(total_amount)
                                filter (where coalesce(payment_status,'') in ('pending','partial'))),0) from so),
      'open_orders', (select count(*) filter
                               (where coalesce(payment_status,'') in ('pending','partial')) from so),
      'partial_orders', (select count(*) filter (where coalesce(payment_status,'') = 'partial') from so),
      'age_0_30',    (select coalesce(round(sum(total_amount)
                                filter (where coalesce(payment_status,'') in ('pending','partial')
                                          and order_date >= current_date - 30)),0) from so),
      'age_31_60',   (select coalesce(round(sum(total_amount)
                                filter (where coalesce(payment_status,'') in ('pending','partial')
                                          and order_date < current_date - 30
                                          and order_date >= current_date - 60)),0) from so),
      'age_60_plus', (select coalesce(round(sum(total_amount)
                                filter (where coalesce(payment_status,'') in ('pending','partial')
                                          and order_date < current_date - 60)),0) from so),
      'oldest_open', (select min(order_date) from so
                        where coalesce(payment_status,'') in ('pending','partial'))
    ),
    -- Margin needs a cost. products.standard_cost is set on 0 of 8,687 rows and
    -- inventory unit_cost on none, so it is reported as unavailable rather than
    -- computed from primary-vs-secondary, which on this data would read as if
    -- everything sold were profit.
    'margin', jsonb_build_object(
      'available', false,
      'reason', 'No cost price is recorded against products yet, so gross margin cannot be calculated.'
    ),
    -- Is the chain actually joined up? 3 products bought on primary against 201
    -- sold, so almost everything sold never came through a purchase order.
    'linkage', jsonb_build_object(
      'products_bought', (select count(distinct poi.product_id)
                            from primary_order_items poi
                            join po on po.id = poi.order_id
                           where poi.product_id is not null),
      'products_sold',   (select count(distinct oi.product_id)
                            from order_items oi join so on so.id = oi.order_id
                           where oi.product_id is not null)
    )
  ) else null end;
$function$;
CREATE OR REPLACE FUNCTION public.banner_preview(p_banner_id uuid)
 RETURNS TABLE(id uuid, title text, body text, cta_label text, cta_link text, theme text, dismissible boolean, priority integer, display_mode text, placement text, source_kind text, portals text[], would_show_now boolean, blocked_reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with b as (
    select nb.* from notification_banners nb
    where nb.id = p_banner_id
      -- Only someone who may read banners may preview one.
      and user_has_permission(auth.uid(), 'admin_notification_rules', 'can_read')
  ),
  resolved as (
    select b.*,
      case b.source_kind
        when 'top_performer' then (
          select jsonb_build_object(
            'name', t.name,
            'points', to_char(t.points, 'FM999999990'),
            'count', '1')
          from banner_top_performer(coalesce((b.source_config->>'days')::int, 30)) t)
        when 'new_schemes' then (
          select jsonb_build_object('name', string_agg(s.name, ', '), 'count', count(*)::text)
          from (
            select ps.name
            from product_schemes ps
            where ps.is_active
              and (ps.end_date is null or ps.end_date >= current_date)
              and (ps.start_date is null or ps.start_date <= current_date)
            order by ps.start_date desc nulls last
            limit coalesce((b.source_config->>'limit')::int, 3)
          ) s)
        when 'target_achievers' then (
          select jsonb_build_object('name', a.names, 'count', a.achiever_count::text)
          from banner_target_achievers(
            coalesce((b.source_config->>'days')::int, 45),
            coalesce((b.source_config->>'min_percent')::numeric, 100),
            coalesce((b.source_config->>'limit')::int, 5)) a)
        else null
      end as vars
    from b
  )
  select r.id,
         case when r.source_kind = 'static' then r.title
              else replace(replace(replace(r.title,
                   '{name}',   coalesce(r.vars->>'name', '')),
                   '{points}', coalesce(r.vars->>'points', '')),
                   '{count}',  coalesce(r.vars->>'count', '')) end,
         case when r.source_kind = 'static' then r.body
              else replace(replace(replace(coalesce(r.body, ''),
                   '{name}',   coalesce(r.vars->>'name', '')),
                   '{points}', coalesce(r.vars->>'points', '')),
                   '{count}',  coalesce(r.vars->>'count', '')) end,
         r.cta_label, r.cta_link, r.theme, r.dismissible, r.priority,
         r.display_mode, r.placement, r.source_kind, r.portals,
         -- Whether a reader would see it right now, and if not, why not. This
         -- is the part people get wrong: a live source with nothing to report
         -- hides the banner even though everything on the form looks right.
         (r.is_active
          and (r.starts_at is null or r.starts_at <= now())
          and (r.ends_at is null or r.ends_at > now())
          and (r.source_kind = 'static'
               or (coalesce((r.vars->>'count')::int, 0) > 0
                   and coalesce(r.vars->>'name', '') <> ''))) as would_show_now,
         case
           when not r.is_active then 'It is switched off.'
           when r.starts_at is not null and r.starts_at > now()
             then 'It has not started yet.'
           when r.ends_at is not null and r.ends_at <= now()
             then 'Its end date has passed.'
           when r.source_kind <> 'static'
            and (coalesce((r.vars->>'count')::int, 0) = 0
                 or coalesce(r.vars->>'name', '') = '')
             then 'Its live source has nothing to report right now, so it stays hidden.'
           else null
         end as blocked_reason
  from resolved r;
$function$;
CREATE OR REPLACE FUNCTION public.performance_banner_standings(p_banner_id uuid)
 RETURNS TABLE(rank integer, user_id uuid, full_name text, profile_picture_url text, value numeric, is_me boolean, total_people integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  b public.performance_banners%rowtype;
begin
  select * into b from public.performance_banners where id = p_banner_id;
  if not found or auth.uid() is null then return; end if;

  -- Either the board is aimed at this reader, or it was already delivered to
  -- them and they are reopening it from history, or they administer banners.
  if not (user_has_permission(auth.uid(), 'admin_notification_rules', 'can_read')
          or performance_banner_was_delivered_to_me(p_banner_id)
          or (b.is_active
              and b.starts_at <= now()
              and (b.ends_at is null or b.ends_at > now())
              and (b.audience_type = 'all'
                   or (b.audience_type = 'user' and auth.uid() = any(b.audience_ids))
                   or (b.audience_type = 'role' and exists (
                         select 1 from user_profiles up
                         where up.user_id = auth.uid()
                           and up.profile_id = any(b.audience_ids))))))
  then return; end if;

  return query
  select r.rank, r.user_id, r.full_name, r.profile_picture_url, r.value,
         r.user_id = auth.uid(), r.total_people
  from public.performance_rank(b.metric, b.period, b.scope, b.scope_ids,
                               b.exclude_user_ids, b.exclude_profile_ids) r;
end;
$function$;
CREATE OR REPLACE FUNCTION public.performance_rank(p_metric text, p_period text)
 RETURNS TABLE(rank integer, user_id uuid, full_name text, profile_picture_url text, value numeric, total_people integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from timestamptz;
  v_to   timestamptz := now();
begin
  case p_period
    when 'this_week'    then v_from := date_trunc('week', now());
    when 'last_week'    then v_from := date_trunc('week', now()) - interval '1 week';
                             v_to   := date_trunc('week', now());
    when 'this_month'   then v_from := date_trunc('month', now());
    when 'last_month'   then v_from := date_trunc('month', now()) - interval '1 month';
                             v_to   := date_trunc('month', now());
    when 'last_30_days' then v_from := now() - interval '30 days';
    else                     v_from := date_trunc('month', now());
  end case;

  return query
  with totals as (
    select t.uid, t.amount
    from (
      select case p_metric
               when 'gamification_points'  then 1
               when 'target_achievement'   then 2
               when 'new_retailers'        then 3
               when 'orders_placed'        then 4
               when 'collection_value'     then 6
               else 5
             end as which
    ) m,
    lateral (
      select gp.user_id as uid, sum(gp.points)::numeric as amount
        from (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') gp
       where m.which = 1 and gp.earned_at >= v_from and gp.earned_at < v_to
       group by gp.user_id
      union all
      select upt.user_id, max(upt.achievement_percent)::numeric
        from user_period_targets upt
       where m.which = 2 and upt.achievement_percent is not null
         and upt.period_end >= v_from and upt.period_start < v_to
       group by upt.user_id
      union all
      select r.created_by, count(*)::numeric
        from retailers r
       where m.which = 3 and r.created_by is not null
         and r.created_at >= v_from and r.created_at < v_to
       group by r.created_by
      union all
      select o.user_id, count(*)::numeric
        from orders o
       where m.which = 4 and o.user_id is not null
         and o.created_at >= v_from and o.created_at < v_to
       group by o.user_id
      union all
      select o.user_id, coalesce(sum(o.total_amount), 0)::numeric
        from orders o
       where m.which = 5 and o.user_id is not null
         and o.created_at >= v_from and o.created_at < v_to
       group by o.user_id
      union all
      select rpc.collected_by_user_id, coalesce(sum(rpc.amount), 0)::numeric
        from retailer_payment_collections rpc
       where m.which = 6 and rpc.collected_by_user_id is not null
         and rpc.collected_at >= v_from and rpc.collected_at < v_to
       group by rpc.collected_by_user_id
    ) t
  ),
  roster as (
    select p.id, coalesce(p.full_name, p.username, 'Unknown') as nm, p.profile_picture_url
    from profiles p
    where p.user_status = 'active' and p.is_active is not false
  ),
  scored as (
    select r.id, r.nm, r.profile_picture_url, coalesce(t.amount, 0) as amount
    from roster r
    left join totals t on t.uid = r.id
  )
  select rank() over (order by s.amount desc)::integer,
         s.id, s.nm, s.profile_picture_url, s.amount,
         count(*) over ()::integer
  from scored s
  order by s.amount desc, s.nm;
end;
$function$;
REVOKE ALL ON FUNCTION public.performance_rank(p_metric text, p_period text) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.banner_audience_matches(p_audience_type text, p_audience_ids uuid[], p_portal text, p_retailer_id uuid DEFAULT NULL::uuid, p_beat_code text DEFAULT NULL::text, p_territory_id uuid DEFAULT NULL::uuid, p_distributor_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case coalesce(p_audience_type, 'all')

    when 'all' then true

    when 'user' then auth.uid() = any(p_audience_ids)

    when 'role' then exists (
      select 1 from user_profiles up
      where up.user_id = auth.uid() and up.profile_id = any(p_audience_ids))

    when 'territory' then case p_portal
      -- A rep covers the territories of the beats they run.
      when 'field_sales_app' then exists (
        select 1 from beats b
        where (b.user_id = auth.uid() or b.owner_id = auth.uid())
          and b.territory_id = any(p_audience_ids))
      when 'distributor_portal' then exists (
        select 1 from distributors d
        where d.id = get_distributor_id_for_auth_user()
          and d.territory_id = any(p_audience_ids))
      else p_territory_id = any(p_audience_ids)
    end

    when 'beat' then case p_portal
      when 'field_sales_app' then exists (
        select 1 from beats b
        where (b.user_id = auth.uid() or b.owner_id = auth.uid())
          and b.id = any(p_audience_ids))
      -- A retailer carries a beat CODE, not the beat's id: retailers.beat_id is
      -- text and joins beats.beat_id, never beats.id.
      else exists (
        select 1 from beats b
        where b.id = any(p_audience_ids) and b.beat_id = p_beat_code)
    end

    when 'distributor' then case p_portal
      when 'distributor_portal' then get_distributor_id_for_auth_user() = any(p_audience_ids)
      when 'field_sales_app' then exists (
        select 1 from beats b
        where (b.user_id = auth.uid() or b.owner_id = auth.uid())
          and b.distributor_id = any(p_audience_ids))
      else p_distributor_id = any(p_audience_ids)
    end

    -- Only the customer portal knows who the retailer is.
    when 'retailer' then p_retailer_id = any(p_audience_ids)

    else false
  end;
$function$;
CREATE OR REPLACE FUNCTION public.performance_banner_feed(p_portal text DEFAULT 'field_sales_app'::text, p_retailer_id uuid DEFAULT NULL::uuid, p_beat_code text DEFAULT NULL::text, p_territory_id uuid DEFAULT NULL::uuid, p_distributor_id uuid DEFAULT NULL::uuid)
 RETURNS SETOF performance_banners
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select b.* from public.performance_banners b
  where b.is_active
    and b.starts_at <= now()
    and (b.ends_at is null or b.ends_at > now())
    and banner_in_schedule(b.recurrence, b.days_of_week, b.days_of_month,
                           b.time_from, b.time_to, b.timezone,
                           b.daily_times, b.slot_minutes)
    and coalesce(p_portal, 'field_sales_app') = any(b.portals)
    and banner_audience_matches(b.audience_type, b.audience_ids,
          coalesce(p_portal, 'field_sales_app'),
          p_retailer_id, p_beat_code, p_territory_id, p_distributor_id)
    and not exists (
      select 1 from performance_banner_dismissals d
      where d.banner_id = b.id
        and d.user_id = auth.uid()
        -- Closed at any point today in the banner's own day.
        and (d.dismissed_at at time zone coalesce(nullif(b.timezone,''), 'Asia/Kolkata'))::date
            = (now() at time zone coalesce(nullif(b.timezone,''), 'Asia/Kolkata'))::date
    )
  order by b.priority desc, b.created_at desc;
$function$;
CREATE OR REPLACE FUNCTION public.banner_in_schedule(p_recurrence text, p_days_of_week smallint[], p_days_of_month smallint[], p_time_from time without time zone, p_time_to time without time zone, p_timezone text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  with local as (
    -- Everything is judged on the reader's business clock, not the server's.
    select (now() at time zone coalesce(nullif(p_timezone, ''), 'Asia/Kolkata')) as ts
  ),
  parts as (
    select ts::time as t,
           extract(isodow from ts)::smallint as dow,   -- 1 = Monday, 7 = Sunday
           extract(day from ts)::smallint     as dom
    from local
  )
  select
    -- Right day?
    case coalesce(p_recurrence, 'always')
      when 'weekly'  then (select dow = any(p_days_of_week) from parts)
      when 'monthly' then (select dom = any(p_days_of_month) from parts)
      else true
    end
    and
    -- Right time? Null either side means all day.
    case
      when p_time_from is null and p_time_to is null then true
      when p_time_from is null then (select t < p_time_to from parts)
      when p_time_to is null then (select t >= p_time_from from parts)
      -- A window that ends before it starts runs through midnight, so it is
      -- two ranges rather than an empty one.
      when p_time_from <= p_time_to
        then (select t >= p_time_from and t < p_time_to from parts)
      else (select t >= p_time_from or t < p_time_to from parts)
    end;
$function$;
CREATE OR REPLACE FUNCTION public.banner_current_slot_start(p_daily_times time without time zone[], p_slot_minutes integer, p_timezone text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
  with z as (select coalesce(nullif(p_timezone, ''), 'Asia/Kolkata') as tz),
  nowl as (select (now() at time zone (select tz from z)) as ts),
  slots as (
    -- Today's slots, plus yesterday's, so an appearance that began before
    -- midnight and is still running is not lost at the date change.
    select (date_trunc('day', (select ts from nowl)) + t)                      as started
    from unnest(coalesce(p_daily_times, '{}'::time[])) t
    union all
    select (date_trunc('day', (select ts from nowl)) - interval '1 day' + t)
    from unnest(coalesce(p_daily_times, '{}'::time[])) t
  )
  select max(s.started) at time zone (select tz from z)
  from slots s, nowl n
  where s.started <= n.ts
    and n.ts < s.started + make_interval(mins => greatest(coalesce(p_slot_minutes, 90), 1));
$function$;
CREATE OR REPLACE FUNCTION public.banner_in_schedule(p_recurrence text, p_days_of_week smallint[], p_days_of_month smallint[], p_time_from time without time zone, p_time_to time without time zone, p_timezone text, p_daily_times time without time zone[] DEFAULT '{}'::time without time zone[], p_slot_minutes integer DEFAULT 90)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  with local as (
    -- Everything is judged on the reader's business clock, not the server's.
    select (now() at time zone coalesce(nullif(p_timezone, ''), 'Asia/Kolkata')) as ts
  ),
  parts as (
    select ts::time as t,
           extract(isodow from ts)::smallint as dow,   -- 1 = Monday, 7 = Sunday
           extract(day from ts)::smallint     as dom
    from local
  )
  select
    -- Right day?
    case coalesce(p_recurrence, 'always')
      when 'weekly'  then (select dow = any(p_days_of_week) from parts)
      when 'monthly' then (select dom = any(p_days_of_month) from parts)
      else true
    end
    and
    case
      -- Chosen moments win over a window when both are set.
      when coalesce(array_length(p_daily_times, 1), 0) > 0
        then banner_current_slot_start(p_daily_times, p_slot_minutes, p_timezone) is not null
      when p_time_from is null and p_time_to is null then true
      when p_time_from is null then (select t < p_time_to from parts)
      when p_time_to is null then (select t >= p_time_from from parts)
      -- A window that ends before it starts runs through midnight, so it is
      -- two ranges rather than an empty one.
      when p_time_from <= p_time_to
        then (select t >= p_time_from and t < p_time_to from parts)
      else (select t >= p_time_from or t < p_time_to from parts)
    end;
$function$;
CREATE OR REPLACE FUNCTION public.banner_suggest_times(p_count integer DEFAULT 2, p_days integer DEFAULT 60, p_timezone text DEFAULT 'Asia/Kolkata'::text)
 RETURNS TABLE(at_time time without time zone, orders_in_hour bigint, why text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with want as (
    select greatest(least(coalesce(p_count, 2), 6), 1) as n
  ),
  activity as (
    -- Only the hours a rep is plausibly working; 3am is quiet but useless.
    select extract(hour from (o.created_at at time zone coalesce(nullif(p_timezone,''),'Asia/Kolkata')))::int as hr,
           count(*) as orders
    from orders o
    where o.created_at >= now() - make_interval(days => greatest(coalesce(p_days, 60), 1))
    group by 1
    having extract(hour from (o.created_at at time zone coalesce(nullif(p_timezone,''),'Asia/Kolkata')))::int between 7 and 21
  ),
  busiest as (select max(orders) as peak from activity),
  ranked as (
    select a.hr, a.orders,
           row_number() over (order by a.orders asc, a.hr asc) as quietest
    from activity a
  ),
  -- Keep them apart: without this, three suggestions can all land in the same
  -- dead stretch of the evening and say nothing useful.
  spread as (
    select r.hr, r.orders,
           row_number() over (order by r.quietest) as pick
    from ranked r
    where not exists (
      select 1 from ranked r2
      where r2.quietest < r.quietest and abs(r2.hr - r.hr) < 3
    )
  )
  select make_time(s.hr, 0, 0),
         s.orders,
         case
           when s.hr <= 10 then 'Before the round starts'
           when s.hr >= 18 then 'Coming back from the market'
           else 'A quieter stretch of the day'
         end
  from spread s, want w, busiest b
  where s.pick <= w.n
    -- Never suggest an hour that is actually busy.
    and s.orders <= coalesce(b.peak, 0) * 0.6
  order by s.hr;
$function$;
CREATE OR REPLACE FUNCTION public.banner_feed(p_portal text DEFAULT 'field_sales_app'::text, p_retailer_id uuid DEFAULT NULL::uuid, p_beat_code text DEFAULT NULL::text, p_territory_id uuid DEFAULT NULL::uuid, p_distributor_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, title text, body text, cta_label text, cta_link text, theme text, dismissible boolean, priority integer, display_mode text, placement text, source_kind text, show_logo boolean, show_date boolean, starts_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with base as (
    select b.*,
           banner_current_slot_start(b.daily_times, b.slot_minutes, b.timezone) as slot_start
    from notification_banners b
    where b.is_active
      and (b.starts_at is null or b.starts_at <= now())
      and (b.ends_at is null or b.ends_at > now())
      and banner_in_schedule(b.recurrence, b.days_of_week, b.days_of_month,
                             b.time_from, b.time_to, b.timezone,
                             b.daily_times, b.slot_minutes)
      and coalesce(p_portal, 'field_sales_app') = any(b.portals)
      and banner_audience_matches(b.audience_type, b.audience_ids,
            coalesce(p_portal, 'field_sales_app'),
            p_retailer_id, p_beat_code, p_territory_id, p_distributor_id)
  ),
  undismissed as (
    select b.* from base b
    where not exists (
      select 1 from notification_banner_dismissals d
      where d.banner_id = b.id
        and d.user_id = auth.uid()
        and (b.slot_start is null or d.dismissed_at >= b.slot_start)
    )
  ),
  resolved as (
    select b.*,
      case b.source_kind
        when 'top_performer' then (
          select jsonb_build_object(
            'name', t.name,
            'points', to_char(t.points, 'FM999999990'),
            'count', '1')
          from banner_top_performer(coalesce((b.source_config->>'days')::int, 30)) t)
        when 'new_schemes' then (
          select jsonb_build_object('name', string_agg(s.name, ', '), 'count', count(*)::text)
          from (
            select ps.name
            from product_schemes ps
            where ps.is_active
              and (ps.end_date is null or ps.end_date >= current_date)
              and (ps.start_date is null or ps.start_date <= current_date)
            order by ps.start_date desc nulls last
            limit coalesce((b.source_config->>'limit')::int, 3)
          ) s)
        when 'target_achievers' then (
          select jsonb_build_object('name', a.names, 'count', a.achiever_count::text)
          from banner_target_achievers(
            coalesce((b.source_config->>'days')::int, 45),
            coalesce((b.source_config->>'min_percent')::numeric, 100),
            coalesce((b.source_config->>'limit')::int, 5)) a)
        else null
      end as vars
    from undismissed b
  )
  select r.id,
         case when r.source_kind = 'static' then r.title
              else replace(replace(replace(r.title,
                   '{name}',   coalesce(r.vars->>'name', '')),
                   '{points}', coalesce(r.vars->>'points', '')),
                   '{count}',  coalesce(r.vars->>'count', '')) end,
         case when r.source_kind = 'static' then r.body
              else replace(replace(replace(coalesce(r.body, ''),
                   '{name}',   coalesce(r.vars->>'name', '')),
                   '{points}', coalesce(r.vars->>'points', '')),
                   '{count}',  coalesce(r.vars->>'count', '')) end,
         r.cta_label, r.cta_link, r.theme, r.dismissible, r.priority,
         r.display_mode, r.placement, r.source_kind,
         r.show_logo, r.show_date, r.starts_at
  from resolved r
  -- A dynamic banner with nothing to say does not appear.
  where r.source_kind = 'static'
     or (coalesce((r.vars->>'count')::int, 0) > 0
         and coalesce(r.vars->>'name', '') <> '')
  order by r.priority desc, r.created_at desc;
$function$;
CREATE OR REPLACE FUNCTION public.performance_rank(p_metric text, p_period text, p_scope text DEFAULT 'everyone'::text, p_scope_ids uuid[] DEFAULT '{}'::uuid[], p_exclude_users uuid[] DEFAULT '{}'::uuid[], p_exclude_profiles uuid[] DEFAULT '{}'::uuid[])
 RETURNS TABLE(rank integer, user_id uuid, full_name text, profile_picture_url text, value numeric, total_people integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from timestamptz;
  v_to   timestamptz := now();
begin
  case p_period
    when 'this_week'    then v_from := date_trunc('week', now());
    when 'last_week'    then v_from := date_trunc('week', now()) - interval '1 week';
                             v_to   := date_trunc('week', now());
    when 'this_month'   then v_from := date_trunc('month', now());
    when 'last_month'   then v_from := date_trunc('month', now()) - interval '1 month';
                             v_to   := date_trunc('month', now());
    when 'last_30_days' then v_from := now() - interval '30 days';
    else                     v_from := date_trunc('month', now());
  end case;

  return query
  with totals as (
    select t.uid, t.amount
    from (
      select case p_metric
               when 'gamification_points'  then 1
               when 'target_achievement'   then 2
               when 'new_retailers'        then 3
               when 'orders_placed'        then 4
               when 'collection_value'     then 6
               else 5
             end as which
    ) m,
    lateral (
      select gp.user_id as uid, sum(gp.points)::numeric as amount
        from (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') gp
       where m.which = 1 and gp.earned_at >= v_from and gp.earned_at < v_to
       group by gp.user_id
      union all
      select upt.user_id, max(upt.achievement_percent)::numeric
        from user_period_targets upt
       where m.which = 2 and upt.achievement_percent is not null
         and upt.period_end >= v_from and upt.period_start < v_to
       group by upt.user_id
      union all
      select r.created_by, count(*)::numeric
        from retailers r
       where m.which = 3 and r.created_by is not null
         and r.created_at >= v_from and r.created_at < v_to
       group by r.created_by
      union all
      select o.user_id, count(*)::numeric
        from orders o
       where m.which = 4 and o.user_id is not null
         and o.created_at >= v_from and o.created_at < v_to
       group by o.user_id
      union all
      select o.user_id, coalesce(sum(o.total_amount), 0)::numeric
        from orders o
       where m.which = 5 and o.user_id is not null
         and o.created_at >= v_from and o.created_at < v_to
       group by o.user_id
      union all
      select rpc.collected_by_user_id, coalesce(sum(rpc.amount), 0)::numeric
        from retailer_payment_collections rpc
       where m.which = 6 and rpc.collected_by_user_id is not null
         and rpc.collected_at >= v_from and rpc.collected_at < v_to
       group by rpc.collected_by_user_id
    ) t
  ),
  roster as (
    select p.id, coalesce(p.full_name, p.username, 'Unknown') as nm, p.profile_picture_url
    from profiles p
    where p.user_status = 'active' and p.is_active is not false
      -- Left off by name.
      and not (p.id = any(coalesce(p_exclude_users, '{}')))
      -- Left off by profile: the usual way to keep non-selling roles off.
      and not exists (
        select 1 from user_profiles up
        where up.user_id = p.id
          and up.profile_id = any(coalesce(p_exclude_profiles, '{}'))
      )
      and (
        coalesce(p_scope, 'everyone') = 'everyone'
        or (p_scope = 'territory' and (
              exists (select 1 from beats b
                       where (b.user_id = p.id or b.owner_id = p.id)
                         and b.territory_id = any(p_scope_ids))
              or exists (select 1 from retailers r
                          where (r.user_id = p.id or r.owner_id = p.id)
                            and r.territory_id = any(p_scope_ids))))
        -- Either the beat names the distributor, or the shops they own do.
        or (p_scope = 'distributor' and (
              exists (select 1 from beats b
                       where (b.user_id = p.id or b.owner_id = p.id)
                         and b.distributor_id = any(p_scope_ids))
              or exists (select 1 from retailers r
                          where (r.user_id = p.id or r.owner_id = p.id)
                            and r.distributor_id = any(p_scope_ids))))
      )
  ),
  scored as (
    select r.id, r.nm, r.profile_picture_url, coalesce(t.amount, 0) as amount
    from roster r
    left join totals t on t.uid = r.id
  )
  select rank() over (order by s.amount desc)::integer,
         s.id, s.nm, s.profile_picture_url, s.amount,
         count(*) over ()::integer
  from scored s
  order by s.amount desc, s.nm;
end;
$function$;
REVOKE ALL ON FUNCTION public.performance_rank(p_metric text, p_period text, p_scope text, p_scope_ids uuid[], p_exclude_users uuid[], p_exclude_profiles uuid[]) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.performance_banner_preview(p_metric text, p_period text, p_scope text DEFAULT 'everyone'::text, p_scope_ids uuid[] DEFAULT '{}'::uuid[], p_exclude_users uuid[] DEFAULT '{}'::uuid[], p_exclude_profiles uuid[] DEFAULT '{}'::uuid[])
 RETURNS TABLE(rank integer, user_id uuid, full_name text, profile_picture_url text, value numeric, is_me boolean, total_people integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- Only someone who may build banners may look at a board that does not
  -- exist yet; otherwise this is a way to read everyone's figures.
  if not user_has_permission(auth.uid(), 'admin_notification_rules', 'can_read')
  then return; end if;

  return query
  select r.rank, r.user_id, r.full_name, r.profile_picture_url, r.value,
         r.user_id = auth.uid(), r.total_people
  from public.performance_rank(p_metric, p_period, p_scope, p_scope_ids,
                               p_exclude_users, p_exclude_profiles) r;
end;
$function$;
CREATE OR REPLACE FUNCTION public.agentic_marketing_set_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  new.updated_at := now();
  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.banner_dismissal_history(p_banner_id uuid)
 RETURNS TABLE(user_id uuid, full_name text, profile_picture_url text, dismissed_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select d.user_id,
         coalesce(p.full_name, p.username, 'Unknown'),
         p.profile_picture_url,
         d.dismissed_at
  from notification_banner_dismissals d
  left join profiles p on p.id = d.user_id
  where d.banner_id = p_banner_id
    and user_has_permission(auth.uid(), 'admin_notification_rules', 'can_read')
  order by d.dismissed_at desc
  limit 200;
$function$;
CREATE OR REPLACE FUNCTION public.performance_banner_dismiss(p_banner_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  b public.performance_banners%rowtype;
begin
  if auth.uid() is null then return; end if;
  select * into b from public.performance_banners where id = p_banner_id;
  if not found then return; end if;

  insert into public.performance_banner_dismissals (banner_id, user_id, dismissed_at)
  values (p_banner_id, auth.uid(), now())
  on conflict (banner_id, user_id) do update set dismissed_at = now();

  -- One row per person per board per day: closing it twice in a day should
  -- not litter their history with copies of the same board.
  if not exists (
    select 1 from notifications n
    where n.user_id = auth.uid()
      and n.type = 'spotlight'
      and n.related_id = p_banner_id
      and n.created_at >= date_trunc('day', now() at time zone coalesce(nullif(b.timezone,''), 'Asia/Kolkata'))
                          at time zone coalesce(nullif(b.timezone,''), 'Asia/Kolkata')
  ) then
    insert into public.notifications (user_id, title, message, type, related_table, related_id, metadata)
    values (
      auth.uid(),
      b.title,
      coalesce(b.subtitle, 'Tap to open the board again.'),
      'spotlight',
      'performance_banners',
      b.id,
      jsonb_build_object('banner_id', b.id, 'reopenable', true)
    );
  end if;
end;
$function$;
CREATE OR REPLACE FUNCTION public.performance_banner_was_delivered_to_me(p_banner_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.notifications n
    where n.user_id = auth.uid()
      and n.type = 'spotlight'
      and n.related_id = p_banner_id
      and n.deleted_at is null
  );
$function$;
CREATE OR REPLACE FUNCTION public.performance_banner_replay(p_banner_id uuid)
 RETURNS SETOF performance_banners
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select b.* from public.performance_banners b
  where b.id = p_banner_id
    and auth.uid() is not null
    and (public.performance_banner_was_delivered_to_me(p_banner_id)
         or user_has_permission(auth.uid(), 'admin_notification_rules', 'can_read'));
$function$;
CREATE OR REPLACE FUNCTION public.claim_competency_run(p_month date, p_lease_seconds integer, p_source text, p_force boolean DEFAULT false)
 RETURNS SETOF competency_calculation_runs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  INSERT INTO public.competency_calculation_runs AS r (month_year, status, trigger_source, locked_until)
  VALUES (p_month, 'running', p_source, now() + make_interval(secs => p_lease_seconds))
  ON CONFLICT (month_year) DO UPDATE
    SET status = 'running',
        trigger_source = EXCLUDED.trigger_source,
        locked_until = EXCLUDED.locked_until,
        processed_user_ids = CASE WHEN p_force THEN '{}'::uuid[] ELSE r.processed_user_ids END,
        failed_users = CASE WHEN p_force THEN '[]'::jsonb ELSE r.failed_users END,
        started_at = CASE WHEN p_force THEN now() ELSE r.started_at END,
        finished_at = NULL
    WHERE (r.locked_until IS NULL OR r.locked_until < now())
      AND (p_force OR r.status <> 'completed')
  RETURNING r.*;
END;
$function$;
REVOKE ALL ON FUNCTION public.claim_competency_run(p_month date, p_lease_seconds integer, p_source text, p_force boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_competency_run(p_month date, p_lease_seconds integer, p_source text, p_force boolean) TO service_role;
CREATE OR REPLACE FUNCTION public.gam_managers()
 RETURNS TABLE(manager_id uuid, full_name text, team_size integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select m.id, m.full_name, t.n::integer
    from public.gam_active_people() m
    cross join lateral (select count(*) n from public.gam_team(m.id)) t
   where t.n > 0
$function$;
CREATE OR REPLACE FUNCTION public.gam_ref(VARIADIC p_parts text[])
 RETURNS uuid
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$ select md5(array_to_string(p_parts, '|'))::uuid $function$;
CREATE OR REPLACE FUNCTION public.gam_team(p_manager uuid, p_deep boolean DEFAULT false)
 RETURNS TABLE(user_id uuid, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select s.uid, max(s.nm)
    from (
      select e.user_id uid, coalesce(nullif(btrim(p.full_name), ''), 'Unnamed') nm
        from public.employees e
        join public.profiles p on p.id = e.user_id
       where not p_deep
         and e.manager_id = p_manager
         and e.user_id <> p_manager
      union all
      select g.subordinate_user_id, g.full_name
        from public.get_all_subordinates(p_manager) g
       where p_deep and g.level > 0
    ) s
   where public.gam_is_active_user(s.uid)
   group by s.uid
$function$;
CREATE OR REPLACE FUNCTION public.gam_eval_team_ptv(p_day date DEFAULT (((now() AT TIME ZONE 'Asia/Kolkata'::text))::date - 1), p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS TABLE(mgr text, rep text, made integer, prod integer, pct numeric, paid boolean, note text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  m record; t record; c record; r record;
  v_made integer; v_prod integer; v_pct numeric;
begin
  for m in select * from public.gam_managers() loop
    for t in select * from public.gam_team(m.manager_id) loop
      select count(*) filter (where v.status in ('productive','unproductive')),
             count(*) filter (where v.status = 'productive')
        into v_made, v_prod
        from public.visits v
       where v.user_id = t.user_id and v.planned_date = p_day;

      if coalesce(v_made, 0) = 0 then continue; end if;
      v_pct := round(v_prod::numeric / v_made * 100, 2);

      select e.awarded, e.reason into r
        from public.gam_award_event(
               m.manager_id,
               'team_ptv',
               'team_ptv_day',
               public.gam_ref('team_ptv', m.manager_id::text, t.user_id::text, p_day::text),
               null,
               jsonb_build_object(
                 'visits_made',    v_made,
                 'productive',     v_prod,
                 'productive_pct', v_pct,
                 'member_id',      t.user_id,
                 'member_name',    t.full_name,
                 'day',            p_day),
               p_dry_run) e
       limit 1;

      mgr := m.full_name; rep := t.full_name;
      made := v_made; prod := v_prod; pct := v_pct;
      paid := coalesce(r.awarded, false);
      note := coalesce(r.reason, 'no_matching_action');
      return next;
    end loop;
  end loop;
end;
$function$;
CREATE OR REPLACE FUNCTION public.gam_eval_team_target(p_period_start date DEFAULT (date_trunc('month'::text, (now() AT TIME ZONE 'Asia/Kolkata'::text)))::date, p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS TABLE(mgr text, rep text, tgt numeric, act numeric, pct numeric, team_pct numeric, paid boolean, note text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  m record; t record; r record;
  v_team integer; v_met integer; v_team_pct numeric;
  v_tgt numeric; v_act numeric; v_pct numeric;
begin
  for m in select * from public.gam_managers() loop
    select count(*) into v_team from public.gam_team(m.manager_id);
    if coalesce(v_team, 0) = 0 then continue; end if;

    select count(*) into v_met
      from public.gam_team(m.manager_id) gt
      join public.user_period_targets u on u.user_id = gt.user_id
       and u.period_start = p_period_start
      left join public.target_kpi_definitions k on k.id = u.kpi_id
     where coalesce(u.target_value, 0) > 0
       and coalesce(k.kpi_key, 'quantity') = 'quantity'
       and coalesce(u.actual_value, 0) / u.target_value * 100 >= 100;

    v_team_pct := round(coalesce(v_met, 0)::numeric / v_team * 100, 2);

    for t in select * from public.gam_team(m.manager_id) loop
      select u.target_value, u.actual_value into v_tgt, v_act
        from public.user_period_targets u
        left join public.target_kpi_definitions k on k.id = u.kpi_id
       where u.user_id = t.user_id
         and u.period_start = p_period_start
         and coalesce(k.kpi_key, 'quantity') = 'quantity'
       order by u.target_value desc nulls last
       limit 1;

      mgr := m.full_name; rep := t.full_name;
      tgt := v_tgt; act := v_act; team_pct := v_team_pct;

      if coalesce(v_tgt, 0) <= 0 then
        pct := null; paid := false; note := 'no_target_set';
        return next; continue;
      end if;

      v_pct := round(coalesce(v_act, 0) / v_tgt * 100, 2);
      pct := v_pct;

      select e.awarded, e.reason into r
        from public.gam_award_event(
               m.manager_id,
               'team_target',
               'team_target_month',
               public.gam_ref('team_target', m.manager_id::text, t.user_id::text,
                              to_char(p_period_start, 'YYYY-MM')),
               null,
               jsonb_build_object(
                 'achievement_pct', v_pct,
                 'team_met_pct',    v_team_pct,
                 'target_value',    v_tgt,
                 'actual_value',    coalesce(v_act, 0),
                 'team_size',       v_team,
                 'team_met',        coalesce(v_met, 0),
                 'member_id',       t.user_id,
                 'member_name',     t.full_name,
                 'period',          to_char(p_period_start, 'YYYY-MM')),
               p_dry_run) e
       limit 1;

      paid := coalesce(r.awarded, false);
      note := coalesce(r.reason, 'no_matching_action');
      return next;
    end loop;
  end loop;
end;
$function$;
CREATE OR REPLACE FUNCTION public.gam_eval_team_beat_growth(p_period_start date DEFAULT (date_trunc('month'::text, (now() AT TIME ZONE 'Asia/Kolkata'::text)))::date, p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS TABLE(mgr text, beat text, owner text, this_rev numeric, prev_rev numeric, growth numeric, rtl integer, size_ok boolean, paid boolean, note text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  m record; b record; r record;
  v_end date; v_prev date;
  v_min_rev numeric; v_min_rtl integer;
  v_growth numeric; v_size boolean;
begin
  v_end  := (p_period_start + interval '1 month')::date;
  v_prev := (p_period_start - interval '1 month')::date;

  select coalesce((a.metadata->>'min_beat_revenue')::numeric, 5000),
         coalesce((a.metadata->>'min_beat_retailers')::integer, 25)
    into v_min_rev, v_min_rtl
    from public.gamification_actions a
   where a.id = public.gam_ref('action','team_beat_growth');

  for m in select * from public.gam_managers() loop
    for b in
      select bt.id, bt.beat_id, bt.beat_name, gt.full_name owner_name,
             (select count(*) from public.retailers rt where rt.beat_id = bt.beat_id) n_rtl,
             coalesce((select sum(o.total_amount) from public.orders o
                        join public.retailers rt on rt.id = o.retailer_id
                       where rt.beat_id = bt.beat_id
                         and o.order_date >= p_period_start and o.order_date < v_end
                         and coalesce(o.status,'') not in ('cancelled','replaced')), 0) rev_now,
             coalesce((select sum(o.total_amount) from public.orders o
                        join public.retailers rt on rt.id = o.retailer_id
                       where rt.beat_id = bt.beat_id
                         and o.order_date >= v_prev and o.order_date < p_period_start
                         and coalesce(o.status,'') not in ('cancelled','replaced')), 0) rev_prev
        from public.beats bt
        join public.gam_team(m.manager_id) gt on gt.user_id = bt.owner_id
       where coalesce(bt.is_active, true)
    loop
      if b.rev_now = 0 and b.rev_prev = 0 then continue; end if;

      v_growth := case when b.rev_prev > 0
                       then round((b.rev_now - b.rev_prev) / b.rev_prev * 100, 2)
                       else null end;
      v_size := (b.rev_now >= v_min_rev) or (b.n_rtl >= v_min_rtl);

      select e.awarded, e.reason into r
        from public.gam_award_event(
               m.manager_id,
               'team_beat_growth',
               'beat_growth_month',
               public.gam_ref('team_beat_growth', m.manager_id::text, b.id::text,
                              to_char(p_period_start, 'YYYY-MM')),
               null,
               jsonb_build_object(
                 'growth_pct',    v_growth,
                 'beat_revenue',  b.rev_now,
                 'prev_revenue',  b.rev_prev,
                 'beat_retailers', b.n_rtl,
                 'min_size_met',  v_size,
                 'beat_id',       b.id,
                 'beat_name',     coalesce(b.beat_name, b.beat_id),
                 'owner_name',    b.owner_name,
                 'period',        to_char(p_period_start, 'YYYY-MM')),
               p_dry_run) e
       limit 1;

      mgr := m.full_name; beat := coalesce(b.beat_name, b.beat_id); owner := b.owner_name;
      this_rev := b.rev_now; prev_rev := b.rev_prev; growth := v_growth;
      rtl := b.n_rtl; size_ok := v_size;
      paid := coalesce(r.awarded, false);
      note := coalesce(r.reason, 'no_matching_action');
      return next;
    end loop;
  end loop;
end;
$function$;
CREATE OR REPLACE FUNCTION public.gam_eval_team_points(p_period_start date DEFAULT (date_trunc('month'::text, (now() AT TIME ZONE 'Asia/Kolkata'::text)))::date, p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS TABLE(mgr text, rep text, earned numeric, target numeric, team_pct numeric, paid boolean, note text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  m record; t record; r record;
  v_end date; v_team integer; v_met integer; v_team_pct numeric;
  v_earned numeric; v_target numeric; v_ok boolean;
begin
  v_end := (p_period_start + interval '1 month')::date;

  for m in select * from public.gam_managers() loop
    select count(*) into v_team from public.gam_team(m.manager_id);
    if coalesce(v_team, 0) = 0 then continue; end if;

    select count(*) into v_met
      from public.gam_team(m.manager_id) gt
      join public.gam_points_targets pt on pt.user_id = gt.user_id
       and pt.period_key = to_char(p_period_start, 'YYYY-MM')
     where coalesce((select sum(gp.points) from (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') gp
                      where gp.user_id = gt.user_id
                        and gp.earned_at >= p_period_start
                        and gp.earned_at < v_end), 0) >= pt.target_points;

    v_team_pct := round(coalesce(v_met, 0)::numeric / v_team * 100, 2);

    for t in select * from public.gam_team(m.manager_id) loop
      select pt.target_points into v_target
        from public.gam_points_targets pt
       where pt.user_id = t.user_id
         and pt.period_key = to_char(p_period_start, 'YYYY-MM');

      select coalesce(sum(gp.points), 0) into v_earned
        from (select * from public.gamification_points where coalesce(status, 'active') <> 'reversed') gp
       where gp.user_id = t.user_id
         and gp.earned_at >= p_period_start
         and gp.earned_at < v_end;

      mgr := m.full_name; rep := t.full_name;
      earned := v_earned; target := v_target; team_pct := v_team_pct;

      if coalesce(v_target, 0) <= 0 then
        paid := false; note := 'no_points_target_set';
        return next; continue;
      end if;

      v_ok := v_earned >= v_target;

      select e.awarded, e.reason into r
        from public.gam_award_event(
               m.manager_id,
               'team_points',
               'team_points_month',
               public.gam_ref('team_points', m.manager_id::text, t.user_id::text,
                              to_char(p_period_start, 'YYYY-MM')),
               null,
               jsonb_build_object(
                 'points_earned',     v_earned,
                 'points_target',     v_target,
                 'points_target_met', v_ok,
                 'team_met_pct',      v_team_pct,
                 'team_size',         v_team,
                 'team_met',          coalesce(v_met, 0),
                 'member_id',         t.user_id,
                 'member_name',       t.full_name,
                 'period',            to_char(p_period_start, 'YYYY-MM')),
               p_dry_run) e
       limit 1;

      paid := coalesce(r.awarded, false);
      note := coalesce(r.reason, 'no_matching_action');
      return next;
    end loop;
  end loop;
end;
$function$;
CREATE OR REPLACE FUNCTION public.gam_eval_team_monthly(p_period_start date DEFAULT (date_trunc('month'::text, (now() AT TIME ZONE 'Asia/Kolkata'::text)))::date, p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS TABLE(game text, rows_seen integer, awarded integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  game := 'team_target';
  select count(*)::integer, count(*) filter (where t.paid)::integer
    into rows_seen, awarded from public.gam_eval_team_target(p_period_start, p_dry_run) t;
  return next;

  game := 'team_joint_sales';
  select count(*)::integer, count(*) filter (where j.paid)::integer
    into rows_seen, awarded from public.gam_eval_team_joint_sales(p_period_start, p_dry_run) j;
  return next;

  game := 'team_beat_growth';
  select count(*)::integer, count(*) filter (where b.paid)::integer
    into rows_seen, awarded from public.gam_eval_team_beat_growth(p_period_start, p_dry_run) b;
  return next;

  game := 'team_points';
  select count(*)::integer, count(*) filter (where p.paid)::integer
    into rows_seen, awarded from public.gam_eval_team_points(p_period_start, p_dry_run) p;
  return next;
end;
$function$;
CREATE OR REPLACE FUNCTION public.tg_gam_reverse_points_on_order_cancel()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_n integer;
BEGIN
  IF COALESCE(NEW.status,'') NOT IN ('cancelled','replaced') THEN RETURN NEW; END IF;
  IF COALESCE(OLD.status,'') = COALESCE(NEW.status,'') THEN RETURN NEW; END IF;

  BEGIN
    UPDATE public.gamification_points gp
       SET status = 'reversed',
           metadata = COALESCE(gp.metadata,'{}'::jsonb) || jsonb_build_object(
             'reversal', jsonb_build_object(
               'at', now(),
               'by', 'tg_gam_reverse_points_on_order_cancel',
               'reason', 'order ' || NEW.status || ' after the points were paid',
               'order_id', NEW.id))
     WHERE gp.reference_type = 'order_milestone'
       AND gp.reference_id = NEW.id
       AND gp.status = 'active';
    GET DIAGNOSTICS v_n = ROW_COUNT;

    IF v_n > 0 THEN
      RAISE NOTICE '[gam] reversed % milestone award(s) for % order %', v_n, NEW.status, NEW.id;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[gam] could not reverse points for order %: %', NEW.id, SQLERRM;
  END;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gam_check_reversed_exclusions()
 RETURNS TABLE(fn text, reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.oid::regprocedure::text,
         'reads gamification_points but does not exclude status = ''reversed'''
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and p.prosrc ~* '(from|join)\s+(public\.)?gamification_points\s+\w'
     -- The (^|[^a-z_]) guard stops `user_status = ''active''` -- an active-ROSTER
     -- filter -- from being mistaken for a points-status filter.
     and position('<> ''reversed''' in p.prosrc) = 0
     and p.prosrc !~* '(^|[^a-z_])status\s*=\s*''active'''
     and p.prosrc !~* 'coalesce\s*\([^)]*(^|[^a-z_])status[^)]*\)\s*=\s*''active'''
     and p.prosrc !~* '(^|[^a-z_])status\s+IN\s*\(\s*''active'''
     and p.proname not in (
       'gam_admin_award_records', 'gamification_program_has_history',
       'gam_award_event', 'gam_award_order_milestones', 'gam_available_to_redeem',
       'gam_mark_redemption_paid', 'cancel_order_atomic',
       'gam_check_reversed_exclusions')
   order by 1;
$function$;
REVOKE ALL ON FUNCTION public.gam_check_reversed_exclusions() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gam_check_reversed_exclusions() TO authenticated;
CREATE OR REPLACE FUNCTION public.gam_eval_team_joint_sales(p_period_start date DEFAULT (date_trunc('month'::text, (now() AT TIME ZONE 'Asia/Kolkata'::text)))::date, p_dry_run boolean DEFAULT NULL::boolean)
 RETURNS TABLE(mgr text, rep text, joint_visits integer, joint_calls integer, retailers integer, productive integer, productive_pct numeric, feedback_ok boolean, followup_total integer, followup_done integer, followup_pct numeric, new_retailers integer, reps_covered integer, covered_pct numeric, paid boolean, note text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  m record; t record; r record;
  v_end date; v_team integer; v_covered integer; v_cov_pct numeric;
  v_days integer; v_calls integer; v_rtl integer; v_rows integer; v_full integer;
  v_prod integer; v_prod_pct numeric;
  v_fu_total integer; v_fu_done integer; v_fu_pct numeric;
  v_new integer; v_ok boolean;
begin
  v_end := (p_period_start + interval '1 month')::date;

  for m in select * from public.gam_managers() loop
    select count(*) into v_team from public.gam_team(m.manager_id);
    if coalesce(v_team, 0) = 0 then continue; end if;

    -- Minimum eligibility is a manager-level fact: how many DIFFERENT reps were
    -- covered this month. Every per-rep award is gated on it via conditions_json.
    select count(*) into v_covered
      from public.gam_team(m.manager_id) gt
     where exists (
       select 1 from public.joint_sales_feedback f
        where f.manager_id = m.manager_id
          and f.fse_user_id = gt.user_id
          and f.feedback_date >= p_period_start
          and f.feedback_date < v_end);

    v_cov_pct := round(coalesce(v_covered, 0)::numeric / v_team * 100, 2);

    for t in select * from public.gam_team(m.manager_id) loop
      select
          count(distinct f.feedback_date),
          count(distinct (f.retailer_id::text || '@' || f.feedback_date::text)),
          count(distinct f.retailer_id),
          count(*),
          count(*) filter (
            where nullif(btrim(coalesce(f.conversation_highlights, '')), '') is not null
              and nullif(btrim(coalesce(f.action_items, '')), '') is not null),
          -- Productive = the call produced business: an order from this rep for that
          -- retailer that day, an order increase recorded on the feedback, or a visit
          -- row already marked productive. No visit_id is populated on this table, so
          -- the visits match is on (rep, retailer, day).
          count(distinct (f.retailer_id::text || '@' || f.feedback_date::text)) filter (
            where coalesce(f.order_increase_amount, 0) > 0
               or exists (select 1 from public.orders o
                           where o.user_id = f.fse_user_id
                             and o.retailer_id = f.retailer_id
                             and o.order_date::date = f.feedback_date
                             and coalesce(o.status, '') not in ('cancelled', 'replaced'))
               or exists (select 1 from public.visits v
                           where v.user_id = f.fse_user_id
                             and v.retailer_id = f.retailer_id
                             and v.planned_date = f.feedback_date
                             and v.status = 'productive')),
          -- Follow-up completion. A row that raised action items counts as open until
          -- it is marked done; 'dropped' leaves the denominator.
          count(*) filter (
            where nullif(btrim(coalesce(f.action_items, '')), '') is not null
              and coalesce(f.action_items_status, 'open') <> 'dropped'),
          count(*) filter (
            where nullif(btrim(coalesce(f.action_items, '')), '') is not null
              and f.action_items_status = 'done'),
          -- New retailers onboarded through joint effort: created inside the period
          -- and covered on a joint visit with this manager.
          count(distinct f.retailer_id) filter (
            where exists (select 1 from public.retailers rt
                           where rt.id = f.retailer_id
                             and rt.created_at >= p_period_start::timestamptz
                             and rt.created_at <  v_end::timestamptz))
        into v_days, v_calls, v_rtl, v_rows, v_full, v_prod, v_fu_total, v_fu_done, v_new
        from public.joint_sales_feedback f
       where f.manager_id = m.manager_id
         and f.fse_user_id = t.user_id
         and f.feedback_date >= p_period_start
         and f.feedback_date < v_end;

      if coalesce(v_rows, 0) = 0 then continue; end if;

      v_ok       := v_rows > 0 and v_full = v_rows;
      v_prod_pct := case when coalesce(v_calls, 0) > 0
                         then round(coalesce(v_prod, 0)::numeric / v_calls * 100, 2) else 0 end;
      -- No action items raised is not a failed follow-up, so it reads as 100%.
      v_fu_pct   := case when coalesce(v_fu_total, 0) > 0
                         then round(coalesce(v_fu_done, 0)::numeric / v_fu_total * 100, 2) else 100 end;

      select e.awarded, e.reason into r
        from public.gam_award_event(
               m.manager_id,
               'team_joint_sales',
               'joint_sales_month',
               public.gam_ref('team_joint_sales', m.manager_id::text, t.user_id::text,
                              to_char(p_period_start, 'YYYY-MM')),
               null,
               jsonb_build_object(
                 'joint_visits',            v_days,
                 'joint_calls',             coalesce(v_calls, 0),
                 'unique_retailers',        v_rtl,
                 'productive_joint_visits', coalesce(v_prod, 0),
                 'productive_pct',          v_prod_pct,
                 'feedback_complete',       v_ok,
                 'feedback_rows',           v_rows,
                 'followup_total',          coalesce(v_fu_total, 0),
                 'followup_done',           coalesce(v_fu_done, 0),
                 'followup_completion_pct', v_fu_pct,
                 'new_retailers',           coalesce(v_new, 0),
                 'reps_covered',            coalesce(v_covered, 0),
                 'team_covered_pct',        v_cov_pct,
                 'team_size',               v_team,
                 'team_covered',            coalesce(v_covered, 0),
                 'member_id',               t.user_id,
                 'member_name',             t.full_name,
                 'period',                  to_char(p_period_start, 'YYYY-MM')),
               p_dry_run) e
       limit 1;

      mgr := m.full_name; rep := t.full_name;
      joint_visits := v_days; joint_calls := coalesce(v_calls, 0); retailers := v_rtl;
      productive := coalesce(v_prod, 0); productive_pct := v_prod_pct;
      feedback_ok := v_ok;
      followup_total := coalesce(v_fu_total, 0); followup_done := coalesce(v_fu_done, 0);
      followup_pct := v_fu_pct;
      new_retailers := coalesce(v_new, 0);
      reps_covered := coalesce(v_covered, 0); covered_pct := v_cov_pct;
      paid := coalesce(r.awarded, false);
      note := coalesce(r.reason, 'no_matching_action');
      return next;
    end loop;
  end loop;
end;
$function$;
CREATE OR REPLACE FUNCTION public.user_has_distributor_access(_user uuid, _distributor uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when _user is null or _distributor is null then false
    when public.is_system_admin(_user) then true
    else exists (
      select 1 from public.user_distributors ud
       where ud.user_id = _user
         and ud.distributor_id = _distributor
         and coalesce(ud.is_active, true))
  end
$function$;
CREATE OR REPLACE FUNCTION public.create_primary_order_on_behalf(p_distributor_id uuid, p_visit_id uuid, p_items jsonb, p_notes text DEFAULT NULL::text, p_expected_delivery_date date DEFAULT NULL::date, p_payment_term text DEFAULT NULL::text, p_payment_mode text DEFAULT NULL::text, p_advance_amount numeric DEFAULT 0, p_credit_snapshot jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_visit record; v_cfg record;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_parent uuid; v_order_id uuid; v_order_number text; v_actor text;
  v_subtotal numeric := 0; v_discount numeric := 0; v_tax numeric := 0; v_total numeric := 0;
  v_count integer := 0;
  it jsonb;
  v_qty numeric; v_price numeric; v_disc_pct numeric; v_gst_pct numeric;
  v_gross numeric; v_disc numeric; v_taxable numeric; v_line_tax numeric;
  v_term text; v_advance numeric; v_min_advance numeric;
  v_limit numeric := 0; v_outstanding numeric := 0; v_new_outstanding numeric;
  v_over_limit boolean := false;
begin
  if v_uid is null then
    raise exception 'You must be signed in to place an order.';
  end if;

  if not coalesce((select oc.primary_on_behalf_enabled from operations_config oc order by oc.id limit 1), false) then
    raise exception 'Placing primary orders on behalf of a distributor is switched off for your company.';
  end if;

  if not public.user_has_permission(v_uid, 'action_primary_order_on_behalf', 'can_create') then
    raise exception 'Your profile does not have permission to place a primary order on behalf of a distributor.';
  end if;

  if not public.user_has_distributor_access(v_uid, p_distributor_id) then
    raise exception 'This distributor is not assigned to you.';
  end if;

  -- Must be standing in front of him: an open, checked-in distributor visit of yours,
  -- for this distributor, today.
  select * into v_visit
    from public.visits v
   where v.id = p_visit_id
     and v.user_id = v_uid
     and coalesce(v.visit_type, '') = 'distributor'
     and v.distributor_id = p_distributor_id;

  if not found then
    raise exception 'No distributor visit of yours was found for this distributor. Schedule the visit first.';
  end if;
  if v_visit.planned_date <> v_today then
    raise exception 'That visit is dated %, not today. Primary sales can only be entered on the day of the visit.', v_visit.planned_date;
  end if;
  if v_visit.check_in_time is null then
    raise exception 'Check in to the visit before entering primary sales.';
  end if;
  if v_visit.check_out_time is not null then
    raise exception 'That visit is already checked out. Primary sales must be entered before you leave.';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one product to the order.';
  end if;

  -- Totals computed here, from the item rows, so figures cannot be posted from the client.
  for it in select * from jsonb_array_elements(p_items) loop
    v_qty      := coalesce((it->>'quantity')::numeric, 0);
    v_price    := coalesce((it->>'unit_price')::numeric, 0);
    v_disc_pct := coalesce((it->>'discount_percent')::numeric, 0);
    v_gst_pct  := coalesce((it->>'gst_percent')::numeric, (it->>'tax_percent')::numeric, 0);

    if v_qty <= 0 then
      raise exception 'Every line needs a quantity above zero (% has %).',
        coalesce(it->>'product_name', 'a product'), v_qty;
    end if;
    if v_price < 0 then
      raise exception 'A negative price is not allowed on %.', coalesce(it->>'product_name', 'a product');
    end if;

    v_gross    := v_qty * v_price;
    v_disc     := v_gross * v_disc_pct / 100;
    v_taxable  := v_gross - v_disc;
    v_line_tax := v_taxable * v_gst_pct / 100;

    v_subtotal := v_subtotal + v_gross;
    v_discount := v_discount + v_disc;
    v_tax      := v_tax + v_line_tax;
    v_total    := v_total + round(v_taxable + v_line_tax, 2);
    v_count    := v_count + 1;
  end loop;

  -- The portal enforces its credit and advance rules in the browser only, so an
  -- on-behalf order would otherwise bypass them entirely. Same rules, server side.
  select * into v_cfg from public.distributor_payment_config
   where distributor_id = p_distributor_id limit 1;

  v_term    := coalesce(nullif(p_payment_term, ''), v_cfg.default_payment_term, 'net_30');
  v_advance := coalesce(p_advance_amount, 0);

  if v_advance > v_total then
    raise exception 'The advance (%) cannot be more than the order total (%).', v_advance, round(v_total, 2);
  end if;

  if coalesce(v_cfg.require_advance_payment, false) and coalesce(v_cfg.advance_payment_pct, 0) > 0 then
    v_min_advance := round(v_total * v_cfg.advance_payment_pct / 100);
    if v_advance < v_min_advance then
      raise exception 'This distributor needs an advance of at least % (% percent of the order). You entered %.',
        v_min_advance, v_cfg.advance_payment_pct, v_advance;
    end if;
  end if;

  if v_term <> 'immediate' then
    v_limit := coalesce(v_cfg.credit_limit, 0);
    if v_limit > 0 then
      begin
        select s.outstanding into v_outstanding
          from public.get_distributor_financial_snapshot(p_distributor_id) s limit 1;
      exception when others then
        v_outstanding := null;
      end;
      if v_outstanding is null then
        select coalesce(sum(po.total_amount), 0) into v_outstanding
          from public.primary_orders po
         where po.distributor_id = p_distributor_id
           and po.status not in ('cancelled', 'delivered');
      end if;

      v_new_outstanding := v_outstanding + greatest(0, v_total - v_advance);
      v_over_limit := v_new_outstanding > v_limit;

      if v_over_limit and not coalesce(v_cfg.allow_orders_beyond_limit, false) then
        raise exception 'Credit limit exceeded. Limit %, outstanding % and this order (net of advance) takes it to %.',
          v_limit, round(v_outstanding, 2), round(v_new_outstanding, 2);
      end if;
    end if;
  end if;

  select d.parent_id into v_parent from public.distributors d where d.id = p_distributor_id;
  select coalesce(nullif(btrim(pr.full_name), ''), 'Coordinator') into v_actor
    from public.profiles pr where pr.id = v_uid;

  v_order_number := 'PO-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYYMMDD')
                    || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 4));

  insert into public.primary_orders (
    order_number, distributor_id, source_distributor_id, target_distributor_id,
    created_by_user_id, order_date, expected_delivery_date, status,
    subtotal, discount_amount, tax_amount, total_amount,
    payment_term, payment_mode, advance_amount, credit_snapshot, notes,
    placed_on_behalf_by, on_behalf_visit_id, entry_source, review_status)
  values (
    v_order_number, p_distributor_id, p_distributor_id, v_parent,
    v_uid, v_today, p_expected_delivery_date, 'submitted',
    round(v_subtotal, 2), round(v_discount, 2), round(v_tax, 2), round(v_total, 2),
    v_term, p_payment_mode, v_advance,
    coalesce(p_credit_snapshot, jsonb_build_object(
      'credit_limit', v_limit, 'outstanding', round(coalesce(v_outstanding, 0), 2),
      'available_credit', greatest(0, v_limit - coalesce(v_outstanding, 0)),
      'over_limit', v_over_limit, 'captured_at', now())),
    p_notes, v_uid, p_visit_id, 'on_behalf', 'pending')
  returning id into v_order_id;

  insert into public.primary_order_items (
    order_id, product_id, variant_id, product_name, variant_name, sku,
    quantity, unit, unit_price, discount_percent, tax_percent, line_total,
    uom_id, uom_code, price_book_id, price_matched_on)
  select
    v_order_id,
    (e->>'product_id')::uuid,
    nullif(e->>'variant_id', '')::uuid,
    coalesce(e->>'product_name', 'Product'),
    nullif(e->>'variant_name', ''),
    nullif(e->>'sku', ''),
    coalesce((e->>'quantity')::numeric, 0),
    coalesce(nullif(e->>'unit', ''), 'pieces'),
    coalesce((e->>'unit_price')::numeric, 0),
    coalesce((e->>'discount_percent')::numeric, 0),
    coalesce((e->>'gst_percent')::numeric, (e->>'tax_percent')::numeric, 0),
    round(
      (coalesce((e->>'quantity')::numeric,0) * coalesce((e->>'unit_price')::numeric,0))
      * (1 - coalesce((e->>'discount_percent')::numeric,0)/100)
      * (1 + coalesce((e->>'gst_percent')::numeric, (e->>'tax_percent')::numeric, 0)/100), 2),
    nullif(e->>'uom_id', '')::uuid,
    nullif(e->>'uom_code', ''),
    nullif(e->>'price_book_id', '')::uuid,
    nullif(e->>'price_matched_on', '')
  from jsonb_array_elements(p_items) e;

  insert into public.primary_order_review_log
    (order_id, event, actor_user_id, actor_side, actor_name,
     from_review_status, to_review_status, order_status, note)
  values
    (v_order_id, 'created_on_behalf', v_uid, 'coordinator', v_actor,
     null, 'pending', 'submitted',
     'Entered on a distributor visit' ||
     case when v_over_limit then ' (over the credit limit, allowed by this distributor''s payment settings)' else '' end);

  return jsonb_build_object(
    'order_id',      v_order_id,
    'order_number',  v_order_number,
    'status',        'submitted',
    'review_status', 'pending',
    'item_count',    v_count,
    'total_amount',  round(v_total, 2),
    'over_limit',    v_over_limit,
    'visit_id',      p_visit_id);
end;
$function$;
REVOKE ALL ON FUNCTION public.create_primary_order_on_behalf(p_distributor_id uuid, p_visit_id uuid, p_items jsonb, p_notes text, p_expected_delivery_date date, p_payment_term text, p_payment_mode text, p_advance_amount numeric, p_credit_snapshot jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_primary_order_on_behalf(p_distributor_id uuid, p_visit_id uuid, p_items jsonb, p_notes text, p_expected_delivery_date date, p_payment_term text, p_payment_mode text, p_advance_amount numeric, p_credit_snapshot jsonb) TO authenticated;
CREATE OR REPLACE FUNCTION public.review_primary_order_on_behalf(p_order_id uuid, p_action text, p_note text DEFAULT NULL::text, p_requested_changes jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_dist uuid := get_distributor_id_for_auth_user();
  v_order record; v_side text; v_to text; v_actor text;
begin
  if p_action not in ('reviewed','disputed','modification_requested','reopened') then
    raise exception 'Unknown review action: %', p_action;
  end if;

  select * into v_order from public.primary_orders where id = p_order_id;
  if not found then
    raise exception 'That order no longer exists.';
  end if;
  if coalesce(v_order.entry_source, 'portal') <> 'on_behalf' then
    raise exception 'Only an order placed on your behalf can be reviewed this way.';
  end if;

  if v_dist is not null and v_dist = v_order.source_distributor_id then
    v_side := 'distributor';
  elsif v_dist is null and (
          public.user_has_permission(v_uid, 'module_primary_orders', 'can_view_all')
          or v_order.placed_on_behalf_by = v_uid
          or public.is_system_admin(v_uid)) then
    v_side := 'coordinator';
  else
    raise exception 'Your profile does not have permission to review this order.';
  end if;

  if p_action in ('disputed','modification_requested') and v_side <> 'distributor' then
    raise exception 'Only the distributor can dispute an order or request a change to it.';
  end if;

  if p_action in ('disputed','modification_requested')
     and nullif(btrim(coalesce(p_note, '')), '') is null then
    raise exception 'Say what is wrong with the order, so the coordinator can act on it.';
  end if;

  v_to := case p_action
            when 'reviewed' then 'reviewed'
            when 'reopened' then 'pending'
            else 'disputed' end;

  select coalesce(nullif(btrim(pr.full_name), ''), 'User') into v_actor
    from public.profiles pr where pr.id = v_uid;

  -- Deliberately does NOT touch status. A review is not dispatch approval, and the
  -- normal submitted-order workflow carries on regardless.
  update public.primary_orders
     set review_status = v_to,
         reviewed_by   = v_uid,
         reviewed_at   = now(),
         review_note   = coalesce(nullif(btrim(coalesce(p_note, '')), ''), review_note),
         updated_at    = now()
   where id = p_order_id;

  insert into public.primary_order_review_log
    (order_id, event, actor_user_id, actor_side, actor_name,
     from_review_status, to_review_status, order_status, note, requested_changes)
  values
    (p_order_id, p_action, v_uid, v_side, coalesce(v_actor, 'User'),
     v_order.review_status, v_to, v_order.status,
     nullif(btrim(coalesce(p_note, '')), ''), p_requested_changes);

  return jsonb_build_object(
    'order_id', p_order_id, 'review_status', v_to,
    'order_status', v_order.status, 'acted_as', v_side);
end;
$function$;
REVOKE ALL ON FUNCTION public.review_primary_order_on_behalf(p_order_id uuid, p_action text, p_note text, p_requested_changes jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.review_primary_order_on_behalf(p_order_id uuid, p_action text, p_note text, p_requested_changes jsonb) TO authenticated;
CREATE OR REPLACE FUNCTION public.tg_log_on_behalf_order_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_actor text; v_side text; v_note text;
begin
  if coalesce(new.entry_source, 'portal') <> 'on_behalf' then
    return new;
  end if;

  -- review_primary_order_on_behalf writes its own, richer row.
  if new.review_status is distinct from old.review_status
     and new.total_amount = old.total_amount
     and new.status = old.status then
    return new;
  end if;

  if new.status is distinct from old.status then
    v_note := format('Status %s to %s', old.status, new.status);
  end if;
  if new.total_amount is distinct from old.total_amount then
    v_note := concat_ws('; ', v_note,
      format('Total %s to %s', round(old.total_amount, 2), round(new.total_amount, 2)));
  end if;
  if v_note is null then
    return new;
  end if;

  select coalesce(nullif(btrim(pr.full_name), ''), 'User') into v_actor
    from public.profiles pr where pr.id = auth.uid();
  v_side := case
              when auth.uid() is null then 'system'
              when get_distributor_id_for_auth_user() is not null then 'distributor'
              else 'coordinator' end;

  insert into public.primary_order_review_log
    (order_id, event, actor_user_id, actor_side, actor_name,
     from_review_status, to_review_status, order_status, note)
  values
    (new.id, 'order_changed', auth.uid(), v_side, coalesce(v_actor, 'System'),
     old.review_status, new.review_status, new.status, v_note);

  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.ops_log_limit_review(p_kind text, p_order_id uuid, p_collection_id uuid, p_retailer_id uuid, p_user_id uuid, p_rule text, p_observed numeric, p_allowed numeric, p_mode text, p_message text, p_notify boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_mgr uuid;
begin
  insert into public.operations_limit_reviews
    (kind, order_id, collection_id, retailer_id, user_id, rule, observed, allowed, mode, message)
  values
    (p_kind, p_order_id, p_collection_id, p_retailer_id, p_user_id, p_rule,
     p_observed, p_allowed, p_mode, p_message);

  -- A notification must never be the reason a legitimate order fails.
  if coalesce(p_notify, false) and p_user_id is not null then
    begin
      select manager_id into v_mgr
      from public.get_reporting_chain(p_user_id) order by level limit 1;

      if v_mgr is not null then
        insert into public.notifications
          (user_id, title, message, type, related_table, related_id, retailer_id, metadata)
        values
          (v_mgr,
           case when p_kind = 'order' then 'Order above the configured limit'
                else 'Collection above the configured limit' end,
           p_message, 'warning',
           case when p_kind = 'order' then 'orders' else 'retailer_payment_collections' end,
           coalesce(p_order_id, p_collection_id), p_retailer_id,
           jsonb_build_object('rule', p_rule, 'observed', p_observed,
                              'allowed', p_allowed, 'source', 'operations_limits'));
      end if;
    exception when others then
      raise warning '[ops_limits] could not notify for % %: %', p_kind,
        coalesce(p_order_id, p_collection_id), sqlerrm;
    end;
  end if;
end $function$;
CREATE OR REPLACE FUNCTION public.tg_enforce_order_limits()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c            public.operations_config%rowtype;
  r            record;
  v_order      public.orders%rowtype;
  v_kg         numeric;
  v_value      numeric;
  v_line_kg    numeric;
  v_line_units numeric;
  v_avg        numeric;
  v_hist       integer;
  v_msg        text;
  v_rule       text;
  v_obs        numeric;
  v_allow      numeric;
begin
  select * into c from public.operations_config where id = 1;
  if not found or not coalesce(c.order_limit_enabled, false) then
    return null;
  end if;

  for r in select distinct order_id from new_rows where order_id is not null loop
    select * into v_order from public.orders where id = r.order_id;
    if not found or coalesce(v_order.status,'') = 'cancelled' then continue; end if;

    v_rule := null;

    select max(public.order_line_kg(oi.quantity, oi.unit)),
           max(case when public.order_line_kg(oi.quantity, oi.unit) = 0
                    then coalesce(oi.quantity, 0) else 0 end),
           coalesce(sum(public.order_line_kg(oi.quantity, oi.unit)), 0),
           coalesce(sum(coalesce(oi.quantity,0) * coalesce(oi.rate,0)
                      + coalesce(oi.cgst_amount,0) + coalesce(oi.sgst_amount,0)
                      + coalesce(oi.igst_amount,0) + coalesce(oi.cess_amount,0)), 0)
      into v_line_kg, v_line_units, v_kg, v_value
    from public.order_items oi where oi.order_id = r.order_id;

    if c.order_limit_max_line_kg > 0 and coalesce(v_line_kg,0) > c.order_limit_max_line_kg then
      v_rule := 'max_line_kg'; v_obs := v_line_kg; v_allow := c.order_limit_max_line_kg;
      v_msg := format('One line is %s KG, above the single-line limit of %s KG.',
                      public.ops_fmt_num(v_line_kg), public.ops_fmt_num(c.order_limit_max_line_kg));

    elsif c.order_limit_max_line_units > 0 and coalesce(v_line_units,0) > c.order_limit_max_line_units then
      v_rule := 'max_line_units'; v_obs := v_line_units; v_allow := c.order_limit_max_line_units;
      v_msg := format('One line is %s units, above the single-line limit of %s.',
                      public.ops_fmt_num(v_line_units), public.ops_fmt_num(c.order_limit_max_line_units));

    elsif c.order_limit_max_order_kg > 0 and v_kg > c.order_limit_max_order_kg then
      v_rule := 'max_order_kg'; v_obs := v_kg; v_allow := c.order_limit_max_order_kg;
      v_msg := format('The order is %s KG, above the limit of %s KG for one order.',
                      public.ops_fmt_num(v_kg), public.ops_fmt_num(c.order_limit_max_order_kg));

    elsif c.order_limit_max_order_value > 0 and v_value > c.order_limit_max_order_value then
      v_rule := 'max_order_value'; v_obs := v_value; v_allow := c.order_limit_max_order_value;
      v_msg := format('The order is Rs %s, above the limit of Rs %s for one order.',
                      public.ops_fmt_num(round(v_value,2)), public.ops_fmt_num(c.order_limit_max_order_value));

    elsif c.order_limit_avg_multiple > 0 and v_order.retailer_id is not null then
      select count(*), avg(o2.total_amount) into v_hist, v_avg
      from public.orders o2
      where o2.retailer_id = v_order.retailer_id
        and o2.id <> r.order_id
        and o2.status in ('confirmed','delivered')
        and coalesce(o2.total_amount,0) > 0;

      if coalesce(v_hist,0) >= c.order_limit_avg_min_orders
         and coalesce(v_avg,0) > 0
         and v_value > v_avg * c.order_limit_avg_multiple then
        v_rule := 'vs_retailer_average'; v_obs := v_value; v_allow := v_avg * c.order_limit_avg_multiple;
        v_msg := format('The order is Rs %s, more than %s times this shop''s average of Rs %s across its last %s orders.',
                        public.ops_fmt_num(round(v_value,2)),
                        public.ops_fmt_num(c.order_limit_avg_multiple),
                        public.ops_fmt_num(round(v_avg,2)), v_hist);
      end if;
    end if;

    if v_rule is not null then
      if c.order_limit_mode = 'block' then
        raise exception '%', v_msg || ' Correct the quantity, or ask someone with Operations access to raise the limit.'
          using errcode = 'check_violation';
      else
        perform public.ops_log_limit_review('order', r.order_id, null, v_order.retailer_id,
          coalesce(v_order.user_id, v_order.placed_by_user_id), v_rule, v_obs, v_allow,
          c.order_limit_mode, v_msg, c.order_limit_notify_manager);
      end if;
    end if;
  end loop;

  return null;
end $function$;
COMMIT;
