-- UNDO STEP 1. Undo steps 3 and 2 first.
begin;
set local lock_timeout = '5s';
set local app.allow_destructive = 'on';   -- the database may refuse to take a column off unless this is set
drop trigger lock_profile_company on public.profiles;
drop function public.lock_profile_company();
drop function public.current_company_id();
alter table public.profiles drop column company_id;   -- also removes its index
commit;
notify pgrst, 'reload schema';
