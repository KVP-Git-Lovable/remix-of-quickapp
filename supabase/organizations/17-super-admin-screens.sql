-- PART 10: WHAT THE SUPER ADMIN SCREENS NEED. Tested on the practice copy only.
-- Needs parts 1 to 9. Everything runs or nothing does. Undo: UNDO.sql
--
-- Until now an opened organization showed its tables but not its reports, because every database function was refused.
-- Now functions may run too, in view only: the database refuses any change, whatever the function tries.
begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (select 1 from super_admin.separated where part = 'portals') then raise exception 'Parts 1 to 9 are not in place. Nothing was changed.'; end if;
  if to_regprocedure('super_admin.is_viewing(uuid)') is not null then raise exception 'Part 10 is already in place. Nothing was changed.'; end if;
end $$;
alter table super_admin.original_functions alter column part set default 'screens';

-- 10a. "Is this request a super admin looking at an organization?" Only the front door below can say yes, for one request.
create function super_admin.is_viewing(person uuid)
returns boolean language sql stable set search_path = ''
as $$ select coalesce(current_setting('super_admin.viewing', true), '') = 'on' and person = (select auth.uid()) $$;
revoke all on function super_admin.is_viewing(uuid) from public;

-- 10b. The front door. Changes: functions are allowed, always without the right to change anything.
--      A yes/no function gets no extra rights: our server functions ask those ("is this an admin?") before they change something themselves.
call super_admin.change_function('public.super_admin_front_door()',
  $x$  elsif p in ('/rpc/super_admin_me', '/rpc/super_admin_list_organizations') or p ~ '^/[A-Za-z0-9_]+$' then
    perform set_config('transaction_read_only', 'on', true);       -- cannot be turned back on in the same request$x$,
  $x$  elsif p ~ '^/(rpc/)?[A-Za-z0-9_]+$' then
    if public.current_company_id() is not null and not exists (select 1 from pg_catalog.pg_proc
         where pronamespace = 'public'::regnamespace and '/rpc/' || proname = p and prorettype = 'boolean'::regtype) then
      perform set_config('super_admin.viewing', 'on', true);
    end if;
    perform set_config('transaction_read_only', 'on', true);       -- cannot be turned back on in the same request$x$);

-- 10c. While viewing, the usual rights checks say yes to looking and no to everything else.
call super_admin.change_function('public.is_system_admin(uuid)', $x$SELECT EXISTS ($x$, $x$SELECT super_admin.is_viewing(_user_id) OR EXISTS ($x$);
call super_admin.change_function('public.has_role(uuid,public.app_role)', $x$    RETURN EXISTS (
      SELECT 1 FROM public.user_profiles up$x$, $x$    RETURN super_admin.is_viewing(_user_id) OR EXISTS (
      SELECT 1 FROM public.user_profiles up$x$);
call super_admin.change_function('public.user_has_permission(uuid,text,text)', $x$  -- NOTE: is_system_admin short-circuit$x$,
  $x$  IF super_admin.is_viewing(_user_id) THEN RETURN _perm IN ('can_read', 'can_view_all'); END IF;

  -- NOTE: is_system_admin short-circuit$x$);

-- 10d. Super admins may call what logged-in people may call, and read the lists that are the same for every organization.
do $$
declare f regprocedure; t text;
begin
  for f in select p.oid from pg_proc p where pronamespace = 'public'::regnamespace and prokind = 'f' and prorettype <> 'trigger'::regtype and proname not like 'tally\_%'
             and has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('super_admin_viewer', p.oid, 'execute') loop
    execute format('grant execute on function %s to super_admin_viewer', f);
  end loop;
  for t in select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'v'
             and has_table_privilege('authenticated', oid, 'select') and not has_table_privilege('super_admin_viewer', oid, 'select') loop
    execute format('grant select on public.%I to super_admin_viewer', t);
  end loop;
  foreach t in array array['feature_flags', 'feature_dependencies', 'gamification_condition_fields', 'gamification_trigger_catalog', 'inventory_movement_types',
                           'notification_event_types', 'pincode_master', 'exchange_rates', 'plan_enabled_metrics', 'reportable_datasets'] loop
    execute format('grant select on public.%I to super_admin_viewer', t);
    execute format('create policy super_admin_can_view on public.%I for select to super_admin_viewer using (true)', t);
  end loop;
end $$;

-- 10e. Photos and papers of the opened organization can be looked at. Files do not pass the front door, so the phone code is checked here again
--      (current_company_id, inside is_in_my_company, is empty without it).
create policy super_admin_can_view_files on storage.objects for select to authenticated
  using ((select public.is_super_admin()) and public.is_in_my_company(owner_id));

-- 10f. A new organization's admin whose login could not be finished: our server asks for the open request, and for a login made in an earlier try.
create function public.super_admin_open_request(p_first_admin_id uuid)
returns table (email text, full_name text, user_id uuid) language sql stable security definer set search_path = ''
as $$ select f.email, f.full_name, (select u.id from auth.users u where lower(u.email) = lower(f.email))
      from super_admin.first_admins f where f.id = p_first_admin_id and f.completed_at is null $$;
revoke all on function public.super_admin_open_request(uuid) from public, anon, authenticated, super_admin_viewer, quickapp_functions;
grant execute on function public.super_admin_open_request(uuid) to service_role;
alter table super_admin.original_functions alter column part set default 'portals';
commit;
notify pgrst, 'reload schema';
