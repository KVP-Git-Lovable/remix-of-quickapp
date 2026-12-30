-- UNDO STEP 3b. Reports are kept; only the labels go. Do this before undoing step 3.
begin;
set local lock_timeout = '5s';
set local app.allow_destructive = 'on';   -- the database may refuse to take a column off unless this is set
drop policy company_isolation on public.competition_data;
alter table public.competition_data drop column company_id;   -- also removes its index
commit;
notify pgrst, 'reload schema';
