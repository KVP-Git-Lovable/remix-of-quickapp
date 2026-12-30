-- SUPER ADMIN, DATABASE PART. Tested on the practice copy only.
-- Needs steps 1, 2, 3 and 3b first. Undo: super-admin-UNDO.sql
--
-- What it adds
--   A super admin list that nobody can read or change from the app.
--   Four actions for super admins: who am I, list organizations, create an organization, open or close one.
--   One for our server only: link the new organization to its first admin's login.
--   A check at the front door of the web API: a super admin's requests can only READ, and only the tables listed in part 5.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.current_company_id()') is null
     or (select count(*) from pg_policies where schemaname = 'public' and policyname = 'company_isolation'
         and tablename in ('competition_master','competition_skus','competition_contacts','competition_data')) <> 4 then
    raise exception 'Steps 1, 3 and 3b are not all in place. Nothing was changed.';
  end if;
  if exists (select 1 from pg_db_role_setting s, unnest(s.setconfig) c where c like 'pgrst.db_pre_request=%') then
    raise exception 'The web API already has a front door check. The two must be combined first. Nothing was changed.';
  end if;
end $$;

-- 1. PRIVATE TABLES. This schema is not part of the web API and the app has no permission on it.
create schema super_admin;
revoke all on schema super_admin from public;

create table super_admin.people (
  user_id           uuid primary key references auth.users(id) on delete cascade,
  opened_company_id uuid references public.companies(id) on delete set null,   -- the organization being viewed
  added_at          timestamptz not null default now()
);
create table super_admin.first_admins (          -- the first admin each new organization is waiting for
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null unique references public.companies(id) on delete cascade,
  email        text not null,
  full_name    text not null,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  user_id      uuid references auth.users(id) on delete set null,
  completed_at timestamptz
);
create unique index first_admins_email_idx on super_admin.first_admins (lower(email));
create table super_admin.log (                   -- who did what; no foreign keys, so it outlives what it names
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  user_id    uuid,
  action     text not null,
  company_id uuid,
  detail     text
);
-- Safety switch. Creating a second organization today would put the wrong company on invoices (see RESULTS.md),
-- so it stays off until the database owner turns it on.
create table super_admin.settings (
  only_row boolean primary key default true check (only_row),
  allow_new_organizations boolean not null default false
);
insert into super_admin.settings default values;
alter table super_admin.people       enable row level security;
alter table super_admin.first_admins enable row level security;
alter table super_admin.log          enable row level security;
alter table super_admin.settings     enable row level security;

-- 2. WHO IS A SUPER ADMIN
create function public.is_super_admin()
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from super_admin.people where user_id = (select auth.uid())) $$;

-- Did this login use the phone code? Quickapp lets admins log in as other people and reset passwords.
-- Neither gives them the phone code, so neither lets them become a super admin.
create function super_admin.used_phone_code()
returns boolean language sql stable set search_path = ''
as $$ select coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2' $$;

create function super_admin.require()
returns uuid language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_super_admin() then
    raise exception 'Only super admins can do this.' using errcode = '42501';
  end if;
  if not super_admin.used_phone_code() then
    raise exception 'Enter the code from your phone first.' using errcode = '42501';
  end if;
  return auth.uid();
end $$;

-- For the database owner only, in the SQL editor:  select super_admin.add_person('name@example.com');
create function super_admin.add_person(p_email text)
returns text language plpgsql set search_path = ''
as $$
declare u uuid := (select id from auth.users where lower(email) = lower(trim(p_email)));
begin
  if u is null then raise exception 'There is no login with that email.'; end if;
  if not exists (select 1 from auth.mfa_factors where user_id = u and status = 'verified') then
    raise exception 'This person must set up phone codes (two-step login) first.';
  end if;
  if exists (select 1 from public.user_profiles where user_id = u)
     or exists (select 1 from super_admin.first_admins where user_id = u) then
    raise exception 'This login already works inside an organization. Use a separate login for super admin.';
  end if;
  insert into super_admin.people (user_id) values (u) on conflict do nothing;
  update public.profiles set company_id = null where id = u;      -- a super admin belongs to no organization
  insert into super_admin.log (user_id, action, detail) values (u, 'super admin added', current_user);
  return 'added';
end $$;
create function super_admin.remove_person(p_email text)
returns text language plpgsql set search_path = ''
as $$
declare u uuid := (select id from auth.users where lower(email) = lower(trim(p_email)));
begin
  delete from super_admin.people where user_id = u;
  if not found then raise exception 'That email is not a super admin.'; end if;
  insert into super_admin.log (user_id, action, detail) values (u, 'super admin removed', current_user);
  return 'removed';
end $$;

-- 3. THE ORGANIZATION OF WHOEVER IS LOGGED IN. Same as step 1, except that for a super admin it is the one they opened.
create or replace function public.current_company_id()
returns uuid language sql stable security definer set search_path = ''
as $$
  select case
    when public.is_super_admin() then
      (select opened_company_id from super_admin.people where user_id = (select auth.uid()) and super_admin.used_phone_code())
    else (select company_id from public.profiles where id = (select auth.uid()))
  end
$$;

-- 4. THE ACTIONS THE NEW PAGES WILL CALL
create function public.super_admin_me()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('is_super_admin', public.is_super_admin(), 'phone_code_done', super_admin.used_phone_code(),
    'can_create_organizations', (select allow_new_organizations from super_admin.settings),
    'opened_organization', (select jsonb_build_object('id', c.id, 'name', c.name) from public.companies c where c.id = public.current_company_id()))
$$;

create function public.super_admin_list_organizations()
returns table (id uuid, name text, logo_url text, created_at timestamptz, active_people bigint,
               first_admin_id uuid, first_admin_email text, waiting_for_first_admin boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform super_admin.require();
  return query
    select c.id, c.name, c.logo_url, c.created_at,
      (select count(*) from public.profiles p where p.company_id = c.id and p.is_active),
      f.id, f.email, coalesce(f.completed_at is null and f.id is not null, false)
    from public.companies c left join super_admin.first_admins f on f.company_id = c.id
    order by lower(c.name);
end $$;

create function public.super_admin_create_organization(p_name text, p_admin_name text, p_admin_email text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare me uuid := super_admin.require(); c uuid; f uuid;
        v_name text := trim(p_name); v_email text := lower(trim(p_admin_email)); v_admin text := trim(p_admin_name);
begin
  if not (select allow_new_organizations from super_admin.settings) then
    raise exception 'Creating organizations is switched off for now.';
  end if;
  if coalesce(v_name, '') = '' or coalesce(v_admin, '') = '' then
    raise exception 'Enter the organization name and the admin''s name.';
  end if;
  if coalesce(v_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email for the admin.'; end if;
  perform pg_advisory_xact_lock(hashtext('super_admin_create_organization'));    -- one at a time
  if exists (select 1 from public.companies where lower(trim(name)) = lower(v_name)) then
    raise exception 'There is already an organization with this name.';
  end if;
  if exists (select 1 from auth.users where lower(email) = v_email)
     or exists (select 1 from super_admin.first_admins where lower(email) = v_email) then
    raise exception 'This email is already in use. Use a different one for the admin.';
  end if;
  insert into public.companies (name) values (v_name) returning id into c;
  insert into super_admin.first_admins (company_id, email, full_name, created_by) values (c, v_email, v_admin, me) returning id into f;
  insert into super_admin.log (user_id, action, company_id, detail) values (me, 'organization created', c, v_name);
  return jsonb_build_object('organization_id', c, 'first_admin_id', f);
end $$;

-- Our server calls this straight after it creates the admin's login. Nobody can call it from a browser.
create function public.super_admin_link_first_admin(p_first_admin_id uuid, p_user_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare f super_admin.first_admins; sp uuid;
begin
  select * into f from super_admin.first_admins where id = p_first_admin_id for update;
  if not found then raise exception 'Unknown request.'; end if;
  if f.completed_at is not null then
    if f.user_id = p_user_id then return; end if;                 -- safe to repeat
    raise exception 'This organization already has its first admin.';
  end if;
  if not exists (select 1 from auth.users where id = p_user_id and lower(email) = lower(f.email)) then
    raise exception 'This login does not have the email that was entered for the admin.';
  end if;
  if exists (select 1 from super_admin.people where user_id = p_user_id)
     or exists (select 1 from public.user_profiles where user_id = p_user_id)
     or exists (select 1 from public.profiles where id = p_user_id and company_id is not null) then
    raise exception 'This login is already used elsewhere.';
  end if;
  select id into sp from public.security_profiles where name = 'System Administrator' and is_system and is_active;
  if sp is null then raise exception 'The System Administrator profile is missing.'; end if;
  update public.profiles set company_id = f.company_id, full_name = f.full_name, must_change_password = true where id = p_user_id;
  if not found then raise exception 'This login has no profile yet.'; end if;
  insert into public.user_profiles (user_id, profile_id) values (p_user_id, sp);
  insert into public.user_roles (user_id, role) values (p_user_id, 'admin'), (p_user_id, 'user') on conflict do nothing;
  insert into public.employees (user_id) values (p_user_id) on conflict do nothing;
  update super_admin.first_admins set user_id = p_user_id, completed_at = now() where id = f.id;
  insert into super_admin.log (user_id, action, company_id, detail) values (p_user_id, 'first admin linked', f.company_id, f.email);
end $$;

-- Open an organization to view it, or send nothing to go back to the list.
create function public.super_admin_open_organization(p_company_id uuid default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare me uuid := super_admin.require();
begin
  if p_company_id is not null and not exists (select 1 from public.companies where id = p_company_id) then
    raise exception 'There is no such organization.';
  end if;
  update super_admin.people set opened_company_id = p_company_id where user_id = me;
  insert into super_admin.log (user_id, action, company_id)
    values (me, case when p_company_id is null then 'closed organization' else 'opened organization' end, p_company_id);
  return public.super_admin_me();
end $$;

-- 5. WHAT A SUPER ADMIN CAN READ: only these tables, and only the opened organization's rows.
-- As each later step separates a table, add it to this list. Tables not listed are refused, never mixed.
create role super_admin_viewer nologin;
grant super_admin_viewer to authenticator with inherit false, set true;
grant usage on schema public to super_admin_viewer;
grant select on public.companies, public.competition_master, public.competition_skus,
                public.competition_contacts, public.competition_data to super_admin_viewer;
do $$   -- people: everything except password hints, recovery emails and invitation codes
begin
  execute (select format('grant select (%s) on public.profiles to super_admin_viewer', string_agg(quote_ident(attname), ', '))
           from pg_attribute where attrelid = 'public.profiles'::regclass and attnum > 0 and not attisdropped
           and attname not in ('hint_question', 'hint_answer', 'recovery_email', 'invitation_token'));
end $$;
do $$
declare t text; k text;
begin
  foreach t in array array['companies','profiles','competition_master','competition_skus','competition_contacts','competition_data'] loop
    k := case t when 'companies' then 'id' else 'company_id' end;
    execute format('create policy super_admin_can_view on public.%I for select to super_admin_viewer
                    using (%I = (select public.current_company_id()))', t, k);
    execute format('create policy super_admin_only_opened on public.%I as restrictive for select to super_admin_viewer
                    using (%I = (select public.current_company_id()))', t, k);
  end loop;
end $$;

-- 6. THE FRONT DOOR. Runs before every web API request. For everyone except super admins it changes nothing.
create function public.super_admin_front_door()
returns void language plpgsql set search_path = ''
as $$
declare p text;
begin
  if auth.uid() is null then return; end if;                       -- keep these two lines apart: visitors may not run the second
  if not public.is_super_admin() then return; end if;
  p := regexp_replace(coalesce(current_setting('request.path', true), ''), '^/rest/v1', '');
  if p in ('/rpc/super_admin_create_organization', '/rpc/super_admin_open_organization') then
    null;                                                          -- the only two that may write
  elsif p in ('/rpc/super_admin_me', '/rpc/super_admin_list_organizations') or p ~ '^/[A-Za-z0-9_]+$' then
    perform set_config('transaction_read_only', 'on', true);       -- cannot be turned back on in the same request
  else
    raise exception 'Not available to super admins yet.' using errcode = '42501';
  end if;
  set local role super_admin_viewer;
end $$;

-- Files are saved outside the web API, so they need their own rule.
create policy super_admin_no_upload on storage.objects as restrictive for insert to authenticated
  with check (not (select public.is_super_admin()));
create policy super_admin_no_change on storage.objects as restrictive for update to authenticated
  using (not (select public.is_super_admin()));
create policy super_admin_no_delete on storage.objects as restrictive for delete to authenticated
  using (not (select public.is_super_admin()));

-- 7. WHO MAY CALL WHAT. New functions here are open to everyone by default, so close them all, then open what is needed.
do $$
declare f regprocedure; r text;
begin
  for f in select oid from pg_proc where (pronamespace = 'public'::regnamespace
             and (proname like 'super\_admin\_%' or proname = 'is_super_admin')) or pronamespace = 'super_admin'::regnamespace loop
    for r in select distinct case a.grantee when 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end
             from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = f and a.grantee <> p.proowner loop
      execute format('revoke all on function %s from %s', f, r);
    end loop;
  end loop;
end $$;
grant execute on function public.super_admin_front_door() to anon, authenticated, service_role;
grant execute on function public.is_super_admin() to authenticated, super_admin_viewer;
grant execute on function public.current_company_id() to super_admin_viewer;
grant execute on function public.super_admin_me(), public.super_admin_list_organizations(),
  public.super_admin_create_organization(text, text, text), public.super_admin_open_organization(uuid) to super_admin_viewer;
grant execute on function public.super_admin_link_first_admin(uuid, uuid) to service_role;
commit;

-- 8. TURN THE FRONT DOOR ON. Last, once everything it needs is saved.
alter role authenticator set pgrst.db_pre_request = 'public.super_admin_front_door';
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
