-- STEP 1: GIVE EVERY PERSON A COMPANY LABEL, AND LOCK IT.
-- PREPROD VERSION. Tested on the practice copy only.
-- Everything between BEGIN and COMMIT succeeds together or not at all.
begin;
set local lock_timeout = '5s';   -- give up rather than block people who are working

-- Stop unless there is exactly one company.
do $$
begin
  if (select count(*) from public.companies) <> 1 then
    raise exception 'Expected exactly one company. Nothing was changed.';
  end if;
end $$;

-- 1a. Add the label, already filled in for everyone. A company that still has people cannot be deleted.
-- Filling it in this way does not count as editing each person, so no other automatic action runs.
do $$
declare c uuid := (select id from public.companies);
begin
  execute format('alter table public.profiles add column company_id uuid default %L references public.companies(id) on delete restrict', c);
end $$;
alter table public.profiles alter column company_id drop default;
create index profiles_company_id_idx on public.profiles (company_id);

-- 1b. A small lookup: "which company is the person who is logged in?"
create function public.current_company_id()
returns uuid language sql stable security definer set search_path = ''
as $$ select company_id from public.profiles where id = (select auth.uid()) $$;
revoke all on function public.current_company_id() from public, anon;
grant execute on function public.current_company_id() to authenticated, service_role;

-- 1c. Lock the label: nobody using the app can set or change it, admins included.
create function public.lock_profile_company()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.company_id := null;            -- ignore any company sent by the app
    elsif new.company_id is distinct from old.company_id then
      raise exception 'The company on a profile cannot be changed from the app.';
    end if;
  end if;
  return new;
end $$;
create trigger lock_profile_company
  before insert or update on public.profiles
  for each row execute function public.lock_profile_company();

commit;
notify pgrst, 'reload schema';

-- CHECK: must be 0.
select count(*) as people_without_company from public.profiles where company_id is null;
