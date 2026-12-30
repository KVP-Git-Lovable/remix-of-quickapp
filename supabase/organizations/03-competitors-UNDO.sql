-- UNDO STEP 3. Competitors, products and contacts are kept; only the labels go.
begin;
set local lock_timeout = '5s';
set local app.allow_destructive = 'on';   -- the database may refuse to take a column off unless this is set
drop policy company_isolation on public.competition_contacts;
drop policy company_isolation on public.competition_skus;
drop policy company_isolation on public.competition_master;
alter table public.competition_contacts drop column company_id;
alter table public.competition_skus     drop column company_id;
alter table public.competition_master   drop column company_id;
commit;
notify pgrst, 'reload schema';
