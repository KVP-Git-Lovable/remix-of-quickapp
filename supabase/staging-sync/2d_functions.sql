-- Staging sync, part 2d: functions, file 4 of 4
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
  IF to_regprocedure('public.tg_enforce_order_limits()') IS NULL THEN
    RAISE EXCEPTION 'Run the earlier parts of the staging sync first. Nothing was changed.';
  END IF;
END $$;


-- ----------------------------------------------------------------------
-- Functions tg_enforce_collection_limits to lookup_pincode
-- ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_enforce_collection_limits()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c             public.operations_config%rowtype;
  v_outstanding numeric;
  v_cap         numeric;
  v_msg         text;
  v_rule        text;
  v_allow       numeric;
begin
  select * into c from public.operations_config where id = 1;
  if not found or not coalesce(c.collection_limit_enabled, false) then return new; end if;
  if coalesce(new.amount, 0) <= 0 then return new; end if;

  v_rule := null;

  if c.collection_limit_max_amount > 0 and new.amount > c.collection_limit_max_amount then
    v_rule := 'max_collection_amount'; v_allow := c.collection_limit_max_amount;
    v_msg := format('A collection of Rs %s is above the single-payment limit of Rs %s.',
                    public.ops_fmt_num(round(new.amount,2)),
                    public.ops_fmt_num(c.collection_limit_max_amount));

  elsif c.collection_limit_max_vs_outstanding_pct > 0 and new.retailer_id is not null then
    select coalesce(sum(greatest(coalesce(o.credit_pending_amount,0), 0)), 0)
      into v_outstanding
    from public.orders o
    where o.retailer_id = new.retailer_id
      and coalesce(o.status,'') <> 'cancelled'
      and o.is_credit_order = true;

    v_cap := v_outstanding * c.collection_limit_max_vs_outstanding_pct / 100.0;

    -- Only meaningful once the shop owes something; an advance against a zero
    -- balance is a real thing, so the absolute ceiling governs that case.
    if v_outstanding > 0 and new.amount > v_cap then
      v_rule := 'vs_outstanding'; v_allow := v_cap;
      v_msg := format('A collection of Rs %s is more than %s%% of this shop''s outstanding Rs %s.',
                      public.ops_fmt_num(round(new.amount,2)),
                      public.ops_fmt_num(c.collection_limit_max_vs_outstanding_pct),
                      public.ops_fmt_num(round(v_outstanding,2)));
    end if;
  end if;

  if v_rule is not null then
    if c.collection_limit_mode = 'block' then
      raise exception '%', v_msg || ' Correct the amount, or ask someone with Operations access to raise the limit.'
        using errcode = 'check_violation';
    else
      perform public.ops_log_limit_review('collection', null, new.id, new.retailer_id,
        coalesce(new.collected_by_user_id, auth.uid()), v_rule, new.amount, v_allow,
        c.collection_limit_mode, v_msg, c.order_limit_notify_manager);
    end if;
  end if;

  return new;
end $function$;
CREATE OR REPLACE FUNCTION public.ops_fmt_num(p numeric)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case when p is null then '0'
              when p = trunc(p) then to_char(trunc(p), 'FM999,999,999,999')
              else trim(trailing '0' from to_char(p, 'FM999,999,999,999.999'))
         end;
$function$;
CREATE OR REPLACE FUNCTION public.get_retailer_open_invoices(p_retailer_id uuid)
 RETURNS TABLE(order_id uuid, invoice_number text, invoice_date date, total_amount numeric, paid_amount numeric, outstanding numeric, days_old integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT o.id,
         COALESCE(inv.invoice_number, o.invoice_number),
         COALESCE(inv.invoice_date, o.order_date),
         COALESCE(o.total_amount, 0),
         COALESCE(o.credit_paid_amount, 0),
         COALESCE(o.credit_pending_amount, 0),
         GREATEST(0, CURRENT_DATE - COALESCE(inv.invoice_date, o.order_date))::int
    FROM public.orders o
    LEFT JOIN LATERAL (
      SELECT i.invoice_number, i.invoice_date
        FROM public.invoices i
       WHERE i.order_id = o.id
         AND COALESCE(i.status, '') NOT IN ('superseded', 'cancelled')
       ORDER BY i.invoice_date DESC NULLS LAST, i.created_at DESC
       LIMIT 1
    ) inv ON true
   WHERE o.retailer_id = p_retailer_id
     AND o.is_credit_order = true
     AND COALESCE(o.status, '') NOT IN ('cancelled', 'replaced')
     AND COALESCE(o.credit_pending_amount, 0) > 0
   ORDER BY COALESCE(inv.invoice_date, o.order_date) ASC NULLS LAST, o.created_at ASC;
$function$;
CREATE OR REPLACE FUNCTION public.plan_retailer_payment_allocation(p_retailer_id uuid, p_amount numeric, p_targets jsonb DEFAULT NULL::jsonb, p_spill_fifo boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_remaining numeric := p_amount;
  v_plan      jsonb   := '[]'::jsonb;
  -- order_id -> amount already planned against it, so a second target line or
  -- the FIFO spill cannot promise money the invoice no longer owes.
  v_used      jsonb   := '{}'::jsonb;
  v_el        jsonb;
  v_oid       uuid;
  v_cap       numeric;
  v_pending   numeric;
  v_left      numeric;
  v_apply     numeric;
  v_num       text;
  v_order     RECORD;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be positive';
  END IF;

  IF p_targets IS NOT NULL AND jsonb_typeof(p_targets) <> 'array' THEN
    RAISE EXCEPTION 'Invoice selection must be a list';
  END IF;

  FOR v_el IN SELECT * FROM jsonb_array_elements(COALESCE(p_targets, '[]'::jsonb)) LOOP
    EXIT WHEN v_remaining <= 0;

    IF jsonb_typeof(v_el) = 'string' THEN
      v_oid := (v_el #>> '{}')::uuid;
      v_cap := NULL;
    ELSE
      v_oid := NULLIF(btrim(COALESCE(v_el->>'order_id', '')), '')::uuid;
      v_cap := NULLIF(v_el->>'amount', '')::numeric;
    END IF;

    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'Every selected invoice needs an id';
    END IF;

    IF v_used ? v_oid::text THEN
      RAISE EXCEPTION 'The same invoice is selected twice -- add the amounts together instead';
    END IF;

    SELECT COALESCE(o.credit_pending_amount, 0),
           COALESCE(o.invoice_number, left(o.id::text, 8))
      INTO v_pending, v_num
      FROM public.orders o
     WHERE o.id = v_oid
       AND o.retailer_id = p_retailer_id
       AND o.is_credit_order = true
       AND COALESCE(o.status, '') NOT IN ('cancelled', 'replaced');

    IF v_pending IS NULL THEN
      RAISE EXCEPTION 'That invoice is not an open credit invoice for this shop';
    END IF;
    IF v_pending <= 0 THEN
      RAISE EXCEPTION 'Invoice % is already settled', v_num;
    END IF;
    IF v_cap IS NOT NULL AND v_cap <= 0 THEN
      RAISE EXCEPTION 'Enter an amount greater than zero against invoice %, or leave it blank for the full balance', v_num;
    END IF;
    -- Said in rupees rather than clamped silently: a rep who types 5,000
    -- against a 3,000 invoice has mixed two invoices up, and quietly moving
    -- the other 2,000 somewhere else is how that goes unnoticed.
    IF v_cap IS NOT NULL AND v_cap > v_pending THEN
      RAISE EXCEPTION 'Invoice % has only % outstanding, so % cannot be applied to it',
        v_num, round(v_pending, 2), round(v_cap, 2);
    END IF;

    v_apply := LEAST(v_remaining, COALESCE(v_cap, v_pending));
    v_plan  := v_plan || jsonb_build_object('order_id', v_oid, 'amount', v_apply, 'picked', true);
    v_used  := v_used || jsonb_build_object(v_oid::text, v_apply);
    v_remaining := v_remaining - v_apply;
  END LOOP;

  -- Whatever the picked invoices did not absorb falls back to oldest-first over
  -- the rest, which is also the whole behaviour when nothing was picked.
  IF v_remaining > 0 AND p_spill_fifo THEN
    FOR v_order IN
      SELECT o.id,
             COALESCE(o.credit_pending_amount, 0) AS pending
        FROM public.orders o
       WHERE o.retailer_id = p_retailer_id
         AND o.is_credit_order = true
         AND COALESCE(o.status, '') NOT IN ('cancelled', 'replaced')
         AND COALESCE(o.credit_pending_amount, 0) > 0
       ORDER BY o.order_date ASC NULLS LAST, o.created_at ASC
    LOOP
      EXIT WHEN v_remaining <= 0;
      v_left := v_order.pending - COALESCE((v_used->>v_order.id::text)::numeric, 0);
      CONTINUE WHEN v_left <= 0;

      v_apply := LEAST(v_remaining, v_left);
      v_plan  := v_plan || jsonb_build_object('order_id', v_order.id, 'amount', v_apply, 'picked', false);
      v_used  := v_used || jsonb_build_object(
                   v_order.id::text,
                   COALESCE((v_used->>v_order.id::text)::numeric, 0) + v_apply);
      v_remaining := v_remaining - v_apply;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'plan',        v_plan,
    'allocated',   p_amount - v_remaining,
    'unallocated', v_remaining,
    'targeted',    COALESCE(jsonb_array_length(COALESCE(p_targets, '[]'::jsonb)), 0) > 0
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.record_payment_collection_split(p_retailer_id uuid, p_splits jsonb, p_proof_url text DEFAULT NULL::text, p_collected_at timestamp with time zone DEFAULT now(), p_note text DEFAULT NULL::text, p_allocations jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_collector uuid := auth.uid();
  v_owner uuid;
  v_split jsonb;
  v_method text;
  v_amount numeric;
  v_total numeric := 0;
  v_collection_id uuid;
  v_ids uuid[] := '{}';
  v_allocated int := 0;
  v_fifo jsonb;
  v_last jsonb;
  v_n int;
  v_targeted boolean;
  v_planned jsonb;
  v_plan jsonb;
  v_pi int := 0;
  v_pres numeric := 0;
  v_poid uuid;
  v_leg_left numeric;
  v_apply numeric;
  v_new_pending numeric;
BEGIN
  IF v_collector IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_retailer_id IS NULL THEN
    RAISE EXCEPTION 'A retailer is required';
  END IF;

  -- This function owns the provenance of the rows it writes. Staging carries a
  -- reconciler on retailer_payment_collections that, on every insert, deletes
  -- the shop's entire allocation history and re-applies every collection
  -- oldest-invoice-first, overwriting credit_paid_amount outright. Left to run
  -- it settles the oldest invoices with this money and then the loops below
  -- apply the same money again to the invoice the rep actually picked: 3,000
  -- collected, 6,000 of invoices marked paid. tg_reconcile_retailer stands down
  -- when it sees this flag. Production has no reconciler, so here it is inert
  -- and both environments run identical allocation code.
  PERFORM set_config('app.skip_reconcile', 'on', true);

  v_n := COALESCE(jsonb_array_length(p_splits), 0);
  IF v_n = 0 THEN
    RAISE EXCEPTION 'Add at least one payment mode';
  END IF;

  -- Validate every leg BEFORE writing any of them, so a typo in the third row
  -- cannot leave the first two recorded.
  FOR v_split IN SELECT * FROM jsonb_array_elements(p_splits) LOOP
    v_method := NULLIF(btrim(v_split->>'method'), '');
    v_amount := (v_split->>'amount')::numeric;

    IF v_method IS NULL THEN
      RAISE EXCEPTION 'Every line needs a payment mode';
    END IF;
    IF v_amount IS NULL OR v_amount <= 0 THEN
      RAISE EXCEPTION 'Every line needs an amount greater than zero (% got %)', v_method, v_amount;
    END IF;
    v_total := v_total + v_amount;
  END LOOP;

  -- One mode may not appear twice: two "cash 500" lines are a typo far more
  -- often than they are two genuine cash handovers, and merged they are
  -- indistinguishable from one 1000.
  IF (SELECT count(DISTINCT btrim(s->>'method')) FROM jsonb_array_elements(p_splits) s) <> v_n THEN
    RAISE EXCEPTION 'Each payment mode can only be used once -- combine the amounts instead';
  END IF;

  SELECT COALESCE(r.owner_id, r.user_id, v_collector) INTO v_owner
  FROM public.retailers r WHERE r.id = p_retailer_id;
  v_owner := COALESCE(v_owner, v_collector);

  v_targeted := COALESCE(jsonb_array_length(COALESCE(p_allocations, '[]'::jsonb)), 0) > 0;

  IF NOT v_targeted THEN
    ----------------------------------------------------------------------------
    -- Nothing picked: oldest invoice first, by apply_retailer_payment_fifo as
    -- before. Every existing caller -- Cart.tsx, the offline queue, every APK
    -- in the field -- lands here and sees no change.
    ----------------------------------------------------------------------------
    FOR v_split IN SELECT * FROM jsonb_array_elements(p_splits) LOOP
      v_method := btrim(v_split->>'method');
      v_amount := (v_split->>'amount')::numeric;

      INSERT INTO public.retailer_payment_collections
        (retailer_id, amount, payment_method, payment_proof_url, upi_last_four,
         collected_by_user_id, revenue_owner_id, collected_at, notes)
      VALUES
        (p_retailer_id, v_amount, v_method, p_proof_url,
         NULLIF(btrim(COALESCE(v_split->>'upi_last_four', '')), ''),
         v_collector, v_owner, p_collected_at,
         CASE WHEN v_n > 1
              THEN COALESCE(p_note || ' | ', '') || 'Split payment ' || v_method || ' ' || v_amount || ' of ' || v_total
              ELSE p_note END)
      RETURNING id INTO v_collection_id;

      v_ids := v_ids || v_collection_id;

      -- Allocate each leg as it lands. FIFO is incremental, so N calls settle
      -- the same invoices in the same order as one call for the total would.
      v_fifo := public.apply_retailer_payment_fifo(p_retailer_id, v_amount, v_collection_id);
      v_last := v_fifo;
      v_allocated := v_allocated + COALESCE(jsonb_array_length(v_fifo->'allocations'), 0);
    END LOOP;

    RETURN jsonb_build_object(
      'ok', true,
      'total', v_total,
      'legs', v_n,
      'collection_ids', to_jsonb(v_ids),
      'allocations', v_allocated,
      'targeted', false,
      'unallocated_amount', COALESCE((v_last->>'unallocated_amount')::numeric, 0),
      'new_pending_amount', v_last->'new_pending_amount'
    );
  END IF;

  ------------------------------------------------------------------------------
  -- Invoices picked by hand. The plan is worked out ONCE for the whole payment
  -- and then handed out across the legs, so a per-invoice cap is honoured once
  -- and not once per payment mode.
  ------------------------------------------------------------------------------
  PERFORM 1 FROM public.retailers WHERE id = p_retailer_id FOR UPDATE;

  v_planned := public.plan_retailer_payment_allocation(p_retailer_id, v_total, p_allocations, true);
  v_plan := v_planned->'plan';

  FOR v_split IN SELECT * FROM jsonb_array_elements(p_splits) LOOP
    v_method := btrim(v_split->>'method');
    v_amount := (v_split->>'amount')::numeric;

    INSERT INTO public.retailer_payment_collections
      (retailer_id, amount, payment_method, payment_proof_url, upi_last_four,
       collected_by_user_id, revenue_owner_id, collected_at, notes)
    VALUES
      (p_retailer_id, v_amount, v_method, p_proof_url,
       NULLIF(btrim(COALESCE(v_split->>'upi_last_four', '')), ''),
       v_collector, v_owner, p_collected_at,
       CASE WHEN v_n > 1
            THEN COALESCE(p_note || ' | ', '') || 'Split payment ' || v_method || ' ' || v_amount || ' of ' || v_total
            ELSE p_note END)
    RETURNING id INTO v_collection_id;

    v_ids := v_ids || v_collection_id;

    v_leg_left := v_amount;
    WHILE v_leg_left > 0 LOOP
      IF v_pres <= 0 THEN
        EXIT WHEN v_pi >= COALESCE(jsonb_array_length(v_plan), 0);
        v_poid := (v_plan->v_pi->>'order_id')::uuid;
        v_pres := (v_plan->v_pi->>'amount')::numeric;
        v_pi := v_pi + 1;
        CONTINUE WHEN v_pres <= 0;
      END IF;

      v_apply := LEAST(v_leg_left, v_pres);

      UPDATE public.orders
      SET credit_paid_amount = COALESCE(credit_paid_amount, 0) + v_apply,
          credit_pending_amount = COALESCE(credit_pending_amount, 0) - v_apply,
          payment_status = CASE
            WHEN COALESCE(credit_pending_amount, 0) - v_apply <= 0 THEN 'paid'
            ELSE 'partial'
          END
      WHERE id = v_poid;

      INSERT INTO public.retailer_payment_allocations
        (collection_id, order_id, retailer_id, amount_applied)
      VALUES
        (v_collection_id, v_poid, p_retailer_id, v_apply);

      v_allocated := v_allocated + 1;
      v_leg_left := v_leg_left - v_apply;
      v_pres := v_pres - v_apply;
    END LOOP;
  END LOOP;

  v_new_pending := public.recompute_retailer_pending(p_retailer_id);

  RETURN jsonb_build_object(
    'ok', true,
    'total', v_total,
    'legs', v_n,
    'collection_ids', to_jsonb(v_ids),
    'allocations', v_allocated,
    'targeted', true,
    'unallocated_amount', COALESCE((v_planned->>'unallocated')::numeric, 0),
    'new_pending_amount', v_new_pending
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.google_ads_claim_draft_for_publish(p_id uuid, p_user uuid)
 RETURNS SETOF google_ads_campaign_drafts
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  update public.google_ads_campaign_drafts
     set status = 'publishing', updated_by = p_user, updated_at = now()
   where id = p_id
     and (status in ('draft', 'validated', 'failed')
          or (status = 'publishing' and updated_at < now() - interval '5 minutes'))
  returning *;
$function$;
REVOKE ALL ON FUNCTION public.google_ads_claim_draft_for_publish(p_id uuid, p_user uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.google_ads_claim_draft_for_publish(p_id uuid, p_user uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.get_collection_worklist(p_date date DEFAULT CURRENT_DATE, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(retailer_id uuid, retailer_name text, beat_name text, phone text, pending_amount numeric, visit_status text, open_invoices integer, oldest_invoice_on date)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT DISTINCT ON (r.id)
         r.id,
         r.name,
         COALESCE(b.beat_name, NULLIF(btrim(r.beat_name), ''), 'Unassigned'),
         r.phone,
         COALESCE(r.pending_amount, 0),
         v.status,
         (SELECT count(*)::int FROM public.orders o
           WHERE o.retailer_id = r.id
             AND o.is_credit_order = true
             AND COALESCE(o.status, '') NOT IN ('cancelled', 'replaced')
             AND COALESCE(o.credit_pending_amount, 0) > 0),
         (SELECT min(o.order_date) FROM public.orders o
           WHERE o.retailer_id = r.id
             AND o.is_credit_order = true
             AND COALESCE(o.status, '') NOT IN ('cancelled', 'replaced')
             AND COALESCE(o.credit_pending_amount, 0) > 0)
    FROM public.visits v
    JOIN public.retailers r ON r.id = v.retailer_id
    LEFT JOIN public.beats b ON b.beat_id = r.beat_id
   WHERE v.planned_date = p_date
     AND v.user_id = COALESCE(p_user_id, auth.uid())
     AND COALESCE(r.pending_amount, 0) > 0
   -- DISTINCT ON keeps one row per shop even when the day holds several visit
   -- rows for it; the live one wins over a cancelled re-plan.
   ORDER BY r.id,
            CASE WHEN COALESCE(v.status,'') = 'cancelled' THEN 1 ELSE 0 END,
            v.created_at DESC;
$function$;
CREATE OR REPLACE FUNCTION public.can_merge_retailers(p_user uuid, p_source uuid, p_target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_legacy_admin boolean := false;
  v_may_act      boolean := false;
  v_may_all      boolean := false;
  v_src_owner    uuid;
  v_tgt_owner    uuid;
BEGIN
  IF p_user IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'why', 'Not signed in');
  END IF;

  SELECT EXISTS(SELECT 1 FROM user_roles WHERE user_id = p_user AND role = 'admin')
    INTO v_legacy_admin;
  IF NOT v_legacy_admin THEN
    SELECT COALESCE(sp.is_system, false) INTO v_legacy_admin
      FROM profiles pr JOIN security_profiles sp ON sp.id = pr.role_id
     WHERE pr.id = p_user;
  END IF;
  v_legacy_admin := COALESCE(v_legacy_admin, false);

  v_may_act := public.user_has_permission(p_user, 'action_retailer_merge', 'can_edit') OR v_legacy_admin;
  IF NOT v_may_act THEN
    RETURN jsonb_build_object('allowed', false,
      'why', 'You do not have permission to merge retailers.');
  END IF;

  v_may_all := public.user_has_permission(p_user, 'module_all_retailers', 'can_edit') OR v_legacy_admin;

  SELECT owner_id INTO v_src_owner FROM retailers WHERE id = p_source;
  SELECT owner_id INTO v_tgt_owner FROM retailers WHERE id = p_target;

  IF NOT v_may_all AND (v_src_owner IS DISTINCT FROM p_user OR v_tgt_owner IS DISTINCT FROM p_user) THEN
    RETURN jsonb_build_object('allowed', false,
      'why', 'Both shops have to be yours. Ask whoever owns the other one to merge it, or to hand it over first.');
  END IF;

  RETURN jsonb_build_object('allowed', true, 'scope', CASE WHEN v_may_all THEN 'all' ELSE 'own' END);
END;
$function$;
CREATE OR REPLACE FUNCTION public.preview_retailer_merge(p_source uuid, p_target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_gate   jsonb := public.can_merge_retailers(auth.uid(), p_source, p_target);
  v_tbl    text;
  v_n      bigint;
  v_moves  jsonb := '[]'::jsonb;
  v_total  bigint := 0;
  v_src    retailers%ROWTYPE;
  v_tgt    retailers%ROWTYPE;
  v_fields jsonb := '{}'::jsonb;
  v_col    text;
  v_sv     text;
  v_tv     text;
BEGIN
  IF p_source IS NULL OR p_target IS NULL OR p_source = p_target THEN
    RAISE EXCEPTION 'Pick two different shops';
  END IF;
  SELECT * INTO v_src FROM retailers WHERE id = p_source;
  SELECT * INTO v_tgt FROM retailers WHERE id = p_target;
  IF v_src.id IS NULL OR v_tgt.id IS NULL THEN
    RAISE EXCEPTION 'One of those shops no longer exists';
  END IF;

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
     ORDER BY c.table_name
  LOOP
    EXECUTE format('SELECT count(*) FROM public.%I WHERE retailer_id = $1', v_tbl)
       INTO v_n USING p_source;
    IF v_n > 0 THEN
      v_moves := v_moves || jsonb_build_object('table', v_tbl, 'rows', v_n);
      v_total := v_total + v_n;
    END IF;
  END LOOP;

  -- Anything the survivor is missing and the duplicate has. These are carried
  -- over by the merge, which is the whole point when the duplicate is the one
  -- that was GPS-tagged or carries the GST number.
  FOREACH v_col IN ARRAY ARRAY[
    'phone','address','latitude','longitude','gst_number','contact_name',
    'contact_title','alternate_phone','photo_url','territory_id','location_tag','notes'
  ] LOOP
    EXECUTE format('SELECT ($1).%I::text, ($2).%I::text', v_col, v_col)
       INTO v_sv, v_tv USING v_src, v_tgt;
    IF NULLIF(btrim(COALESCE(v_sv, '')), '') IS NOT NULL
       AND NULLIF(btrim(COALESCE(v_tv, '')), '') IS NULL THEN
      v_fields := v_fields || jsonb_build_object(v_col, v_sv);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'allowed',        v_gate->>'allowed',
    'why',            v_gate->>'why',
    'source',         jsonb_build_object('id', v_src.id, 'name', v_src.name,
                                         'pending', COALESCE(v_src.pending_amount,0)),
    'target',         jsonb_build_object('id', v_tgt.id, 'name', v_tgt.name,
                                         'pending', COALESCE(v_tgt.pending_amount,0)),
    'rows_to_move',   v_total,
    'tables',         v_moves,
    'fields_to_carry', v_fields,
    'pending_after',  COALESCE(v_src.pending_amount,0) + COALESCE(v_tgt.pending_amount,0)
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_retailer_duplicate_groups(p_user_id uuid DEFAULT NULL::uuid, p_min_signals integer DEFAULT 2, p_name_threshold real DEFAULT 0.55, p_metres integer DEFAULT 120)
 RETURNS TABLE(group_key text, match_on text, signals integer, retailer_id uuid, retailer_name text, beat_name text, phone text, orders integer, pending numeric, has_gps boolean, created_on date, suggest_keep boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH RECURSIVE mine AS (
    SELECT r.id, r.name, r.beat_id, r.phone, r.created_at, r.latitude, r.longitude,
           COALESCE(r.pending_amount, 0) AS pending,
           (r.latitude IS NOT NULL AND r.longitude IS NOT NULL
            AND r.latitude <> 0 AND r.longitude <> 0) AS has_gps,
           regexp_replace(lower(btrim(COALESCE(r.name,''))), '[^a-z0-9]+', '', 'g') AS nname,
           regexp_replace(COALESCE(r.phone,''), '[^0-9]', '', 'g') AS nphone
      FROM retailers r
     WHERE r.owner_id = COALESCE(p_user_id, auth.uid())
       AND COALESCE(r.status,'') <> 'inactive'
  ),
  junk AS (
    SELECT nphone FROM mine
     WHERE length(nphone) >= 10
     GROUP BY nphone HAVING count(DISTINCT nname) > 3
  ),
  n AS (
    SELECT m.*,
           CASE WHEN length(m.nphone) = 10 AND m.nphone NOT IN (SELECT nphone FROM junk)
                THEN m.nphone END AS real_phone
      FROM mine m
  ),
  pairs AS (
    SELECT a.id AS a_id, b.id AS b_id,
           (a.real_phone IS NOT NULL AND a.real_phone = b.real_phone)            AS s_phone,
           (a.nname <> '' AND b.nname <> ''
            AND similarity(a.nname, b.nname) >= p_name_threshold)                AS s_name,
           (a.has_gps AND b.has_gps AND
            2 * 6371000 * asin(sqrt(
                  power(sin(radians(b.latitude - a.latitude) / 2), 2)
                + cos(radians(a.latitude)) * cos(radians(b.latitude))
                * power(sin(radians(b.longitude - a.longitude) / 2), 2)
            )) <= p_metres )                                                     AS s_geo
      FROM n a
      JOIN n b ON b.id > a.id
     WHERE (a.real_phone IS NOT NULL AND a.real_phone = b.real_phone)
        OR (a.nname <> '' AND b.nname <> '' AND similarity(a.nname, b.nname) >= p_name_threshold)
        OR (a.has_gps AND b.has_gps
            AND abs(a.latitude - b.latitude) < 0.01 AND abs(a.longitude - b.longitude) < 0.01)
  ),
  kept AS (
    SELECT *, (s_phone::int + s_name::int + s_geo::int) AS sig
      FROM pairs
     WHERE (s_phone::int + s_name::int + s_geo::int) >= p_min_signals
  ),
  edges AS (
    SELECT a_id AS x, b_id AS y FROM kept
    UNION ALL
    SELECT b_id, a_id FROM kept
  ),
  -- Smallest id reachable from each node is the cluster's canonical root, so a
  -- chain of three copies comes back as one group rather than two pairs.
  -- Compared as text: uuid has no min(), and any deterministic pick will do.
  reach AS (
    SELECT DISTINCT x AS node, x::text AS root FROM edges
    UNION
    SELECT e.y, r.root FROM reach r JOIN edges e ON e.x = r.node
  ),
  comp AS (
    SELECT node, min(root) AS root FROM reach GROUP BY node
  ),
  sig_per_group AS (
    SELECT c.root, max(k.sig) AS best_sig,
           bool_or(k.s_phone) AS any_phone,
           bool_or(k.s_name)  AS any_name,
           bool_or(k.s_geo)   AS any_geo
      FROM kept k JOIN comp c ON c.node = k.a_id
     GROUP BY c.root
  ),
  members AS (
    SELECT c.root, n.*,
           (SELECT count(*)::int FROM orders o
             WHERE o.retailer_id = n.id
               AND COALESCE(o.status,'') NOT IN ('cancelled','replaced')) AS orders
      FROM comp c JOIN n ON n.id = c.node
  )
  SELECT m.root,
         concat_ws(' + ',
           CASE WHEN g.any_phone THEN 'same phone' END,
           CASE WHEN g.any_name  THEN 'similar name' END,
           CASE WHEN g.any_geo   THEN 'same location' END),
         g.best_sig,
         m.id, m.name,
         COALESCE(b.beat_name, NULLIF(btrim(m.beat_id),''), 'Unassigned'),
         m.phone, m.orders, m.pending, m.has_gps, m.created_at::date,
         (row_number() OVER (PARTITION BY m.root
                             ORDER BY m.orders DESC, m.pending DESC,
                                      m.has_gps DESC, m.created_at ASC) = 1)
    FROM members m
    JOIN sig_per_group g ON g.root = m.root
    LEFT JOIN beats b ON b.beat_id = m.beat_id
   ORDER BY g.best_sig DESC, m.root, m.orders DESC, m.pending DESC;
$function$;
CREATE OR REPLACE FUNCTION public.bd_km(lat1 numeric, lng1 numeric, lat2 numeric, lng2 numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  select case when lat1 is null or lng1 is null or lat2 is null or lng2 is null then null else
    round((6371.0 * 2 * asin(least(1, sqrt(
      power(sin(radians(lat2-lat1)/2),2) +
      cos(radians(lat1))*cos(radians(lat2))*power(sin(radians(lng2-lng1)/2),2)
    ))))::numeric, 3) end
$function$;
CREATE OR REPLACE FUNCTION public.bd_beat_of(p_beat_id text)
 RETURNS uuid
 LANGUAGE sql
 STABLE PARALLEL SAFE
AS $function$
  select b.id from public.beats b
  where p_beat_id is not null and p_beat_id <> ''
    and (b.beat_id = p_beat_id or b.id::text = p_beat_id)
  order by (b.beat_id = p_beat_id) desc
  limit 1
$function$;
CREATE OR REPLACE FUNCTION public.beat_design_coverage(p_owner uuid DEFAULT NULL::uuid, p_target_beats integer DEFAULT NULL::integer, p_min_per_beat integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v jsonb;
begin
  if not public.user_has_permission(auth.uid(),'action_beat_designer','can_read') then
    raise exception 'You do not have access to the Beat Designer.' using errcode='42501';
  end if;

  with r as (
    select x.id, x.name, x.phone, x.latitude, x.longitude, x.address,
           x.beat_id as raw_beat, public.bd_beat_of(x.beat_id) as bid
    from public.retailers x
    where (p_owner is null or x.owner_id = p_owner)
      and coalesce(x.status,'active') <> 'inactive'
  ),
  tot as (
    select count(*) n,
           count(*) filter (where latitude is not null and longitude is not null) gps,
           count(*) filter (where latitude is null or longitude is null) nogps,
           count(*) filter (where bid is not null) assigned,
           count(*) filter (where bid is null) unassigned,
           count(distinct bid) filter (where bid is not null) beats_used
    from r
  ),
  tgt as (
    select n, gps, nogps, assigned, unassigned, beats_used,
           coalesce(p_target_beats, greatest(1, ceil(n::numeric / greatest(p_min_per_beat,1))::int)) k
    from tot
  ),
  bstat as (
    select b.id, b.beat_id, b.beat_name, b.owner_name, b.is_active,
           count(r.id) cnt,
           count(r.id) filter (where r.latitude is not null) gps,
           avg(r.latitude) clat, avg(r.longitude) clng,
           public.bd_km(min(r.latitude),min(r.longitude),max(r.latitude),max(r.longitude)) span
    from public.beats b join r on r.bid = b.id
    group by b.id, b.beat_id, b.beat_name, b.owner_name, b.is_active
  ),
  spare as (
    select id, name, latitude, longitude from r where bid is null and latitude is not null
  )
  select jsonb_build_object(
    'scope', jsonb_build_object('owner_id', p_owner,
       'owner_name', (select full_name from public.profiles where id = p_owner)),
    'totals', jsonb_build_object('retailers', t.n, 'with_gps', t.gps, 'no_gps', t.nogps,
       'in_a_beat', t.assigned, 'not_in_any_beat', t.unassigned, 'beats_in_use', t.beats_used),
    'target', jsonb_build_object(
       'beats_wanted', t.k, 'min_per_beat', p_min_per_beat,
       'ideal_per_beat', round(t.n::numeric / greatest(t.k,1), 1),
       'capacity', t.k * p_min_per_beat,
       'headroom', t.n - (t.k * p_min_per_beat),
       'verdict', case
         when t.n < t.k * p_min_per_beat then format(
           '%s beats of %s needs %s shops; you have %s. %s beats would come up short. Either drop to %s beats, lower the minimum to %s, or add %s more shops.',
           t.k, p_min_per_beat, t.k*p_min_per_beat, t.n,
           t.k - floor(t.n::numeric/greatest(p_min_per_beat,1))::int,
           floor(t.n::numeric/greatest(p_min_per_beat,1))::int,
           floor(t.n::numeric/greatest(t.k,1))::int,
           (t.k*p_min_per_beat) - t.n)
         else format('%s shops across %s beats is about %s each, comfortably over your minimum of %s.',
           t.n, t.k, round(t.n::numeric/greatest(t.k,1),1), p_min_per_beat) end),
    'beats', coalesce((select jsonb_agg(jsonb_build_object(
         'beat_uuid', id, 'beat_code', beat_id, 'beat_name', beat_name,
         'owner_name', owner_name, 'is_active', is_active,
         'retailers', cnt, 'with_gps', gps,
         'centre_lat', round(clat::numeric,6), 'centre_lng', round(clng::numeric,6),
         'span_km', span,
         'short_by', greatest(0, p_min_per_beat - cnt)::int)
       order by beat_name) from bstat), '[]'::jsonb),
    'gaps', coalesce((select jsonb_agg(g order by (g->>'short_by')::int desc) from (
         select jsonb_build_object(
           'beat_uuid', bs.id, 'beat_name', bs.beat_name,
           'retailers', bs.cnt, 'short_by', p_min_per_beat - bs.cnt,
           'nearest_unplaced', coalesce((
              select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'km', s.km) order by s.km)
              from (select sp.id, sp.name, public.bd_km(sp.latitude, sp.longitude, bs.clat, bs.clng) km
                    from spare sp
                    order by public.bd_km(sp.latitude, sp.longitude, bs.clat, bs.clng) nulls last
                    limit 10) s
              where s.km is not null), '[]'::jsonb)
         ) g
         from bstat bs where bs.cnt < p_min_per_beat) q), '[]'::jsonb),
    'not_in_any_beat', coalesce((select jsonb_agg(jsonb_build_object(
         'id', id, 'name', name, 'phone', phone, 'raw_beat', raw_beat,
         'latitude', latitude, 'longitude', longitude, 'address', address,
         'has_gps', (latitude is not null and longitude is not null)) order by name)
       from r where bid is null), '[]'::jsonb)
  ) into v
  from tgt t;

  return v;
end $function$;
CREATE OR REPLACE FUNCTION public.beat_design_apply(p_run_id uuid, p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r_run public.beat_design_runs%rowtype;
  b record; s record;
  v_beat_uuid uuid; v_beat_code text; v_old_name text; v_new_name text;
  v_created int := 0; v_renamed int := 0; v_moved int := 0; v_seq int := 0;
  v_detail jsonb := '[]'::jsonb;
begin
  if not public.user_has_permission(auth.uid(),'action_beat_designer','can_edit') then
    raise exception 'You do not have permission to apply a beat plan.' using errcode='42501';
  end if;
  select * into r_run from public.beat_design_runs where id = p_run_id;
  if not found then raise exception 'Plan not found.'; end if;
  if r_run.status <> 'draft' then
    raise exception 'This plan was already %. Generate a fresh one.', r_run.status;
  end if;
  if not exists (select 1 from public.beat_design_stops where run_id = p_run_id) then
    raise exception 'This plan has no retailers in it.';
  end if;

  if not p_dry_run then
    insert into public.beat_design_undo (run_id, retailer_id, old_beat_id, old_beat_name, old_route_sequence)
    select p_run_id, r.id, r.beat_id, r.beat_name, r.route_sequence
    from public.retailers r
    where r.id in (select retailer_id from public.beat_design_stops where run_id = p_run_id)
    on conflict (run_id, retailer_id) do nothing;
  end if;

  for b in select * from public.beat_design_beats where run_id = p_run_id order by seq loop
    v_new_name := nullif(trim(coalesce(b.final_name, b.suggested_name)), '');
    if v_new_name is null then
      raise exception 'Beat % has no name yet.', b.seq;
    end if;

    if b.existing_beat_id is not null then
      select id, beat_id, beat_name into v_beat_uuid, v_beat_code, v_old_name
        from public.beats where id = b.existing_beat_id;
      if v_beat_uuid is null then raise exception 'Beat % no longer exists.', b.existing_beat_id; end if;
      if v_old_name is distinct from v_new_name then
        v_renamed := v_renamed + 1;
        if not p_dry_run then
          update public.beats set beat_name = v_new_name, updated_at = now(), updated_by = auth.uid()
           where id = v_beat_uuid;
        end if;
      end if;
    else
      if p_dry_run then
        v_beat_uuid := null; v_beat_code := '(new)';
      else
        insert into public.beats (beat_name, owner_id, owner_name, user_id, created_by, is_active, category)
        values (v_new_name, r_run.scope_owner_id,
                (select full_name from public.profiles where id = r_run.scope_owner_id),
                r_run.scope_owner_id, auth.uid(), true, 'all')
        returning id, beat_id into v_beat_uuid, v_beat_code;
        update public.beat_design_beats set existing_beat_id = v_beat_uuid where id = b.id;
      end if;
      v_created := v_created + 1;
    end if;

    v_seq := 0;
    for s in select * from public.beat_design_stops where design_beat_id = b.id order by stop_no loop
      v_seq := v_seq + 1;
      if not p_dry_run then
        update public.retailers
           set beat_id = v_beat_code, beat_name = v_new_name,
               route_sequence = v_seq, updated_at = now()
         where id = s.retailer_id;
      end if;
      v_moved := v_moved + 1;
    end loop;

    v_detail := v_detail || jsonb_build_object(
      'seq', b.seq, 'name', v_new_name, 'beat_code', v_beat_code, 'retailers', v_seq,
      'action', case when b.existing_beat_id is not null then 'kept + resequenced' else 'created' end);
  end loop;

  if not p_dry_run then
    update public.beat_design_runs
       set status='applied', applied_at=now(), applied_by=auth.uid(),
           summary = coalesce(summary,'{}'::jsonb) || jsonb_build_object(
             'applied', jsonb_build_object('beats_created',v_created,'beats_renamed',v_renamed,'retailers_moved',v_moved))
     where id = p_run_id;
  end if;

  return jsonb_build_object('dry_run', p_dry_run, 'beats_created', v_created,
    'beats_renamed', v_renamed, 'retailers_placed', v_moved, 'beats', v_detail);
end $function$;
CREATE OR REPLACE FUNCTION public.beat_design_undo_run(p_run_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_n int;
begin
  if not public.user_has_permission(auth.uid(),'action_beat_designer','can_edit') then
    raise exception 'You do not have permission to undo a beat plan.' using errcode='42501';
  end if;
  if not exists (select 1 from public.beat_design_runs where id=p_run_id and status='applied') then
    raise exception 'Only an applied plan can be undone.';
  end if;
  with back as (
    update public.retailers r
       set beat_id = u.old_beat_id, beat_name = u.old_beat_name,
           route_sequence = u.old_route_sequence, updated_at = now()
      from public.beat_design_undo u
     where u.run_id = p_run_id and r.id = u.retailer_id
    returning 1)
  select count(*) into v_n from back;
  update public.beat_design_runs
     set status='discarded', undone_at=now(), undone_by=auth.uid() where id=p_run_id;
  return jsonb_build_object('retailers_restored', v_n,
    'note','Beats that the plan created were left in place but are now empty - deactivate them if you do not want them.');
end $function$;
CREATE OR REPLACE FUNCTION public.beat_design_rep_options()
 RETURNS TABLE(id uuid, full_name text, retailers bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.id, coalesce(p.full_name, 'Unnamed'), count(r.id)
  from public.profiles p
  join public.retailers r on r.owner_id = p.id and coalesce(r.status,'active') <> 'inactive'
  where public.user_has_permission(auth.uid(),'action_beat_designer','can_read')
  group by p.id, p.full_name
  having count(r.id) > 0
  order by count(r.id) desc
$function$;
CREATE OR REPLACE FUNCTION public.admin_list_auth_user_details()
 RETURNS TABLE(id uuid, email text, email_confirmed_at timestamp with time zone, last_sign_in_at timestamp with time zone, phone text, is_banned boolean)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select u.id,
         u.email::text,
         u.email_confirmed_at,
         u.last_sign_in_at,
         nullif(u.phone::text, ''),
         (u.banned_until is not null and u.banned_until > now())
  from auth.users u
  where u.deleted_at is null;
$function$;
REVOKE ALL ON FUNCTION public.admin_list_auth_user_details() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_list_auth_user_details() TO service_role;
CREATE OR REPLACE FUNCTION public.admin_list_portal_users()
 RETURNS TABLE(portal text, distributor_user_id uuid, auth_user_id uuid, full_name text, email text, phone text, distributor_id uuid, distributor_name text, portal_role text, user_level text, designation text, portal_status text, is_active boolean, login_state text, invited_at timestamp with time zone, password_set_at timestamp with time zone, last_login_at timestamp with time zone, created_at timestamp with time zone, has_staff_profile boolean, staff_profile_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_uid uuid := auth.uid(); v_allowed boolean := false;
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;

  select exists (
    select 1
      from public.user_profiles up
      join public.profile_object_permissions pop on pop.profile_id = up.profile_id
     where up.user_id = v_uid
       and pop.object_name = 'admin_user_list'
       and pop.can_read = true
  ) into v_allowed;

  if not v_allowed then
    raise exception 'You do not have permission to view users';
  end if;

  return query
  select
    'distributor'::text,
    du.id, du.auth_user_id, du.full_name, du.email, du.phone,
    du.distributor_id, d.name, du.role, du.user_level, du.designation,
    du.user_status, du.is_active,
    case
      when du.auth_user_id    is null     then 'no_login'
      when du.last_login_at   is not null then 'active'
      when du.password_set_at is not null then 'password_set'
      when du.email_sent_at   is not null then 'invited'
      else 'login_created'
    end::text,
    du.email_sent_at, du.password_set_at, du.last_login_at, du.created_at,
    exists (select 1 from public.user_profiles up2 where up2.user_id = du.auth_user_id),
    (select sp.name
       from public.user_profiles up3
       join public.security_profiles sp on sp.id = up3.profile_id
      where up3.user_id = du.auth_user_id
      limit 1)
  from public.distributor_users du
  left join public.distributors d on d.id = du.distributor_id;
end;
$function$;
REVOKE ALL ON FUNCTION public.admin_list_portal_users() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_list_portal_users() TO authenticated;
-- An older version with other parameters would be ambiguous next to the new one.
DROP FUNCTION IF EXISTS public.execute_stock_action(uuid, uuid, text, integer, text, uuid, uuid, text, date, uuid, text, text, date);
CREATE OR REPLACE FUNCTION public.execute_stock_action(p_distributor_id uuid, p_product_id uuid, p_action text, p_quantity integer, p_notes text DEFAULT NULL::text, p_created_by uuid DEFAULT NULL::uuid, p_warehouse_id uuid DEFAULT NULL::uuid, p_batch_no text DEFAULT NULL::text, p_expiry_date date DEFAULT NULL::date, p_reference_id uuid DEFAULT NULL::uuid, p_reference_number text DEFAULT NULL::text, p_supplier_batch_code text DEFAULT NULL::text, p_mfg_date date DEFAULT NULL::date, p_variant_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_inventory RECORD;
  v_new_available INTEGER;
  v_new_reserved INTEGER;
  v_new_damaged INTEGER;
  v_new_expired INTEGER;
  v_new_quantity INTEGER;
  v_txn_type TEXT;
  v_movement TEXT;
  v_batch_id UUID;
  v_wh_id UUID;
  v_system_batch_code TEXT;
  v_signed_qty INTEGER;
  v_product_name TEXT;
  v_product_unit TEXT;
  v_base_unit TEXT;
  v_variant_name TEXT;
  v_variant_sku TEXT;
  v_variant_base TEXT;
  v_display_name TEXT;
BEGIN
  IF p_quantity <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Quantity must be positive');
  END IF;

  -- A variant must belong to the product it is being stocked under, otherwise
  -- stock silently lands on a row nobody will ever look at.
  IF p_variant_id IS NOT NULL THEN
    SELECT v.variant_name, v.sku, NULLIF(TRIM(v.base_unit),'')
      INTO v_variant_name, v_variant_sku, v_variant_base
    FROM public.product_variants v
    WHERE v.id = p_variant_id AND v.product_id = p_product_id;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false,
        'error', 'Variant does not belong to this product');
    END IF;
  END IF;

  v_wh_id := p_warehouse_id;
  IF v_wh_id IS NULL THEN
    SELECT id INTO v_wh_id
    FROM public.warehouses
    WHERE distributor_id = p_distributor_id AND is_default = true
    LIMIT 1;
  END IF;

  IF v_wh_id IS NULL THEN
    INSERT INTO public.warehouses (distributor_id, name, code, is_default)
    VALUES (p_distributor_id, 'Main Warehouse', 'MAIN', true)
    ON CONFLICT (distributor_id, name) DO NOTHING
    RETURNING id INTO v_wh_id;

    IF v_wh_id IS NULL THEN
      SELECT id INTO v_wh_id FROM public.warehouses
      WHERE distributor_id = p_distributor_id AND name = 'Main Warehouse'
      LIMIT 1;
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.warehouses
    WHERE id = v_wh_id AND distributor_id = p_distributor_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid warehouse for this distributor');
  END IF;

  -- Variant is part of the stock grain: a base-product row and a variant row
  -- are different stock, so NULL must not match a real variant.
  SELECT * INTO v_inventory
  FROM public.distributor_inventory
  WHERE distributor_id = p_distributor_id
    AND product_id = p_product_id
    AND warehouse_id = v_wh_id
    AND COALESCE(variant_id,'00000000-0000-0000-0000-000000000000'::uuid)
      = COALESCE(p_variant_id,'00000000-0000-0000-0000-000000000000'::uuid)
  FOR UPDATE;

  IF NOT FOUND AND p_action NOT IN ('OPENING_STOCK', 'GRN') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Product not found in inventory');
  END IF;

  v_new_quantity := COALESCE(v_inventory.quantity, 0);
  v_new_reserved := COALESCE(v_inventory.reserved_quantity, 0);
  v_new_damaged := COALESCE(v_inventory.damaged_quantity, 0);
  v_new_expired := COALESCE(v_inventory.expired_quantity, 0);

  -- The variant's own base unit wins when it has one; a variant can be sold in
  -- a different unit from its parent.
  SELECT COALESCE(
           v_variant_base,
           (SELECT u.code
              FROM public.product_uom_mapping m
              JOIN public.uom_master u ON u.id = m.uom_id
             WHERE m.product_id = p.id
               AND m.is_base
               AND COALESCE(m.is_active, true)
             LIMIT 1),
           NULLIF(TRIM(p.base_unit), ''),
           NULLIF(TRIM(p.unit), ''),
           'pcs')
    INTO v_base_unit
  FROM public.products p
  WHERE p.id = p_product_id;

  v_base_unit := COALESCE(v_base_unit, v_variant_base, 'pcs');

  SELECT COALESCE(p.name, 'Product') INTO v_display_name
  FROM public.products p WHERE p.id = p_product_id;
  v_display_name := COALESCE(v_display_name, v_inventory.product_name, 'Product');
  IF v_variant_name IS NOT NULL THEN
    v_display_name := v_display_name || ' - ' || v_variant_name;
  END IF;

  v_product_name := COALESCE(v_inventory.product_name, v_display_name);
  v_product_unit := COALESCE(v_inventory.unit, v_base_unit);

  IF p_action IN ('OPENING_STOCK', 'GRN') THEN
    IF p_batch_no IS NULL OR TRIM(p_batch_no) = '' THEN
      v_system_batch_code := public.generate_system_batch_code(v_wh_id, p_product_id, CURRENT_DATE);
      -- Two variants of one product on the same day would otherwise be handed
      -- the same printed code, which defeats the point of a batch code.
      IF p_variant_id IS NOT NULL THEN
        v_system_batch_code := v_system_batch_code || '-' ||
          UPPER(COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(v_variant_sku,''),'[^A-Za-z0-9]','','g'),''),
                         LEFT(REGEXP_REPLACE(COALESCE(v_variant_name,'V'),'[^A-Za-z0-9]','','g'), 6)));
      END IF;
    ELSE
      v_system_batch_code := TRIM(p_batch_no);
    END IF;
  ELSE
    v_system_batch_code := p_batch_no;
  END IF;

  CASE p_action
    WHEN 'OPENING_STOCK', 'GRN' THEN
      IF v_inventory.id IS NULL THEN
        INSERT INTO public.distributor_inventory (
          distributor_id, product_id, variant_id, variant_name, sku, product_name, quantity,
          reserved_quantity, damaged_quantity, expired_quantity,
          unit, batch_number, expiry_date, warehouse_id
        ) VALUES (
          p_distributor_id, p_product_id, p_variant_id, v_variant_name, v_variant_sku,
          v_display_name, p_quantity, 0, 0, 0,
          v_base_unit, v_system_batch_code, p_expiry_date, v_wh_id
        );
        v_new_quantity := p_quantity;
      ELSE
        v_new_quantity := v_new_quantity + p_quantity;
      END IF;

      INSERT INTO public.inventory_batches (
        distributor_id, product_id, variant_id, batch_no, system_batch_code, supplier_batch_code,
        mfg_date, expiry_date, quantity, available_qty, warehouse_id
      ) VALUES (
        p_distributor_id, p_product_id, p_variant_id, v_system_batch_code, v_system_batch_code,
        p_supplier_batch_code, p_mfg_date, p_expiry_date, p_quantity, p_quantity, v_wh_id
      )
      ON CONFLICT (distributor_id, product_id, variant_key, batch_no, warehouse_id)
      DO UPDATE SET
        available_qty = public.inventory_batches.available_qty + EXCLUDED.available_qty,
        quantity = public.inventory_batches.quantity + EXCLUDED.quantity,
        supplier_batch_code = COALESCE(EXCLUDED.supplier_batch_code, public.inventory_batches.supplier_batch_code),
        mfg_date = COALESCE(EXCLUDED.mfg_date, public.inventory_batches.mfg_date),
        expiry_date = COALESCE(EXCLUDED.expiry_date, public.inventory_batches.expiry_date)
      RETURNING id INTO v_batch_id;

      v_txn_type := p_action;
      v_movement := CASE WHEN p_action = 'OPENING_STOCK' THEN 'NULL -> Available' ELSE 'Inward -> Available' END;
      v_signed_qty := p_quantity;

    WHEN 'RESERVE' THEN
      IF v_new_quantity - v_new_reserved - v_new_damaged - v_new_expired < p_quantity THEN
        RETURN jsonb_build_object('success', false, 'error', 'Insufficient available stock to reserve');
      END IF;
      v_new_reserved := v_new_reserved + p_quantity;
      v_txn_type := 'RESERVE';
      v_movement := 'Available -> Reserved';
      v_signed_qty := p_quantity;

    WHEN 'RELEASE' THEN
      IF v_new_reserved < p_quantity THEN
        RETURN jsonb_build_object('success', false, 'error', 'Cannot release more than reserved quantity');
      END IF;
      v_new_reserved := v_new_reserved - p_quantity;
      v_txn_type := 'RELEASE';
      v_movement := 'Reserved -> Available';
      v_signed_qty := p_quantity;

    WHEN 'MARK_DAMAGED' THEN
      v_new_available := v_new_quantity - v_new_reserved - v_new_damaged - v_new_expired;
      IF v_new_available < p_quantity THEN
        RETURN jsonb_build_object('success', false, 'error', 'Insufficient available stock');
      END IF;
      v_new_damaged := v_new_damaged + p_quantity;
      v_txn_type := 'MARK_DAMAGED';
      v_movement := 'Available -> Damaged';
      v_signed_qty := p_quantity;

    WHEN 'MARK_EXPIRED' THEN
      v_new_available := v_new_quantity - v_new_reserved - v_new_damaged - v_new_expired;
      IF v_new_available < p_quantity THEN
        RETURN jsonb_build_object('success', false, 'error', 'Insufficient available stock');
      END IF;
      v_new_expired := v_new_expired + p_quantity;
      v_txn_type := 'MARK_EXPIRED';
      v_movement := 'Available -> Expired';
      v_signed_qty := p_quantity;

    ELSE
      RETURN jsonb_build_object('success', false, 'error', 'Unknown action: ' || p_action);
  END CASE;

  IF v_inventory.id IS NOT NULL THEN
    UPDATE public.distributor_inventory
    SET quantity = v_new_quantity,
        reserved_quantity = v_new_reserved,
        damaged_quantity = v_new_damaged,
        expired_quantity = v_new_expired,
        updated_at = now()
    WHERE id = v_inventory.id;
  END IF;

  INSERT INTO public.distributor_inventory_transactions (
    distributor_id, product_id, variant_id, product_name, transaction_type, balance_qty,
    running_balance, unit, notes, created_by, batch_number,
    reference_type, reference_id, reference_number, warehouse_id, expiry_date
  ) VALUES (
    p_distributor_id, p_product_id, p_variant_id, v_product_name, v_txn_type, v_signed_qty,
    v_new_quantity, v_product_unit, p_notes, p_created_by, v_system_batch_code,
    NULL, p_reference_id, p_reference_number, v_wh_id, p_expiry_date
  );

  RETURN jsonb_build_object(
    'success', true,
    'action', p_action,
    'quantity', p_quantity,
    'warehouse_id', v_wh_id,
    'variant_id', p_variant_id,
    'system_batch_code', v_system_batch_code,
    'new_total', v_new_quantity,
    'new_available', v_new_quantity - v_new_reserved - v_new_damaged - v_new_expired,
    'new_reserved', v_new_reserved,
    'new_damaged', v_new_damaged,
    'new_expired', v_new_expired
  );
END;
$function$;
-- An older version with other parameters would be ambiguous next to the new one.
DROP FUNCTION IF EXISTS public.check_opening_stock_exists(uuid, uuid, uuid);
CREATE OR REPLACE FUNCTION public.check_opening_stock_exists(p_distributor_id uuid, p_product_id uuid, p_warehouse_id uuid, p_variant_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.distributor_inventory_transactions t
    WHERE t.distributor_id = p_distributor_id
      AND t.product_id     = p_product_id
      AND t.transaction_type = 'OPENING_STOCK'
      AND (p_warehouse_id IS NULL OR t.warehouse_id = p_warehouse_id)
      AND COALESCE(t.variant_id,'00000000-0000-0000-0000-000000000000'::uuid)
        = COALESCE(p_variant_id,'00000000-0000-0000-0000-000000000000'::uuid)
  );
$function$;
CREATE OR REPLACE FUNCTION public.retailer_sync_parent_from_distributor()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  d_name text;
  d_code text;
begin
  -- No distributor named: leave the legacy text untouched. This is what keeps
  -- the migration non-destructive for the rows that are not mapped yet.
  if new.distributor_id is null then
    return new;
  end if;

  select d.name, dt.code
    into d_name, d_code
  from public.distributors d
  left join public.distributor_types dt on dt.id = d.type_id
  where d.id = new.distributor_id;

  -- FK guarantees the row exists; belt and braces for a deferred constraint.
  if d_name is null then
    return new;
  end if;

  new.parent_name := d_name;
  new.parent_type := case
    when d_code = 'OEM'            then 'Company'
    when d_code in ('SS','USS')    then 'Super Stockist'
    else                                'Distributor'
  end;

  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.retailer_distributor_link_report()
 RETURNS TABLE(parent_name text, parent_type text, retailers bigint, already_linked bigint, match_kind text, suggested_distributor_id uuid, suggested_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with grouped as (
    select nullif(trim(r.parent_name),'') as pn,
           r.parent_type                  as pt,
           count(*)                       as n,
           count(r.distributor_id)        as linked
    from public.retailers r
    group by 1,2
  ),
  matched as (
    select g.*,
      (select d.id from public.distributors d
        where upper(trim(d.name)) = upper(g.pn) limit 1)            as exact_id,
      (select count(*) from public.distributors d
        where upper(trim(d.name)) like upper(g.pn) || ',%')          as prefix_n,
      (select d.id from public.distributors d
        where upper(trim(d.name)) like upper(g.pn) || ',%' limit 1)  as prefix_id
    from grouped g
  )
  select m.pn, m.pt, m.n, m.linked,
    case
      when m.pn is null                  then 'no_text'
      when m.exact_id is not null         then 'exact'
      when m.prefix_n = 1                 then 'prefix'      -- "Ram Company" -> "Ram Company, Mandsaur"
      when m.prefix_n > 1                 then 'ambiguous'
      else                                     'unmatched'
    end,
    case when m.exact_id is not null then m.exact_id
         when m.prefix_n = 1          then m.prefix_id
         else null end,
    (select d.name from public.distributors d
      where d.id = coalesce(m.exact_id, case when m.prefix_n = 1 then m.prefix_id end))
  from matched m
  order by m.n desc;
$function$;
REVOKE ALL ON FUNCTION public.retailer_distributor_link_report() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.retailer_distributor_link_report() TO authenticated;
CREATE OR REPLACE FUNCTION public.export_price_book_template(p_price_book_id uuid)
 RETURNS TABLE(product_sku text, product_name text, variant_sku text, variant_name text, uom_code text, min_quantity numeric, list_price numeric, discount_percent numeric, final_price numeric, mrp numeric, ptr numeric, pts numeric, ref_gst_percent numeric, ref_current_rate numeric, ref_net_weight_g numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with priced as (
    select e.product_id, e.variant_id
    from public.price_book_entries e
    where e.price_book_id = p_price_book_id and coalesce(e.is_active, true)
  ),
  catalogue as (
    select p.id as product_id, null::uuid as variant_id,
           p.sku::text as psku, p.name::text as pname,
           null::text as vsku, null::text as vname,
           coalesce(p.gst_percentage, 0)::numeric as gstp,
           p.rate::numeric as cur_rate,
           p.net_weight_g::numeric as nwg,
           p.mrp::numeric as cat_mrp,
           coalesce(p.is_active, true) as live,
           p.name::text as sort_name, 0 as sort_kind
    from public.products p
    where coalesce(p.is_active, true)
       or exists (select 1 from priced x where x.product_id = p.id and x.variant_id is null)
    union all
    select v.product_id, v.id,
           p.sku::text, p.name::text,
           v.sku::text, v.variant_name::text,
           coalesce(v.gst_percentage, p.gst_percentage, 0)::numeric,
           v.price::numeric,
           v.net_weight_g::numeric,
           v.mrp::numeric,
           coalesce(v.is_active, true) and coalesce(p.is_active, true),
           p.name::text, 1
    from public.product_variants v
    join public.products p on p.id = v.product_id
    where (coalesce(v.is_active, true) and coalesce(p.is_active, true))
       or exists (select 1 from priced x where x.variant_id = v.id)
  )
  select c.psku,
         case when c.live then c.pname else '[INACTIVE] '||c.pname end,
         c.vsku, c.vname,
         u.code::text,
         coalesce(e.min_quantity, 1)::numeric,
         e.list_price, coalesce(e.discount_percent, 0)::numeric, e.final_price,
         coalesce(e.mrp, c.cat_mrp), e.ptr, e.pts,
         c.gstp, c.cur_rate, c.nwg
  from catalogue c
  left join public.price_book_entries e
         on e.price_book_id = p_price_book_id
        and e.product_id = c.product_id
        and coalesce(e.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
            = coalesce(c.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
        and coalesce(e.is_active, true)
  left join public.uom_master u on u.id = e.uom_id
  order by c.live desc, c.sort_name, c.sort_kind, c.vname nulls first;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_price_margin_view(p_distributor_id uuid)
 RETURNS TABLE(product_id uuid, variant_id uuid, product_name text, variant_name text, uom_code text, min_quantity numeric, buying_price numeric, gst_percent numeric, landed_incl_tax numeric, selling_price numeric, stockist_price numeric, mrp numeric, margin_value numeric, margin_percent numeric, price_book_name text, currency text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with resolved as (
    select * from public.resolve_prices_for_distributor(p_distributor_id)
  )
  select
    r.product_id, r.variant_id,
    p.name::text,
    v.variant_name::text,
    r.uom_code,
    r.min_quantity,
    r.price as buying_price,
    coalesce(v.gst_percentage, p.gst_percentage, 0)::numeric as gst_percent,
    round(r.price * (1 + coalesce(v.gst_percentage, p.gst_percentage, 0) / 100.0), 2) as landed_incl_tax,
    e.ptr as selling_price,
    e.pts as stockist_price,
    coalesce(e.mrp, v.mrp, p.mrp) as mrp,
    case when e.ptr is null then null else round(e.ptr - r.price, 2) end as margin_value,
    -- on cost, matching the printed price list; guarded so a zero buying
    -- price reads as "no margin yet" rather than a division error
    case when e.ptr is null or r.price is null or r.price = 0 then null
         else round((e.ptr - r.price) / r.price * 100.0, 2) end as margin_percent,
    r.price_book_name,
    r.currency
  from resolved r
  join public.products p on p.id = r.product_id
  left join public.product_variants v on v.id = r.variant_id
  left join public.price_book_entries e
         on e.price_book_id = r.price_book_id
        and e.product_id = r.product_id
        and coalesce(e.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
            = coalesce(r.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
        and coalesce(e.min_quantity, 1) = coalesce(r.min_quantity, 1)
        and coalesce(e.is_active, true)
  order by p.name, v.variant_name nulls first, r.min_quantity;
$function$;
CREATE OR REPLACE FUNCTION public.generate_transfer_number()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_seq bigint;
begin
  v_seq := nextval('public.stock_transfer_number_seq');
  -- Never lpad() a value that may exceed the pad width: lpad TRUNCATES,
  -- which has already produced duplicate document numbers in this system.
  return 'IND-' || to_char((now() at time zone 'Asia/Kolkata'), 'YYYY') || '-' ||
         case when v_seq < 10000 then lpad(v_seq::text, 4, '0') else v_seq::text end;
end;
$function$;
CREATE OR REPLACE FUNCTION public.touch_stock_transfer_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin new.updated_at := now(); return new; end;
$function$;
CREATE OR REPLACE FUNCTION public._st_apply_stock(p_distributor_id uuid, p_warehouse_id uuid, p_product_id uuid, p_variant_id uuid, p_product_name text, p_variant_name text, p_sku text, p_unit text, p_delta integer, p_txn_type text, p_reference_id uuid, p_reference_number text, p_batch_number text, p_expiry_date date, p_notes text, p_created_by uuid, p_idempotency_key text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_key uuid := coalesce(p_variant_id, '00000000-0000-0000-0000-000000000000'::uuid);
  v_new integer;
begin
  if p_delta = 0 then
    return null;
  end if;

  insert into public.distributor_inventory (
    distributor_id, warehouse_id, product_id, variant_id,
    product_name, variant_name, sku, unit, quantity
  )
  values (
    p_distributor_id, p_warehouse_id, p_product_id, p_variant_id,
    p_product_name, p_variant_name, p_sku, coalesce(p_unit,'g'), 0
  )
  on conflict (distributor_id, product_id, variant_key, warehouse_id) do nothing;

  update public.distributor_inventory
     set quantity = quantity + p_delta,
         last_received_date = case when p_delta > 0 then current_date else last_received_date end,
         last_issued_date   = case when p_delta < 0 then current_date else last_issued_date end,
         updated_at = now()
   where distributor_id = p_distributor_id
     and warehouse_id   = p_warehouse_id
     and product_id     = p_product_id
     and variant_key    = v_key
  returning quantity into v_new;

  if v_new is null then
    raise exception 'Stock row not found for product % in this warehouse', p_product_name
      using errcode = 'P0002';
  end if;

  if v_new < 0 then
    raise exception 'Not enough stock: % would go to % in this warehouse', p_product_name, v_new
      using errcode = 'P0001';
  end if;

  insert into public.distributor_inventory_transactions (
    distributor_id, warehouse_id, product_id, variant_id, product_name,
    transaction_type, balance_qty, running_balance,
    reference_type, reference_id, reference_number,
    batch_number, expiry_date, unit, notes, created_by, idempotency_key
  ) values (
    p_distributor_id, p_warehouse_id, p_product_id, p_variant_id, p_product_name,
    p_txn_type, p_delta, v_new,
    'stock_transfer', p_reference_id, p_reference_number,
    p_batch_number, p_expiry_date, coalesce(p_unit,'g'), p_notes, p_created_by, p_idempotency_key
  );

  return v_new;
end;
$function$;
CREATE OR REPLACE FUNCTION public._st_assert_member(p_distributor_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (
    exists (select 1 from public.distributor_users du
            where du.auth_user_id = auth.uid()
              and du.distributor_id = p_distributor_id
              and du.is_active = true)
    or has_role(auth.uid(), 'admin'::app_role)
    or is_system_admin(auth.uid())
  ) then
    raise exception 'You do not have access to this distributor''s stock'
      using errcode = '42501';
  end if;
end;
$function$;
CREATE OR REPLACE FUNCTION public._st_log(p_transfer_id uuid, p_from text, p_to text, p_notes text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  insert into public.stock_transfer_status_history (transfer_id, from_status, to_status, changed_by, notes)
  values (p_transfer_id, p_from, p_to, auth.uid(), p_notes);
end;
$function$;
CREATE OR REPLACE FUNCTION public.create_stock_transfer(p_distributor_id uuid, p_source_warehouse_id uuid, p_dest_warehouse_id uuid, p_items jsonb, p_required_by date DEFAULT NULL::date, p_priority text DEFAULT 'normal'::text, p_notes text DEFAULT NULL::text, p_direct boolean DEFAULT false, p_submit boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cfg      public.operations_config%rowtype;
  v_id       uuid;
  v_number   text;
  v_item     jsonb;
  v_n        integer := 0;
  v_total    numeric := 0;
  v_status   text;
  v_qty      integer;
begin
  perform public._st_assert_member(p_distributor_id);
  select * into v_cfg from public.operations_config where id = 1;

  if not coalesce(v_cfg.transfer_enabled, false) then
    raise exception 'Stock transfers are turned off for this company' using errcode='P0001';
  end if;
  if p_source_warehouse_id = p_dest_warehouse_id then
    raise exception 'Source and destination warehouse must be different' using errcode='P0001';
  end if;
  if not exists (select 1 from public.warehouses
                 where id = p_source_warehouse_id and distributor_id = p_distributor_id) then
    raise exception 'Source warehouse does not belong to this distributor' using errcode='P0001';
  end if;
  if not exists (select 1 from public.warehouses
                 where id = p_dest_warehouse_id and distributor_id = p_distributor_id) then
    raise exception 'Destination warehouse does not belong to this distributor' using errcode='P0001';
  end if;
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'An indent needs at least one product' using errcode='P0001';
  end if;
  if p_direct and not coalesce(v_cfg.transfer_allow_direct, false) then
    raise exception 'Direct transfers without an indent are not allowed' using errcode='P0001';
  end if;

  -- A direct push skips approval; otherwise config decides.
  v_status := case
    when not p_submit then 'draft'
    when p_direct then 'approved'
    when coalesce(v_cfg.transfer_approval_required, true) then 'pending_approval'
    else 'approved'
  end;

  v_number := public.generate_transfer_number();

  insert into public.stock_transfers (
    distributor_id, transfer_number, source_warehouse_id, dest_warehouse_id,
    status, is_direct, priority, required_by, notes, raised_by,
    approved_by, approved_at
  ) values (
    p_distributor_id, v_number, p_source_warehouse_id, p_dest_warehouse_id,
    v_status, p_direct, coalesce(p_priority,'normal'), p_required_by, p_notes, auth.uid(),
    case when v_status = 'approved' then auth.uid() end,
    case when v_status = 'approved' then now() end
  ) returning id into v_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_n := v_n + 1;
    v_qty := coalesce((v_item->>'requested_qty')::integer, 0);
    if v_qty <= 0 then
      raise exception 'Line %: quantity must be more than zero', v_n using errcode='P0001';
    end if;
    v_total := v_total + v_qty;

    insert into public.stock_transfer_items (
      transfer_id, line_no, product_id, variant_id, product_name, variant_name,
      sku, unit, requested_qty, approved_qty, batch_number, expiry_date, notes
    ) values (
      v_id, v_n,
      nullif(v_item->>'product_id','')::uuid,
      nullif(v_item->>'variant_id','')::uuid,
      coalesce(v_item->>'product_name','(unnamed)'),
      nullif(v_item->>'variant_name',''),
      nullif(v_item->>'sku',''),
      coalesce(nullif(v_item->>'unit',''),'g'),
      v_qty,
      case when v_status = 'approved' then v_qty end,
      nullif(v_item->>'batch_number',''),
      nullif(v_item->>'expiry_date','')::date,
      nullif(v_item->>'notes','')
    );
  end loop;

  if coalesce(v_cfg.transfer_max_qty_base,0) > 0 and v_total > v_cfg.transfer_max_qty_base then
    raise exception 'This transfer totals % base units, over the limit of %',
      v_total, v_cfg.transfer_max_qty_base using errcode='P0001';
  end if;

  perform public._st_log(v_id, null, v_status,
    case when p_direct then 'Direct transfer raised by the sending warehouse'
         else 'Indent raised' end);

  return jsonb_build_object(
    'success', true, 'transfer_id', v_id, 'transfer_number', v_number,
    'status', v_status, 'lines', v_n, 'total_base_units', v_total
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.approve_stock_transfer(p_transfer_id uuid, p_approved_items jsonb DEFAULT NULL::jsonb, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_t   public.stock_transfers%rowtype;
  v_cfg public.operations_config%rowtype;
  v_row jsonb;
begin
  select * into v_t from public.stock_transfers where id = p_transfer_id for update;
  if not found then raise exception 'Transfer not found' using errcode='P0002'; end if;
  perform public._st_assert_member(v_t.distributor_id);
  select * into v_cfg from public.operations_config where id = 1;

  if v_t.status <> 'pending_approval' then
    raise exception 'Only an indent awaiting approval can be approved (this one is %)', v_t.status
      using errcode='P0001';
  end if;
  if coalesce(v_cfg.transfer_separation_of_duties,false) and v_t.raised_by = auth.uid() then
    raise exception 'You raised this indent, so someone else must approve it' using errcode='P0001';
  end if;

  if p_approved_items is not null then
    for v_row in select * from jsonb_array_elements(p_approved_items) loop
      update public.stock_transfer_items
         set approved_qty = greatest(coalesce((v_row->>'approved_qty')::integer,0), 0)
       where id = (v_row->>'item_id')::uuid
         and transfer_id = p_transfer_id;
    end loop;
  end if;

  -- Anything not explicitly cut is approved as requested.
  update public.stock_transfer_items
     set approved_qty = requested_qty
   where transfer_id = p_transfer_id and approved_qty is null;

  if not exists (select 1 from public.stock_transfer_items
                 where transfer_id = p_transfer_id and coalesce(approved_qty,0) > 0) then
    raise exception 'Every line was approved at zero -- reject the indent instead' using errcode='P0001';
  end if;

  update public.stock_transfers
     set status='approved', approved_by=auth.uid(), approved_at=now(), approval_notes=p_notes
   where id = p_transfer_id;

  perform public._st_log(p_transfer_id, 'pending_approval', 'approved', p_notes);
  return jsonb_build_object('success', true, 'transfer_id', p_transfer_id, 'status','approved');
end;
$function$;
CREATE OR REPLACE FUNCTION public.reject_stock_transfer(p_transfer_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_t public.stock_transfers%rowtype;
begin
  select * into v_t from public.stock_transfers where id = p_transfer_id for update;
  if not found then raise exception 'Transfer not found' using errcode='P0002'; end if;
  perform public._st_assert_member(v_t.distributor_id);
  if v_t.status not in ('draft','pending_approval') then
    raise exception 'A % transfer can no longer be rejected', v_t.status using errcode='P0001';
  end if;
  if coalesce(trim(p_reason),'') = '' then
    raise exception 'Give a reason for the rejection' using errcode='P0001';
  end if;

  update public.stock_transfers
     set status='rejected', rejected_by=auth.uid(), rejected_at=now(), rejection_reason=p_reason
   where id = p_transfer_id;
  perform public._st_log(p_transfer_id, v_t.status, 'rejected', p_reason);
  return jsonb_build_object('success', true, 'status','rejected');
end;
$function$;
CREATE OR REPLACE FUNCTION public.cancel_stock_transfer(p_transfer_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_t public.stock_transfers%rowtype;
begin
  select * into v_t from public.stock_transfers where id = p_transfer_id for update;
  if not found then raise exception 'Transfer not found' using errcode='P0002'; end if;
  perform public._st_assert_member(v_t.distributor_id);
  if v_t.status not in ('draft','pending_approval','approved') then
    raise exception 'Stock has already left the warehouse -- a % transfer cannot be cancelled. Record the receipt and any shortage instead.', v_t.status
      using errcode='P0001';
  end if;
  if coalesce(trim(p_reason),'') = '' then
    raise exception 'Give a reason for the cancellation' using errcode='P0001';
  end if;

  update public.stock_transfers
     set status='cancelled', cancelled_by=auth.uid(), cancelled_at=now(), cancellation_reason=p_reason
   where id = p_transfer_id;
  perform public._st_log(p_transfer_id, v_t.status, 'cancelled', p_reason);
  return jsonb_build_object('success', true, 'status','cancelled');
end;
$function$;
CREATE OR REPLACE FUNCTION public.dispatch_stock_transfer(p_transfer_id uuid, p_items jsonb DEFAULT NULL::jsonb, p_dispatch_reference text DEFAULT NULL::text, p_vehicle_number text DEFAULT NULL::text, p_transporter_name text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_t     public.stock_transfers%rowtype;
  v_cfg   public.operations_config%rowtype;
  v_row   jsonb;
  v_it    record;
  v_avail integer;
  v_total integer := 0;
  v_lines integer := 0;
begin
  select * into v_t from public.stock_transfers where id = p_transfer_id for update;
  if not found then raise exception 'Transfer not found' using errcode='P0002'; end if;
  perform public._st_assert_member(v_t.distributor_id);
  select * into v_cfg from public.operations_config where id = 1;

  if v_t.status <> 'approved' then
    raise exception 'Only an approved transfer can be dispatched (this one is %)', v_t.status
      using errcode='P0001';
  end if;
  if coalesce(v_cfg.transfer_require_dispatch_reference,true)
     and coalesce(trim(p_dispatch_reference),'') = '' then
    raise exception 'A dispatch reference is required' using errcode='P0001';
  end if;
  if coalesce(v_cfg.transfer_require_vehicle,false)
     and coalesce(trim(p_vehicle_number),'') = '' then
    raise exception 'A vehicle number is required' using errcode='P0001';
  end if;

  -- Picked quantity per line; default to what was approved.
  if p_items is not null then
    for v_row in select * from jsonb_array_elements(p_items) loop
      update public.stock_transfer_items
         set dispatched_qty = greatest(coalesce((v_row->>'dispatched_qty')::integer,0),0),
             batch_number   = coalesce(nullif(v_row->>'batch_number',''), batch_number),
             expiry_date    = coalesce(nullif(v_row->>'expiry_date','')::date, expiry_date)
       where id = (v_row->>'item_id')::uuid
         and transfer_id = p_transfer_id;
    end loop;
  end if;

  update public.stock_transfer_items
     set dispatched_qty = coalesce(approved_qty, requested_qty)
   where transfer_id = p_transfer_id and dispatched_qty = 0;

  -- A line may never be picked above what was approved.
  for v_it in
    select * from public.stock_transfer_items
    where transfer_id = p_transfer_id and dispatched_qty > 0
  loop
    if v_it.dispatched_qty > coalesce(v_it.approved_qty, v_it.requested_qty) then
      raise exception '%: picked % but only % was approved',
        v_it.product_name, v_it.dispatched_qty, coalesce(v_it.approved_qty, v_it.requested_qty)
        using errcode='P0001';
    end if;

    -- Unreserved stock only.
    select (di.quantity - coalesce(di.reserved_quantity,0)) into v_avail
      from public.distributor_inventory di
     where di.distributor_id = v_t.distributor_id
       and di.warehouse_id   = v_t.source_warehouse_id
       and di.product_id     = v_it.product_id
       and di.variant_key    = coalesce(v_it.variant_id,'00000000-0000-0000-0000-000000000000'::uuid);

    if v_avail is null then
      raise exception '% is not stocked in the sending warehouse', v_it.product_name
        using errcode='P0001';
    end if;
    if v_it.dispatched_qty > v_avail then
      raise exception '%: only % available to send (unreserved), tried to send %',
        v_it.product_name, v_avail, v_it.dispatched_qty using errcode='P0001';
    end if;

    perform public._st_apply_stock(
      v_t.distributor_id, v_t.source_warehouse_id, v_it.product_id, v_it.variant_id,
      v_it.product_name, v_it.variant_name, v_it.sku, v_it.unit,
      -v_it.dispatched_qty, 'TRANSFER_OUT',
      v_t.id, v_t.transfer_number, v_it.batch_number, v_it.expiry_date,
      'Transfer out on ' || v_t.transfer_number, auth.uid(),
      'st-out-' || v_it.id::text
    );

    v_total := v_total + v_it.dispatched_qty;
    v_lines := v_lines + 1;
  end loop;

  if v_lines = 0 then
    raise exception 'Nothing was picked for dispatch' using errcode='P0001';
  end if;

  update public.stock_transfers
     set status='dispatched', dispatched_by=auth.uid(), dispatched_at=now(),
         dispatch_reference=p_dispatch_reference, vehicle_number=p_vehicle_number,
         transporter_name=p_transporter_name
   where id = p_transfer_id;

  perform public._st_log(p_transfer_id, 'approved', 'dispatched',
    coalesce(p_notes,'') || case when p_vehicle_number is not null
      then ' Vehicle ' || p_vehicle_number else '' end);

  return jsonb_build_object('success',true,'status','dispatched',
    'lines',v_lines,'dispatched_base_units',v_total,'in_transit',v_total);
end;
$function$;
CREATE OR REPLACE FUNCTION public.receive_stock_transfer(p_transfer_id uuid, p_items jsonb, p_notes text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_t         public.stock_transfers%rowtype;
  v_row       jsonb;
  v_it        public.stock_transfer_items%rowtype;
  v_receipt   uuid;
  v_grn       text;
  v_recd      integer;
  v_dmg       integer;
  v_short     integer;
  v_open      integer;
  v_sum_recd  integer := 0;
  v_sum_dmg   integer := 0;
  v_sum_short integer := 0;
  v_still     integer;
  v_status    text;
  v_existing  record;
begin
  select * into v_t from public.stock_transfers where id = p_transfer_id for update;
  if not found then raise exception 'Transfer not found' using errcode='P0002'; end if;
  perform public._st_assert_member(v_t.distributor_id);

  -- Replay protection first, so a retry returns the original receipt rather
  -- than tripping over the status the first call already set.
  if p_idempotency_key is not null then
    select id, grn_number into v_existing
      from public.stock_transfer_receipts
     where idempotency_key = p_idempotency_key;
    if v_existing.id is not null then
      return jsonb_build_object('success', true, 'already_applied', true,
        'receipt_id', v_existing.id, 'grn_number', v_existing.grn_number,
        'status', v_t.status);
    end if;
  end if;

  if v_t.status not in ('dispatched','partially_received') then
    raise exception 'Only stock in transit can be received (this transfer is %)', v_t.status
      using errcode='P0001';
  end if;
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'Record what was received' using errcode='P0001';
  end if;

  v_grn := public.generate_grn_number();
  insert into public.stock_transfer_receipts (transfer_id, grn_number, received_by, notes, idempotency_key)
  values (p_transfer_id, v_grn, auth.uid(), p_notes, p_idempotency_key)
  returning id into v_receipt;

  for v_row in select * from jsonb_array_elements(p_items) loop
    select * into v_it from public.stock_transfer_items
     where id = (v_row->>'item_id')::uuid and transfer_id = p_transfer_id
     for update;
    if not found then
      raise exception 'Line does not belong to this transfer' using errcode='P0002';
    end if;

    v_recd  := greatest(coalesce((v_row->>'received_qty')::integer,0),0);
    v_dmg   := greatest(coalesce((v_row->>'damaged_qty')::integer,0),0);
    v_short := greatest(coalesce((v_row->>'shortage_qty')::integer,0),0);
    if v_recd + v_dmg + v_short = 0 then continue; end if;

    v_open := v_it.dispatched_qty - v_it.received_qty - v_it.damaged_qty - v_it.shortage_qty;
    if v_recd + v_dmg + v_short > v_open then
      raise exception '%: only % still in transit, but % was recorded',
        v_it.product_name, v_open, v_recd + v_dmg + v_short using errcode='P0001';
    end if;

    insert into public.stock_transfer_receipt_items (
      receipt_id, transfer_item_id, received_qty, damaged_qty, shortage_qty,
      batch_number, expiry_date, notes
    ) values (
      v_receipt, v_it.id, v_recd, v_dmg, v_short,
      coalesce(nullif(v_row->>'batch_number',''), v_it.batch_number),
      coalesce(nullif(v_row->>'expiry_date','')::date, v_it.expiry_date),
      nullif(v_row->>'notes','')
    );

    if v_recd + v_dmg > 0 then
      perform public._st_apply_stock(
        v_t.distributor_id, v_t.dest_warehouse_id, v_it.product_id, v_it.variant_id,
        v_it.product_name, v_it.variant_name, v_it.sku, v_it.unit,
        v_recd + v_dmg, 'TRANSFER_IN',
        v_t.id, v_t.transfer_number,
        coalesce(nullif(v_row->>'batch_number',''), v_it.batch_number),
        coalesce(nullif(v_row->>'expiry_date','')::date, v_it.expiry_date),
        'Transfer in on ' || v_t.transfer_number || ' (GRN ' || v_grn || ')', auth.uid(),
        'st-in-' || v_receipt::text || '-' || v_it.id::text
      );
    end if;

    if v_dmg > 0 then
      perform public._st_apply_stock(
        v_t.distributor_id, v_t.dest_warehouse_id, v_it.product_id, v_it.variant_id,
        v_it.product_name, v_it.variant_name, v_it.sku, v_it.unit,
        -v_dmg, 'MARK_DAMAGED',
        v_t.id, v_t.transfer_number,
        coalesce(nullif(v_row->>'batch_number',''), v_it.batch_number),
        coalesce(nullif(v_row->>'expiry_date','')::date, v_it.expiry_date),
        'Damaged in transit on ' || v_t.transfer_number, auth.uid(),
        'st-dmg-' || v_receipt::text || '-' || v_it.id::text
      );
      update public.distributor_inventory
         set damaged_quantity = damaged_quantity + v_dmg, updated_at = now()
       where distributor_id = v_t.distributor_id
         and warehouse_id   = v_t.dest_warehouse_id
         and product_id     = v_it.product_id
         and variant_key    = coalesce(v_it.variant_id,'00000000-0000-0000-0000-000000000000'::uuid);
    end if;

    update public.stock_transfer_items
       set received_qty = received_qty + v_recd,
           damaged_qty  = damaged_qty  + v_dmg,
           shortage_qty = shortage_qty + v_short
     where id = v_it.id;

    v_sum_recd  := v_sum_recd  + v_recd;
    v_sum_dmg   := v_sum_dmg   + v_dmg;
    v_sum_short := v_sum_short + v_short;
  end loop;

  select coalesce(sum(dispatched_qty - received_qty - damaged_qty - shortage_qty),0)
    into v_still
    from public.stock_transfer_items where transfer_id = p_transfer_id;

  v_status := case when v_still = 0 then 'received' else 'partially_received' end;

  update public.stock_transfers
     set status = v_status, received_by = auth.uid(), received_at = now(),
         receipt_notes = p_notes
   where id = p_transfer_id;

  perform public._st_log(p_transfer_id, v_t.status, v_status, 'GRN ' || v_grn ||
    case when v_sum_short > 0 then ' -- shortage ' || v_sum_short else '' end ||
    case when v_sum_dmg   > 0 then ' -- damaged '  || v_sum_dmg   else '' end);

  return jsonb_build_object(
    'success', true, 'status', v_status, 'receipt_id', v_receipt, 'grn_number', v_grn,
    'received', v_sum_recd, 'damaged', v_sum_dmg, 'shortage', v_sum_short,
    'still_in_transit', v_still
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.close_stock_transfer(p_transfer_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_t     public.stock_transfers%rowtype;
  v_short integer;
begin
  select * into v_t from public.stock_transfers where id = p_transfer_id for update;
  if not found then raise exception 'Transfer not found' using errcode='P0002'; end if;
  perform public._st_assert_member(v_t.distributor_id);
  if v_t.status not in ('dispatched','partially_received','received') then
    raise exception 'A % transfer cannot be closed', v_t.status using errcode='P0001';
  end if;

  update public.stock_transfer_items
     set shortage_qty = shortage_qty + (dispatched_qty - received_qty - damaged_qty - shortage_qty)
   where transfer_id = p_transfer_id
     and dispatched_qty - received_qty - damaged_qty - shortage_qty > 0;

  select coalesce(sum(shortage_qty),0) into v_short
    from public.stock_transfer_items where transfer_id = p_transfer_id;

  update public.stock_transfers
     set status='closed', closed_by=auth.uid(), closed_at=now()
   where id = p_transfer_id;

  perform public._st_log(p_transfer_id, v_t.status, 'closed',
    coalesce(p_reason,'Closed') || ' -- total shortage ' || v_short);
  return jsonb_build_object('success',true,'status','closed','total_shortage',v_short);
end;
$function$;
CREATE OR REPLACE FUNCTION public._st_is_weight(p_unit text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select lower(coalesce(p_unit,'')) in ('g','gram','grams','gm','gms');
$function$;
CREATE OR REPLACE FUNCTION public.stock_transfer_register(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_source_wh uuid DEFAULT NULL::uuid, p_dest_wh uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text, p_product_id uuid DEFAULT NULL::uuid, p_batch text DEFAULT NULL::text, p_number text DEFAULT NULL::text)
 RETURNS TABLE(transfer_id uuid, transfer_number text, status text, is_direct boolean, priority text, source_warehouse text, dest_warehouse text, source_warehouse_id uuid, dest_warehouse_id uuid, raised_at timestamp with time zone, required_by date, dispatched_at timestamp with time zone, received_at timestamp with time zone, raised_by_name text, approved_by_name text, dispatched_by_name text, received_by_name text, dispatch_reference text, vehicle_number text, transporter_name text, lines integer, requested_kg numeric, dispatched_kg numeric, received_kg numeric, damaged_kg numeric, shortage_kg numeric, in_transit_kg numeric, dispatched_units numeric, received_units numeric, shortage_units numeric, in_transit_units numeric, has_discrepancy boolean, transit_days integer)
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  with agg as (
    select i.transfer_id,
           count(*)::integer as lines,
           sum(i.requested_qty)  filter (where public._st_is_weight(i.unit))/1000.0 as requested_kg,
           sum(i.dispatched_qty) filter (where public._st_is_weight(i.unit))/1000.0 as dispatched_kg,
           sum(i.received_qty)   filter (where public._st_is_weight(i.unit))/1000.0 as received_kg,
           sum(i.damaged_qty)    filter (where public._st_is_weight(i.unit))/1000.0 as damaged_kg,
           sum(i.shortage_qty)   filter (where public._st_is_weight(i.unit))/1000.0 as shortage_kg,
           sum(i.dispatched_qty - i.received_qty - i.damaged_qty - i.shortage_qty)
             filter (where public._st_is_weight(i.unit))/1000.0 as in_transit_kg,
           sum(i.dispatched_qty) filter (where not public._st_is_weight(i.unit)) as dispatched_units,
           sum(i.received_qty)   filter (where not public._st_is_weight(i.unit)) as received_units,
           sum(i.shortage_qty)   filter (where not public._st_is_weight(i.unit)) as shortage_units,
           sum(i.dispatched_qty - i.received_qty - i.damaged_qty - i.shortage_qty)
             filter (where not public._st_is_weight(i.unit)) as in_transit_units,
           bool_or(i.shortage_qty > 0 or i.damaged_qty > 0) as has_discrepancy
      from public.stock_transfer_items i
     where (p_product_id is null or i.product_id = p_product_id)
       and (p_batch is null or i.batch_number ilike '%'||p_batch||'%')
     group by i.transfer_id
  )
  select t.id, t.transfer_number, t.status, t.is_direct, t.priority,
         sw.name, dw.name, t.source_warehouse_id, t.dest_warehouse_id,
         t.raised_at, t.required_by, t.dispatched_at, t.received_at,
         pr.full_name, pa.full_name, pd.full_name, prc.full_name,
         t.dispatch_reference, t.vehicle_number, t.transporter_name,
         a.lines,
         coalesce(a.requested_kg,0), coalesce(a.dispatched_kg,0), coalesce(a.received_kg,0),
         coalesce(a.damaged_kg,0), coalesce(a.shortage_kg,0), coalesce(a.in_transit_kg,0),
         coalesce(a.dispatched_units,0), coalesce(a.received_units,0),
         coalesce(a.shortage_units,0), coalesce(a.in_transit_units,0),
         coalesce(a.has_discrepancy,false),
         case when t.dispatched_at is not null
              then extract(day from (coalesce(t.received_at, now()) - t.dispatched_at))::integer
         end
    from public.stock_transfers t
    join agg a            on a.transfer_id = t.id
    join public.warehouses sw on sw.id = t.source_warehouse_id
    join public.warehouses dw on dw.id = t.dest_warehouse_id
    left join public.profiles pr  on pr.id = t.raised_by
    left join public.profiles pa  on pa.id = t.approved_by
    left join public.profiles pd  on pd.id = t.dispatched_by
    left join public.profiles prc on prc.id = t.received_by
   where t.distributor_id = p_distributor_id
     and (p_from is null or (t.raised_at at time zone 'Asia/Kolkata')::date >= p_from)
     and (p_to   is null or (t.raised_at at time zone 'Asia/Kolkata')::date <= p_to)
     and (p_source_wh is null or t.source_warehouse_id = p_source_wh)
     and (p_dest_wh   is null or t.dest_warehouse_id   = p_dest_wh)
     and (p_status    is null or t.status = p_status)
     and (p_number    is null or t.transfer_number ilike '%'||p_number||'%')
   order by t.raised_at desc;
$function$;
CREATE OR REPLACE FUNCTION public.stock_transfer_register_summary(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(transfers integer, transferred_kg numeric, in_transit_kg numeric, received_kg numeric, shortage_kg numeric, damaged_kg numeric, open_transfers integer, discrepancies integer)
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  select count(*)::integer,
         coalesce(sum(r.dispatched_kg),0),
         coalesce(sum(r.in_transit_kg),0),
         coalesce(sum(r.received_kg),0),
         coalesce(sum(r.shortage_kg),0),
         coalesce(sum(r.damaged_kg),0),
         count(*) filter (where r.status in ('dispatched','partially_received'))::integer,
         count(*) filter (where r.has_discrepancy)::integer
    from public.stock_transfer_register(p_distributor_id, p_from, p_to) r;
$function$;
CREATE OR REPLACE FUNCTION public.stock_transfer_register_lines(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_source_wh uuid DEFAULT NULL::uuid, p_dest_wh uuid DEFAULT NULL::uuid, p_product_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(transfer_number text, status text, raised_at timestamp with time zone, dispatched_at timestamp with time zone, source_warehouse text, dest_warehouse text, product_name text, variant_name text, sku text, unit text, batch_number text, expiry_date date, requested_qty integer, approved_qty integer, dispatched_qty integer, received_qty integer, damaged_qty integer, shortage_qty integer, in_transit_qty integer, difference_qty integer)
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  select t.transfer_number, t.status, t.raised_at, t.dispatched_at,
         sw.name, dw.name,
         i.product_name, i.variant_name, i.sku, i.unit, i.batch_number, i.expiry_date,
         i.requested_qty, i.approved_qty, i.dispatched_qty,
         i.received_qty, i.damaged_qty, i.shortage_qty,
         (i.dispatched_qty - i.received_qty - i.damaged_qty - i.shortage_qty),
         (i.received_qty - i.dispatched_qty)
    from public.stock_transfer_items i
    join public.stock_transfers t on t.id = i.transfer_id
    join public.warehouses sw on sw.id = t.source_warehouse_id
    join public.warehouses dw on dw.id = t.dest_warehouse_id
   where t.distributor_id = p_distributor_id
     and (p_from is null or (t.raised_at at time zone 'Asia/Kolkata')::date >= p_from)
     and (p_to   is null or (t.raised_at at time zone 'Asia/Kolkata')::date <= p_to)
     and (p_source_wh  is null or t.source_warehouse_id = p_source_wh)
     and (p_dest_wh    is null or t.dest_warehouse_id   = p_dest_wh)
     and (p_product_id is null or i.product_id = p_product_id)
   order by t.raised_at desc, i.line_no;
$function$;
CREATE OR REPLACE FUNCTION public.stock_in_transit_ageing(p_distributor_id uuid)
 RETURNS TABLE(bucket text, transfers integer, in_transit_kg numeric, in_transit_units numeric, oldest_days integer)
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  with open_t as (
    select r.*,
           case when r.transit_days <= 2 then '0-2 days'
                when r.transit_days <= 5 then '3-5 days'
                else 'Over 5 days' end as bucket
      from public.stock_transfer_register(p_distributor_id) r
     where r.status in ('dispatched','partially_received')
  )
  select b.bucket,
         count(o.transfer_id)::integer,
         coalesce(sum(o.in_transit_kg),0),
         coalesce(sum(o.in_transit_units),0),
         coalesce(max(o.transit_days),0)
    from (values ('0-2 days'),('3-5 days'),('Over 5 days')) as b(bucket)
    left join open_t o on o.bucket = b.bucket
   group by b.bucket
   order by case b.bucket when '0-2 days' then 1 when '3-5 days' then 2 else 3 end;
$function$;
CREATE OR REPLACE FUNCTION public.stock_transfer_detail(p_transfer_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'header', (
      select to_jsonb(x) from (
        select t.*, sw.name as source_warehouse, dw.name as dest_warehouse,
               pr.full_name as raised_by_name, pa.full_name as approved_by_name,
               pd.full_name as dispatched_by_name, prc.full_name as received_by_name
          from public.stock_transfers t
          join public.warehouses sw on sw.id = t.source_warehouse_id
          join public.warehouses dw on dw.id = t.dest_warehouse_id
          left join public.profiles pr  on pr.id = t.raised_by
          left join public.profiles pa  on pa.id = t.approved_by
          left join public.profiles pd  on pd.id = t.dispatched_by
          left join public.profiles prc on prc.id = t.received_by
         where t.id = p_transfer_id
      ) x
    ),
    'source_address', (
      select to_jsonb(y) from (
        select w.name, w.code, w.address_line1, w.address_line2, w.landmark,
               w.city, w.state, w.pincode, w.country, w.formatted_address,
               w.contact_person, w.contact_phone
          from public.warehouses w
          join public.stock_transfers t on t.source_warehouse_id = w.id
         where t.id = p_transfer_id
      ) y
    ),
    'dest_address', (
      select to_jsonb(y) from (
        select w.name, w.code, w.address_line1, w.address_line2, w.landmark,
               w.city, w.state, w.pincode, w.country, w.formatted_address,
               w.contact_person, w.contact_phone
          from public.warehouses w
          join public.stock_transfers t on t.dest_warehouse_id = w.id
         where t.id = p_transfer_id
      ) y
    ),
    'company', (
      select to_jsonb(z) from (
        select d.name, d.gst_number, d.phone, d.email,
               d.contact_person, d.owner_name,
               coalesce(d.billing_address, d.address) as address,
               d.billing_city as city, coalesce(d.billing_state, d.state) as state,
               d.billing_pincode as pincode,
               -- branding only
               coalesce(d.logo_url, c.logo_url, c.header_logo_url) as logo_url,
               c.name as brand_name
          from public.distributors d
          join public.stock_transfers t on t.distributor_id = d.id
          left join lateral (select name, logo_url, header_logo_url
                               from public.companies order by created_at limit 1) c on true
         where t.id = p_transfer_id
      ) z
    ),
    'items', (
      select coalesce(jsonb_agg(to_jsonb(i) || jsonb_build_object(
               'in_transit_qty', i.dispatched_qty - i.received_qty - i.damaged_qty - i.shortage_qty
             ) order by i.line_no), '[]'::jsonb)
        from public.stock_transfer_items i where i.transfer_id = p_transfer_id
    ),
    'receipts', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', r.id, 'grn_number', r.grn_number, 'received_at', r.received_at,
               'received_by_name', p.full_name, 'notes', r.notes,
               'items', (select coalesce(jsonb_agg(to_jsonb(ri)),'[]'::jsonb)
                           from public.stock_transfer_receipt_items ri where ri.receipt_id = r.id)
             ) order by r.received_at), '[]'::jsonb)
        from public.stock_transfer_receipts r
        left join public.profiles p on p.id = r.received_by
       where r.transfer_id = p_transfer_id
    ),
    'history', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'from_status', h.from_status, 'to_status', h.to_status,
               'changed_at', h.changed_at, 'changed_by_name', p.full_name, 'notes', h.notes
             ) order by h.changed_at), '[]'::jsonb)
        from public.stock_transfer_status_history h
        left join public.profiles p on p.id = h.changed_by
       where h.transfer_id = p_transfer_id
    )
  );
$function$;
CREATE OR REPLACE FUNCTION public.generate_adjustment_number()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare v_seq bigint; v_year text;
begin
  v_seq := nextval('public.stock_adjustment_number_seq');
  v_year := to_char(now() at time zone 'Asia/Kolkata', 'YYYY');
  -- Never lpad(): it TRUNCATES once the number outgrows the width, which has
  -- already produced duplicate document numbers elsewhere in this system.
  return 'ADJ-' || v_year || '-' ||
         case when v_seq < 10000 then lpad(v_seq::text, 4, '0') else v_seq::text end;
end $function$;
CREATE OR REPLACE FUNCTION public.touch_stock_adjustment_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin new.updated_at := now(); return new; end $function$;
CREATE OR REPLACE FUNCTION public._sadj_assert_member(p_distributor_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if exists (select 1 from public.distributor_users du
              where du.auth_user_id = auth.uid()
                and du.distributor_id = p_distributor_id
                and du.is_active = true)
     or public.can_view_distributor(p_distributor_id)
     or public.has_role(auth.uid(), 'admin'::public.app_role)
     or public.is_system_admin(auth.uid())
  then
    return;
  end if;
  raise exception 'You do not have access to this distributor''s stock'
    using errcode = 'P0001';
end $function$;
CREATE OR REPLACE FUNCTION public._sadj_role(p_distributor_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(
    (select du.role from public.distributor_users du
      where du.auth_user_id = auth.uid()
        and du.distributor_id = p_distributor_id
        and du.is_active = true
      limit 1),
    case when public.has_role(auth.uid(),'admin'::public.app_role)
           or public.is_system_admin(auth.uid())
         then 'owner' end
  );
$function$;
CREATE OR REPLACE FUNCTION public._sadj_log(p_adjustment_id uuid, p_action text, p_notes text DEFAULT NULL::text, p_level text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_name text; v_role text;
begin
  select du.full_name, du.role into v_name, v_role
    from public.distributor_users du
    join public.stock_adjustments a on a.distributor_id = du.distributor_id
   where a.id = p_adjustment_id and du.auth_user_id = auth.uid()
   limit 1;
  if v_name is null then
    select p.full_name into v_name from public.profiles p where p.id = auth.uid();
  end if;
  insert into public.stock_adjustment_approvals
    (adjustment_id, action, actor, actor_name, actor_role, level, notes)
  values (p_adjustment_id, p_action, auth.uid(), v_name, v_role, p_level, p_notes);
end $function$;
CREATE OR REPLACE FUNCTION public._sadj_apply_stock(p_distributor_id uuid, p_warehouse_id uuid, p_product_id uuid, p_variant_id uuid, p_product_name text, p_variant_name text, p_sku text, p_unit text, p_delta integer, p_bucket text, p_reference_id uuid, p_reference_number text, p_batch_number text, p_expiry_date date, p_notes text, p_created_by uuid, p_idempotency_key text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_key uuid := coalesce(p_variant_id, '00000000-0000-0000-0000-000000000000'::uuid);
  v_inv record;
  v_avail integer;
  v_new integer;
  v_is_bucket boolean := p_bucket in ('damaged','expired');
  v_txn text;
  v_ledger_qty integer;
begin
  if p_delta = 0 then return null; end if;

  -- variant_key is GENERATED ALWAYS: never in the column list, fine as the
  -- conflict target.
  insert into public.distributor_inventory (
    distributor_id, warehouse_id, product_id, variant_id,
    product_name, variant_name, sku, unit, quantity
  ) values (
    p_distributor_id, p_warehouse_id, p_product_id, p_variant_id,
    p_product_name, p_variant_name, p_sku, coalesce(p_unit,'g'), 0
  )
  on conflict (distributor_id, product_id, variant_key, warehouse_id) do nothing;

  select * into v_inv from public.distributor_inventory
   where distributor_id = p_distributor_id and warehouse_id = p_warehouse_id
     and product_id = p_product_id and variant_key = v_key
   for update;

  if v_inv.id is null then
    raise exception 'No stock row for % in this warehouse', p_product_name
      using errcode = 'P0002';
  end if;

  -- Sellable stock, on this system's own definition.
  v_avail := v_inv.quantity - coalesce(v_inv.reserved_quantity,0)
                            - coalesce(v_inv.damaged_quantity,0)
                            - coalesce(v_inv.expired_quantity,0);

  if p_delta < 0 and abs(p_delta) > v_avail then
    raise exception '%: only % sellable in this warehouse, cannot remove %',
      p_product_name, v_avail, abs(p_delta) using errcode = 'P0001';
  end if;

  if v_is_bucket then
    -- The goods stay on the floor. Only their state changes.
    update public.distributor_inventory
       set damaged_quantity = greatest(0, damaged_quantity
             + case when p_bucket = 'damaged' then -p_delta else 0 end),
           expired_quantity = greatest(0, expired_quantity
             + case when p_bucket = 'expired' then -p_delta else 0 end),
           updated_at = now()
     where id = v_inv.id
    returning quantity into v_new;

    -- Mirrors MARK_DAMAGED / MARK_EXPIRED, so the ledger and movement screens
    -- read an adjustment write-off exactly as they read a manual one. The
    -- sign flips on a reversal, which reads as "damaged, then un-damaged".
    v_txn := case when p_bucket = 'damaged' then 'MARK_DAMAGED' else 'MARK_EXPIRED' end;
    v_ledger_qty := -p_delta;
  else
    update public.distributor_inventory
       set quantity = quantity + p_delta,
           last_received_date = case when p_delta > 0 then current_date else last_received_date end,
           last_issued_date   = case when p_delta < 0 then current_date else last_issued_date end,
           updated_at = now()
     where id = v_inv.id
    returning quantity into v_new;

    if v_new < 0 then
      raise exception 'Not enough stock: % would go to %', p_product_name, v_new
        using errcode = 'P0001';
    end if;

    v_txn := case when p_delta > 0 then 'ADJUST_INCREASE' else 'ADJUST_DECREASE' end;
    v_ledger_qty := p_delta;
  end if;

  insert into public.distributor_inventory_transactions (
    distributor_id, warehouse_id, product_id, variant_id, product_name,
    transaction_type, balance_qty, running_balance,
    reference_type, reference_id, reference_number,
    batch_number, expiry_date, unit, notes, created_by, idempotency_key
  ) values (
    p_distributor_id, p_warehouse_id, p_product_id, p_variant_id, p_product_name,
    v_txn, v_ledger_qty, v_new,
    'adjustment', p_reference_id, p_reference_number,
    p_batch_number, p_expiry_date, coalesce(p_unit,'g'), p_notes, p_created_by, p_idempotency_key
  );

  return v_new;
end $function$;
CREATE OR REPLACE FUNCTION public.create_stock_adjustment(p_distributor_id uuid, p_warehouse_id uuid, p_reason_code text, p_items jsonb, p_remarks text DEFAULT NULL::text, p_reference_number text DEFAULT NULL::text, p_adjustment_date date DEFAULT NULL::date, p_submit boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cfg     public.operations_config%rowtype;
  v_reason  public.stock_adjustment_reasons%rowtype;
  v_id uuid; v_number text; v_item jsonb; v_n integer := 0;
  v_qty numeric; v_cost numeric; v_sys numeric; v_phys numeric;
  v_inc numeric := 0; v_dec numeric := 0;
  v_inc_val numeric := 0; v_dec_val numeric := 0;
  v_incomplete boolean := false;
  v_direction text; v_status text; v_level text;
begin
  perform public._sadj_assert_member(p_distributor_id);
  select * into v_cfg from public.operations_config where id = 1;

  if not coalesce(v_cfg.adjustment_enabled, true) then
    raise exception 'Stock adjustments are turned off for this company' using errcode='P0001';
  end if;

  select * into v_reason from public.stock_adjustment_reasons
   where code = p_reason_code and is_active = true;
  if v_reason.id is null then
    raise exception 'Unknown adjustment reason: %', p_reason_code using errcode='P0001';
  end if;
  if coalesce(v_reason.requires_remarks, true) and coalesce(btrim(p_remarks),'') = '' then
    raise exception 'A reason of "%" needs an explanation in the remarks', v_reason.label
      using errcode='P0001';
  end if;
  if not exists (select 1 from public.warehouses
                  where id = p_warehouse_id and distributor_id = p_distributor_id) then
    raise exception 'That warehouse does not belong to this distributor' using errcode='P0001';
  end if;
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'An adjustment needs at least one product' using errcode='P0001';
  end if;

  v_number := public.generate_adjustment_number();

  insert into public.stock_adjustments (
    distributor_id, adjustment_number, warehouse_id, adjustment_date,
    reason_id, reference_number, remarks, status, created_by
  ) values (
    p_distributor_id, v_number, p_warehouse_id,
    coalesce(p_adjustment_date, (now() at time zone 'Asia/Kolkata')::date),
    v_reason.id, nullif(btrim(p_reference_number),''), nullif(btrim(p_remarks),''),
    'draft', auth.uid()
  ) returning id into v_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_n := v_n + 1;
    v_qty  := coalesce((v_item->>'adjustment_qty')::numeric, 0);
    v_sys  := coalesce((v_item->>'system_qty')::numeric, 0);
    v_phys := nullif(v_item->>'physical_qty','')::numeric;
    v_cost := nullif(v_item->>'unit_cost','')::numeric;

    if v_qty = 0 then
      raise exception 'Line %: the quantity to adjust cannot be zero', v_n using errcode='P0001';
    end if;
    if v_reason.direction = 'increase' and v_qty < 0 then
      raise exception 'Line %: "%" can only add stock', v_n, v_reason.label using errcode='P0001';
    end if;
    if v_reason.direction = 'decrease' and v_qty > 0 then
      raise exception 'Line %: "%" can only remove stock', v_n, v_reason.label using errcode='P0001';
    end if;

    if v_qty > 0 then
      v_inc := v_inc + v_qty;
      v_inc_val := v_inc_val + coalesce(v_cost,0) * v_qty;
    else
      v_dec := v_dec + abs(v_qty);
      v_dec_val := v_dec_val + coalesce(v_cost,0) * abs(v_qty);
    end if;
    if v_cost is null or v_cost = 0 then v_incomplete := true; end if;

    insert into public.stock_adjustment_items (
      adjustment_id, line_no, product_id, variant_id, product_name, variant_name,
      sku, unit, batch_number, expiry_date,
      system_qty, physical_qty, adjustment_qty, unit_cost, total_value, notes
    ) values (
      v_id, v_n,
      nullif(v_item->>'product_id','')::uuid,
      nullif(v_item->>'variant_id','')::uuid,
      coalesce(v_item->>'product_name','(unnamed)'),
      nullif(v_item->>'variant_name',''),
      nullif(v_item->>'sku',''),
      coalesce(nullif(v_item->>'unit',''),'g'),
      nullif(v_item->>'batch_number',''),
      nullif(v_item->>'expiry_date','')::date,
      v_sys, v_phys, v_qty, v_cost, coalesce(v_cost,0) * abs(v_qty),
      nullif(v_item->>'notes','')
    );
  end loop;

  v_direction := case when v_inc > 0 and v_dec > 0 then 'mixed'
                      when v_inc > 0 then 'increase' else 'decrease' end;

  -- Which approver is needed. An unknown cost must never read as a cheap
  -- document: only 17 of 122 stock rows carry a unit cost, so treating a
  -- missing one as zero would route almost everything to the weakest approver.
  v_level := case
    when coalesce(v_cfg.adjustment_manager_max_qty_base,0) > 0
         and greatest(v_inc, v_dec) > v_cfg.adjustment_manager_max_qty_base then 'owner'
    when coalesce(v_cfg.adjustment_manager_max_value,0) > 0
         and (v_incomplete or greatest(v_inc_val, v_dec_val) > v_cfg.adjustment_manager_max_value)
         then 'owner'
    else 'manager' end;

  update public.stock_adjustments
     set total_lines = v_n, direction = v_direction,
         increase_qty_base = v_inc, decrease_qty_base = v_dec,
         increase_value = v_inc_val, decrease_value = v_dec_val,
         value_incomplete = v_incomplete, required_level = v_level
   where id = v_id;

  perform public._sadj_log(v_id, 'created', 'Adjustment drafted');

  if p_submit then
    perform public.submit_stock_adjustment(v_id);
    select status into v_status from public.stock_adjustments where id = v_id;
  else
    v_status := 'draft';
  end if;

  return jsonb_build_object(
    'success', true, 'adjustment_id', v_id, 'adjustment_number', v_number,
    'status', v_status, 'lines', v_n, 'required_level', v_level,
    'increase_qty_base', v_inc, 'decrease_qty_base', v_dec,
    'value_incomplete', v_incomplete
  );
end $function$;
CREATE OR REPLACE FUNCTION public._sadj_needs_evidence(p_adjustment_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(r.requires_evidence, false)
      or (coalesce(c.adjustment_evidence_above_qty_base,0) > 0
          and greatest(a.increase_qty_base, a.decrease_qty_base)
              > c.adjustment_evidence_above_qty_base)
      or (coalesce(c.adjustment_evidence_above_value,0) > 0
          and greatest(a.increase_value, a.decrease_value)
              > c.adjustment_evidence_above_value)
    from public.stock_adjustments a
    join public.stock_adjustment_reasons r on r.id = a.reason_id
    cross join (select * from public.operations_config where id = 1) c
   where a.id = p_adjustment_id;
$function$;
CREATE OR REPLACE FUNCTION public.submit_stock_adjustment(p_adjustment_id uuid, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a public.stock_adjustments%rowtype;
  v_cfg public.operations_config%rowtype;
  v_short record;
begin
  select * into a from public.stock_adjustments where id = p_adjustment_id;
  if a.id is null then raise exception 'Adjustment not found' using errcode='P0002'; end if;
  perform public._sadj_assert_member(a.distributor_id);
  select * into v_cfg from public.operations_config where id = 1;

  if a.status <> 'draft' then
    raise exception 'Only a draft can be submitted (this one is %)', a.status using errcode='P0001';
  end if;
  if a.total_lines = 0 then
    raise exception 'An adjustment needs at least one product' using errcode='P0001';
  end if;

  select it.product_name,
         sum(abs(it.adjustment_qty)) as asked,
         max(inv.quantity - coalesce(inv.reserved_quantity,0)
                          - coalesce(inv.damaged_quantity,0)
                          - coalesce(inv.expired_quantity,0)) as free
    into v_short
    from public.stock_adjustment_items it
    join public.distributor_inventory inv
      on inv.distributor_id = a.distributor_id
     and inv.warehouse_id   = a.warehouse_id
     and inv.product_id     = it.product_id
     and inv.variant_key    = coalesce(it.variant_id,
                                '00000000-0000-0000-0000-000000000000'::uuid)
   where it.adjustment_id = p_adjustment_id and it.adjustment_qty < 0
   group by it.product_id, it.product_name
  having sum(abs(it.adjustment_qty))
       > max(inv.quantity - coalesce(inv.reserved_quantity,0)
                          - coalesce(inv.damaged_quantity,0)
                          - coalesce(inv.expired_quantity,0))
   limit 1;

  if v_short.product_name is not null then
    raise exception '%: only % sellable in this warehouse, but the adjustment removes %',
      v_short.product_name, v_short.free, v_short.asked using errcode='P0001';
  end if;

  if public._sadj_needs_evidence(p_adjustment_id)
     and not exists (select 1 from public.stock_adjustment_attachments
                      where adjustment_id = p_adjustment_id) then
    raise exception 'This adjustment needs a photograph or document attached before it can be submitted'
      using errcode='P0001';
  end if;

  update public.stock_adjustments
     set status = 'submitted', submitted_by = auth.uid(), submitted_at = now()
   where id = p_adjustment_id;
  perform public._sadj_log(p_adjustment_id, 'submitted', p_notes, a.required_level);

  if not coalesce(v_cfg.adjustment_approval_required, true) then
    return public.approve_stock_adjustment(p_adjustment_id, 'Approval not required by configuration');
  end if;

  return jsonb_build_object('success', true, 'status', 'submitted',
                            'required_level', a.required_level);
end $function$;
CREATE OR REPLACE FUNCTION public.approve_stock_adjustment(p_adjustment_id uuid, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a public.stock_adjustments%rowtype;
  v_cfg public.operations_config%rowtype;
  v_role text; v_auto boolean;
begin
  select * into a from public.stock_adjustments where id = p_adjustment_id for update;
  if a.id is null then raise exception 'Adjustment not found' using errcode='P0002'; end if;
  perform public._sadj_assert_member(a.distributor_id);
  select * into v_cfg from public.operations_config where id = 1;

  if a.status <> 'submitted' then
    raise exception 'Only a submitted adjustment can be approved (this one is %)', a.status
      using errcode='P0001';
  end if;

  v_role := public._sadj_role(a.distributor_id);

  -- Whoever wrote the document cannot also wave it through.
  if coalesce(v_cfg.adjustment_separation_of_duties, true)
     and a.created_by is not null and a.created_by = auth.uid()
     and coalesce(v_cfg.adjustment_approval_required, true) then
    raise exception 'You raised this adjustment, so someone else has to approve it'
      using errcode='P0001';
  end if;

  if a.required_level = 'owner' and coalesce(v_role,'') <> 'owner' then
    raise exception 'This adjustment is above the manager limit and needs an owner to approve it'
      using errcode='P0001';
  end if;
  if coalesce(v_role,'') not in ('owner','manager') then
    raise exception 'Your role cannot approve stock adjustments' using errcode='P0001';
  end if;

  update public.stock_adjustments
     set status = 'approved', approved_by = auth.uid(), approved_at = now(),
         approval_notes = p_notes
   where id = p_adjustment_id;
  perform public._sadj_log(p_adjustment_id, 'approved', p_notes, a.required_level);

  v_auto := coalesce(v_cfg.adjustment_auto_post, true);
  if v_auto then
    return public.post_stock_adjustment(p_adjustment_id);
  end if;
  return jsonb_build_object('success', true, 'status', 'approved', 'posted', false);
end $function$;
CREATE OR REPLACE FUNCTION public.reject_stock_adjustment(p_adjustment_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare a public.stock_adjustments%rowtype; v_role text;
begin
  select * into a from public.stock_adjustments where id = p_adjustment_id for update;
  if a.id is null then raise exception 'Adjustment not found' using errcode='P0002'; end if;
  perform public._sadj_assert_member(a.distributor_id);

  if a.status <> 'submitted' then
    raise exception 'Only a submitted adjustment can be rejected (this one is %)', a.status
      using errcode='P0001';
  end if;
  if coalesce(btrim(p_reason),'') = '' then
    raise exception 'Say why it is being rejected' using errcode='P0001';
  end if;
  v_role := public._sadj_role(a.distributor_id);
  if coalesce(v_role,'') not in ('owner','manager') then
    raise exception 'Your role cannot reject stock adjustments' using errcode='P0001';
  end if;

  update public.stock_adjustments
     set status = 'rejected', rejected_by = auth.uid(), rejected_at = now(),
         rejection_reason = p_reason
   where id = p_adjustment_id;
  perform public._sadj_log(p_adjustment_id, 'rejected', p_reason);
  return jsonb_build_object('success', true, 'status', 'rejected');
end $function$;
CREATE OR REPLACE FUNCTION public.cancel_stock_adjustment(p_adjustment_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare a public.stock_adjustments%rowtype;
begin
  select * into a from public.stock_adjustments where id = p_adjustment_id for update;
  if a.id is null then raise exception 'Adjustment not found' using errcode='P0002'; end if;
  perform public._sadj_assert_member(a.distributor_id);
  if a.status not in ('draft','submitted') then
    raise exception 'Only a draft or a submitted adjustment can be cancelled (this one is %)',
      a.status using errcode='P0001';
  end if;
  update public.stock_adjustments
     set status='cancelled', cancelled_by=auth.uid(), cancelled_at=now()
   where id = p_adjustment_id;
  perform public._sadj_log(p_adjustment_id, 'cancelled', p_reason);
  return jsonb_build_object('success', true, 'status', 'cancelled');
end $function$;
CREATE OR REPLACE FUNCTION public.post_stock_adjustment(p_adjustment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a public.stock_adjustments%rowtype;
  r public.stock_adjustment_reasons%rowtype;
  it record; v_applied integer := 0;
begin
  select * into a from public.stock_adjustments where id = p_adjustment_id for update;
  if a.id is null then raise exception 'Adjustment not found' using errcode='P0002'; end if;
  perform public._sadj_assert_member(a.distributor_id);

  -- Replay guard: posting twice would double the correction.
  if a.status = 'posted' then
    return jsonb_build_object('success', true, 'status', 'posted', 'already_posted', true);
  end if;
  if a.status <> 'approved' then
    raise exception 'Only an approved adjustment can be posted (this one is %)', a.status
      using errcode='P0001';
  end if;

  select * into r from public.stock_adjustment_reasons where id = a.reason_id;

  for it in select * from public.stock_adjustment_items
             where adjustment_id = p_adjustment_id order by line_no loop
    perform public._sadj_apply_stock(
      a.distributor_id, a.warehouse_id, it.product_id, it.variant_id,
      it.product_name, it.variant_name, it.sku, it.unit,
      round(it.adjustment_qty)::integer, r.stock_bucket,
      a.id, a.adjustment_number, it.batch_number, it.expiry_date,
      r.label || coalesce(': ' || a.remarks, ''), auth.uid(),
      'adjustment:' || it.id::text
    );
    v_applied := v_applied + 1;
  end loop;

  update public.stock_adjustments set status='posted', posted_at=now()
   where id = p_adjustment_id;
  perform public._sadj_log(p_adjustment_id, 'posted',
    format('%s line(s) applied to stock', v_applied));

  return jsonb_build_object('success', true, 'status', 'posted', 'lines_applied', v_applied);
end $function$;
CREATE OR REPLACE FUNCTION public.reverse_stock_adjustment(p_adjustment_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a public.stock_adjustments%rowtype;
  r public.stock_adjustment_reasons%rowtype;
  v_new uuid; v_number text; v_role text; it record;
begin
  select * into a from public.stock_adjustments where id = p_adjustment_id for update;
  if a.id is null then raise exception 'Adjustment not found' using errcode='P0002'; end if;
  perform public._sadj_assert_member(a.distributor_id);

  if a.status <> 'posted' then
    raise exception 'Only a posted adjustment can be reversed (this one is %)', a.status
      using errcode='P0001';
  end if;
  if a.reversed_at is not null then
    raise exception 'This adjustment has already been reversed' using errcode='P0001';
  end if;
  if coalesce(btrim(p_reason),'') = '' then
    raise exception 'Say why it is being reversed' using errcode='P0001';
  end if;
  v_role := public._sadj_role(a.distributor_id);
  if coalesce(v_role,'') not in ('owner','manager') then
    raise exception 'Your role cannot reverse a posted adjustment' using errcode='P0001';
  end if;

  select * into r from public.stock_adjustment_reasons where id = a.reason_id;
  v_number := public.generate_adjustment_number();

  insert into public.stock_adjustments (
    distributor_id, adjustment_number, warehouse_id, adjustment_date, reason_id,
    reference_number, remarks, status, direction, required_level,
    total_lines, increase_qty_base, decrease_qty_base,
    increase_value, decrease_value, value_incomplete,
    created_by, submitted_by, submitted_at, approved_by, approved_at,
    approval_notes, reversal_of
  ) values (
    a.distributor_id, v_number, a.warehouse_id,
    (now() at time zone 'Asia/Kolkata')::date, a.reason_id,
    a.adjustment_number,
    'Reversal of ' || a.adjustment_number || ': ' || p_reason,
    'approved',
    case a.direction when 'increase' then 'decrease' when 'decrease' then 'increase' else 'mixed' end,
    a.required_level,
    a.total_lines, a.decrease_qty_base, a.increase_qty_base,
    a.decrease_value, a.increase_value, a.value_incomplete,
    auth.uid(), auth.uid(), now(), auth.uid(), now(),
    'Reversal', a.id
  ) returning id into v_new;

  for it in select * from public.stock_adjustment_items
             where adjustment_id = p_adjustment_id order by line_no loop
    insert into public.stock_adjustment_items (
      adjustment_id, line_no, product_id, variant_id, product_name, variant_name,
      sku, unit, batch_number, expiry_date,
      system_qty, physical_qty, adjustment_qty, unit_cost, total_value, notes
    ) values (
      v_new, it.line_no, it.product_id, it.variant_id, it.product_name, it.variant_name,
      it.sku, it.unit, it.batch_number, it.expiry_date,
      it.system_qty, null, -it.adjustment_qty, it.unit_cost, it.total_value,
      'Reversal of line ' || it.line_no
    );
  end loop;

  perform public._sadj_log(v_new, 'created', 'Raised to reverse ' || a.adjustment_number);
  perform public.post_stock_adjustment(v_new);

  update public.stock_adjustments
     set status='reversed', reversed_by=auth.uid(), reversed_at=now()
   where id = p_adjustment_id;
  perform public._sadj_log(p_adjustment_id, 'reversed',
    p_reason || ' (reversed by ' || v_number || ')');

  return jsonb_build_object('success', true, 'reversal_id', v_new,
                            'reversal_number', v_number, 'status', 'reversed');
end $function$;
CREATE OR REPLACE FUNCTION public.stock_adjustment_register(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_warehouse_id uuid DEFAULT NULL::uuid, p_reason_code text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_direction text DEFAULT NULL::text, p_created_by uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 500)
 RETURNS TABLE(adjustment_id uuid, adjustment_number text, status text, direction text, adjustment_date date, warehouse_id uuid, warehouse_name text, reason_code text, reason_label text, stock_bucket text, reference_number text, remarks text, total_lines integer, increase_qty_base numeric, decrease_qty_base numeric, net_qty_base numeric, increase_value numeric, decrease_value numeric, value_incomplete boolean, required_level text, created_by uuid, created_by_name text, created_at timestamp with time zone, submitted_at timestamp with time zone, approved_by_name text, approved_at timestamp with time zone, rejected_at timestamp with time zone, rejection_reason text, posted_at timestamp with time zone, reversal_of uuid, reversed_at timestamp with time zone, attachments integer, age_days integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select
    a.id, a.adjustment_number, a.status, a.direction,
    a.adjustment_date, a.warehouse_id, w.name,
    r.code, r.label, r.stock_bucket,
    a.reference_number, a.remarks,
    a.total_lines, a.increase_qty_base, a.decrease_qty_base,
    a.increase_qty_base - a.decrease_qty_base,
    a.increase_value, a.decrease_value,
    a.value_incomplete, a.required_level,
    a.created_by, cu.full_name, a.created_at,
    a.submitted_at, au.full_name, a.approved_at,
    a.rejected_at, a.rejection_reason, a.posted_at,
    a.reversal_of, a.reversed_at,
    (select count(*)::integer from public.stock_adjustment_attachments t
      where t.adjustment_id = a.id),
    greatest(0, (current_date - a.adjustment_date))::integer
  from public.stock_adjustments a
  join public.stock_adjustment_reasons r on r.id = a.reason_id
  left join public.warehouses w on w.id = a.warehouse_id
  left join public.distributor_users cu on cu.auth_user_id = a.created_by
                                       and cu.distributor_id = a.distributor_id
  left join public.distributor_users au on au.auth_user_id = a.approved_by
                                       and au.distributor_id = a.distributor_id
  where a.distributor_id = p_distributor_id
    and (p_from         is null or a.adjustment_date >= p_from)
    and (p_to           is null or a.adjustment_date <= p_to)
    and (p_warehouse_id is null or a.warehouse_id = p_warehouse_id)
    and (p_reason_code  is null or r.code = p_reason_code)
    and (p_status       is null or a.status = p_status)
    and (p_direction    is null or a.direction = p_direction)
    and (p_created_by   is null or a.created_by = p_created_by)
  order by a.created_at desc
  limit coalesce(p_limit, 500);
$function$;
CREATE OR REPLACE FUNCTION public.stock_adjustment_summary(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_warehouse_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with f as (
    select a.*, r.code as reason_code, r.label as reason_label
      from public.stock_adjustments a
      join public.stock_adjustment_reasons r on r.id = a.reason_id
     where a.distributor_id = p_distributor_id
       and (p_from is null or a.adjustment_date >= p_from)
       and (p_to   is null or a.adjustment_date <= p_to)
       and (p_warehouse_id is null or a.warehouse_id = p_warehouse_id)
  )
  select jsonb_build_object(
    'total_adjustments', (select count(*) from f),
    'pending_approval',  (select count(*) from f where status = 'submitted'),
    'drafts',            (select count(*) from f where status = 'draft'),
    'rejected',          (select count(*) from f where status = 'rejected'),
    -- Only posted documents have actually moved stock. Counting drafts here
    -- would overstate the loss before anyone has approved it.
    'increase_qty_base', (select coalesce(sum(increase_qty_base),0) from f where status='posted'),
    'decrease_qty_base', (select coalesce(sum(decrease_qty_base),0) from f where status='posted'),
    'increase_value',    (select coalesce(sum(increase_value),0)    from f where status='posted'),
    'decrease_value',    (select coalesce(sum(decrease_value),0)    from f where status='posted'),
    'value_incomplete',  (select bool_or(value_incomplete) from f where status='posted'),
    'reversed',          (select count(*) from f where status = 'reversed'),
    'by_reason', (
      select coalesce(jsonb_agg(x order by x->>'label'), '[]'::jsonb) from (
        select jsonb_build_object(
          'code', reason_code, 'label', reason_label,
          'documents', count(*),
          'increase_qty_base', coalesce(sum(increase_qty_base),0),
          'decrease_qty_base', coalesce(sum(decrease_qty_base),0),
          'decrease_value', coalesce(sum(decrease_value),0)
        ) as x
        from f where status = 'posted'
        group by reason_code, reason_label
      ) s
    )
  );
$function$;
CREATE OR REPLACE FUNCTION public.stock_adjustment_detail(p_adjustment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'header', (
      select to_jsonb(h) from (
        select a.id, a.adjustment_number, a.status, a.direction, a.adjustment_date,
               a.reference_number, a.remarks, a.required_level,
               a.total_lines, a.increase_qty_base, a.decrease_qty_base,
               a.increase_value, a.decrease_value, a.value_incomplete,
               a.created_at, a.submitted_at, a.approved_at, a.posted_at,
               a.rejected_at, a.rejection_reason, a.approval_notes,
               a.reversal_of, a.reversed_at,
               (select x.adjustment_number from public.stock_adjustments x
                 where x.id = a.reversal_of) as reverses_number,
               (select x.adjustment_number from public.stock_adjustments x
                 where x.reversal_of = a.id) as reversed_by_number,
               r.code as reason_code, r.label as reason_label,
               r.stock_bucket, r.requires_evidence,
               w.name as warehouse_name, w.code as warehouse_code,
               d.name as distributor_name,
               cu.full_name as created_by_name,
               su.full_name as submitted_by_name,
               au.full_name as approved_by_name,
               ru.full_name as rejected_by_name
          from public.stock_adjustments a
          join public.stock_adjustment_reasons r on r.id = a.reason_id
          left join public.warehouses w on w.id = a.warehouse_id
          left join public.distributors d on d.id = a.distributor_id
          left join public.distributor_users cu on cu.auth_user_id = a.created_by
                                               and cu.distributor_id = a.distributor_id
          left join public.distributor_users su on su.auth_user_id = a.submitted_by
                                               and su.distributor_id = a.distributor_id
          left join public.distributor_users au on au.auth_user_id = a.approved_by
                                               and au.distributor_id = a.distributor_id
          left join public.distributor_users ru on ru.auth_user_id = a.rejected_by
                                               and ru.distributor_id = a.distributor_id
         where a.id = p_adjustment_id
      ) h
    ),
    'items', (
      select coalesce(jsonb_agg(to_jsonb(i) order by i.line_no), '[]'::jsonb) from (
        select line_no, product_id, variant_id, product_name, variant_name, sku, unit,
               batch_number, expiry_date, system_qty, physical_qty, adjustment_qty,
               unit_cost, total_value, notes
          from public.stock_adjustment_items where adjustment_id = p_adjustment_id
      ) i
    ),
    'history', (
      select coalesce(jsonb_agg(to_jsonb(h) order by h.acted_at), '[]'::jsonb) from (
        select action, actor_name, actor_role, level, notes, acted_at
          from public.stock_adjustment_approvals where adjustment_id = p_adjustment_id
      ) h
    ),
    'attachments', (
      select coalesce(jsonb_agg(to_jsonb(t) order by t.uploaded_at), '[]'::jsonb) from (
        select id, storage_path, file_name, mime_type, size_bytes, kind, uploaded_at
          from public.stock_adjustment_attachments where adjustment_id = p_adjustment_id
      ) t
    ),
    -- The same stock rows the document touched, as they stand now, so the
    -- reader can see what the correction actually left behind.
    'ledger', (
      select coalesce(jsonb_agg(to_jsonb(l) order by l.created_at), '[]'::jsonb) from (
        select product_name, transaction_type, balance_qty, running_balance,
               batch_number, unit, created_at
          from public.distributor_inventory_transactions
         where reference_type = 'adjustment' and reference_id = p_adjustment_id
      ) l
    )
  );
$function$;
CREATE OR REPLACE FUNCTION public.stock_adjustment_source_stock(p_distributor_id uuid, p_warehouse_id uuid)
 RETURNS TABLE(product_id uuid, variant_id uuid, product_name text, variant_name text, sku text, unit text, batch_number text, expiry_date date, on_hand numeric, reserved numeric, available numeric, damaged numeric, expired numeric, unit_cost numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select i.product_id, i.variant_id, i.product_name, i.variant_name,
         i.sku, coalesce(i.unit,'g'), i.batch_number, i.expiry_date,
         i.quantity, coalesce(i.reserved_quantity,0),
         i.quantity - coalesce(i.reserved_quantity,0)
                    - coalesce(i.damaged_quantity,0)
                    - coalesce(i.expired_quantity,0),
         coalesce(i.damaged_quantity,0), coalesce(i.expired_quantity,0),
         i.unit_cost
    from public.distributor_inventory i
   where i.distributor_id = p_distributor_id
     and i.warehouse_id = p_warehouse_id
     and i.product_id is not null
   order by i.product_name;
$function$;
CREATE OR REPLACE FUNCTION public.attach_stock_adjustment_evidence(p_adjustment_id uuid, p_storage_path text, p_file_name text DEFAULT NULL::text, p_mime_type text DEFAULT NULL::text, p_size_bytes bigint DEFAULT NULL::bigint, p_kind text DEFAULT 'evidence'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare a public.stock_adjustments%rowtype; v_id uuid;
begin
  select * into a from public.stock_adjustments where id = p_adjustment_id;
  if a.id is null then raise exception 'Adjustment not found' using errcode='P0002'; end if;
  perform public._sadj_assert_member(a.distributor_id);

  if a.status not in ('draft','submitted') then
    raise exception 'Evidence cannot be added once the adjustment is % -- raise a new one',
      a.status using errcode='P0001';
  end if;
  if coalesce(btrim(p_storage_path),'') = '' then
    raise exception 'No file path given' using errcode='P0001';
  end if;

  insert into public.stock_adjustment_attachments
    (adjustment_id, storage_path, file_name, mime_type, size_bytes, kind, uploaded_by)
  values (p_adjustment_id, p_storage_path, p_file_name, p_mime_type,
          p_size_bytes, coalesce(p_kind,'evidence'), auth.uid())
  returning id into v_id;

  perform public._sadj_log(p_adjustment_id, 'reopened',
    'Attached ' || coalesce(p_file_name, 'a file'));

  return jsonb_build_object('success', true, 'attachment_id', v_id);
end $function$;
CREATE OR REPLACE FUNCTION public.remove_stock_adjustment_evidence(p_attachment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare a public.stock_adjustments%rowtype; t public.stock_adjustment_attachments%rowtype;
begin
  select * into t from public.stock_adjustment_attachments where id = p_attachment_id;
  if t.id is null then raise exception 'Attachment not found' using errcode='P0002'; end if;
  select * into a from public.stock_adjustments where id = t.adjustment_id;
  perform public._sadj_assert_member(a.distributor_id);

  -- Once a document is decided, its evidence is part of the record.
  if a.status <> 'draft' then
    raise exception 'Evidence can only be removed while the adjustment is still a draft'
      using errcode='P0001';
  end if;
  delete from public.stock_adjustment_attachments where id = p_attachment_id;
  return jsonb_build_object('success', true);
end $function$;
CREATE OR REPLACE FUNCTION public.stock_adjustment_evidence_paths(p_adjustment_id uuid)
 RETURNS TABLE(id uuid, storage_path text, file_name text, mime_type text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select t.id, t.storage_path, t.file_name, t.mime_type
    from public.stock_adjustment_attachments t
   where t.adjustment_id = p_adjustment_id;
$function$;
CREATE OR REPLACE FUNCTION public.uom_resolve(p_unit text)
 RETURNS TABLE(code text, category text, conversion_to_base numeric, is_known boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with want as (
    select case upper(btrim(coalesce(p_unit,'')))
             when 'PCS'    then 'PIECE'  when 'PC'     then 'PIECE'
             when 'PIECES' then 'PIECE'  when 'NOS'    then 'PIECE'
             when 'NO'     then 'PIECE'  when 'UNIT'   then 'PIECE'
             when 'GRAMS'  then 'GRAM'   when 'GM'     then 'GRAM'
             when 'GMS'    then 'GRAM'   when 'G'      then 'GRAM'
             when 'KGS'    then 'KG'     when 'KILOGRAM' then 'KG'
             when 'LTR'    then 'LITRE'  when 'LITER'  then 'LITRE'
             when 'LITERS' then 'LITRE'  when 'LITRES' then 'LITRE'
             when 'L'      then 'LITRE'
             when 'METER'  then 'M'      when 'METRE'  then 'M'
             when 'METERS' then 'M'      when 'MTR'    then 'M'
             else upper(btrim(coalesce(p_unit,'')))
           end as c
  )
  select m.code, m.category,
         coalesce(m.conversion_to_base, 1)::numeric,
         true
    from want w join public.uom_master m on upper(m.code) = w.c
   union all
  -- Unknown unit: treat it as its own thing rather than silently folding it
  -- into pieces, which would overstate a count with a weight.
  select w.c, 'Unknown', 1::numeric, false
    from want w
   where not exists (select 1 from public.uom_master m where upper(m.code) = w.c)
   limit 1;
$function$;
CREATE OR REPLACE FUNCTION public._stock_rows_resolved(p_distributor_id uuid, p_warehouse_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(product_id uuid, variant_id uuid, product_name text, variant_name text, sku text, brand text, warehouse_id uuid, warehouse_name text, category text, stock_code text, is_known boolean, per_display numeric, display_code text, decimals integer, quantity numeric, reserved numeric, damaged numeric, expired_flagged numeric, expired_by_date numeric, available numeric, on_van numeric, batch_number text, expiry_date date, unit_cost numeric, past_expiry boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with base as (
    select i.*, u.code as stock_code, u.category, u.is_known,
           w.name as warehouse_name,
           coalesce(nullif(btrim(p.brand),''), '(no brand set)') as brand_name,
           (i.expiry_date is not null and i.expiry_date < current_date) as past_exp,
           greatest(0, i.quantity - coalesce(i.reserved_quantity,0)
                                  - coalesce(i.damaged_quantity,0)
                                  - coalesce(i.expired_quantity,0)) as sellable
      from public.distributor_inventory i
      cross join lateral public.uom_resolve(i.unit) u
      left join public.warehouses w on w.id = i.warehouse_id
      left join public.products p on p.id = i.product_id
     where i.distributor_id = p_distributor_id
       and (p_warehouse_id is null or i.warehouse_id = p_warehouse_id)
  )
  select b.product_id, b.variant_id, b.product_name, b.variant_name,
         b.sku, b.brand_name, b.warehouse_id, b.warehouse_name,
         b.category, b.stock_code, b.is_known,
         coalesce((select coalesce(m.conversion_to_base,1) from public.uom_master m
                    where m.code = d.display_code), 1),
         coalesce(d.display_code, b.stock_code),
         coalesce(d.decimals, 2),
         b.quantity::numeric,
         coalesce(b.reserved_quantity,0)::numeric,
         coalesce(b.damaged_quantity,0)::numeric,
         coalesce(b.expired_quantity,0)::numeric,
         (case when b.past_exp then b.sellable else 0 end)::numeric,
         (case when b.past_exp then 0 else b.sellable end)::numeric,
         coalesce(b.on_van_quantity,0)::numeric,
         b.batch_number, b.expiry_date, b.unit_cost, b.past_exp
    from base b
    left join public.uom_category_display d on d.category = b.category;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_stock_by_category(p_distributor_id uuid, p_warehouse_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(category text, display_unit text, decimals integer, skus integer, on_hand numeric, reserved numeric, available numeric, damaged numeric, expired numeric, on_van numeric, has_unknown_unit boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select r.category,
         max(r.display_code), max(r.decimals),
         count(distinct r.product_id)::integer,
         sum(r.quantity)  / max(r.per_display),
         sum(r.reserved)  / max(r.per_display),
         sum(r.available) / max(r.per_display),
         sum(r.damaged)   / max(r.per_display),
         sum(r.expired_flagged + r.expired_by_date) / max(r.per_display),
         sum(r.on_van)    / max(r.per_display),
         bool_or(not r.is_known)
    from public._stock_rows_resolved(p_distributor_id, p_warehouse_id) r
   group by r.category
   order by r.category;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_stock_by_brand(p_distributor_id uuid, p_warehouse_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(brand text, category text, display_unit text, decimals integer, skus integer, on_hand numeric, available numeric, damaged numeric, expired numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select r.brand, r.category, max(r.display_code), max(r.decimals),
         count(distinct r.product_id)::integer,
         sum(r.quantity)  / max(r.per_display),
         sum(r.available) / max(r.per_display),
         sum(r.damaged)   / max(r.per_display),
         sum(r.expired_flagged + r.expired_by_date) / max(r.per_display)
    from public._stock_rows_resolved(p_distributor_id, p_warehouse_id) r
   group by r.brand, r.category
   order by r.brand, r.category;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_stock_lines(p_distributor_id uuid, p_warehouse_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(product_id uuid, variant_id uuid, product_name text, variant_name text, sku text, brand text, warehouse_id uuid, warehouse_name text, category text, stock_unit text, display_unit text, decimals integer, on_hand_display numeric, available_display numeric, reserved_display numeric, damaged_display numeric, expired_display numeric, pack_unit text, pack_size_base numeric, packs numeric, loose_base numeric, purchase_unit text, purchase_size_base numeric, sales_unit text, sales_size_base numeric, batch_number text, expiry_date date, past_expiry boolean, unit_cost numeric, stock_value numeric, unit_is_known boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with pack as (
    -- The biggest container this product is mapped to: what someone counts on
    -- the rack. The factor is per product -- a box of one product is not a box
    -- of another -- so it is read, never hardcoded.
    select distinct on (m.product_id)
           m.product_id, um.code as pack_unit, m.conversion_to_base as pack_size
      from public.product_uom_mapping m
      join public.uom_master um on um.id = m.uom_id
     where m.is_active and coalesce(m.is_base,false) = false
       and m.conversion_to_base > 1
     order by m.product_id, m.conversion_to_base desc
  ),
  buy as (
    select distinct on (m.product_id) m.product_id,
           um.code as code, m.conversion_to_base as size
      from public.product_uom_mapping m
      join public.uom_master um on um.id = m.uom_id
     where m.is_active and m.is_default_purchase
     order by m.product_id, m.conversion_to_base desc
  ),
  sell as (
    select distinct on (m.product_id) m.product_id,
           um.code as code, m.conversion_to_base as size
      from public.product_uom_mapping m
      join public.uom_master um on um.id = m.uom_id
     where m.is_active and m.is_default_sales
     order by m.product_id, m.conversion_to_base desc
  )
  select r.product_id, r.variant_id, r.product_name, r.variant_name,
         r.sku, r.brand, r.warehouse_id, r.warehouse_name,
         r.category, r.stock_code, r.display_code, r.decimals,
         r.quantity  / r.per_display,
         r.available / r.per_display,
         r.reserved  / r.per_display,
         r.damaged   / r.per_display,
         (r.expired_flagged + r.expired_by_date) / r.per_display,
         case when p.pack_unit is distinct from r.display_code
               and p.pack_size > r.per_display then p.pack_unit end,
         case when p.pack_unit is distinct from r.display_code
               and p.pack_size > r.per_display then p.pack_size end,
         case when p.pack_unit is distinct from r.display_code
               and p.pack_size > r.per_display then floor(r.quantity / p.pack_size) end,
         case when p.pack_unit is distinct from r.display_code
               and p.pack_size > r.per_display then mod(r.quantity, p.pack_size) end,
         b.code, b.size, s.code, s.size,
         r.batch_number, r.expiry_date, r.past_expiry,
         r.unit_cost, coalesce(r.unit_cost,0) * r.quantity, r.is_known
    from public._stock_rows_resolved(p_distributor_id, p_warehouse_id) r
    left join pack p on p.product_id = r.product_id
    left join buy  b on b.product_id = r.product_id
    left join sell s on s.product_id = r.product_id
   order by r.category, r.brand, r.product_name;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_stock_unknown_units(p_distributor_id uuid, p_warehouse_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(unit text, skus integer, products text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select r.stock_code, count(distinct r.product_id)::integer,
         string_agg(distinct r.product_name, ', ')
    from public._stock_rows_resolved(p_distributor_id, p_warehouse_id) r
   where not r.is_known
   group by r.stock_code;
$function$;
CREATE OR REPLACE FUNCTION public.resolve_movement_type(p_type text, p_qty integer DEFAULT NULL::integer)
 RETURNS TABLE(code text, label text, effect text, family text, is_known boolean)
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
declare
  v_code text := upper(btrim(coalesce(p_type,'')));
  t public.inventory_movement_types%rowtype;
begin
  if v_code = '' then v_code := 'UNKNOWN'; end if;

  select * into t from public.inventory_movement_types m where m.code = v_code;
  if found then
    return query select t.code, t.label, t.effect, t.family, true;
    return;
  end if;

  -- Unknown: say so, and lean on the sign rather than guessing a family.
  return query select v_code,
    initcap(replace(lower(v_code),'_',' ')),
    case when coalesce(p_qty,0) > 0 then 'in'
         when coalesce(p_qty,0) < 0 then 'out'
         else 'internal' end,
    'other', false;
end $function$;
CREATE OR REPLACE FUNCTION public.product_base_unit(p_product_id uuid, p_variant_id uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select coalesce(
    (select nullif(btrim(v.base_unit),'') from public.product_variants v
      where v.id = p_variant_id and v.product_id = p_product_id),
    (select u.code from public.product_uom_mapping m
       join public.uom_master u on u.id = m.uom_id
      where m.product_id = p_product_id and m.is_base and coalesce(m.is_active,true) limit 1),
    (select nullif(btrim(p.base_unit),'') from public.products p where p.id = p_product_id),
    (select nullif(btrim(p.unit),'')      from public.products p where p.id = p_product_id),
    'pcs');
$function$;
CREATE OR REPLACE FUNCTION public._ledger_filtered(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_warehouse_id uuid DEFAULT NULL::uuid, p_product_id uuid DEFAULT NULL::uuid, p_effect text DEFAULT NULL::text, p_family text DEFAULT NULL::text, p_batch text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_include_zero boolean DEFAULT true)
 RETURNS TABLE(id uuid, seq bigint, created_at timestamp with time zone, product_id uuid, variant_id uuid, product_name text, warehouse_id uuid, warehouse_name text, transaction_type text, type_label text, effect text, family text, type_known boolean, movement integer, running_balance integer, base_unit text, unit_category text, display_unit text, per_display numeric, decimals integer, reference_type text, reference_number text, batch_number text, expiry_date date, unit_cost numeric, notes text, created_by uuid, created_by_name text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select t.id, t.seq, t.created_at,
         t.product_id, t.variant_id, t.product_name,
         t.warehouse_id, w.name,
         t.transaction_type, r.label, r.effect, r.family, r.is_known,
         t.balance_qty, t.running_balance,
         bu.code, bu.category,
         coalesce(d.display_code, bu.code),
         coalesce((select coalesce(m.conversion_to_base,1) from public.uom_master m
                    where m.code = coalesce(d.display_code, bu.code)), 1),
         coalesce(d.decimals, 2),
         t.reference_type, t.reference_number, t.batch_number, t.expiry_date,
         t.unit_cost, t.notes, t.created_by, pr.full_name
    from public.distributor_inventory_transactions t
    cross join lateral public.resolve_movement_type(t.transaction_type, t.balance_qty) r
    cross join lateral public.uom_resolve(public.product_base_unit(t.product_id, t.variant_id)) bu
    left join public.uom_category_display d on d.category = bu.category
    left join public.warehouses w on w.id = t.warehouse_id
    left join public.profiles pr on pr.id = t.created_by
   where t.distributor_id = p_distributor_id
     and (p_from         is null or t.created_at >= p_from::timestamptz)
     and (p_to           is null or t.created_at <  (p_to + 1)::timestamptz)
     and (p_warehouse_id is null or t.warehouse_id = p_warehouse_id)
     and (p_product_id   is null or t.product_id   = p_product_id)
     and (p_effect       is null or r.effect       = p_effect)
     and (p_family       is null or r.family       = p_family)
     and (p_batch        is null or t.batch_number = p_batch)
     and (p_include_zero or coalesce(t.balance_qty,0) <> 0)
     and (p_search is null or btrim(p_search) = '' or (
          coalesce(t.product_name,'')      ilike '%'||p_search||'%' or
          coalesce(t.reference_number,'')  ilike '%'||p_search||'%' or
          coalesce(t.batch_number,'')      ilike '%'||p_search||'%' or
          coalesce(t.notes,'')             ilike '%'||p_search||'%' or
          coalesce(r.label,'')             ilike '%'||p_search||'%'));
$function$;
CREATE OR REPLACE FUNCTION public.distributor_ledger_summary(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_warehouse_id uuid DEFAULT NULL::uuid, p_product_id uuid DEFAULT NULL::uuid, p_effect text DEFAULT NULL::text, p_family text DEFAULT NULL::text, p_batch text DEFAULT NULL::text, p_search text DEFAULT NULL::text)
 RETURNS TABLE(unit_category text, display_unit text, decimals integer, stock_in numeric, stock_out numeric, internal numeric, net numeric, entries integer, products integer, unclassified integer, missing_qty integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select f.unit_category, max(f.display_unit), max(f.decimals),
         coalesce(sum(abs(f.movement)) filter (where f.effect='in'),0)       / max(f.per_display),
         coalesce(sum(abs(f.movement)) filter (where f.effect='out'),0)      / max(f.per_display),
         coalesce(sum(abs(f.movement)) filter (where f.effect='internal'),0) / max(f.per_display),
         (coalesce(sum(abs(f.movement)) filter (where f.effect='in'),0)
        - coalesce(sum(abs(f.movement)) filter (where f.effect='out'),0))    / max(f.per_display),
         count(*)::integer,
         count(distinct f.product_id)::integer,
         count(*) filter (where not f.type_known)::integer,
         count(*) filter (where f.movement is null)::integer
    from public._ledger_filtered(p_distributor_id, p_from, p_to, p_warehouse_id,
                                 p_product_id, p_effect, p_family, p_batch, p_search) f
   group by f.unit_category
   order by f.unit_category;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_ledger_page(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_warehouse_id uuid DEFAULT NULL::uuid, p_product_id uuid DEFAULT NULL::uuid, p_effect text DEFAULT NULL::text, p_family text DEFAULT NULL::text, p_batch text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_before_seq bigint DEFAULT NULL::bigint)
 RETURNS TABLE(id uuid, seq bigint, created_at timestamp with time zone, product_id uuid, variant_id uuid, product_name text, warehouse_id uuid, warehouse_name text, transaction_type text, type_label text, effect text, family text, type_known boolean, movement integer, running_balance integer, base_unit text, unit_category text, display_unit text, per_display numeric, decimals integer, reference_type text, reference_number text, batch_number text, expiry_date date, unit_cost numeric, notes text, created_by uuid, created_by_name text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select f.*
    from public._ledger_filtered(p_distributor_id, p_from, p_to, p_warehouse_id,
                                 p_product_id, p_effect, p_family, p_batch, p_search) f
   where p_before_seq is null or f.seq < p_before_seq
   order by f.seq desc
   limit least(greatest(coalesce(p_limit,50),1), 500);
$function$;
CREATE OR REPLACE FUNCTION public.distributor_ledger_filter_options(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'warehouses', coalesce((select jsonb_agg(distinct jsonb_build_object('id',f.warehouse_id,'name',f.warehouse_name))
                              from public._ledger_filtered(p_distributor_id,p_from,p_to) f
                             where f.warehouse_id is not null),'[]'::jsonb),
    'products',   coalesce((select jsonb_agg(distinct jsonb_build_object('id',f.product_id,'name',f.product_name))
                              from public._ledger_filtered(p_distributor_id,p_from,p_to) f
                             where f.product_id is not null),'[]'::jsonb),
    'families',   coalesce((select jsonb_agg(distinct jsonb_build_object('family',f.family,'effect',f.effect))
                              from public._ledger_filtered(p_distributor_id,p_from,p_to) f),'[]'::jsonb),
    'batches',    coalesce((select jsonb_agg(distinct f.batch_number)
                              from public._ledger_filtered(p_distributor_id,p_from,p_to) f
                             where f.batch_number is not null),'[]'::jsonb)
  );
$function$;
CREATE OR REPLACE FUNCTION public.build_stock_baseline(p_distributor_id uuid, p_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_rows integer;
begin
  insert into public.distributor_stock_snapshots (
    distributor_id, warehouse_id, product_id, variant_key, snapshot_date,
    closing_qty, damaged_qty, expired_qty, reserved_qty, last_seq, is_baseline)
  select i.distributor_id, i.warehouse_id, i.product_id, i.variant_key, p_date,
         i.quantity, coalesce(i.damaged_quantity,0), coalesce(i.expired_quantity,0),
         coalesce(i.reserved_quantity,0),
         (select max(t.seq) from public.distributor_inventory_transactions t
           where t.distributor_id = i.distributor_id
             and t.warehouse_id   = i.warehouse_id
             and t.product_id     = i.product_id
             and t.created_at     < (p_date + 1)::timestamptz),
         true
    from public.distributor_inventory i
   where i.distributor_id = p_distributor_id
     and i.warehouse_id is not null and i.product_id is not null
  on conflict (distributor_id, warehouse_id, product_id, variant_key, snapshot_date)
  do update set closing_qty = excluded.closing_qty,
                damaged_qty = excluded.damaged_qty,
                expired_qty = excluded.expired_qty,
                reserved_qty= excluded.reserved_qty,
                last_seq    = excluded.last_seq,
                is_baseline = true, built_at = now();
  get diagnostics v_rows = row_count;
  return jsonb_build_object('success', true, 'snapshot_date', p_date, 'rows', v_rows);
end $function$;
CREATE OR REPLACE FUNCTION public.build_stock_snapshot(p_distributor_id uuid, p_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_prev date; v_rows integer;
begin
  select max(snapshot_date) into v_prev
    from public.distributor_stock_snapshots
   where distributor_id = p_distributor_id and snapshot_date < p_date;

  if v_prev is null then
    return public.build_stock_baseline(p_distributor_id, p_date);
  end if;

  insert into public.distributor_stock_snapshots (
    distributor_id, warehouse_id, product_id, variant_key, snapshot_date,
    closing_qty, damaged_qty, expired_qty, reserved_qty, last_seq, is_baseline)
  select p_distributor_id, k.warehouse_id, k.product_id, k.variant_key, p_date,
         coalesce(s.closing_qty,0) + coalesce(d.delta,0),
         coalesce(s.damaged_qty,0), coalesce(s.expired_qty,0), coalesce(s.reserved_qty,0),
         greatest(coalesce(d.last_seq,0), coalesce(s.last_seq,0)), false
    from (
      select warehouse_id, product_id, variant_key
        from public.distributor_stock_snapshots
       where distributor_id = p_distributor_id and snapshot_date = v_prev
      union
      select t.warehouse_id, t.product_id,
             coalesce(t.variant_id,'00000000-0000-0000-0000-000000000000'::uuid)
        from public.distributor_inventory_transactions t
       where t.distributor_id = p_distributor_id
         and t.created_at < (p_date + 1)::timestamptz
         and t.warehouse_id is not null and t.product_id is not null
    ) k
    left join public.distributor_stock_snapshots s
      on s.distributor_id = p_distributor_id and s.snapshot_date = v_prev
     and s.warehouse_id = k.warehouse_id and s.product_id = k.product_id
     and s.variant_key = k.variant_key
    left join lateral (
      select sum(t.balance_qty) as delta, max(t.seq) as last_seq
        from public.distributor_inventory_transactions t
        join public.inventory_movement_types m
          on m.code = upper(btrim(coalesce(t.transaction_type,'UNKNOWN')))
       where t.distributor_id = p_distributor_id
         and t.warehouse_id = k.warehouse_id and t.product_id = k.product_id
         and coalesce(t.variant_id,'00000000-0000-0000-0000-000000000000'::uuid) = k.variant_key
         and m.affects_balance
         and t.seq > coalesce(s.last_seq, 0)
         and t.created_at < (p_date + 1)::timestamptz
    ) d on true
  on conflict (distributor_id, warehouse_id, product_id, variant_key, snapshot_date)
  do update set closing_qty = excluded.closing_qty, last_seq = excluded.last_seq,
                built_at = now();
  get diagnostics v_rows = row_count;
  return jsonb_build_object('success', true, 'snapshot_date', p_date,
                            'from', v_prev, 'rows', v_rows);
end $function$;
CREATE OR REPLACE FUNCTION public.distributor_stock_as_on(p_distributor_id uuid, p_date date, p_warehouse_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(warehouse_id uuid, warehouse_name text, product_id uuid, product_name text, variant_key uuid, closing_qty numeric, display_unit text, decimals integer, closing_display numeric, basis_date date, movements_replayed integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with basis as (
    select max(snapshot_date) d from public.distributor_stock_snapshots
     where distributor_id = p_distributor_id and snapshot_date <= p_date
  ),
  base as (
    select s.warehouse_id, s.product_id, s.variant_key, s.closing_qty, s.last_seq
      from public.distributor_stock_snapshots s, basis
     where s.distributor_id = p_distributor_id and s.snapshot_date = basis.d
  ),
  keys as (
    select warehouse_id, product_id, variant_key from base
    union
    select t.warehouse_id, t.product_id,
           coalesce(t.variant_id,'00000000-0000-0000-0000-000000000000'::uuid)
      from public.distributor_inventory_transactions t
     where t.distributor_id = p_distributor_id
       and t.created_at < (p_date + 1)::timestamptz
       and t.warehouse_id is not null and t.product_id is not null
  ),
  merged as (
    select k.warehouse_id wh, k.product_id pid, k.variant_key vk,
           coalesce(b.closing_qty,0) + coalesce(mv.delta,0) qty,
           coalesce(mv.n,0) n
      from keys k
      left join base b on b.warehouse_id=k.warehouse_id
        and b.product_id=k.product_id and b.variant_key=k.variant_key
      left join lateral (
        select sum(t.balance_qty) delta, count(*)::integer n
          from public.distributor_inventory_transactions t
          join public.inventory_movement_types m
            on m.code = upper(btrim(coalesce(t.transaction_type,'UNKNOWN')))
         where t.distributor_id = p_distributor_id and m.affects_balance
           and t.warehouse_id = k.warehouse_id and t.product_id = k.product_id
           and coalesce(t.variant_id,'00000000-0000-0000-0000-000000000000'::uuid) = k.variant_key
           and t.seq > coalesce(b.last_seq, 0)
           and t.created_at < (p_date + 1)::timestamptz
      ) mv on true
  )
  select m.wh, w.name, m.pid, p.name, m.vk, m.qty,
         coalesce(dd.display_code, u.code), coalesce(dd.decimals,2),
         m.qty / coalesce((select coalesce(x.conversion_to_base,1) from public.uom_master x
                            where x.code = coalesce(dd.display_code,u.code)),1),
         (select d from basis), m.n
    from merged m
    left join public.warehouses w on w.id = m.wh
    left join public.products p on p.id = m.pid
    cross join lateral public.uom_resolve(
      public.product_base_unit(m.pid,
        nullif(m.vk,'00000000-0000-0000-0000-000000000000'::uuid))) u
    left join public.uom_category_display dd on dd.category = u.category
   where (p_warehouse_id is null or m.wh = p_warehouse_id)
     and m.qty <> 0
   order by w.name, p.name;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_stock_drift(p_distributor_id uuid)
 RETURNS TABLE(warehouse_name text, product_name text, shelf_qty integer, replayed_qty numeric, drift numeric, movements integer, since date)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with basis as (
    select max(snapshot_date) d from public.distributor_stock_snapshots
     where distributor_id = p_distributor_id
  )
  select w.name, i.product_name, i.quantity,
         coalesce(s.closing_qty,0) + coalesce(mv.delta,0),
         i.quantity - (coalesce(s.closing_qty,0) + coalesce(mv.delta,0)),
         coalesce(mv.n,0), (select d from basis)
    from public.distributor_inventory i
    left join public.warehouses w on w.id = i.warehouse_id
    left join public.distributor_stock_snapshots s
      on s.distributor_id = i.distributor_id and s.warehouse_id = i.warehouse_id
     and s.product_id = i.product_id and s.variant_key = i.variant_key
     and s.snapshot_date = (select d from basis)
    left join lateral (
      select sum(t.balance_qty) delta, count(*)::integer n
        from public.distributor_inventory_transactions t
        join public.inventory_movement_types m
          on m.code = upper(btrim(coalesce(t.transaction_type,'UNKNOWN')))
       where t.distributor_id = i.distributor_id and t.warehouse_id = i.warehouse_id
         and t.product_id = i.product_id and m.affects_balance
         and coalesce(t.variant_id,'00000000-0000-0000-0000-000000000000'::uuid) = i.variant_key
         and t.seq > coalesce(s.last_seq, 0)
    ) mv on true
   where i.distributor_id = p_distributor_id
     and i.quantity <> (coalesce(s.closing_qty,0) + coalesce(mv.delta,0))
   order by abs(i.quantity - (coalesce(s.closing_qty,0) + coalesce(mv.delta,0))) desc;
$function$;
CREATE OR REPLACE FUNCTION public.stock_adjustment_report(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_warehouse_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
with posted as (
  select a.id, a.adjustment_number, a.warehouse_id, a.posted_at,
         a.created_by, a.approved_by, a.reversed_at, a.reversal_of,
         r.code as reason_code, r.label as reason_label,
         w.name as warehouse_name,
         it.product_id, it.product_name, it.adjustment_qty, it.total_value,
         u.category as unit_category,
         coalesce(d.display_code, u.code) as display_unit,
         coalesce(d.decimals, 2) as decimals,
         coalesce((select coalesce(m.conversion_to_base,1) from public.uom_master m
                    where m.code = coalesce(d.display_code, u.code)), 1) as per_display
    from public.stock_adjustments a
    join public.stock_adjustment_items it on it.adjustment_id = a.id
    left join public.stock_adjustment_reasons r on r.id = a.reason_id
    left join public.warehouses w on w.id = a.warehouse_id
    cross join lateral public.uom_resolve(
      public.product_base_unit(it.product_id, it.variant_id)) u
    left join public.uom_category_display d on d.category = u.category
   where a.distributor_id = p_distributor_id
     and a.status in ('posted','reversed')   -- both halves of a correction
     and a.posted_at is not null
     and (p_from is null or a.posted_at >= p_from::timestamptz)
     and (p_to   is null or a.posted_at <  (p_to + 1)::timestamptz)
     and (p_warehouse_id is null or a.warehouse_id = p_warehouse_id)
),
pending as (
  select a.adjustment_number, a.status, a.required_level,
         extract(day from now() - a.submitted_at)::integer as days_waiting
    from public.stock_adjustments a
   where a.distributor_id = p_distributor_id
     and a.status in ('submitted','under_review')
     and (p_warehouse_id is null or a.warehouse_id = p_warehouse_id)
)
select jsonb_build_object(
  'by_reason', coalesce((
    select jsonb_agg(x order by x->>'reason_label')
      from (select jsonb_build_object(
              'reason_code', reason_code, 'reason_label', reason_label,
              'unit_category', unit_category, 'display_unit', max(display_unit),
              'decimals', max(decimals),
              'documents', count(distinct id), 'lines', count(*),
              'qty_out', coalesce(sum(abs(adjustment_qty)) filter (where adjustment_qty < 0),0) / max(per_display),
              'qty_in',  coalesce(sum(adjustment_qty) filter (where adjustment_qty > 0),0) / max(per_display),
              'net_out', (coalesce(sum(abs(adjustment_qty)) filter (where adjustment_qty < 0),0)
                        - coalesce(sum(adjustment_qty) filter (where adjustment_qty > 0),0)) / max(per_display),
              'value', coalesce(sum(abs(coalesce(total_value,0))),0),
              'lines_without_cost', count(*) filter (where total_value is null)) as x
              from posted group by reason_code, reason_label, unit_category) s
  ), '[]'::jsonb),

  'by_product', coalesce((
    select jsonb_agg(x order by (x->>'net_out')::numeric desc nulls last)
      from (select jsonb_build_object(
              'product_id', product_id, 'product_name', product_name,
              'unit_category', unit_category, 'display_unit', max(display_unit),
              'decimals', max(decimals), 'documents', count(distinct id),
              'qty_out', coalesce(sum(abs(adjustment_qty)) filter (where adjustment_qty < 0),0) / max(per_display),
              'qty_in',  coalesce(sum(adjustment_qty) filter (where adjustment_qty > 0),0) / max(per_display),
              'net_out', (coalesce(sum(abs(adjustment_qty)) filter (where adjustment_qty < 0),0)
                        - coalesce(sum(adjustment_qty) filter (where adjustment_qty > 0),0)) / max(per_display),
              'value', coalesce(sum(abs(coalesce(total_value,0))),0)) as x
              from posted group by product_id, product_name, unit_category
             limit 50) s
  ), '[]'::jsonb),

  'by_warehouse', coalesce((
    select jsonb_agg(x order by x->>'warehouse_name')
      from (select jsonb_build_object(
              'warehouse_id', warehouse_id, 'warehouse_name', warehouse_name,
              'unit_category', unit_category, 'display_unit', max(display_unit),
              'decimals', max(decimals), 'documents', count(distinct id),
              'qty_out', coalesce(sum(abs(adjustment_qty)) filter (where adjustment_qty < 0),0) / max(per_display),
              'net_out', (coalesce(sum(abs(adjustment_qty)) filter (where adjustment_qty < 0),0)
                        - coalesce(sum(adjustment_qty) filter (where adjustment_qty > 0),0)) / max(per_display)) as x
              from posted group by warehouse_id, warehouse_name, unit_category) s
  ), '[]'::jsonb),

  'by_month', coalesce((
    select jsonb_agg(x order by x->>'month')
      from (select jsonb_build_object(
              'month', to_char(date_trunc('month', posted_at), 'YYYY-MM'),
              'unit_category', unit_category, 'display_unit', max(display_unit),
              'decimals', max(decimals), 'documents', count(distinct id),
              'net_out', (coalesce(sum(abs(adjustment_qty)) filter (where adjustment_qty < 0),0)
                        - coalesce(sum(adjustment_qty) filter (where adjustment_qty > 0),0)) / max(per_display),
              'value', coalesce(sum(abs(coalesce(total_value,0))),0)) as x
              from posted group by date_trunc('month', posted_at), unit_category) s
  ), '[]'::jsonb),

  'by_person', coalesce((
    select jsonb_agg(x order by (x->>'raised')::int desc)
      from (select jsonb_build_object(
              'user_id', uid, 'name', max(nm),
              'raised',   count(*) filter (where kind = 'raised'),
              'approved', count(*) filter (where kind = 'approved')) as x
              from (
                select distinct p.id, 'raised'::text kind, p.created_by uid, pr.full_name nm
                  from posted p left join public.profiles pr on pr.id = p.created_by
                 where p.created_by is not null
                union all
                select distinct p.id, 'approved', p.approved_by, pr.full_name
                  from posted p left join public.profiles pr on pr.id = p.approved_by
                 where p.approved_by is not null) z
             group by uid) s
  ), '[]'::jsonb),

  'pending_ageing', coalesce((
    select jsonb_agg(jsonb_build_object(
             'adjustment_number', adjustment_number, 'status', status,
             'required_level', required_level, 'days_waiting', days_waiting)
           order by days_waiting desc) from pending
  ), '[]'::jsonb),

  'reversals', (
    select jsonb_build_object(
      'reversed_documents', count(*) filter (where reversed_at is not null),
      'reversal_documents', count(*) filter (where reversal_of is not null))
      from (select distinct id, reversed_at, reversal_of from posted) q),

  'totals', (
    select jsonb_build_object(
      'documents', count(distinct id), 'lines', count(*),
      'lines_without_cost', count(*) filter (where total_value is null),
      'value_is_partial', count(*) filter (where total_value is null) > 0)
      from posted)
);
$function$;
CREATE OR REPLACE FUNCTION public.distributor_stock_movement(p_distributor_id uuid, p_from date, p_to date, p_warehouse_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_only_moved boolean DEFAULT false, p_limit integer DEFAULT 200, p_offset integer DEFAULT 0)
 RETURNS TABLE(product_id uuid, product_name text, unit text, opening numeric, received numeric, dispatched numeric, transfer_in numeric, transfer_out numeric, to_van numeric, from_van numeric, written_off numeric, adjusted numeric, closing numeric, rebased numeric, entries integer, unit_changed boolean, warehouses integer, total_rows bigint)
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
  tx as (
    select t.*
    from distributor_inventory_transactions t
    where t.distributor_id = p_distributor_id
      and t.product_id is not null
      and (p_warehouse_id is null or t.warehouse_id = p_warehouse_id)
      and (select ok from allowed)
  ),
  prod_ids as (select distinct t.product_id from tx t),

  -- One balance stream per (product, warehouse). This is the grain the
  -- running balance is actually written at.
  open_stream as (
    select distinct on (t.product_id, t.warehouse_id)
           t.product_id, t.warehouse_id, t.running_balance, t.unit
    from tx t
    where t.created_at < p_from::timestamptz
    order by t.product_id, t.warehouse_id, t.seq desc
  ),
  close_stream as (
    select distinct on (t.product_id, t.warehouse_id)
           t.product_id, t.warehouse_id, t.running_balance, t.unit
    from tx t
    where t.created_at < (p_to + 1)::timestamptz
    order by t.product_id, t.warehouse_id, t.seq desc
  ),
  opening as (
    select s.product_id,
           sum(s.running_balance)::numeric as bal,
           count(distinct s.unit)::integer as units,
           max(s.unit)                     as unit
    from open_stream s group by s.product_id
  ),
  closing as (
    select s.product_id,
           sum(s.running_balance)::numeric as bal,
           count(*)::integer               as warehouses,
           count(distinct s.unit)::integer as units,
           max(s.unit)                     as unit
    from close_stream s group by s.product_id
  ),

  -- What moved inside the window. Every transaction type reaches a bucket:
  -- the last one is an ELSE, not a list.
  moves as (
    select t.product_id,
           max(t.unit)        as unit,
           count(*)::integer  as entries,
           coalesce(sum(t.balance_qty) filter (
             where t.transaction_type in
               ('GRN','inward','primary_order','OPENING_STOCK')), 0) as received,
           coalesce(sum(t.balance_qty) filter (
             where t.transaction_type = 'DISPATCH'), 0)              as dispatched,
           coalesce(sum(t.balance_qty) filter (
             where t.transaction_type = 'TRANSFER_IN'), 0)           as transfer_in,
           coalesce(sum(t.balance_qty) filter (
             where t.transaction_type = 'TRANSFER_OUT'), 0)          as transfer_out,
           coalesce(sum(t.balance_qty) filter (
             where t.transaction_type = 'VAN_LOADOUT'), 0)           as to_van,
           coalesce(sum(t.balance_qty) filter (
             where t.transaction_type = 'VAN_SETTLE'), 0)            as from_van,
           coalesce(sum(t.balance_qty) filter (
             where t.transaction_type in ('MARK_DAMAGED','MARK_EXPIRED')), 0) as written_off,
           coalesce(sum(t.balance_qty) filter (
             where t.transaction_type is null
                or t.transaction_type not in
                   ('GRN','inward','primary_order','OPENING_STOCK','DISPATCH',
                    'TRANSFER_IN','TRANSFER_OUT','VAN_LOADOUT','VAN_SETTLE',
                    'MARK_DAMAGED','MARK_EXPIRED')), 0)              as adjusted,
           coalesce(sum(t.balance_qty), 0)                           as net
    from tx t
    where t.created_at >= p_from::timestamptz
      and t.created_at <  (p_to + 1)::timestamptz
    group by t.product_id
  ),

  -- Resolved in one pass rather than a correlated subquery per row.
  last_name as (
    select distinct on (t.product_id) t.product_id, t.product_name
    from tx t
    where t.product_name is not null
    order by t.product_id, t.seq desc
  ),

  base as (
    select p.product_id,
           coalesce(ln.product_name, pr.name, 'Unnamed product') as product_name,
           coalesce(c.unit, m.unit, o.unit)                      as unit,
           coalesce(o.bal, 0)::numeric                           as opening,
           coalesce(m.received, 0)::numeric                      as received,
           coalesce(m.dispatched, 0)::numeric                    as dispatched,
           coalesce(m.transfer_in, 0)::numeric                   as transfer_in,
           coalesce(m.transfer_out, 0)::numeric                  as transfer_out,
           coalesce(m.to_van, 0)::numeric                        as to_van,
           coalesce(m.from_van, 0)::numeric                      as from_van,
           coalesce(m.written_off, 0)::numeric                   as written_off,
           coalesce(m.adjusted, 0)::numeric                      as adjusted,
           coalesce(c.bal, o.bal, 0)::numeric                    as closing,
           (coalesce(c.bal, o.bal, 0)
             - coalesce(o.bal, 0)
             - coalesce(m.net, 0))::numeric                      as rebased,
           coalesce(m.entries, 0)                                as entries,
           -- Not comparable if the unit changed between the two ends, or if
           -- the product is held in different units in different warehouses.
           (coalesce(o.units, 0) > 1
            or coalesce(c.units, 0) > 1
            or (o.unit is not null and c.unit is not null and o.unit <> c.unit)) as unit_changed,
           coalesce(c.warehouses, 0)                             as warehouses
    from prod_ids p
    left join opening   o  on o.product_id  = p.product_id
    left join closing   c  on c.product_id  = p.product_id
    left join moves     m  on m.product_id  = p.product_id
    left join last_name ln on ln.product_id = p.product_id
    left join products  pr on pr.id         = p.product_id
    where (coalesce(o.bal, 0) <> 0 or m.product_id is not null)
      and (p_only_moved is not true or coalesce(m.entries, 0) > 0)
      and (p_search is null or p_search = ''
           or coalesce(ln.product_name, pr.name, '') ilike '%' || p_search || '%')
  )
  select b.product_id, b.product_name, b.unit,
         b.opening, b.received, b.dispatched, b.transfer_in, b.transfer_out,
         b.to_van, b.from_van, b.written_off, b.adjusted,
         b.closing, b.rebased, b.entries, b.unit_changed, b.warehouses,
         count(*) over ()::bigint as total_rows
  from base b
  order by b.product_name, b.product_id
  limit  greatest(coalesce(p_limit, 200), 1)
  offset greatest(coalesce(p_offset, 0), 0);
$function$;
CREATE OR REPLACE FUNCTION public.distributor_stock_movement_totals(p_distributor_id uuid, p_from date, p_to date, p_warehouse_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_only_moved boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with r as (
    select *, coalesce(nullif(public.norm_stock_unit(unit), ''), 'units') as u
    from public.distributor_stock_movement(
      p_distributor_id, p_from, p_to, p_warehouse_id, p_search, p_only_moved,
      2147483647, 0)
  ),
  -- Every movement bucket, one row each, so In and Out are split the same way
  -- for all of them. `rebased` is deliberately absent: it is the correction
  -- that explains the balance, not a movement of goods.
  parts as (
    select r.u,
           b.key,
           b.ord,
           sum(greatest(b.val, 0))      as qty_in,
           sum(abs(least(b.val, 0)))    as qty_out
    from r
    cross join lateral (values
      ('Received',      1, r.received),
      ('Dispatched',    2, r.dispatched),
      ('Transfer in',   3, r.transfer_in),
      ('Transfer out',  4, r.transfer_out),
      ('To van',        5, r.to_van),
      ('Back from van', 6, r.from_van),
      ('Written off',   7, r.written_off),
      ('Adjusted',      8, r.adjusted)
    ) as b(key, ord, val)
    group by r.u, b.key, b.ord
  ),
  per_unit as (
    select r.u                                       as unit,
           sum(r.opening)                            as opening,
           sum(r.closing)                            as closing,
           count(*)                                  as products,
           sum(r.entries)                            as entries,
           (select coalesce(sum(p.qty_in), 0)  from parts p where p.u = r.u) as qty_in,
           (select coalesce(sum(p.qty_out), 0) from parts p where p.u = r.u) as qty_out,
           (select coalesce(jsonb_agg(jsonb_build_object('label', p.key, 'qty', p.qty_in)
                              order by p.ord), '[]'::jsonb)
              from parts p where p.u = r.u and p.qty_in > 0)                 as in_parts,
           (select coalesce(jsonb_agg(jsonb_build_object('label', p.key, 'qty', p.qty_out)
                              order by p.ord), '[]'::jsonb)
              from parts p where p.u = r.u and p.qty_out > 0)                as out_parts
    from r group by r.u
  )
  select jsonb_build_object(
    'products',  (select count(*) from r),
    'entries',   (select coalesce(sum(entries), 0) from r),
    'units',     (select coalesce(jsonb_agg(jsonb_build_object(
                     'unit', unit, 'opening', opening, 'closing', closing,
                     'in', qty_in, 'out', qty_out, 'products', products,
                     'entries', entries,
                     'in_parts', in_parts, 'out_parts', out_parts)
                     order by unit), '[]'::jsonb) from per_unit),
    'flags',     jsonb_build_object(
                   'negative',     (select count(*) from r where closing < 0),
                   'rebased',      (select count(*) from r where rebased <> 0),
                   'unit_changed', (select count(*) from r where unit_changed))
  );
$function$;
CREATE OR REPLACE FUNCTION public.norm_stock_unit(p_unit text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case lower(btrim(coalesce(p_unit, '')))
    when ''           then ''
    when 'gram'       then 'g'
    when 'grams'      then 'g'
    when 'g'          then 'g'
    when 'kg'         then 'kg'
    when 'kgs'        then 'kg'
    when 'kilogram'   then 'kg'
    when 'kilograms'  then 'kg'
    when 'pcs'        then 'pcs'
    when 'pc'         then 'pcs'
    when 'piece'      then 'pcs'
    when 'pieces'     then 'pcs'
    else lower(btrim(p_unit))
  end;
$function$;
CREATE OR REPLACE FUNCTION public.gate_audience_for(p_user_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when exists (select 1 from user_profiles up where up.user_id = p_user_id) then 'app'
    when exists (select 1 from distributor_users du
                  where du.auth_user_id = p_user_id and du.is_active is true) then 'portal'
    else 'app'
  end;
$function$;
CREATE OR REPLACE FUNCTION public.resolve_process_gates(p_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(gate_key text, gate_name text, description text, requirement text, blocks_action text, enforcement text, message text, source text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with me as (select coalesce(p_user_id, auth.uid()) as uid),
  aud as (select public.gate_audience_for((select uid from me)) as a),
  my_role as (
    select up.profile_id as pid from user_profiles up
    where up.user_id = (select uid from me) limit 1
  ),
  my_portal as (
    select du.distributor_id, du.role from distributor_users du
    where du.auth_user_id = (select uid from me) and du.is_active is true limit 1
  ),
  candidates as (
    select g.* from process_gates g
    where g.audience = (select a from aud) or g.audience = 'both'
  ),
  ranked as (
    select c.id as gate_id, o.is_active, o.enforcement, o.scope_type,
           case o.scope_type
             when 'user'        then 1
             when 'role'        then 2
             when 'distributor' then 2
             when 'company'     then 3
             when 'portal_role' then 3
           end as rank
    from candidates c
    join process_gate_overrides o on o.gate_id = c.id
    where (o.scope_type = 'user' and o.scope_id = (select uid from me))
       or (o.scope_type = 'role' and (select a from aud) = 'app'
           and o.scope_id = (select pid from my_role))
       -- One company today, so a company override is company-wide. If the
       -- platform ever holds more than one, this needs the user's own.
       or (o.scope_type = 'company' and (select a from aud) = 'app'
           and o.scope_id in (select id from companies))
       or (o.scope_type = 'distributor' and (select a from aud) = 'portal'
           and o.scope_id = (select distributor_id from my_portal))
       or (o.scope_type = 'portal_role' and (select a from aud) = 'portal'
           and o.scope_key = (select role from my_portal))
  ),
  best as (
    select gate_id,
           (array_remove(array_agg(is_active   order by rank), null))[1] as is_active,
           (array_remove(array_agg(enforcement order by rank), null))[1] as enforcement,
           (array_agg(scope_type order by rank))[1]                      as source
    from ranked group by gate_id
  )
  select c.gate_key, c.gate_name, c.description, c.requirement, c.blocks_action,
         coalesce(b.enforcement, c.enforcement) as enforcement,
         c.message,
         coalesce(b.source, 'default')          as source
  from candidates c
  left join best b on b.gate_id = c.id
  where coalesce(b.is_active, c.is_active) is true
  order by c.sort_order, c.gate_name;
$function$;
CREATE OR REPLACE FUNCTION public.price_book_only_mode()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce((select is_enabled from public.feature_flags
                   where feature_key = 'price_book_only_ordering' limit 1), false);
$function$;
CREATE OR REPLACE FUNCTION public.price_book_targets(p_book_target text, p_wanted text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select p_book_target = 'both'
      or coalesce(p_book_target, 'retailer') = coalesce(p_wanted, 'retailer');
$function$;
CREATE OR REPLACE FUNCTION public.price_unit_factor(p_product_id uuid, p_uom_id uuid, p_label text)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_code text := upper(btrim(replace(coalesce(p_label, ''), '.', '')));
  v_f numeric;
begin
  if p_uom_id is not null then
    select m.conversion_to_base into v_f from public.product_uom_mapping m
     where m.product_id = p_product_id and m.uom_id = p_uom_id and m.is_active limit 1;
    if v_f > 0 then return v_f; end if;
  end if;
  v_code := case
    when v_code in ('KG','KGS','KILOGRAM','KILOGRAMS') then 'KG'
    when v_code in ('G','GM','GMS','GRAM','GRAMS') then 'GRAM'
    when v_code in ('PC','PCS','PIECE','PIECES') then 'PIECE'
    when v_code in ('L','LTR','LITRE','LITRES','LITER','LITERS') then 'LITRE'
    when v_code in ('ML','MILLILITRE','MILLILITER','MILLILITRES','MILLILITERS') then 'ML'
    else v_code end;
  if v_code = '' then return null; end if;

  select m.conversion_to_base into v_f
    from public.product_uom_mapping m join public.uom_master u on u.id = m.uom_id
   where m.product_id = p_product_id and m.is_active
     and (upper(u.code) = v_code or upper(u.name) = v_code)
   order by (upper(u.code) = v_code) desc limit 1;
  if v_f > 0 then return v_f; end if;

  -- KG/GRAM and LITRE/ML are fixed ratios even when only one is set up.
  select case when v_code in ('KG','LITRE') then m.conversion_to_base * 1000
              else m.conversion_to_base / 1000 end into v_f
    from public.product_uom_mapping m join public.uom_master u on u.id = m.uom_id
   where m.product_id = p_product_id and m.is_active
     and upper(u.code) = case v_code when 'KG' then 'GRAM' when 'GRAM' then 'KG'
                                     when 'LITRE' then 'ML' when 'ML' then 'LITRE' end
   limit 1;
  return case when v_f > 0 then v_f end;
end $function$;
CREATE OR REPLACE FUNCTION public.price_basis_factor(p_product_id uuid, p_variant_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_basis uuid; v_base text; v_f numeric;
begin
  select coalesce((select v.price_basis_uom_id from public.product_variants v where v.id = p_variant_id),
                  p.price_basis_uom_id), coalesce(p.base_unit, p.unit)
    into v_basis, v_base from public.products p where p.id = p_product_id;
  if v_basis is not null then
    v_f := public.price_unit_factor(p_product_id, v_basis, null);
    if v_f is not null then return v_f; end if;
  end if;
  select m.conversion_to_base into v_f from public.product_uom_mapping m
   where m.product_id = p_product_id and m.is_active and m.is_price_basis limit 1;
  if v_f > 0 then return v_f; end if;
  -- Weight products are priced per KG even when their base unit is the gram.
  return public.price_unit_factor(p_product_id, null,
    case when upper(btrim(coalesce(v_base,''))) in ('G','GM','GMS','GRAM','GRAMS') then 'KG' else v_base end);
end $function$;
CREATE OR REPLACE FUNCTION public.winning_price_book_for_retailer(p_retailer_id uuid, p_user_id uuid DEFAULT NULL::uuid, p_on date DEFAULT NULL::date, p_target text DEFAULT 'retailer'::text)
 RETURNS TABLE(id uuid, name text, version integer, currency text, matched_on text, score integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_on date := coalesce(p_on, (now() at time zone 'Asia/Kolkata')::date);
  v_base text; v_ccy text; r public.retailers%rowtype;
  v_zone text; v_region text; v_dcat text; v_user uuid;
begin
  select coalesce(c.base_currency, 'INR') into v_base from public.companies c limit 1;
  v_base := coalesce(v_base, 'INR');
  v_ccy := coalesce(public.resolve_retailer_currency(p_retailer_id), v_base);
  select * into r from public.retailers x where x.id = p_retailer_id;
  -- An order placed by the shop itself is saved under its salesperson.
  v_user := coalesce(p_user_id, r.owner_id, r.user_id);
  select t.zone, t.region into v_zone, v_region from public.territories t where t.id = r.territory_id;
  select coalesce(dt.code, dt.name, d.parent_type) into v_dcat
    from public.distributors d left join public.distributor_types dt on dt.id = d.type_id
   where d.id = r.distributor_id;

  return query
  select pb.id, pb.name, pb.version, v_ccy, s.matched_on, s.score
  from public.price_books pb
  cross join lateral (
    select x.score, x.matched_on from (values
      (130, 'retailer',             pb.retailer_id = p_retailer_id),
      (120, 'user',                 pb.user_id = v_user),
      (110, 'beat',                 pb.beat_id = r.beat_id::text),
      (100, 'territory',            pb.territory_id::text = r.territory_id::text),
      ( 95, 'city',                 pb.city = r.city),
      ( 90, 'district',             pb.district = r.district),
      ( 80, 'state',                pb.state = r.state),
      ( 70, 'region',               pb.region = v_region),
      ( 60, 'zone',                 pb.zone = v_zone),
      ( 55, 'retail_type',          pb.retail_type = r.retail_type),
      ( 45, 'retailer_category',    pb.retailer_category = r.category),
      ( 30, 'distributor_category', pb.distributor_category = v_dcat),
      ( 20, 'distributor_assignment', exists (select 1 from public.distributor_price_books a
              where a.price_book_id = pb.id and a.distributor_id = r.distributor_id and coalesce(a.is_active, true))),
      ( 10, 'currency_standard',    coalesce(pb.is_standard, false))
    ) x(score, matched_on, hit)
    where x.hit order by x.score desc limit 1
  ) s
  where coalesce(pb.is_active, true)
    and public.price_book_targets(pb.target_type, p_target)
    and coalesce(pb.currency, v_base) = v_ccy
    and (pb.effective_from is null or pb.effective_from <= v_on)
    and (pb.effective_to   is null or pb.effective_to   >= v_on)
    and (pb.retailer_id          is null or pb.retailer_id = p_retailer_id)
    and (pb.user_id              is null or pb.user_id = v_user)
    and (pb.beat_id              is null or pb.beat_id = r.beat_id::text)
    and (pb.city                 is null or pb.city = r.city)
    and (pb.district             is null or pb.district = r.district)
    and (pb.state                is null or pb.state = r.state)
    and (pb.region               is null or pb.region = v_region)
    and (pb.zone                 is null or pb.zone = v_zone)
    and (pb.retail_type          is null or pb.retail_type = r.retail_type)
    and (pb.retailer_category    is null or pb.retailer_category = r.category)
    and (pb.distributor_category is null or pb.distributor_category = v_dcat)
    and (pb.territory_id is null or pb.territory_id::text = r.territory_id::text
         or coalesce(pb.apply_to_all_territories, false))
  order by s.score desc, (pb.target_type = p_target) desc, pb.is_auto_standard,
           (pb.effective_to is not null) desc, pb.effective_from desc nulls last, pb.created_at desc, pb.id
  limit 1;
end $function$;
REVOKE ALL ON FUNCTION public.winning_price_book_for_retailer(p_retailer_id uuid, p_user_id uuid, p_on date, p_target text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.winning_price_book_for_retailer(p_retailer_id uuid, p_user_id uuid, p_on date, p_target text) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.winning_price_book_for_distributor(p_distributor_id uuid, p_on date DEFAULT NULL::date)
 RETURNS TABLE(id uuid, name text, version integer, currency text, matched_on text, score integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_on date := coalesce(p_on, (now() at time zone 'Asia/Kolkata')::date);
  v_base text; v_ccy text; v_terr text; v_state text; v_zone text; v_region text; v_dcat text;
begin
  select coalesce(c.base_currency, 'INR') into v_base from public.companies c limit 1;
  v_base := coalesce(v_base, 'INR');
  select coalesce(d.currency, v_base), d.territory_id::text, d.state, t.zone, t.region,
         coalesce(dt.code, dt.name, d.parent_type)
    into v_ccy, v_terr, v_state, v_zone, v_region, v_dcat
    from public.distributors d
    left join public.distributor_types dt on dt.id = d.type_id
    left join public.territories t on t.id = d.territory_id
   where d.id = p_distributor_id;
  v_ccy := coalesce(v_ccy, v_base);

  return query
  select pb.id, pb.name, pb.version, v_ccy, s.matched_on, s.score
  from public.price_books pb
  cross join lateral (
    select exists (select 1 from public.distributor_price_books a
                   where a.price_book_id = pb.id and a.distributor_id = p_distributor_id
                     and coalesce(a.is_active, true)) as assigned
  ) a
  cross join lateral (
    select x.score, x.matched_on from (values
      (100, 'distributor_assignment', a.assigned),
      ( 50, 'distributor_category',   pb.distributor_category = v_dcat),
      ( 40, 'territory',              pb.territory_id::text = v_terr),
      ( 30, 'state',                  pb.state = v_state),
      ( 25, 'region',                 pb.region = v_region),
      ( 20, 'zone',                   pb.zone = v_zone),
      ( 10, 'currency_standard',      coalesce(pb.is_standard, false))
    ) x(score, matched_on, hit)
    where x.hit order by x.score desc limit 1
  ) s
  where coalesce(pb.is_active, true)
    and public.price_book_targets(pb.target_type, 'distributor')
    and coalesce(pb.currency, v_base) = v_ccy
    and (pb.effective_from is null or pb.effective_from <= v_on)
    and (pb.effective_to   is null or pb.effective_to   >= v_on)
    and (a.assigned or (
          pb.retailer_id is null and pb.user_id is null and pb.beat_id is null
      and (pb.distributor_category is null or pb.distributor_category = v_dcat)
      and (pb.state  is null or pb.state = v_state)
      and (pb.region is null or pb.region = v_region)
      and (pb.zone   is null or pb.zone = v_zone)
      and (pb.territory_id is null or pb.territory_id::text = v_terr
           or coalesce(pb.apply_to_all_territories, false))))
  order by s.score desc, (pb.target_type = 'distributor') desc, pb.is_auto_standard,
           (pb.effective_to is not null) desc, pb.effective_from desc nulls last, pb.created_at desc, pb.id
  limit 1;
end $function$;
REVOKE ALL ON FUNCTION public.winning_price_book_for_distributor(p_distributor_id uuid, p_on date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.winning_price_book_for_distributor(p_distributor_id uuid, p_on date) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.orderable_price_book_rows(p_book_id uuid, p_currency text, p_matched_on text, p_score integer)
 RETURNS TABLE(product_id uuid, variant_id uuid, min_quantity numeric, price numeric, currency text, price_book_id uuid, price_book_name text, matched_on text, score integer, uom_id uuid, uom_code text, conversion_to_base numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select e.product_id, e.variant_id, coalesce(e.min_quantity, 1)::numeric,
         coalesce(e.final_price, e.list_price)::numeric, p_currency,
         pb.id, pb.name, p_matched_on, p_score,
         e.uom_id, coalesce(um.code, e.uom)::text, m.conversion_to_base::numeric
    from public.price_book_entries e
    join public.price_books pb on pb.id = e.price_book_id
    join public.products p on p.id = e.product_id and coalesce(p.is_active, true)
    left join public.product_variants v on v.id = e.variant_id
    left join public.uom_master um on um.id = e.uom_id
    left join public.product_uom_mapping m on m.product_id = e.product_id and m.uom_id = e.uom_id
   where e.price_book_id = p_book_id
     and coalesce(e.is_active, true)
     and (e.variant_id is null or coalesce(v.is_active, true))
     and coalesce(e.final_price, e.list_price) > 0
   order by e.product_id, e.variant_id, e.uom_id, coalesce(e.min_quantity, 1);
$function$;
REVOKE ALL ON FUNCTION public.orderable_price_book_rows(p_book_id uuid, p_currency text, p_matched_on text, p_score integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.orderable_price_book_rows(p_book_id uuid, p_currency text, p_matched_on text, p_score integer) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.get_order_catalogue(p_retailer_id uuid DEFAULT NULL::uuid, p_user_id uuid DEFAULT NULL::uuid, p_distributor_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare b record; v_items jsonb; v_extra jsonb;
begin
  if not public.price_book_only_mode() then
    return jsonb_build_object('strict', false);
  end if;
  if p_distributor_id is not null then
    select * into b from public.winning_price_book_for_distributor(p_distributor_id);
  else
    select * into b from public.winning_price_book_for_retailer(p_retailer_id, p_user_id);
  end if;
  if b.id is null then
    return jsonb_build_object('strict', true, 'book', null, 'items', '[]'::jsonb,
      'message', 'No price book is set up for this customer, so nothing can be ordered. Ask your admin to assign one in Price Books.');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('p', x.product_id, 'v', x.variant_id, 'r', x.rate)), '[]'::jsonb)
    into v_items
  from (
    select distinct on (q.product_id, q.variant_id) q.product_id, q.variant_id,
           case when q.uom_id is null then q.price
                else round(q.price / nullif(q.conversion_to_base, 0)
                     * coalesce(public.price_basis_factor(q.product_id, q.variant_id), q.conversion_to_base), 4)
           end as rate
      from public.orderable_price_book_rows(b.id, b.currency, b.matched_on, b.score) q
     order by q.product_id, q.variant_id, (q.uom_id is null) desc, q.min_quantity
  ) x where x.rate > 0;

  -- Quantity slabs and pack prices, which sit on top of the price above.
  select coalesce(jsonb_agg(jsonb_build_object('p', q.product_id, 'v', q.variant_id, 'q', q.min_quantity,
           'r', q.price, 'u', q.uom_id, 'uc', q.uom_code, 'c', q.conversion_to_base)), '[]'::jsonb)
    into v_extra
    from public.orderable_price_book_rows(b.id, b.currency, b.matched_on, b.score) q
   where q.uom_id is not null or q.min_quantity > 1;

  return jsonb_build_object('strict', true, 'extra', v_extra,
    'book', jsonb_build_object('id', b.id, 'name', b.name, 'version', b.version,
                               'matched_on', b.matched_on, 'currency', b.currency),
    'items', v_items,
    'message', case when jsonb_array_length(v_items) = 0
      then format('The price book "%s" has no active products with a price, so nothing can be ordered. Ask your admin to add products to it.', b.name) end);
end $function$;
CREATE OR REPLACE FUNCTION public.strict_book_price(p_book jsonb, p_product_id uuid, p_variant_id uuid, p_quantity numeric, p_target text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(
    (select jsonb_build_object('price', q.price, 'currency', q.currency, 'source', 'price_book',
              'price_book_id', q.price_book_id, 'price_book_name', q.price_book_name,
              'matched_on', q.matched_on, 'score', q.score, 'min_quantity', q.min_quantity,
              'target_type', coalesce(p_target, 'retailer'))
       from public.orderable_price_book_rows((p_book->>'id')::uuid, p_book->>'currency',
              p_book->>'matched_on', (p_book->>'score')::int) q
      where q.product_id = p_product_id and q.variant_id is not distinct from p_variant_id
        and q.min_quantity <= greatest(coalesce(p_quantity, 1), 1)
      order by (q.uom_id is null) desc, q.min_quantity desc limit 1),
    jsonb_build_object('price', 0, 'currency', coalesce(p_book->>'currency', 'INR'),
      'source', 'not_in_price_book', 'price_book_id', p_book->>'id', 'price_book_name', p_book->>'name',
      'matched_on', 'none', 'score', 0, 'min_quantity', 1, 'target_type', coalesce(p_target, 'retailer')));
$function$;
REVOKE ALL ON FUNCTION public.strict_book_price(p_book jsonb, p_product_id uuid, p_variant_id uuid, p_quantity numeric, p_target text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.strict_book_price(p_book jsonb, p_product_id uuid, p_variant_id uuid, p_quantity numeric, p_target text) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.price_book_line_problem(p_book_id uuid, p_book_name text, p_product_id uuid, p_variant_id uuid, p_product_name text, p_quantity numeric, p_price numeric, p_uom_id uuid, p_uom_code text, p_unit text, p_on date, p_check_price boolean)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_name text; v_active boolean; v_unit numeric; v_basis numeric; v_expected numeric; c record;
  v_found boolean := false;
begin
  select coalesce(v.variant_name, p.name), coalesce(p.is_active, true) and coalesce(v.is_active, true)
    into v_name, v_active
    from public.products p left join public.product_variants v on v.id = p_variant_id
   where p.id = p_product_id;
  v_name := coalesce(nullif(btrim(p_product_name), ''), v_name, 'A product');
  if not coalesce(v_active, false) then
    return format('%s is inactive and cannot be ordered. Remove it and try again.', v_name);
  end if;

  v_unit := coalesce(public.price_unit_factor(p_product_id, p_uom_id, p_uom_code),
                     public.price_unit_factor(p_product_id, null, p_unit));
  v_basis := public.price_basis_factor(p_product_id, p_variant_id);

  for c in
    -- Any slab the quantity qualifies for counts: a cart keeps its price when the
    -- quantity is changed afterwards. A pack the book prices itself only has that price.
    (select 1 as rank, coalesce(e.final_price, e.list_price) as price, e.uom_id, (e.uom_id is not null) as pack
       from (select x.*, case when x.uom_id is not null
                     then public.price_unit_factor(p_product_id, x.uom_id, null) end as holds,
                    min(coalesce(x.min_quantity, 1)) over (partition by x.uom_id) as first_slab,
                    bool_or(x.uom_id is null) over () as has_base
               from public.price_book_entries x
              where x.price_book_id = p_book_id and x.product_id = p_product_id
                and x.variant_id is not distinct from p_variant_id
                and coalesce(x.is_active, true) and coalesce(x.final_price, x.list_price) > 0) e
      where (coalesce(e.min_quantity, 1) <= p_quantity or coalesce(e.min_quantity, 1) = e.first_slab)
        and (e.holds = v_unit or not e.has_base
             or (e.uom_id is null and not exists (select 1 from public.price_book_entries o
                  where o.price_book_id = p_book_id and o.product_id = p_product_id
                    and o.variant_id is not distinct from p_variant_id and o.uom_id is not null
                    and coalesce(o.is_active, true) and coalesce(o.final_price, o.list_price) > 0
                    and public.price_unit_factor(p_product_id, o.uom_id, null) = v_unit))))
    union all
    (select 2, (a.old_values->>'final_price')::numeric,
            coalesce((a.old_values->>'uom_id')::uuid, e.uom_id),
            coalesce((a.old_values->>'uom_id')::uuid, e.uom_id) is not null
       from public.price_book_entry_audit a
       left join public.price_book_entries e on e.id = a.entry_id
      where a.price_book_id = p_book_id and a.product_id = p_product_id
        and a.variant_id is not distinct from p_variant_id
        and a.old_values ? 'final_price'
        -- A changed price stays valid for that day's orders; a removed product stops
        -- at once, and only orders dated before the removal still go through.
        and (a.changed_at at time zone 'Asia/Kolkata')::date >= p_on + (a.action = 'removed')::int)
    order by 1
  loop
    v_found := true;
    if not p_check_price then return null; end if;
    if c.pack then
      v_expected := c.price * coalesce(v_unit / nullif(public.price_unit_factor(p_product_id, c.uom_id, null), 0), 1);
    else
      v_expected := c.price * coalesce(v_unit / nullif(v_basis, 0), 1);
    end if;
    if abs(coalesce(p_price, 0) - v_expected) <= greatest(0.011, v_expected * 0.001) then
      return null;
    end if;
  end loop;

  if not v_found then
    return format('%s is not in the price book "%s", so it cannot be ordered.', v_name, p_book_name);
  end if;
  return format('The price of %s does not match the price book "%s". Refresh the products and try again.', v_name, p_book_name);
end $function$;
REVOKE ALL ON FUNCTION public.price_book_line_problem(p_book_id uuid, p_book_name text, p_product_id uuid, p_variant_id uuid, p_product_name text, p_quantity numeric, p_price numeric, p_uom_id uuid, p_uom_code text, p_unit text, p_on date, p_check_price boolean) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.tg_order_item_from_price_book()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare o public.orders%rowtype; b record; v_problem text; v_price numeric; v_counter boolean;
begin
  if new.sku is null and new.product_id is not null then
    select coalesce((select v.sku from public.product_variants v where v.id = new.variant_id), p.sku)
      into new.sku from public.products p where p.id = new.product_id;
  end if;
  if not public.price_book_only_mode() then return new; end if;

  select * into o from public.orders where id = new.order_id;
  -- A backorder carries forward lines that were already accepted at their price.
  if coalesce(o.is_backorder, false) or o.parent_order_id is not null then return new; end if;
  -- Free goods come from a scheme, not a price book.
  if coalesce(new.rate, 0) = 0 and coalesce(new.total, 0) = 0
     and (new.other_free_product_id is not null or new.category = 'Free Item'
          or coalesce(new.product_name, '') ilike '%(FREE)%') then
    return new;
  end if;
  if new.product_id is null then
    raise exception '% is not linked to a product, so it cannot be ordered.', coalesce(new.product_name, 'A line')
      using errcode = 'check_violation';
  end if;

  select * into b from public.winning_price_book_for_retailer(
    o.retailer_id, coalesce(o.placed_by_user_id, o.user_id), o.order_date);
  if b.id is null then
    raise exception 'No price book is set up for this customer, so the order cannot be placed. Ask your admin to assign one in Price Books.'
      using errcode = 'check_violation';
  end if;

  v_counter := coalesce(o.sales_channel, '') in ('counter', 'event');
  -- original_rate is the price before a scheme or an allowed price edit.
  v_price := coalesce(nullif(new.original_rate, 0),
                      new.rate + coalesce(new.discount_amount, 0) / nullif(new.quantity, 0));
  v_problem := public.price_book_line_problem(b.id, b.name, new.product_id, new.variant_id, new.product_name,
    new.quantity, v_price, new.uom_id, new.uom_code, new.unit, coalesce(o.order_date, current_date), not v_counter);
  -- Some screens send the price already reduced, with the discount beside it.
  if v_problem is not null and new.original_rate is null then
    v_problem := public.price_book_line_problem(b.id, b.name, new.product_id, new.variant_id, new.product_name,
      new.quantity, new.rate, new.uom_id, new.uom_code, new.unit, coalesce(o.order_date, current_date), not v_counter);
  end if;
  if v_problem is not null then
    raise exception '%', v_problem using errcode = 'check_violation';
  end if;

  -- A hand-typed price is only allowed where the company's own settings allow it.
  if not v_counter and new.original_rate is not null and abs(new.rate - new.original_rate) > 0.011
     and coalesce(new.discount_amount, 0) = 0 and coalesce(o.discount_amount, 0) = 0
     and not coalesce((select c.entry_price_edit_enabled from public.operations_config c where c.id = 1), false)
     and not public.user_has_permission(auth.uid(), 'action_order_edit', 'can_edit')
     and not public.user_has_permission(auth.uid(), 'order_edit', 'can_edit') then
    raise exception 'The price of % was changed, and changing prices on an order is switched off.', new.product_name
      using errcode = 'check_violation';
  end if;

  new.price_book_id := b.id;
  new.price_book_version := b.version;
  new.price_matched_on := b.matched_on;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION public.tg_primary_item_from_price_book()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare o public.primary_orders%rowtype; b record; v_problem text;
begin
  if not public.price_book_only_mode() then return new; end if;
  select * into o from public.primary_orders where id = new.order_id;
  if coalesce(o.is_backorder, false) or o.parent_order_id is not null then return new; end if;
  if coalesce(new.unit_price, 0) = 0 and coalesce(new.line_total, 0) = 0
     and coalesce(new.product_name, '') ilike '%(FREE)%' then return new; end if;

  select * into b from public.winning_price_book_for_distributor(o.distributor_id, o.order_date::date);
  if b.id is null then
    raise exception 'No price book is set up for this distributor, so the order cannot be placed. Ask your admin to assign one in Price Books.'
      using errcode = 'check_violation';
  end if;
  v_problem := public.price_book_line_problem(b.id, b.name, new.product_id, new.variant_id, new.product_name,
    new.quantity, new.unit_price, new.uom_id, new.uom_code, new.unit, coalesce(o.order_date::date, current_date), true);
  if v_problem is not null then
    raise exception '%', v_problem using errcode = 'check_violation';
  end if;
  new.price_book_id := b.id;
  new.price_book_version := b.version;
  new.price_matched_on := b.matched_on;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION public.tg_price_book_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  update public.price_books set version = version + 1
   where id in (select distinct c.price_book_id from changed c);
  return null;
end $function$;
CREATE OR REPLACE FUNCTION public.product_missing_details(p products)
 RETURNS text[]
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select array_remove(array[
    case when coalesce(btrim(p.name), '') = '' then 'name' end,
    case when coalesce(btrim(p.sku), '') = '' then 'SKU' end,
    case when p.category_id is null then 'category' end,
    case when coalesce(btrim(p.base_unit), btrim(p.unit), '') = '' then 'unit' end,
    case when p.gst_percentage is null and p.tax_master_id is null then 'GST' end,
    case when coalesce(p.rate, 0) <= 0 then 'price' end], null);
$function$;
CREATE OR REPLACE FUNCTION public.add_products_to_price_book(p_book_id uuid, p_product_ids uuid[], p_adjust_percent numeric, p_skip_removed boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_added integer;
begin
  insert into public.price_book_entries
    (price_book_id, product_id, variant_id, list_price, discount_percent, final_price, min_quantity, mrp)
  select p_book_id, x.product_id, x.variant_id, x.price, 0, x.price, 1,
         case when x.mrp >= x.price then x.mrp end
  from (
    select p.id as product_id, null::uuid as variant_id, p.mrp,
           round(p.rate * (1 + coalesce(p_adjust_percent, 0) / 100), 4) as price
      from public.products p
     where coalesce(p.is_active, true) and cardinality(public.product_missing_details(p)) = 0
       and (p_product_ids is null or p.id = any (p_product_ids))
    union all
    select p.id, v.id, coalesce(nullif(v.mrp, 0), p.mrp),
           round(coalesce(nullif(v.price, 0), p.rate) * (1 + coalesce(p_adjust_percent, 0) / 100), 4)
      from public.product_variants v join public.products p on p.id = v.product_id
     where coalesce(p.is_active, true) and coalesce(v.is_active, true)
       and cardinality(public.product_missing_details(p)) = 0
       and (p_product_ids is null or p.id = any (p_product_ids))
  ) x
  where x.price > 0
    and not exists (select 1 from public.price_book_entries e
                     where e.price_book_id = p_book_id and e.product_id = x.product_id
                       and e.variant_id is not distinct from x.variant_id)
    -- A product someone took out of the book stays out.
    and not (p_skip_removed and exists (select 1 from public.price_book_entry_audit a
                     where a.price_book_id = p_book_id and a.product_id = x.product_id
                       and a.variant_id is not distinct from x.variant_id and a.action = 'removed'));
  get diagnostics v_added = row_count;
  return v_added;
end $function$;
REVOKE ALL ON FUNCTION public.add_products_to_price_book(p_book_id uuid, p_product_ids uuid[], p_adjust_percent numeric, p_skip_removed boolean) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.ensure_standard_price_book()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_id uuid;
begin
  select id into v_id from public.price_books where is_auto_standard limit 1;
  if v_id is not null then return v_id; end if;
  insert into public.price_books
    (name, description, price_book_type, target_type, currency, is_standard, is_active,
     is_auto_standard, apply_to_all_territories, created_by, zoho_sync_enabled)
  values ('Standard Price Book',
     'Filled from the product master. Products are added when their details are complete. Edit prices or remove products here.',
     'standard', 'both', coalesce((select base_currency from public.companies limit 1), 'INR'),
     -- No start date: it also covers back-dated orders and orders taken offline before today.
     true, true, true, true, auth.uid(), false)
  on conflict do nothing
  returning id into v_id;
  if v_id is null then select id into v_id from public.price_books where is_auto_standard limit 1; end if;
  return v_id;
end $function$;
REVOKE ALL ON FUNCTION public.ensure_standard_price_book() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.tg_product_to_standard_book()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_product uuid;
begin
  if not coalesce((select is_enabled from public.feature_flags
                    where feature_key = 'auto_standard_price_book'), false) then return null; end if;
  if tg_table_name = 'products' then
    if not coalesce(new.is_active, true) or cardinality(public.product_missing_details(new)) > 0 then return null; end if;
    -- Only when it becomes complete. After that the book owns the price.
    if tg_op = 'UPDATE' and coalesce(old.is_active, true)
       and cardinality(public.product_missing_details(old)) = 0 then return null; end if;
    v_product := new.id;
  else
    v_product := new.product_id;
  end if;
  -- Never let this stop a product being saved. Anything missed shows in the
  -- price book readiness check.
  begin
    perform public.add_products_to_price_book(public.ensure_standard_price_book(), array[v_product], 0, true);
  exception when others then
    raise warning 'could not add product % to the standard price book: %', v_product, sqlerrm;
  end;
  return null;
end $function$;
CREATE OR REPLACE FUNCTION public.fill_price_book_from_products(p_price_book_id uuid, p_adjust_percent numeric DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_added integer; v_incomplete integer;
begin
  if not (public.has_role(auth.uid(), 'admin'::app_role)
          or public.user_has_permission(auth.uid(), 'admin_price_book_create', 'can_create')
          or public.user_has_permission(auth.uid(), 'admin_price_book_edit', 'can_edit')) then
    raise exception 'You do not have permission to change price books.';
  end if;
  if coalesce(p_adjust_percent, 0) not between -90 and 200 then
    raise exception 'The percentage must be between -90 and 200.';
  end if;
  if not exists (select 1 from public.price_books where id = p_price_book_id) then
    raise exception 'That price book no longer exists.';
  end if;
  v_added := public.add_products_to_price_book(p_price_book_id, null, p_adjust_percent, false);
  select count(*) into v_incomplete from public.products p
   where coalesce(p.is_active, true) and cardinality(public.product_missing_details(p)) > 0;
  return jsonb_build_object('added', v_added, 'incomplete', v_incomplete);
end $function$;
REVOKE ALL ON FUNCTION public.fill_price_book_from_products(p_price_book_id uuid, p_adjust_percent numeric) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fill_price_book_from_products(p_price_book_id uuid, p_adjust_percent numeric) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.price_book_readiness()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v jsonb;
begin
  if not (public.has_role(auth.uid(), 'admin'::app_role)
          or public.user_has_permission(auth.uid(), 'admin_price_book', 'can_read')) then
    raise exception 'You do not have permission to view price books.';
  end if;
  with shop as (
    select r.id, r.name, r.territory_id, w.id as book_id, w.name as book, w.matched_on
      from public.retailers r
      left join lateral public.winning_price_book_for_retailer(r.id, coalesce(r.owner_id, r.user_id)) w on true
  ), dist as (
    select d.id, d.name, w.id as book_id, w.name as book, w.matched_on
      from public.distributors d
      left join lateral public.winning_price_book_for_distributor(d.id) w on true
  ), cnt as (
    select e.price_book_id, count(distinct e.product_id) filter (
             where coalesce(e.is_active, true) and coalesce(p.is_active, true)
               and coalesce(e.final_price, e.list_price) > 0) as orderable,
           count(distinct e.product_id) filter (where not coalesce(p.is_active, true)) as inactive
      from public.price_book_entries e join public.products p on p.id = e.product_id group by 1
  ), diff as (
    select distinct pb.name as book, coalesce(v.variant_name, p.name) as product,
           coalesce(nullif(v.price, 0), p.rate) as master_price, e.final_price as book_price
      from public.price_book_entries e
      join public.price_books pb on pb.id = e.price_book_id
      join public.products p on p.id = e.product_id and coalesce(p.is_active, true)
      left join public.product_variants v on v.id = e.variant_id
     where e.uom_id is null and coalesce(e.min_quantity, 1) = 1 and coalesce(e.is_active, true)
       and e.price_book_id in (select book_id from shop union select book_id from dist)
       and abs(e.final_price - coalesce(nullif(v.price, 0), p.rate, 0)) > 0.01
  )
  select jsonb_build_object(
    'strict', public.price_book_only_mode(),
    'standard_book', (select jsonb_build_object('id', pb.id, 'name', pb.name, 'active', pb.is_active,
        'products', coalesce(c.orderable, 0)) from public.price_books pb left join cnt c on c.price_book_id = pb.id
        where pb.is_auto_standard),
    'active_products', (select count(*) from public.products where coalesce(is_active, true)),
    'incomplete', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'sku', p.sku,
        'missing', to_jsonb(public.product_missing_details(p))) order by p.name), '[]'::jsonb)
        from public.products p where coalesce(p.is_active, true) and cardinality(public.product_missing_details(p)) > 0),
    'not_in_any_book', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'sku', p.sku) order by p.name), '[]'::jsonb)
        from public.products p where coalesce(p.is_active, true) and cardinality(public.product_missing_details(p)) = 0
         and not exists (select 1 from public.price_book_entries e join public.price_books b on b.id = e.price_book_id
                          where e.product_id = p.id and coalesce(e.is_active, true) and coalesce(b.is_active, true))),
    'shops_total', (select count(*) from shop),
    'shops_without_territory', (select count(*) from shop where territory_id is null),
    'shops_by_book', (select coalesce(jsonb_agg(to_jsonb(g) order by g.customers desc), '[]'::jsonb) from (
        select s.book_id, s.book, s.matched_on, count(*) as customers, coalesce(max(c.orderable), 0) as products
          from shop s left join cnt c on c.price_book_id = s.book_id group by 1, 2, 3) g),
    'distributors', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'book', d.book,
        'matched_on', d.matched_on, 'products', coalesce(c.orderable, 0), 'inactive', coalesce(c.inactive, 0))
        order by coalesce(c.orderable, 0), d.name), '[]'::jsonb)
        from dist d left join cnt c on c.price_book_id = d.book_id),
    'price_differences', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
        from (select * from diff order by book, product limit 200) x),
    'price_difference_count', (select count(*) from diff)
  ) into v;
  return v;
end $function$;
REVOKE ALL ON FUNCTION public.price_book_readiness() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.price_book_readiness() TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.distributor_retailer_ids(p_distributor_id uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select r.id from retailers r where r.distributor_id = p_distributor_id
  union
  select m.retailer_id from distributor_retailer_mappings m
   where m.distributor_id = p_distributor_id
  union
  select r.id from retailers r join distributors d on d.id = p_distributor_id
   where lower(trim(coalesce(r.parent_name,''))) = lower(trim(d.name))
     and coalesce(r.parent_name,'') <> '';
$function$;
CREATE OR REPLACE FUNCTION public.distributor_portal_allowed(p_distributor_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
           select 1 from distributor_users du
            where du.auth_user_id = auth.uid()
              and du.distributor_id = p_distributor_id
              and du.is_active is true)
      or has_role(auth.uid(), 'admin'::app_role)
      or is_system_admin(auth.uid())
      or can_view_distributor(p_distributor_id);
$function$;
CREATE OR REPLACE FUNCTION public.distributor_secondary_overview(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_credit_days integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with net as (select distributor_retailer_ids(p_distributor_id) as rid),
  ord as (
    select o.id, o.user_id, o.retailer_id, o.total_amount, o.order_date,
           i.invoice_number, i.invoice_date,
           coalesce((select sum(a.amount_applied)
                       from retailer_payment_allocations a
                      where a.order_id = o.id), 0) as paid
    from orders o
    join net on net.rid = o.retailer_id
    left join invoices i on i.order_id = o.id
          and i.superseded_by_invoice_id is null
          and i.cancelled_at is null
          and i.status <> 'cancelled'
    where o.status = 'confirmed'
      and (p_from is null or o.order_date >= p_from)
      and (p_to   is null or o.order_date <= p_to)
  ),
  aged as (
    select *,
           total_amount - paid as balance,
           greatest(0, (current_date - coalesce(invoice_date, order_date::date)) - p_credit_days) as age_days
    from ord
  )
  select case when distributor_portal_allowed(p_distributor_id) then jsonb_build_object(
    'orders',        (select count(*) from aged),
    'invoiced',      (select coalesce(sum(total_amount),0) from aged),
    'collected',     (select coalesce(sum(paid),0) from aged),
    'outstanding',   (select coalesce(sum(balance),0) from aged),
    'retailers',     (select count(distinct retailer_id) from aged),
    'reps',          (select count(distinct user_id) from aged),
    'unpaid_count',  (select count(*) from aged where balance > 0.009),
    -- Collection efficiency: the share of what was billed that came back.
    'efficiency_pct',(select case when coalesce(sum(total_amount),0) > 0
                             then round(100.0 * sum(paid) / sum(total_amount), 1)
                             else null end from aged),
    'ageing', jsonb_build_object(
      'b0_7',   (select coalesce(sum(balance),0) from aged where balance > 0.009 and age_days between 0 and 7),
      'b8_15',  (select coalesce(sum(balance),0) from aged where balance > 0.009 and age_days between 8 and 15),
      'b16_30', (select coalesce(sum(balance),0) from aged where balance > 0.009 and age_days between 16 and 30),
      'b30p',   (select coalesce(sum(balance),0) from aged where balance > 0.009 and age_days > 30)),
    -- Cash that arrived but is tied to no order yet: real money the invoice
    -- list can never explain, so it is reported rather than hidden.
    'unallocated', (select coalesce(sum(c.amount),0) - coalesce((
                       select sum(a.amount_applied) from retailer_payment_allocations a
                        where a.retailer_id in (select rid from net)), 0)
                    from retailer_payment_collections c
                    where c.retailer_id in (select rid from net)),
    'credit_days', p_credit_days,
    'ageing_basis', case when p_credit_days > 0 then 'overdue' else 'age since invoice' end
  ) else null end;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_collections_by_rep(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_credit_days integer DEFAULT 0)
 RETURNS TABLE(user_id uuid, rep text, retailers bigint, orders bigint, invoiced numeric, collected_on_own_sales numeric, outstanding numeric, aged_30_plus numeric, cash_credited numeric, receipts bigint, last_collection date, efficiency_pct numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with net as (select distributor_retailer_ids(p_distributor_id) as rid),
  ord as (
    select o.id, o.user_id, o.retailer_id, o.total_amount, o.order_date,
           i.invoice_date,
           coalesce((select sum(a.amount_applied) from retailer_payment_allocations a
                      where a.order_id = o.id), 0) as paid
    from orders o
    join net on net.rid = o.retailer_id
    left join invoices i on i.order_id = o.id
          and i.superseded_by_invoice_id is null and i.cancelled_at is null
          and i.status <> 'cancelled'
    where o.status = 'confirmed'
      and (p_from is null or o.order_date >= p_from)
      and (p_to   is null or o.order_date <= p_to)
  ),
  by_sale as (
    select user_id,
           count(distinct retailer_id) as retailers, count(*) as orders,
           sum(total_amount) as invoiced, sum(paid) as collected,
           sum(total_amount - paid) as outstanding,
           sum(total_amount - paid) filter (
             where total_amount - paid > 0.009
               and greatest(0,(current_date - coalesce(invoice_date, order_date::date)) - p_credit_days) > 30
           ) as aged_30_plus
    from ord group by user_id
  ),
  by_cash as (
    select c.revenue_owner_id as user_id, sum(c.amount) as cash,
           count(*) as receipts, max(c.collected_at)::date as last_collection
    from retailer_payment_collections c
    where c.retailer_id in (select rid from net)
      and (p_from is null or c.collected_at::date >= p_from)
      and (p_to   is null or c.collected_at::date <= p_to)
    group by c.revenue_owner_id
  )
  select coalesce(s.user_id, k.user_id),
         coalesce(p.full_name, p.username, 'Unknown'),
         coalesce(s.retailers,0), coalesce(s.orders,0),
         coalesce(s.invoiced,0), coalesce(s.collected,0), coalesce(s.outstanding,0),
         coalesce(s.aged_30_plus,0), coalesce(k.cash,0), coalesce(k.receipts,0),
         k.last_collection,
         case when coalesce(s.invoiced,0) > 0
              then round(100.0 * coalesce(s.collected,0) / s.invoiced, 1) end
  from by_sale s
  full outer join by_cash k on k.user_id = s.user_id
  left join profiles p on p.id = coalesce(s.user_id, k.user_id)
  where distributor_portal_allowed(p_distributor_id)
  order by coalesce(s.outstanding,0) desc, 2;
$function$;
CREATE OR REPLACE FUNCTION public.distributor_secondary_invoice_list(p_distributor_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_rep uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_credit_days integer DEFAULT 0, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
 RETURNS TABLE(order_id uuid, invoice_number text, invoice_date date, retailer_id uuid, retailer text, rep_id uuid, rep text, amount numeric, collected numeric, balance numeric, age_days integer, pay_status text, total_rows bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with net as (select distributor_retailer_ids(p_distributor_id) as rid),
  rows as (
    select o.id, i.invoice_number, coalesce(i.invoice_date, o.order_date::date) as idate,
           r.id as rid, r.name as rname, o.user_id, coalesce(p.full_name,p.username,'Unknown') as rep,
           o.total_amount,
           coalesce((select sum(a.amount_applied) from retailer_payment_allocations a
                      where a.order_id = o.id), 0) as paid
    from orders o
    join net on net.rid = o.retailer_id
    join retailers r on r.id = o.retailer_id
    left join profiles p on p.id = o.user_id
    left join invoices i on i.order_id = o.id
          and i.superseded_by_invoice_id is null and i.cancelled_at is null
          and i.status <> 'cancelled'
    where o.status = 'confirmed'
      and (p_from is null or o.order_date >= p_from)
      and (p_to   is null or o.order_date <= p_to)
      and (p_rep  is null or o.user_id = p_rep)
      and (p_search is null or p_search = ''
           or r.name ilike '%'||p_search||'%'
           or coalesce(i.invoice_number,'') ilike '%'||p_search||'%')
  ),
  marked as (
    select *, total_amount - paid as bal,
           case when total_amount - paid <= 0.009 then 'paid'
                when paid > 0.009                 then 'partial'
                else 'unpaid' end as st
    from rows
  ),
  filtered as (select * from marked where p_status is null or st = p_status)
  select id, invoice_number, idate, rid, rname, user_id, rep,
         total_amount, paid, bal,
         greatest(0,(current_date - idate) - p_credit_days)::integer,
         st, count(*) over ()
  from filtered
  where distributor_portal_allowed(p_distributor_id)
  order by idate desc, invoice_number desc nulls last
  limit greatest(1, least(coalesce(p_limit,100), 500)) offset greatest(0, coalesce(p_offset,0));
$function$;
CREATE OR REPLACE FUNCTION public.lookup_pincode(p_pincode text)
 RETURNS TABLE(pincode text, state text, district text, taluka text, country text, offices bigint, confidence text, other_states text[])
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with cleaned as (
    select regexp_replace(coalesce(p_pincode, ''), '\D', '', 'g') as pin
  ),
  rows as (
    select pm.statename,
           case when upper(btrim(coalesce(pm.district,''))) in ('', 'NA', 'NOT AVAILABLE')
                then null else btrim(pm.district) end as district,
           case when upper(btrim(coalesce(pm.taluka,''))) in ('', 'NA', 'NOT AVAILABLE')
                then null else btrim(pm.taluka) end as taluka
    from pincode_master pm, cleaned c
    where length(c.pin) = 6
      and pm.pincode::text = c.pin
      and upper(btrim(coalesce(pm.statename,''))) not in ('', 'NA', 'NOT AVAILABLE')
  ),
  by_state as (select statename, count(*) as n from rows group by statename),
  best as (select statename, n from by_state order by n desc, statename limit 1),
  best_district as (
    select r.district from rows r join best b on b.statename = r.statename
    where r.district is not null
    group by r.district order by count(*) desc, r.district limit 1),
  best_taluka as (
    select r.taluka from rows r join best b on b.statename = r.statename
    where r.taluka is not null
    group by r.taluka order by count(*) desc, r.taluka limit 1)
  select (select pin from cleaned),
         initcap(lower(b.statename)),
         initcap(lower((select district from best_district))),
         initcap(lower((select taluka from best_taluka))),
         'India'::text,
         b.n,
         case when (select count(*) from by_state) > 1 then 'ambiguous' else 'exact' end,
         case when (select count(*) from by_state) > 1
              then (select array_agg(initcap(lower(statename)) order by n desc)
                      from by_state where statename <> b.statename)
         end
  from best b;
$function$;

-- ----------------------------------------------------------------------
-- Who may call functions that are not changed otherwise
-- ----------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_deactivate_all_products() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_deactivate_all_products() TO authenticated;
REVOKE ALL ON FUNCTION public.claim_push_token(p_token text, p_platform text, p_device_info jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_push_token(p_token text, p_platform text, p_device_info jsonb) TO authenticated;
COMMIT;
