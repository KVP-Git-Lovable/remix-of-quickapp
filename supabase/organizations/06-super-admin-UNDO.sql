-- UNDO SUPER ADMIN. Organizations, people and their labels are kept. The super admin list, its log and the
-- first-admin records are deleted. Do this before undoing steps 3b, 3, 2 and 1.
-- The front door goes off first, then a short wait, so the app never calls something that is gone.
alter role authenticator reset pgrst.db_pre_request;
notify pgrst, 'reload config';
select pg_sleep(5);
begin;
set local lock_timeout = '5s';
set local app.allow_destructive = 'on';
drop policy super_admin_no_upload on storage.objects;
drop policy super_admin_no_change on storage.objects;
drop policy super_admin_no_delete on storage.objects;
do $$
declare t text;
begin
  foreach t in array array['companies','profiles','competition_master','competition_skus','competition_contacts','competition_data'] loop
    execute format('drop policy super_admin_can_view on public.%I', t);
    execute format('drop policy super_admin_only_opened on public.%I', t);
    execute format('revoke all on public.%I from super_admin_viewer', t);
  end loop;
  execute (select format('revoke select (%s) on public.profiles from super_admin_viewer', string_agg(quote_ident(attname), ', '))
           from pg_attribute where attrelid = 'public.profiles'::regclass and attnum > 0 and not attisdropped);
end $$;
create or replace function public.current_company_id()
returns uuid language sql stable security definer set search_path = ''
as $$ select company_id from public.profiles where id = (select auth.uid()) $$;
revoke all on function public.current_company_id() from super_admin_viewer;
revoke all on schema public from super_admin_viewer;
drop function public.super_admin_front_door(), public.super_admin_open_organization(uuid), public.super_admin_link_first_admin(uuid, uuid),
  public.super_admin_create_organization(text, text, text), public.super_admin_list_organizations(), public.super_admin_me(),
  public.is_super_admin();
drop schema super_admin cascade;
drop role super_admin_viewer;
commit;
notify pgrst, 'reload schema';
