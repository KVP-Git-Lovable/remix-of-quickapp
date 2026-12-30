-- UNDO PART 12. The roles get their admin mark back, and the added rules go. Changes no other data.
begin;
set local lock_timeout = '5s';
do $$
declare d text; t record;
begin
  if to_regclass('admin_rights.roles_before') is null then raise exception 'Part 12 is not in place. Nothing was changed.'; end if;
  for d in select definition from admin_rights.functions_before loop execute d; end loop;
  for t in select tablename, policyname from pg_policies where schemaname = 'public' and policyname in ('managers_see_their_team', 'managers_decide_for_their_team',
      'managers_comment_on_their_team', 'collector_may_send_again', 'ask_owner_to_share_shop', 'people_see_own_page_views', 'people_change_own_shops') loop
    execute format('drop policy %I on public.%I', t.policyname, t.tablename);
  end loop;
end $$;
drop trigger a_keep_collected_payment on public.retailer_payment_collections;
drop function public.keep_collected_payment();
drop trigger a_keep_shop_balance_and_checks on public.retailers;
drop function public.keep_shop_balance_and_checks();
update public.security_profiles set is_system = true where id in (select id from admin_rights.roles_before);
drop schema admin_rights cascade;
commit;
notify pgrst, 'reload schema';
