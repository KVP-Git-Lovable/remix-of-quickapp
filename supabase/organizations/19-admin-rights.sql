-- PART 12: ONLY REAL ADMINISTRATORS COUNT AS ADMINS. Tested on the practice copy only.
-- Works on today's database and after parts 1 to 11. Everything runs or nothing does. Undo: UNDO.sql
--
-- The database treats every role (security profile) marked "system" as admin. Field Sales Executive and Sales Manager carry that mark too.
-- 12a takes the mark away from every role except System Administrator. 12b to 12g keep the daily work that only worked because of the mark.
begin;
set local lock_timeout = '5s';
do $$
begin
  if to_regclass('admin_rights.roles_before') is not null then raise exception 'Part 12 is already in place. Nothing was changed.'; end if;
  if not exists (select 1 from public.user_profiles up join public.security_profiles sp on sp.id = up.profile_id
                 where sp.name = 'System Administrator' and sp.is_system and sp.is_active) then
    raise exception 'Nobody has the role System Administrator. Nothing was changed.';
  end if;
end $$;

-- What was there before, for the undo. A private place: the app cannot reach it.
create schema admin_rights;
revoke all on schema admin_rights from public;
create table admin_rights.roles_before as select id, name from public.security_profiles where is_system and name <> 'System Administrator';
create table admin_rights.functions_before (definition text not null);

-- 12a. The correction itself.
update public.security_profiles set is_system = false where id in (select id from admin_rights.roles_before);

-- 12b. Managers and their team. The present rules look in the table "employees", which a manager who is not an admin cannot read,
--      so they never worked for such a manager. These rules ask the existing function for the team instead. Salaries stay closed.
do $$
declare t record;
begin
  for t in select * from (values
      ('leave_balance', 'user_id'), ('regularization_requests', 'user_id'), ('leave_applications', 'user_id'),
      ('activity_events', 'user_id'), ('competition_data', 'user_id'), ('joint_sales_feedback', 'fse_user_id'),
      ('gamification_points', 'user_id'), ('gps_tracking_stops', 'user_id'), ('daily_gps_distance', 'user_id'),
      ('retailer_payment_collections', 'collected_by_user_id'), ('branding_requests', 'user_id'), ('stock', 'user_id'),
      ('user_expense_config', 'user_id'), ('performance_comments', 'user_id')) v(name, person) loop
    execute format('create policy managers_see_their_team on public.%I for select to authenticated using (%I in (select s.subordinate_user_id from public.get_all_subordinates((select auth.uid())) s where s.level > 0))', t.name, t.person);
  end loop;
end $$;
create policy managers_decide_for_their_team on public.leave_applications for update to authenticated
  using (user_id in (select s.subordinate_user_id from public.get_all_subordinates((select auth.uid())) s where s.level > 0))
  with check (user_id in (select s.subordinate_user_id from public.get_all_subordinates((select auth.uid())) s where s.level > 0));
create policy managers_decide_for_their_team on public.regularization_requests for update to authenticated
  using (user_id in (select s.subordinate_user_id from public.get_all_subordinates((select auth.uid())) s where s.level > 0))
  with check (user_id in (select s.subordinate_user_id from public.get_all_subordinates((select auth.uid())) s where s.level > 0));
create policy managers_comment_on_their_team on public.performance_comments for update to authenticated
  using (user_id in (select s.subordinate_user_id from public.get_all_subordinates((select auth.uid())) s where s.level > 0))
  with check (user_id in (select s.subordinate_user_id from public.get_all_subordinates((select auth.uid())) s where s.level > 0));

-- 12c. Who reports to whom, for a manager's whole team (before: direct reports only). 12d. Colleagues to choose from when handing over a beat: names only.
do $$
declare c record; d text;
begin
  for c in select * from (values
      ('public.list_team_members()', E'    OR e.manager_id = auth.uid()\n',
       E'    OR e.manager_id = auth.uid()\n    OR e.user_id IN (SELECT s.subordinate_user_id FROM public.get_all_subordinates(auth.uid()) s)\n'),
      ('public.get_profiles_for_selector()', E'      public.has_role(auth.uid(), ''admin''::public.app_role)\n',
       E'      public.has_role(auth.uid(), ''admin''::public.app_role)\n      OR\n      -- May hand over a beat, so may choose a colleague\n      public.user_has_permission(auth.uid(), ''action_beat_transfer'', ''can_edit'')\n')) v(f, old, new) loop
    d := pg_get_functiondef(c.f::regprocedure);
    if (length(d) - length(replace(d, c.old, ''))) / length(c.old) <> 1 then raise exception '% is not as expected. Nothing was changed.', c.f; end if;
    insert into admin_rights.functions_before values (d);
    execute replace(d, c.old, c.new);
  end loop;
end $$;

-- 12e. A collected payment that is sent twice (the phone lost its connection halfway) must not get stuck.
--      The person who collected it may send it again, but the saved payment stays exactly as it was. Our own database functions are not affected.
create policy collector_may_send_again on public.retailer_payment_collections for update to authenticated
  using (collected_by_user_id = (select auth.uid())) with check (collected_by_user_id = (select auth.uid()));
create function public.keep_collected_payment() returns trigger language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if not public.is_system_admin(auth.uid()) then return old; end if;
  end if;
  return new;
end $$;
create trigger a_keep_collected_payment before update on public.retailer_payment_collections for each row execute function public.keep_collected_payment();

-- 12f. "Ask to share this shop" sends a message to the shop's owner. Only that message, only to that owner, only in one's own name.
create function admin_rights.owns_shop(shop uuid, person uuid) returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.retailers r where r.id = shop and person in (r.user_id, r.owner_id)) $$;
revoke all on function admin_rights.owns_shop(uuid, uuid) from public;
grant execute on function admin_rights.owns_shop(uuid, uuid) to authenticated;
create policy ask_owner_to_share_shop on public.notifications for insert to authenticated
  with check (type = 'retailer_share_request' and metadata->>'requested_by' = (select auth.uid())::text
              and admin_rights.owns_shop(retailer_id, user_id));

-- 12g. How long somebody looked at a page could be saved, but only by those who can read the row.
create policy people_see_own_page_views on public.user_page_views for select to authenticated using (user_id = (select auth.uid()));

-- 12h. A person may change the shops in their own name, if their role has "edit shop" (action_retailer_edit). Shops of colleagues and on shared beats stay closed,
--      and a shop can't be put in somebody else's name. What the shop owes, its verification and its owner stay as they are, unless the role
--      may edit the whole My Retailers module, as administrators do. Our own database functions are not affected.
create policy people_change_own_shops on public.retailers for update to authenticated
  using (user_id = (select auth.uid()) and (select public.user_has_permission(auth.uid(), 'action_retailer_edit', 'can_edit')))
  with check (user_id = (select auth.uid()) and (select public.user_has_permission(auth.uid(), 'action_retailer_edit', 'can_edit')));
create function public.keep_shop_balance_and_checks() returns trigger language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if not public.user_has_permission(auth.uid(), 'module_my_retailers', 'can_edit') then
      new.pending_amount := old.pending_amount;
      new.advance_credit := old.advance_credit;
      new.legacy_direct_paid := old.legacy_direct_paid;
      new.verified := old.verified;
      new.verified_by := old.verified_by;
      new.verified_by_name := old.verified_by_name;
      new.verified_at := old.verified_at;
      new.verification_status := old.verification_status;
      new.verification_method := old.verification_method;
      new.verification_notes := old.verification_notes;
      new.verification_score := old.verification_score;
      new.retailer_confirmed := old.retailer_confirmed;
      new.whatsapp_verified := old.whatsapp_verified;
      new.unverified_order_count := old.unverified_order_count;
      new.owner_id := old.owner_id;
      new.owner_name := old.owner_name;
      new.created_by := old.created_by;
    end if;
  end if;
  return new;
end $$;
create trigger a_keep_shop_balance_and_checks before update on public.retailers for each row execute function public.keep_shop_balance_and_checks();
commit;
notify pgrst, 'reload schema';
