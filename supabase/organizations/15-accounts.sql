-- PART 8: USER ACCOUNTS. Two organizations may each have somebody called "info".
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs parts 1 to 7. Undo: UNDO.sql
--
-- A new account gets the part of the email before the @ as username (info@one.com becomes "info"), and today a username
-- may exist only once in the whole database. So info@two.com could not be created. After this it counts per organization.
-- Nobody logs in with the username; it is only shown and used as a name.
begin;
set local lock_timeout = '5s';
do $$
begin
  if not exists (select 1 from super_admin.separated where part = 'staff') then raise exception 'Part 7 is not in place. Nothing was changed.'; end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_username_key' and pg_get_constraintdef(oid) = 'UNIQUE (username)') then
    raise exception 'The username rule is not as expected. Nothing was changed.'; end if;
end $$;
alter table public.profiles drop constraint profiles_username_key, add constraint profiles_username_key unique (company_id, username);
commit;
notify pgrst, 'reload schema';
