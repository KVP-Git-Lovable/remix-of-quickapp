-- PART 1: MAKE THE DATABASE FUNCTIONS OBEY THE ORGANIZATION RULES.
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs steps 1, 2, 3, 3b and super admin first. On its own this part changes nothing anyone can see.
--
-- Why: about 300 database functions run with the owner's rights, which skip every "who may see this row" rule.
-- So locking the tables alone would not stop them mixing organizations. This part gives them an owner that
-- has the same access to every table but does NOT skip the rules. Their code is not touched.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('super_admin.people') is null then raise exception 'Super admin is not in place. Nothing was changed.'; end if;
  if (select count(*) from public.companies) <> 1 then raise exception 'Expected exactly one company. Nothing was changed.'; end if;
end $$;

-- 1a. The new owner. Nobody can log in as it.
create role quickapp_functions nologin;
grant quickapp_functions to postgres with inherit true, set true;
grant authenticated to quickapp_functions;
grant usage on schema public to quickapp_functions;
set local client_min_messages = error;     -- skips a list of harmless warnings about built-in functions
grant all on all tables in schema public to quickapp_functions;
grant all on all sequences in schema public to quickapp_functions;
grant execute on all functions in schema public to quickapp_functions;
reset client_min_messages;
alter default privileges for role postgres in schema public grant all on tables to quickapp_functions;
alter default privileges for role postgres in schema public grant all on sequences to quickapp_functions;
alter default privileges for role postgres in schema public grant execute on functions to quickapp_functions;

-- 1b. It may use every row of every table. The organization rule in part 3 is added on top of this.
do $$
declare t regclass;
begin
  for t in select oid from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') loop
    execute format('create policy server_functions on %s for all to quickapp_functions using (true) with check (true)', t);
  end loop;
end $$;
-- Tables made later get the same rule by themselves, so functions keep working with them.
create function super_admin.new_table_for_functions()
returns event_trigger language plpgsql security definer set search_path = ''
as $$
declare r record;
begin
  for r in select objid from pg_event_trigger_ddl_commands() where command_tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
           and object_type = 'table' and schema_name = 'public' loop
    begin
      execute format('create policy server_functions on %s for all to quickapp_functions using (true) with check (true)', r.objid::regclass);
    exception when others then
      raise warning 'Table % was made, but without the rule for database functions: %', r.objid::regclass, sqlerrm;
    end;
  end loop;
end $$;
revoke all on function super_admin.new_table_for_functions() from public;
create event trigger new_table_for_functions on ddl_command_end when tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
  execute function super_admin.new_table_for_functions();

-- 1c. The tables this work separates.
create table super_admin.separated (table_name text primary key, part text not null, had_company boolean not null default false);
alter table super_admin.separated enable row level security;
insert into super_admin.separated (table_name, part)
select unnest(array[
    'ai_scheme_suggestions', 'distributor_price_books', 'enabled_units', 'hsn_master', 'price_book_entries',
    'price_book_entry_audit', 'price_book_setup_tasks', 'price_books', 'product_audit_log',
    'product_availability', 'product_categories', 'product_price_change_log', 'product_price_list',
    'product_scheme_audit', 'product_schemes', 'product_uom_mapping', 'product_variants', 'products',
    'qa_distributor_price_books', 'qa_products', 'scheme_applicability',
    'scheme_free_product_stock_movements', 'scheme_free_products', 'tax_components', 'tax_masters',
    'tax_product_map'
  ]), 'products' union all
select unnest(array[
    'beat_allowances', 'beat_audit_log', 'beat_coverage_assignments', 'beat_design_beats', 'beat_design_runs',
    'beat_design_stops', 'beat_design_undo', 'beat_ownership_history', 'beat_plans', 'beat_user_access',
    'beats', 'counter_customers', 'daily_beat_plans', 'daily_retailer_assignments',
    'distributor_retailer_credit_limits', 'distributor_retailer_feedback', 'distributor_retailer_mappings',
    'geocoding_jobs', 'joint_sales_feedback', 'joint_sales_sessions', 'loyalty_tier_awards',
    'qa_beat_allowances', 'qa_beat_audit_log', 'qa_beat_plans', 'qa_beats', 'qa_daily_beat_plans',
    'qa_joint_sales_feedback', 'qa_joint_sales_sessions', 'qa_retailer_beat_assignments',
    'qa_retailer_verification_audit', 'qa_retailer_visit_logs', 'qa_retailers', 'qa_stock',
    'qa_stock_cycle_data', 'qa_visits', 'recommendation_feedback', 'recommendations', 'retailer_audit_log',
    'retailer_beat_assignments', 'retailer_beat_transfer_history', 'retailer_change_requests',
    'retailer_credit_scores', 'retailer_external_db', 'retailer_external_unsorted', 'retailer_feedback',
    'retailer_gift_redemptions', 'retailer_gift_subscriptions', 'retailer_loyalty_actions',
    'retailer_loyalty_feedback', 'retailer_loyalty_gifts', 'retailer_loyalty_parameters',
    'retailer_loyalty_plans', 'retailer_loyalty_points', 'retailer_loyalty_programs',
    'retailer_loyalty_redemptions', 'retailer_loyalty_reward_redemptions', 'retailer_loyalty_rewards',
    'retailer_loyalty_tiers', 'retailer_loyalty_tracking', 'retailer_merge_log', 'retailer_owner_history',
    'retailer_pending_audit', 'retailer_shared_access', 'retailer_verification_audit',
    'retailer_verification_requests', 'retailer_visit_logs', 'retailers', 'route_execution_history', 'stock',
    'stock_cycle_data', 'visit_ai_insights', 'visits'
  ]), 'shops' union all
select unnest(array[
    'customer_portal_cart', 'delivery_challan_items', 'delivery_challans', 'delivery_exceptions',
    'delivery_run_packing_lists', 'delivery_runs', 'operations_limit_reviews', 'order_backdate_date_grants',
    'order_backdate_requests', 'order_cancellation_log', 'order_edit_log', 'order_edit_requests',
    'order_items', 'orders', 'packing_list_assignments', 'packing_list_item_batches',
    'packing_list_item_sources', 'packing_list_items', 'packing_list_orders', 'packing_lists',
    'primary_order_items', 'primary_order_review_log', 'primary_order_schemes',
    'primary_order_status_history', 'primary_orders', 'qa_order_items', 'qa_orders', 'scheme_applications'
  ]), 'orders';

-- 1d. Every function that runs with its owner's rights and reaches one of these tables, directly or through others.
--     Left alone: the Tally connector's own functions, and the small ones that the access rules themselves use.
create function super_admin.functions_that_skip_rules()
returns table (function_name regprocedure, left_because text) language sql stable set search_path = ''
as $$
  with recursive f as materialized (
    select p.oid, p.proname, p.prosecdef, p.prosrc || coalesce(pg_get_function_sqlbody(p.oid), '') as src, pg_get_userbyid(p.proowner) as owner
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
  ), words as materialized (      -- the words in each function, to look names up quickly
    select distinct f.oid, lower(m[1]) as word from f, regexp_matches(f.src, '(\w+)', 'g') m
  ), reach as (
    select w.oid from words w join super_admin.separated s on s.table_name = w.word
    union select oid from words where word = 'companies'
    union select w.oid from words w join pg_class v on v.relname = w.word and v.relkind = 'v' and v.relnamespace = 'public'::regnamespace
    union select oid from f where src ~* '\mexecute\M\s+(format|v_|''|\()'
    union select w.oid from reach r join f g on g.oid = r.oid join words w on w.word = lower(g.proname) and w.oid <> g.oid
  ), rules as materialized (
    select string_agg(coalesce(pg_get_expr(polqual, polrelid), '') || ' ' || coalesce(pg_get_expr(polwithcheck, polrelid), ''), ' ') as txt from pg_policy
  ), rule_words as materialized (select distinct lower(m[1]) as word from rules, regexp_matches(txt, '(\w+)\(', 'g') m)
  select f.oid::regprocedure,
    case when f.proname like 'tally\_%' then 'Tally connector'
         when f.proname like 'super\_admin\_%' or f.proname in ('current_company_id', 'visible_company_ids', 'is_in_my_company', 'is_super_admin', 'set_company_label', 'handle_new_user', 'next_document_number') then 'part of this work'
         when f.proname in (select word from rule_words) then 'used by the access rules'
         when f.src ~* '\m(net\.http|vault\.|cron\.|storage\.objects|auth\.users)' then 'needs special access' end
  from f where f.oid in (select oid from reach) and f.prosecdef and f.owner = 'postgres'
$$;
-- Kept as an action, because every later step that separates more tables has to repeat it.
create procedure super_admin.hand_over_functions() language plpgsql set search_path = ''
as $$
declare f regprocedure; v regclass;
begin
  grant create on schema public to quickapp_functions;
  for f in select function_name from super_admin.functions_that_skip_rules() where left_because is null loop
    execute format('alter function %s owner to quickapp_functions', f);
  end loop;
  -- 1e. Some views skip the rules in the same way.
  for v in select c.oid from pg_class c where relnamespace = 'public'::regnamespace and relkind = 'v' and pg_get_userbyid(relowner) = 'postgres'
           and not coalesce(reloptions::text ~ 'security_invoker=(true|on)', false)
           and exists (select 1 from super_admin.separated s where pg_get_viewdef(c.oid) ~ ('\m' || s.table_name || '\M')) loop
    execute format('alter view %s owner to quickapp_functions', v);
  end loop;
  revoke create on schema public from quickapp_functions;
end $$;
call super_admin.hand_over_functions();
commit;
notify pgrst, 'reload schema';
