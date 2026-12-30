-- PART 6: POINTS, TARGETS, GENERAL SETTINGS AND UNITS, EACH ORGANIZATION ITS OWN.
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs parts 1 to 5. Everything runs or nothing does. Undo: UNDO.sql
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.next_series_number(text,uuid)') is null then raise exception 'Parts 1 to 5 are not in place. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part = 'settings') then raise exception 'Part 6 is already in place. Nothing was changed.'; end if;
  if (select count(*) from public.companies) <> 1 then raise exception 'Expected exactly one company. Nothing was changed.'; end if;
end $$;

-- 6a. The tables: points, targets, plans and territories first, then general settings and units.
--     Still shared, because they describe the app itself: gamification_trigger_catalog, gamification_condition_fields, inventory_movement_types.
--     Not possible yet: retailer_verification_policy, because the app asks for the row that belongs to no organization (see RESULTS.md).
insert into super_admin.separated (table_name, part, had_company)
select t, 'settings', t in ('company_feature_config', 'company_product_categories') from unnest(array[
    'badges', 'employee_badges', 'user_badges', 'fy_period_targets', 'fy_target_config', 'gam_points_targets',
    'gamification_actions', 'gamification_daily_tracking', 'gamification_games', 'gamification_points',
    'gamification_points_history', 'gamification_redemptions', 'gamification_retailer_sequences', 'gamification_settings',
    'hierarchy_target_allocations', 'hierarchy_target_history', 'hierarchy_targets', 'leaderboard_snapshots',
    'loyalty_tier_config', 'performance_banner_dismissals', 'performance_banners', 'performance_comments',
    'performance_module_config', 'retailer_creation_points', 'role_targets', 'target_actual_logs', 'target_breakdowns',
    'target_kpi_definitions', 'target_metric_definitions', 'target_parameter_definitions', 'target_plans', 'target_policies',
    'target_setup_master', 'target_types', 'territories', 'territory_assignment_history', 'user_business_plan_month_products',
    'user_business_plan_months', 'user_business_plan_products', 'user_business_plan_retailers',
    'user_business_plan_territories', 'user_business_plan_territory_beats', 'user_business_plans',
    'user_competency_monthly_scores', 'competency_templates', 'user_monthly_scorecards', 'user_performance_scores',
    'user_period_targets',

    'operations_config', 'order_edit_policy', 'approval_config', 'recycle_bin_config', 'retailer_form_config',
    'scheme_policy_config', 'company_feature_config', 'company_product_categories', 'week_off_config', 'working_days_config',
    'uom_master', 'uom_category', 'uom_category_display'
  ]) t;
-- A function can be changed by more than one part. Each part keeps its own "before", for the undo.
alter table super_admin.original_functions drop constraint original_functions_pkey, add constraint original_functions_pkey primary key (function_name, part);
alter table super_admin.original_functions alter column part set default 'settings';

-- 6b. Labels. The label also follows a unit, a territory and a target, and refuses to join those of two organizations.
insert into super_admin.original_functions (function_name, definition)
  select 'label trigger on ' || table_name, replace(pg_get_triggerdef(g.oid), 'CREATE TRIGGER', 'CREATE OR REPLACE TRIGGER')
  from super_admin.separated join pg_trigger g on g.tgrelid = ('public.' || quote_ident(table_name))::regclass and g.tgname = 'a0_company_label';
call super_admin.change_function('super_admin.add_label_trigger(text)', $x$('source_id','retailers','id'),$x$,
  $x$('uom_id','uom_master','id'), ('price_basis_uom_id','uom_master','id'), ('default_purchase_uom_id','uom_master','id'), ('default_sales_uom_id','uom_master','id'),
             ('territory_id','territories','id'), ('kpi_id','target_kpi_definitions','id'), ('source_id','retailers','id'),$x$,
  $x$'awarded_by_user_id',$x$, $x$'awarded_by_user_id','root_user_id','manager_id',$x$);
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'settings' order by 1 loop call super_admin.add_label_column(t); end loop;
  for t in select table_name from super_admin.separated order by 1 loop call super_admin.add_label_trigger(t); end loop;
end $$;

-- 6c. "No two alike", and "only one row of settings", count per organization. The app keeps asking for settings row 1 and gets its own.
--     Not changed: the working days per month, because the app's save button depends on the old rule (see WITH-APP-UPDATE.sql).
alter table public.approval_config              drop constraint approval_config_entity_type_key,                 add constraint approval_config_entity_type_key unique (company_id, entity_type);
alter table public.competency_templates         drop constraint competency_templates_competency_code_key,        add constraint competency_templates_competency_code_key unique (company_id, competency_code);
alter table public.fy_target_config             drop constraint fy_target_config_fy_year_plan_name_key,          add constraint fy_target_config_fy_year_plan_name_key unique (company_id, fy_year, target_plan_name);
alter table public.gamification_settings        drop constraint gamification_settings_singleton_key,             add constraint gamification_settings_singleton_key unique (company_id, singleton);
alter table public.scheme_policy_config         drop constraint scheme_policy_config_policy_name_key,            add constraint scheme_policy_config_policy_name_key unique (company_id, policy_name);
alter table public.target_kpi_definitions       drop constraint target_kpi_definitions_kpi_key_key,              add constraint target_kpi_definitions_kpi_key_key unique (company_id, kpi_key);
alter table public.target_parameter_definitions drop constraint target_parameter_definitions_parameter_key_key,  add constraint target_parameter_definitions_parameter_key_key unique (company_id, parameter_key);
alter table public.target_types                 drop constraint target_types_name_key,                           add constraint target_types_name_key unique (company_id, name);
alter table public.uom_category                 drop constraint uom_category_code_key,                           add constraint uom_category_code_key unique (company_id, code);
alter table public.uom_master                   drop constraint uom_master_code_key,                             add constraint uom_master_code_key unique (company_id, code);
alter table public.week_off_config              drop constraint week_off_config_day_of_week_key,                 add constraint week_off_config_day_of_week_key unique (company_id, day_of_week);
alter table public.operations_config            drop constraint operations_config_pkey,                          add constraint operations_config_pkey primary key (company_id, id);
alter table public.retailer_form_config         drop constraint retailer_form_config_pkey,                       add constraint retailer_form_config_pkey primary key (company_id, id);
alter table public.loyalty_tier_config          drop constraint loyalty_tier_config_pkey,                        add constraint loyalty_tier_config_pkey primary key (company_id, entity_type);
alter table public.uom_category_display         drop constraint uom_category_display_pkey,                       add constraint uom_category_display_pkey primary key (company_id, category);

-- 6d. Work without a login picks the settings of the organization it is working for: that of the order, the shop or the person.
create function public.company_of_person(p_user uuid)
returns uuid language sql stable security definer set search_path = ''
as $$ select company_id from public.profiles where id = p_user $$;
revoke all on function public.company_of_person(uuid) from public, anon, authenticated;
grant execute on function public.company_of_person(uuid) to quickapp_functions, service_role;
call super_admin.change_function('public.update_revenue_actual()',
  $x$kpi_key = 'revenue_contribution'$x$, $x$kpi_key = 'revenue_contribution' AND company_id = NEW.company_id$x$);
call super_admin.change_function('public.update_new_retailer_actual()',
  $x$kpi_key = 'new_retailer_addition'$x$, $x$kpi_key = 'new_retailer_addition' AND company_id = NEW.company_id$x$);
call super_admin.change_function('public.update_visit_actuals()',
  $x$kpi_key = 'productive_visits'$x$, $x$kpi_key = 'productive_visits' AND company_id = NEW.company_id$x$,
  $x$kpi_key = 'beat_adherence'$x$, $x$kpi_key = 'beat_adherence' AND company_id = NEW.company_id$x$,
  $x$kpi_key = 'visit_completion_rate'$x$, $x$kpi_key = 'visit_completion_rate' AND company_id = NEW.company_id$x$);
call super_admin.change_function('public.cancel_order_atomic(uuid,text,uuid,text,numeric,text)',
  $x$kpi_key = 'revenue_contribution' LIMIT 1$x$, $x$kpi_key = 'revenue_contribution' AND company_id = v_order.company_id LIMIT 1$x$);
call super_admin.change_function('public.trigger_create_expense_approval_request()',
  $x$WHERE entity_type = 'expense';$x$, $x$WHERE entity_type = 'expense' AND company_id = public.company_of_person(NEW.user_id);$x$);
call super_admin.change_function('public.create_approval_request(text,uuid,uuid)',
  $x$FROM approval_config WHERE entity_type = p_entity_type;$x$, $x$FROM approval_config WHERE entity_type = p_entity_type AND company_id = public.company_of_person(p_requester_id);$x$);
call super_admin.change_function('public.process_approval_step(uuid,uuid,text,text)',
  $x$FROM approval_config WHERE entity_type = v_request.entity_type;$x$, $x$FROM approval_config WHERE entity_type = v_request.entity_type AND company_id = public.company_of_person(v_request.requester_id);$x$);
call super_admin.change_function('public.can_edit_order(uuid,uuid)',
  $x$operations_config WHERE id = 1;$x$, $x$operations_config WHERE id = 1 AND company_id = (SELECT company_id FROM public.orders WHERE id = p_order_id);$x$);
call super_admin.change_function('public.finalize_order_edit(uuid,uuid,uuid,text,numeric,uuid)',
  $x$operations_config WHERE id = 1;$x$, $x$operations_config WHERE id = 1 AND company_id = (SELECT company_id FROM public.orders WHERE id = p_original_order_id);$x$);
call super_admin.change_function('public.request_order_edit(uuid,uuid,uuid,text,numeric,uuid)',
  $x$operations_config WHERE id = 1;$x$, $x$operations_config WHERE id = 1 AND company_id = (SELECT company_id FROM public.orders WHERE id = p_original_order_id);$x$);
call super_admin.change_function('public.retailer_in_user_oob_scope(uuid)',
  $x$WHERE id = 1;$x$, $x$WHERE id = 1 AND company_id = (SELECT company_id FROM public.retailers WHERE id = p_retailer_id);$x$);
call super_admin.change_function('public.tg_enforce_order_limits()',
  $x$operations_config where id = 1;$x$, $x$operations_config where id = 1 and company_id = (select company_id from new_rows limit 1);$x$);
call super_admin.change_function('public.tg_enforce_collection_limits()',
  $x$operations_config where id = 1;$x$, $x$operations_config where id = 1 and company_id = new.company_id;$x$);
call super_admin.change_function('public.tg_order_item_from_price_book()',
  $x$where c.id = 1)$x$, $x$where c.id = 1 and c.company_id = new.company_id)$x$);
call super_admin.change_function('public._sadj_needs_evidence(uuid)',
  $x$where a.id = p_adjustment_id;$x$, $x$where a.id = p_adjustment_id and c.company_id = a.company_id;$x$);
call super_admin.change_function('public.tg_product_schemes_guard_high_global_discount()',
  $x$WHERE policy_name = 'global_discount_max_percent'$x$, $x$WHERE company_id = NEW.company_id AND policy_name = 'global_discount_max_percent'$x$);
call super_admin.change_function('public.tg_guard_locked_tiers()',
  $x$WHERE entity_type = COALESCE(NEW.entity_type, OLD.entity_type);$x$, $x$WHERE entity_type = COALESCE(NEW.entity_type, OLD.entity_type) AND company_id = COALESCE(NEW.company_id, OLD.company_id);$x$);
call super_admin.change_function('public.refresh_user_monthly_summary(uuid,integer,integer)',
  $x$FROM working_days_config LIMIT 1$x$, $x$FROM working_days_config WHERE company_id = public.company_of_person(p_user_id) LIMIT 1$x$);
call super_admin.change_function('public.gam_redeem_request(uuid,numeric,text)',
  $x$FROM gamification_settings LIMIT 1;$x$, $x$FROM gamification_settings WHERE company_id = public.company_of_person(p_user_id) LIMIT 1;$x$);
call super_admin.change_function('public.gam_award_event(uuid,text,text,uuid,uuid,jsonb,boolean)',
  $x$FROM public.gamification_settings LIMIT 1;$x$, $x$FROM public.gamification_settings WHERE company_id = public.company_of_person(p_user_id) LIMIT 1;$x$,
  $x$WHERE act.is_enabled = true$x$, $x$WHERE act.company_id = public.company_of_person(p_user_id) AND act.is_enabled = true$x$);
call super_admin.change_function('public.gam_award_order_milestones(uuid,uuid,uuid,boolean)',
  $x$FROM public.gamification_settings LIMIT 1;$x$, $x$FROM public.gamification_settings WHERE company_id = public.company_of_person(p_user) LIMIT 1;$x$,
  $x$WHERE act.is_enabled = true$x$, $x$WHERE act.company_id = public.company_of_person(p_user) AND act.is_enabled = true$x$);
call super_admin.change_function('public.gam_award_daily_visit_tiers(uuid,date,boolean)',
  $x$FROM public.gamification_settings LIMIT 1;$x$, $x$FROM public.gamification_settings WHERE company_id = public.company_of_person(p_user_id) LIMIT 1;$x$,
  $x$WHERE act.is_enabled AND g.is_active$x$, $x$WHERE act.company_id = public.company_of_person(p_user_id) AND act.is_enabled AND g.is_active$x$);
call super_admin.change_function('public.gam_award_tiers_for_target(uuid,uuid,date,numeric,boolean)',
  $x$FROM public.gamification_settings LIMIT 1;$x$, $x$FROM public.gamification_settings WHERE company_id = public.company_of_person(p_user_id) LIMIT 1;$x$);
call super_admin.change_function('public.get_user_profile_card(uuid)',
  $x$IF NOT public.is_system_admin(auth.uid()) THEN$x$, $x$IF NOT public.is_system_admin(auth.uid()) OR NOT public.is_in_my_company(p_user_id::text) THEN$x$);
call super_admin.change_function('public.deactivate_user(uuid,text)',
  $x$FROM public.profiles WHERE id = p_user_id;$x$, $x$FROM public.profiles WHERE id = p_user_id AND public.is_in_my_company(p_user_id::text);$x$);
call super_admin.change_function('public.reactivate_user(uuid)',
  $x$FROM public.profiles WHERE id = p_user_id;$x$, $x$FROM public.profiles WHERE id = p_user_id AND public.is_in_my_company(p_user_id::text);$x$);
-- (The last three: an admin can only look up, switch off or switch on people of their own organization.)

-- 6e. The functions that reach the new tables get the owner that obeys the rules. Then the lock.
--     From here on this includes functions that show the list of people (staff pickers, teams, leaderboards), which would show everybody's staff.
call super_admin.change_function('super_admin.functions_that_skip_rules()', $x$word = 'companies'$x$, $x$word in ('companies', 'profiles')$x$,
  $x$'next_document_number')$x$, $x$'next_document_number', 'next_series_number', 'company_of_person', 'counter_suffix', 'nextval_text', 'generate_transfer_number',
                             'generate_primary_invoice_number', 'get_invoice_seq_preview')$x$);
call super_admin.hand_over_functions();
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'settings' order by 1 loop call super_admin.lock_table(t); end loop;
end $$;

-- 6f. Night jobs for points, targets and visits run once for each organization, seeing only that one.
create function super_admin.for_each_organization(command text)
returns void language plpgsql set search_path = 'public'
as $$
declare c record; me text := current_setting('role'); before text := coalesce(current_setting('app.working_company', true), '');
begin
  for c in select id, name, count(*) over () as how_many from public.companies order by created_at loop
    begin
      perform set_config('app.working_company', c.id::text, true);
      perform set_config('role', 'quickapp_functions', true);
      execute command;
    exception when others then
      if c.how_many = 1 then raise; end if;                -- as today: the job is shown as failed
      raise warning 'Night job failed for %: %', c.name, sqlerrm;      -- one organization's problem must not stop the others
    end;
    perform set_config('role', me, true);
  end loop;
  perform set_config('app.working_company', before, true);
end $$;
revoke all on function super_admin.for_each_organization(text) from public;
create table super_admin.original_jobs (jobid bigint primary key, command text not null);
alter table super_admin.original_jobs enable row level security;
insert into super_admin.original_jobs select jobid, command from cron.job where jobname in (
    'eod-cancel-pending-visits', 'gam-expire-points', 'gam-period-reset', 'gam-refresh-leaderboard', 'gam-target-tiers', 'gam-team-monthly',
    'gam-team-monthly-close', 'gam-team-ptv-daily', 'loyalty-record-tier-awards', 'sync-user-period-targets');
select cron.alter_job(jobid, command := format('select super_admin.for_each_organization(%L)', rtrim(command, '; '))) from super_admin.original_jobs;

-- 6g. A new organization starts with a copy of the first one's settings, badges, kinds of target and units.
--     Not copied: games, points, targets, territories, and the names of people in approval settings.
create function super_admin.copy_settings()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare t text; cols text; one uuid := (select first_company from super_admin.settings);
        who text := coalesce(current_setting('request.jwt.claims', true), ''); before text := coalesce(current_setting('app.working_company', true), '');
begin
  -- Copying also writes lines in the change log. Those must belong to the new organization, not to the super admin who has none.
  perform set_config('request.jwt.claims', '', true), set_config('app.working_company', new.id::text, true);
  foreach t in array array['operations_config', 'order_edit_policy', 'approval_config', 'recycle_bin_config', 'retailer_form_config', 'scheme_policy_config', 'week_off_config',
    'performance_module_config', 'loyalty_tier_config', 'gamification_settings', 'badges', 'competency_templates', 'target_kpi_definitions',
    'target_metric_definitions', 'target_parameter_definitions', 'uom_category', 'uom_category_display'] loop
    select string_agg(quote_ident(attname), ', ') into cols from pg_attribute where attrelid = ('public.' || t)::regclass and attnum > 0 and not attisdropped
      and attname not in ('company_id', 'updated_by', 'locked_by', 'specific_approver_id', 'approver_user_ids') and not (attname = 'id' and atttypid = 'uuid'::regtype);
    execute format('insert into public.%I (company_id, %s) select $1, %s from public.%I where company_id = $2', t, cols, cols, t) using new.id, one;
  end loop;
  -- Units point to their own category, and the on/off list points to their own unit.
  select string_agg(quote_ident(attname), ', ') into cols from pg_attribute
    where attrelid = 'public.uom_master'::regclass and attnum > 0 and not attisdropped and attname not in ('id', 'company_id', 'category_id');
  execute format('insert into public.uom_master (company_id, category_id, %s)
                  select $1, (select n.id from public.uom_category n join public.uom_category o on o.code = n.code where n.company_id = $1 and o.id = m.category_id), %s
                  from public.uom_master m where company_id = $2', cols, 'm.' || replace(cols, ', ', ', m.')) using new.id, one;
  select string_agg(quote_ident(attname), ', ') into cols from pg_attribute
    where attrelid = 'public.enabled_units'::regclass and attnum > 0 and not attisdropped and attname not in ('uom_id', 'company_id');
  execute format('insert into public.enabled_units (company_id, uom_id, %s)
                  select $1, n.id, %s from public.enabled_units e join public.uom_master o on o.id = e.uom_id
                  join public.uom_master n on n.code = o.code and n.company_id = $1 where e.company_id = $2', cols, 'e.' || replace(cols, ', ', ', e.')) using new.id, one;
  perform set_config('request.jwt.claims', who, true), set_config('app.working_company', before, true);
  return null;
end $$;
revoke all on function super_admin.copy_settings() from public;
create trigger copy_settings after insert on public.companies for each row execute function super_admin.copy_settings();
commit;
notify pgrst, 'reload schema';
