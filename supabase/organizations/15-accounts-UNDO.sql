-- UNDO OF PART 8. Puts "a username may exist only once in the whole database" back.
begin;
set local lock_timeout = '5s';
do $$
begin
  if (select count(*) from public.companies) > 1 then raise exception 'There is more than one organization. Nothing was changed.'; end if;
end $$;
alter table public.profiles drop constraint profiles_username_key, add constraint profiles_username_key unique (username);
commit;
notify pgrst, 'reload schema';
