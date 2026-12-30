-- UNDO PART 10. Can also be used when there is more than one organization: it changes no data.
begin;
set local lock_timeout = '5s';
set local client_min_messages = warning;
do $$
declare d text; f regprocedure; t text;
begin
  if to_regprocedure('super_admin.is_viewing(uuid)') is null then raise exception 'Part 10 is not in place. Nothing was changed.'; end if;
  for d in select definition from super_admin.original_functions where part = 'screens' loop execute d; end loop;
  for f in select p.oid from pg_proc p, aclexplode(p.proacl) a where pronamespace = 'public'::regnamespace and a.grantee = 'super_admin_viewer'::regrole
             and proname not in ('is_super_admin', 'current_company_id', 'visible_company_ids', 'super_admin_me', 'super_admin_list_organizations', 'super_admin_create_organization', 'super_admin_open_organization') loop
    execute format('revoke execute on function %s from super_admin_viewer', f);
  end loop;
  for t in select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'v' loop
    execute format('revoke select on public.%I from super_admin_viewer', t);
  end loop;
  foreach t in array array['feature_flags', 'feature_dependencies', 'gamification_condition_fields', 'gamification_trigger_catalog', 'inventory_movement_types',
                           'notification_event_types', 'pincode_master', 'exchange_rates', 'plan_enabled_metrics', 'reportable_datasets'] loop
    execute format('drop policy super_admin_can_view on public.%I', t);
    execute format('revoke select on public.%I from super_admin_viewer', t);
  end loop;
end $$;
drop policy super_admin_can_view_files on storage.objects;
drop function public.super_admin_open_request(uuid);
drop function super_admin.is_viewing(uuid);
delete from super_admin.original_functions where part = 'screens';
commit;
notify pgrst, 'reload schema';
