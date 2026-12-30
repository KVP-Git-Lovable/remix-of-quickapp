-- PART 9: PORTALS. The shop portal and the distributor portal stay within one organization.
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs parts 1 to 8. Everything runs or nothing does. Undo: UNDO.sql
--
-- The shop portal has no real login: a shop types its phone number, and the database only sees "a visitor".
-- So far a visitor was not limited to an organization. From here on, once there is a second organization,
-- a visitor sees nothing until the portal says which shop it is for, and then only that shop's organization.
-- While there is only one organization nothing changes for visitors.
begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_username_key' and pg_get_constraintdef(oid) = 'UNIQUE (company_id, username)') then
    raise exception 'Part 8 is not in place. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part = 'portals') then raise exception 'Part 9 is already in place. Nothing was changed.'; end if;
  if (select count(*) from public.companies) <> 1 then raise exception 'Expected exactly one company. Nothing was changed.'; end if;
end $$;
alter table super_admin.original_functions alter column part set default 'portals';

-- 9a. Which organization is the portal's shop in? The app sends the shop and its phone number along with every request.
--     A visitor must send both, and the shop's portal must be switched on: the same proof as logging in to the portal.
--     Our own server functions check the phone number themselves and send only the shop.
create function super_admin.portal_company()
returns uuid language sql stable security definer set search_path = ''
as $$
  select r.company_id
  from (select nullif(current_setting('request.headers', true), '')::jsonb as h) x
  join public.retailers r on r.id = case when h ->> 'x-portal-shop' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then (h ->> 'x-portal-shop')::uuid end
  where (select auth.role()) = 'service_role'
     or (r.portal_enabled
         and length(regexp_replace(r.phone, '\D', '', 'g')) >= 10
         and right(regexp_replace(r.phone, '\D', '', 'g'), 10) = right(regexp_replace(h ->> 'x-portal-phone', '\D', '', 'g'), 10))
$$;
revoke all on function super_admin.portal_company() from public;

-- 9b. Which organizations may this request see? New: visitors, and server functions that work for one shop.
call super_admin.change_function('public.visible_company_ids()',
  $x$else (select coalesce(array_agg(id), '{}') from public.companies) end$x$,
  $x$when (select count(*) from public.companies) > 1
                      and ((select auth.role()) = 'anon' or nullif(current_setting('request.headers', true), '')::jsonb ? 'x-portal-shop')
                     then array_remove(array[super_admin.portal_company()], null)
                     else (select coalesce(array_agg(id), '{}') from public.companies) end$x$);

-- 9c. Logging in to the portal has to look in every organization, because the organization is not known yet.
--     Staff who open the portal from the app find only shops of their own organization.
--     The two invitation functions work with a secret code, also before anybody is logged in.
call super_admin.change_function('super_admin.functions_that_skip_rules()',
  $x$'generate_primary_invoice_number', 'get_invoice_seq_preview')$x$,
  $x$'generate_primary_invoice_number', 'get_invoice_seq_preview', 'portal_login_by_phone', 'can_access_invitation', 'validate_invitation_token')$x$);
call super_admin.change_function('public.portal_login_by_phone(text)',
  'AND r.portal_enabled IS TRUE', 'AND r.portal_enabled IS TRUE AND (auth.uid() IS NULL OR r.company_id = public.current_company_id())');
alter function public.portal_login_by_phone(text) owner to postgres;
alter function public.can_access_invitation(text) owner to postgres;
alter function public.validate_invitation_token(text) owner to postgres;

-- 9d. The messages and announcements that both portals show.
insert into super_admin.separated (table_name, part)
  select unnest(array['notifications', 'notification_banners', 'notification_banner_dismissals']), 'portals';
call super_admin.change_function('public.set_company_label()', $x$'fleet_api_log')$x$, $x$'fleet_api_log', 'notifications')$x$);
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'portals' order by 1 loop
    call super_admin.add_label_column(t);
    call super_admin.add_label_trigger(t);
  end loop;
end $$;
alter table public.notifications alter column company_id drop not null;     -- a message must never stop the work it is about
create trigger a1_same_organization before insert or update of company_id, user_id on public.notifications
  for each row execute function super_admin.check_same_organization('user_id');
call super_admin.hand_over_functions();
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'portals' order by 1 loop call super_admin.lock_table(t); end loop;
end $$;
-- Everybody can always read the messages addressed to themselves, also a super admin, who has no organization.
alter policy company_isolation on public.notifications
  using (user_id = (select auth.uid()) or company_id = any ((select public.visible_company_ids())::uuid[]))
  with check (company_id is null or user_id = (select auth.uid()) or company_id = any ((select public.visible_company_ids())::uuid[]));

-- 9e. A distributor's login. Part 5 gives a login without an organization that of the distributor. From the app that is
--     refused now, and always for a super admin: only our server, which checks the login first, may do it.
call super_admin.change_function('super_admin.label_distributor_login()',
  'if c is null then update',
  $x$if c is null and (auth.uid() is not null or exists (select 1 from super_admin.people where user_id = new.auth_user_id)) then
    raise exception 'This login cannot be used for a distributor.' using errcode = '42501';
  elsif c is null then update$x$);
commit;
notify pgrst, 'reload schema';
