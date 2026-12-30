-- UNDO PART 7. No staff data is deleted; only the labels go. Refused once a second organization exists.
begin;
set local lock_timeout = '5s';
set local client_min_messages = warning;
set local app.allow_destructive = 'on';
do $$
declare t text; d text;
begin
  if (select count(*) from public.companies) > 1 then raise exception 'There is more than one organization. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part not in ('products', 'shops', 'orders', 'invoices', 'stock', 'settings', 'staff')) then raise exception 'Undo the later parts first. Nothing was changed.'; end if;
  if not exists (select 1 from super_admin.separated where part = 'staff') then raise exception 'Part 7 is not in place. Nothing was changed.'; end if;
  perform cron.alter_job(jobid, command := o.command) from super_admin.original_jobs o join cron.job j using (jobid) where j.jobname in ('monthly-leave-accrual', 'expire_user_delegations');
  delete from super_admin.original_jobs o using cron.job j where j.jobid = o.jobid and j.jobname in ('monthly-leave-accrual', 'expire_user_delegations');
  drop trigger copy_staff_settings on public.companies;
  drop function super_admin.copy_staff_settings();
  drop policy "company files: staff" on storage.objects;
  for t in select table_name from super_admin.separated where part = 'staff' loop
    execute format('drop policy company_isolation on public.%I', t);
    execute format('drop policy super_admin_can_view on public.%I', t);
    execute format('revoke all on public.%I from super_admin_viewer', t);
    execute format('drop trigger a0_company_label on public.%I', t);
    execute format('drop trigger if exists a1_same_organization on public.%I', t);
  end loop;
  for d in select definition from super_admin.original_functions where part = 'staff' loop execute d; end loop;
end $$;
drop trigger remember_removed_person on public.profiles;
drop function super_admin.remember_removed_person(), super_admin.check_same_organization();
drop table super_admin.removed_people;
alter table public.activity_types                  drop constraint activity_types_code_key,                  add constraint activity_types_code_key unique (code);
alter table public.attendance_daily_admin_summary  drop constraint attendance_daily_admin_summary_date_key,  add constraint attendance_daily_admin_summary_date_key unique (date);
alter table public.expense_categories              drop constraint expense_categories_name_key,              add constraint expense_categories_name_key unique (name);
alter table public.expense_groups                  drop constraint expense_groups_name_key,                  add constraint expense_groups_name_key unique (name);
alter table public.holidays                        drop constraint holidays_date_year_key,                   add constraint holidays_date_year_key unique (date, year);
alter table public.leave_types                     drop constraint leave_types_name_key,                     add constraint leave_types_name_key unique (name);
alter table public.leave_types                     drop constraint leave_types_code_key,                     add constraint leave_types_code_key unique (code);
alter table public.role_definitions                drop constraint role_definitions_role_name_key,           add constraint role_definitions_role_name_key unique (role_name);
alter table public.security_profiles               drop constraint security_profiles_name_key,               add constraint security_profiles_name_key unique (name);
drop index public.one_row_auto_end_day; create unique index one_row_auto_end_day on public.auto_end_day_policy ((true));
drop index public.global_leave_policy_singleton; create unique index global_leave_policy_singleton on public.global_leave_policy ((true));
drop index public.one_row_global_leave; create unique index one_row_global_leave on public.global_leave_policy ((true));
drop index public.one_row_regularization; create unique index one_row_regularization on public.regularization_policy ((true));
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'staff' and not had_company loop execute format('alter table public.%I drop column company_id', t); end loop;
end $$;
drop index public.employee_directory_company_idx;
alter table public.employee_directory alter column company_id drop default, alter column company_id drop not null;
delete from super_admin.separated where part = 'staff';
delete from super_admin.original_functions where part = 'staff';
alter table super_admin.original_functions alter column part set default 'settings';
-- The functions stay with the owner that obeys the rules. That is harmless, and the undo of parts 1 to 3 gives them back.
commit;
notify pgrst, 'reload schema';
