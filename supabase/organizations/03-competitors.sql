-- STEP 3: SEPARATE THE THREE COMPETITOR TABLES BY COMPANY.
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs steps 1 and 2 first.
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select count(*) from public.companies) <> 1 then
    raise exception 'Expected exactly one company. Nothing was changed.';
  end if;
  if exists (select 1 from public.profiles where company_id is null) then
    raise exception 'Some people have no company yet. Finish steps 1 and 2 first.';
  end if;
end $$;

-- 3a. Add the label to each table, already filled in for the rows that exist.
do $$
declare c uuid := (select id from public.companies);
begin
  execute format('alter table public.competition_master add column company_id uuid default %L references public.companies(id) on delete restrict', c);
  execute format('alter table public.competition_skus add column company_id uuid default %L references public.companies(id) on delete restrict', c);
  execute format('alter table public.competition_contacts add column company_id uuid default %L references public.companies(id) on delete restrict', c);
end $$;

-- 3b. From now on the database fills in the company itself, and never allows a blank.
alter table public.competition_master
  alter column company_id set default public.current_company_id(), alter column company_id set not null;
alter table public.competition_skus
  alter column company_id set default public.current_company_id(), alter column company_id set not null;
alter table public.competition_contacts
  alter column company_id set default public.current_company_id(), alter column company_id set not null;

create index competition_master_company_id_idx   on public.competition_master (company_id);
create index competition_skus_company_id_idx     on public.competition_skus (company_id);
create index competition_contacts_company_id_idx on public.competition_contacts (company_id);

-- 3c. The rule. "Restrictive" means it applies on top of today's rules, for everyone.
create policy company_isolation on public.competition_master
  as restrictive for all
  using      (company_id = (select public.current_company_id()))
  with check (company_id = (select public.current_company_id()));

-- Products and contacts must also belong to a competitor this person can see.
create policy company_isolation on public.competition_skus
  as restrictive for all
  using      (company_id = (select public.current_company_id()))
  with check (company_id = (select public.current_company_id())
              and exists (select 1 from public.competition_master m where m.id = competitor_id));
create policy company_isolation on public.competition_contacts
  as restrictive for all
  using      (company_id = (select public.current_company_id()))
  with check (company_id = (select public.current_company_id())
              and exists (select 1 from public.competition_master m where m.id = competitor_id));

commit;
notify pgrst, 'reload schema';

-- CHECK: must return 3 rows.
select tablename, policyname, permissive from pg_policies
where schemaname = 'public' and policyname = 'company_isolation';
