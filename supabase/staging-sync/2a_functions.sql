-- Staging sync, part 2a: functions, file 1 of 4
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
  IF to_regclass('public.gamification_settings') IS NULL THEN
    RAISE EXCEPTION 'Run the earlier parts of the staging sync first. Nothing was changed.';
  END IF;
END $$;


-- ----------------------------------------------------------------------
-- Functions auto_update_visit_status_on_order to track_sync_deletion
-- ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_update_visit_status_on_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  target_visit_id uuid;
  has_items       boolean;
  is_activity     boolean;
begin
  if new.status = 'confirmed' then
    select exists (select 1 from order_items where order_id = new.id) into has_items;

    if not has_items then
      raise log 'auto_update_visit_status_on_order: skipping order % - no items yet', new.id;
      return new;
    end if;

    target_visit_id := new.visit_id;

    if target_visit_id is null and new.retailer_id is not null and new.user_id is not null then
      select id into target_visit_id
        from visits
       where retailer_id = new.retailer_id
         and user_id = new.user_id
         and planned_date = new.order_date
         and status in ('planned', 'in-progress', 'unproductive')
       order by created_at desc
       limit 1;
    end if;

    if target_visit_id is not null then
      -- The guard. Events and other activities run on their own clock.
      select (coalesce(v.visit_type, '') = 'activity' or v.activity_event_id is not null)
        into is_activity
        from visits v where v.id = target_visit_id;

      if is_activity then
        raise log 'auto_update_visit_status_on_order: visit % is an activity, leaving its status alone', target_visit_id;
        return new;
      end if;

      update visits
         set status = 'productive',
             check_out_time = coalesce(check_out_time, new.created_at),
             no_order_reason = null,
             updated_at = now()
       where id = target_visit_id
         and status in ('planned', 'in-progress', 'unproductive');
    end if;
  end if;

  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.generate_invoice_number()
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tpl    text := public._invoice_setting('number_template','{prefix}{year}-{seq}');
  v_prefix text := public._invoice_setting('number_prefix','INV');
  v_series text := public._invoice_setting('number_series','');
  v_pad    int  := GREATEST(COALESCE(NULLIF(public._invoice_setting('number_padding','3'),'')::int, 3), 1);
  v_year   text := public._invoice_year_part();
  v_next      bigint;
  v_candidate text;
  v_tries     int := 0;
BEGIN
  LOOP
    v_tries := v_tries + 1;
    v_next  := nextval('public.invoice_number_seq');

    v_candidate := replace(replace(replace(replace(v_tpl,
                     '{prefix}', v_prefix),
                     '{series}', v_series),
                     '{year}',   v_year),
                     '{seq}',    public._invoice_pad(v_next, v_pad));

    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.invoice_number = v_candidate)
          AND NOT EXISTS (SELECT 1 FROM public.orders   o WHERE o.invoice_number = v_candidate);

    IF v_tries >= 10000 THEN
      RAISE EXCEPTION 'generate_invoice_number: no free number after % attempts (sequence at %)', v_tries, v_next;
    END IF;
  END LOOP;

  RETURN v_candidate;
END $function$;
CREATE OR REPLACE FUNCTION public.get_productivity_summary(user_full_name text)
 RETURNS TABLE(full_name text, planned_date text, productive_visits bigint, unproductive_visits bigint, total_visits bigint, productivity_percentage numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  RETURN QUERY
  SELECT
    p.full_name::TEXT,
    TO_CHAR(v.planned_date, 'FMMonth FMDD, YYYY') AS planned_date,
    COUNT(CASE WHEN v.status = 'productive' THEN 1 END) AS productive_visits,
    COUNT(CASE WHEN v.status = 'unproductive' THEN 1 END) AS unproductive_visits,
    COUNT(v.id) AS total_visits,
    ROUND(
      COUNT(CASE WHEN v.status = 'productive' THEN 1 END)::NUMERIC /
      NULLIF(COUNT(v.id), 0) * 100,
      2
    ) AS productivity_percentage
  FROM visits v
  JOIN profiles p ON v.user_id = p.id
  WHERE v.status IN ('productive', 'unproductive')
    AND v.planned_date BETWEEN '2025-12-19' AND '2025-12-26'
    AND p.full_name ILIKE user_full_name
  GROUP BY p.full_name, v.planned_date
  ORDER BY v.planned_date DESC, p.full_name;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_productivity_summary(user_full_name text, start_date date DEFAULT '2025-12-19'::date, end_date date DEFAULT '2025-12-26'::date)
 RETURNS TABLE(full_name text, planned_date text, productive_visits bigint, unproductive_visits bigint, total_visits bigint, productivity_percentage numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  RETURN QUERY
  SELECT
    p.full_name::TEXT,
    TO_CHAR(v.planned_date, 'FMMonth FMDD, YYYY') AS planned_date,
    COUNT(CASE WHEN v.status = 'productive' THEN 1 END) AS productive_visits,
    COUNT(CASE WHEN v.status = 'unproductive' THEN 1 END) AS unproductive_visits,
    COUNT(v.id) AS total_visits,
    ROUND(
      COUNT(CASE WHEN v.status = 'productive' THEN 1 END)::NUMERIC /
      NULLIF(COUNT(v.id), 0) * 100,
      2
    ) AS productivity_percentage
  FROM visits v
  JOIN profiles p ON v.user_id = p.id
  WHERE v.status IN ('productive', 'unproductive')
    AND v.planned_date BETWEEN start_date AND end_date
    AND p.full_name ILIKE user_full_name
  GROUP BY p.full_name, v.planned_date
  ORDER BY v.planned_date DESC, p.full_name;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_profiles_for_selector()
 RETURNS TABLE(id uuid, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT 
    p.id,
    p.full_name
  FROM public.profiles p
  WHERE p.full_name IS NOT NULL
    AND (
      -- Own profile
      p.id = auth.uid()
      OR
      -- All subordinates (recursive hierarchy)
      p.id IN (
        SELECT subordinate_user_id 
        FROM get_all_subordinates(auth.uid())
      )
      OR
      -- Admin access - sees everyone
      public.has_role(auth.uid(), 'admin'::public.app_role)
    )
  ORDER BY p.full_name;
$function$;
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.profiles (id, username, full_name, phone_number, account_type)
  VALUES (
    NEW.id,
    SPLIT_PART(NEW.email, '@', 1),
    COALESCE(NEW.raw_user_meta_data->>'full_name', SPLIT_PART(NEW.email, '@', 1)),
    COALESCE(
      NULLIF(TRIM(NEW.raw_user_meta_data->>'phone_number'), ''),
      NULLIF(TRIM(NEW.raw_user_meta_data->>'phone'), ''),
      NULLIF(TRIM(NEW.phone), '')
    ),
    CASE
      WHEN NEW.raw_user_meta_data->>'account_type'
           IN ('internal','distributor_portal','customer_portal','influencer_portal')
        THEN NEW.raw_user_meta_data->>'account_type'
      WHEN COALESCE(NEW.raw_user_meta_data->>'is_distributor_portal_user','') IN ('true','t','1')
        THEN 'distributor_portal'
      -- Anything not explicitly marked is staff, so a missing flag can never
      -- hide a real person from User Management.
      ELSE 'internal'
    END
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.is_admin_or_manager()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid()
      AND role = 'admin'::public.app_role
  )
  OR public.is_system_admin(auth.uid());
$function$;
CREATE OR REPLACE FUNCTION public.is_system_admin(_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_profiles up
    JOIN public.security_profiles sp ON sp.id = up.profile_id
    WHERE up.user_id = _user_id AND sp.is_system = true
  );
$function$;
CREATE OR REPLACE FUNCTION public.process_monthly_leave_accrual()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_policy RECORD;
  v_config RECORD;
  v_user RECORD;
  v_credit NUMERIC;
  v_current_year INTEGER;
  v_current_month INTEGER;
  v_already_credited BOOLEAN;
  v_should_credit BOOLEAN;
  v_accrual_type_label TEXT;
  v_joining_date DATE;
BEGIN
  v_current_year := EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER;
  v_current_month := EXTRACT(MONTH FROM CURRENT_DATE)::INTEGER;
  
  FOR v_policy IN 
    SELECT lp.*, lt.name as leave_name 
    FROM leave_policy lp
    JOIN leave_types lt ON lt.id = lp.leave_type_id
    WHERE lp.is_active = true AND lp.accrual_type = 'monthly'
  LOOP
    SELECT * INTO v_config FROM accrual_config WHERE leave_type_id = v_policy.leave_type_id;
    
    v_should_credit := false;
    v_accrual_type_label := 'monthly';
    
    IF FOUND THEN
      CASE v_config.frequency
        WHEN 'monthly' THEN
          v_should_credit := true;
          v_accrual_type_label := 'monthly';
          CASE v_config.round_mode
            WHEN 'floor' THEN v_credit := FLOOR(v_policy.yearly_entitlement::numeric / v_config.divisor);
            WHEN 'ceil' THEN v_credit := CEIL(v_policy.yearly_entitlement::numeric / v_config.divisor);
            ELSE v_credit := ROUND(v_policy.yearly_entitlement::numeric / v_config.divisor, 2);
          END CASE;
        WHEN 'quarterly' THEN
          v_should_credit := v_current_month IN (1, 4, 7, 10);
          v_accrual_type_label := 'quarterly';
          CASE v_config.round_mode
            WHEN 'floor' THEN v_credit := FLOOR(v_policy.yearly_entitlement::numeric / v_config.divisor);
            WHEN 'ceil' THEN v_credit := CEIL(v_policy.yearly_entitlement::numeric / v_config.divisor);
            ELSE v_credit := ROUND(v_policy.yearly_entitlement::numeric / v_config.divisor, 2);
          END CASE;
        WHEN 'annual' THEN
          v_should_credit := v_current_month = 1;
          v_accrual_type_label := 'annual';
          v_credit := v_policy.yearly_entitlement::numeric;
        ELSE
          v_should_credit := true;
          v_credit := ROUND(v_policy.yearly_entitlement::numeric / 12.0, 2);
      END CASE;
    ELSE
      v_should_credit := true;
      v_credit := ROUND(v_policy.yearly_entitlement / 12.0, 2);
    END IF;

    IF NOT v_should_credit THEN
      CONTINUE;
    END IF;
    
    FOR v_user IN 
      SELECT id, created_at FROM profiles WHERE user_status = 'active'
    LOOP
      SELECT EXISTS (
        SELECT 1 FROM leave_accrual_log
        WHERE user_id = v_user.id
          AND leave_type_id = v_policy.leave_type_id
          AND year = v_current_year
          AND month = v_current_month
          AND accrual_type = v_accrual_type_label
      ) INTO v_already_credited;

      IF v_already_credited THEN
        CONTINUE;
      END IF;

      IF v_config IS NOT NULL AND v_config.prorate_joining THEN
        v_joining_date := v_user.created_at::date;
        IF EXTRACT(YEAR FROM v_joining_date) = v_current_year 
           AND EXTRACT(MONTH FROM v_joining_date) = v_current_month THEN
          v_credit := ROUND(
            v_credit * (
              (EXTRACT(DAY FROM (date_trunc('month', CURRENT_DATE) + interval '1 month' - interval '1 day'))::numeric 
               - EXTRACT(DAY FROM v_joining_date)::numeric + 1) 
              / EXTRACT(DAY FROM (date_trunc('month', CURRENT_DATE) + interval '1 month' - interval '1 day'))::numeric
            ), 2);
        END IF;
      END IF;

      INSERT INTO leave_balance (user_id, leave_type_id, year, opening_balance, used_balance)
      VALUES (v_user.id, v_policy.leave_type_id, v_current_year, 0, 0)
      ON CONFLICT (user_id, leave_type_id, year) DO NOTHING;
      
      UPDATE leave_balance
      SET opening_balance = opening_balance + v_credit,
          updated_at = now()
      WHERE user_id = v_user.id 
        AND leave_type_id = v_policy.leave_type_id
        AND year = v_current_year;
      
      INSERT INTO leave_accrual_log (user_id, leave_type_id, year, month, accrual_type, days_credited, balance_after, notes)
      VALUES (
        v_user.id, 
        v_policy.leave_type_id, 
        v_current_year, 
        v_current_month, 
        v_accrual_type_label, 
        v_credit,
        (SELECT remaining_balance FROM leave_balance 
         WHERE user_id = v_user.id AND leave_type_id = v_policy.leave_type_id AND year = v_current_year),
        v_accrual_type_label || ' accrual for ' || v_policy.leave_name
      );
    END LOOP;
  END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.process_year_end_carry_forward()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_policy RECORD;
  v_balance RECORD;
  v_carry NUMERIC;
  v_new_year INTEGER;
BEGIN
  v_new_year := EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER;
  
  FOR v_policy IN 
    SELECT lp.*, lt.name as leave_name FROM leave_policy lp
    JOIN leave_types lt ON lt.id = lp.leave_type_id
    WHERE lp.is_active = true
  LOOP
    FOR v_balance IN 
      SELECT * FROM leave_balance 
      WHERE leave_type_id = v_policy.leave_type_id 
        AND year = v_new_year - 1
        AND remaining_balance > 0
    LOOP
      IF v_policy.carry_forward_allowed THEN
        v_carry := LEAST(v_balance.remaining_balance, COALESCE(v_policy.max_carry_forward, v_balance.remaining_balance));
      ELSE
        v_carry := 0;
      END IF;
      
      -- Create or update new year balance with carry forward
      -- remaining_balance is GENERATED AS (opening_balance - used_balance), do NOT write it
      INSERT INTO leave_balance (user_id, leave_type_id, year, opening_balance, used_balance)
      VALUES (v_balance.user_id, v_policy.leave_type_id, v_new_year, 
              v_policy.yearly_entitlement + v_carry, 0)
      ON CONFLICT (user_id, leave_type_id, year) 
      DO UPDATE SET 
        opening_balance = leave_balance.opening_balance + v_carry,
        updated_at = now();
      
      -- Log carry forward
      IF v_carry > 0 THEN
        INSERT INTO leave_accrual_log (user_id, leave_type_id, year, accrual_type, days_credited, balance_after, notes)
        VALUES (
          v_balance.user_id, 
          v_policy.leave_type_id, 
          v_new_year, 
          'carry_forward', 
          v_carry,
          (SELECT remaining_balance FROM leave_balance 
           WHERE user_id = v_balance.user_id AND leave_type_id = v_policy.leave_type_id AND year = v_new_year),
          'Carried forward from ' || (v_new_year - 1) || ': ' || v_policy.leave_name
        );
      END IF;
    END LOOP;
  END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.track_territory_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  -- Close previous assignment when user changes
  IF TG_OP = 'UPDATE' AND OLD.assigned_user_id IS DISTINCT FROM NEW.assigned_user_id THEN
    -- Close old assignment
    IF OLD.assigned_user_id IS NOT NULL THEN
      UPDATE territory_assignment_history
      SET assigned_to = now()
      WHERE territory_id = OLD.id 
        AND assigned_user_id = OLD.assigned_user_id 
        AND assigned_to IS NULL;
    END IF;
    
    -- Create new assignment
    IF NEW.assigned_user_id IS NOT NULL THEN
      INSERT INTO territory_assignment_history (territory_id, assigned_user_id, assigned_from)
      VALUES (NEW.id, NEW.assigned_user_id, now());
    END IF;
  END IF;
  
  -- Create initial assignment on insert
  IF TG_OP = 'INSERT' AND NEW.assigned_user_id IS NOT NULL THEN
    INSERT INTO territory_assignment_history (territory_id, assigned_user_id, assigned_from)
    VALUES (NEW.id, NEW.assigned_user_id, now());
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_child_territories_count()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  -- Update parent's child count when a territory is added/updated with a parent
  IF NEW.parent_id IS NOT NULL THEN
    UPDATE territories
    SET child_territories_count = (
      SELECT COUNT(*) 
      FROM territories 
      WHERE parent_id = NEW.parent_id
    )
    WHERE id = NEW.parent_id;
  END IF;
  
  -- Update old parent's count if parent changed
  IF TG_OP = 'UPDATE' AND OLD.parent_id IS DISTINCT FROM NEW.parent_id AND OLD.parent_id IS NOT NULL THEN
    UPDATE territories
    SET child_territories_count = (
      SELECT COUNT(*) 
      FROM territories 
      WHERE parent_id = OLD.parent_id
    )
    WHERE id = OLD.parent_id;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_child_territories_count_on_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  IF OLD.parent_id IS NOT NULL THEN
    UPDATE territories
    SET child_territories_count = (
      SELECT COUNT(*) 
      FROM territories 
      WHERE parent_id = OLD.parent_id
    )
    WHERE id = OLD.parent_id;
  END IF;
  
  RETURN OLD;
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_retailer_analytics()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_retailer_id uuid;
  v_three_months_ago date;
  v_total_orders numeric;
  v_total_visits integer;
  v_productive_visits integer;
BEGIN
  -- Determine retailer_id based on the trigger context
  IF TG_TABLE_NAME = 'orders' THEN
    v_retailer_id := NEW.retailer_id;
  ELSIF TG_TABLE_NAME = 'visits' THEN
    v_retailer_id := NEW.retailer_id;
  ELSE
    RETURN NEW;
  END IF;

  v_three_months_ago := CURRENT_DATE - INTERVAL '3 months';

  -- Calculate total confirmed orders in last 3 months
  SELECT COALESCE(COUNT(*), 0)
  INTO v_total_orders
  FROM orders
  WHERE retailer_id = v_retailer_id
    AND status = 'confirmed'
    AND order_date >= v_three_months_ago;

  -- Calculate total visits in last 3 months
  SELECT COALESCE(COUNT(*), 0)
  INTO v_total_visits
  FROM visits
  WHERE retailer_id = v_retailer_id
    AND planned_date >= v_three_months_ago;

  -- Calculate productive visits (visits with orders) in last 3 months
  SELECT COALESCE(COUNT(DISTINCT v.id), 0)
  INTO v_productive_visits
  FROM visits v
  WHERE v.retailer_id = v_retailer_id
    AND v.planned_date >= v_three_months_ago
    AND EXISTS (
      SELECT 1 FROM orders o
      WHERE o.visit_id = v.id
        AND o.status = 'confirmed'
    );

  -- Update retailer with calculated analytics
  UPDATE retailers
  SET
    avg_monthly_orders_3m = CASE WHEN v_total_orders > 0 THEN v_total_orders / 3.0 ELSE 0 END,
    avg_order_per_visit_3m = CASE WHEN v_total_visits > 0 THEN v_total_orders::numeric / v_total_visits ELSE 0 END,
    total_visits_3m = v_total_visits,
    productive_visits_3m = v_productive_visits,
    updated_at = NOW()
  WHERE id = v_retailer_id;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_retailer_last_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  -- Update last order date and value when order is confirmed
  IF NEW.status = 'confirmed' THEN
    UPDATE retailers
    SET 
      last_order_date = NEW.order_date,
      last_order_value = NEW.total_amount,
      order_value = NEW.total_amount,
      updated_at = NOW()
    WHERE id = NEW.retailer_id;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.validate_leave_application()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_balance NUMERIC;
  v_policy RECORD;
  v_overlapping INTEGER;
  v_days_in_month INTEGER;
  v_calculated RECORD;
BEGIN
  -- Get policy for this leave type
  SELECT * INTO v_policy FROM leave_policy 
  WHERE leave_type_id = NEW.leave_type_id AND is_active = true;
  
  -- Check overlapping leaves
  SELECT COUNT(*) INTO v_overlapping FROM leave_applications
  WHERE user_id = NEW.user_id
    AND id != COALESCE(NEW.id, gen_random_uuid())
    AND status NOT IN ('rejected', 'cancelled')
    AND (NEW.start_date, NEW.end_date) OVERLAPS (start_date, end_date);
  
  IF v_overlapping > 0 THEN
    RAISE EXCEPTION 'Overlapping leave request exists for these dates';
  END IF;
  
  -- Check backdated limit
  IF v_policy.backdated_days_allowed IS NOT NULL AND v_policy.backdated_days_allowed >= 0 THEN
    IF NEW.start_date < CURRENT_DATE - v_policy.backdated_days_allowed THEN
      RAISE EXCEPTION 'Backdated leave request exceeds allowed limit of % days', v_policy.backdated_days_allowed;
    END IF;
  END IF;
  
  -- Check advance notice
  IF v_policy.min_days_advance_notice IS NOT NULL AND v_policy.min_days_advance_notice > 0 THEN
    IF NEW.start_date < CURRENT_DATE + v_policy.min_days_advance_notice THEN
      RAISE EXCEPTION 'Leave request requires % days advance notice', v_policy.min_days_advance_notice;
    END IF;
  END IF;
  
  -- Calculate days
  SELECT * INTO v_calculated FROM calculate_leave_days(NEW.start_date, NEW.end_date, NEW.leave_type_id, COALESCE(NEW.is_half_day, false));
  NEW.days_requested := v_calculated.total_days;
  NEW.sandwich_days_added := v_calculated.sandwich_days;
  
  -- Check max leaves per month
  IF v_policy.max_leaves_per_month IS NOT NULL THEN
    SELECT COALESCE(SUM(days_requested), 0) INTO v_days_in_month
    FROM leave_applications
    WHERE user_id = NEW.user_id
      AND leave_type_id = NEW.leave_type_id
      AND status NOT IN ('rejected', 'cancelled')
      AND EXTRACT(MONTH FROM start_date) = EXTRACT(MONTH FROM NEW.start_date)
      AND EXTRACT(YEAR FROM start_date) = EXTRACT(YEAR FROM NEW.start_date)
      AND id != COALESCE(NEW.id, gen_random_uuid());
    
    IF (v_days_in_month + NEW.days_requested) > v_policy.max_leaves_per_month THEN
      RAISE EXCEPTION 'Exceeds maximum % leaves allowed per month', v_policy.max_leaves_per_month;
    END IF;
  END IF;
  
  -- Check balance (unless LOP allowed)
  SELECT remaining_balance INTO v_balance FROM leave_balance
  WHERE user_id = NEW.user_id 
    AND leave_type_id = NEW.leave_type_id 
    AND year = EXTRACT(YEAR FROM NEW.start_date);
  
  IF COALESCE(v_balance, 0) < NEW.days_requested AND NOT COALESCE(v_policy.negative_balance_allowed, false) THEN
    RAISE EXCEPTION 'Insufficient leave balance. Available: %, Requested: %', COALESCE(v_balance, 0), NEW.days_requested;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_database_metrics()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result jsonb;
BEGIN
  -- Only allow System Administrators
  IF NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Access denied: System Administrator required';
  END IF;

  SELECT jsonb_build_object(
    'db_size_bytes', pg_database_size(current_database()),
    'uptime_seconds', EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time())),
    'postmaster_start_time', pg_postmaster_start_time(),
    'active_connections', (SELECT count(*) FROM pg_stat_activity WHERE state = 'active'),
    'total_connections', (SELECT count(*) FROM pg_stat_activity),
    'idle_connections', (SELECT count(*) FROM pg_stat_activity WHERE state = 'idle'),
    'cache_hit_ratio', (
      SELECT ROUND(
        COALESCE(sum(blks_hit)::numeric / NULLIF(sum(blks_hit) + sum(blks_read), 0) * 100, 0), 2
      ) FROM pg_stat_database WHERE datname = current_database()
    ),
    'total_transactions', (
      SELECT COALESCE(xact_commit + xact_rollback, 0) FROM pg_stat_database WHERE datname = current_database()
    ),
    'commits', (SELECT COALESCE(xact_commit, 0) FROM pg_stat_database WHERE datname = current_database()),
    'rollbacks', (SELECT COALESCE(xact_rollback, 0) FROM pg_stat_database WHERE datname = current_database()),
    'rows_read', (SELECT COALESCE(tup_returned, 0) FROM pg_stat_database WHERE datname = current_database()),
    'rows_inserted', (SELECT COALESCE(tup_inserted, 0) FROM pg_stat_database WHERE datname = current_database()),
    'rows_updated', (SELECT COALESCE(tup_updated, 0) FROM pg_stat_database WHERE datname = current_database()),
    'rows_deleted', (SELECT COALESCE(tup_deleted, 0) FROM pg_stat_database WHERE datname = current_database()),
    'deadlocks', (SELECT COALESCE(deadlocks, 0) FROM pg_stat_database WHERE datname = current_database()),
    'temp_files', (SELECT COALESCE(temp_files, 0) FROM pg_stat_database WHERE datname = current_database()),
    'blks_read', (SELECT COALESCE(blks_read, 0) FROM pg_stat_database WHERE datname = current_database()),
    'blks_hit', (SELECT COALESCE(blks_hit, 0) FROM pg_stat_database WHERE datname = current_database()),
    'total_table_count', (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'),
    'db_name', current_database()
  ) INTO result;

  RETURN result;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_activity_logging_summary(p_days integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result jsonb;
  v_window_start timestamptz;
BEGIN
  IF NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Access denied: System Administrator required';
  END IF;

  v_window_start := date_trunc('day', now()) - ((p_days - 1) || ' days')::interval;

  SELECT jsonb_agg(row_data) INTO result
  FROM (
    SELECT jsonb_build_object(
      'user_id', p.id,
      'full_name', COALESCE(p.full_name, p.username, 'Unknown'),
      'total_usage_seconds', COALESCE(att.total_seconds, -1),
      'most_used_module', COALESCE(most.module_name, '-'),
      'most_used_count', COALESCE(most.visit_count, 0),
      'least_used_module', COALESCE(least.module_name, '-'),
      'least_used_count', COALESCE(least.visit_count, 0),
      'data_usage_bytes', COALESCE(du.total_bytes, 0)
    ) as row_data
    FROM public.profiles p
    INNER JOIN (
      -- Users who have either attendance or page views in the window
      SELECT user_id FROM public.attendance
      WHERE check_in_time >= v_window_start AND check_in_time <= now()
      UNION
      SELECT user_id FROM public.user_page_views
      WHERE visited_at >= v_window_start
    ) active_users ON active_users.user_id = p.id
    LEFT JOIN (
      SELECT
        user_id,
        SUM(
          EXTRACT(EPOCH FROM (COALESCE(check_out_time, now()) - check_in_time))
        )::bigint AS total_seconds
      FROM public.attendance
      WHERE check_in_time >= v_window_start
        AND check_in_time <= now()
      GROUP BY user_id
    ) att ON att.user_id = p.id
    LEFT JOIN LATERAL (
      SELECT module_name, COUNT(*)::integer as visit_count
      FROM public.user_page_views
      WHERE user_id = p.id AND visited_at >= v_window_start
      GROUP BY module_name
      ORDER BY COUNT(*) DESC
      LIMIT 1
    ) most ON true
    LEFT JOIN LATERAL (
      SELECT module_name, COUNT(*)::integer as visit_count
      FROM public.user_page_views
      WHERE user_id = p.id AND visited_at >= v_window_start
      GROUP BY module_name
      ORDER BY COUNT(*) ASC
      LIMIT 1
    ) least ON true
    LEFT JOIN (
      SELECT user_id, SUM(bytes_uploaded + bytes_downloaded)::bigint as total_bytes
      FROM public.user_data_usage
      WHERE recorded_at >= v_window_start
      GROUP BY user_id
    ) du ON du.user_id = p.id
    ORDER BY COALESCE(att.total_seconds, -1) DESC
  ) sub;

  RETURN COALESCE(result, '[]'::jsonb);
END;
$function$;
CREATE OR REPLACE FUNCTION public.refresh_daily_admin_summary(p_date date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_total_employees   integer;
  v_total_present     integer;
  v_total_on_leave    integer;
  v_total_half_day    integer;
  v_total_hours_sum   numeric;
  v_avg_hours         numeric;
  v_present_with_hours integer;
BEGIN
  -- Count active employees (profiles with active status)
  SELECT COUNT(*) INTO v_total_employees
  FROM profiles
  WHERE user_status = 'active' OR user_status IS NULL;

  -- Count present (status = 'present' OR 'regularized')
  SELECT COUNT(*) INTO v_total_present
  FROM attendance
  WHERE date = p_date
    AND status IN ('present', 'regularized');

  -- Count on leave (status = 'leave')
  SELECT COUNT(*) INTO v_total_on_leave
  FROM attendance
  WHERE date = p_date
    AND status = 'leave';

  -- Count half day leave
  SELECT COUNT(*) INTO v_total_half_day
  FROM attendance
  WHERE date = p_date
    AND status = 'half_day_leave';

  -- Sum of total_hours for present employees
  SELECT 
    COALESCE(SUM(total_hours), 0),
    COUNT(*) FILTER (WHERE total_hours IS NOT NULL AND total_hours > 0)
  INTO v_total_hours_sum, v_present_with_hours
  FROM attendance
  WHERE date = p_date
    AND status IN ('present', 'regularized')
    AND total_hours IS NOT NULL;

  -- Calculate average hours
  IF v_present_with_hours > 0 THEN
    v_avg_hours := ROUND(v_total_hours_sum / v_present_with_hours, 2);
  ELSE
    v_avg_hours := 0;
  END IF;

  -- Upsert the daily summary row
  INSERT INTO attendance_daily_admin_summary (
    date,
    total_employees,
    total_present,
    total_absent,
    total_on_leave,
    total_half_day,
    avg_hours,
    total_hours_sum,
    updated_at
  ) VALUES (
    p_date,
    v_total_employees,
    v_total_present,
    GREATEST(0, v_total_employees - v_total_present - v_total_on_leave - v_total_half_day),
    v_total_on_leave,
    v_total_half_day,
    v_avg_hours,
    v_total_hours_sum,
    now()
  )
  ON CONFLICT (date) DO UPDATE SET
    total_employees = EXCLUDED.total_employees,
    total_present   = EXCLUDED.total_present,
    total_absent    = EXCLUDED.total_absent,
    total_on_leave  = EXCLUDED.total_on_leave,
    total_half_day  = EXCLUDED.total_half_day,
    avg_hours       = EXCLUDED.avg_hours,
    total_hours_sum = EXCLUDED.total_hours_sum,
    updated_at      = now();
END;
$function$;
CREATE OR REPLACE FUNCTION public.refresh_user_monthly_summary(p_user_id uuid, p_year integer, p_month integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_present_days        integer;
  v_leave_days          integer;
  v_half_day_leave_days integer;
  v_regularized_days    integer;
  v_total_hours         numeric;
  v_avg_daily_hours     numeric;
  v_lop_days            numeric;
  v_working_days        integer;
  v_month_start         date;
  v_month_end           date;
  v_present_count       integer;
BEGIN
  v_month_start := make_date(p_year, p_month, 1);
  v_month_end   := (v_month_start + interval '1 month' - interval '1 day')::date;

  -- Present days
  SELECT COUNT(*) INTO v_present_days
  FROM attendance
  WHERE user_id = p_user_id
    AND date BETWEEN v_month_start AND v_month_end
    AND status = 'present';

  -- Leave days
  SELECT COUNT(*) INTO v_leave_days
  FROM attendance
  WHERE user_id = p_user_id
    AND date BETWEEN v_month_start AND v_month_end
    AND status = 'leave';

  -- Half day leave days
  SELECT COUNT(*) INTO v_half_day_leave_days
  FROM attendance
  WHERE user_id = p_user_id
    AND date BETWEEN v_month_start AND v_month_end
    AND status = 'half_day_leave';

  -- Regularized days
  SELECT COUNT(*) INTO v_regularized_days
  FROM attendance
  WHERE user_id = p_user_id
    AND date BETWEEN v_month_start AND v_month_end
    AND status = 'regularized';

  -- Total hours for the month
  SELECT COALESCE(SUM(total_hours), 0), COUNT(*) FILTER (WHERE total_hours IS NOT NULL AND total_hours > 0)
  INTO v_total_hours, v_present_count
  FROM attendance
  WHERE user_id = p_user_id
    AND date BETWEEN v_month_start AND v_month_end
    AND status IN ('present', 'regularized');

  -- Average daily hours
  IF v_present_count > 0 THEN
    v_avg_daily_hours := ROUND(v_total_hours / v_present_count, 2);
  ELSE
    v_avg_daily_hours := 0;
  END IF;

  -- LOP days from approved leave applications with is_lop = true
  SELECT COALESCE(SUM(lop_days), 0) INTO v_lop_days
  FROM leave_applications
  WHERE user_id = p_user_id
    AND status = 'approved'
    AND is_lop = true
    AND start_date BETWEEN v_month_start AND v_month_end;

  -- Working days from config (default 26 if not set)
  SELECT COALESCE(
    (SELECT working_days FROM working_days_config LIMIT 1), 
    26
  ) INTO v_working_days;

  -- Absent days = working days - present - leave - half_day - regularized
  -- Note: stored in the upsert below

  -- Upsert the monthly summary
  INSERT INTO attendance_user_monthly_summary (
    user_id,
    year,
    month,
    present_days,
    absent_days,
    leave_days,
    half_day_leave_days,
    regularized_days,
    total_hours,
    avg_daily_hours,
    lop_days,
    working_days,
    updated_at
  ) VALUES (
    p_user_id,
    p_year,
    p_month,
    v_present_days,
    GREATEST(0, v_working_days - v_present_days - v_leave_days - v_half_day_leave_days - v_regularized_days),
    v_leave_days,
    v_half_day_leave_days,
    v_regularized_days,
    v_total_hours,
    v_avg_daily_hours,
    v_lop_days,
    v_working_days,
    now()
  )
  ON CONFLICT (user_id, year, month) DO UPDATE SET
    present_days        = EXCLUDED.present_days,
    absent_days         = EXCLUDED.absent_days,
    leave_days          = EXCLUDED.leave_days,
    half_day_leave_days = EXCLUDED.half_day_leave_days,
    regularized_days    = EXCLUDED.regularized_days,
    total_hours         = EXCLUDED.total_hours,
    avg_daily_hours     = EXCLUDED.avg_daily_hours,
    lop_days            = EXCLUDED.lop_days,
    working_days        = EXCLUDED.working_days,
    updated_at          = now();
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_estimated_memory_usage()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result jsonb;
BEGIN
  WITH active_queries AS (
    SELECT COUNT(*) AS active_count
    FROM pg_stat_activity
    WHERE state != 'idle'
  ),
  settings AS (
    SELECT
      pg_size_bytes(current_setting('shared_buffers')) AS shared_buffers_bytes,
      pg_size_bytes(current_setting('work_mem')) AS work_mem_bytes
  )
  SELECT jsonb_build_object(
    'estimated_memory_usage_percent', ROUND(
      ((shared_buffers_bytes + (work_mem_bytes * active_count))
       / (1024 * 1024 * 1024.0)
      ) * 100, 2
    ),
    'shared_buffers', pg_size_pretty(shared_buffers_bytes),
    'work_mem_total', pg_size_pretty(work_mem_bytes * active_count),
    'active_queries', active_count
  ) INTO result
  FROM settings, active_queries;

  RETURN result;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_reporting_chain(p_user_id uuid)
 RETURNS TABLE(manager_id uuid, level integer, full_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  WITH RECURSIVE chain AS (
    SELECT e.manager_id, 1 AS lvl
    FROM employees e
    WHERE e.user_id = p_user_id
      AND e.manager_id IS NOT NULL

    UNION ALL

    SELECT e.manager_id, c.lvl + 1
    FROM employees e
    INNER JOIN chain c ON e.user_id = c.manager_id
    WHERE e.manager_id IS NOT NULL
      AND c.lvl < 10
  )
  SELECT 
    c.manager_id,
    c.lvl as level,
    COALESCE(p.full_name, p.username, 'Unknown') as full_name
  FROM chain c
  LEFT JOIN profiles p ON p.id = c.manager_id
  ORDER BY c.lvl;
END;
$function$;
CREATE OR REPLACE FUNCTION public.create_approval_request(p_entity_type text, p_entity_id uuid, p_requester_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_chain RECORD; v_config RECORD; v_request_id uuid; v_levels integer := 0;
  v_ids uuid[] := '{}'; v_modes text[]; v_ladder boolean;
BEGIN
  SELECT * INTO v_config FROM approval_config WHERE entity_type = p_entity_type;

  v_modes := COALESCE(NULLIF(v_config.approval_modes, '{}'::text[]),
                      ARRAY[v_config.approval_mode]);

  v_ladder := (v_modes = ARRAY['manager']::text[]);

  IF NOT v_ladder THEN
    IF 'admin' = ANY (v_modes) THEN
      v_ids := v_ids || COALESCE((
        SELECT array_agg(p.id) FROM profiles p
         WHERE p.is_active
           AND (public.has_role(p.id, 'admin'::app_role) OR public.is_system_admin(p.id))
      ), '{}'::uuid[]);
    END IF;

    IF 'users' = ANY (v_modes) THEN
      v_ids := v_ids || COALESCE((
        SELECT array_agg(p.id) FROM profiles p
         WHERE p.id = ANY (COALESCE(v_config.approver_user_ids, '{}'::uuid[]))
           AND p.is_active
      ), '{}'::uuid[]);
    END IF;

    IF 'roles' = ANY (v_modes) THEN
      v_ids := v_ids || COALESCE((
        SELECT array_agg(up.user_id)
          FROM user_profiles up JOIN profiles p ON p.id = up.user_id
         WHERE up.profile_id = ANY (COALESCE(v_config.approver_role_ids, '{}'::uuid[]))
           AND p.is_active
      ), '{}'::uuid[]);
    END IF;

    IF 'specific' = ANY (v_modes) AND v_config.specific_approver_id IS NOT NULL THEN
      v_ids := v_ids || ARRAY[v_config.specific_approver_id];
    END IF;

    IF 'manager' = ANY (v_modes) THEN
      v_ids := v_ids || COALESCE((
        SELECT array_agg(c.manager_id)
          FROM (SELECT manager_id, level FROM get_reporting_chain(p_requester_id)
                 ORDER BY level LIMIT COALESCE(v_config.max_levels, 10)) c
      ), '{}'::uuid[]);
    END IF;

    SELECT array_agg(DISTINCT x) INTO v_ids
      FROM unnest(v_ids) x
     WHERE x IS NOT NULL AND x <> p_requester_id;

    IF v_ids IS NULL OR array_length(v_ids, 1) IS NULL THEN
      RETURN NULL;
    END IF;

    INSERT INTO approval_requests
      (entity_type, entity_id, requester_id, current_level, total_levels, status)
    VALUES (p_entity_type, p_entity_id, p_requester_id, 1, 1, 'pending')
    RETURNING id INTO v_request_id;

    INSERT INTO approval_steps (approval_request_id, level, approver_id, status)
    SELECT v_request_id, 1, u, 'pending' FROM unnest(v_ids) u;

    INSERT INTO approval_audit_log
      (approval_request_id, entity_type, entity_id, action, performed_by, level, metadata)
    VALUES (v_request_id, p_entity_type, p_entity_id, 'submitted', p_requester_id, 0,
            jsonb_build_object('modes', v_modes, 'approvers', array_length(v_ids, 1)));
    RETURN v_request_id;
  END IF;

  FOR v_chain IN SELECT manager_id, level FROM get_reporting_chain(p_requester_id) ORDER BY level
                 LIMIT COALESCE(v_config.max_levels,10) LOOP v_levels := v_levels + 1; END LOOP;
  IF v_levels = 0 THEN v_levels := 1; END IF;

  INSERT INTO approval_requests (entity_type, entity_id, requester_id, current_level, total_levels, status)
  VALUES (p_entity_type, p_entity_id, p_requester_id, 1, v_levels, 'pending') RETURNING id INTO v_request_id;

  FOR v_chain IN SELECT manager_id, level FROM get_reporting_chain(p_requester_id) ORDER BY level
                 LIMIT COALESCE(v_config.max_levels,10) LOOP
    INSERT INTO approval_steps (approval_request_id, level, approver_id, status)
    VALUES (v_request_id, v_chain.level, v_chain.manager_id, 'pending');
  END LOOP;

  INSERT INTO approval_audit_log (approval_request_id, entity_type, entity_id, action, performed_by, level, metadata)
  VALUES (v_request_id, p_entity_type, p_entity_id, 'submitted', p_requester_id, 0, jsonb_build_object('total_levels', v_levels));
  RETURN v_request_id;
END; $function$;
CREATE OR REPLACE FUNCTION public.process_approval_step(p_approval_request_id uuid, p_approver_id uuid, p_action text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_request RECORD;
  v_step    RECORD;
  v_seq     boolean := false;
  v_pending int;
  v_next    int;
  v_act     text;
BEGIN
  -- tolerate 'approve'/'approved' and 'reject'/'rejected' so a mistyped verb
  -- can never be silently treated as an approval
  v_act := CASE WHEN lower(p_action) LIKE 'reject%' THEN 'rejected'
                WHEN lower(p_action) LIKE 'approv%' THEN 'approved'
                ELSE lower(p_action) END;
  IF v_act NOT IN ('approved','rejected') THEN
    RETURN jsonb_build_object('success', false, 'message', 'Unknown action: '||p_action);
  END IF;

  SELECT * INTO v_request FROM approval_requests WHERE id = p_approval_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'message', 'Request not found');
  END IF;
  IF v_request.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'message', 'Request already processed');
  END IF;

  SELECT COALESCE(require_all_levels,false) INTO v_seq
    FROM approval_config WHERE entity_type = v_request.entity_type;
  v_seq := COALESCE(v_seq, false);

  IF v_seq THEN
    SELECT * INTO v_step FROM approval_steps
     WHERE approval_request_id = p_approval_request_id
       AND approver_id = p_approver_id AND status='pending'
       AND level = v_request.current_level
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false,
        'message', 'It is not your turn to approve this request yet');
    END IF;
  ELSE
    SELECT * INTO v_step FROM approval_steps
     WHERE approval_request_id = p_approval_request_id
       AND approver_id = p_approver_id AND status='pending'
     ORDER BY level ASC LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'message', 'No pending step found for this approver');
    END IF;
  END IF;

  UPDATE approval_steps
     SET status=v_act, action_taken_at=now(), rejection_reason=p_reason
   WHERE id = v_step.id;

  INSERT INTO approval_audit_log
    (approval_request_id, entity_type, entity_id, action, performed_by, level, metadata)
  VALUES (p_approval_request_id, v_request.entity_type, v_request.entity_id, v_act,
          p_approver_id, v_step.level, jsonb_build_object('reason', p_reason, 'sequential', v_seq));

  IF v_act = 'rejected' THEN
    UPDATE approval_steps SET status='skipped', action_taken_at=now()
     WHERE approval_request_id=p_approval_request_id AND id<>v_step.id AND status='pending';
    UPDATE approval_requests SET status='rejected', updated_at=now()
     WHERE id = p_approval_request_id;
    RETURN jsonb_build_object('success', true, 'message', 'Request rejected',
                              'is_final', true, 'action', 'rejected');
  END IF;

  IF v_seq THEN
    SELECT count(*), MIN(level) INTO v_pending, v_next FROM approval_steps
     WHERE approval_request_id=p_approval_request_id AND status='pending';
    IF v_pending > 0 THEN
      UPDATE approval_requests SET current_level=v_next, updated_at=now()
       WHERE id = p_approval_request_id;
      RETURN jsonb_build_object('success', true, 'message', 'Approved - sent to the next approver',
                                'is_final', false, 'next_level', v_next, 'action', 'approved');
    END IF;
  ELSE
    UPDATE approval_steps SET status='skipped', action_taken_at=now()
     WHERE approval_request_id=p_approval_request_id AND id<>v_step.id AND status='pending';
  END IF;

  UPDATE approval_requests
     SET status='approved', final_approved_by=p_approver_id, updated_at=now()
   WHERE id = p_approval_request_id;

  RETURN jsonb_build_object('success', true, 'message', 'Request approved',
                            'is_final', true, 'action', 'approved');
END; $function$;
CREATE OR REPLACE FUNCTION public.is_approver_for_request(request_id uuid, user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM approval_steps
    WHERE approval_request_id = request_id
      AND approver_id = user_id
  );
$function$;
CREATE OR REPLACE FUNCTION public.apply_regularization_to_attendance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing_id uuid;
  v_check_in timestamptz;
  v_check_out timestamptz;
  v_total_hours numeric;
  v_policy RECORD;
BEGIN
  IF NEW.status = 'approved' AND (OLD.status IS DISTINCT FROM 'approved') THEN

    -- Fetch policy settings
    SELECT update_attendance_on_approval, recalculate_hours
    INTO v_policy
    FROM regularization_policy LIMIT 1;

    -- If policy says don't update attendance, just return
    IF v_policy IS NOT NULL AND v_policy.update_attendance_on_approval = false THEN
      RETURN NEW;
    END IF;

    SELECT id INTO v_existing_id
    FROM attendance
    WHERE user_id = NEW.user_id AND date = NEW.attendance_date;

    IF v_existing_id IS NOT NULL THEN
      UPDATE attendance SET
        check_in_time  = COALESCE(NEW.requested_check_in_time::timestamptz, check_in_time),
        check_out_time = COALESCE(NEW.requested_check_out_time::timestamptz, check_out_time),
        status = 'regularized',
        regularized_request_id = NEW.id,
        total_hours = CASE
          WHEN (v_policy IS NULL OR v_policy.recalculate_hours = true)
               AND COALESCE(NEW.requested_check_out_time::timestamptz, check_out_time) IS NOT NULL
               AND COALESCE(NEW.requested_check_in_time::timestamptz, check_in_time) IS NOT NULL
          THEN ROUND(
            EXTRACT(EPOCH FROM (
              COALESCE(NEW.requested_check_out_time::timestamptz, check_out_time)
              - COALESCE(NEW.requested_check_in_time::timestamptz, check_in_time)
            )) / 3600.0, 2
          )
          ELSE total_hours
        END,
        updated_at = now()
      WHERE id = v_existing_id;
    ELSE
      v_check_in  := NEW.requested_check_in_time::timestamptz;
      v_check_out := NEW.requested_check_out_time::timestamptz;

      IF (v_policy IS NULL OR v_policy.recalculate_hours = true)
         AND v_check_in IS NOT NULL AND v_check_out IS NOT NULL THEN
        v_total_hours := ROUND(EXTRACT(EPOCH FROM (v_check_out - v_check_in)) / 3600.0, 2);
      ELSE
        v_total_hours := NULL;
      END IF;

      INSERT INTO attendance (
        user_id, date, check_in_time, check_out_time,
        status, regularized_request_id, total_hours
      ) VALUES (
        NEW.user_id, NEW.attendance_date, v_check_in, v_check_out,
        'regularized', NEW.id, v_total_hours
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.emit_notification_event(p_event_code text, p_source_table text, p_record_id text, p_actor_user_id uuid, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rule RECORD; v_receiver_id uuid; v_title text; v_message text;
  v_actor_name text; v_module_name text; v_record_uuid uuid;
  v_metadata jsonb := COALESCE(p_metadata, '{}'::jsonb);
  v_period_type text; v_top3 jsonb; v_notif_type text; v_is_leaderboard boolean;
  v_tz text;
  v_meta_out jsonb;
BEGIN
  -- ===== outer guard: never propagate to the calling business write =====
  BEGIN
    BEGIN v_record_uuid := p_record_id::uuid; EXCEPTION WHEN others THEN v_record_uuid := NULL; END;
    v_is_leaderboard := p_event_code IN ('WEEKLY_LEADERBOARD','MONTHLY_LEADERBOARD');
    IF v_is_leaderboard THEN
      v_period_type := CASE WHEN p_event_code='WEEKLY_LEADERBOARD' THEN 'weekly' ELSE 'monthly' END;
      SELECT jsonb_agg(jsonb_build_object('rank',s.rank,'user_id',s.user_id,'full_name',s.full_name,'profile_picture_url',s.profile_picture_url,'total_points',s.total_points,'period_label',s.period_label) ORDER BY s.rank)
      INTO v_top3 FROM (SELECT * FROM leaderboard_snapshots WHERE period_type=v_period_type AND captured_at >= now()-interval '10 minutes' ORDER BY captured_at DESC, rank ASC LIMIT 3) s;
      v_metadata := v_metadata || jsonb_build_object('top3', COALESCE(v_top3,'[]'::jsonb));
    END IF;
    INSERT INTO notification_event_log (event_code, source_table, record_id, actor_user_id, metadata)
    VALUES (p_event_code, p_source_table, p_record_id, p_actor_user_id, v_metadata);
    SELECT COALESCE(full_name, username, 'System') INTO v_actor_name FROM profiles WHERE id = p_actor_user_id;
    v_module_name := INITCAP(REPLACE(p_source_table,'_',' '));
    v_notif_type := CASE WHEN v_is_leaderboard THEN 'leaderboard_banner' ELSE p_event_code END;

    IF v_is_leaderboard THEN
      SELECT * INTO v_rule FROM notification_rules WHERE event_code=p_event_code AND source_table=p_source_table AND is_active=true LIMIT 1;
      v_title := COALESCE(v_rule.title_template,'🏆 Top performers');
      v_message := COALESCE(v_rule.message_template,'The leaderboard results are in.');
      v_title := REPLACE(v_title,'{record_name}', COALESCE(v_metadata->>'period_label',''));
      v_message := REPLACE(v_message,'{record_name}', COALESCE(v_metadata->>'period_label',''));
      INSERT INTO notifications (user_id, title, message, type, related_table, related_id, metadata)
      SELECT DISTINCT up.user_id, v_title, v_message, v_notif_type, p_source_table, v_record_uuid, v_metadata
      FROM user_profiles up WHERE up.user_id IS NOT NULL;
      RETURN;
    END IF;

    FOR v_rule IN SELECT * FROM notification_rules WHERE event_code=p_event_code AND source_table=p_source_table AND is_active=true LOOP
      v_tz := COALESCE(v_rule.timezone,'Asia/Kolkata');
      v_title := public.notif_fill(v_rule.title_template, v_actor_name, v_module_name, v_metadata, v_tz);
      v_message := public.notif_fill(v_rule.message_template, v_actor_name, v_module_name, v_metadata, v_tz);

      -- AI add-on: flag this notification for asynchronous enrichment. The message
      -- inserted below is already final and correct on its own; the AI paragraph is
      -- appended later by the notification-ai-summary edge function, or never, if
      -- that call fails.
      IF COALESCE(v_rule.ai_enabled,false) AND v_rule.ai_dataset_key IS NOT NULL THEN
        v_meta_out := v_metadata || jsonb_build_object(
          'ai_pending', true,
          'ai_rule_id', v_rule.id,
          'ai_actor_id', p_actor_user_id
        );
      ELSE
        v_meta_out := v_metadata;
      END IF;

      CASE v_rule.receiver_type
        WHEN 'employee' THEN
          INSERT INTO notifications (user_id,title,message,type,related_table,related_id,metadata)
          VALUES (p_actor_user_id, v_title, v_message, v_notif_type, p_source_table, v_record_uuid, v_meta_out);
        WHEN 'manager' THEN
          SELECT manager_id INTO v_receiver_id FROM employees WHERE user_id=p_actor_user_id;
          IF v_receiver_id IS NOT NULL THEN
            INSERT INTO notifications (user_id,title,message,type,related_table,related_id,metadata)
            VALUES (v_receiver_id, v_title, v_message, v_notif_type, p_source_table, v_record_uuid, v_meta_out);
          END IF;
        WHEN 'hierarchy' THEN
          FOR v_receiver_id IN SELECT public.notif_managers_up_chain(p_actor_user_id) LOOP
            INSERT INTO notifications (user_id,title,message,type,related_table,related_id,metadata)
            VALUES (v_receiver_id, v_title, v_message, v_notif_type, p_source_table, v_record_uuid, v_meta_out);
          END LOOP;
        WHEN 'admin' THEN
          FOR v_receiver_id IN SELECT up.user_id FROM user_profiles up JOIN security_profiles sp ON sp.id=up.profile_id WHERE sp.name='System Administrator' LOOP
            INSERT INTO notifications (user_id,title,message,type,related_table,related_id,metadata)
            VALUES (v_receiver_id, v_title, v_message, v_notif_type, p_source_table, v_record_uuid, v_meta_out);
          END LOOP;
        WHEN 'specific_user' THEN
          IF v_rule.receiver_user_id IS NOT NULL THEN
            INSERT INTO notifications (user_id,title,message,type,related_table,related_id,metadata)
            VALUES (v_rule.receiver_user_id, v_title, v_message, v_notif_type, p_source_table, v_record_uuid, v_meta_out);
          END IF;
        WHEN 'role' THEN
          IF v_rule.receiver_role IS NOT NULL THEN
            FOR v_receiver_id IN SELECT up.user_id FROM user_profiles up JOIN security_profiles sp ON sp.id=up.profile_id WHERE sp.name=v_rule.receiver_role LOOP
              INSERT INTO notifications (user_id,title,message,type,related_table,related_id,metadata)
              VALUES (v_receiver_id, v_title, v_message, v_notif_type, p_source_table, v_record_uuid, v_meta_out);
            END LOOP;
          END IF;
        ELSE NULL;
      END CASE;
    END LOOP;

  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'emit_notification_event(%,%) suppressed: % [%] — business write preserved',
      p_event_code, p_source_table, SQLERRM, SQLSTATE;
  END;
END $function$;
CREATE OR REPLACE FUNCTION public.trigger_notification_orders()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Safety: only emit notifications if user_id exists in auth.users
  IF NEW.user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = NEW.user_id) THEN
    RAISE LOG 'trigger_notification_orders: skipping notification, user_id % not in auth.users', NEW.user_id;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    PERFORM emit_notification_event('RECORD_CREATED', 'orders', NEW.id::text, NEW.user_id,
      jsonb_build_object('record_name', COALESCE(NEW.invoice_number, NEW.id::text), 'date', NEW.order_date::text));
  ELSIF TG_OP = 'UPDATE' AND NEW.status != OLD.status THEN
    IF NEW.status = 'confirmed' THEN
      PERFORM emit_notification_event('RECORD_APPROVED', 'orders', NEW.id::text, NEW.user_id,
        jsonb_build_object('record_name', COALESCE(NEW.invoice_number, NEW.id::text), 'date', NEW.order_date::text));
    ELSE
      PERFORM emit_notification_event('RECORD_UPDATED', 'orders', NEW.id::text, NEW.user_id,
        jsonb_build_object('record_name', COALESCE(NEW.invoice_number, NEW.id::text), 'date', NEW.order_date::text));
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.trigger_create_expense_approval_request()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_workflow_id uuid;
  v_workflow RECORD;
  v_step RECORD;
  v_request_id uuid;
  v_approver_id uuid;
  v_chain RECORD;
  v_category_id uuid;
  v_step_inserted boolean;
BEGIN
  IF NEW.status != 'submitted' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'submitted' THEN
    RETURN NEW;
  END IF;

  -- Resolve workflow (amount → category → always → default)
  v_workflow_id := NULL;

  SELECT r.workflow_id INTO v_workflow_id
  FROM expense_approval_rules r
  WHERE r.is_active = true
    AND r.condition_type = 'amount_range'
    AND (r.condition_value->>'min')::numeric <= NEW.amount
    AND (r.condition_value->>'max')::numeric >= NEW.amount
  ORDER BY r.priority ASC LIMIT 1;

  IF v_workflow_id IS NULL THEN
    SELECT ec.id INTO v_category_id FROM expense_categories ec
    WHERE ec.name = NEW.category AND ec.is_active = true LIMIT 1;
    IF v_category_id IS NOT NULL THEN
      SELECT r.workflow_id INTO v_workflow_id
      FROM expense_approval_rules r
      WHERE r.is_active = true AND r.condition_type = 'category'
        AND (r.condition_value->>'category_id')::uuid = v_category_id
      ORDER BY r.priority ASC LIMIT 1;
    END IF;
  END IF;

  IF v_workflow_id IS NULL THEN
    SELECT r.workflow_id INTO v_workflow_id FROM expense_approval_rules r
    WHERE r.is_active = true AND r.condition_type = 'always'
    ORDER BY r.priority ASC LIMIT 1;
  END IF;

  IF v_workflow_id IS NULL THEN
    SELECT id INTO v_workflow_id FROM approval_workflows
    WHERE entity_type = 'expense' AND is_default = true AND is_active = true LIMIT 1;
  END IF;

  -- Ultimate fallback: legacy create_approval_request (full chain)
  IF v_workflow_id IS NULL THEN
    DECLARE v_mode text;
    BEGIN
      SELECT approval_mode INTO v_mode FROM approval_config WHERE entity_type = 'expense';
      IF v_mode = 'auto' THEN
        NEW.status := 'manager_approved'; NEW.approved_at := now(); RETURN NEW;
      END IF;
      PERFORM create_approval_request('expense', NEW.id, NEW.user_id);
      RETURN NEW;
    END;
  END IF;

  SELECT * INTO v_workflow FROM approval_workflows WHERE id = v_workflow_id;

  IF NOT EXISTS (SELECT 1 FROM workflow_steps WHERE workflow_id = v_workflow_id) THEN
    NEW.status := 'manager_approved'; NEW.approved_at := now(); RETURN NEW;
  END IF;

  -- We don't know the level count up-front (manager step expands to chain).
  -- Create the request first, then fix total_levels after inserting steps.
  INSERT INTO approval_requests (entity_type, entity_id, requester_id, current_level, total_levels, status)
  VALUES ('expense', NEW.id, NEW.user_id, 1, 1, 'pending')
  RETURNING id INTO v_request_id;

  v_step_inserted := false;

  FOR v_step IN
    SELECT * FROM workflow_steps WHERE workflow_id = v_workflow_id ORDER BY step_number ASC
  LOOP
    IF v_step.approver_type = 'specific_user' AND v_step.specific_user_id IS NOT NULL THEN
      INSERT INTO approval_steps (approval_request_id, level, approver_id, status)
      VALUES (v_request_id, v_step.step_number, v_step.specific_user_id, 'pending');
      v_step_inserted := true;
    ELSIF v_step.approver_type = 'hierarchy_level' THEN
      SELECT manager_id INTO v_approver_id
      FROM get_reporting_chain(NEW.user_id)
      WHERE level = COALESCE(v_step.hierarchy_level, v_step.step_number) LIMIT 1;
      IF v_approver_id IS NOT NULL THEN
        INSERT INTO approval_steps (approval_request_id, level, approver_id, status)
        VALUES (v_request_id, v_step.step_number, v_approver_id, 'pending');
        v_step_inserted := true;
      END IF;
    ELSIF v_step.approver_type = 'manager' THEN
      -- Expand to every manager in the reporting chain (parallel approval)
      FOR v_chain IN
        SELECT manager_id, level FROM get_reporting_chain(NEW.user_id) ORDER BY level
      LOOP
        IF v_chain.manager_id IS NOT NULL THEN
          INSERT INTO approval_steps (approval_request_id, level, approver_id, status)
          VALUES (v_request_id, v_chain.level, v_chain.manager_id, 'pending');
          v_step_inserted := true;
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  -- If no step could be inserted (e.g. requester has no manager), auto-approve
  IF NOT v_step_inserted THEN
    DELETE FROM approval_requests WHERE id = v_request_id;
    NEW.status := 'manager_approved'; NEW.approved_at := now();
    RETURN NEW;
  END IF;

  -- Sync total_levels with the max level we actually inserted
  UPDATE approval_requests ar
  SET total_levels = COALESCE((
    SELECT MAX(level) FROM approval_steps WHERE approval_request_id = ar.id
  ), 1)
  WHERE id = v_request_id;

  INSERT INTO approval_audit_log (approval_request_id, entity_type, entity_id, action, performed_by, level, metadata)
  VALUES (v_request_id, 'expense', NEW.id, 'submitted', NEW.user_id, 0,
          jsonb_build_object('workflow_id', v_workflow_id, 'workflow_name', v_workflow.workflow_name));

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.recalculate_leave_accrual_on_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user RECORD;
  v_new_credit NUMERIC;
  v_old_credit NUMERIC;
  v_current_year INTEGER;
  v_current_month INTEGER;
  v_month INTEGER;
  v_update_mode TEXT;
  v_total_new_credit NUMERIC;
  v_existing_used NUMERIC;
  v_leave_name TEXT;
BEGIN
  -- Only act on monthly accrual policies when entitlement or accrual_type changes
  IF OLD.yearly_entitlement = NEW.yearly_entitlement 
     AND OLD.accrual_type = NEW.accrual_type THEN
    RETURN NEW;
  END IF;

  -- Only handle monthly accrual recalculation
  IF NEW.accrual_type != 'monthly' THEN
    RETURN NEW;
  END IF;

  v_update_mode := COALESCE(NEW.last_update_mode, 'next_month');
  v_current_year := EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER;
  v_current_month := EXTRACT(MONTH FROM CURRENT_DATE)::INTEGER;
  v_new_credit := ROUND(NEW.yearly_entitlement / 12.0, 2);
  v_old_credit := ROUND(OLD.yearly_entitlement / 12.0, 2);

  SELECT name INTO v_leave_name FROM leave_types WHERE id = NEW.leave_type_id;

  IF v_update_mode = 'next_month' THEN
    RETURN NEW;
  END IF;

  FOR v_user IN SELECT id FROM profiles WHERE user_status = 'active'
  LOOP
    INSERT INTO leave_balance (user_id, leave_type_id, year, opening_balance, used_balance)
    VALUES (v_user.id, NEW.leave_type_id, v_current_year, 0, 0)
    ON CONFLICT (user_id, leave_type_id, year) DO NOTHING;

    IF v_update_mode = 'retroactive' THEN
      v_total_new_credit := v_new_credit * v_current_month;

      SELECT COALESCE(used_balance, 0) INTO v_existing_used
      FROM leave_balance
      WHERE user_id = v_user.id
        AND leave_type_id = NEW.leave_type_id
        AND year = v_current_year;

      UPDATE leave_balance
      SET opening_balance = v_total_new_credit,
          updated_at = now()
      WHERE user_id = v_user.id
        AND leave_type_id = NEW.leave_type_id
        AND year = v_current_year;

      UPDATE leave_accrual_log
      SET days_credited = v_new_credit,
          notes = 'Retroactive recalc: ' || COALESCE(v_leave_name, 'Leave') || ' (entitlement changed to ' || NEW.yearly_entitlement || ')'
      WHERE user_id = v_user.id
        AND leave_type_id = NEW.leave_type_id
        AND year = v_current_year
        AND accrual_type = 'monthly';

      INSERT INTO leave_accrual_log (user_id, leave_type_id, year, month, accrual_type, days_credited, balance_after, notes)
      VALUES (
        v_user.id, NEW.leave_type_id, v_current_year, v_current_month, 'adjustment', 0,
        v_total_new_credit - v_existing_used,
        'Retroactive recalc applied: entitlement changed from ' || OLD.yearly_entitlement || ' to ' || NEW.yearly_entitlement
      );

    ELSIF v_update_mode = 'current_month' THEN
      IF EXISTS (
        SELECT 1 FROM leave_accrual_log
        WHERE user_id = v_user.id
          AND leave_type_id = NEW.leave_type_id
          AND year = v_current_year
          AND month = v_current_month
          AND accrual_type = 'monthly'
      ) THEN
        UPDATE leave_balance
        SET opening_balance = opening_balance + (v_new_credit - v_old_credit),
            updated_at = now()
        WHERE user_id = v_user.id
          AND leave_type_id = NEW.leave_type_id
          AND year = v_current_year;

        UPDATE leave_accrual_log
        SET days_credited = v_new_credit,
            notes = 'Adjusted current month: entitlement changed to ' || NEW.yearly_entitlement
        WHERE user_id = v_user.id
          AND leave_type_id = NEW.leave_type_id
          AND year = v_current_year
          AND month = v_current_month
          AND accrual_type = 'monthly';
      END IF;

      INSERT INTO leave_accrual_log (user_id, leave_type_id, year, month, accrual_type, days_credited, balance_after, notes)
      VALUES (
        v_user.id, NEW.leave_type_id, v_current_year, v_current_month, 'adjustment',
        v_new_credit - v_old_credit,
        (SELECT remaining_balance FROM leave_balance
         WHERE user_id = v_user.id AND leave_type_id = NEW.leave_type_id AND year = v_current_year),
        'Current month forward: entitlement changed from ' || OLD.yearly_entitlement || ' to ' || NEW.yearly_entitlement
      );
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.resolve_effective_leave_policy(p_user_id uuid, p_leave_type_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_global RECORD;
  v_override RECORD;
  v_result JSONB;
BEGIN
  SELECT * INTO v_global FROM global_leave_policy LIMIT 1;
  
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'No global leave policy configured');
  END IF;

  v_result := jsonb_build_object(
    'is_enabled', v_global.is_enabled,
    'enable_half_day', v_global.enable_half_day,
    'enable_sandwich_rule', v_global.enable_sandwich_rule,
    'allow_backdated_leave', v_global.allow_backdated_leave,
    'max_backdate_days', v_global.max_backdate_days,
    'min_notice_period_days', v_global.min_notice_period_days,
    'max_continuous_leave_days', v_global.max_continuous_leave_days,
    'allow_negative_balance', v_global.allow_negative_balance,
    'max_negative_limit', v_global.max_negative_limit,
    'enable_carry_forward', v_global.enable_carry_forward,
    'max_carry_forward_limit', v_global.max_carry_forward_limit,
    'reset_cycle', v_global.reset_cycle,
    'custom_reset_date', v_global.custom_reset_date
  );

  SELECT * INTO v_override 
  FROM leave_type_policy_override 
  WHERE leave_type_id = p_leave_type_id AND override_enabled = true;

  IF FOUND THEN
    IF v_override.allow_negative_balance IS NOT NULL THEN
      v_result := v_result || jsonb_build_object('allow_negative_balance', v_override.allow_negative_balance);
    END IF;
    IF v_override.max_negative_limit IS NOT NULL THEN
      v_result := v_result || jsonb_build_object('max_negative_limit', v_override.max_negative_limit);
    END IF;
    IF v_override.enable_carry_forward IS NOT NULL THEN
      v_result := v_result || jsonb_build_object('enable_carry_forward', v_override.enable_carry_forward);
    END IF;
    IF v_override.max_carry_forward_limit IS NOT NULL THEN
      v_result := v_result || jsonb_build_object('max_carry_forward_limit', v_override.max_carry_forward_limit);
    END IF;
    IF v_override.carry_forward_expiry_months IS NOT NULL THEN
      v_result := v_result || jsonb_build_object('carry_forward_expiry_months', v_override.carry_forward_expiry_months);
    END IF;
    IF v_override.custom_reset_cycle IS NOT NULL THEN
      v_result := v_result || jsonb_build_object('reset_cycle', v_override.custom_reset_cycle);
    END IF;
  END IF;

  RETURN v_result;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_leave_date_constraints(p_user_id uuid, p_leave_type_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_policy JSONB;
  v_max_backdate_date DATE;
  v_min_notice_date DATE;
BEGIN
  v_policy := resolve_effective_leave_policy(p_user_id, p_leave_type_id);
  
  IF v_policy ? 'error' THEN
    RETURN jsonb_build_object('error', 'No policy configured');
  END IF;

  IF (v_policy->>'allow_backdated_leave')::boolean THEN
    v_max_backdate_date := CURRENT_DATE - (v_policy->>'max_backdate_days')::integer;
  ELSE
    v_max_backdate_date := CURRENT_DATE;
  END IF;

  IF (v_policy->>'min_notice_period_days')::integer > 0 THEN
    v_min_notice_date := CURRENT_DATE + (v_policy->>'min_notice_period_days')::integer;
  ELSE
    v_min_notice_date := CURRENT_DATE;
  END IF;

  RETURN jsonb_build_object(
    'allow_half_day', (v_policy->>'enable_half_day')::boolean,
    'allow_backdated_leave', (v_policy->>'allow_backdated_leave')::boolean,
    'max_backdate_date', v_max_backdate_date,
    'min_notice_date', v_min_notice_date,
    'min_notice_period_days', (v_policy->>'min_notice_period_days')::integer,
    'max_continuous_days', v_policy->>'max_continuous_leave_days',
    'is_enabled', (v_policy->>'is_enabled')::boolean,
    'allow_negative_balance', (v_policy->>'allow_negative_balance')::boolean,
    'max_negative_limit', (v_policy->>'max_negative_limit')::integer
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_type_supports_primary(p_code text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM distributor_types
    WHERE parent_type_code = p_code
  );
$function$;
CREATE OR REPLACE FUNCTION public.can_view_distributor(_distributor_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.distributors
    WHERE id = _distributor_id
      AND (
        -- Self: the distributor the user belongs to
        id = public.get_distributor_id_for_auth_user()
        OR
        -- Direct child: parent_id matches the user's distributor
        parent_id = public.get_distributor_id_for_auth_user()
      )
  )
$function$;
CREATE OR REPLACE FUNCTION public.push_retailer_notification(p_rule_id uuid, p_actor_user_id uuid, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rule RECORD;
  v_retailer RECORD;
  v_title text;
  v_message text;
  v_actor_name text;
  v_count integer := 0;
BEGIN
  SELECT * INTO v_rule FROM notification_rules WHERE id = p_rule_id AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rule not found or inactive';
  END IF;
  IF v_rule.receiver_type != 'retailer' THEN
    RAISE EXCEPTION 'Rule is not a retailer-targeted rule';
  END IF;

  SELECT COALESCE(full_name, username, 'System') INTO v_actor_name
  FROM profiles WHERE id = p_actor_user_id;

  FOR v_retailer IN
    SELECT r.id, r.name FROM retailers r
    WHERE r.portal_enabled = true
      AND (
        COALESCE(v_rule.retailer_target_type, 'all') = 'all'
        OR (v_rule.retailer_target_type = 'beat' AND r.beat_id::text = ANY(v_rule.retailer_target_ids))
        OR (v_rule.retailer_target_type = 'territory' AND r.territory_id::text = ANY(v_rule.retailer_target_ids))
        OR (v_rule.retailer_target_type = 'category' AND r.category = ANY(v_rule.retailer_target_ids))
        OR (v_rule.retailer_target_type = 'owner' AND r.owner_id::text = ANY(v_rule.retailer_target_ids))
      )
  LOOP
    v_title := v_rule.title_template;
    v_message := v_rule.message_template;
    v_title := REPLACE(v_title, '{user_name}', COALESCE(v_actor_name, 'Unknown'));
    v_title := REPLACE(v_title, '{module_name}', REPLACE(INITCAP(REPLACE(v_rule.source_table, '_', ' ')), ' ', ' '));
    v_title := REPLACE(v_title, '{record_name}', COALESCE(p_metadata->>'record_name', ''));
    v_title := REPLACE(v_title, '{date}', COALESCE(p_metadata->>'date', TO_CHAR(now(), 'YYYY-MM-DD')));
    v_title := REPLACE(v_title, '{scheme_name}', COALESCE(p_metadata->>'scheme_name', ''));
    v_title := REPLACE(v_title, '{scheme_type}', COALESCE(p_metadata->>'scheme_type', ''));
    v_title := REPLACE(v_title, '{retailer_name}', COALESCE(v_retailer.name, ''));
    v_message := REPLACE(v_message, '{user_name}', COALESCE(v_actor_name, 'Unknown'));
    v_message := REPLACE(v_message, '{module_name}', REPLACE(INITCAP(REPLACE(v_rule.source_table, '_', ' ')), ' ', ' '));
    v_message := REPLACE(v_message, '{record_name}', COALESCE(p_metadata->>'record_name', ''));
    v_message := REPLACE(v_message, '{date}', COALESCE(p_metadata->>'date', TO_CHAR(now(), 'YYYY-MM-DD')));
    v_message := REPLACE(v_message, '{scheme_name}', COALESCE(p_metadata->>'scheme_name', ''));
    v_message := REPLACE(v_message, '{scheme_type}', COALESCE(p_metadata->>'scheme_type', ''));
    v_message := REPLACE(v_message, '{retailer_name}', COALESCE(v_retailer.name, ''));

    INSERT INTO notifications (user_id, retailer_id, title, message, type, related_table, related_id)
    VALUES (p_actor_user_id, v_retailer.id, v_title, v_message, v_rule.notification_channel, v_rule.source_table, NULL);

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$function$;
CREATE OR REPLACE FUNCTION public.send_broadcast_notification(p_title text, p_message text, p_actor_user_id uuid, p_target_type text DEFAULT 'all'::text, p_target_ids text[] DEFAULT NULL::text[], p_portals text[] DEFAULT ARRAY['customer_portal'::text], p_field_sales_target_type text DEFAULT 'all'::text, p_field_sales_target_ids text[] DEFAULT NULL::text[], p_distributor_target_type text DEFAULT 'all'::text, p_distributor_target_ids text[] DEFAULT NULL::text[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_retailer RECORD;
  v_profile RECORD;
  v_dist_user RECORD;
  v_title TEXT;
  v_message TEXT;
  v_count INTEGER := 0;
  v_portal TEXT;
BEGIN
  FOREACH v_portal IN ARRAY p_portals
  LOOP
    -- ==================== CUSTOMER PORTAL ====================
    IF v_portal = 'customer_portal' THEN
      FOR v_retailer IN
        SELECT r.id, r.name FROM retailers r
        WHERE r.portal_enabled = true
          AND (
            COALESCE(p_target_type, 'all') = 'all'
            OR (p_target_type = 'beat' AND r.beat_id::text = ANY(p_target_ids))
            OR (p_target_type = 'territory' AND r.territory_id::text = ANY(p_target_ids))
            OR (p_target_type = 'category' AND r.category = ANY(p_target_ids))
            OR (p_target_type = 'owner' AND r.owner_id::text = ANY(p_target_ids))
          )
      LOOP
        v_title := REPLACE(p_title, '{retailer_name}', COALESCE(v_retailer.name, ''));
        v_message := REPLACE(p_message, '{retailer_name}', COALESCE(v_retailer.name, ''));

        INSERT INTO notifications (user_id, retailer_id, title, message, type, related_table, target_portal)
        VALUES (p_actor_user_id, v_retailer.id, v_title, v_message, 'broadcast', 'broadcast', 'customer_portal');

        v_count := v_count + 1;
      END LOOP;

    -- ==================== FIELD SALES APP ====================
    ELSIF v_portal = 'field_sales_app' THEN
      FOR v_profile IN
        SELECT p.id, p.full_name FROM profiles p
        WHERE (
          COALESCE(p_field_sales_target_type, 'all') = 'all'
          -- By Role: match security profile id
          OR (
            p_field_sales_target_type = 'role'
            AND EXISTS (
              SELECT 1 FROM user_profiles up
              WHERE up.user_id = p.id
              AND up.profile_id::text = ANY(p_field_sales_target_ids)
            )
          )
          -- By Territory
          OR (
            p_field_sales_target_type = 'territory'
            AND p.territories_covered && p_field_sales_target_ids
          )
          -- By Individual User
          OR (
            p_field_sales_target_type = 'user'
            AND p.id::text = ANY(p_field_sales_target_ids)
          )
        )
        -- Exclude distributor portal users
        AND NOT EXISTS (
          SELECT 1 FROM distributor_users du WHERE du.auth_user_id = p.id
        )
      LOOP
        v_title := REPLACE(p_title, '{user_name}', COALESCE(v_profile.full_name, ''));
        v_message := REPLACE(p_message, '{user_name}', COALESCE(v_profile.full_name, ''));

        INSERT INTO notifications (user_id, title, message, type, related_table, target_portal)
        VALUES (v_profile.id, v_title, v_message, 'broadcast', 'broadcast', 'field_sales_app');

        v_count := v_count + 1;
      END LOOP;

    -- ==================== DISTRIBUTOR PORTAL ====================
    ELSIF v_portal = 'distributor_portal' THEN
      FOR v_dist_user IN
        SELECT du.auth_user_id, du.full_name, du.distributor_id
        FROM distributor_users du
        WHERE du.auth_user_id IS NOT NULL
          AND du.is_active = true
          AND (
            COALESCE(p_distributor_target_type, 'all') = 'all'
            -- By Distributor Type
            OR (
              p_distributor_target_type = 'type'
              AND EXISTS (
                SELECT 1 FROM distributors d
                WHERE d.id = du.distributor_id
                AND d.type_id::text = ANY(p_distributor_target_ids)
              )
            )
            -- By Specific Distributor
            OR (
              p_distributor_target_type = 'specific'
              AND du.distributor_id::text = ANY(p_distributor_target_ids)
            )
            -- By Parent (include parent + all children)
            OR (
              p_distributor_target_type = 'parent'
              AND (
                du.distributor_id::text = ANY(p_distributor_target_ids)
                OR EXISTS (
                  SELECT 1 FROM distributors d
                  WHERE d.id = du.distributor_id
                  AND d.parent_id::text = ANY(p_distributor_target_ids)
                )
              )
            )
          )
      LOOP
        v_title := REPLACE(p_title, '{user_name}', COALESCE(v_dist_user.full_name, ''));
        v_message := REPLACE(p_message, '{user_name}', COALESCE(v_dist_user.full_name, ''));

        INSERT INTO notifications (user_id, title, message, type, related_table, target_portal)
        VALUES (v_dist_user.auth_user_id, v_title, v_message, 'broadcast', 'broadcast', 'distributor_portal');

        v_count := v_count + 1;
      END LOOP;
    END IF;
  END LOOP;

  -- Log the broadcast
  INSERT INTO broadcast_notification_log (title, message, target_type, target_ids, sent_count, sent_by, target_portals)
  VALUES (p_title, p_message, p_target_type, p_target_ids, v_count, p_actor_user_id, p_portals);

  RETURN v_count;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_order_status_from_delivery_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF OLD.delivery_status IS DISTINCT FROM NEW.delivery_status THEN
    CASE NEW.delivery_status
      WHEN 'in_packing_list' THEN
        NEW.status := 'processing';
      WHEN 'dispatched' THEN
        NEW.status := 'dispatched';
        -- Auto-create notification for customer portal
        -- related_id is uuid, so pass NEW.id directly (not NEW.id::text)
        INSERT INTO public.notifications (retailer_id, title, message, type, related_table, related_id, target_portal)
        VALUES (
          NEW.retailer_id,
          'Order Out for Delivery',
          'Your order #' || COALESCE(NEW.invoice_number, LEFT(NEW.id::text, 8)) || ' is out for delivery. Please keep the payment ready.',
          'order_status',
          'orders',
          NEW.id,
          'customer_portal'
        );
      WHEN 'delivered' THEN
        NEW.status := 'delivered';
      ELSE
        NULL;
    END CASE;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_retailer_unsorted_states()
 RETURNS TABLE(state text, count bigint)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT state, COUNT(*) as count
  FROM retailer_external_unsorted
  WHERE state IS NOT NULL AND state != ''
  GROUP BY state
  ORDER BY state;
$function$;
CREATE OR REPLACE FUNCTION public.get_retailer_unsorted_districts(p_state text)
 RETURNS TABLE(district text, count bigint)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT district, COUNT(*) as count
  FROM retailer_external_unsorted
  WHERE state = p_state
    AND district IS NOT NULL AND district != ''
  GROUP BY district
  ORDER BY district;
$function$;
CREATE OR REPLACE FUNCTION public.get_retailer_unsorted_cities(p_state text, p_district text)
 RETURNS TABLE(city text, count bigint)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT city, COUNT(*) as count
  FROM retailer_external_unsorted
  WHERE state = p_state
    AND district = p_district
    AND city IS NOT NULL AND city != ''
  GROUP BY city
  ORDER BY city;
$function$;
CREATE OR REPLACE FUNCTION public.release_batch_reservation(p_batch_id uuid, p_qty integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_batch RECORD;
BEGIN
  SELECT id, distributor_id, product_id, reserved_qty
  INTO v_batch
  FROM inventory_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch not found: %', p_batch_id;
  END IF;

  UPDATE inventory_batches
  SET reserved_qty = GREATEST(0, reserved_qty - p_qty),
      available_qty = available_qty + p_qty
  WHERE id = p_batch_id;

  -- Update summary: only touch reserved_quantity (available_quantity is generated)
  UPDATE distributor_inventory
  SET reserved_quantity = GREATEST(0, COALESCE(reserved_quantity, 0) - p_qty)
  WHERE distributor_id = v_batch.distributor_id
    AND product_id = v_batch.product_id;
END;
$function$;
CREATE OR REPLACE FUNCTION public.dispatch_batch_stock(p_distributor_id uuid, p_product_id uuid, p_batch_id uuid, p_qty integer, p_packing_list_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_batch RECORD;
  v_product_name TEXT;
  v_wh_id UUID;
BEGIN
  SELECT id, reserved_qty, batch_no, warehouse_id
  INTO v_batch
  FROM inventory_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch not found: %', p_batch_id;
  END IF;

  IF v_batch.reserved_qty < p_qty THEN
    RAISE EXCEPTION 'Insufficient reserved stock in batch %: has %, needs %',
      v_batch.batch_no, v_batch.reserved_qty, p_qty;
  END IF;

  v_wh_id := v_batch.warehouse_id;

  UPDATE inventory_batches
  SET reserved_qty = reserved_qty - p_qty
  WHERE id = p_batch_id;

  -- Deduct from summary (available_quantity is generated, don't touch it)
  UPDATE distributor_inventory
  SET quantity = GREATEST(0, quantity - p_qty),
      reserved_quantity = GREATEST(0, COALESCE(reserved_quantity, 0) - p_qty)
  WHERE distributor_id = p_distributor_id
    AND product_id = p_product_id;

  SELECT name INTO v_product_name FROM products WHERE id = p_product_id;

  -- Insert ledger entry with warehouse_id (NOT NULL column)
  INSERT INTO distributor_inventory_transactions (
    distributor_id, product_id, product_name, transaction_type,
    quantity, reference_type, reference_id, notes, warehouse_id, batch_number
  ) VALUES (
    p_distributor_id, p_product_id, v_product_name, 'DISPATCH',
    p_qty, 'packing_list', p_packing_list_id,
    'Batch ' || v_batch.batch_no || ' dispatched', v_wh_id, v_batch.batch_no
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.calc_transaction_balance()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_prev_balance INTEGER;
  v_delta        INTEGER;
BEGIN
  SELECT running_balance INTO v_prev_balance
  FROM public.distributor_inventory_transactions
  WHERE distributor_id = NEW.distributor_id
    AND product_id = NEW.product_id
    AND COALESCE(warehouse_id::text, '') = COALESCE(NEW.warehouse_id::text, '')
    AND seq < NEW.seq
  ORDER BY seq DESC
  LIMIT 1;

  v_delta := public.ledger_movement(NEW.transaction_type, NEW.balance_qty, NEW.notes);

  NEW.running_balance := COALESCE(v_prev_balance, 0) + v_delta;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.preview_inventory_allocation(p_distributor_id uuid, p_product_id uuid, p_required_qty integer, p_strategy text DEFAULT 'FEFO'::text, p_warehouse_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_batch RECORD;
  v_remaining INTEGER := p_required_qty;
  v_alloc_qty INTEGER;
  v_allocations JSONB := '[]'::JSONB;
  v_total_allocated INTEGER := 0;
  v_available INTEGER;
BEGIN
  FOR v_batch IN
    SELECT id, batch_no, expiry_date, quantity, reserved_qty
    FROM inventory_batches
    WHERE distributor_id = p_distributor_id
      AND product_id = p_product_id
      AND (quantity - reserved_qty) > 0
      AND (expiry_date IS NULL OR expiry_date > CURRENT_DATE)
      AND (p_warehouse_id IS NULL OR warehouse_id = p_warehouse_id)
    ORDER BY
      CASE WHEN p_strategy = 'FEFO' THEN expiry_date END ASC NULLS LAST,
      CASE WHEN p_strategy = 'FIFO' THEN created_at END ASC,
      CASE WHEN p_strategy = 'LIFO' THEN created_at END DESC
  LOOP
    EXIT WHEN v_remaining <= 0;

    v_available := v_batch.quantity - v_batch.reserved_qty;
    v_alloc_qty := LEAST(v_available, v_remaining);

    v_allocations := v_allocations || jsonb_build_object(
      'batch_id', v_batch.id,
      'batch_no', v_batch.batch_no,
      'expiry_date', v_batch.expiry_date,
      'allocated_qty', v_alloc_qty,
      'available_qty', v_available
    );

    v_total_allocated := v_total_allocated + v_alloc_qty;
    v_remaining := v_remaining - v_alloc_qty;
  END LOOP;

  RETURN jsonb_build_object(
    'allocations', v_allocations,
    'total_allocated', v_total_allocated,
    'shortfall_qty', GREATEST(0, v_remaining)
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.release_all_packing_list_reservations(p_packing_list_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rec RECORD;
  v_total_released INTEGER := 0;
  v_dist_id UUID;
  v_release_qty INTEGER;
  v_product_releases JSONB := '{}'::JSONB;
BEGIN
  SELECT distributor_id INTO v_dist_id
  FROM packing_lists
  WHERE id = p_packing_list_id;

  IF v_dist_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Packing list not found');
  END IF;

  FOR v_rec IN
    SELECT plib.id AS plib_id, plib.batch_id, plib.allocated_qty, plib.picked_qty,
           pli.product_id
    FROM packing_list_item_batches plib
    JOIN packing_list_items pli ON pli.id = plib.packing_list_item_id
    WHERE pli.packing_list_id = p_packing_list_id
      AND plib.allocated_qty > COALESCE(plib.picked_qty, 0)
    FOR UPDATE OF plib
  LOOP
    v_release_qty := v_rec.allocated_qty - COALESCE(v_rec.picked_qty, 0);

    UPDATE inventory_batches
    SET available_qty = available_qty + v_release_qty,
        reserved_qty = GREATEST(0, reserved_qty - v_release_qty)
    WHERE id = v_rec.batch_id;

    IF v_product_releases ? v_rec.product_id::text THEN
      v_product_releases := jsonb_set(
        v_product_releases,
        ARRAY[v_rec.product_id::text],
        to_jsonb((v_product_releases->>v_rec.product_id::text)::integer + v_release_qty)
      );
    ELSE
      v_product_releases := jsonb_set(
        v_product_releases,
        ARRAY[v_rec.product_id::text],
        to_jsonb(v_release_qty)
      );
    END IF;

    v_total_released := v_total_released + v_release_qty;

    UPDATE packing_list_item_batches
    SET allocated_qty = COALESCE(picked_qty, 0)
    WHERE id = v_rec.plib_id;
  END LOOP;

  FOR v_rec IN
    SELECT key::uuid AS product_id, value::integer AS released_qty
    FROM jsonb_each_text(v_product_releases)
  LOOP
    UPDATE distributor_inventory
    SET reserved_quantity = GREATEST(0, COALESCE(reserved_quantity, 0) - v_rec.released_qty)
    WHERE distributor_id = v_dist_id
      AND product_id = v_rec.product_id;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'total_released', v_total_released
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_state_analytics()
 RETURNS TABLE(state_name text, total_districts bigint, total_pincodes bigint, total_retailers bigint, converted_retailers bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT 
    p.statename AS state_name,
    COUNT(DISTINCT p.district) AS total_districts,
    COUNT(DISTINCT p.pincode) AS total_pincodes,
    COALESCE(r.total, 0) AS total_retailers,
    COALESCE(r.converted, 0) AS converted_retailers
  FROM (
    SELECT DISTINCT statename, district, pincode 
    FROM pincode_master 
    WHERE statename IS NOT NULL AND statename != '' AND statename != 'NA'
  ) p
  LEFT JOIN (
    SELECT 
      regexp_replace(UPPER(TRIM(state)), '\s*&\s*', ' AND ', 'g') AS state_norm,
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE is_converted = true) AS converted
    FROM retailer_external_db
    WHERE state IS NOT NULL AND TRIM(state) != ''
    GROUP BY regexp_replace(UPPER(TRIM(state)), '\s*&\s*', ' AND ', 'g')
  ) r ON regexp_replace(UPPER(TRIM(p.statename)), '\s*&\s*', ' AND ', 'g') = r.state_norm
  GROUP BY p.statename, r.total, r.converted
  ORDER BY p.statename;
$function$;
CREATE OR REPLACE FUNCTION public.get_unsorted_state_analytics()
 RETURNS TABLE(state_name text, total_districts bigint, total_pincodes bigint, total_retailers bigint, converted_retailers bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT 
    UPPER(TRIM(state)) AS state_name,
    COUNT(DISTINCT district),
    COUNT(DISTINCT pincode),
    COUNT(*),
    COUNT(*) FILTER (WHERE is_converted = true)
  FROM retailer_external_unsorted
  WHERE state IS NOT NULL AND TRIM(state) != ''
  GROUP BY UPPER(TRIM(state))
  ORDER BY 1;
$function$;
CREATE OR REPLACE FUNCTION public.cancel_packing_list_reservations(p_packing_list_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rec RECORD;
  v_total_released NUMERIC := 0;
  v_dist_id UUID;
  v_release_qty NUMERIC;
  v_status TEXT;
  v_order_type TEXT;
BEGIN
  SELECT distributor_id, status, order_type
  INTO v_dist_id, v_status, v_order_type
  FROM packing_lists
  WHERE id = p_packing_list_id;

  IF v_dist_id IS NULL AND v_status IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Packing list not found');
  END IF;

  IF v_status = 'cancelled' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Already cancelled');
  END IF;

  -- Release all batch reservations
  FOR v_rec IN
    SELECT plib.id AS plib_id, plib.batch_id, plib.allocated_qty, plib.picked_qty,
           pli.product_id
    FROM packing_list_item_batches plib
    JOIN packing_list_items pli ON pli.id = plib.packing_list_item_id
    WHERE pli.packing_list_id = p_packing_list_id
    FOR UPDATE OF plib
  LOOP
    v_release_qty := v_rec.allocated_qty;

    IF v_release_qty > 0 THEN
      UPDATE inventory_batches
      SET reserved_qty = GREATEST(0, reserved_qty - v_release_qty)
      WHERE id = v_rec.batch_id;

      v_total_released := v_total_released + v_release_qty;
    END IF;
  END LOOP;

  -- Update distributor_inventory by recalculating from batches
  IF v_dist_id IS NOT NULL THEN
    UPDATE distributor_inventory di
    SET reserved_quantity = COALESCE((
      SELECT SUM(ib.reserved_qty) FROM inventory_batches ib
      WHERE ib.distributor_id = di.distributor_id AND ib.product_id = di.product_id
        AND (di.warehouse_id IS NULL OR ib.warehouse_id = di.warehouse_id)
    ), 0)
    WHERE di.distributor_id = v_dist_id
      AND di.product_id IN (SELECT DISTINCT pli.product_id FROM packing_list_items pli WHERE pli.packing_list_id = p_packing_list_id);
  END IF;

  -- Reset backorder_qty on source order items
  FOR v_rec IN
    SELECT plis.order_item_id
    FROM packing_list_item_sources plis
    JOIN packing_list_items pli ON pli.id = plis.packing_list_item_id
    WHERE pli.packing_list_id = p_packing_list_id AND plis.order_item_id IS NOT NULL
  LOOP
    UPDATE order_items SET backorder_qty = 0 WHERE id = v_rec.order_item_id;
    UPDATE primary_order_items SET backorder_qty = 0 WHERE id = v_rec.order_item_id;
  END LOOP;

  -- Update packing list status to cancelled
  UPDATE packing_lists
  SET status = 'cancelled', updated_at = now()
  WHERE id = p_packing_list_id;

  -- Reset linked orders
  IF v_order_type = 'primary' THEN
    UPDATE primary_orders
    SET packing_list_id = NULL, status = 'confirmed'
    WHERE packing_list_id = p_packing_list_id AND status != 'delivered';
  ELSE
    UPDATE orders
    SET packing_list_id = NULL, delivery_status = 'pending', updated_at = now()
    WHERE packing_list_id = p_packing_list_id AND delivery_status != 'delivered';
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'total_released', v_total_released,
    'status', 'cancelled'
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.delete_packing_list_atomic(p_packing_list_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pl record;
  v_batch record;
  v_total_released numeric := 0;
  v_rec record;
BEGIN
  SELECT * INTO v_pl FROM packing_lists WHERE id = p_packing_list_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Packing list not found'); END IF;
  IF v_pl.status != 'draft' THEN RETURN jsonb_build_object('success', false, 'error', 'Can only delete draft packing lists'); END IF;

  FOR v_batch IN
    SELECT plib.batch_id, plib.allocated_qty
    FROM packing_list_item_batches plib
    JOIN packing_list_items pli ON pli.id = plib.packing_list_item_id
    WHERE pli.packing_list_id = p_packing_list_id
  LOOP
    UPDATE inventory_batches
    SET reserved_qty = GREATEST(0, reserved_qty - v_batch.allocated_qty)
    WHERE id = v_batch.batch_id;
    v_total_released := v_total_released + v_batch.allocated_qty;
  END LOOP;

  IF v_pl.distributor_id IS NOT NULL THEN
    UPDATE distributor_inventory di
    SET reserved_quantity = COALESCE((
      SELECT SUM(ib.reserved_qty) FROM inventory_batches ib
      WHERE ib.distributor_id = di.distributor_id AND ib.product_id = di.product_id
        AND (di.warehouse_id IS NULL OR ib.warehouse_id = di.warehouse_id)
    ), 0)
    WHERE di.distributor_id = v_pl.distributor_id
      AND di.product_id IN (SELECT DISTINCT pli.product_id FROM packing_list_items pli WHERE pli.packing_list_id = p_packing_list_id);
  END IF;

  -- Reset backorder_qty on source order items
  FOR v_rec IN
    SELECT plis.order_item_id
    FROM packing_list_item_sources plis
    JOIN packing_list_items pli ON pli.id = plis.packing_list_item_id
    WHERE pli.packing_list_id = p_packing_list_id AND plis.order_item_id IS NOT NULL
  LOOP
    UPDATE order_items SET backorder_qty = 0 WHERE id = v_rec.order_item_id;
    UPDATE primary_order_items SET backorder_qty = 0 WHERE id = v_rec.order_item_id;
  END LOOP;

  UPDATE orders SET packing_list_id = NULL, delivery_date = NULL, delivery_status = 'pending' WHERE packing_list_id = p_packing_list_id;
  UPDATE primary_orders SET packing_list_id = NULL, status = 'confirmed' WHERE packing_list_id = p_packing_list_id;
  DELETE FROM packing_lists WHERE id = p_packing_list_id;

  RETURN jsonb_build_object('success', true, 'total_released', v_total_released);
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_picking_atomic(p_batch_row_id uuid, p_picked_qty numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pli_id UUID;
  v_total_picked NUMERIC;
  v_total_allocated NUMERIC;
  v_short_qty NUMERIC;
BEGIN
  -- Update the batch row
  UPDATE packing_list_item_batches
  SET picked_qty = p_picked_qty
  WHERE id = p_batch_row_id
  RETURNING packing_list_item_id INTO v_pli_id;

  IF v_pli_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Batch row not found');
  END IF;

  -- Sum all batches for the parent item
  SELECT COALESCE(SUM(picked_qty), 0), COALESCE(SUM(allocated_qty), 0)
  INTO v_total_picked, v_total_allocated
  FROM packing_list_item_batches
  WHERE packing_list_item_id = v_pli_id;

  v_short_qty := GREATEST(0, v_total_allocated - v_total_picked);

  -- Update parent item
  UPDATE packing_list_items
  SET picked_qty = v_total_picked, short_qty = v_short_qty
  WHERE id = v_pli_id;

  RETURN jsonb_build_object('success', true, 'total_picked', v_total_picked, 'short_qty', v_short_qty);
END;
$function$;
CREATE OR REPLACE FUNCTION public.release_shortfall_on_packed(p_packing_list_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rec RECORD;
  v_total_released NUMERIC := 0;
  v_shortfall NUMERIC;
  v_dist_id UUID;
BEGIN
  SELECT distributor_id INTO v_dist_id FROM packing_lists WHERE id = p_packing_list_id;

  FOR v_rec IN
    SELECT plib.id, plib.batch_id, plib.allocated_qty, plib.picked_qty, pli.product_id
    FROM packing_list_item_batches plib
    JOIN packing_list_items pli ON pli.id = plib.packing_list_item_id
    WHERE pli.packing_list_id = p_packing_list_id
  LOOP
    v_shortfall := v_rec.allocated_qty - COALESCE(v_rec.picked_qty, 0);
    IF v_shortfall > 0 THEN
      -- Release unpicked reserved stock
      UPDATE inventory_batches
      SET reserved_qty = GREATEST(0, reserved_qty - v_shortfall)
      WHERE id = v_rec.batch_id;

      -- Reduce allocated to match picked
      UPDATE packing_list_item_batches
      SET allocated_qty = COALESCE(picked_qty, 0)
      WHERE id = v_rec.id;

      v_total_released := v_total_released + v_shortfall;
    END IF;
  END LOOP;

  -- Recalculate distributor_inventory
  IF v_dist_id IS NOT NULL THEN
    UPDATE distributor_inventory di
    SET reserved_quantity = COALESCE((
      SELECT SUM(ib.reserved_qty) FROM inventory_batches ib
      WHERE ib.distributor_id = di.distributor_id AND ib.product_id = di.product_id
        AND (di.warehouse_id IS NULL OR ib.warehouse_id = di.warehouse_id)
    ), 0)
    WHERE di.distributor_id = v_dist_id
      AND di.product_id IN (SELECT DISTINCT pli.product_id FROM packing_list_items pli WHERE pli.packing_list_id = p_packing_list_id);
  END IF;

  RETURN jsonb_build_object('success', true, 'total_released', v_total_released);
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_inventory_batch_quantity()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- If quantity is not provided (0 or NULL) but available_qty is, derive quantity
  IF (NEW.quantity IS NULL OR NEW.quantity = 0) AND COALESCE(NEW.available_qty, 0) > 0 THEN
    NEW.quantity := COALESCE(NEW.available_qty, 0) + COALESCE(NEW.reserved_qty, 0);
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.create_packing_list_atomic(p_order_ids uuid[], p_items jsonb, p_delivery_date date, p_distributor_id uuid, p_order_type text DEFAULT 'secondary'::text, p_total_value numeric DEFAULT 0, p_warehouse_id uuid DEFAULT NULL::uuid, p_batch_allocations jsonb DEFAULT NULL::jsonb, p_strategy text DEFAULT 'FEFO'::text, p_sources jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_packing_list_id uuid;
  v_packing_list_number text;
  v_item jsonb;
  v_pl_item_id uuid;
  v_alloc jsonb;
  v_batch record;
  v_remaining numeric;
  v_alloc_qty numeric;
  v_source jsonb;
  v_total_items integer := 0;
  v_manual_batch jsonb;
  v_already_assigned text;
  v_available numeric;
  v_total_shortfall numeric := 0;
  v_uom_id uuid;
  v_uom_code text;
  v_conv numeric;
  v_qty numeric;
  v_base_qty numeric;
BEGIN
  -- IDEMPOTENCY CHECK
  IF p_order_type = 'secondary' THEN
    SELECT string_agg(o.id::text, ', ') INTO v_already_assigned
    FROM orders o WHERE o.id = ANY(p_order_ids) AND o.packing_list_id IS NOT NULL;
  ELSE
    SELECT string_agg(po.id::text, ', ') INTO v_already_assigned
    FROM primary_orders po WHERE po.id = ANY(p_order_ids) AND po.packing_list_id IS NOT NULL;
  END IF;

  IF v_already_assigned IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Orders already allocated to a packing list: ' || v_already_assigned);
  END IF;

  v_packing_list_number := 'PL-' || to_char(now(), 'YYYYMMDD') || '-' || lpad(floor(random() * 10000)::text, 4, '0');

  INSERT INTO packing_lists (
    packing_list_number, delivery_date, distributor_id, status, order_type,
    total_items, total_value, warehouse_id, created_by
  ) VALUES (
    v_packing_list_number, p_delivery_date, p_distributor_id, 'draft', p_order_type,
    0, p_total_value, p_warehouse_id, auth.uid()
  ) RETURNING id INTO v_packing_list_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_qty     := (v_item->>'quantity')::numeric;
    v_uom_id  := NULLIF(v_item->>'uom_id', '')::uuid;
    v_uom_code:= NULLIF(v_item->>'uom_code', '');
    v_conv    := NULLIF(v_item->>'conversion_to_base', '')::numeric;

    -- base_qty: prefer client value, then conv*qty, then qty
    IF (v_item ? 'base_qty') AND NULLIF(v_item->>'base_qty','') IS NOT NULL THEN
      v_base_qty := (v_item->>'base_qty')::numeric;
    ELSIF v_conv IS NOT NULL AND v_conv > 0 THEN
      v_base_qty := v_qty * v_conv;
    ELSE
      v_base_qty := v_qty;
    END IF;

    INSERT INTO packing_list_items (
      packing_list_id, product_id, product_name, unit, ordered_qty, picked_qty, short_qty,
      uom_id, uom_code, conversion_to_base, base_qty
    ) VALUES (
      v_packing_list_id, (v_item->>'product_id')::uuid, v_item->>'product_name',
      v_item->>'unit', v_qty, 0, 0,
      v_uom_id, v_uom_code, v_conv, v_base_qty
    ) RETURNING id INTO v_pl_item_id;

    v_total_items := v_total_items + COALESCE(v_qty, 0)::integer;

    IF p_batch_allocations IS NOT NULL THEN
      FOR v_alloc IN SELECT * FROM jsonb_array_elements(p_batch_allocations)
      LOOP
        IF (v_alloc->>'product_id') = (v_item->>'product_id') THEN
          IF v_alloc->'manual_batches' IS NOT NULL AND jsonb_array_length(v_alloc->'manual_batches') > 0 THEN
            -- MANUAL ALLOCATION
            FOR v_manual_batch IN SELECT * FROM jsonb_array_elements(v_alloc->'manual_batches')
            LOOP
              v_alloc_qty := (v_manual_batch->>'allocate_qty')::numeric;
              IF v_alloc_qty <= 0 THEN CONTINUE; END IF;

              SELECT * INTO v_batch FROM inventory_batches
              WHERE id = (v_manual_batch->>'batch_id')::uuid FOR UPDATE SKIP LOCKED;

              IF NOT FOUND THEN RAISE EXCEPTION 'Batch % not found or locked', v_manual_batch->>'batch_id'; END IF;

              v_available := COALESCE(v_batch.available_qty, v_batch.quantity - COALESCE(v_batch.reserved_qty, 0));
              IF v_available < v_alloc_qty THEN
                RAISE EXCEPTION 'Batch % insufficient stock: avail %, need %', v_batch.batch_no, v_available, v_alloc_qty;
              END IF;
              IF v_batch.expiry_date IS NOT NULL AND v_batch.expiry_date < CURRENT_DATE THEN
                RAISE EXCEPTION 'Batch % is expired', v_batch.batch_no;
              END IF;

              UPDATE inventory_batches
              SET reserved_qty = COALESCE(reserved_qty, 0) + v_alloc_qty,
                  available_qty = GREATEST(0, COALESCE(available_qty, quantity) - v_alloc_qty)
              WHERE id = v_batch.id;

              UPDATE distributor_inventory
              SET reserved_quantity = COALESCE(reserved_quantity, 0) + v_alloc_qty
              WHERE distributor_id = p_distributor_id AND product_id = (v_item->>'product_id')::uuid
                AND (p_warehouse_id IS NULL OR warehouse_id = p_warehouse_id);

              INSERT INTO packing_list_item_batches (packing_list_item_id, batch_id, batch_number, expiry_date, allocated_qty, picked_qty)
              VALUES (v_pl_item_id, v_batch.id, v_batch.batch_no, v_batch.expiry_date, v_alloc_qty, 0);
            END LOOP;
          ELSE
            -- AUTO ALLOCATION (FEFO/FIFO/LIFO)
            v_remaining := (v_alloc->>'required_qty')::numeric;
            FOR v_batch IN
              SELECT * FROM inventory_batches
              WHERE distributor_id = p_distributor_id AND product_id = (v_item->>'product_id')::uuid
                AND (p_warehouse_id IS NULL OR warehouse_id = p_warehouse_id)
                AND COALESCE(available_qty, quantity - COALESCE(reserved_qty, 0)) > 0
                AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
              ORDER BY
                CASE WHEN p_strategy = 'FEFO' THEN expiry_date END ASC NULLS LAST,
                CASE WHEN p_strategy = 'FIFO' THEN created_at END ASC,
                CASE WHEN p_strategy = 'LIFO' THEN created_at END DESC
              FOR UPDATE SKIP LOCKED
            LOOP
              EXIT WHEN v_remaining <= 0;
              v_available := COALESCE(v_batch.available_qty, v_batch.quantity - COALESCE(v_batch.reserved_qty, 0));
              v_alloc_qty := LEAST(v_remaining, v_available);

              UPDATE inventory_batches
              SET reserved_qty = COALESCE(reserved_qty, 0) + v_alloc_qty,
                  available_qty = GREATEST(0, COALESCE(available_qty, quantity) - v_alloc_qty)
              WHERE id = v_batch.id;

              UPDATE distributor_inventory
              SET reserved_quantity = COALESCE(reserved_quantity, 0) + v_alloc_qty
              WHERE distributor_id = p_distributor_id AND product_id = (v_item->>'product_id')::uuid
                AND (p_warehouse_id IS NULL OR warehouse_id = p_warehouse_id);

              INSERT INTO packing_list_item_batches (packing_list_item_id, batch_id, batch_number, expiry_date, allocated_qty, picked_qty)
              VALUES (v_pl_item_id, v_batch.id, v_batch.batch_no, v_batch.expiry_date, v_alloc_qty, 0);

              v_remaining := v_remaining - v_alloc_qty;
            END LOOP;

            IF v_remaining > 0 THEN
              v_total_shortfall := v_total_shortfall + v_remaining;
              UPDATE packing_list_items SET short_qty = v_remaining WHERE id = v_pl_item_id;
            END IF;
          END IF;
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  UPDATE packing_lists SET total_items = v_total_items WHERE id = v_packing_list_id;

  IF p_order_type = 'secondary' THEN
    UPDATE orders SET packing_list_id = v_packing_list_id, delivery_date = p_delivery_date, delivery_status = 'in_packing_list'
    WHERE id = ANY(p_order_ids);
  ELSE
    UPDATE primary_orders SET packing_list_id = v_packing_list_id, status = 'allocated'
    WHERE id = ANY(p_order_ids);
  END IF;

  IF p_sources IS NOT NULL THEN
    FOR v_source IN SELECT * FROM jsonb_array_elements(p_sources)
    LOOP
      DECLARE
        v_src_pl_item_id uuid;
        v_src_order_item_id uuid;
      BEGIN
        SELECT id INTO v_src_pl_item_id FROM packing_list_items
        WHERE packing_list_id = v_packing_list_id AND product_id = (v_source->>'product_id')::uuid LIMIT 1;

        IF v_source->>'order_item_id' IS NOT NULL AND v_source->>'order_item_id' != '' THEN
          v_src_order_item_id := (v_source->>'order_item_id')::uuid;
        ELSE
          IF p_order_type = 'secondary' THEN
            SELECT oi.id INTO v_src_order_item_id FROM order_items oi
            WHERE oi.order_id = (v_source->>'order_id')::uuid AND oi.product_id = (v_source->>'product_id')::uuid LIMIT 1;
          ELSE
            SELECT poi.id INTO v_src_order_item_id FROM primary_order_items poi
            WHERE poi.order_id = (v_source->>'order_id')::uuid AND poi.product_id = (v_source->>'product_id')::uuid LIMIT 1;
          END IF;
        END IF;

        IF v_src_pl_item_id IS NOT NULL THEN
          INSERT INTO packing_list_item_sources (packing_list_item_id, order_id, order_item_id, product_id, allocated_qty)
          VALUES (v_src_pl_item_id, (v_source->>'order_id')::uuid, v_src_order_item_id, (v_source->>'product_id')::uuid, COALESCE((v_source->>'allocated_qty')::numeric, 0));

          IF (v_source->>'backorder_qty') IS NOT NULL AND (v_source->>'backorder_qty')::numeric > 0 THEN
            IF p_order_type = 'secondary' AND v_src_order_item_id IS NOT NULL THEN
              UPDATE order_items SET backorder_qty = (v_source->>'backorder_qty')::numeric WHERE id = v_src_order_item_id;
            ELSIF p_order_type = 'primary' AND v_src_order_item_id IS NOT NULL THEN
              UPDATE primary_order_items SET backorder_qty = (v_source->>'backorder_qty')::numeric WHERE id = v_src_order_item_id;
            END IF;
          END IF;
        END IF;
      END;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'packing_list_id', v_packing_list_id,
    'packing_list_number', v_packing_list_number,
    'total_items', v_total_items,
    'total_shortfall', v_total_shortfall
  );

EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$;
CREATE OR REPLACE FUNCTION public.enforce_single_base_per_product()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_count integer;
  v_product_id uuid;
BEGIN
  -- For each affected product, count base rows
  IF TG_OP = 'DELETE' THEN
    v_product_id := OLD.product_id;
  ELSE
    v_product_id := NEW.product_id;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.product_uom_mapping
  WHERE product_id = v_product_id AND is_base = true;

  IF v_count > 1 THEN
    RAISE EXCEPTION 'Product % cannot have more than one base unit (found %)', v_product_id, v_count;
  END IF;

  RETURN NULL;
END;
$function$;
CREATE OR REPLACE FUNCTION public.enforce_category_match()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_base_category text;
  v_new_category text;
BEGIN
  SELECT m.category INTO v_new_category
  FROM public.uom_master m WHERE m.id = NEW.uom_id;

  SELECT m.category INTO v_base_category
  FROM public.product_uom_mapping p
  JOIN public.uom_master m ON m.id = p.uom_id
  WHERE p.product_id = NEW.product_id AND p.is_base = true
    AND p.id <> NEW.id
  LIMIT 1;

  -- Allow Quantity-category packaging units (PIECE / BOX / STRIP / CARTON)
  -- on Weight or Volume products. A 100g pouch is physically a PIECE that
  -- weighs 100g — the conversion_to_base column already encodes that.
  IF v_base_category IS NOT NULL
     AND v_new_category <> v_base_category
     AND v_new_category <> 'Quantity' THEN
    RAISE EXCEPTION 'Unit category % does not match product base category %', v_new_category, v_base_category;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_user_type(p_user_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_distributor boolean := false;
  v_is_field boolean := false;
BEGIN
  -- Distributor identity: row in distributor_users linked via auth_user_id, active
  SELECT EXISTS (
    SELECT 1 FROM public.distributor_users
    WHERE auth_user_id = p_user_id
      AND is_active = true
  ) INTO v_is_distributor;

  -- Field-sales identity: row in user_profiles with an assigned security profile
  -- NOTE: the column is profile_id (FK -> security_profiles.id), NOT security_profile_id
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE user_id = p_user_id
      AND profile_id IS NOT NULL
  ) INTO v_is_field;

  IF v_is_distributor AND v_is_field THEN
    RETURN 'both';
  ELSIF v_is_distributor THEN
    RETURN 'distributor';
  ELSIF v_is_field THEN
    RETURN 'field_sales';
  ELSE
    RETURN 'none';
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.generate_system_batch_code(p_warehouse_id uuid, p_product_id uuid, p_date date DEFAULT CURRENT_DATE)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_wh_code text;
  v_prod_code text;
  v_date_part text;
  v_prefix text;
  v_seq int;
  v_code text;
BEGIN
  SELECT COALESCE(NULLIF(TRIM(code), ''), 'WH') INTO v_wh_code
  FROM public.warehouses WHERE id = p_warehouse_id;
  IF v_wh_code IS NULL THEN v_wh_code := 'WH'; END IF;

  SELECT COALESCE(NULLIF(TRIM(sku), ''), 'PRD') INTO v_prod_code
  FROM public.products WHERE id = p_product_id;
  IF v_prod_code IS NULL THEN v_prod_code := 'PRD'; END IF;

  v_date_part := to_char(p_date, 'YYMMDD');
  v_prefix := v_wh_code || '-' || v_date_part || '-' || v_prod_code || '-';

  -- Find max sequence with this prefix in this wh+product
  SELECT COALESCE(MAX(
    CAST(NULLIF(regexp_replace(system_batch_code, '^' || v_prefix, ''), '') AS int)
  ), 0)
  INTO v_seq
  FROM public.inventory_batches
  WHERE warehouse_id = p_warehouse_id
    AND product_id = p_product_id
    AND system_batch_code LIKE v_prefix || '%'
    AND system_batch_code ~ ('^' || v_prefix || '[0-9]+$');

  v_seq := v_seq + 1;
  v_code := v_prefix || lpad(v_seq::text, 3, '0');
  RETURN v_code;
END;
$function$;
CREATE OR REPLACE FUNCTION public.to_base_qty(p_product_id uuid, p_qty numeric, p_uom_code text)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_factor numeric;
BEGIN
  IF p_uom_code IS NULL OR p_qty IS NULL THEN
    RETURN p_qty;
  END IF;

  SELECT pum.conversion_to_base INTO v_factor
  FROM public.product_uom_mapping pum
  JOIN public.uom_master um ON um.id = pum.uom_id
  WHERE pum.product_id = p_product_id
    AND upper(um.code) = upper(p_uom_code)
    AND COALESCE(pum.is_active, true) = true
  LIMIT 1;

  IF v_factor IS NULL OR v_factor <= 0 THEN
    -- Safe fallback: treat as already base
    RETURN p_qty;
  END IF;

  RETURN p_qty * v_factor;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_uom_master_validate_category()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.category IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.uom_category WHERE code = NEW.category
  ) THEN
    RAISE EXCEPTION 'Unknown UoM category: %. Add it via Admin → UoM Master → Categories first.', NEW.category;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.search_products_for_order(p_query text, p_category text DEFAULT NULL::text, p_limit integer DEFAULT 30)
 RETURNS TABLE(id uuid, sku text, name text, rate numeric, unit text, closing_stock integer, is_active boolean, category_name text, is_focused_product boolean, variants jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH q AS (
    SELECT COALESCE(NULLIF(trim(p_query), ''), '') AS term
  ),
  matched AS (
    SELECT DISTINCT p.id
    FROM public.products p
    LEFT JOIN public.product_variants pv ON pv.product_id = p.id
    LEFT JOIN public.product_categories pc ON pc.id = p.category_id
    , q
    WHERE COALESCE(p.is_active, true) = true
      AND (p_category IS NULL OR p_category = 'all' OR pc.name = p_category)
      AND (
        q.term = ''
        OR p.name ILIKE '%' || q.term || '%'
        OR p.sku ILIKE '%' || q.term || '%'
        OR (pv.variant_name ILIKE '%' || q.term || '%' AND COALESCE(pv.is_active, true) = true)
        OR (pv.sku ILIKE '%' || q.term || '%' AND COALESCE(pv.is_active, true) = true)
      )
  )
  SELECT
    p.id,
    p.sku,
    p.name,
    p.rate,
    p.unit,
    p.closing_stock,
    p.is_active,
    pc.name AS category_name,
    p.is_focused_product,
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', pv.id,
            'variant_name', pv.variant_name,
            'sku', pv.sku,
            'price', pv.price,
            'is_active', pv.is_active,
            'is_focused_product', pv.is_focused_product
          )
          ORDER BY pv.variant_name
        )
        FROM public.product_variants pv
        WHERE pv.product_id = p.id
          AND COALESCE(pv.is_active, true) = true
      ),
      '[]'::jsonb
    ) AS variants
  FROM public.products p
  LEFT JOIN public.product_categories pc ON pc.id = p.category_id
  JOIN matched m ON m.id = p.id
  , q
  ORDER BY
    CASE WHEN q.term <> '' AND p.name ILIKE q.term || '%' THEN 0
         WHEN q.term <> '' AND p.sku ILIKE q.term || '%' THEN 1
         ELSE 2
    END,
    p.name
  LIMIT GREATEST(1, LEAST(p_limit, 100));
$function$;
CREATE OR REPLACE FUNCTION public.handle_leave_approval_notifications()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_coordinator_id  uuid;
  v_rep_name        text;
  v_retailer_count  integer;
  v_cover_count     integer;
  v_cascade_dates   date[];
BEGIN
  IF NEW.status = 'approved' AND (OLD.status IS DISTINCT FROM 'approved') THEN
    SELECT e.manager_id INTO v_coordinator_id
    FROM public.employees e WHERE e.user_id = NEW.user_id;

    IF v_coordinator_id IS NULL THEN
      SELECT e2.user_id INTO v_coordinator_id
      FROM public.employees e2
      WHERE e2.district_territory_id = (
        SELECT district_territory_id FROM public.employees WHERE user_id = NEW.user_id
      )
      AND public.is_coordinator(e2.user_id)
      LIMIT 1;
    END IF;

    IF v_coordinator_id IS NULL THEN RETURN NEW; END IF;

    SELECT full_name INTO v_rep_name FROM public.profiles WHERE id = NEW.user_id;
    SELECT COUNT(*) INTO v_retailer_count
    FROM public.retailers WHERE user_id = NEW.user_id AND status = 'active';

    INSERT INTO public.notifications (
      user_id, title, message, type, related_table, related_id, target_portal, is_read
    ) VALUES (
      v_coordinator_id,
      'Beat coverage needed',
      v_rep_name || ' is on leave ' ||
        to_char(NEW.start_date,'DD Mon') || '–' ||
        to_char(NEW.end_date,'DD Mon') ||
        '. ' || v_retailer_count || ' retailers need coverage.',
      'beat_coverage_alert', 'leave_applications', NEW.id, 'field_sales_app', false
    );

    SELECT ARRAY_AGG(DISTINCT dra.plan_date)
    INTO v_cascade_dates
    FROM public.daily_retailer_assignments dra
    WHERE dra.assigned_to = NEW.user_id
      AND dra.plan_date BETWEEN NEW.start_date AND NEW.end_date
      AND dra.assignment_type = 'leave_sub';

    IF v_cascade_dates IS NOT NULL AND array_length(v_cascade_dates, 1) > 0 THEN
      SELECT COUNT(*) INTO v_cover_count
      FROM public.daily_retailer_assignments
      WHERE assigned_to = NEW.user_id
        AND plan_date BETWEEN NEW.start_date AND NEW.end_date
        AND assignment_type = 'leave_sub';

      INSERT INTO public.notifications (
        user_id, title, message, type, related_table, related_id, target_portal, is_read
      ) VALUES (
        v_coordinator_id,
        'Cover rep also on leave',
        v_rep_name || ' who was covering ' || v_cover_count ||
          ' retailers is now also on leave. Please reassign.',
        'beat_coverage_cascade', 'leave_applications', NEW.id, 'field_sales_app', false
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.is_coordinator(p_uid uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = p_uid
    AND role::text IN ('admin','coordinator','manager','tl')
  );
$function$;
CREATE OR REPLACE FUNCTION public.auto_update_visit_status_on_order_items()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order RECORD;
  target_visit_id UUID;
  is_activity BOOLEAN;
BEGIN
  -- Look up the parent order
  SELECT id, status, visit_id, retailer_id, user_id, order_date, created_at
  INTO v_order
  FROM orders
  WHERE id = NEW.order_id;

  IF v_order.id IS NULL OR v_order.status <> 'confirmed' THEN
    RETURN NEW;
  END IF;

  -- Resolve target visit
  target_visit_id := v_order.visit_id;

  IF target_visit_id IS NULL AND v_order.retailer_id IS NOT NULL AND v_order.user_id IS NOT NULL THEN
    SELECT id INTO target_visit_id
    FROM visits
    WHERE retailer_id = v_order.retailer_id
      AND user_id = v_order.user_id
      AND planned_date = v_order.order_date
      AND status IN ('planned', 'in-progress', 'unproductive')
    ORDER BY created_at DESC
    LIMIT 1;
  END IF;

  IF target_visit_id IS NOT NULL THEN
    -- Events and other activities run on their own clock: a sale must not
    -- check the visit out. Same guard as auto_update_visit_status_on_order.
    SELECT (COALESCE(v.visit_type, '') = 'activity' OR v.activity_event_id IS NOT NULL)
      INTO is_activity
      FROM visits v WHERE v.id = target_visit_id;

    IF is_activity THEN
      RETURN NEW;
    END IF;

    UPDATE visits
    SET
      status = 'productive',
      check_out_time = COALESCE(check_out_time, v_order.created_at),
      no_order_reason = NULL,
      updated_at = NOW()
    WHERE id = target_visit_id
      AND status IN ('planned', 'in-progress', 'unproductive');
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.apply_event_stock_for_order(p_visit_id uuid, p_order_id uuid, p_order_date date, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_event_id uuid;
  v_day_id   uuid;
  v_user     uuid := auth.uid();
  v_product  uuid;
  v_variant  uuid;
  v_qty      numeric;
  v_row      record;
  v_claim_id uuid;
  v_updated  int := 0;
  v_skipped  int := 0;
  v_warnings jsonb := '[]'::jsonb;
begin
  if v_user is null then
    raise exception 'Not authenticated';
  end if;
  if p_visit_id is null or p_items is null then
    return jsonb_build_object('updated',0,'skipped',0,'warnings','[]'::jsonb);
  end if;

  select id into v_event_id from public.activity_events where visit_id = p_visit_id limit 1;
  if v_event_id is null then
    return jsonb_build_object('updated',0,'skipped',0,'warnings',jsonb_build_array('No event linked to visit'));
  end if;

  select id into v_day_id from public.event_stock_days
   where event_id = v_event_id and date = p_order_date limit 1;
  if v_day_id is null then
    select id into v_day_id from public.event_stock_days
     where event_id = v_event_id order by day_number asc limit 1;
  end if;
  if v_day_id is null then
    return jsonb_build_object('updated',0,'skipped',0,'warnings',jsonb_build_array('No stock day initialized for event'));
  end if;

  for v_product, v_variant, v_qty in
    select
      (item->>'product_id')::uuid,
      nullif(item->>'variant_id','')::uuid,
      sum(coalesce((item->>'quantity')::numeric, 0))
      from jsonb_array_elements(p_items) item
     where (item->>'product_id') is not null
     group by 1, 2
  loop
    if v_qty <= 0 then continue; end if;

    if exists (
      select 1 from public.event_stock_audit
       where order_id = p_order_id and product_id = v_product
         and variant_id is not distinct from v_variant
         and order_item_id is not null
    ) then
      continue;
    end if;

    select id, stock_taken, sold_qty into v_row
      from public.event_stock_items
     where event_stock_day_id = v_day_id and product_id = v_product
       and variant_id is not distinct from v_variant
     for update;

    if not found then
      v_skipped := v_skipped + 1;
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('product_id', v_product, 'variant_id', v_variant, 'reason', 'No stock row'));
      continue;
    end if;

    insert into public.event_stock_audit(
      event_stock_item_id, event_id, event_stock_day_id, product_id, variant_id,
      order_id, visit_id, user_id, delta_qty, prev_sold_qty, new_sold_qty, source
    ) values (
      v_row.id, v_event_id, v_day_id, v_product, v_variant,
      p_order_id, p_visit_id, v_user, v_qty, v_row.sold_qty, v_row.sold_qty + v_qty, 'order_submit'
    )
    on conflict (order_id, product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)) where order_item_id is null do nothing
    returning id into v_claim_id;

    if v_claim_id is null then
      continue;
    end if;

    update public.event_stock_items
       set sold_qty = v_row.sold_qty + v_qty, updated_at = now()
     where id = v_row.id;

    if (v_row.sold_qty + v_qty) > v_row.stock_taken then
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('product_id', v_product, 'variant_id', v_variant, 'reason', 'Sold exceeds stock taken'));
    end if;

    v_updated := v_updated + 1;
  end loop;

  return jsonb_build_object(
    'updated', v_updated, 'skipped', v_skipped,
    'event_id', v_event_id, 'event_stock_day_id', v_day_id, 'warnings', v_warnings
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.trg_apply_event_stock_after_order_items()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order RECORD;
  v_event_id uuid;
  v_day_id uuid;
  v_row RECORD;
  v_pid uuid;
  v_vid uuid;
  v_price numeric;
  v_qty numeric;
  v_conv_order numeric;
  v_conv_stock numeric;
BEGIN
  IF EXISTS (SELECT 1 FROM public.event_stock_audit WHERE order_item_id = NEW.id) THEN
    RETURN NEW;
  END IF;

  SELECT id, visit_id, order_date, status, user_id
    INTO v_order
  FROM public.orders WHERE id = NEW.order_id;
  IF v_order.visit_id IS NULL OR v_order.status = 'cancelled' THEN RETURN NEW; END IF;
  IF NEW.product_id IS NULL OR NEW.quantity IS NULL OR NEW.quantity <= 0 THEN RETURN NEW; END IF;
  BEGIN
    v_pid := NEW.product_id::uuid;
  EXCEPTION WHEN OTHERS THEN
    RETURN NEW;
  END;
  v_vid := NEW.variant_id;

  SELECT id INTO v_event_id FROM public.activity_events WHERE visit_id = v_order.visit_id LIMIT 1;
  IF v_event_id IS NULL THEN RETURN NEW; END IF;

  SELECT id INTO v_day_id
  FROM public.event_stock_days
  WHERE event_id = v_event_id AND date = v_order.order_date
  LIMIT 1;
  IF v_day_id IS NULL THEN
    SELECT id INTO v_day_id
    FROM public.event_stock_days
    WHERE event_id = v_event_id
    ORDER BY day_number ASC
    LIMIT 1;
  END IF;
  IF v_day_id IS NULL THEN RETURN NEW; END IF;

  SELECT id, sold_qty, unit INTO v_row
  FROM public.event_stock_items
  WHERE event_stock_day_id = v_day_id AND product_id = v_pid
    AND variant_id IS NOT DISTINCT FROM v_vid
  FOR UPDATE;

  IF NOT FOUND THEN
    v_price := COALESCE(
      NEW.rate,
      (SELECT price FROM public.product_variants WHERE id = v_vid),
      (SELECT rate FROM public.products WHERE id = v_pid),
      0
    );
    INSERT INTO public.event_stock_items(event_stock_day_id, product_id, variant_id, unit, stock_taken, sold_qty, price)
    VALUES (v_day_id, v_pid, v_vid, NULLIF(NEW.unit, ''), 0, 0, v_price)
    RETURNING id, sold_qty, unit INTO v_row;
  END IF;

  v_qty := NEW.quantity;
  IF v_row.unit IS NOT NULL AND NULLIF(NEW.unit, '') IS NOT NULL
     AND lower(NEW.unit) <> lower(v_row.unit) THEN
    SELECT m.conversion_to_base INTO v_conv_order
    FROM public.product_uom_mapping m
    WHERE m.product_id = v_pid AND m.uom_id = NEW.uom_id AND m.is_active IS NOT FALSE
    LIMIT 1;
    IF v_conv_order IS NULL THEN
      SELECT m.conversion_to_base INTO v_conv_order
      FROM public.product_uom_mapping m
      JOIN public.uom_master u ON u.id = m.uom_id
      WHERE m.product_id = v_pid AND lower(u.code) = lower(NEW.unit) AND m.is_active IS NOT FALSE
      LIMIT 1;
    END IF;
    SELECT m.conversion_to_base INTO v_conv_stock
    FROM public.product_uom_mapping m
    JOIN public.uom_master u ON u.id = m.uom_id
    WHERE m.product_id = v_pid AND lower(u.code) = lower(v_row.unit) AND m.is_active IS NOT FALSE
    LIMIT 1;
    IF v_conv_order IS NOT NULL AND v_conv_stock IS NOT NULL AND v_conv_stock > 0 THEN
      v_qty := round((NEW.quantity * v_conv_order / v_conv_stock)::numeric, 3);
    END IF;
  END IF;

  UPDATE public.event_stock_items
     SET sold_qty = v_row.sold_qty + v_qty,
         updated_at = now()
   WHERE id = v_row.id;

  INSERT INTO public.event_stock_audit(
    event_stock_item_id, event_id, event_stock_day_id, product_id, variant_id,
    order_id, order_item_id, visit_id, user_id,
    delta_qty, prev_sold_qty, new_sold_qty, source
  ) VALUES (
    v_row.id, v_event_id, v_day_id, v_pid, v_vid,
    v_order.id, NEW.id, v_order.visit_id, v_order.user_id,
    v_qty, v_row.sold_qty, v_row.sold_qty + v_qty, 'order_submit'
  );

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'event-stock trigger failed for order_item %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.partial_ownership_transfer(p_from uuid, p_to uuid, p_payload jsonb, p_dry_run boolean DEFAULT false, p_caller uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller uuid := COALESCE(p_caller, auth.uid());
  v_counts jsonb := '{}'::jsonb;
  v_warnings jsonb := '[]'::jsonb;
  v_retailer_ids uuid[];
  v_beat_ids text[];
  v_territory_ids uuid[];
  v_distributor_ids uuid[];
  v_van_ids uuid[];
  v_direct_report_ids uuid[];
  v_confirm_dr boolean := COALESCE((p_payload->>'confirmTransferDirectReports')::boolean, false);
  v_include_payments boolean := COALESCE((p_payload->>'include_pending_payments')::boolean, false);
  v_transfer_ownership boolean := COALESCE((p_payload->>'transfer_ownership')::boolean, false);
  v_count int;
  v_total_records int := 0;
  v_max_records int := 500;
  v_reason text := COALESCE(p_payload->>'transfer_reason', '');
  v_affected_retailers uuid[];
  v_outstanding_count int := 0;
  v_outstanding_amount numeric := 0;
  v_cl_count int := 0; v_cl_amt numeric := 0;
  v_dp_count int := 0; v_dp_amt numeric := 0;
  v_ic_count int := 0; v_ic_amt numeric := 0;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'permission denied: caller unknown';
  END IF;
  IF NOT public.is_system_admin(v_caller) THEN
    RAISE EXCEPTION 'permission denied: requires system admin';
  END IF;
  IF p_from = p_to THEN
    RAISE EXCEPTION 'self-transfer not allowed';
  END IF;
  IF p_from IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'p_from and p_to are required';
  END IF;
  IF NOT p_dry_run AND (v_reason IS NULL OR length(trim(v_reason)) < 3) THEN
    RAISE EXCEPTION 'transfer_reason is required (min 3 chars)';
  END IF;

  IF p_payload ? 'retailers' THEN
    SELECT array_agg((value)::uuid) INTO v_retailer_ids FROM jsonb_array_elements_text(p_payload->'retailers');
  END IF;
  IF p_payload ? 'beats' THEN
    SELECT array_agg(value) INTO v_beat_ids FROM jsonb_array_elements_text(p_payload->'beats');
  END IF;
  IF p_payload ? 'territories' THEN
    SELECT array_agg((value)::uuid) INTO v_territory_ids FROM jsonb_array_elements_text(p_payload->'territories');
  END IF;
  IF p_payload ? 'distributors' THEN
    SELECT array_agg((value)::uuid) INTO v_distributor_ids FROM jsonb_array_elements_text(p_payload->'distributors');
  END IF;
  IF p_payload ? 'vans' THEN
    SELECT array_agg((value)::uuid) INTO v_van_ids FROM jsonb_array_elements_text(p_payload->'vans');
  END IF;
  IF p_payload ? 'direct_reports' THEN
    SELECT array_agg((value)::uuid) INTO v_direct_report_ids FROM jsonb_array_elements_text(p_payload->'direct_reports');
  END IF;

  v_total_records :=
    COALESCE(array_length(v_retailer_ids,1),0) +
    COALESCE(array_length(v_beat_ids,1),0) +
    COALESCE(array_length(v_territory_ids,1),0) +
    COALESCE(array_length(v_distributor_ids,1),0) +
    COALESCE(array_length(v_van_ids,1),0) +
    COALESCE(array_length(v_direct_report_ids,1),0);

  IF v_total_records = 0 THEN
    RAISE EXCEPTION 'no records selected for transfer';
  END IF;
  IF v_total_records > v_max_records THEN
    RAISE EXCEPTION 'transfer exceeds max % records per request (got %)', v_max_records, v_total_records;
  END IF;
  IF v_direct_report_ids IS NOT NULL AND array_length(v_direct_report_ids,1) > 0 AND NOT v_confirm_dr THEN
    RAISE EXCEPTION 'direct_reports transfer requires confirmTransferDirectReports=true';
  END IF;

  IF v_retailer_ids IS NOT NULL THEN
    PERFORM 1 FROM public.retailers WHERE id = ANY(v_retailer_ids) FOR UPDATE;

    IF NOT p_dry_run THEN
      IF v_transfer_ownership THEN
        UPDATE public.retailers
          SET owner_id = p_to, user_id = p_to
          WHERE id = ANY(v_retailer_ids) AND (owner_id = p_from OR user_id = p_from);
      ELSE
        UPDATE public.retailers
          SET user_id = p_to
          WHERE id = ANY(v_retailer_ids) AND (owner_id = p_from OR user_id = p_from);
      END IF;
      GET DIAGNOSTICS v_count = ROW_COUNT;

      WITH affected_beats AS (
        SELECT DISTINCT beat_id
        FROM public.retailers
        WHERE id = ANY(v_retailer_ids)
          AND beat_id IS NOT NULL
          AND beat_id <> ''
          AND beat_id <> 'unassigned'
      ), beat_consensus AS (
        SELECT
          r.beat_id,
          count(DISTINCT r.user_id) FILTER (WHERE r.user_id IS NOT NULL) AS assignee_count,
          max((r.user_id)::text) FILTER (WHERE r.user_id IS NOT NULL)::uuid AS resolved_user_id,
          count(DISTINCT r.owner_id) FILTER (WHERE r.owner_id IS NOT NULL) AS owner_count,
          max((r.owner_id)::text) FILTER (WHERE r.owner_id IS NOT NULL)::uuid AS resolved_owner_id
        FROM public.retailers r
        JOIN affected_beats ab ON ab.beat_id = r.beat_id
        GROUP BY r.beat_id
      )
      UPDATE public.beats b
      SET user_id = bc.resolved_user_id,
          owner_id = CASE
            WHEN v_transfer_ownership AND bc.owner_count = 1 AND bc.resolved_owner_id IS NOT NULL THEN bc.resolved_owner_id
            ELSE b.owner_id
          END
      FROM beat_consensus bc
      WHERE b.beat_id = bc.beat_id
        AND bc.assignee_count = 1
        AND bc.resolved_user_id IS NOT NULL
        AND (
          b.user_id IS DISTINCT FROM bc.resolved_user_id
          OR (
            v_transfer_ownership
            AND bc.owner_count = 1
            AND bc.resolved_owner_id IS NOT NULL
            AND b.owner_id IS DISTINCT FROM bc.resolved_owner_id
          )
        );
    ELSE
      SELECT count(*) INTO v_count FROM public.retailers
        WHERE id = ANY(v_retailer_ids) AND (owner_id = p_from OR user_id = p_from);
    END IF;
    v_counts := v_counts || jsonb_build_object('retailers', v_count);
  END IF;

  IF v_beat_ids IS NOT NULL THEN
    PERFORM 1 FROM public.beats WHERE beat_id = ANY(v_beat_ids) FOR UPDATE;

    IF NOT p_dry_run THEN
      IF v_transfer_ownership THEN
        UPDATE public.beats
          SET owner_id = p_to, user_id = p_to
          WHERE beat_id = ANY(v_beat_ids) AND (owner_id = p_from OR user_id = p_from OR created_by = p_from);
        GET DIAGNOSTICS v_count = ROW_COUNT;
        UPDATE public.retailers
          SET owner_id = p_to, user_id = p_to
          WHERE beat_id = ANY(v_beat_ids) AND (owner_id = p_from OR user_id = p_from);
      ELSE
        UPDATE public.beats
          SET user_id = p_to
          WHERE beat_id = ANY(v_beat_ids) AND (owner_id = p_from OR user_id = p_from OR created_by = p_from);
        GET DIAGNOSTICS v_count = ROW_COUNT;
        UPDATE public.retailers
          SET user_id = p_to
          WHERE beat_id = ANY(v_beat_ids) AND (owner_id = p_from OR user_id = p_from);
      END IF;
    ELSE
      SELECT count(*) INTO v_count FROM public.beats
        WHERE beat_id = ANY(v_beat_ids) AND (owner_id = p_from OR user_id = p_from OR created_by = p_from);
    END IF;
    v_counts := v_counts || jsonb_build_object('beats', v_count);
  END IF;

  IF v_territory_ids IS NOT NULL THEN
    PERFORM 1 FROM public.territories WHERE id = ANY(v_territory_ids) FOR UPDATE;
    IF NOT p_dry_run THEN
      UPDATE public.territories SET assigned_user_id = p_to
        WHERE id = ANY(v_territory_ids) AND assigned_user_id = p_from;
      GET DIAGNOSTICS v_count = ROW_COUNT;
    ELSE
      SELECT count(*) INTO v_count FROM public.territories
        WHERE id = ANY(v_territory_ids) AND assigned_user_id = p_from;
    END IF;
    v_counts := v_counts || jsonb_build_object('territories', v_count);
  END IF;

  IF v_distributor_ids IS NOT NULL THEN
    PERFORM 1 FROM public.distributors WHERE id = ANY(v_distributor_ids) FOR UPDATE;
    IF NOT p_dry_run THEN
      UPDATE public.distributors SET owner_id = p_to
        WHERE id = ANY(v_distributor_ids) AND owner_id = p_from;
      GET DIAGNOSTICS v_count = ROW_COUNT;
    ELSE
      SELECT count(*) INTO v_count FROM public.distributors
        WHERE id = ANY(v_distributor_ids) AND owner_id = p_from;
    END IF;
    v_counts := v_counts || jsonb_build_object('distributors', v_count);
  END IF;

  IF v_van_ids IS NOT NULL THEN
    PERFORM 1 FROM public.vans WHERE id = ANY(v_van_ids) FOR UPDATE;
    IF NOT p_dry_run THEN
      UPDATE public.vans SET assigned_user_id = p_to
        WHERE id = ANY(v_van_ids) AND assigned_user_id = p_from;
      GET DIAGNOSTICS v_count = ROW_COUNT;
    ELSE
      SELECT count(*) INTO v_count FROM public.vans
        WHERE id = ANY(v_van_ids) AND assigned_user_id = p_from;
    END IF;
    v_counts := v_counts || jsonb_build_object('vans', v_count);
  END IF;

  IF v_direct_report_ids IS NOT NULL THEN
    PERFORM 1 FROM public.employees WHERE user_id = ANY(v_direct_report_ids) FOR UPDATE;
    IF NOT p_dry_run THEN
      UPDATE public.employees SET manager_id = p_to
        WHERE user_id = ANY(v_direct_report_ids) AND manager_id = p_from;
      GET DIAGNOSTICS v_count = ROW_COUNT;
    ELSE
      SELECT count(*) INTO v_count FROM public.employees
        WHERE user_id = ANY(v_direct_report_ids) AND manager_id = p_from;
    END IF;
    v_counts := v_counts || jsonb_build_object('direct_reports', v_count);
  END IF;

  SELECT array_agg(DISTINCT rid) INTO v_affected_retailers FROM (
    SELECT unnest(COALESCE(v_retailer_ids, ARRAY[]::uuid[])) AS rid
    UNION
    SELECT id AS rid FROM public.retailers
      WHERE v_beat_ids IS NOT NULL
        AND beat_id = ANY(v_beat_ids)
  ) s WHERE rid IS NOT NULL;

  IF v_affected_retailers IS NOT NULL AND array_length(v_affected_retailers,1) > 0 THEN
    SELECT count(*), COALESCE(sum(amount),0) INTO v_cl_count, v_cl_amt
      FROM public.credit_ledger WHERE retailer_id = ANY(v_affected_retailers);
    SELECT count(*), COALESCE(sum(amount),0) INTO v_dp_count, v_dp_amt
      FROM public.distributor_payments
      WHERE retailer_id = ANY(v_affected_retailers)
        AND COALESCE(status,'') IN ('pending','open','unpaid','partial');
    SELECT count(*), COALESCE(sum(amount),0) INTO v_ic_count, v_ic_amt
      FROM public.inst_collections
      WHERE COALESCE(status,'') IN ('pending','open','unpaid','partial');
    v_outstanding_count := v_cl_count + v_dp_count + v_ic_count;
    v_outstanding_amount := v_cl_amt + v_dp_amt + v_ic_amt;
  END IF;

  IF v_include_payments THEN
    v_warnings := v_warnings || jsonb_build_object(
      'bucket','pending_payments',
      'message','Pending-payment visibility is preview-only. Historical financial rows are not reassigned; visibility follows the transferred retailer assignment.'
    );
  END IF;

  RETURN jsonb_build_object(
    'dry_run', p_dry_run,
    'counts', v_counts,
    'warnings', v_warnings,
    'total_records', v_total_records,
    'include_pending_payments', v_include_payments,
    'transfer_ownership', v_transfer_ownership,
    'outstanding_preview', jsonb_build_object(
      'affected_retailers', COALESCE(array_length(v_affected_retailers,1), 0),
      'open_records', v_outstanding_count,
      'total_amount', v_outstanding_amount,
      'breakdown', jsonb_build_object(
        'credit_ledger', jsonb_build_object('count', v_cl_count, 'amount', v_cl_amt),
        'distributor_payments', jsonb_build_object('count', v_dp_count, 'amount', v_dp_amt),
        'inst_collections', jsonb_build_object('count', v_ic_count, 'amount', v_ic_amt)
      )
    )
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_order_with_items_v2(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order        jsonb := p_payload->'order';
  v_items        jsonb := COALESCE(p_payload->'items', '[]'::jsonb);
  v_order_id     uuid;
  v_idem         text;
  v_retailer_id  uuid;
  v_counter_customer_id uuid;
  v_event_id     uuid;
  v_is_counter   boolean := false;
  v_user_id      uuid;
  v_owner        uuid;
  v_placed_by    uuid;
  v_caller       uuid := auth.uid();
  v_visit_id     uuid;
  v_total        numeric;
  v_items_count  int := jsonb_array_length(v_items);
  v_taxable_sum  numeric := 0;
  v_sgst_sum     numeric := 0;
  v_cgst_sum     numeric := 0;
  v_expected_total numeric;
  v_inserted     int;
  v_existing_id  uuid;
  v_before_pend  numeric;
  v_after_pend   numeric;
  v_is_credit    boolean;
  v_channel      text;
  v_errors       jsonb := '[]'::jsonb;
  v_item         jsonb;
  v_pid_raw      text;
  v_vid_raw      text;
  v_sku_raw      text;
  v_vsku_raw     text;
  v_pname        text;
  v_resolved_pid uuid;
  v_resolved_vid uuid;
  v_qty          numeric;
  v_rate         numeric;
  v_line_total   numeric;
  v_device_id    text := COALESCE(p_payload->>'device_id', NULL);
  v_resolved_items jsonb := '[]'::jsonb;
  v_oob          boolean;
  v_oob_reason   text;
  v_is_planned   boolean;
  v_owner_snap   uuid;
  v_cfg          RECORD;
  v_mgr          uuid;
  v_confirmed_dup     boolean;
  v_item_signature    text;
  v_dup_order_id      uuid;
  v_free_item          RECORD;
  v_new_free_stock     numeric;
BEGIN
  IF v_order IS NULL THEN
    RETURN jsonb_build_object('status','validation_error','errors',jsonb_build_array('order object missing'));
  END IF;

  v_order_id    := NULLIF(v_order->>'id','')::uuid;
  v_idem        := NULLIF(v_order->>'idempotency_key','');
  v_retailer_id := NULLIF(v_order->>'retailer_id','')::uuid;
  v_confirmed_dup := COALESCE((v_order->>'confirmed_duplicate')::boolean, false);

  BEGIN
    v_counter_customer_id := NULLIF(v_order->>'counter_customer_id','')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    v_counter_customer_id := NULL;
  END;
  BEGIN
    v_event_id := NULLIF(v_order->>'event_id','')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    v_event_id := NULL;
  END;

  v_is_counter :=
       v_counter_customer_id IS NOT NULL
    OR v_event_id IS NOT NULL
    OR COALESCE(v_order->>'sales_channel','') IN ('counter','event')
    OR (v_order ? 'counter_customer_id')
    OR COALESCE(v_idem,'') LIKE 'counter\_%';

  v_oob         := COALESCE((v_order->>'is_out_of_beat')::boolean, false);
  v_oob_reason  := NULLIF(v_order->>'out_of_beat_reason','');
  v_is_planned  := COALESCE((v_order->>'is_planned_beat')::boolean, false);

  IF v_retailer_id IS NOT NULL THEN
    SELECT user_id INTO v_owner_snap FROM public.retailers WHERE id = v_retailer_id;
  END IF;

  IF v_oob THEN
    SELECT oob_enabled, oob_credit_rule, oob_notify_manager
      INTO v_cfg FROM public.operations_config WHERE id = 1;
    IF NOT FOUND OR NOT COALESCE(v_cfg.oob_enabled, false) THEN
      RAISE EXCEPTION 'Out-of-beat ordering not allowed for this retailer';
    END IF;
    IF NOT public.retailer_in_user_oob_scope(v_retailer_id) THEN
      RAISE EXCEPTION 'Out-of-beat ordering not allowed for this retailer';
    END IF;

    IF v_cfg.oob_credit_rule = 'owner' THEN
      v_owner     := COALESCE(v_owner_snap, v_caller);
      v_placed_by := v_caller;
    ELSE
      v_owner     := v_caller;
      v_placed_by := NULL;
    END IF;
    v_user_id := v_owner;
  ELSE
    v_owner   := COALESCE(NULLIF(v_order->>'user_id',''), v_caller::text)::uuid;
    v_user_id := v_owner;

    IF v_owner IS DISTINCT FROM v_caller THEN
      IF NOT public.user_has_permission(v_caller, 'order_on_behalf', 'can_create') THEN
        RAISE EXCEPTION 'Not allowed to place orders on behalf';
      END IF;
      IF NOT (
        public.is_subordinate_of(v_caller, v_owner)
        OR public.user_has_permission(v_caller, 'order_on_behalf', 'can_view_all')
      ) THEN
        RAISE EXCEPTION 'That user is not in your team';
      END IF;
      v_placed_by := v_caller;
    ELSE
      v_placed_by := NULLIF(v_order->>'placed_by_user_id','')::uuid;
    END IF;
  END IF;

  v_visit_id    := NULLIF(v_order->>'visit_id','')::uuid;
  v_total       := COALESCE((v_order->>'total_amount')::numeric, 0);
  v_is_credit   := COALESCE((v_order->>'is_credit_order')::boolean, false);
  v_channel     := CASE COALESCE(v_order->>'sales_channel','')
                     WHEN 'van_sales'             THEN 'field'
                     WHEN 'order_based_delivery'  THEN 'field'
                     WHEN 'counter'               THEN 'counter'
                     WHEN 'event'                 THEN 'event'
                     WHEN 'field'                 THEN 'field'
                     ELSE CASE
                            WHEN v_is_counter AND v_event_id IS NOT NULL THEN 'event'
                            WHEN v_is_counter                            THEN 'counter'
                            ELSE 'field'
                          END
                   END;

  IF v_order_id IS NULL THEN v_errors := v_errors || to_jsonb('order.id missing or invalid'::text); END IF;
  IF v_idem IS NULL THEN v_errors := v_errors || to_jsonb('idempotency_key missing'::text); END IF;
  IF v_retailer_id IS NULL AND NOT v_is_counter THEN
    v_errors := v_errors || to_jsonb('retailer_id missing or invalid'::text);
  END IF;
  IF v_retailer_id IS NULL AND v_is_counter
     AND v_counter_customer_id IS NULL
     AND COALESCE(btrim(v_order->>'retailer_name'),'') = '' THEN
    v_errors := v_errors || to_jsonb('counter order missing customer (counter_customer_id or retailer_name required)'::text);
  END IF;
  IF v_user_id IS NULL THEN v_errors := v_errors || to_jsonb('user_id missing or invalid'::text); END IF;
  IF v_items_count = 0 THEN v_errors := v_errors || to_jsonb('items array empty'::text); END IF;
  IF v_total < 0 THEN v_errors := v_errors || to_jsonb('total_amount negative'::text); END IF;

  IF jsonb_array_length(v_errors) > 0 THEN
    RETURN jsonb_build_object('status','validation_error','errors',v_errors);
  END IF;

  SELECT id INTO v_existing_id FROM public.orders WHERE idempotency_key = v_idem LIMIT 1;
  IF v_existing_id IS NOT NULL THEN
    RETURN jsonb_build_object('status','duplicate','order_id',v_existing_id);
  END IF;

  IF v_retailer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.retailers WHERE id = v_retailer_id) THEN
    v_errors := v_errors || to_jsonb('retailer not found'::text);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_user_id) THEN
    v_errors := v_errors || to_jsonb('user not found'::text);
  END IF;

  IF v_counter_customer_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.counter_customers WHERE id = v_counter_customer_id) THEN
    v_counter_customer_id := NULL;
  END IF;

  FOR v_item IN SELECT jsonb_array_elements(v_items) LOOP
    v_pid_raw    := NULLIF(v_item->>'product_id','');
    v_vid_raw    := NULLIF(v_item->>'variant_id','');
    v_sku_raw    := NULLIF(v_item->>'sku','');
    v_vsku_raw   := NULLIF(v_item->>'variant_sku','');
    v_pname      := NULLIF(v_item->>'product_name','');
    v_qty        := (v_item->>'quantity')::numeric;
    v_rate       := COALESCE((v_item->>'rate')::numeric, 0);
    v_line_total := COALESCE((v_item->>'total')::numeric, 0);
    v_resolved_pid := NULL;
    v_resolved_vid := NULL;

    DECLARE
      v_is_free_placeholder boolean := (v_pname IS NOT NULL AND v_pname ILIKE '%(FREE)');
    BEGIN
      IF v_pid_raw IS NOT NULL THEN
        BEGIN
          SELECT id INTO v_resolved_pid FROM public.products WHERE id = v_pid_raw::uuid;
        EXCEPTION WHEN invalid_text_representation THEN
          v_resolved_pid := NULL;
        END;
      END IF;

      IF v_resolved_pid IS NULL AND v_sku_raw IS NOT NULL THEN
        SELECT id INTO v_resolved_pid
          FROM public.products
         WHERE sku IS NOT NULL AND lower(sku) = lower(v_sku_raw)
         LIMIT 1;
      END IF;

      IF v_resolved_pid IS NULL AND v_pname IS NOT NULL THEN
        SELECT id INTO v_resolved_pid
          FROM public.products
         WHERE lower(btrim(name)) = lower(btrim(v_pname))
         LIMIT 1;
      END IF;

      IF v_resolved_pid IS NULL THEN
        IF v_is_free_placeholder THEN
          v_resolved_pid := NULL;
        ELSE
          v_errors := v_errors || to_jsonb(format('product not found: %s', COALESCE(v_pname, v_sku_raw, v_pid_raw, 'unknown')));
        END IF;
      END IF;

      IF v_vid_raw IS NOT NULL THEN
        BEGIN
          SELECT id INTO v_resolved_vid FROM public.product_variants WHERE id = v_vid_raw::uuid;
        EXCEPTION WHEN invalid_text_representation THEN
          v_resolved_vid := NULL;
        END;
        IF v_resolved_vid IS NULL AND v_vsku_raw IS NOT NULL THEN
          SELECT id INTO v_resolved_vid
            FROM public.product_variants
           WHERE sku IS NOT NULL AND lower(sku) = lower(v_vsku_raw)
           LIMIT 1;
        END IF;
        IF v_resolved_vid IS NULL THEN
          v_errors := v_errors || to_jsonb(format('variant not found: %s', COALESCE(v_vsku_raw, v_vid_raw)));
        END IF;
      ELSIF v_pid_raw IS NOT NULL AND v_resolved_pid IS NULL THEN
        BEGIN
          SELECT id INTO v_resolved_vid FROM public.product_variants WHERE id = v_pid_raw::uuid;
          IF v_resolved_vid IS NOT NULL THEN
            SELECT product_id INTO v_resolved_pid FROM public.product_variants WHERE id = v_resolved_vid;
            v_errors := (
              SELECT COALESCE(jsonb_agg(e), '[]'::jsonb)
                FROM jsonb_array_elements(v_errors) e
               WHERE e::text NOT LIKE format('%%product not found: %s%%', COALESCE(v_pname, v_sku_raw, v_pid_raw, 'unknown'))
            );
          END IF;
        EXCEPTION WHEN invalid_text_representation THEN NULL;
        END;
      END IF;
    END;

    IF v_qty IS NULL OR v_qty <= 0 THEN v_errors := v_errors || to_jsonb('item.quantity must be > 0'::text); END IF;
    IF v_rate < 0 THEN v_errors := v_errors || to_jsonb('item.rate negative'::text); END IF;
    IF v_line_total < 0 THEN v_errors := v_errors || to_jsonb('item.total negative'::text); END IF;

    v_taxable_sum := v_taxable_sum + v_line_total;
    v_sgst_sum    := v_sgst_sum + COALESCE(NULLIF(v_item->>'sgst_amount','')::numeric, 0);
    v_cgst_sum    := v_cgst_sum + COALESCE(NULLIF(v_item->>'cgst_amount','')::numeric, 0);

    v_resolved_items := v_resolved_items || jsonb_build_array(
      v_item
        || jsonb_build_object(
             'resolved_product_id', CASE WHEN v_resolved_pid IS NULL THEN NULL ELSE to_jsonb(v_resolved_pid) END,
             'resolved_variant_id', CASE WHEN v_resolved_vid IS NULL THEN NULL ELSE to_jsonb(v_resolved_vid) END
           )
    );
  END LOOP;

  v_expected_total := round(v_taxable_sum + v_sgst_sum + v_cgst_sum);
  IF abs(v_expected_total - v_total) > 1 THEN
    v_errors := v_errors || to_jsonb(format(
      'total_amount %s != taxable(%s) + sgst(%s) + cgst(%s) = expected %s',
      v_total, v_taxable_sum, v_sgst_sum, v_cgst_sum, v_expected_total
    ));
  END IF;

  IF jsonb_array_length(v_errors) > 0 THEN
    INSERT INTO public.sync_audit_log(order_id, idempotency_key, user_id, device_id, payload, status, error)
    VALUES (v_order_id, v_idem, v_user_id, v_device_id, p_payload, 'validation_error', v_errors::text);
    RETURN jsonb_build_object('status','validation_error','errors',v_errors);
  END IF;

  IF v_visit_id IS NOT NULL AND NOT v_confirmed_dup THEN
    SELECT string_agg(
             COALESCE(it->>'resolved_product_id','') || ':' ||
             COALESCE(it->>'resolved_variant_id','') || ':' ||
             (it->>'quantity'),
             ',' ORDER BY COALESCE(it->>'resolved_product_id',''), COALESCE(it->>'resolved_variant_id','')
           )
      INTO v_item_signature
      FROM jsonb_array_elements(v_resolved_items) it;

    SELECT o.id INTO v_dup_order_id
      FROM public.orders o
     WHERE o.visit_id = v_visit_id
       AND o.status <> 'cancelled'
       AND (
             SELECT string_agg(
                      COALESCE(oi.product_id::text,'') || ':' ||
                      COALESCE(oi.variant_id::text,'') || ':' ||
                      oi.quantity::text,
                      ',' ORDER BY oi.product_id, oi.variant_id
                    )
               FROM public.order_items oi
              WHERE oi.order_id = o.id
           ) = v_item_signature
     ORDER BY o.created_at DESC
     LIMIT 1;

    IF v_dup_order_id IS NOT NULL THEN
      INSERT INTO public.sync_audit_log(order_id, idempotency_key, user_id, device_id, payload, status, error)
      VALUES (v_order_id, v_idem, v_user_id, v_device_id, p_payload, 'duplicate',
              'content_match_unconfirmed: same visit_id + item signature as order ' || v_dup_order_id);
      RETURN jsonb_build_object('status','duplicate','order_id', v_dup_order_id, 'reason','content_match_unconfirmed');
    END IF;
  END IF;

  IF v_retailer_id IS NOT NULL THEN
    SELECT COALESCE(pending_amount,0) INTO v_before_pend
      FROM public.retailers WHERE id = v_retailer_id FOR UPDATE;
  ELSE
    v_before_pend := NULL;
  END IF;

  IF COALESCE((v_order->>'is_backdated')::boolean, false) THEN
    IF NOT public.can_backdate_order((COALESCE(v_order->>'order_date', CURRENT_DATE::text))::date) THEN
      RAISE EXCEPTION 'Backdating not allowed for this date';
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.orders (
      id, user_id, visit_id, retailer_id, retailer_name,
      subtotal, discount_amount, total_amount, status,
      distributor_id, distributor_name,
      is_credit_order, credit_pending_amount, credit_paid_amount, previous_pending_cleared,
      payment_method, payment_proof_url, upi_last_four_code,
      invoice_number, order_date, idempotency_key,
      delivery_date, beat_id, territory_id, order_source,
      parent_order_id, is_backorder, event_id, counter_customer_id, owner_id_snapshot,
      sales_channel, created_at,
      placed_by_user_id, is_backdated, backdate_reason,
      is_out_of_beat, out_of_beat_reason, is_planned_beat,
      oob_location
    ) VALUES (
      v_order_id, v_owner, v_visit_id, v_retailer_id, COALESCE(v_order->>'retailer_name',''),
      COALESCE((v_order->>'subtotal')::numeric, v_total),
      COALESCE((v_order->>'discount_amount')::numeric, 0),
      v_total,
      COALESCE(v_order->>'status','confirmed'),
      NULLIF(v_order->>'distributor_id','')::uuid, v_order->>'distributor_name',
      v_is_credit,
      COALESCE((v_order->>'credit_pending_amount')::numeric, 0),
      COALESCE((v_order->>'credit_paid_amount')::numeric, 0),
      COALESCE((v_order->>'previous_pending_cleared')::numeric, 0),
      v_order->>'payment_method', v_order->>'payment_proof_url', v_order->>'upi_last_four_code',
      v_order->>'invoice_number',
      COALESCE((v_order->>'order_date')::date, CURRENT_DATE),
      v_idem,
      NULLIF(v_order->>'delivery_date','')::date,
      v_order->>'beat_id', v_order->>'territory_id', v_order->>'order_source',
      NULLIF(v_order->>'parent_order_id','')::uuid,
      COALESCE((v_order->>'is_backorder')::boolean,false),
      v_event_id,
      v_counter_customer_id,
      v_owner_snap,
      v_channel,
      COALESCE((v_order->>'created_at')::timestamptz, now()),
      v_placed_by,
      COALESCE((v_order->>'is_backdated')::boolean, false),
      NULLIF(v_order->>'backdate_reason',''),
      v_oob,
      v_oob_reason,
      v_is_planned,
      case when coalesce((v_order->>'is_out_of_beat')::boolean, false) then (v_order->'oob_location') else null end
    );
  EXCEPTION WHEN unique_violation THEN
    SELECT id INTO v_existing_id FROM public.orders WHERE idempotency_key = v_idem LIMIT 1;
    RETURN jsonb_build_object('status','duplicate','order_id', v_existing_id);
  END;

  INSERT INTO public.order_items (
    order_id, product_id, variant_id, product_name, category, rate, unit, quantity, total,
    original_rate, discount_amount, hsn_code, sgst_amount, cgst_amount,
    uom_id, uom_code, conversion_to_base,
    tax_rate_snapshot, cgst_rate, sgst_rate, igst_rate, igst_amount, cess_rate, cess_amount, tax_master_id,
    other_free_product_id
  )
  SELECT
    v_order_id,
    NULLIF(it->>'resolved_product_id','')::uuid,
    NULLIF(it->>'resolved_variant_id','')::uuid,
    COALESCE(it->>'product_name',''),
    COALESCE(it->>'category','Uncategorized'),
    COALESCE((it->>'rate')::numeric,0),
    COALESCE(it->>'unit',''),
    (it->>'quantity')::numeric,
    COALESCE((it->>'total')::numeric,0),
    NULLIF(it->>'original_rate','')::numeric,
    NULLIF(it->>'discount_amount','')::numeric,
    it->>'hsn_code',
    NULLIF(it->>'sgst_amount','')::numeric,
    NULLIF(it->>'cgst_amount','')::numeric,
    NULLIF(it->>'uom_id','')::uuid,
    COALESCE(NULLIF(it->>'uom_code',''), NULLIF(it->>'unit','')),
    NULLIF(it->>'conversion_to_base','')::numeric,
    NULLIF(it->>'tax_rate_snapshot','')::numeric,
    NULLIF(it->>'cgst_rate','')::numeric,
    NULLIF(it->>'sgst_rate','')::numeric,
    NULLIF(it->>'igst_rate','')::numeric,
    NULLIF(it->>'igst_amount','')::numeric,
    NULLIF(it->>'cess_rate','')::numeric,
    NULLIF(it->>'cess_amount','')::numeric,
    NULLIF(it->>'tax_master_id','')::uuid,
    NULLIF(it->>'other_free_product_id','')::uuid
  FROM jsonb_array_elements(v_resolved_items) AS it;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted <> v_items_count THEN
    RAISE EXCEPTION 'partial item insert: expected %, inserted %', v_items_count, v_inserted;
  END IF;

  -- Decrement scheme_free_products stock for any "other" free items just inserted,
  -- and record the movement. Not blocking: a promotional freebie running out
  -- should not fail the customer's whole order (stock is allowed to go negative).
  FOR v_free_item IN
    SELECT id, other_free_product_id, quantity
      FROM public.order_items
     WHERE order_id = v_order_id AND other_free_product_id IS NOT NULL
  LOOP
    UPDATE public.scheme_free_products
       SET stock_quantity = stock_quantity - v_free_item.quantity,
           updated_at = now()
     WHERE id = v_free_item.other_free_product_id
     RETURNING stock_quantity INTO v_new_free_stock;

    INSERT INTO public.scheme_free_product_stock_movements
      (scheme_free_product_id, movement_type, quantity, running_balance, order_id, order_item_id, created_by)
    VALUES
      (v_free_item.other_free_product_id, 'order_consumption', -v_free_item.quantity, v_new_free_stock, v_order_id, v_free_item.id, v_caller);
  END LOOP;

  IF v_retailer_id IS NOT NULL THEN
    v_after_pend := public.recompute_retailer_pending(v_retailer_id);

    IF v_after_pend IS DISTINCT FROM v_before_pend THEN
      INSERT INTO public.retailer_pending_audit
        (retailer_id, order_id, delta, before_amount, after_amount, reason, actor_user_id)
      VALUES
        (v_retailer_id, v_order_id, COALESCE(v_after_pend,0) - COALESCE(v_before_pend,0),
         v_before_pend, v_after_pend, 'order_sync_v2_recompute', v_user_id);
    END IF;
  ELSE
    v_after_pend := NULL;
  END IF;

  IF v_visit_id IS NOT NULL THEN
    UPDATE public.visits
       SET status = 'productive',
           check_out_time = COALESCE(check_out_time, now()),
           updated_at = now()
     WHERE id = v_visit_id
       AND COALESCE(visit_type, '') <> 'activity'
       AND activity_event_id IS NULL;
  END IF;

  INSERT INTO public.sync_audit_log(order_id, idempotency_key, user_id, device_id, payload, status, error)
  VALUES (v_order_id, v_idem, v_user_id, v_device_id, p_payload, 'ok', NULL);

  IF v_oob THEN
    IF COALESCE(v_cfg.oob_notify_manager, false) THEN
      SELECT manager_id INTO v_mgr
        FROM public.get_reporting_chain(v_caller)
       ORDER BY level
       LIMIT 1;
      IF v_mgr IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, type, title, message, related_id, related_table, retailer_id)
        VALUES (
          v_mgr,
          'out_of_beat_order',
          'Out-of-beat order placed',
          format('%s placed an out-of-beat order for retailer %s',
                 COALESCE((SELECT full_name FROM public.profiles WHERE id = v_caller), 'A user'),
                 COALESCE(v_order->>'retailer_name', v_retailer_id::text)),
          v_order_id,
          'orders',
          v_retailer_id
        );
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'status','ok',
    'order_id', v_order_id,
    'pending_before', v_before_pend,
    'pending_after', v_after_pend
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.run_load_test()
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
    retailer_ids uuid[] := '{}';
    v_retailer_id uuid;
    v_order_id uuid;
    i integer;
    j integer;
BEGIN
    ------------------------------------------------------------
    -- CREATE 5 RETAILERS
    ------------------------------------------------------------
    FOR i IN 1..5 LOOP

        INSERT INTO retailers (
            user_id,
            beat_id,
            name,
            address,
            phone,
            category,
            entity_type,
            verification_status,
            created_at,
            updated_at
        )
        VALUES (
            '6be7e2ff-0447-44a0-a3b5-64993b9db54d',
            '0b6c9626-13d5-47da-98e6-5c8868357ad8',
            'Load Test Retailer ' || floor(random() * 1000000),
            'Load Test Address',
            '9' || LPAD(floor(random() * 1000000000)::text, 9, '0'),
            'General',
            'retailer',
            'pending',
            now(),
            now()
        )
        RETURNING id
        INTO v_retailer_id;

        retailer_ids :=
            array_append(retailer_ids, v_retailer_id);

    END LOOP;

    ------------------------------------------------------------
    -- CREATE 10 ORDERS
    ------------------------------------------------------------
    FOR i IN 1..10 LOOP

        INSERT INTO orders (
            user_id,
            retailer_id,
            retailer_name,
            subtotal,
            total_amount,
            status,
            idempotency_key,
            order_date,
            sales_channel,
            payment_status,
            delivery_status,
            created_at,
            updated_at,
            beat_id
        )
        VALUES (
            '6be7e2ff-0447-44a0-a3b5-64993b9db54d',

            retailer_ids[
                (floor(random() * array_length(retailer_ids,1)) + 1)::int
            ],

            'Load Test Retailer',
            1000,
            1000,
            'pending',
            gen_random_uuid()::text,
            CURRENT_DATE,
            'field',
            'pending',
            'pending',
            now(),
            now(),
            '0b6c9626-13d5-47da-98e6-5c8868357ad8'
        )
        RETURNING id
        INTO v_order_id;

        --------------------------------------------------------
        -- CREATE 2 ORDER ITEMS PER ORDER
        --------------------------------------------------------
        FOR j IN 1..2 LOOP

            INSERT INTO order_items (
                order_id,
                product_id,
                product_name,
                category,
                rate,
                unit,
                quantity,
                total
            )
            VALUES (
                v_order_id,
                '02e26ce9-054c-4e1e-be80-014c9296ef95',
                'Load Test Product',
                'General',
                100,
                'PCS',
                5,
                500
            );

        END LOOP;

    END LOOP;

    ------------------------------------------------------------
    -- READ 5 ORDER ITEMS
    ------------------------------------------------------------
    PERFORM id
    FROM order_items
    ORDER BY created_at DESC
    LIMIT 5;

END;
$function$;
CREATE OR REPLACE FUNCTION public.transfer_retailer_beat(p_retailer_id uuid, p_new_beat_id text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_current record;
  v_beat record;
  v_retailer record;
BEGIN
  SELECT * INTO v_retailer FROM public.retailers WHERE id = p_retailer_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Retailer not found'; END IF;

  SELECT * INTO v_beat FROM public.beats WHERE beat_id = p_new_beat_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Target beat not found'; END IF;
  IF v_beat.is_active IS DISTINCT FROM true THEN RAISE EXCEPTION 'Cannot assign retailer to inactive beat'; END IF;

  SELECT * INTO v_current FROM public.retailer_beat_assignments
    WHERE retailer_id = p_retailer_id AND is_current
    LIMIT 1;

  IF FOUND AND v_current.beat_id = p_new_beat_id THEN
    RETURN jsonb_build_object('status','noop','assignment_id', v_current.id);
  END IF;

  IF FOUND THEN
    UPDATE public.retailer_beat_assignments
       SET assigned_to = now(),
           is_current = false,
           removed_by = v_user,
           transfer_reason = COALESCE(transfer_reason, p_reason),
           updated_at = now()
     WHERE id = v_current.id;
  END IF;

  INSERT INTO public.retailer_beat_assignments(
    retailer_id, beat_id, beat_name, assigned_from, is_current, assigned_by, transfer_reason, user_id
  ) VALUES (
    p_retailer_id, p_new_beat_id, v_beat.beat_name, now(), true, v_user, p_reason, v_retailer.user_id
  );

  UPDATE public.retailers
     SET beat_id = p_new_beat_id, beat_name = v_beat.beat_name, updated_at = now()
   WHERE id = p_retailer_id;

  INSERT INTO public.beat_audit_log(beat_id, action, metadata, performed_by)
  VALUES (p_new_beat_id,
          CASE WHEN v_current.beat_id IS NULL THEN 'RETAILER_ASSIGNED_TO_BEAT' ELSE 'RETAILER_TRANSFERRED' END,
          jsonb_build_object('retailer_id', p_retailer_id, 'from_beat_id', v_current.beat_id, 'to_beat_id', p_new_beat_id, 'reason', p_reason),
          v_user);

  RETURN jsonb_build_object('status','ok','from_beat_id', v_current.beat_id, 'to_beat_id', p_new_beat_id);
END $function$;
CREATE OR REPLACE FUNCTION public.can_delete_beat(p_beat_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  reasons text[] := ARRAY[]::text[];
  cnt int;
BEGIN
  -- Retailers currently assigned (blocks delete)
  SELECT count(*) INTO cnt FROM public.retailers 
  WHERE beat_id = p_beat_id;
  IF cnt > 0 THEN reasons := reasons || 
    format('%s retailer(s) currently assigned', cnt); END IF;

  -- Historical retailer assignments (blocks delete)
  SELECT count(*) INTO cnt FROM public.retailer_beat_assignments 
  WHERE beat_id = p_beat_id;
  IF cnt > 0 THEN reasons := reasons || 
    format('%s historical retailer assignment(s)', cnt); END IF;

  -- Visits via retailers join (visits has no direct beat_id column)
  SELECT count(*) INTO cnt
  FROM public.visits v
  JOIN public.retailers r ON r.id = v.retailer_id
  WHERE r.beat_id = p_beat_id;
  IF cnt > 0 THEN reasons := reasons || 
    format('%s visit record(s)', cnt); END IF;

  -- Orders (blocks delete — financial records)
  IF to_regclass('public.orders') IS NOT NULL THEN
    BEGIN
      EXECUTE 'SELECT count(*) FROM public.orders WHERE beat_id = $1' 
      INTO cnt USING p_beat_id;
      IF cnt > 0 THEN reasons := reasons || 
        format('%s order record(s)', cnt); END IF;
    EXCEPTION WHEN undefined_column THEN NULL;
    END;
  END IF;

  -- Beat plans (blocks delete)
  SELECT count(*) INTO cnt FROM public.beat_plans 
  WHERE beat_id = p_beat_id;
  IF cnt > 0 THEN reasons := reasons || 
    format('%s beat plan record(s)', cnt); END IF;

  -- Daily beat plans (blocks delete)
  SELECT count(*) INTO cnt FROM public.daily_beat_plans 
  WHERE beat_id = p_beat_id;
  IF cnt > 0 THEN reasons := reasons || 
    format('%s tour-plan record(s)', cnt); END IF;

  -- Joint sales sessions (blocks delete)
  SELECT count(*) INTO cnt FROM public.joint_sales_sessions
  WHERE beat_id = p_beat_id;
  IF cnt > 0 THEN reasons := reasons || 
    format('%s joint sales session(s)', cnt); END IF;

  -- Route execution history (blocks delete)
  SELECT count(*) INTO cnt FROM public.route_execution_history
  WHERE beat_id = p_beat_id;
  IF cnt > 0 THEN reasons := reasons || 
    format('%s route execution record(s)', cnt); END IF;

  -- INTENTIONALLY EXCLUDED (never block delete):
  -- beat_audit_log      → system audit entries, not business data
  -- beat_ownership_history → history table, preserved even after delete
  -- beat_user_access    → access config, cleaned up on delete
  -- beat_coverage_assignments → access config, cleaned up on delete
  -- van_beat_assignments → UUID type, no FK to beats, unrelated table
  -- van_inward_grn      → UUID type, no FK to beats
  -- van_stock           → UUID type, no FK to beats
  -- whatsapp_sessions   → UUID type, no FK to beats

  RETURN jsonb_build_object(
    'deletable', array_length(reasons, 1) IS NULL,
    'reasons', reasons
  );
END
$function$;
CREATE OR REPLACE FUNCTION public.tg_beats_audit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.beat_audit_log(beat_id, action, metadata, performed_by)
    VALUES (NEW.beat_id, 'BEAT_CREATED',
            jsonb_build_object('beat_name', NEW.beat_name), COALESCE(NEW.created_by, auth.uid()));
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.beat_name IS DISTINCT FROM OLD.beat_name
       OR NEW.category IS DISTINCT FROM OLD.category
       OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
       OR NEW.territory_id IS DISTINCT FROM OLD.territory_id THEN
      INSERT INTO public.beat_audit_log(beat_id, action, metadata, performed_by)
      VALUES (NEW.beat_id, 'BEAT_UPDATED',
              jsonb_build_object(
                'old', jsonb_build_object('beat_name', OLD.beat_name, 'category', OLD.category, 'owner_id', OLD.owner_id, 'territory_id', OLD.territory_id),
                'new', jsonb_build_object('beat_name', NEW.beat_name, 'category', NEW.category, 'owner_id', NEW.owner_id, 'territory_id', NEW.territory_id)
              ),
              auth.uid());
    END IF;
  END IF;
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.user_has_action_permission(_user_id uuid, _action text, _perm text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result boolean;
BEGIN
  IF _perm NOT IN ('can_read','can_create','can_edit','can_delete','can_view_all','can_modify_all') THEN
    RAISE EXCEPTION 'Invalid permission column: %', _perm;
  END IF;
  EXECUTE format($f$
    SELECT EXISTS (
      SELECT 1
      FROM public.user_profiles up
      JOIN public.profile_object_permissions pop ON pop.profile_id = up.profile_id
      WHERE up.user_id = $1
        AND pop.object_name = $2
        AND pop.%I = true
    )
  $f$, _perm)
  INTO result
  USING _user_id, _action;
  RETURN COALESCE(result, false);
END;
$function$;
CREATE OR REPLACE FUNCTION public.user_has_permission(_user_id uuid, _object text, _perm text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result boolean := false;
BEGIN
  IF _perm NOT IN ('can_read','can_create','can_edit','can_delete','can_view_all','can_modify_all') THEN
    RAISE EXCEPTION 'Invalid permission: %', _perm;
  END IF;

  -- NOTE: is_system_admin short-circuit intentionally removed.
  -- System Administrators get their permissions from profile_object_permissions
  -- like every other profile. Admin rights != business data visibility.

  -- Check direct user-level permission overrides first
  EXECUTE format(
    'SELECT COALESCE(%I, false) FROM user_object_permissions
     WHERE user_id = $1 AND object_name = $2 LIMIT 1', _perm)
  INTO result USING _user_id, _object;
  IF result THEN RETURN true; END IF;

  -- Check coverage permission assignments (time-bounded)
  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1 FROM coverage_permission_assignments cpa
       JOIN permission_set_group_permissions psgp ON psgp.group_id = cpa.permission_set_id
       WHERE cpa.user_id = $1
         AND psgp.object_name = $2
         AND psgp.%I = true
         AND cpa.is_active = true
         AND cpa.start_date <= CURRENT_DATE
         AND cpa.end_date >= CURRENT_DATE
     )', _perm)
  INTO result USING _user_id, _object;
  IF result THEN RETURN true; END IF;

  -- Check permission set groups
  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1 FROM permission_set_group_users psgu
       JOIN permission_set_group_permissions psgp ON psgp.group_id = psgu.group_id
       WHERE psgu.user_id = $1
         AND psgp.object_name = $2
         AND psgp.%I = true
     )', _perm)
  INTO result USING _user_id, _object;
  IF result THEN RETURN true; END IF;

  -- Check security profile permissions
  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1 FROM user_profiles up
       JOIN profile_object_permissions pop ON pop.profile_id = up.profile_id
       WHERE up.user_id = $1
         AND pop.object_name = $2
         AND pop.%I = true
     )', _perm)
  INTO result USING _user_id, _object;
  RETURN COALESCE(result, false);
END;
$function$;
CREATE OR REPLACE FUNCTION public.user_has_beat_access(_user_id uuid, _beat_id text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM beats WHERE beat_id = _beat_id AND user_id = _user_id
    UNION ALL
    SELECT 1 FROM beat_user_access
    WHERE beat_id = _beat_id AND user_id = _user_id AND is_active = true
      AND (effective_from IS NULL OR effective_from <= now())
      AND (effective_to IS NULL OR effective_to > now())
    UNION ALL
    SELECT 1 FROM beat_coverage_assignments
    WHERE beat_id = _beat_id AND coverage_user_id = _user_id AND is_active = true
      AND start_date <= CURRENT_DATE AND end_date >= CURRENT_DATE
  );
$function$;
CREATE OR REPLACE FUNCTION public.transfer_beat_complete(p_beat_id text, p_new_owner_id uuid, p_transferred_by uuid, p_reason text DEFAULT ''::text, p_effective_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_beat           beats%ROWTYPE;
  v_old_owner_id   UUID;
  v_old_owner_name TEXT;
  v_new_owner_name TEXT;
  v_retailer_count INT;
BEGIN
  -- 1. Permission check via Security module
  IF NOT user_has_permission(p_transferred_by, 'action_beat_transfer', 'can_create') THEN
    RAISE EXCEPTION 'Permission denied: action_beat_transfer required';
  END IF;

  -- 2. Fetch beat
  SELECT * INTO v_beat FROM beats WHERE beat_id = p_beat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Beat not found: %', p_beat_id;
  END IF;

  -- 3. Fetch owner names from profiles
  v_old_owner_id := COALESCE(v_beat.owner_id, v_beat.user_id);
  SELECT COALESCE(full_name, username) INTO v_old_owner_name 
  FROM profiles WHERE id = v_old_owner_id;
  SELECT COALESCE(full_name, username) INTO v_new_owner_name 
  FROM profiles WHERE id = p_new_owner_id;

  -- 4. Update beat ownership
  UPDATE beats SET
    user_id        = p_new_owner_id,
    owner_id       = p_new_owner_id,
    owner_name     = v_new_owner_name,
    transferred_at = now(),
    transferred_by = p_transferred_by,
    updated_by     = p_transferred_by,
    updated_at     = now()
  WHERE beat_id = p_beat_id;

  -- 5. Update all retailers on this beat (bypasses RLS via SECURITY DEFINER)
  UPDATE retailers SET
    user_id    = p_new_owner_id,
    owner_id   = p_new_owner_id,
    owner_name = v_new_owner_name,
    updated_at = now()
  WHERE beat_id = p_beat_id;
  GET DIAGNOSTICS v_retailer_count = ROW_COUNT;

  -- 6. Beat ownership history
  INSERT INTO beat_ownership_history(
    beat_id, beat_name, old_owner_id, old_owner_name,
    new_owner_id, new_owner_name, transferred_by,
    transferred_at, reason, effective_date
  ) VALUES (
    p_beat_id, v_beat.beat_name, v_old_owner_id, v_old_owner_name,
    p_new_owner_id, v_new_owner_name, p_transferred_by,
    now(), p_reason, p_effective_date
  );

  -- 7. Per-retailer ownership history
  INSERT INTO retailer_owner_history(
    retailer_id, retailer_name, old_user_id, old_user_name,
    new_user_id, new_user_name, changed_by, reason, beat_id
  )
  SELECT id, name, v_old_owner_id, v_old_owner_name,
    p_new_owner_id, v_new_owner_name,
    p_transferred_by, p_reason, p_beat_id
  FROM retailers WHERE beat_id = p_beat_id;

  -- 8. Revoke old owner's beat_user_access (clean up)
  UPDATE beat_user_access 
  SET is_active = false
  WHERE beat_id = p_beat_id AND user_id = v_old_owner_id;

  -- 9. Return result
  RETURN jsonb_build_object(
    'success', true,
    'beat_name', v_beat.beat_name,
    'old_owner', v_old_owner_name,
    'new_owner', v_new_owner_name,
    'retailers_transferred', v_retailer_count
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.calculate_retailer_quality_score(p_retailer_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r public.retailers%ROWTYPE;
  score integer := 0;
  has_first_visit boolean := false;
  has_first_order boolean := false;
BEGIN
  SELECT * INTO r FROM public.retailers WHERE id = p_retailer_id;
  IF NOT FOUND THEN RETURN 0; END IF;

  -- Basic info scoring
  IF r.name IS NOT NULL AND length(trim(r.name)) > 1 THEN score := score + 5; END IF;
  IF r.phone IS NOT NULL AND length(regexp_replace(r.phone, '\D', '', 'g')) >= 10 THEN score := score + 10; END IF;
  IF r.address IS NOT NULL AND length(trim(r.address)) > 3 THEN score := score + 5; END IF;
  IF r.category IS NOT NULL THEN score := score + 5; END IF;
  IF r.gst_number IS NOT NULL THEN score := score + 5; END IF;
  IF r.latitude IS NOT NULL AND r.longitude IS NOT NULL THEN score := score + 5; END IF;
  IF r.verification_address = true THEN score := score + 5; END IF;
  IF r.photo_url IS NOT NULL THEN score := score + 5; END IF;
  IF r.shop_front_visible = true THEN score := score + 5; END IF;
  IF r.owner_name IS NOT NULL THEN score := score + 5; END IF;
  IF r.alternate_phone IS NOT NULL THEN score := score + 3; END IF;
  IF r.distributor_id IS NOT NULL THEN score := score + 5; END IF;
  IF r.beat_id IS NOT NULL THEN score := score + 3; END IF;
  IF r.retail_type IS NOT NULL THEN score := score + 4; END IF;
  IF r.whatsapp_verified = true THEN score := score + 10; END IF;
  IF r.retailer_confirmed = true THEN score := score + 10; END IF;
  IF r.verified = true THEN score := score + 2; END IF;

  has_first_visit := r.first_visit_completed OR EXISTS (SELECT 1 FROM public.visits v WHERE v.retailer_id = r.id LIMIT 1);
  has_first_order := r.first_order_placed OR EXISTS (SELECT 1 FROM public.orders o WHERE o.retailer_id = r.id LIMIT 1);
  IF has_first_visit THEN score := score + 5; END IF;
  IF has_first_order THEN score := score + 5; END IF;

  score := greatest(0, least(100, score));

  -- Update ONLY verification_score (not quality_status which doesn't exist)
  UPDATE public.retailers
     SET verification_score = score,
         quality_last_calculated_at = now()
   WHERE id = p_retailer_id;

  RETURN score;
END;
$function$;
CREATE OR REPLACE FUNCTION public.trg_retailer_duplicate_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  NEW.duplicate_risk_score := public.detect_retailer_duplicates(
    NEW.id, NEW.phone, NEW.gst_number, NEW.latitude, NEW.longitude, NEW.name, NEW.address
  );
  RETURN NEW;
END; $function$;
CREATE OR REPLACE FUNCTION public.is_subordinate_of(_manager uuid, _target uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.get_all_subordinates(_manager) s
    WHERE s.subordinate_user_id = _target AND s.level > 0
  );
$function$;
CREATE OR REPLACE FUNCTION public.set_company_feature(p_company_id uuid, p_feature_key text, p_enabled boolean, p_cascade boolean DEFAULT false)
 RETURNS TABLE(success boolean, message text, feature_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_feature_id UUID;
  v_current_enabled BOOLEAN;
  v_dependency_record RECORD;
BEGIN
  -- Get feature ID from feature_key
  SELECT id INTO v_feature_id
  FROM public.feature_flags
  WHERE feature_key = p_feature_key;

  IF v_feature_id IS NULL THEN
    RETURN QUERY
      SELECT FALSE::BOOLEAN, 'Feature not found'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  -- Get current state for audit
  SELECT cfc.is_enabled INTO v_current_enabled
  FROM public.company_feature_config cfc
  WHERE cfc.company_id = p_company_id
  AND cfc.feature_id = v_feature_id;

  -- If we're enabling and cascade is true, auto-enable hard dependencies
  IF p_enabled = TRUE AND p_cascade = TRUE THEN
    FOR v_dependency_record IN
      SELECT fd.depends_on_feature_id
      FROM public.feature_dependencies fd
      WHERE fd.feature_id = v_feature_id
      AND fd.dependency_type = 'hard'
    LOOP
      -- Recursively enable dependency
      INSERT INTO public.company_feature_config 
        (company_id, feature_id, is_enabled, updated_by)
      VALUES 
        (p_company_id, v_dependency_record.depends_on_feature_id, TRUE, auth.uid())
      ON CONFLICT (company_id, feature_id) 
      DO UPDATE SET 
        is_enabled = TRUE, 
        updated_by = auth.uid(), 
        updated_at = NOW();
    END LOOP;
  END IF;

  -- Upsert into company_feature_config
  INSERT INTO public.company_feature_config 
    (company_id, feature_id, is_enabled, updated_by)
  VALUES 
    (p_company_id, v_feature_id, p_enabled, auth.uid())
  ON CONFLICT (company_id, feature_id)
  DO UPDATE SET 
    is_enabled = p_enabled,
    updated_by = auth.uid(),
    updated_at = NOW();

  -- Log to audit table
  INSERT INTO public.feature_flag_audit 
    (feature_flag_id, changed_by, old_value, new_value, company_id)
  VALUES 
    (v_feature_id, auth.uid(), COALESCE(v_current_enabled, TRUE), p_enabled, p_company_id);

  RETURN QUERY
    SELECT TRUE::BOOLEAN, 'Feature updated successfully'::TEXT, v_feature_id;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_effective_features(p_company_id uuid, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(feature_id uuid, feature_key text, feature_name text, description text, category text, enabled boolean, global_enabled boolean, company_override boolean, role_override boolean, user_override boolean, source text, blocked_by text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid := COALESCE(p_user_id, auth.uid());
  v_role uuid;
BEGIN
  SELECT up.profile_id INTO v_role
  FROM public.user_profiles up
  WHERE up.user_id = v_user
  LIMIT 1;

  RETURN QUERY
  WITH role_override AS (
    SELECT rfc.feature_id, rfc.is_enabled
    FROM public.role_feature_config rfc
    WHERE v_role IS NOT NULL AND rfc.role_id = v_role
  ),
  base AS (
    SELECT
      ff.id AS feature_id,
      ff.feature_key,
      ff.feature_name,
      ff.description,
      ff.category,
      ff.is_enabled AS global_enabled,
      cfc.is_enabled AS company_override,
      ro.is_enabled AS role_override,
      ufc.is_enabled AS user_override
    FROM public.feature_flags ff
    LEFT JOIN public.company_feature_config cfc
      ON cfc.feature_id = ff.id AND cfc.company_id = p_company_id
    LEFT JOIN role_override ro ON ro.feature_id = ff.id
    LEFT JOIN public.user_feature_config ufc
      ON ufc.feature_id = ff.id AND ufc.user_id = v_user
  ),
  resolved AS (
    SELECT b.*,
      CASE
        WHEN b.global_enabled = false THEN false
        WHEN b.user_override IS NOT NULL THEN b.user_override
        WHEN b.role_override IS NOT NULL THEN b.role_override
        WHEN b.company_override IS NOT NULL THEN b.company_override
        ELSE b.global_enabled
      END AS resolved_enabled,
      CASE
        WHEN b.global_enabled = false THEN 'global'
        WHEN b.user_override IS NOT NULL THEN 'user'
        WHEN b.role_override IS NOT NULL THEN 'role'
        WHEN b.company_override IS NOT NULL THEN 'company'
        ELSE 'default'
      END AS resolved_source
    FROM base b
  ),
  with_deps AS (
    SELECT r.feature_id, r.feature_key, r.feature_name, r.description, r.category,
           r.global_enabled, r.company_override, r.role_override, r.user_override,
           r.resolved_enabled, r.resolved_source,
      COALESCE(
        ARRAY_AGG(dep_ff.feature_key) FILTER (
          WHERE fd.dependency_type = 'hard'
            AND dep_resolved.resolved_enabled = false
        ),
        ARRAY[]::text[]
      ) AS blocked_by
    FROM resolved r
    LEFT JOIN public.feature_dependencies fd ON fd.feature_id = r.feature_id
    LEFT JOIN public.feature_flags dep_ff ON dep_ff.id = fd.depends_on_feature_id
    LEFT JOIN resolved dep_resolved ON dep_resolved.feature_id = fd.depends_on_feature_id
    GROUP BY r.feature_id, r.feature_key, r.feature_name, r.description, r.category,
             r.global_enabled, r.company_override, r.role_override, r.user_override,
             r.resolved_enabled, r.resolved_source
  )
  SELECT
    w.feature_id,
    w.feature_key,
    w.feature_name,
    w.description,
    w.category,
    (w.resolved_enabled AND COALESCE(array_length(w.blocked_by, 1), 0) = 0) AS enabled,
    w.global_enabled,
    w.company_override,
    w.role_override,
    w.user_override,
    w.resolved_source AS source,
    w.blocked_by
  FROM with_deps w
  ORDER BY w.category, w.feature_name;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_sales_quantity_report(p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_distributor_id uuid DEFAULT NULL::uuid, p_user_id uuid DEFAULT NULL::uuid, p_product_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(product_id uuid, product_name text, uom_code text, uom_name text, uom_category text, is_base_unit boolean, quantity_in_unit numeric, order_count bigint, line_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH

  -- 1. Resolve each order_item to a base quantity (in the product's base UOM)
  --    Priority: use stored conversion_to_base snapshot on order_item if present,
  --    else join product_uom_mapping, else treat quantity as already in base.
  line_base AS (
    SELECT
      oi.order_id,
      COALESCE(oi.product_id, NULL)                             AS product_id,
      oi.product_name,
      oi.quantity,
      -- Snapshot wins; fall back to live mapping; fall back to 1 (assume base)
      COALESCE(
        oi.conversion_to_base,
        pum_snap.conversion_to_base,
        1
      )                                                          AS ctb,
      o.order_date
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    -- live mapping keyed by product + uom (for rows that stored uom_id)
    LEFT JOIN product_uom_mapping pum_snap
           ON pum_snap.product_id = oi.product_id
          AND pum_snap.uom_id     = oi.uom_id
          AND COALESCE(pum_snap.is_active, true)
    WHERE o.status NOT IN ('cancelled', 'rejected', 'replaced')
      AND (p_date_from   IS NULL OR o.order_date >= p_date_from)
      AND (p_date_to     IS NULL OR o.order_date <= p_date_to)
      AND (p_distributor_id IS NULL OR o.distributor_id = p_distributor_id)
      AND (p_user_id     IS NULL OR o.user_id = p_user_id)
      AND (p_product_id  IS NULL OR oi.product_id = p_product_id)
  ),

  -- 2. Sum base quantity per product
  product_base AS (
    SELECT
      lb.product_id,
      lb.product_name,
      SUM(lb.quantity * lb.ctb) AS total_base_qty,
      COUNT(DISTINCT lb.order_id) AS order_count,
      COUNT(*)                    AS line_count
    FROM line_base lb
    GROUP BY lb.product_id, lb.product_name
  ),

  -- 3. For each product, get all its active UOM mappings
  product_units AS (
    SELECT
      pum.product_id,
      um.code          AS uom_code,
      um.name          AS uom_name,
      um.category      AS uom_category,
      pum.is_base      AS is_base_unit,
      NULLIF(pum.conversion_to_base, 0) AS ctb
    FROM product_uom_mapping pum
    JOIN uom_master um ON um.id = pum.uom_id
    WHERE COALESCE(pum.is_active, true)
  )

  -- 4. Cross product base totals with all their units → convert
  SELECT
    pb.product_id,
    pb.product_name,
    pu.uom_code,
    pu.uom_name,
    pu.uom_category,
    pu.is_base_unit,
    ROUND(pb.total_base_qty / pu.ctb, 6)   AS quantity_in_unit,
    pb.order_count,
    pb.line_count
  FROM product_base pb
  JOIN product_units pu ON pu.product_id = pb.product_id
  WHERE pb.product_id IS NOT NULL  -- exclude legacy rows with no product linkage
  ORDER BY pb.product_name, pu.is_base_unit DESC, pu.uom_code;
$function$;
CREATE OR REPLACE FUNCTION public.get_sales_quantity_summary(p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_distributor_id uuid DEFAULT NULL::uuid, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(product_id uuid, product_name text, base_unit_code text, base_unit_category text, total_base_qty numeric, total_kg_or_litre numeric, total_pieces numeric, order_count bigint, line_count bigint, total_value numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH line_agg AS (
    SELECT
      oi.product_id,
      oi.product_name,
      SUM(oi.quantity * COALESCE(oi.conversion_to_base,
            (SELECT pum2.conversion_to_base
               FROM product_uom_mapping pum2
              WHERE pum2.product_id = oi.product_id
                AND pum2.uom_id = oi.uom_id
                AND COALESCE(pum2.is_active,true)
              LIMIT 1),
            1))                              AS total_base_qty,
      COUNT(DISTINCT oi.order_id)            AS order_count,
      COUNT(*)                               AS line_count,
      SUM(oi.total)                          AS total_value
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.status NOT IN ('cancelled','rejected','replaced')
      AND (p_date_from      IS NULL OR o.order_date >= p_date_from)
      AND (p_date_to        IS NULL OR o.order_date <= p_date_to)
      AND (p_distributor_id IS NULL OR o.distributor_id = p_distributor_id)
      AND (p_user_id        IS NULL OR o.user_id = p_user_id)
      AND oi.product_id IS NOT NULL
    GROUP BY oi.product_id, oi.product_name
  ),
  base_info AS (
    SELECT DISTINCT ON (pum.product_id)
      pum.product_id,
      um.code     AS base_unit_code,
      um.category AS base_unit_category
    FROM product_uom_mapping pum
    JOIN uom_master um ON um.id = pum.uom_id
    WHERE pum.is_base = true
    ORDER BY pum.product_id
  ),
  piece_ctb AS (
    SELECT DISTINCT ON (pum.product_id)
      pum.product_id,
      NULLIF(pum.conversion_to_base, 0) AS piece_ctb
    FROM product_uom_mapping pum
    JOIN uom_master um ON um.id = pum.uom_id
    WHERE UPPER(um.code) = 'PIECE'
      AND COALESCE(pum.is_active, true)
    ORDER BY pum.product_id
  )
  SELECT
    la.product_id,
    la.product_name,
    bi.base_unit_code,
    bi.base_unit_category,
    ROUND(la.total_base_qty, 4)                       AS total_base_qty,
    CASE
      WHEN bi.base_unit_category IN ('Weight','Volume')
        THEN ROUND(la.total_base_qty / 1000.0, 4)
      ELSE NULL
    END                                               AS total_kg_or_litre,
    CASE
      WHEN pc.piece_ctb IS NOT NULL
        THEN ROUND(la.total_base_qty / pc.piece_ctb, 4)
      ELSE NULL
    END                                               AS total_pieces,
    la.order_count,
    la.line_count,
    ROUND(la.total_value, 2)                          AS total_value
  FROM line_agg la
  LEFT JOIN base_info bi ON bi.product_id = la.product_id
  LEFT JOIN piece_ctb pc ON pc.product_id = la.product_id
  ORDER BY la.product_name;
$function$;
CREATE OR REPLACE FUNCTION public.resolve_quantity_to_base(p_quantity numeric, p_unit_text text, p_uom_id uuid DEFAULT NULL::uuid, p_conversion_snap numeric DEFAULT NULL::numeric, p_product_id uuid DEFAULT NULL::uuid)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p_quantity * COALESCE(
    p_conversion_snap,
    (SELECT pum.conversion_to_base
       FROM product_uom_mapping pum
      WHERE pum.product_id = p_product_id
        AND pum.uom_id = p_uom_id
        AND COALESCE(pum.is_active, true)
      LIMIT 1),
    CASE LOWER(TRIM(COALESCE(p_unit_text, '')))
      WHEN 'gram'  THEN 1 WHEN 'grams' THEN 1 WHEN 'g' THEN 1
      WHEN 'kg' THEN 1000 WHEN 'kilogram' THEN 1000 WHEN 'kilograms' THEN 1000
      WHEN 'ml' THEN 1 WHEN 'millilitre' THEN 1 WHEN 'millilitres' THEN 1
      WHEN 'milliliter' THEN 1 WHEN 'milliliters' THEN 1
      WHEN 'litre' THEN 1000 WHEN 'litres' THEN 1000
      WHEN 'liter' THEN 1000 WHEN 'liters' THEN 1000 WHEN 'l' THEN 1000
      ELSE 1
    END
  );
$function$;
CREATE OR REPLACE FUNCTION public.get_today_sales_summary(p_user_id uuid, p_date date DEFAULT CURRENT_DATE)
 RETURNS TABLE(product_name text, base_unit_code text, base_unit_category text, qty_sold numeric, qty_in_base numeric, qty_kg_or_litre numeric, qty_pieces numeric, revenue numeric, uom_code text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH items AS (
    SELECT
      oi.product_name, oi.product_id, oi.quantity,
      oi.unit, oi.uom_id, oi.uom_code, oi.conversion_to_base,
      COALESCE(oi.total, 0) AS revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.user_id = p_user_id
      AND o.order_date = p_date
      AND o.status NOT IN ('cancelled', 'rejected', 'replaced')
  ),
  with_base AS (
    SELECT
      i.*,
      public.resolve_quantity_to_base(i.quantity, i.unit, i.uom_id, i.conversion_to_base, i.product_id) AS base_qty,
      bi.base_unit_code, bi.base_unit_category, pc.piece_ctb
    FROM items i
    LEFT JOIN LATERAL (
      SELECT um.code AS base_unit_code, um.category AS base_unit_category
      FROM product_uom_mapping pum JOIN uom_master um ON um.id = pum.uom_id
      WHERE pum.product_id = i.product_id AND pum.is_base = true LIMIT 1
    ) bi ON true
    LEFT JOIN LATERAL (
      SELECT NULLIF(pum.conversion_to_base, 0) AS piece_ctb
      FROM product_uom_mapping pum JOIN uom_master um ON um.id = pum.uom_id
      WHERE pum.product_id = i.product_id AND UPPER(um.code) = 'PIECE'
        AND COALESCE(pum.is_active, true) LIMIT 1
    ) pc ON true
  )
  SELECT
    wb.product_name,
    COALESCE(wb.base_unit_code, 'UNIT')          AS base_unit_code,
    COALESCE(wb.base_unit_category, 'Quantity')   AS base_unit_category,
    SUM(wb.quantity)                              AS qty_sold,
    SUM(wb.base_qty)                              AS qty_in_base,
    CASE WHEN COALESCE(wb.base_unit_category,'Quantity') IN ('Weight','Volume')
      THEN ROUND(SUM(wb.base_qty)/1000.0, 4) ELSE NULL END AS qty_kg_or_litre,
    CASE WHEN wb.piece_ctb IS NOT NULL
      THEN ROUND(SUM(wb.base_qty)/wb.piece_ctb, 4) ELSE NULL END AS qty_pieces,
    SUM(wb.revenue)                               AS revenue,
    COALESCE(wb.uom_code, wb.unit, 'UNIT')        AS uom_code
  FROM with_base wb
  GROUP BY wb.product_name, wb.base_unit_code, wb.base_unit_category, wb.piece_ctb, wb.uom_code, wb.unit;
$function$;
CREATE OR REPLACE FUNCTION public.get_distributor_financial_snapshot(p_distributor_id uuid)
 RETURNS TABLE(credit_limit numeric, outstanding numeric, available_credit numeric, credit_utilization_pct numeric, last_payment_date timestamp with time zone, overdue_amount numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_credit_limit numeric := 0; v_outstanding numeric := 0;
  v_last_payment timestamptz; v_overdue numeric := 0;
begin
  select coalesce(dpc.credit_limit, 0) into v_credit_limit
  from public.distributor_payment_config dpc
  where dpc.distributor_id = p_distributor_id;
  v_credit_limit := coalesce(v_credit_limit, 0);

  select coalesce(sum(po.total_amount), 0) - coalesce(sum(po.advance_amount), 0)
    into v_outstanding
  from public.primary_orders po
  where po.distributor_id = p_distributor_id
    and coalesce(po.status, '') not in ('cancelled', 'delivered');
  v_outstanding := greatest(coalesce(v_outstanding, 0), 0);

  select max(dp.payment_date) into v_last_payment
  from public.distributor_payments dp
  where dp.distributor_id = p_distributor_id;

  return query select
    v_credit_limit, v_outstanding,
    greatest(v_credit_limit - v_outstanding, 0),
    case when v_credit_limit > 0 then round((v_outstanding / v_credit_limit) * 100, 2) else 0 end,
    v_last_payment, v_overdue;
end;
$function$;
CREATE OR REPLACE FUNCTION public.log_deleted_record()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid;
  v_user_name text;
  v_record_id text;
  v_old_json jsonb;
BEGIN
  v_user_id := auth.uid();

  SELECT COALESCE(full_name, username, recovery_email, v_user_id::text)
  INTO v_user_name
  FROM public.profiles
  WHERE id = v_user_id;

  v_old_json := to_jsonb(OLD);

  v_record_id := COALESCE(
    (v_old_json->>'id'),
    (v_old_json->>'beat_id'),
    (v_old_json->>'order_id'),
    'unknown'
  );

  INSERT INTO public.deleted_records_audit (
    table_name,
    record_id,
    record_data,
    deleted_by,
    deleted_by_name,
    deleted_at
  ) VALUES (
    TG_TABLE_NAME,
    v_record_id,
    v_old_json,
    v_user_id,
    v_user_name,
    now()
  );

  RETURN OLD;
END;
$function$;
CREATE OR REPLACE FUNCTION public.backfill_retailer_payment_allocations()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_retailer RECORD;
  v_collection RECORD;
  v_processed int := 0;
  v_skipped int := 0;
BEGIN
  -- Caller must be admin
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Only admins may run backfill';
  END IF;

  FOR v_collection IN
    SELECT c.id, c.retailer_id, c.amount
    FROM public.retailer_payment_collections c
    WHERE NOT EXISTS (
      SELECT 1 FROM public.retailer_payment_allocations a WHERE a.collection_id = c.id
    )
    ORDER BY c.created_at ASC
  LOOP
    BEGIN
      PERFORM public.apply_retailer_payment_fifo(
        v_collection.retailer_id, v_collection.amount, v_collection.id
      );
      v_processed := v_processed + 1;
    EXCEPTION WHEN OTHERS THEN
      v_skipped := v_skipped + 1;
    END;
  END LOOP;

  RETURN jsonb_build_object('processed', v_processed, 'skipped', v_skipped);
END;
$function$;
REVOKE ALL ON FUNCTION public.backfill_retailer_payment_allocations() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.backfill_retailer_payment_allocations() TO authenticated;
CREATE OR REPLACE FUNCTION public.sync_retailer_beat_name()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  resolved_name text;
BEGIN
  IF NEW.beat_id IS NULL OR NEW.beat_id = '' OR NEW.beat_id = 'unassigned' THEN
    RETURN NEW;
  END IF;

  -- If beat_name is missing or looks like a beat-id slug, resolve it from beats
  IF NEW.beat_name IS NULL
     OR NEW.beat_name = NEW.beat_id
     OR NEW.beat_name ~ '^beat_[0-9]+_[a-z0-9]+$'
     OR (TG_OP = 'UPDATE' AND NEW.beat_id IS DISTINCT FROM OLD.beat_id)
  THEN
    SELECT b.beat_name INTO resolved_name
    FROM public.beats b
    WHERE b.beat_id = NEW.beat_id
    LIMIT 1;

    IF resolved_name IS NOT NULL THEN
      NEW.beat_name := resolved_name;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_product_tax_from_hsn()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Only act when hsn_code is being set or changed
  IF NEW.hsn_code IS NOT NULL AND NEW.hsn_code != '' AND
     (OLD.hsn_code IS DISTINCT FROM NEW.hsn_code OR NEW.tax_master_id IS NULL)
  THEN
    SELECT tax_master_id INTO NEW.tax_master_id
    FROM public.hsn_master
    WHERE hsn_code = NEW.hsn_code
      AND is_active = true
    ORDER BY effective_from DESC
    LIMIT 1;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_tax_master_rates()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_master_id uuid;
BEGIN
  v_master_id := COALESCE(NEW.tax_master_id, OLD.tax_master_id);

  UPDATE public.tax_masters
  SET
    cgst_rate  = COALESCE((
      SELECT percentage FROM tax_components
      WHERE tax_master_id = v_master_id AND component_type = 'CGST' AND is_enabled = true
      LIMIT 1), 0),
    sgst_rate  = COALESCE((
      SELECT percentage FROM tax_components
      WHERE tax_master_id = v_master_id AND component_type = 'SGST' AND is_enabled = true
      LIMIT 1), 0),
    igst_rate  = COALESCE((
      SELECT percentage FROM tax_components
      WHERE tax_master_id = v_master_id AND component_type = 'IGST' AND is_enabled = true
      LIMIT 1), 0),
    cess_rate  = COALESCE((
      SELECT percentage FROM tax_components
      WHERE tax_master_id = v_master_id AND component_type = 'CESS' AND is_enabled = true
      LIMIT 1), 0),
    total_rate = COALESCE((
      SELECT percentage FROM tax_components
      WHERE tax_master_id = v_master_id AND component_type = 'CGST' AND is_enabled = true LIMIT 1), 0)
    + COALESCE((
      SELECT percentage FROM tax_components
      WHERE tax_master_id = v_master_id AND component_type = 'SGST' AND is_enabled = true LIMIT 1), 0)
    + COALESCE((
      SELECT percentage FROM tax_components
      WHERE tax_master_id = v_master_id AND component_type = 'CESS' AND is_enabled = true LIMIT 1), 0),
    updated_at = now()
  WHERE id = v_master_id;

  RETURN COALESCE(NEW, OLD);
END;
$function$;
-- An older version with other parameters would be ambiguous next to the new one.
DROP FUNCTION IF EXISTS public.cancel_order_atomic(uuid, text, uuid);
CREATE OR REPLACE FUNCTION public.cancel_order_atomic(p_order_id uuid, p_reason text, p_cancelled_by uuid, p_settlement_method text DEFAULT NULL::text, p_settlement_amount numeric DEFAULT 0, p_van_stock_action text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order RECORD;
  v_visit RECORD;
  v_credit_reversed NUMERIC := 0;
  v_gamification_points_reversed NUMERIC := 0;
  v_loyalty_points_reversed NUMERIC := 0;
  v_invoice_cancelled BOOLEAN := false;
  v_visit_reverted BOOLEAN := false;
  v_other_confirmed_orders INT;
  v_gam_row RECORD;
  v_loyalty_row RECORD;
  v_item RECORD;
  v_van_stock RECORD;
  v_van_stock_item RECORD;
  v_invoice RECORD;
  v_cn_id uuid;
  v_cn_number text;
  v_cn_prefix text;
  v_cn_count int;
  v_fy_start int;
  v_fy_end int;
  v_now timestamptz := now();
  v_kpi_id uuid;
  v_settlement_recorded boolean := false;
  v_new_pending numeric;
  v_alloc_freed numeric := 0;
  v_paid_settle numeric := 0;
  v_carry_leftover numeric := 0;
  v_left numeric := 0;
  v_cf_collection uuid;
  v_alloc RECORD;
  v_free_line RECORD;
  v_free_new_stock numeric;
  v_retailer_verified boolean;
  v_unverified_count_reversed boolean := false;
  v_event_audit RECORD;
  v_event_new_sold numeric;
  v_event_stock_items_reversed int := 0;
BEGIN
  IF NOT public.user_has_permission(auth.uid(), 'action_order_cancel', 'can_edit') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your profile does not have permission to cancel orders');
  END IF;

  SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Order not found');
  END IF;

  IF v_order.status = 'cancelled' THEN
    v_new_pending := public.recompute_retailer_pending(v_order.retailer_id);
    RETURN jsonb_build_object('success', true, 'already_cancelled', true, 'retailer_pending', v_new_pending);
  END IF;

  IF v_order.status NOT IN ('confirmed', 'pending') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot cancel order with status: ' || v_order.status);
  END IF;

  UPDATE orders SET
    status = 'cancelled',
    cancelled_at = v_now,
    cancellation_reason = p_reason,
    cancelled_by = p_cancelled_by,
    updated_at = v_now
  WHERE id = p_order_id;

  SELECT * INTO v_invoice FROM invoices WHERE order_id = p_order_id AND status != 'cancelled' LIMIT 1;
  IF FOUND THEN
    UPDATE invoices SET
      status = 'cancelled',
      cancelled_at = v_now,
      cancellation_reason = p_reason,
      updated_at = v_now
    WHERE id = v_invoice.id;
    v_invoice_cancelled := true;
  END IF;

  IF v_order.is_credit_order AND COALESCE(v_order.credit_pending_amount, 0) > 0 THEN
    v_credit_reversed := v_order.credit_pending_amount;
    INSERT INTO credit_ledger (retailer_id, amount, type, reference_id, created_by)
    VALUES (v_order.retailer_id, -v_credit_reversed, 'order_cancel', p_order_id, p_cancelled_by);
  END IF;

  SELECT COALESCE(SUM(amount_applied), 0) INTO v_alloc_freed
    FROM retailer_payment_allocations WHERE order_id = p_order_id;
  v_paid_settle := CASE WHEN v_alloc_freed > 0
                        THEN v_alloc_freed
                        ELSE COALESCE(v_order.credit_paid_amount, 0) END;

  IF v_order.is_credit_order AND v_paid_settle > 0 THEN
    IF p_settlement_method = 'carry_forward' THEN
      IF v_alloc_freed > 0 THEN
        FOR v_alloc IN
          SELECT collection_id, SUM(amount_applied) AS amt
          FROM retailer_payment_allocations
          WHERE order_id = p_order_id
          GROUP BY collection_id
        LOOP
          v_left := public.reflow_allocation_fifo(
                      v_order.retailer_id, v_alloc.collection_id, v_alloc.amt, p_order_id);
          v_carry_leftover := v_carry_leftover + v_left;
        END LOOP;
        DELETE FROM retailer_payment_allocations WHERE order_id = p_order_id;
      ELSE
        INSERT INTO retailer_payment_collections
          (retailer_id, amount, payment_method, collected_by_user_id, notes)
        VALUES
          (v_order.retailer_id, v_paid_settle, 'carry_forward', p_cancelled_by,
           'Carry-forward from cancelled order ' || COALESCE(v_order.invoice_number, p_order_id::text))
        RETURNING id INTO v_cf_collection;

        v_carry_leftover := public.reflow_allocation_fifo(
                              v_order.retailer_id, v_cf_collection, v_paid_settle, p_order_id);
      END IF;

      IF v_carry_leftover > 0 THEN
        INSERT INTO credit_ledger (retailer_id, amount, type, reference_id, created_by)
        VALUES (v_order.retailer_id, -v_carry_leftover, 'cancel_carry_forward', p_order_id, p_cancelled_by);
      END IF;
      v_settlement_recorded := true;

    ELSIF p_settlement_method = 'refund' THEN
      DELETE FROM retailer_payment_allocations WHERE order_id = p_order_id;
      INSERT INTO credit_ledger (retailer_id, amount, type, reference_id, created_by)
      VALUES (v_order.retailer_id, -v_paid_settle, 'cancel_refund', p_order_id, p_cancelled_by);
      v_settlement_recorded := true;

    ELSIF p_settlement_method = 'credit_note' THEN
      DELETE FROM retailer_payment_allocations WHERE order_id = p_order_id;

      v_fy_start := CASE WHEN EXTRACT(MONTH FROM v_now) >= 4
                         THEN EXTRACT(YEAR FROM v_now)::int
                         ELSE EXTRACT(YEAR FROM v_now)::int - 1 END;
      v_fy_end := v_fy_start + 1;
      v_cn_prefix := 'CN/' || RIGHT(v_fy_start::text, 2) || '-' || RIGHT(v_fy_end::text, 2) || '/';
      SELECT COUNT(*) INTO v_cn_count FROM credit_notes WHERE credit_note_number LIKE v_cn_prefix || '%';
      v_cn_number := v_cn_prefix || LPAD((v_cn_count + 1)::text, 3, '0');

      INSERT INTO credit_notes (
        credit_note_number, credit_note_date, retailer_id, retailer_name,
        reason, reason_notes, sub_total, sgst_total, cgst_total,
        total_amount, status, created_by
      ) VALUES (
        v_cn_number, v_now::date, v_order.retailer_id,
        (SELECT name FROM retailers WHERE id = v_order.retailer_id),
        'order_cancellation',
        'Cancellation of order ' || COALESCE(v_order.invoice_number, p_order_id::text) || ': ' || p_reason,
        v_paid_settle, 0, 0, v_paid_settle, 'issued', p_cancelled_by
      ) RETURNING id INTO v_cn_id;

      FOR v_item IN SELECT * FROM order_items WHERE order_id = p_order_id LOOP
        INSERT INTO credit_note_items (
          credit_note_id, original_order_id, original_invoice_number, product_id,
          product_name, hsn_code, unit, quantity, rate, total,
          taxable_amount, sgst_amount, cgst_amount
        ) VALUES (
          v_cn_id, p_order_id, v_order.invoice_number, v_item.product_id,
          v_item.product_name, v_item.hsn_code, v_item.unit,
          v_item.quantity, v_item.rate, v_item.total,
          COALESCE(v_item.total - COALESCE(v_item.sgst_amount,0) - COALESCE(v_item.cgst_amount,0), v_item.total),
          COALESCE(v_item.sgst_amount, 0), COALESCE(v_item.cgst_amount, 0)
        );
      END LOOP;
      v_settlement_recorded := true;

    ELSE
      DELETE FROM retailer_payment_allocations WHERE order_id = p_order_id;
      INSERT INTO credit_ledger (retailer_id, amount, type, reference_id, created_by)
      VALUES (v_order.retailer_id, -v_paid_settle, 'cancel_carry_forward', p_order_id, p_cancelled_by);
      v_settlement_recorded := true;
    END IF;
  END IF;

  IF p_van_stock_action IS NOT NULL AND p_van_stock_action <> 'not_collected' THEN
    SELECT * INTO v_van_stock FROM van_stock
      WHERE user_id = v_order.user_id AND stock_date = v_order.order_date
      ORDER BY created_at DESC LIMIT 1;
    IF FOUND THEN
      FOR v_item IN SELECT product_id, product_name, quantity, unit FROM order_items WHERE order_id = p_order_id LOOP
        SELECT * INTO v_van_stock_item FROM van_stock_items
          WHERE van_stock_id = v_van_stock.id AND product_id = v_item.product_id::text
          LIMIT 1;
        IF FOUND THEN
          IF p_van_stock_action = 'collected' THEN
            UPDATE van_stock_items SET
              ordered_qty = GREATEST(0, COALESCE(ordered_qty,0) - v_item.quantity::int),
              left_qty    = COALESCE(left_qty,0) + v_item.quantity::int,
              updated_at  = v_now
            WHERE id = v_van_stock_item.id;
          ELSIF p_van_stock_action = 'damaged' THEN
            UPDATE van_stock_items SET
              ordered_qty = GREATEST(0, COALESCE(ordered_qty,0) - v_item.quantity::int),
              updated_at  = v_now
            WHERE id = v_van_stock_item.id;
          END IF;
        END IF;
        IF p_van_stock_action = 'damaged' THEN
          INSERT INTO van_stock_adjustments (
            van_stock_id, adjustment_type, product_id, product_name,
            quantity, reason, created_by
          ) VALUES (
            v_van_stock.id, 'damage', v_item.product_id::text, v_item.product_name,
            v_item.quantity::int,
            'Order ' || COALESCE(v_order.invoice_number, p_order_id::text) || ' cancelled (write-off): ' || p_reason,
            p_cancelled_by
          );
        END IF;
      END LOOP;
    END IF;
  END IF;

  -- Reverse any scheme_free_products stock consumed by this order's free items.
  -- Unconditional (unlike van stock) since it isn't tied to a caller-supplied action.
  FOR v_free_line IN
    SELECT id, other_free_product_id, quantity
      FROM order_items
     WHERE order_id = p_order_id AND other_free_product_id IS NOT NULL
  LOOP
    UPDATE scheme_free_products
       SET stock_quantity = stock_quantity + v_free_line.quantity,
           updated_at = v_now
     WHERE id = v_free_line.other_free_product_id
     RETURNING stock_quantity INTO v_free_new_stock;

    INSERT INTO scheme_free_product_stock_movements
      (scheme_free_product_id, movement_type, quantity, running_balance, order_id, order_item_id, created_by)
    VALUES
      (v_free_line.other_free_product_id, 'reversal', v_free_line.quantity, v_free_new_stock, p_order_id, v_free_line.id, p_cancelled_by);
  END LOOP;

  -- Reverse event stock consumed by this order, if it was placed during an
  -- Activity/Event visit (trg_apply_event_stock_after_order_items deducted
  -- it on insert and left a trail in event_stock_audit — replay that trail
  -- backwards instead of recomputing, so this stays exact even if the order
  -- had unit-conversion adjustments applied on the way in).
  FOR v_event_audit IN
    SELECT event_stock_item_id, event_id, event_stock_day_id, product_id, variant_id,
           order_item_id, visit_id, user_id, SUM(delta_qty) AS total_delta
    FROM event_stock_audit
    WHERE order_id = p_order_id
    GROUP BY event_stock_item_id, event_id, event_stock_day_id, product_id, variant_id, order_item_id, visit_id, user_id
  LOOP
    UPDATE event_stock_items
       SET sold_qty = GREATEST(0, sold_qty - v_event_audit.total_delta),
           updated_at = v_now
     WHERE id = v_event_audit.event_stock_item_id
     RETURNING sold_qty INTO v_event_new_sold;

    IF FOUND THEN
      INSERT INTO event_stock_audit (
        event_stock_item_id, event_id, event_stock_day_id, product_id, variant_id,
        order_id, order_item_id, visit_id, user_id,
        delta_qty, prev_sold_qty, new_sold_qty, source
      ) VALUES (
        v_event_audit.event_stock_item_id, v_event_audit.event_id, v_event_audit.event_stock_day_id,
        v_event_audit.product_id, v_event_audit.variant_id,
        p_order_id, v_event_audit.order_item_id, v_event_audit.visit_id, v_event_audit.user_id,
        -v_event_audit.total_delta, v_event_new_sold + v_event_audit.total_delta, v_event_new_sold,
        'order_cancel_reversal'
      );
      v_event_stock_items_reversed := v_event_stock_items_reversed + 1;
    END IF;
  END LOOP;

  -- Reverse the unverified-order counter bump_unverified_order_count() applied
  -- at placement time (mirrors its own "not verified" check exactly).
  IF v_order.retailer_id IS NOT NULL THEN
    SELECT verified INTO v_retailer_verified FROM retailers WHERE id = v_order.retailer_id;
    IF v_retailer_verified IS DISTINCT FROM true THEN
      UPDATE retailers
         SET unverified_order_count = GREATEST(0, COALESCE(unverified_order_count, 0) - 1)
       WHERE id = v_order.retailer_id;
      v_unverified_count_reversed := true;
    END IF;
  END IF;

  UPDATE retailers SET
    last_order_date = (
      SELECT MAX(order_date) FROM orders
      WHERE retailer_id = v_order.retailer_id
        AND status = 'confirmed'
        AND id != p_order_id
    ),
    updated_at = v_now
  WHERE id = v_order.retailer_id;

  IF v_order.visit_id IS NOT NULL THEN
    SELECT * INTO v_visit FROM visits WHERE id = v_order.visit_id;
    IF FOUND AND v_visit.status = 'productive' AND COALESCE(v_visit.completion_source, 'order') = 'order' THEN
      SELECT COUNT(*) INTO v_other_confirmed_orders
      FROM orders
      WHERE visit_id = v_order.visit_id AND id != p_order_id AND status = 'confirmed';
      IF v_other_confirmed_orders = 0 THEN
        UPDATE visits SET status='planned', completion_source=NULL, updated_at=v_now WHERE id = v_order.visit_id;
        v_visit_reverted := true;
      END IF;
    END IF;
  END IF;

  FOR v_gam_row IN
    SELECT game_id, user_id, action_id, SUM(points) AS points_to_reverse
    FROM gamification_points
    WHERE reference_id = p_order_id AND reference_type = 'order' AND points > 0
    GROUP BY game_id, user_id, action_id
  LOOP
    INSERT INTO gamification_points (game_id, user_id, action_id, points, reference_type, reference_id, earned_at, metadata)
    VALUES (v_gam_row.game_id, v_gam_row.user_id, v_gam_row.action_id,
            -v_gam_row.points_to_reverse, 'order', p_order_id, v_now,
            jsonb_build_object('type','order_cancellation_reversal','order_id', p_order_id));
    v_gamification_points_reversed := v_gamification_points_reversed + v_gam_row.points_to_reverse;
  END LOOP;

  FOR v_loyalty_row IN
    SELECT program_id, retailer_id, action_id,
           COALESCE(awarded_by_user_id, p_cancelled_by) AS awarded_by_user_id,
           SUM(points) AS points_to_reverse
    FROM retailer_loyalty_points
    WHERE reference_id = p_order_id AND points > 0
    GROUP BY program_id, retailer_id, action_id, COALESCE(awarded_by_user_id, p_cancelled_by)
  LOOP
    INSERT INTO retailer_loyalty_points (program_id, retailer_id, action_id, points, reference_type, reference_id,
                                         earned_at, awarded_by_user_id, metadata, description, visit_id)
    VALUES (v_loyalty_row.program_id, v_loyalty_row.retailer_id, v_loyalty_row.action_id,
            -v_loyalty_row.points_to_reverse, 'order', p_order_id, v_now, v_loyalty_row.awarded_by_user_id,
            jsonb_build_object('type','order_cancellation_reversal','order_id', p_order_id),
            'Order cancellation reversal', v_order.visit_id);
    v_loyalty_points_reversed := v_loyalty_points_reversed + v_loyalty_row.points_to_reverse;
  END LOOP;

  UPDATE gamification_retailer_sequences
    SET consecutive_orders = GREATEST(0, consecutive_orders - 1), updated_at = v_now
    WHERE user_id = v_order.user_id AND retailer_id = v_order.retailer_id;

  UPDATE gamification_daily_tracking
    SET count = GREATEST(0, count - 1), updated_at = v_now
    WHERE user_id = v_order.user_id AND tracking_date = v_order.order_date;

  SELECT id INTO v_kpi_id FROM target_kpi_definitions WHERE kpi_key = 'revenue_contribution' LIMIT 1;
  IF v_kpi_id IS NOT NULL AND v_order.user_id IS NOT NULL THEN
    UPDATE user_period_targets upt
    SET actual_value = public.calculate_revenue_contribution(v_order.user_id, upt.period_start, upt.period_end),
        achievement_percent = CASE WHEN target_value > 0
          THEN ROUND((public.calculate_revenue_contribution(v_order.user_id, upt.period_start, upt.period_end) / target_value) * 100, 2)
          ELSE 0 END,
        last_calculated_at = v_now
    WHERE upt.user_id = v_order.user_id
      AND upt.kpi_id = v_kpi_id
      AND v_order.order_date BETWEEN upt.period_start AND upt.period_end;
  END IF;

  v_new_pending := public.recompute_retailer_pending(v_order.retailer_id);

  INSERT INTO order_cancellation_log (order_id, reason, cancelled_by, reversal_summary)
  VALUES (
    p_order_id, p_reason, p_cancelled_by,
    jsonb_build_object(
      'credit_reversed', v_credit_reversed,
      'paid_settled', v_paid_settle,
      'carry_leftover', v_carry_leftover,
      'gamification_points_reversed', v_gamification_points_reversed,
      'loyalty_points_reversed', v_loyalty_points_reversed,
      'invoice_cancelled', v_invoice_cancelled,
      'visit_reverted', v_visit_reverted,
      'unverified_order_count_reversed', v_unverified_count_reversed,
      'event_stock_items_reversed', v_event_stock_items_reversed,
      'retailer_id', v_order.retailer_id,
      'order_date', v_order.order_date,
      'settlement_method', p_settlement_method,
      'settlement_amount', COALESCE(p_settlement_amount, 0),
      'settlement_recorded', v_settlement_recorded,
      'credit_note_id', v_cn_id,
      'credit_note_number', v_cn_number,
      'van_stock_action', p_van_stock_action,
      'retailer_pending_after', v_new_pending
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'credit_reversed', v_credit_reversed,
    'paid_settled', v_paid_settle,
    'carry_leftover', v_carry_leftover,
    'gamification_points_reversed', v_gamification_points_reversed,
    'loyalty_points_reversed', v_loyalty_points_reversed,
    'invoice_cancelled', v_invoice_cancelled,
    'visit_reverted', v_visit_reverted,
    'unverified_order_count_reversed', v_unverified_count_reversed,
    'event_stock_items_reversed', v_event_stock_items_reversed,
    'retailer_id', v_order.retailer_id,
    'order_date', v_order.order_date,
    'settlement_method', p_settlement_method,
    'settlement_amount', COALESCE(p_settlement_amount, 0),
    'settlement_recorded', v_settlement_recorded,
    'credit_note_id', v_cn_id,
    'credit_note_number', v_cn_number,
    'van_stock_action', p_van_stock_action,
    'retailer_pending', v_new_pending
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.generate_primary_invoices_atomic(p_packing_list_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pl              record;
  v_order           record;
  v_line            record;
  v_invoice_id      uuid;
  v_draft_ref       text;
  v_billed_qty      numeric;
  v_gross           numeric;
  v_discount        numeric;
  v_taxable         numeric;
  v_tax             numeric;
  v_sub_subtotal    numeric;
  v_sub_discount    numeric;
  v_sub_tax         numeric;
  v_due             date;
  v_days            integer;
  v_results         jsonb := '[]'::jsonb;
  v_count           integer := 0;
BEGIN
  SELECT * INTO v_pl FROM public.packing_lists
  WHERE id = p_packing_list_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Packing list not found');
  END IF;
  IF COALESCE(v_pl.order_type, 'secondary') <> 'primary' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not a primary packing list');
  END IF;
  IF v_pl.status NOT IN ('packed', 'ready') THEN
    RETURN jsonb_build_object('success', false,
      'error', 'Packing list must be packed or ready (current: ' || v_pl.status || ')');
  END IF;

  FOR v_order IN
    SELECT po.id, po.distributor_id, po.payment_terms, po.payment_term
    FROM public.primary_orders po
    WHERE po.packing_list_id = p_packing_list_id
  LOOP
    IF EXISTS (SELECT 1 FROM public.primary_invoices WHERE order_id = v_order.id) THEN
      CONTINUE;
    END IF;

    v_sub_subtotal := 0;
    v_sub_discount := 0;
    v_sub_tax      := 0;

    FOR v_line IN
      SELECT poi.id, poi.unit_price, poi.discount_percent, poi.tax_percent,
             COALESCE((
               SELECT SUM(
                 COALESCE(pbatch_totals.packed_total, 0) *
                 CASE WHEN pl_totals.total_allocated > 0
                      THEN s.allocated_qty / pl_totals.total_allocated
                      ELSE 0 END
               )
               FROM public.packing_list_item_sources s
               LEFT JOIN LATERAL (
                 SELECT SUM(COALESCE(b.packed_qty,0)) AS packed_total
                 FROM public.packing_list_item_batches b
                 WHERE b.packing_list_item_id = s.packing_list_item_id
               ) pbatch_totals ON true
               LEFT JOIN LATERAL (
                 SELECT SUM(COALESCE(s2.allocated_qty,0)) AS total_allocated
                 FROM public.packing_list_item_sources s2
                 WHERE s2.packing_list_item_id = s.packing_list_item_id
               ) pl_totals ON true
               WHERE s.order_item_id = poi.id
                 AND s.order_id = v_order.id
                 AND s.packing_list_item_id IN (
                   SELECT id FROM public.packing_list_items WHERE packing_list_id = p_packing_list_id
                 )
             ), 0) AS billed_qty
      FROM public.primary_order_items poi
      WHERE poi.order_id = v_order.id
    LOOP
      v_billed_qty := COALESCE(v_line.billed_qty, 0);
      IF v_billed_qty <= 0 THEN CONTINUE; END IF;

      v_gross    := v_billed_qty * COALESCE(v_line.unit_price, 0);
      v_discount := v_gross * COALESCE(v_line.discount_percent, 0) / 100;
      v_taxable  := v_gross - v_discount;
      v_tax      := v_taxable * COALESCE(v_line.tax_percent, 0) / 100;

      v_sub_subtotal := v_sub_subtotal + v_taxable;
      v_sub_discount := v_sub_discount + v_discount;
      v_sub_tax      := v_sub_tax + v_tax;
    END LOOP;

    v_days := 0;
    IF COALESCE(v_order.payment_terms, v_order.payment_term, '') ~* '^net[_\- ]?\d+$' THEN
      v_days := COALESCE(NULLIF(regexp_replace(COALESCE(v_order.payment_terms, v_order.payment_term, ''), '\D', '', 'g'), ''), '0')::integer;
    END IF;
    v_due := CURRENT_DATE + (v_days || ' days')::interval;

    -- Draft ref ONLY (no official sequence consumed)
    v_draft_ref := 'DRAFT-' || left(replace(gen_random_uuid()::text, '-', ''), 8);

    INSERT INTO public.primary_invoices (
      invoice_number, order_id, distributor_id,
      invoice_date, due_date,
      subtotal, discount_amount, tax_amount, total_amount,
      status
    ) VALUES (
      v_draft_ref, v_order.id, v_order.distributor_id,
      CURRENT_DATE, v_due,
      ROUND(v_sub_subtotal::numeric, 2),
      ROUND(v_sub_discount::numeric, 2),
      ROUND(v_sub_tax::numeric, 2),
      ROUND((v_sub_subtotal + v_sub_tax)::numeric, 2),
      'draft'
    ) RETURNING id INTO v_invoice_id;

    v_results := v_results || jsonb_build_object(
      'invoice_id', v_invoice_id,
      'invoice_number', v_draft_ref,
      'order_id', v_order.id,
      'total_amount', ROUND((v_sub_subtotal + v_sub_tax)::numeric, 2),
      'is_draft', true
    );
    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'packing_list_id', p_packing_list_id,
    'invoices', v_results,
    'count', v_count
  );
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$;
CREATE OR REPLACE FUNCTION public.finalize_primary_invoice_atomic(p_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_inv record;
  v_new_number text;
BEGIN
  SELECT * INTO v_inv FROM public.primary_invoices
  WHERE id = p_invoice_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invoice not found');
  END IF;

  -- Idempotent: re-finalize consumes no new sequence number
  IF v_inv.status = 'finalized' THEN
    RETURN jsonb_build_object(
      'success', true,
      'invoice_id', p_invoice_id,
      'invoice_number', v_inv.invoice_number,
      'status', v_inv.status,
      'already_finalized', true
    );
  END IF;

  -- Claim official PINV number only if invoice still has a DRAFT-... ref
  IF v_inv.invoice_number LIKE 'DRAFT-%' THEN
    v_new_number := public.generate_primary_invoice_number();
  ELSE
    v_new_number := v_inv.invoice_number;
  END IF;

  UPDATE public.primary_invoices
  SET invoice_number = v_new_number,
      status = 'finalized',
      finalized_at = now(),
      finalized_by = COALESCE(auth.uid()::text, finalized_by),
      updated_at = now()
  WHERE id = p_invoice_id;

  RETURN jsonb_build_object(
    'success', true,
    'invoice_id', p_invoice_id,
    'invoice_number', v_new_number,
    'status', 'finalized'
  );
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$;
CREATE OR REPLACE FUNCTION public.recompute_retailer_pending(p_retailer_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_new_pending numeric := 0;
BEGIN
  IF p_retailer_id IS NULL THEN RETURN 0; END IF;
  SELECT COALESCE(SUM(GREATEST(COALESCE(credit_pending_amount, 0), 0)), 0)
    INTO v_new_pending
  FROM public.orders
  WHERE retailer_id = p_retailer_id
    AND COALESCE(status, '') NOT IN ('cancelled','replaced')
    AND is_credit_order = true;
  UPDATE public.retailers SET pending_amount = v_new_pending, updated_at = now() WHERE id = p_retailer_id;
  RETURN v_new_pending;
END;
$function$;
CREATE OR REPLACE FUNCTION public.create_invoice_on_order_confirmed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(NEW.status,'') <> 'confirmed' THEN RETURN NEW; END IF;

  -- An order that was confirmed long ago and has no invoice keeps the number its bill was printed with.
  -- Without this, a payment on an old order would give that order a new number.
  IF TG_OP = 'UPDATE' AND OLD.status = 'confirmed' AND NEW.created_at < now() - interval '7 days' THEN RETURN NEW; END IF;

  BEGIN
    PERFORM public.create_invoice_for_order(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.invoice_generation_failures (order_id, sqlstate, message, context)
    VALUES (NEW.id, SQLSTATE, SQLERRM,
            jsonb_build_object('trigger', TG_NAME, 'op', TG_OP, 'at', now()));
  END;

  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.confirm_primary_delivery_atomic(p_packing_list_id uuid, p_received_by text, p_delivered_at timestamp with time zone, p_pod_photo_url text, p_pod_signature_url text, p_pod_notes text, p_lines jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pl record;
  v_line jsonb;
  v_batch_id uuid;
  v_delivered numeric;
  v_reason text;
  v_delivered_at timestamptz := COALESCE(p_delivered_at, now());
BEGIN
  SELECT * INTO v_pl FROM public.packing_lists WHERE id = p_packing_list_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Packing list not found');
  END IF;

  IF v_pl.status IN ('delivered','completed') THEN
    RETURN jsonb_build_object('success', true, 'packing_list_id', v_pl.id,
      'status', v_pl.status, 'delivered_at', v_pl.delivered_at, 'already_delivered', true);
  END IF;

  IF v_pl.status <> 'dispatched' THEN
    RETURN jsonb_build_object('success', false, 'error',
      'Packing list not in dispatched state (status=' || v_pl.status || ')');
  END IF;

  -- Default delivered_qty = packed/picked when 0
  UPDATE public.packing_list_item_batches plib
  SET delivered_qty = CASE
                        WHEN COALESCE(plib.packed_qty,0) > 0 THEN plib.packed_qty
                        WHEN COALESCE(plib.picked_qty,0) > 0 THEN plib.picked_qty
                        ELSE plib.allocated_qty
                      END
  FROM public.packing_list_items pli
  WHERE pli.id = plib.packing_list_item_id
    AND pli.packing_list_id = p_packing_list_id
    AND COALESCE(plib.delivered_qty,0) = 0;

  IF p_lines IS NOT NULL AND jsonb_typeof(p_lines) = 'array' THEN
    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
      v_batch_id := NULLIF(v_line->>'batch_id','')::uuid;
      v_delivered := NULLIF(v_line->>'delivered_qty','')::numeric;
      v_reason    := NULLIF(v_line->>'short_delivery_reason','');
      IF v_batch_id IS NOT NULL THEN
        UPDATE public.packing_list_item_batches plib
        SET delivered_qty = COALESCE(v_delivered, delivered_qty),
            short_delivery_reason = COALESCE(v_reason, short_delivery_reason)
        FROM public.packing_list_items pli
        WHERE pli.id = plib.packing_list_item_id
          AND pli.packing_list_id = p_packing_list_id
          AND plib.id = v_batch_id;
      END IF;
    END LOOP;
  END IF;

  UPDATE public.packing_lists SET
    pod_photo_url     = COALESCE(NULLIF(p_pod_photo_url,''),     pod_photo_url),
    pod_signature_url = COALESCE(NULLIF(p_pod_signature_url,''), pod_signature_url),
    pod_notes         = COALESCE(NULLIF(p_pod_notes,''),         pod_notes),
    pod_confirmed_by  = COALESCE(auth.uid(), pod_confirmed_by),
    pod_confirmed_at  = now(),
    delivered_at      = v_delivered_at,
    status            = 'delivered',
    notes             = CASE
                          WHEN NULLIF(p_received_by,'') IS NULL THEN notes
                          ELSE COALESCE(notes,'') || E'\nReceived by: ' || p_received_by
                        END,
    updated_at        = now()
  WHERE id = p_packing_list_id;

  UPDATE public.primary_orders SET
    status                = 'delivered',
    actual_delivery_date  = COALESCE(actual_delivery_date, v_delivered_at::date),
    updated_at            = now()
  WHERE packing_list_id = p_packing_list_id;

  RETURN jsonb_build_object(
    'success', true,
    'packing_list_id', p_packing_list_id,
    'status', 'delivered',
    'delivered_at', v_delivered_at
  );
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$;
CREATE OR REPLACE FUNCTION public.is_distributor_owner_of(_distributor_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.distributors
    WHERE id = _distributor_id
      AND owner_id = auth.uid()
  )
$function$;
CREATE OR REPLACE FUNCTION public.sync_primary_packing_list_delivery(p_packing_list_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_total int;
  v_delivered int;
  v_current_status text;
BEGIN
  IF p_packing_list_id IS NULL THEN
    RETURN;
  END IF;

  SELECT status INTO v_current_status
  FROM public.packing_lists
  WHERE id = p_packing_list_id;

  IF v_current_status IS NULL THEN
    RETURN;
  END IF;

  -- Only act when packing list is in 'dispatched' (the only valid transition is
  -- dispatched -> delivered per enforce_packing_list_status_transition).
  IF v_current_status <> 'dispatched' THEN
    RETURN;
  END IF;

  SELECT COUNT(*), COUNT(*) FILTER (WHERE status = 'delivered')
    INTO v_total, v_delivered
  FROM public.primary_orders
  WHERE packing_list_id = p_packing_list_id;

  IF v_total > 0 AND v_delivered = v_total THEN
    UPDATE public.packing_lists
    SET status = 'delivered',
        delivered_at = COALESCE(delivered_at, now()),
        updated_at = now()
    WHERE id = p_packing_list_id
      AND status = 'dispatched';
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.portal_can_read_retailer(p_retailer_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH portal AS (
    SELECT du.distributor_id, d.name AS distributor_name
    FROM public.distributor_users du
    JOIN public.distributors d ON d.id = du.distributor_id
    WHERE du.auth_user_id = auth.uid()
      AND du.is_active = true
    LIMIT 1
  )
  SELECT EXISTS (
    SELECT 1
    FROM public.retailers r
    CROSS JOIN portal p
    WHERE r.id = p_retailer_id
      AND (
        r.distributor_id = p.distributor_id
        OR EXISTS (
          SELECT 1
          FROM public.distributor_retailer_mappings drm
          WHERE drm.distributor_id = p.distributor_id
            AND drm.retailer_id = r.id
        )
        OR lower(coalesce(r.parent_name, '')) = lower(p.distributor_name)
        OR lower(coalesce(r.parent_name, '')) LIKE lower(split_part(p.distributor_name, ' ', 1)) || '%'
      )
  )
$function$;
CREATE OR REPLACE FUNCTION public.portal_can_read_beat(p_beat_id text, p_beat_row_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH portal AS (
    SELECT du.distributor_id, d.name AS distributor_name
    FROM public.distributor_users du
    JOIN public.distributors d ON d.id = du.distributor_id
    WHERE du.auth_user_id = auth.uid()
      AND du.is_active = true
    LIMIT 1
  )
  SELECT EXISTS (
    SELECT 1
    FROM portal p
    WHERE EXISTS (
      SELECT 1
      FROM public.beats b
      WHERE b.beat_id = p_beat_id
        AND b.distributor_id = p.distributor_id
    )
    OR EXISTS (
      SELECT 1
      FROM public.distributor_beat_mappings dbm
      WHERE dbm.distributor_id = p.distributor_id
        AND p_beat_row_id IS NOT NULL
        AND dbm.beat_id = p_beat_row_id
    )
    OR EXISTS (
      SELECT 1
      FROM public.retailers r
      WHERE r.beat_id = p_beat_id
        AND (
          r.distributor_id = p.distributor_id
          OR EXISTS (
            SELECT 1
            FROM public.distributor_retailer_mappings drm
            WHERE drm.distributor_id = p.distributor_id
              AND drm.retailer_id = r.id
          )
          OR lower(coalesce(r.parent_name, '')) = lower(p.distributor_name)
          OR lower(coalesce(r.parent_name, '')) LIKE lower(split_part(p.distributor_name, ' ', 1)) || '%'
        )
    )
  )
$function$;
CREATE OR REPLACE FUNCTION public.portal_can_read_order(p_order_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH portal AS (
    SELECT du.distributor_id, d.name AS distributor_name
    FROM public.distributor_users du
    JOIN public.distributors d ON d.id = du.distributor_id
    WHERE du.auth_user_id = auth.uid()
      AND du.is_active = true
    LIMIT 1
  )
  SELECT EXISTS (
    SELECT 1
    FROM public.orders o
    CROSS JOIN portal p
    LEFT JOIN public.retailers r ON r.id = o.retailer_id
    WHERE o.id = p_order_id
      AND (
        o.distributor_id = p.distributor_id
        OR r.distributor_id = p.distributor_id
        OR EXISTS (
          SELECT 1
          FROM public.distributor_retailer_mappings drm
          WHERE drm.distributor_id = p.distributor_id
            AND drm.retailer_id = o.retailer_id
        )
        OR lower(coalesce(r.parent_name, '')) = lower(p.distributor_name)
        OR lower(coalesce(r.parent_name, '')) LIKE lower(split_part(p.distributor_name, ' ', 1)) || '%'
      )
  )
$function$;
CREATE OR REPLACE FUNCTION public.finalize_order_edit(p_original_order_id uuid, p_replacement_order_id uuid, p_edited_by uuid, p_reason text, p_target_paid numeric DEFAULT NULL::numeric, p_new_collection_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_original orders%ROWTYPE; v_replacement orders%ROWTYPE;
  v_original_total numeric; v_replacement_total numeric; v_new_pending numeric;
  v_alloc RECORD; v_apply numeric; v_left numeric; v_transfer numeric := 0;
  v_repl_pending numeric; v_cf_collection uuid; v_repl_paid numeric; v_excess numeric;
  v_delta numeric; v_free_left numeric := 0; v_alloc2 RECORD; v_take numeric;
  v_orig_snapshot jsonb; v_repl_snapshot jsonb; v_cfg operations_config%ROWTYPE; v_price_mismatch int;
BEGIN
  IF NOT public.can_edit_order(p_original_order_id, p_edited_by) THEN
    RAISE EXCEPTION 'Editing not allowed for this order (locked, no permission, or edit limit reached)';
  END IF;
  SELECT * INTO v_cfg FROM operations_config WHERE id = 1;
  IF COALESCE(v_cfg.edit_require_reason, false) AND COALESCE(p_reason, '') = '' THEN
    RAISE EXCEPTION 'A reason is required to edit this order';
  END IF;
  IF COALESCE(v_cfg.edit_lock_price, false) THEN
    SELECT COUNT(*) INTO v_price_mismatch
    FROM order_items oi_o
    JOIN order_items oi_r ON oi_r.order_id = p_replacement_order_id
     AND oi_r.product_id IS NOT DISTINCT FROM oi_o.product_id
     AND COALESCE(oi_r.variant_id::text, '') = COALESCE(oi_o.variant_id::text, '')
    WHERE oi_o.order_id = p_original_order_id AND COALESCE(oi_r.rate, 0) <> COALESCE(oi_o.rate, 0);
    IF v_price_mismatch > 0 THEN RAISE EXCEPTION 'Price edits are locked; only quantity can be changed'; END IF;
  END IF;
  SELECT * INTO v_original FROM orders WHERE id = p_original_order_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Original order not found'); END IF;
  SELECT * INTO v_replacement FROM orders WHERE id = p_replacement_order_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Replacement order not found'); END IF;
  IF v_original.replaced_by_order_id = p_replacement_order_id THEN
    v_new_pending := public.recompute_retailer_pending(v_original.retailer_id);
    RETURN jsonb_build_object('success', true, 'already_finalized', true, 'original_order_id', p_original_order_id,
      'replacement_order_id', p_replacement_order_id, 'retailer_pending', v_new_pending);
  END IF;
  IF v_original.replaced_by_order_id IS NOT NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Original order is already replaced by another order'); END IF;
  IF v_original.status = 'cancelled' THEN RETURN jsonb_build_object('success', false, 'error', 'Original order is already cancelled'); END IF;
  IF v_replacement.replaces_order_id IS NOT NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Replacement order already replaces another order'); END IF;
  IF v_replacement.status = 'cancelled' THEN RETURN jsonb_build_object('success', false, 'error', 'Replacement order is cancelled'); END IF;
  v_orig_snapshot := jsonb_build_object('order', to_jsonb(v_original),
    'items', COALESCE((SELECT jsonb_agg(to_jsonb(oi.*)) FROM order_items oi WHERE oi.order_id = p_original_order_id), '[]'::jsonb));
  v_original_total := v_original.total_amount; v_replacement_total := v_replacement.total_amount;
  UPDATE orders SET replaced_by_order_id = p_replacement_order_id, updated_at = now() WHERE id = p_original_order_id;
  UPDATE orders SET replaces_order_id = p_original_order_id, updated_at = now() WHERE id = p_replacement_order_id;
  FOR v_alloc IN SELECT collection_id, SUM(amount_applied) AS amt FROM retailer_payment_allocations WHERE order_id = p_original_order_id GROUP BY collection_id LOOP
    SELECT COALESCE(credit_pending_amount, 0) INTO v_repl_pending FROM orders WHERE id = p_replacement_order_id FOR UPDATE;
    v_apply := LEAST(v_alloc.amt, v_repl_pending);
    IF v_apply > 0 THEN
      UPDATE orders SET credit_paid_amount = COALESCE(credit_paid_amount, 0) + v_apply,
        credit_pending_amount = COALESCE(credit_pending_amount, 0) - v_apply,
        payment_status = CASE WHEN COALESCE(credit_pending_amount, 0) - v_apply <= 0 THEN 'paid' ELSE 'partial' END
        WHERE id = p_replacement_order_id;
      INSERT INTO retailer_payment_allocations (collection_id, order_id, retailer_id, amount_applied)
        VALUES (v_alloc.collection_id, p_replacement_order_id, v_original.retailer_id, v_apply);
    END IF;
    IF v_alloc.amt - v_apply > 0 THEN
      v_left := public.reflow_allocation_fifo(v_original.retailer_id, v_alloc.collection_id, v_alloc.amt - v_apply, p_original_order_id);
      IF v_left > 0 THEN
        INSERT INTO credit_ledger (retailer_id, amount, type, reference_id, created_by)
        VALUES (v_original.retailer_id, -v_left, 'cancel_carry_forward', p_original_order_id, p_edited_by);
      END IF;
    END IF;
    v_transfer := v_transfer + v_alloc.amt;
  END LOOP;
  IF v_transfer = 0 AND COALESCE(v_original.credit_paid_amount, 0) > 0 THEN
    INSERT INTO retailer_payment_collections (retailer_id, amount, payment_method, collected_by_user_id, notes)
    VALUES (v_original.retailer_id, v_original.credit_paid_amount, 'carry_forward', p_edited_by,
       'Carry-forward from edited order ' || COALESCE(v_original.invoice_number, p_original_order_id::text))
    RETURNING id INTO v_cf_collection;
    SELECT COALESCE(credit_pending_amount, 0) INTO v_repl_pending FROM orders WHERE id = p_replacement_order_id FOR UPDATE;
    v_apply := LEAST(v_original.credit_paid_amount, v_repl_pending);
    IF v_apply > 0 THEN
      UPDATE orders SET credit_paid_amount = COALESCE(credit_paid_amount, 0) + v_apply,
        credit_pending_amount = COALESCE(credit_pending_amount, 0) - v_apply,
        payment_status = CASE WHEN COALESCE(credit_pending_amount, 0) - v_apply <= 0 THEN 'paid' ELSE 'partial' END
        WHERE id = p_replacement_order_id;
      INSERT INTO retailer_payment_allocations (collection_id, order_id, retailer_id, amount_applied)
        VALUES (v_cf_collection, p_replacement_order_id, v_original.retailer_id, v_apply);
    END IF;
    IF v_original.credit_paid_amount - v_apply > 0 THEN
      v_left := public.reflow_allocation_fifo(v_original.retailer_id, v_cf_collection, v_original.credit_paid_amount - v_apply, p_original_order_id);
      IF v_left > 0 THEN
        INSERT INTO credit_ledger (retailer_id, amount, type, reference_id, created_by)
        VALUES (v_original.retailer_id, -v_left, 'cancel_carry_forward', p_original_order_id, p_edited_by);
      END IF;
    END IF;
  END IF;
  IF p_target_paid IS NOT NULL THEN
    SELECT COALESCE(credit_paid_amount, 0) INTO v_repl_paid FROM orders WHERE id = p_replacement_order_id FOR UPDATE;
    v_delta := p_target_paid - v_repl_paid;
    IF v_delta > 0 THEN
      IF p_new_collection_id IS NOT NULL THEN
        SELECT COALESCE(credit_pending_amount, 0) INTO v_repl_pending FROM orders WHERE id = p_replacement_order_id FOR UPDATE;
        v_apply := LEAST(v_delta, v_repl_pending);
        IF v_apply > 0 THEN
          UPDATE orders SET credit_paid_amount = COALESCE(credit_paid_amount,0) + v_apply,
            credit_pending_amount = COALESCE(credit_pending_amount,0) - v_apply,
            payment_status = CASE WHEN COALESCE(credit_pending_amount,0) - v_apply <= 0 THEN 'paid' ELSE 'partial' END
            WHERE id = p_replacement_order_id;
          INSERT INTO retailer_payment_allocations (collection_id, order_id, retailer_id, amount_applied)
            VALUES (p_new_collection_id, p_replacement_order_id, v_original.retailer_id, v_apply);
        END IF;
      END IF;
    ELSIF v_delta < 0 THEN
      v_excess := -v_delta;
      UPDATE orders SET credit_paid_amount = GREATEST(0, COALESCE(credit_paid_amount,0) - v_excess),
        credit_pending_amount = COALESCE(credit_pending_amount,0) + v_excess,
        payment_status = CASE WHEN COALESCE(credit_pending_amount,0) + v_excess <= 0 THEN 'paid' ELSE 'partial' END
        WHERE id = p_replacement_order_id;
      FOR v_alloc2 IN SELECT id, amount_applied FROM retailer_payment_allocations WHERE order_id = p_replacement_order_id ORDER BY id DESC LOOP
        EXIT WHEN v_excess <= 0;
        v_take := LEAST(v_alloc2.amount_applied, v_excess);
        IF v_take = v_alloc2.amount_applied THEN DELETE FROM retailer_payment_allocations WHERE id = v_alloc2.id;
        ELSE UPDATE retailer_payment_allocations SET amount_applied = amount_applied - v_take WHERE id = v_alloc2.id; END IF;
        v_excess := v_excess - v_take;
      END LOOP;
    END IF;
  END IF;
  v_repl_snapshot := jsonb_build_object('order', to_jsonb((SELECT o FROM orders o WHERE o.id = p_replacement_order_id)),
    'items', COALESCE((SELECT jsonb_agg(to_jsonb(oi.*)) FROM order_items oi WHERE oi.order_id = p_replacement_order_id), '[]'::jsonb));
  UPDATE orders SET edit_count = COALESCE(edit_count, 0) + 1, is_edited = true, edited_at = now(), updated_at = now()
    WHERE id = p_original_order_id;
  INSERT INTO public.order_edit_log (order_id, original_order_id, replacement_order_id, edited_by, reason, old_total, new_total, original_snapshot, replacement_snapshot)
  VALUES (p_original_order_id, p_original_order_id, p_replacement_order_id, p_edited_by, p_reason, v_original_total, v_replacement_total, v_orig_snapshot, v_repl_snapshot);
  -- FIX 2026-07-21: original's payments were carried to the replacement (+ reflow); remove the
  -- original's now-duplicate allocations and zero its amounts so the collection ledger reconciles.
  DELETE FROM retailer_payment_allocations WHERE order_id = p_original_order_id;
  UPDATE orders SET credit_paid_amount = 0, credit_pending_amount = 0 WHERE id = p_original_order_id;
  v_new_pending := public.recompute_retailer_pending(v_original.retailer_id);
  RETURN jsonb_build_object('success', true, 'original_order_id', p_original_order_id,
    'replacement_order_id', p_replacement_order_id, 'old_total', v_original_total,
    'new_total', v_replacement_total, 'retailer_pending', v_new_pending);
END;
$function$;
CREATE OR REPLACE FUNCTION public.generate_delivery_challan_number(p_date date)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE next_num integer;
BEGIN
  SELECT COALESCE(MAX(
    CASE WHEN challan_number ~ '^DC-[0-9]{8}-[0-9]+$'
      THEN CAST(SPLIT_PART(challan_number,'-',3) AS integer) ELSE 0 END
  ),0) + 1 INTO next_num
  FROM public.delivery_challans
  WHERE challan_date = p_date;
  RETURN 'DC-' || to_char(p_date,'YYYYMMDD') || '-' || lpad(next_num::text,4,'0');
END $function$;
CREATE OR REPLACE FUNCTION public.generate_delivery_challan(p_packing_list_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pl public.packing_lists;
  v_existing public.delivery_challans;
  v_challan_id uuid;
  v_challan_number text;
  v_assignment public.packing_list_assignments;
  v_dist record;
  v_total_qty numeric := 0;
  v_total_value numeric := 0;
  v_run_id uuid;
BEGIN
  SELECT * INTO v_pl FROM public.packing_lists WHERE id = p_packing_list_id;
  IF v_pl IS NULL THEN RAISE EXCEPTION 'Packing list not found'; END IF;
  IF v_pl.order_type <> 'secondary' THEN RAISE EXCEPTION 'Only secondary packing lists use delivery challans'; END IF;

  -- Idempotency
  SELECT * INTO v_existing
  FROM public.delivery_challans
  WHERE packing_list_id = p_packing_list_id AND status <> 'cancelled'
  LIMIT 1;
  IF v_existing.id IS NOT NULL THEN
    RETURN jsonb_build_object('challan_id', v_existing.id, 'challan_number', v_existing.challan_number, 'reused', true);
  END IF;

  SELECT * INTO v_assignment FROM public.packing_list_assignments
   WHERE packing_list_id = p_packing_list_id LIMIT 1;

  SELECT id, name, gst_number, address INTO v_dist
   FROM public.distributors WHERE id = v_pl.distributor_id;

  v_challan_number := public.generate_delivery_challan_number(CURRENT_DATE);

  INSERT INTO public.delivery_challans(
    challan_number, distributor_id, packing_list_id, packing_list_assignment_id,
    challan_date, consignor_name, consignor_gstin, consignor_address,
    vehicle_number, transporter_name, driver_name,
    total_qty, total_value, status, created_by
  ) VALUES (
    v_challan_number, v_pl.distributor_id, p_packing_list_id, v_assignment.id,
    CURRENT_DATE, v_dist.name, v_dist.gst_number, v_dist.address,
    COALESCE(v_assignment.van_id, v_pl.dispatch_vehicle),
    v_pl.transporter_name, v_pl.dispatch_driver,
    0, 0, 'issued', auth.uid()
  ) RETURNING id INTO v_challan_id;

  -- Insert items: one per (order, product) summing packed qty per product per retailer order
  INSERT INTO public.delivery_challan_items(
    challan_id, order_id, product_id, product_name, hsn_code, uom, quantity, rate, value
  )
  SELECT
    v_challan_id,
    oi.order_id,
    oi.product_id,
    COALESCE(p.name, oi.product_name) AS product_name,
    COALESCE(p.hsn_code, oi.hsn_code) AS hsn_code,
    COALESCE(oi.uom_code, oi.unit, p.base_unit) AS uom,
    SUM(oi.quantity) AS quantity,
    AVG(oi.rate) AS rate,
    SUM(oi.quantity * oi.rate) AS value
  FROM public.orders o
  JOIN public.order_items oi ON oi.order_id = o.id
  LEFT JOIN public.products p ON p.id = oi.product_id
  WHERE o.packing_list_id = p_packing_list_id
  GROUP BY oi.order_id, oi.product_id, p.name, oi.product_name, p.hsn_code, oi.hsn_code,
           oi.uom_code, oi.unit, p.base_unit;

  SELECT COALESCE(SUM(quantity),0), COALESCE(SUM(value),0)
    INTO v_total_qty, v_total_value
  FROM public.delivery_challan_items WHERE challan_id = v_challan_id;

  -- Attach to existing delivery run if any
  SELECT delivery_run_id INTO v_run_id
   FROM public.delivery_run_packing_lists
   WHERE packing_list_id = p_packing_list_id LIMIT 1;

  UPDATE public.delivery_challans
    SET total_qty = v_total_qty,
        total_value = v_total_value,
        delivery_run_id = v_run_id
    WHERE id = v_challan_id;

  RETURN jsonb_build_object(
    'challan_id', v_challan_id,
    'challan_number', v_challan_number,
    'total_qty', v_total_qty,
    'total_value', v_total_value,
    'reused', false
  );
END $function$;
CREATE OR REPLACE FUNCTION public.deliver_and_invoice_retailer_order(p_order_id uuid, p_delivered_items jsonb, p_pod_url text, p_payment jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order public.orders;
  v_existing public.distributor_secondary_invoices;
  v_invoice_id uuid;
  v_invoice_number text;
  v_subtotal numeric := 0;
  v_cgst numeric := 0;
  v_sgst numeric := 0;
  v_total numeric := 0;
  v_paid numeric := 0;
  v_balance numeric := 0;
  v_payment_status text;
  v_delivery_status text := 'delivered';
  v_item jsonb;
  v_oi record;
  v_product record;
  v_delivered_qty numeric;
  v_returned_qty numeric;
  v_line_tax numeric;
  v_line_taxable numeric;
  v_total_qty_dispatched numeric := 0;
  v_total_qty_returned numeric := 0;
  v_grn_id uuid;
  v_grn_number text;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF v_order IS NULL THEN RAISE EXCEPTION 'Order not found'; END IF;

  -- Idempotency: if invoice already exists for this order, return it
  SELECT * INTO v_existing FROM public.distributor_secondary_invoices
    WHERE order_id = p_order_id LIMIT 1;
  IF v_existing.id IS NOT NULL THEN
    RETURN jsonb_build_object('invoice_id', v_existing.id, 'invoice_number', v_existing.invoice_number, 'reused', true);
  END IF;

  v_invoice_number := 'DINV-' || to_char(now(),'YYYYMMDD') || '-' || lpad(((EXTRACT(EPOCH FROM now())::bigint) % 100000)::text, 5, '0');

  -- Create header (totals filled after items)
  INSERT INTO public.distributor_secondary_invoices(
    distributor_id, retailer_id, order_id, invoice_number, invoice_date,
    subtotal, cgst_amount, sgst_amount, total_amount, amount_paid, balance_due,
    status, payment_status
  ) VALUES (
    v_order.distributor_id, v_order.retailer_id, p_order_id, v_invoice_number, CURRENT_DATE,
    0, 0, 0, 0, 0, 0, 'finalized', 'pending'
  ) RETURNING id INTO v_invoice_id;

  -- Items
  FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_delivered_items, '[]'::jsonb)) LOOP
    v_delivered_qty := COALESCE((v_item->>'delivered_qty')::numeric, 0);
    v_returned_qty  := COALESCE((v_item->>'returned_qty')::numeric, 0);
    IF v_delivered_qty <= 0 THEN
      v_total_qty_returned := v_total_qty_returned + v_returned_qty;
      CONTINUE;
    END IF;

    SELECT * INTO v_oi FROM public.order_items WHERE id = (v_item->>'order_item_id')::uuid;
    IF v_oi IS NULL THEN CONTINUE; END IF;

    SELECT id, name, hsn_code, gst_percentage, base_unit INTO v_product
      FROM public.products WHERE id = v_oi.product_id;

    v_line_taxable := v_delivered_qty * v_oi.rate;
    v_line_tax     := v_line_taxable * COALESCE(v_product.gst_percentage, 0) / 100.0;

    INSERT INTO public.distributor_secondary_invoice_items(
      invoice_id, product_name, hsn_code, quantity, unit, rate,
      taxable_amount, cgst_amount, sgst_amount, total_amount
    ) VALUES (
      v_invoice_id,
      COALESCE(v_product.name, v_oi.product_name),
      COALESCE(v_product.hsn_code, v_oi.hsn_code),
      v_delivered_qty,
      COALESCE(v_oi.uom_code, v_oi.unit, v_product.base_unit),
      v_oi.rate,
      v_line_taxable,
      v_line_tax / 2.0,
      v_line_tax / 2.0,
      v_line_taxable + v_line_tax
    );

    v_subtotal := v_subtotal + v_line_taxable;
    v_cgst     := v_cgst + v_line_tax / 2.0;
    v_sgst     := v_sgst + v_line_tax / 2.0;
    v_total_qty_dispatched := v_total_qty_dispatched + v_delivered_qty;
    v_total_qty_returned   := v_total_qty_returned + v_returned_qty;
  END LOOP;

  v_total := v_subtotal + v_cgst + v_sgst;
  v_paid := COALESCE((p_payment->>'amount')::numeric, 0);
  v_balance := GREATEST(v_total - v_paid, 0);
  v_payment_status := CASE
    WHEN v_paid <= 0 THEN 'pending'
    WHEN v_paid >= v_total THEN 'paid'
    ELSE 'partial'
  END;

  UPDATE public.distributor_secondary_invoices
    SET subtotal = v_subtotal,
        cgst_amount = v_cgst,
        sgst_amount = v_sgst,
        total_amount = v_total,
        amount_paid = v_paid,
        balance_due = v_balance,
        payment_status = v_payment_status
    WHERE id = v_invoice_id;

  -- Mark order delivered (partial if any returns)
  IF v_total_qty_returned > 0 AND v_total_qty_dispatched > 0 THEN
    v_delivery_status := 'partially_delivered';
  ELSIF v_total_qty_dispatched <= 0 THEN
    v_delivery_status := 'undelivered';
  END IF;

  UPDATE public.orders
    SET delivery_status = v_delivery_status,
        delivered_at = now(),
        delivery_proof_url = COALESCE(p_pod_url, delivery_proof_url),
        delivery_payment_method = COALESCE(p_payment->>'method', delivery_payment_method),
        amount_collected = v_paid,
        payment_status = v_payment_status,
        invoice_number = v_invoice_number,
        invoice_generated_at = now()
    WHERE id = p_order_id;

  -- Returns → van_return_grn
  IF v_total_qty_returned > 0 THEN
    v_grn_number := 'VRG-' || to_char(now(),'YYYYMMDD') || '-' || lpad(((EXTRACT(EPOCH FROM now())::bigint) % 100000)::text,5,'0');
    INSERT INTO public.van_return_grn(
      van_id, user_id, retailer_id, return_date, return_grn_number, is_verified, notes
    ) VALUES (
      v_order.assigned_van_id, v_order.assigned_agent_id, v_order.retailer_id,
      CURRENT_DATE, v_grn_number, false,
      'Auto-generated from secondary delivery of order ' || p_order_id::text
    ) RETURNING id INTO v_grn_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_delivered_items) LOOP
      v_returned_qty := COALESCE((v_item->>'returned_qty')::numeric, 0);
      IF v_returned_qty > 0 THEN
        INSERT INTO public.van_return_grn_items(
          return_grn_id, product_id, return_quantity, return_reason
        ) VALUES (
          v_grn_id,
          (v_item->>'product_id')::uuid,
          v_returned_qty,
          COALESCE(v_item->>'return_reason', 'Undelivered at retailer')
        );
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'invoice_id', v_invoice_id,
    'invoice_number', v_invoice_number,
    'total_amount', v_total,
    'amount_paid', v_paid,
    'balance_due', v_balance,
    'van_return_grn_id', v_grn_id,
    'reused', false
  );
END $function$;
CREATE OR REPLACE FUNCTION public.cleanup_qa_run(p_run_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result jsonb := '{}'::jsonb;
  n integer;
BEGIN
  -- Tier 1
  DELETE FROM public.qa_order_items         WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_order_items', n);
  DELETE FROM public.qa_orders              WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_orders', n);
  DELETE FROM public.qa_retailer_visit_logs WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_retailer_visit_logs', n);
  DELETE FROM public.qa_visits              WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_visits', n);
  DELETE FROM public.qa_gps_tracking        WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_gps_tracking', n);
  DELETE FROM public.qa_attendance          WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_attendance', n);
  DELETE FROM public.qa_inst_leads          WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_inst_leads', n);
  DELETE FROM public.qa_retailers           WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_retailers', n);
  DELETE FROM public.qa_products            WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_products', n);
  DELETE FROM public.qa_sync_audit_log      WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_sync_audit_log', n);

  -- Tier 3
  DELETE FROM public.qa_activity_events              WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_activity_events', n);
  DELETE FROM public.qa_activity_attachments          WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_activity_attachments', n);
  DELETE FROM public.qa_joint_sales_sessions          WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_joint_sales_sessions', n);
  DELETE FROM public.qa_joint_sales_feedback          WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_joint_sales_feedback', n);
  DELETE FROM public.qa_gps_tracking_stops            WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_gps_tracking_stops', n);
  DELETE FROM public.qa_beat_allowances               WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_beat_allowances', n);
  DELETE FROM public.qa_beat_audit_log                WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_beat_audit_log', n);
  DELETE FROM public.qa_leave_applications            WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_leave_applications', n);
  DELETE FROM public.qa_leave_balance                 WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_leave_balance', n);
  DELETE FROM public.qa_regularization_requests       WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_regularization_requests', n);
  DELETE FROM public.qa_petty_cash_transactions       WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_petty_cash_transactions', n);
  DELETE FROM public.qa_ai_feature_feedback           WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_ai_feature_feedback', n);
  DELETE FROM public.qa_retailer_verification_audit   WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_retailer_verification_audit', n);
  DELETE FROM public.qa_distributor_payments          WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_payments', n);
  DELETE FROM public.qa_stock                         WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_stock', n);
  DELETE FROM public.qa_stock_cycle_data              WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_stock_cycle_data', n);
  DELETE FROM public.qa_social_posts                  WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_social_posts', n);
  DELETE FROM public.qa_social_comments               WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_social_comments', n);
  DELETE FROM public.qa_social_likes                  WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_social_likes', n);
  DELETE FROM public.qa_social_reactions              WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_social_reactions', n);
  DELETE FROM public.qa_social_post_attachments       WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_social_post_attachments', n);
  DELETE FROM public.qa_employee_connections          WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_employee_connections', n);
  DELETE FROM public.qa_employee_recommendations      WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_employee_recommendations', n);
  DELETE FROM public.qa_education_history             WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_education_history', n);
  DELETE FROM public.qa_emergency_contacts            WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_emergency_contacts', n);
  DELETE FROM public.qa_work_experiences              WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_work_experiences', n);
  DELETE FROM public.qa_user_onboarding_progress      WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_user_onboarding_progress', n);
  DELETE FROM public.qa_user_page_views               WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_user_page_views', n);
  DELETE FROM public.qa_user_data_usage               WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_user_data_usage', n);
  DELETE FROM public.qa_support_requests              WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_support_requests', n);

  -- Tier 4 (this migration)
  DELETE FROM public.qa_distributors                              WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributors', n);
  DELETE FROM public.qa_distributor_contacts                      WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_contacts', n);
  DELETE FROM public.qa_distributor_attachments                   WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_attachments', n);
  DELETE FROM public.qa_distributor_evaluation_tasks              WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_evaluation_tasks', n);
  DELETE FROM public.qa_distributor_business_plans                WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_business_plans', n);
  DELETE FROM public.qa_distributor_business_plan_products        WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_business_plan_products', n);
  DELETE FROM public.qa_distributor_business_plan_retailers       WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_business_plan_retailers', n);
  DELETE FROM public.qa_distributor_business_plan_months          WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_business_plan_months', n);
  DELETE FROM public.qa_distributor_business_plan_month_products  WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_business_plan_month_products', n);
  DELETE FROM public.qa_distributor_users                         WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_users', n);
  DELETE FROM public.qa_distributor_price_books                   WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_price_books', n);
  DELETE FROM public.qa_distributor_payment_config                WHERE qa_run_id = p_run_id; GET DIAGNOSTICS n = ROW_COUNT; result := result || jsonb_build_object('qa_distributor_payment_config', n);

  UPDATE public.qa_test_runs
     SET overall_status = 'cleaned', completed_at = now()
   WHERE run_id = p_run_id;

  RETURN result;
END;
$function$;
CREATE OR REPLACE FUNCTION public.finalize_credit_note(p_retailer_id uuid, p_reason text, p_reason_notes text, p_created_by uuid, p_visit_id uuid, p_lines jsonb, p_van_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req boolean; v_eff boolean; v_line jsonb; v_ret numeric;
  v_cn uuid; v_num text; v_grn uuid; v_van uuid;
  v_sub numeric:=0; v_cgst numeric:=0; v_sgst numeric:=0; v_total numeric:=0;
  v_primary uuid; v_fy_start date; v_seq int;
  v_req_id uuid;
  v_distributor uuid;
begin
  if p_retailer_id is null or p_lines is null or jsonb_array_length(p_lines)=0 then
    return jsonb_build_object('success',false,'error','retailer and lines required'); end if;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_ret := public.returnable_qty((v_line->>'original_order_id')::uuid,
      (v_line->>'product_id')::uuid, nullif(v_line->>'variant_id','')::uuid);
    if (v_line->>'quantity')::numeric > v_ret + 1e-6 then
      return jsonb_build_object('success',false,'error',
        format('Return qty %s exceeds returnable %s on order %s',
          v_line->>'quantity', v_ret, v_line->>'original_order_id')); end if;
    v_sub := v_sub + coalesce((v_line->>'taxable_amount')::numeric,(v_line->>'total')::numeric,0);
    v_cgst:= v_cgst+ coalesce((v_line->>'cgst_amount')::numeric,0);
    v_sgst:= v_sgst+ coalesce((v_line->>'sgst_amount')::numeric,0);
    v_total:=v_total+ coalesce((v_line->>'total')::numeric,0);
  end loop;
  select coalesce(requires_approval,false) into v_req from credit_note_config limit 1;
  v_eff := not coalesce(v_req,false);
  v_primary := (p_lines->0->>'original_order_id')::uuid;

  v_van := coalesce(p_van_id, (select id from vans where assigned_user_id=p_created_by and coalesce(is_active,true) limit 1));

  select coalesce(
    (select v.distributor_id from vans v where v.id = v_van),
    (select o.distributor_id from orders o where o.id = v_primary),
    (select r.distributor_id from retailers r where r.id = p_retailer_id)
  ) into v_distributor;

  v_fy_start := case when extract(month from now())>=4
     then make_date(extract(year from now())::int,4,1)
     else make_date(extract(year from now())::int-1,4,1) end;
  perform pg_advisory_xact_lock(hashtext('credit_note_seq'));
  select count(*)+1 into v_seq from credit_notes
    where credit_note_date >= v_fy_start and credit_note_date < v_fy_start + interval '1 year';
  v_num := 'CN/'||to_char(v_fy_start,'YY')||'-'||to_char(v_fy_start+interval '1 year','YY')||'/'||lpad(v_seq::text,3,'0');
  insert into credit_notes (credit_note_number, credit_note_date, retailer_id, retailer_name,
    reason, reason_notes, sub_total, sgst_total, cgst_total, total_amount,
    status, approval_status, posted_to_ledger, original_order_id, created_by, distributor_id)
  select v_num, now()::date, p_retailer_id, r.name, p_reason, p_reason_notes,
    v_sub, v_sgst, v_cgst, v_total,
    case when v_eff then 'issued' else 'pending_approval' end,
    case when v_req then 'pending' else 'not_required' end,
    false, v_primary, p_created_by, v_distributor
  from retailers r where r.id=p_retailer_id
  returning id into v_cn;
  insert into credit_note_items (credit_note_id, original_order_id, original_invoice_number,
    product_id, variant_id, product_name, hsn_code, unit, quantity, rate, total,
    taxable_amount, sgst_amount, cgst_amount, barcode, reason)
  select v_cn, (l->>'original_order_id')::uuid,
    (select invoice_number from orders where id=(l->>'original_order_id')::uuid),
    (l->>'product_id')::uuid, nullif(l->>'variant_id','')::uuid,
    l->>'product_name', l->>'hsn_code', l->>'unit',
    (l->>'quantity')::numeric, (l->>'rate')::numeric, (l->>'total')::numeric,
    (l->>'taxable_amount')::numeric, (l->>'sgst_amount')::numeric, (l->>'cgst_amount')::numeric,
    l->>'barcode', coalesce(nullif(l->>'reason',''), p_reason)
  from jsonb_array_elements(p_lines) l;
  if v_van is not null then
    insert into van_return_grn (van_id, user_id, retailer_id, visit_id, return_date, return_grn_number, notes)
    values (v_van, p_created_by, p_retailer_id, p_visit_id, now()::date,
      'RET-'||to_char(now(),'YYMMDDHH24MISS'), 'Credit note '||v_num)
    returning id into v_grn;
    insert into van_return_grn_items (return_grn_id, product_id, variant_id, return_quantity, return_reason, disposition)
    select v_grn, (l->>'product_id')::uuid, nullif(l->>'variant_id','')::uuid,
      (l->>'quantity')::numeric, coalesce(nullif(l->>'reason',''), p_reason),
      case when lower(coalesce(nullif(l->>'reason',''), p_reason, '')) ~ 'damag|expir|quality'
           then 'scrap' else 'restock' end
    from jsonb_array_elements(p_lines) l;
  end if;
  if v_eff then
    perform public._post_credit_note_to_ledger(v_cn, p_retailer_id, v_total, v_primary, p_created_by);
    update credit_notes set posted_to_ledger=true where id=v_cn;
  else
    v_req_id := public.create_approval_request('credit_note', v_cn, p_created_by);
    if v_req_id is null or not exists (select 1 from approval_steps where approval_request_id=v_req_id) then
      raise exception 'Approval is required for credit notes but no approver is configured';
    end if;
    update credit_notes set approval_request_id = v_req_id where id = v_cn;
  end if;
  return jsonb_build_object('success',true,'credit_note_id',v_cn,'credit_note_number',v_num,
    'total',v_total,'requires_approval',v_req,'posted_to_ledger',v_eff,'return_grn_created',v_van is not null);
end; $function$;
CREATE OR REPLACE FUNCTION public.update_product_with_uoms(p_product_id uuid, p_product jsonb, p_uoms jsonb DEFAULT '[]'::jsonb, p_price_overrides jsonb DEFAULT '[]'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_base uuid; v_sales uuid; v_purchase uuid; v_price uuid; v_u jsonb; v_p jsonb;
begin
  update public.products set
    sku                    = coalesce(nullif(p_product->>'sku',''), sku),
    product_number         = nullif(p_product->>'product_number',''),
    name                   = coalesce(nullif(p_product->>'name',''), name),
    description            = nullif(p_product->>'description',''),
    category_id            = nullif(p_product->>'category_id','')::uuid,
    rate                   = nullif(p_product->>'rate','')::numeric,
    base_unit_category     = coalesce(nullif(p_product->>'base_unit_category',''), base_unit_category),
    conversion_factor      = nullif(p_product->>'conversion_factor','')::numeric,
    closing_stock          = nullif(p_product->>'closing_stock','')::numeric,
    is_active              = coalesce((p_product->>'is_active')::boolean, is_active),
    sku_image_url          = nullif(p_product->>'sku_image_url',''),
    is_focused_product     = coalesce((p_product->>'is_focused_product')::boolean, is_focused_product),
    focused_due_date       = nullif(p_product->>'focused_due_date','')::date,
    focused_target_quantity= coalesce((p_product->>'focused_target_quantity')::numeric, 0),
    focused_territories    = coalesce(
      case when jsonb_typeof(p_product->'focused_territories')='array'
           then (select array_agg(value::text) from jsonb_array_elements_text(p_product->'focused_territories'))
           else null end, focused_territories),
    barcode                = nullif(p_product->>'barcode',''),
    qr_code                = nullif(p_product->>'qr_code',''),
    hsn_code               = nullif(p_product->>'hsn_code',''),
    tax_master_id          = nullif(p_product->>'tax_master_id','')::uuid,
    gst_percentage         = nullif(p_product->>'gst_percentage','')::numeric,
    product_type           = coalesce(nullif(p_product->>'product_type',''), product_type),
    gross_weight_g         = nullif(p_product->>'gross_weight_g','')::numeric,
    packaging_weight_g     = nullif(p_product->>'packaging_weight_g','')::numeric,
    standard_cost          = nullif(p_product->>'standard_cost','')::numeric,
    cost_currency          = coalesce(nullif(p_product->>'cost_currency',''), cost_currency),
    reorder_quantity       = nullif(p_product->>'reorder_quantity','')::numeric,
    primary_supplier_id    = nullif(p_product->>'primary_supplier_id','')::uuid,
    manufacturer           = nullif(p_product->>'manufacturer',''),
    country_of_origin      = nullif(p_product->>'country_of_origin',''),
    is_discontinued        = coalesce((p_product->>'is_discontinued')::boolean, is_discontinued),
    discontinued_date      = nullif(p_product->>'discontinued_date','')::date,
    discontinuation_reason = nullif(p_product->>'discontinuation_reason','')
  where id = p_product_id;

  if coalesce(jsonb_array_length(p_uoms),0) > 0 then
    delete from public.product_uom_mapping where product_id = p_product_id;
    for v_u in select * from jsonb_array_elements(p_uoms) loop
      insert into public.product_uom_mapping(product_id, uom_id, conversion_to_base, is_base, is_default_sales, is_default_purchase, is_price_basis, is_active)
      values (p_product_id, (v_u->>'uom_id')::uuid, coalesce((v_u->>'conversion_to_base')::numeric,1),
              coalesce((v_u->>'is_base')::boolean,false), coalesce((v_u->>'is_default_sales')::boolean,false),
              coalesce((v_u->>'is_default_purchase')::boolean,false), coalesce((v_u->>'is_price_basis')::boolean,false),
              coalesce((v_u->>'is_active')::boolean,true));
      if coalesce((v_u->>'is_base')::boolean,false)            then v_base := (v_u->>'uom_id')::uuid; end if;
      if coalesce((v_u->>'is_default_sales')::boolean,false)   then v_sales := (v_u->>'uom_id')::uuid; end if;
      if coalesce((v_u->>'is_default_purchase')::boolean,false)then v_purchase := (v_u->>'uom_id')::uuid; end if;
      if coalesce((v_u->>'is_price_basis')::boolean,false)     then v_price := (v_u->>'uom_id')::uuid; end if;
    end loop;

    update public.products p set
      default_sales_uom_id    = coalesce(v_sales, p.default_sales_uom_id),
      default_purchase_uom_id = coalesce(v_purchase, p.default_purchase_uom_id),
      price_basis_uom_id      = coalesce(v_price, v_sales, p.price_basis_uom_id),
      base_unit          = coalesce((select code from public.uom_master where id=v_base), p.base_unit),
      base_unit_category = coalesce((select category from public.uom_master where id=v_base), p.base_unit_category)
    where p.id = p_product_id;
  end if;

  if coalesce(jsonb_array_length(p_price_overrides),0) > 0 then
    delete from public.product_price_list where product_id = p_product_id;
    for v_p in select * from jsonb_array_elements(p_price_overrides) loop
      insert into public.product_price_list(product_id, uom_id, rate, is_default_price, notes)
      values (p_product_id, (v_p->>'uom_id')::uuid, (v_p->>'rate')::numeric,
              coalesce((v_p->>'is_default_price')::boolean,false), nullif(v_p->>'notes',''));
    end loop;
  end if;

  return p_product_id;
end $function$;
CREATE OR REPLACE FUNCTION public.invoice_secondary_packing_list_at_dispatch(p_packing_list_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pl public.packing_lists;
  v_distributor_id uuid; v_dist_name text;
  v_order record; v_invoice_id uuid; v_invoice_number text;
  v_subtotal numeric; v_cgst numeric; v_sgst numeric; v_total numeric;
  v_existing_id uuid; v_created int := 0; v_reused int := 0; v_results jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_pl FROM public.packing_lists WHERE id = p_packing_list_id;
  IF v_pl.id IS NULL THEN RAISE EXCEPTION 'Packing list not found'; END IF;
  IF v_pl.order_type <> 'secondary' THEN
    RAISE EXCEPTION 'Pattern A invoicing is for secondary packing lists only (got %)', v_pl.order_type;
  END IF;

  v_distributor_id := v_pl.distributor_id;
  IF v_distributor_id IS NULL THEN
    RAISE EXCEPTION 'Packing list % has no distributor; cannot invoice', p_packing_list_id USING ERRCODE='23514';
  END IF;
  SELECT name INTO v_dist_name FROM public.distributors WHERE id = v_distributor_id;

  FOR v_order IN SELECT * FROM public.orders WHERE packing_list_id = p_packing_list_id LOOP
    IF v_order.retailer_id IS NULL THEN CONTINUE; END IF;

    SELECT id INTO v_existing_id FROM public.distributor_secondary_invoices WHERE order_id = v_order.id LIMIT 1;
    IF v_existing_id IS NOT NULL THEN
      v_reused := v_reused + 1;
      v_results := v_results || jsonb_build_object('order_id', v_order.id, 'invoice_id', v_existing_id, 'reused', true);
      CONTINUE;
    END IF;

    SELECT
      COALESCE(SUM(oi.quantity*oi.rate),0),
      COALESCE(SUM(round(oi.quantity*oi.rate*COALESCE(p.gst_percentage,0)/100.0/2.0,2)),0),
      COALESCE(SUM(round(oi.quantity*oi.rate*COALESCE(p.gst_percentage,0)/100.0/2.0,2)),0)
    INTO v_subtotal, v_cgst, v_sgst
    FROM public.order_items oi
    LEFT JOIN public.products p ON p.id = oi.product_id
    WHERE oi.order_id = v_order.id AND COALESCE(oi.quantity,0) > 0;

    IF v_subtotal = 0 THEN CONTINUE; END IF;
    v_total := v_subtotal + v_cgst + v_sgst;
    v_invoice_number := public.generate_invoice_number();

    INSERT INTO public.distributor_secondary_invoices(
      distributor_id, retailer_id, order_id, invoice_number, invoice_date,
      subtotal, cgst_amount, sgst_amount, total_amount, amount_paid, balance_due, status, payment_status)
    VALUES (v_distributor_id, v_order.retailer_id, v_order.id, v_invoice_number, CURRENT_DATE,
      v_subtotal, v_cgst, v_sgst, v_total, 0, v_total, 'finalized', 'pending')
    RETURNING id INTO v_invoice_id;

    INSERT INTO public.distributor_secondary_invoice_items(
      invoice_id, product_name, hsn_code, quantity, unit, rate, taxable_amount, cgst_amount, sgst_amount, total_amount)
    SELECT v_invoice_id,
      COALESCE(p.name, oi.product_name), COALESCE(p.hsn_code, oi.hsn_code),
      oi.quantity, COALESCE(oi.uom_code, oi.unit, p.base_unit), oi.rate,
      oi.quantity*oi.rate,
      round(oi.quantity*oi.rate*COALESCE(p.gst_percentage,0)/100.0/2.0,2),
      round(oi.quantity*oi.rate*COALESCE(p.gst_percentage,0)/100.0/2.0,2),
      oi.quantity*oi.rate + 2*round(oi.quantity*oi.rate*COALESCE(p.gst_percentage,0)/100.0/2.0,2)
    FROM public.order_items oi
    LEFT JOIN public.products p ON p.id = oi.product_id
    WHERE oi.order_id = v_order.id AND COALESCE(oi.quantity,0) > 0;

    UPDATE public.orders
      SET invoice_number = v_invoice_number, invoice_generated_at = now(),
          distributor_id = COALESCE(distributor_id, v_distributor_id),
          distributor_name = COALESCE(distributor_name, v_dist_name)
      WHERE id = v_order.id;

    v_created := v_created + 1;
    v_results := v_results || jsonb_build_object('order_id', v_order.id, 'invoice_id', v_invoice_id,
      'invoice_number', v_invoice_number, 'total_amount', v_total, 'reused', false);
  END LOOP;

  RETURN jsonb_build_object('packing_list_id', p_packing_list_id, 'distributor_id', v_distributor_id,
    'invoices_created', v_created, 'invoices_reused', v_reused, 'invoices', v_results);
END $function$;
CREATE OR REPLACE FUNCTION public.confirm_secondary_delivery(p_order_id uuid, p_pod_url text DEFAULT NULL::text, p_payment jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order public.orders;
  v_inv public.distributor_secondary_invoices;
  v_pay_amount numeric := COALESCE((p_payment->>'amount')::numeric, 0);
  v_pay_mode text := lower(COALESCE(p_payment->>'method',''));
  v_payment_id uuid; v_receipt text;
  v_user uuid := auth.uid();
  v_pl_id uuid; v_pl_status text;
  v_balance numeric; v_total numeric; v_order_pay_status text;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF v_order.id IS NULL THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_order.retailer_id IS NULL THEN RAISE EXCEPTION 'Not a retailer (secondary) order'; END IF;

  -- idempotent: if already delivered, return current state without re-collecting
  IF v_order.delivery_status = 'delivered' THEN
    v_pl_id := v_order.packing_list_id;
    SELECT status INTO v_pl_status FROM public.packing_lists WHERE id = v_pl_id;
    RETURN jsonb_build_object('success', true, 'order_id', p_order_id, 'delivery_status', 'delivered',
      'already_delivered', true, 'packing_list_id', v_pl_id, 'packing_list_status', v_pl_status);
  END IF;

  SELECT * INTO v_inv FROM public.distributor_secondary_invoices WHERE order_id = p_order_id LIMIT 1;
  IF v_inv.id IS NULL THEN
    RAISE EXCEPTION 'Order % has no dispatch invoice; dispatch it first (Pattern A)', p_order_id USING ERRCODE='23514';
  END IF;

  -- 1) mark delivered
  UPDATE public.orders
    SET delivery_status = 'delivered',
        status = CASE WHEN status = 'cancelled' THEN status ELSE 'delivered' END,
        delivered_at = now(),
        delivery_date = COALESCE(delivery_date, CURRENT_DATE),
        delivery_proof_url = COALESCE(p_pod_url, delivery_proof_url),
        delivery_notes = COALESCE(p_payment->>'notes', delivery_notes)
    WHERE id = p_order_id;

  -- 2) optional payment collection (auto ledger credit + FIFO allocation)
  IF v_pay_amount > 0 THEN
    IF v_pay_mode = '' OR v_pay_mode NOT IN ('cash','upi','neft','rtgs','cheque','online','other') THEN
      v_pay_mode := 'cash';
    END IF;
    INSERT INTO public.distributor_payments(
      distributor_id, retailer_id, payment_date, amount, payment_mode, status,
      unallocated_amount, notes, collected_by_user_id, created_by)
    VALUES (v_inv.distributor_id, v_order.retailer_id, CURRENT_DATE, v_pay_amount, v_pay_mode, 'confirmed',
      v_pay_amount, p_payment->>'notes', v_user, v_user::text)
    RETURNING id, receipt_number INTO v_payment_id, v_receipt;

    PERFORM public.allocate_payment_fifo(v_payment_id);

    UPDATE public.orders
      SET amount_collected = COALESCE(amount_collected,0) + v_pay_amount,
          delivery_payment_method = v_pay_mode,
          payment_proof_url = COALESCE(p_payment->>'proof_url', payment_proof_url)
      WHERE id = p_order_id;
  END IF;

  -- derive order payment_status from the (now updated) invoice balance
  SELECT balance_due, total_amount INTO v_balance, v_total
  FROM public.distributor_secondary_invoices WHERE id = v_inv.id;
  v_order_pay_status := CASE
    WHEN COALESCE(v_balance, v_total) <= 0 THEN 'paid'
    WHEN COALESCE(v_balance,0) < v_total THEN 'partial'
    ELSE 'pending' END;
  UPDATE public.orders SET payment_status = v_order_pay_status WHERE id = p_order_id;

  -- 3) flip packing list to delivered when every order in it is delivered
  v_pl_id := v_order.packing_list_id;
  IF v_pl_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.orders
      WHERE packing_list_id = v_pl_id AND COALESCE(delivery_status,'') <> 'delivered') THEN
      UPDATE public.packing_lists SET status = 'delivered' WHERE id = v_pl_id AND status <> 'delivered';
      v_pl_status := 'delivered';
    ELSE
      SELECT status INTO v_pl_status FROM public.packing_lists WHERE id = v_pl_id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true, 'order_id', p_order_id, 'delivery_status', 'delivered',
    'payment', CASE WHEN v_payment_id IS NOT NULL
        THEN jsonb_build_object('payment_id', v_payment_id, 'receipt_number', v_receipt, 'amount', v_pay_amount)
        ELSE NULL END,
    'invoice_balance_due', v_balance,
    'order_payment_status', v_order_pay_status,
    'packing_list_id', v_pl_id,
    'packing_list_status', v_pl_status);
END $function$;
CREATE OR REPLACE FUNCTION public.activity_visit_action(p_visit_id uuid, p_activity_event_id uuid, p_action text, p_actor uuid, p_lat double precision DEFAULT NULL::double precision, p_lng double precision DEFAULT NULL::double precision, p_outcome text DEFAULT NULL::text, p_summary text DEFAULT NULL::text, p_voice_url text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ci       timestamptz;
  v_dur      integer;
  v_owner    uuid;
  v_actor    uuid;
  v_is_owner boolean;
begin
  select user_id into v_owner from activity_events where id = p_activity_event_id;
  -- Prefer the real session over the client-supplied actor.
  v_actor := coalesce(auth.uid(), p_actor);
  v_is_owner := (v_owner is null or v_actor is null or v_actor = v_owner);

  if p_action = 'check_in' then
    update visits set check_in_time = coalesce(check_in_time, now()), status = 'in-progress'
     where id = p_visit_id;

    if v_is_owner then
      update activity_events set check_in_time = coalesce(check_in_time, now()), status = 'active',
        check_in_latitude = coalesce(p_lat, check_in_latitude),
        check_in_longitude = coalesce(p_lng, check_in_longitude),
        start_latitude = coalesce(p_lat, start_latitude),
        start_longitude = coalesce(p_lng, start_longitude)
       where id = p_activity_event_id;
    end if;

  elsif p_action in ('check_out', 'complete') then
    select check_in_time into v_ci from activity_events where id = p_activity_event_id;
    v_dur := case when v_ci is not null
                  then greatest(0, round(extract(epoch from (now() - v_ci)) / 60))::int
             end;

    update visits set check_out_time = now(),
      status = case when p_outcome in ('productive','unproductive') then p_outcome else 'productive' end
     where id = p_visit_id;

    if v_is_owner then
      update activity_events set check_out_time = now(), status = 'closed', completed_at = now(),
        duration_minutes = coalesce(v_dur, duration_minutes),
        completion_summary = coalesce(p_summary, completion_summary),
        voice_note_url = coalesce(p_voice_url, voice_note_url),
        end_latitude = coalesce(p_lat, end_latitude),
        end_longitude = coalesce(p_lng, end_longitude)
       where id = p_activity_event_id;
    end if;

  else
    return jsonb_build_object('success', false, 'error', 'unknown action');
  end if;

  return jsonb_build_object('success', true, 'action', p_action, 'closed_event', v_is_owner);
end;
$function$;
CREATE OR REPLACE FUNCTION public.get_team_activities(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(visit_id uuid, activity_event_id uuid, user_id uuid, user_name text, activity_type text, ae_status text, visit_status text, activity_date date, duration_minutes integer, expected_duration_minutes integer, half_day_type text, completion_summary text, outcome text, assigned_by uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_me uuid := auth.uid(); v_all boolean;
begin
  if v_me is null then return; end if;
  v_all := public.user_has_permission(v_me,'activity_team_view','can_view_all');
  if not v_all and not public.user_has_permission(v_me,'activity_team_view','can_read') then return; end if;
  return query
  with recursive dl(uid) as (
    select v_me
    union select e.user_id from employees e join dl on e.manager_id = dl.uid
  )
  select v.id, ae.id, v.user_id, pr.full_name, ae.activity_type, ae.status, v.status,
         ae.activity_date, ae.duration_minutes, ae.expected_duration_minutes, ae.half_day_type,
         ae.completion_summary, ae.outcome, ae.assigned_by
  from public.visits v
  join public.activity_events ae on ae.visit_id = v.id
  left join public.profiles pr on pr.id = v.user_id
  where v.visit_type = 'activity'
    and (v_all or v.user_id in (select uid from dl))
    and (p_from is null or v.planned_date >= p_from)
    and (p_to   is null or v.planned_date <= p_to)
  order by v.planned_date desc, ae.created_at desc;
end; $function$;
CREATE OR REPLACE FUNCTION public.get_assignable_users()
 RETURNS TABLE(user_id uuid, user_name text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_me uuid := auth.uid();
begin
  if v_me is null then return; end if;
  if not public.user_has_permission(v_me,'action_activity_assign','can_create') then return; end if;
  if public.user_has_permission(v_me,'activity_team_view','can_view_all') then
    return query select p.id, p.full_name from public.profiles p order by p.full_name;
  else
    return query
    with recursive dl(uid) as (
      select e.user_id from public.employees e where e.manager_id = v_me
      union select e2.user_id from public.employees e2 join dl on e2.manager_id = dl.uid
    )
    select p.id, p.full_name from public.profiles p join dl on dl.uid = p.id order by p.full_name;
  end if;
end; $function$;
CREATE OR REPLACE FUNCTION public.retailer_in_user_oob_scope(p_retailer_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cfg      RECORD;
  v_r        RECORD;
  v_uid      uuid := auth.uid();
  v_assigned boolean := false;
  v_terr_ok  boolean := false;
BEGIN
  IF v_uid IS NULL OR p_retailer_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT oob_enabled, oob_visibility
    INTO v_cfg
    FROM public.operations_config
   WHERE id = 1;

  IF NOT FOUND OR NOT COALESCE(v_cfg.oob_enabled, false) THEN
    RETURN false;
  END IF;

  IF NOT public.user_has_permission(v_uid, 'order_out_of_beat', 'can_create') THEN
    RETURN false;
  END IF;

  SELECT id, user_id, beat_id, territory_id
    INTO v_r
    FROM public.retailers
   WHERE id = p_retailer_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_cfg.oob_visibility = 'beat' THEN
    RETURN false;
  END IF;

  IF v_cfg.oob_visibility IN ('assigned','territory','all') THEN
    v_assigned :=
      (v_r.user_id = v_uid)
      OR public.user_has_beat_access(v_uid, v_r.beat_id)
      OR EXISTS (
        SELECT 1 FROM public.retailer_shared_access rsa
         WHERE rsa.retailer_id = p_retailer_id
           AND rsa.shared_to_user_id = v_uid
           AND rsa.is_active = true
           AND COALESCE(rsa.can_take_orders, false) = true
      );
    IF v_assigned THEN
      RETURN true;
    END IF;
  END IF;

  IF v_cfg.oob_visibility IN ('territory','all') AND v_r.territory_id IS NOT NULL THEN
    v_terr_ok := EXISTS (
      SELECT 1
        FROM public.beats b
       WHERE b.territory_id = v_r.territory_id
         AND (
           b.user_id = v_uid
           OR public.user_has_beat_access(v_uid, b.beat_id)
         )
    );
    IF v_terr_ok THEN
      RETURN true;
    END IF;
  END IF;

  IF v_cfg.oob_visibility = 'all' THEN
    IF public.user_has_permission(v_uid, 'order_out_of_beat', 'can_view_all') THEN
      RETURN true;
    END IF;
  END IF;

  RETURN false;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_order_edit_approval_complete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_req public.order_edit_requests%ROWTYPE;
BEGIN
  IF NEW.entity_type <> 'order_edit' THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'approved' AND (OLD.status IS DISTINCT FROM NEW.status) THEN
    SELECT * INTO v_req FROM public.order_edit_requests WHERE id = NEW.entity_id FOR UPDATE;
    IF FOUND THEN
      PERFORM public.finalize_order_edit(
        v_req.original_order_id,
        v_req.replacement_order_id,
        v_req.edited_by,
        v_req.reason,
        v_req.target_paid,
        v_req.new_collection_id
      );
      UPDATE public.order_edit_requests SET status = 'approved' WHERE id = NEW.entity_id;
    END IF;
  ELSIF NEW.status = 'rejected' AND (OLD.status IS DISTINCT FROM NEW.status) THEN
    SELECT * INTO v_req FROM public.order_edit_requests WHERE id = NEW.entity_id FOR UPDATE;
    IF FOUND THEN
      UPDATE public.order_edit_requests SET status = 'rejected' WHERE id = NEW.entity_id;
      UPDATE public.orders
        SET status = 'cancelled', cancellation_reason = 'Order edit rejected', updated_at = now()
        WHERE id = v_req.replacement_order_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_operations_exceptions(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_types text[] DEFAULT NULL::text[], p_user uuid DEFAULT NULL::uuid)
 RETURNS TABLE(order_id uuid, invoice_number text, order_date date, entered_on timestamp with time zone, is_backdated boolean, is_on_behalf boolean, is_out_of_beat boolean, is_edited boolean, retailer_id uuid, retailer_name text, collector_id uuid, placed_by_id uuid, owner_id uuid, collector_name text, placed_by_name text, owner_name text, reason text, oob_location jsonb, total_amount numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.user_has_permission(auth.uid(), 'operations_config', 'can_edit') THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    o.id AS order_id,
    o.invoice_number,
    o.order_date,
    o.created_at AS entered_on,
    COALESCE(o.is_backdated, false) AS is_backdated,
    (o.placed_by_user_id IS NOT NULL) AS is_on_behalf,
    COALESCE(o.is_out_of_beat, false) AS is_out_of_beat,
    COALESCE(o.is_edited, false) AS is_edited,
    o.retailer_id,
    r.name AS retailer_name,
    o.user_id AS collector_id,
    o.placed_by_user_id AS placed_by_id,
    o.owner_id_snapshot AS owner_id,
    pc.full_name AS collector_name,
    pp.full_name AS placed_by_name,
    po.full_name AS owner_name,
    COALESCE(o.backdate_reason, o.out_of_beat_reason) AS reason,
    o.oob_location,
    o.total_amount
  FROM public.orders o
  LEFT JOIN public.retailers r ON r.id = o.retailer_id
  LEFT JOIN public.profiles pc ON pc.id = o.user_id
  LEFT JOIN public.profiles pp ON pp.id = o.placed_by_user_id
  LEFT JOIN public.profiles po ON po.id = o.owner_id_snapshot
  WHERE COALESCE(o.status, '') <> 'cancelled'
    AND (
      COALESCE(o.is_backdated, false)
      OR o.placed_by_user_id IS NOT NULL
      OR COALESCE(o.is_out_of_beat, false)
      OR COALESCE(o.is_edited, false)
    )
    AND (p_from IS NULL OR o.order_date >= p_from)
    AND (p_to IS NULL OR o.order_date <= p_to)
    AND (
      p_user IS NULL
      OR o.user_id = p_user
      OR o.placed_by_user_id = p_user
    )
    AND (
      p_types IS NULL
      OR array_length(p_types, 1) IS NULL
      OR (COALESCE(o.is_backdated, false) AND 'backdated' = ANY(p_types))
      OR (o.placed_by_user_id IS NOT NULL AND 'on_behalf' = ANY(p_types))
      OR (COALESCE(o.is_out_of_beat, false) AND 'out_of_beat' = ANY(p_types))
      OR (COALESCE(o.is_edited, false) AND 'edited' = ANY(p_types))
    )
  ORDER BY o.created_at DESC;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_carry_forward_retailers(p_user uuid, p_date date)
 RETURNS TABLE(retailer_id uuid, retailer_name text, cancelled_on date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_user <> auth.uid() AND NOT public.is_subordinate_of(auth.uid(), p_user) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH latest AS (
    SELECT DISTINCT ON (v.retailer_id)
      v.retailer_id, v.planned_date, v.status, v.cancel_source
    FROM public.visits v
    WHERE v.user_id = p_user
    ORDER BY v.retailer_id, v.planned_date DESC
  )
  SELECT l.retailer_id, r.name::text AS retailer_name, l.planned_date AS cancelled_on
  FROM latest l
  JOIN public.retailers r ON r.id = l.retailer_id
  WHERE l.status = 'cancelled'
    AND l.cancel_source = 'eod_auto'
    AND l.planned_date < p_date
    AND NOT EXISTS (
      SELECT 1 FROM public.visits v2
      WHERE v2.user_id = p_user
        AND v2.retailer_id = l.retailer_id
        AND v2.planned_date >= p_date
    );
END;
$function$;
CREATE OR REPLACE FUNCTION public.next_free_day(p_user uuid, p_from date)
 RETURNS date
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start date := greatest(p_from, current_date) + 1;
  v_end date := (date_trunc('month', v_start) + interval '1 month - 1 day')::date;
  d date := v_start;
BEGIN
  WHILE d <= v_end LOOP
    IF NOT EXISTS (
      SELECT 1 FROM leave_applications
      WHERE user_id = p_user AND status = 'approved'
        AND d BETWEEN start_date AND end_date
    ) AND NOT EXISTS (
      SELECT 1 FROM visits WHERE user_id = p_user AND planned_date = d
    ) THEN
      RETURN d;
    END IF;
    d := d + 1;
  END LOOP;
  RETURN NULL;
END;
$function$;
CREATE OR REPLACE FUNCTION public.reschedule_missed_day(p_user uuid, p_from_date date, p_to_date date DEFAULT NULL::date)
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
CREATE OR REPLACE FUNCTION public.suggest_beat_cover(p_beat_id text, p_date date, p_absent_user uuid)
 RETURNS TABLE(candidate_user_id uuid, candidate_name text, distance_km numeric, planned_load integer, is_free boolean, score numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lat numeric;
  v_lng numeric;
BEGIN
  IF NOT (public.is_subordinate_of(auth.uid(), p_absent_user) OR auth.uid() = p_absent_user) THEN
    RETURN;
  END IF;

  SELECT avg(latitude), avg(longitude)
    INTO v_lat, v_lng
  FROM public.retailers
  WHERE beat_id = p_beat_id
    AND latitude IS NOT NULL
    AND longitude IS NOT NULL;

  RETURN QUERY
  WITH subs AS (
    SELECT s.subordinate_user_id AS uid, s.full_name AS name
    FROM public.get_all_subordinates(auth.uid()) s
    WHERE s.subordinate_user_id <> p_absent_user
      AND NOT EXISTS (
        SELECT 1 FROM public.leave_applications la
        WHERE la.user_id = s.subordinate_user_id
          AND la.status = 'approved'
          AND p_date BETWEEN la.start_date AND la.end_date
      )
  ),
  latest_loc AS (
    SELECT DISTINCT ON (v.user_id)
      v.user_id,
      NULLIF(v.check_in_location->>'latitude','')::numeric AS lat,
      NULLIF(v.check_in_location->>'longitude','')::numeric AS lng
    FROM public.visits v
    WHERE v.user_id IN (SELECT uid FROM subs)
      AND v.check_in_location IS NOT NULL
    ORDER BY v.user_id, v.check_in_time DESC NULLS LAST, v.created_at DESC
  ),
  loads AS (
    SELECT v.user_id, count(*)::int AS planned_load
    FROM public.visits v
    WHERE v.user_id IN (SELECT uid FROM subs)
      AND v.planned_date = p_date
      AND v.status = 'planned'
    GROUP BY v.user_id
  ),
  computed AS (
    SELECT
      s.uid AS candidate_user_id,
      s.name AS candidate_name,
      CASE
        WHEN v_lat IS NULL OR v_lng IS NULL OR ll.lat IS NULL OR ll.lng IS NULL THEN NULL
        ELSE 6371 * acos(
          least(1, greatest(-1,
            cos(radians(ll.lat)) * cos(radians(v_lat)) *
            cos(radians(v_lng) - radians(ll.lng)) +
            sin(radians(ll.lat)) * sin(radians(v_lat))
          ))
        )
      END::numeric AS distance_km,
      COALESCE(l.planned_load, 0) AS planned_load
    FROM subs s
    LEFT JOIN latest_loc ll ON ll.user_id = s.uid
    LEFT JOIN loads l ON l.user_id = s.uid
  )
  SELECT
    c.candidate_user_id,
    c.candidate_name,
    c.distance_km,
    c.planned_load,
    (c.planned_load = 0) AS is_free,
    (COALESCE(c.distance_km, 9999) + c.planned_load * 5)::numeric AS score
  FROM computed c
  ORDER BY score ASC
  LIMIT 10;
END;
$function$;
CREATE OR REPLACE FUNCTION public.log_securityaudit_drop_event()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  obj record;
  v_session_id text;
BEGIN
  SELECT to_hex(extract(epoch FROM backend_start)::bigint) || '.' || to_hex(pid)
    INTO v_session_id
  FROM pg_stat_activity
  WHERE pid = pg_backend_pid();

  FOR obj IN SELECT * FROM pg_event_trigger_dropped_objects()
  LOOP
    CONTINUE WHEN obj.object_type NOT IN ('table', 'table column', 'policy');

    INSERT INTO public.securityaudit_events (
      event_type, schema_name, table_name, column_name, policy_name,
      object_identity, ddl_command, session_id, session_user_name,
      backend_pid, client_addr
    )
    VALUES (
      CASE obj.object_type
        WHEN 'table'        THEN 'DROP TABLE'
        WHEN 'table column' THEN 'DROP COLUMN'
        WHEN 'policy'        THEN 'DROP POLICY'
      END,
      obj.address_names[1],
      obj.address_names[2],
      CASE WHEN obj.object_type = 'table column' THEN obj.address_names[3] ELSE NULL END,
      CASE WHEN obj.object_type = 'policy'        THEN obj.address_names[3] ELSE NULL END,
      obj.object_identity,
      tg_tag,
      v_session_id,
      session_user,
      pg_backend_pid(),
      inet_client_addr()
    );
  END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.notify_securityaudit_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_api_key text;
  v_subject text := 'ALERT: Database modified with drop or alter';
  v_html    text;
BEGIN
  SELECT decrypted_secret INTO v_api_key
  FROM vault.decrypted_secrets
  WHERE name = 'resend_api_key'
  LIMIT 1;

  IF v_api_key IS NULL THEN
    RAISE WARNING 'securityaudit email alert skipped: resend_api_key not set in Vault';
    RETURN NEW;
  END IF;

  v_html := format(
    '<h2>%s</h2>' ||
    '<p>A destructive schema change was detected and logged in <code>public.securityaudit_events</code>.</p>' ||
    '<table cellpadding="6" style="border-collapse:collapse">' ||
    '<tr><td><b>Event time</b></td><td>%s</td></tr>' ||
    '<tr><td><b>Event type</b></td><td>%s</td></tr>' ||
    '<tr><td><b>DDL command</b></td><td>%s</td></tr>' ||
    '<tr><td><b>Schema</b></td><td>%s</td></tr>' ||
    '<tr><td><b>Table</b></td><td>%s</td></tr>' ||
    '<tr><td><b>Column</b></td><td>%s</td></tr>' ||
    '<tr><td><b>Policy</b></td><td>%s</td></tr>' ||
    '<tr><td><b>Object identity</b></td><td>%s</td></tr>' ||
    '<tr><td><b>Session user</b></td><td>%s</td></tr>' ||
    '<tr><td><b>Session ID</b></td><td>%s</td></tr>' ||
    '<tr><td><b>Backend PID</b></td><td>%s</td></tr>' ||
    '<tr><td><b>Client address</b></td><td>%s</td></tr>' ||
    '</table>',
    v_subject,
    to_char(NEW.event_time, 'YYYY-MM-DD HH24:MI:SS TZ'),
    NEW.event_type,
    NEW.ddl_command,
    coalesce(NEW.schema_name, '—'),
    coalesce(NEW.table_name, '—'),
    coalesce(NEW.column_name, '—'),
    coalesce(NEW.policy_name, '—'),
    NEW.object_identity,
    coalesce(NEW.session_user_name, '—'),
    coalesce(NEW.session_id, '—'),
    coalesce(NEW.backend_pid::text, '—'),
    coalesce(NEW.client_addr::text, '—')
  );

  PERFORM net.http_post(
    url := 'https://api.resend.com/emails',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_api_key,
      'Content-Type', 'application/json'
    ),
    body := jsonb_build_object(
      'from', 'QuickApp Security Audit <onboarding@resend.dev>',
      'to', jsonb_build_array('info@kvpcorp.com'),
      'subject', v_subject,
      'html', v_html
    )
  );

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.merge_retailers(p_source uuid, p_target uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid       uuid := auth.uid();
  v_gate      jsonb;
  v_tbl       text;
  v_moved     int;
  v_total     int := 0;
  v_repointed jsonb := '[]'::jsonb;
  v_dropped   jsonb := '[]'::jsonb;
  v_pending   numeric;
  v_src       retailers%ROWTYPE;
  v_tgt       retailers%ROWTYPE;
  v_fields    jsonb := '{}'::jsonb;
  v_col       text;
  v_sv        text;
  v_tv        text;
  v_sets      text := '';
  v_log       uuid;
BEGIN
  v_gate := public.can_merge_retailers(v_uid, p_source, p_target);
  IF NOT (v_gate->>'allowed')::boolean THEN
    RAISE EXCEPTION '%', COALESCE(v_gate->>'why', 'You cannot merge these two shops.');
  END IF;

  IF p_source IS NULL OR p_target IS NULL OR p_source = p_target THEN
    RAISE EXCEPTION 'Pick two different shops';
  END IF;

  SELECT * INTO v_src FROM retailers WHERE id = p_source FOR UPDATE;
  SELECT * INTO v_tgt FROM retailers WHERE id = p_target FOR UPDATE;
  IF v_src.id IS NULL THEN RAISE EXCEPTION 'The duplicate no longer exists'; END IF;
  IF v_tgt.id IS NULL THEN RAISE EXCEPTION 'The shop you are keeping no longer exists'; END IF;
  IF COALESCE(v_src.duplicate_of, '00000000-0000-0000-0000-000000000000'::uuid) = p_target
     AND COALESCE(v_src.status,'') = 'inactive' THEN
    RAISE EXCEPTION 'That one has already been merged into this shop';
  END IF;

  ---------------------------------------------------------------------------
  -- Carry over what the survivor is missing, BEFORE the duplicate is retired.
  ---------------------------------------------------------------------------
  FOREACH v_col IN ARRAY ARRAY[
    'phone','address','latitude','longitude','gst_number','contact_name',
    'contact_title','alternate_phone','photo_url','territory_id','location_tag','notes'
  ] LOOP
    EXECUTE format('SELECT ($1).%I::text, ($2).%I::text', v_col, v_col)
       INTO v_sv, v_tv USING v_src, v_tgt;
    IF NULLIF(btrim(COALESCE(v_sv, '')), '') IS NOT NULL
       AND NULLIF(btrim(COALESCE(v_tv, '')), '') IS NULL THEN
      v_fields := v_fields || jsonb_build_object(v_col, v_sv);
      v_sets := v_sets || format('%I = ($1).%I, ', v_col, v_col);
    END IF;
  END LOOP;

  IF v_sets <> '' THEN
    EXECUTE format('UPDATE public.retailers SET %s updated_at = now() WHERE id = $2',
                   v_sets) USING v_src, p_target;
  END IF;

  ---------------------------------------------------------------------------
  -- Repoint everything that references the duplicate.
  ---------------------------------------------------------------------------
  FOR v_tbl IN
    SELECT c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
       AND t.table_type = 'BASE TABLE'
     WHERE c.table_schema = 'public'
       AND c.column_name = 'retailer_id'
       AND c.table_name NOT LIKE 'qa_%'
       AND c.table_name NOT LIKE 'bak_%'
       AND c.table_name NOT LIKE '_bak%'
       AND c.table_name <> 'retailers'
  LOOP
    BEGIN
      EXECUTE format('UPDATE public.%I SET retailer_id = $1 WHERE retailer_id = $2', v_tbl)
        USING p_target, p_source;
      GET DIAGNOSTICS v_moved = ROW_COUNT;
      v_total := v_total + v_moved;
      IF v_moved > 0 THEN
        v_repointed := v_repointed || jsonb_build_object('table', v_tbl, 'moved', v_moved);
      END IF;
    EXCEPTION WHEN unique_violation THEN
      -- The survivor already has the row this table allows only one of (a
      -- loyalty enrolment, a cart). The duplicate's copy cannot be kept, so it
      -- goes -- and it is reported rather than disappearing quietly.
      EXECUTE format('DELETE FROM public.%I WHERE retailer_id = $1', v_tbl) USING p_source;
      GET DIAGNOSTICS v_moved = ROW_COUNT;
      v_dropped := v_dropped || jsonb_build_object('table', v_tbl, 'dropped', v_moved);
    END;
  END LOOP;

  BEGIN
    v_pending := public.recompute_retailer_pending(p_target);
  EXCEPTION WHEN OTHERS THEN
    v_pending := NULL;
  END;

  UPDATE retailers
     SET status = 'inactive', duplicate_of = p_target, updated_at = now()
   WHERE id = p_source;

  INSERT INTO public.retailer_merge_log
    (source_id, source_name, target_id, target_name, merged_by, reason,
     rows_moved, detail, fields_carried, source_snapshot)
  VALUES
    (p_source, v_src.name, p_target, v_tgt.name, v_uid, p_reason,
     v_total,
     jsonb_build_object('repointed', v_repointed, 'dropped_on_collision', v_dropped),
     v_fields,
     to_jsonb(v_src))
  RETURNING id INTO v_log;

  RETURN jsonb_build_object(
    'status', 'ok',
    'merge_id', v_log,
    'source', p_source, 'source_name', v_src.name,
    'target', p_target, 'target_name', v_tgt.name,
    'reason', p_reason,
    'total_rows_moved', v_total,
    'repointed', v_repointed,
    'dropped_on_collision', v_dropped,
    'fields_carried', v_fields,
    'pending_after', v_pending
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.run_data_health_checks()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_count integer;
  v_total integer := 0;
BEGIN
  -- Orders without items (older than 15 min, still confirmed/pending)
  SELECT COUNT(*) INTO v_count
  FROM public.orders o
  WHERE o.created_at < now() - interval '15 minutes'
    AND o.status IN ('confirmed','pending','draft')
    AND NOT EXISTS (SELECT 1 FROM public.order_items oi WHERE oi.order_id = o.id);
  INSERT INTO public.data_health_log(check_name, anomaly_count, details)
    VALUES ('orders_without_items', v_count, jsonb_build_object('threshold_minutes', 15));
  v_total := v_total + v_count;

  -- Visits without retailer
  SELECT COUNT(*) INTO v_count
  FROM public.visits v
  WHERE v.retailer_id IS NULL;
  INSERT INTO public.data_health_log(check_name, anomaly_count, details)
    VALUES ('visits_without_retailer', v_count, NULL);
  v_total := v_total + v_count;

  -- Order items pointing to non-existent variants
  SELECT COUNT(*) INTO v_count
  FROM public.order_items oi
  WHERE oi.variant_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.product_variants pv WHERE pv.id = oi.variant_id);
  INSERT INTO public.data_health_log(check_name, anomaly_count, details)
    VALUES ('order_items_orphan_variant', v_count, NULL);
  v_total := v_total + v_count;

  -- Order items pointing to non-existent products
  SELECT COUNT(*) INTO v_count
  FROM public.order_items oi
  WHERE oi.product_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = oi.product_id);
  INSERT INTO public.data_health_log(check_name, anomaly_count, details)
    VALUES ('order_items_orphan_product', v_count, NULL);
  v_total := v_total + v_count;

  -- Retailers with invalid beat reference
  SELECT COUNT(*) INTO v_count
  FROM public.retailers r
  WHERE r.beat_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.beats b WHERE b.beat_id = r.beat_id);
  INSERT INTO public.data_health_log(check_name, anomaly_count, details)
    VALUES ('retailers_orphan_beat', v_count, NULL);
  v_total := v_total + v_count;

  IF v_total > 0 THEN
    PERFORM public.notify_admins(
      'data_health_alert',
      'Data integrity anomalies found',
      v_total||' data-integrity anomalies detected in the daily health check. Open Sync Health to review.');
  END IF;

  RETURN v_total;
END $function$;
CREATE OR REPLACE FUNCTION public.notify_admins(p_type text, p_title text, p_message text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.notifications (user_id, type, title, message)
  SELECT DISTINCT admin_id, p_type, p_title, p_message
  FROM (
    SELECT user_id AS admin_id FROM public.user_roles WHERE role='admin'
    UNION
    SELECT p.id FROM public.profiles p
      JOIN public.security_profiles sp ON sp.id = p.role_id
      WHERE sp.is_system = true
  ) admins
  WHERE admin_id IS NOT NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.securityaudit_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.event_type IN ('DROP POLICY','DROP TABLE','RLS_DRIFT_REENABLED','RLS_POLICY_MISSING') THEN
    PERFORM public.notify_admins(
      'security_alert',
      'Security change: '||NEW.event_type,
      COALESCE(NEW.event_type,'')||' on '||COALESCE(NEW.table_name,'?')
        ||COALESCE(' ('||NEW.policy_name||')','')||' by '||COALESCE(NEW.session_user_name,'?'));
  END IF;
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.dispatch_push_for_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_url text;
  v_secret text;
  v_actor text;
  v_route text;
  v_push_to_phone text;
BEGIN
  IF NEW.user_id IS NULL
     OR (NEW.target_portal IS NOT NULL AND NEW.target_portal <> 'field_sales_app') THEN
    RETURN NEW;
  END IF;

  -- AI-enriched notifications are pushed by notification-ai-summary once the
  -- summary is appended; pushing here would send the pre-AI text.
  IF COALESCE(NEW.metadata->>'ai_pending','') = 'true' THEN
    RETURN NEW;
  END IF;

  v_actor := NEW.metadata->>'actor_id';
  IF v_actor IS NOT NULL AND v_actor = NEW.user_id::text THEN
    RETURN NEW;
  END IF;

  -- Honour per-notification opt-out (used by report_subscriptions.push_to_phone=false)
  v_push_to_phone := NEW.metadata->>'push_to_phone';
  IF v_push_to_phone IS NOT NULL AND lower(v_push_to_phone) = 'false' THEN
    RETURN NEW;
  END IF;

  SELECT function_url, trigger_secret INTO v_url, v_secret
  FROM public.push_config WHERE id = true LIMIT 1;

  IF v_url IS NULL OR v_secret IS NULL THEN
    RETURN NEW;
  END IF;

  -- Deep-link: report deliveries always open the notification detail page
  IF NEW.type = 'report_delivery' THEN
    v_route := '/notifications/' || NEW.id::text;
  ELSE
    v_route := COALESCE(NEW.metadata->>'route', '/');
  END IF;

  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-push-secret', v_secret
    ),
    body := jsonb_build_object(
      'user_id', NEW.user_id,
      'title', COALESCE(NEW.title, 'Notification'),
      'body', COALESCE(NEW.message, ''),
      'data', jsonb_build_object(
        'route', v_route,
        'notification_id', NEW.id,
        'type', NEW.type
      )
    )
  );

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.set_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $function$;
CREATE OR REPLACE FUNCTION public.sync_pull(p_since timestamp with time zone DEFAULT '1970-01-01 00:00:00+00'::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE r jsonb;
BEGIN
  r := jsonb_build_object(
    'server_time', now(),
    'since', p_since,
    'products',           (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.products            WHERE updated_at > p_since AND COALESCE(is_active,true)) t),
    'product_variants',   (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.product_variants    WHERE updated_at > p_since) t),
    'product_uom_mapping',(SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.product_uom_mapping WHERE updated_at > p_since) t),
    'uom_master',         (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.uom_master          WHERE updated_at > p_since) t),
    'enabled_units',      (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.enabled_units       WHERE updated_at > p_since) t),
    'product_schemes',    (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.product_schemes      WHERE updated_at > p_since) t),
    'product_categories', (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.product_categories   WHERE updated_at > p_since) t),
    'tax_masters',        (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.tax_masters          WHERE updated_at > p_since) t),
    'tax_components',     (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.tax_components       WHERE updated_at > p_since) t),
    'retailers',          (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.retailers           WHERE updated_at > p_since) t),
    'beats',              (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.beats               WHERE updated_at > p_since) t),
    'deletions',          (SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]'::jsonb) FROM public.sync_deletions d WHERE d.deleted_at > p_since)
  );
  RETURN r;
END; $function$;
CREATE OR REPLACE FUNCTION public.sync_counts()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE r jsonb;
BEGIN
  r := jsonb_build_object(
    'products',            (SELECT count(*) FROM public.products WHERE COALESCE(is_active,true)),
    'product_uom_mapping', (SELECT count(*) FROM public.product_uom_mapping m JOIN public.products p ON p.id = m.product_id WHERE COALESCE(p.is_active,true)),
    'uom_master',          (SELECT count(*) FROM public.uom_master),
    'product_schemes',     (SELECT count(*) FROM public.product_schemes WHERE COALESCE(is_active,true)),
    'retailers',           (SELECT count(*) FROM public.retailers),
    'beats',               (SELECT count(*) FROM public.beats)
  );
  RETURN r;
END; $function$;
CREATE OR REPLACE FUNCTION public.track_sync_deletion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.sync_deletions(table_name, row_id, user_id, deleted_at)
  VALUES (TG_TABLE_NAME, (to_jsonb(OLD)->>'id'), auth.uid(), now());
  RETURN OLD;
END; $function$;
COMMIT;
