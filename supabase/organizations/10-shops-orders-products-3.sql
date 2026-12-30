-- PART 3: THE LOCK. Each organization sees and changes only its own products, shops and orders.
-- PREPROD VERSION. Tested on the practice copy only. Needs parts 1 and 2.
begin;
set local lock_timeout = '5s';
do $$
begin
  if to_regprocedure('public.visible_company_ids()') is null then raise exception 'Part 2 is not in place. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.functions_that_skip_rules() where left_because is null) then
    raise exception 'New database functions skip the rules: %. Run part 1d again for them first.',
      (select string_agg(function_name::text, ', ') from super_admin.functions_that_skip_rules() where left_because is null);
  end if;
end $$;

create procedure super_admin.lock_table(t text) language plpgsql set search_path = 'public'
as $$
begin
  -- "Restrictive" means: on top of today's rules, for everyone.
    execute format('create policy company_isolation on public.%I as restrictive for all
                    using (company_id = any ((select public.visible_company_ids())::uuid[]))
                    with check (company_id = any ((select public.visible_company_ids())::uuid[]))', t);
    -- The super admin may read them, for the organization they opened.
    execute format('grant select on public.%I to super_admin_viewer', t);
    execute format('create policy super_admin_can_view on public.%I for select to super_admin_viewer
                    using (company_id = (select public.current_company_id()))', t);
end $$;
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated order by 1 loop call super_admin.lock_table(t); end loop;
end $$;
-- The change log may hold lines without a label (part 2), and writing one must not stop the change itself. Reading stays locked.
alter policy company_isolation on public.product_audit_log
  with check (company_id is null or company_id = any ((select public.visible_company_ids())::uuid[]));
-- The list of people too, because reports and shop screens show their names. Everyone can always read their own row.
create policy company_isolation on public.profiles as restrictive for all
  using (id = (select auth.uid()) or company_id = any ((select public.visible_company_ids())::uuid[]))
  with check (id = (select auth.uid()) or company_id = any ((select public.visible_company_ids())::uuid[]));
commit;
notify pgrst, 'reload schema';
