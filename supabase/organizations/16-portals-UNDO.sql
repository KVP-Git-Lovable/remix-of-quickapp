-- UNDO PART 9. No message or announcement is deleted; only the labels go. Refused once a second organization exists.
begin;
set local lock_timeout = '5s';
set local client_min_messages = warning;
set local app.allow_destructive = 'on';
do $$
declare t text; d text;
begin
  if (select count(*) from public.companies) > 1 then raise exception 'There is more than one organization. Nothing was changed.'; end if;
  if not exists (select 1 from super_admin.separated where part = 'portals') then raise exception 'Part 9 is not in place. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part not in ('products', 'shops', 'orders', 'invoices', 'stock', 'settings', 'staff', 'portals')) then raise exception 'Undo the later parts first. Nothing was changed.'; end if;
  drop trigger a1_same_organization on public.notifications;
  for t in select table_name from super_admin.separated where part = 'portals' loop
    execute format('drop policy company_isolation on public.%I', t);
    execute format('drop policy super_admin_can_view on public.%I', t);
    execute format('revoke all on public.%I from super_admin_viewer', t);
    execute format('drop trigger a0_company_label on public.%I', t);
    execute format('alter table public.%I drop column company_id', t);
  end loop;
  for d in select definition from super_admin.original_functions where part = 'portals' loop execute d; end loop;
end $$;
drop function super_admin.portal_company();
delete from super_admin.separated where part = 'portals';
delete from super_admin.original_functions where part = 'portals';
alter table super_admin.original_functions alter column part set default 'staff';
call super_admin.hand_over_functions();     -- the login and invitation functions go back to the owner that obeys the rules
-- The functions that part 9 handed over stay with that owner. That is harmless, and the undo of parts 1 to 3 gives them back.
commit;
notify pgrst, 'reload schema';
