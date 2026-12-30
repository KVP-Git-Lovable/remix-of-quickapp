-- STEP 3b: SEPARATE THE COMPETITOR REPORTS FROM SHOP VISITS (competition_data).
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs steps 1, 2 and 3 first. Do this while there is still only one company.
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
  if (select count(*) from pg_policies where schemaname = 'public' and policyname = 'company_isolation'
      and tablename in ('competition_master','competition_skus','competition_contacts')) <> 3 then
    raise exception 'Step 3 is not in place. Nothing was changed.';
  end if;
end $$;

-- Add the label, already filled in for the reports that exist. There is one company, so it is also the writer's.
do $$
declare c uuid := (select id from public.companies);
begin
  execute format('alter table public.competition_data add column company_id uuid default %L references public.companies(id) on delete restrict', c);
end $$;

-- From now on the database fills in the writer's company itself, and never allows a blank.
alter table public.competition_data
  alter column company_id set default public.current_company_id(), alter column company_id set not null;
create index competition_data_company_id_idx on public.competition_data (company_id);

-- The rule, on top of today's rules (staff see their own reports, admins see everyone's).
-- The competitor, and the product if one is given, must be ones this person's company can see.
create policy company_isolation on public.competition_data
  as restrictive for all
  using      (company_id = (select public.current_company_id()))
  with check (company_id = (select public.current_company_id())
              and exists (select 1 from public.competition_master m where m.id = competitor_id)
              and (sku_id is null or exists (select 1 from public.competition_skus s where s.id = sku_id)));

commit;
notify pgrst, 'reload schema';

-- CHECK: must be 0 (reports whose label differs from their writer's).
select count(*) as wrong_labels
from public.competition_data d join public.profiles p on p.id = d.user_id
where d.company_id is distinct from p.company_id;
