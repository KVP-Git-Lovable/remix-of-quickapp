-- PART 7: STAFF DATA, EACH ORGANIZATION ITS OWN: employees, roles and rights, attendance, leave, expenses, activities, approvals.
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs parts 1 to 6. Everything runs or nothing does. Undo: UNDO.sql
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('super_admin.for_each_organization(text)') is null then raise exception 'Parts 1 to 6 are not in place. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part = 'staff') then raise exception 'Part 7 is already in place. Nothing was changed.'; end if;
  if (select count(*) from public.companies) <> 1 then raise exception 'Expected exactly one company. Nothing was changed.'; end if;
end $$;

-- 7a. The tables. (feature_flags stays shared: it describes the app itself. Each organization has its own on/off choices per role and person.)
insert into super_admin.separated (table_name, part, had_company)
select t, 'staff', t = 'employee_directory' from unnest(array[
    'accrual_config', 'activity_attachments', 'activity_events', 'activity_types', 'additional_expenses',
    'approval_audit_log', 'approval_requests', 'approval_steps', 'approval_workflows', 'approvers',
    'aspirations_and_preferences', 'attendance', 'attendance_daily_admin_summary', 'attendance_user_monthly_summary',
    'auto_end_day_policy', 'competencies', 'competency_coaching_notes', 'coverage_permission_assignments',
    'daily_gps_distance', 'device_battery_logs', 'education_history', 'emergency_contacts', 'employee_competencies',
    'employee_connections', 'employee_directory', 'employee_documents', 'employee_market_visits', 'employee_recommendations',
    'employees', 'event_team_members', 'expense_approval_rules', 'expense_categories', 'expense_group_members',
    'expense_groups', 'expense_master_config', 'global_leave_policy', 'gps_tracking', 'gps_tracking_stops', 'holidays',
    'leave_accrual_log', 'leave_applications', 'leave_approval_workflow', 'leave_balance', 'leave_holidays_bridge',
    'leave_policy', 'leave_type_policy_override', 'leave_types', 'onboarding_tasks', 'permission_set_group_permissions',
    'permission_set_group_users', 'permission_set_groups', 'petty_cash_funds', 'petty_cash_limits', 'petty_cash_transactions',
    'profile_attachments', 'profile_object_permissions', 'qa_activity_attachments', 'qa_activity_events', 'qa_attendance',
    'qa_education_history', 'qa_emergency_contacts', 'qa_employee_connections', 'qa_employee_recommendations',
    'qa_gps_tracking', 'qa_gps_tracking_stops', 'qa_leave_applications', 'qa_leave_balance', 'qa_petty_cash_transactions',
    'qa_regularization_requests', 'qa_user_onboarding_progress', 'qa_work_experiences', 'regularization_policy',
    'regularization_requests', 'role_definitions', 'role_feature_config', 'security_profiles', 'team_expense_config',
    'user_approvals', 'user_delegations', 'user_expense_config', 'user_feature_config', 'user_invitations',
    'user_leave_policy', 'user_object_permissions', 'user_onboarding_progress', 'user_profiles', 'user_roles',
    'user_status_log', 'work_experiences', 'workflow_steps'
  ]) t;
alter table super_admin.original_functions alter column part set default 'staff';
-- The employee directory already has the column. People in it without an organization belong to the only one there is.
alter table public.employee_directory disable trigger user;
update public.employee_directory set company_id = (select id from public.companies) where company_id is null;
alter table public.employee_directory enable trigger user;

-- 7b. Labels. The label also follows a kind of leave and a petty cash fund, and refuses to join those of two organizations.
insert into super_admin.original_functions (function_name, definition)
  select 'label trigger on ' || table_name, replace(pg_get_triggerdef(g.oid), 'CREATE TRIGGER', 'CREATE OR REPLACE TRIGGER')
  from super_admin.separated join pg_trigger g on g.tgrelid = ('public.' || quote_ident(table_name))::regclass and g.tgname = 'a0_company_label';
call super_admin.change_function('super_admin.add_label_trigger(text)', $x$('source_id','retailers','id'),$x$,
  $x$('leave_type_id','leave_types','id'), ('fund_id','petty_cash_funds','id'), ('activity_event_id','activity_events','id'), ('source_id','retailers','id'),$x$,
  $x$'awarded_by_user_id',$x$, $x$'awarded_by_user_id','requester_id','approver_id','from_user_id','follower_id','reports_to_profile_id',$x$);
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'staff' order by 1 loop call super_admin.add_label_column(t); end loop;
  for t in select table_name from super_admin.separated order by 1 loop call super_admin.add_label_trigger(t); end loop;
end $$;

-- 7c. A row about a person must belong to that person's organization. Otherwise an admin could give a role, or a manager, to somebody else's staff.
create function super_admin.check_same_organization()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare r jsonb := to_jsonb(new); col text;
begin
  foreach col in array tg_argv loop
    if exists (select 1 from public.profiles where id = (r ->> col)::uuid and company_id <> new.company_id) then
      raise exception 'This % row and its % belong to different organizations.', tg_table_name, col using errcode = '42501';
    end if;
  end loop;
  return new;
end $$;
revoke all on function super_admin.check_same_organization() from public;
do $$
declare x record;
begin
  for x in select s.table_name, string_agg(quote_ident(attname), ', ' order by attnum) as cols, string_agg(quote_literal(attname), ', ' order by attnum) as args
           from super_admin.separated s join pg_attribute a on a.attrelid = ('public.' || quote_ident(s.table_name))::regclass and attnum > 0 and not attisdropped and atttypid = 'uuid'::regtype
           where part = 'staff' and attname in ('user_id', 'manager_id', 'secondary_manager_id', 'requester_id', 'approver_id', 'from_user_id', 'to_user_id', 'follower_id', 'following_id', 'recommender_id', 'reports_to_profile_id') group by 1 loop
    execute format('create trigger a1_same_organization before insert or update of company_id, %s on public.%I for each row execute function super_admin.check_same_organization(%s)', x.cols, x.table_name, x.args);
  end loop;
end $$;

-- 7d. "No two alike", and "only one policy", count per organization.
alter table public.activity_types                  drop constraint activity_types_code_key,                  add constraint activity_types_code_key unique (company_id, code);
alter table public.attendance_daily_admin_summary  drop constraint attendance_daily_admin_summary_date_key,  add constraint attendance_daily_admin_summary_date_key unique (company_id, date);
alter table public.expense_categories              drop constraint expense_categories_name_key,              add constraint expense_categories_name_key unique (company_id, name);
alter table public.expense_groups                  drop constraint expense_groups_name_key,                  add constraint expense_groups_name_key unique (company_id, name);
alter table public.holidays                        drop constraint holidays_date_year_key,                   add constraint holidays_date_year_key unique (company_id, date, year);
alter table public.leave_types                     drop constraint leave_types_name_key,                     add constraint leave_types_name_key unique (company_id, name);
alter table public.leave_types                     drop constraint leave_types_code_key,                     add constraint leave_types_code_key unique (company_id, code);
alter table public.role_definitions                drop constraint role_definitions_role_name_key,           add constraint role_definitions_role_name_key unique (company_id, role_name);
alter table public.security_profiles               drop constraint security_profiles_name_key,               add constraint security_profiles_name_key unique (company_id, name);
drop index public.one_row_auto_end_day; create unique index one_row_auto_end_day on public.auto_end_day_policy (company_id);
drop index public.global_leave_policy_singleton; create unique index global_leave_policy_singleton on public.global_leave_policy (company_id);
drop index public.one_row_global_leave; create unique index one_row_global_leave on public.global_leave_policy (company_id);
drop index public.one_row_regularization; create unique index one_row_regularization on public.regularization_policy (company_id);

-- 7e. Files of people who were removed still belong to their organization (today everybody belongs to the one that exists).
create table super_admin.removed_people (person text primary key, company_id uuid not null references public.companies(id));
alter table super_admin.removed_people enable row level security;
insert into super_admin.removed_people
  select distinct x.person, (select id from public.companies)
  from (select owner_id from storage.objects union select (storage.foldername(name))[1] from storage.objects where bucket_id in ('competition-photos', 'expense-bills', 'attendance-photos')) x(person)
  where x.person ~ '^[0-9a-f-]{36}$' and not exists (select 1 from public.profiles p where p.id::text = x.person);
create function super_admin.remember_removed_person()
returns trigger language plpgsql security definer set search_path = ''
as $$ begin
  if old.company_id is not null then insert into super_admin.removed_people values (old.id::text, old.company_id) on conflict (person) do update set company_id = excluded.company_id; end if;
  return null;
end $$;
revoke all on function super_admin.remember_removed_person() from public;
create trigger remember_removed_person after delete on public.profiles for each row execute function super_admin.remember_removed_person();

-- 7f. Work without a login uses the policies, rules and admins of the organization of the person or row it is about.
call super_admin.change_function('public.apply_regularization_to_attendance()',
  $x$FROM regularization_policy LIMIT 1;$x$, $x$FROM regularization_policy WHERE company_id = NEW.company_id LIMIT 1;$x$);
call super_admin.change_function('public.auto_approve_regularization()',
  $x$FROM regularization_policy LIMIT 1;$x$, $x$FROM regularization_policy WHERE company_id = NEW.company_id LIMIT 1;$x$);
call super_admin.change_function('public.calculate_leave_days(date,date,uuid,boolean)',
  $x$h.holiday_date = d::DATE$x$, $x$h.holiday_date = d::DATE AND h.company_id = (SELECT company_id FROM leave_types WHERE id = p_leave_type_id)$x$);
call super_admin.change_function('public.resolve_effective_leave_policy(uuid)',
  $x$FROM global_leave_policy LIMIT 1;$x$, $x$FROM global_leave_policy WHERE company_id = (SELECT company_id FROM leave_types WHERE id = p_leave_type_id) LIMIT 1;$x$);
call super_admin.change_function('public.resolve_effective_leave_policy(uuid,uuid)',
  $x$FROM global_leave_policy LIMIT 1;$x$, $x$FROM global_leave_policy WHERE company_id = (SELECT company_id FROM leave_types WHERE id = p_leave_type_id) LIMIT 1;$x$);
call super_admin.change_function('public.trigger_create_expense_approval_request()',
  $x$AND r.condition_type = 'amount_range'$x$, $x$AND r.company_id = NEW.company_id AND r.condition_type = 'amount_range'$x$,
  $x$WHERE ec.name = NEW.category$x$, $x$WHERE ec.company_id = NEW.company_id AND ec.name = NEW.category$x$,
  $x$AND r.condition_type = 'always'$x$, $x$AND r.company_id = NEW.company_id AND r.condition_type = 'always'$x$,
  $x$WHERE entity_type = 'expense' AND is_default = true$x$, $x$WHERE company_id = NEW.company_id AND entity_type = 'expense' AND is_default = true$x$);
call super_admin.change_function('public.create_approval_workflow(uuid)',
  $x$FROM public.approvers 
        WHERE is_active = true$x$, $x$FROM public.approvers 
        WHERE company_id = public.company_of_person(user_id_param) AND is_active = true$x$);
call super_admin.change_function('public.emit_notification_event(text,text,text,uuid,jsonb)',
  $x$WHERE sp.name='System Administrator' LOOP$x$, $x$WHERE sp.name='System Administrator' AND sp.company_id = coalesce(public.company_of_person(p_actor_user_id), sp.company_id) LOOP$x$,
  $x$WHERE sp.name=v_rule.receiver_role LOOP$x$, $x$WHERE sp.name=v_rule.receiver_role AND sp.company_id = coalesce(public.company_of_person(p_actor_user_id), sp.company_id) LOOP$x$);
call super_admin.change_function('public.process_notification_event()',
  $x$WHERE sp.name = 'System Administrator'$x$, $x$WHERE sp.name = 'System Administrator' AND sp.company_id = coalesce(public.company_of_person(NEW.actor_user_id), sp.company_id)$x$);
call super_admin.change_function('public.tg_grant_new_object_to_sysadmin()',
  $x$WHERE name = 'System Administrator' LIMIT 1;$x$, $x$WHERE name = 'System Administrator' AND company_id = NEW.company_id LIMIT 1;$x$);
call super_admin.change_function('public.auto_seed_system_admin_permissions()',
  $x$WHERE sp.is_system = true$x$, $x$WHERE sp.is_system = true AND sp.company_id = NEW.company_id$x$);
call super_admin.change_function('public.super_admin_link_first_admin(uuid,uuid)',
  $x$where name = 'System Administrator' and is_system and is_active;$x$, $x$where company_id = f.company_id and name = 'System Administrator' and is_system and is_active;$x$);
call super_admin.change_function('public.refresh_daily_admin_summary(date)',
  $x$v_present_with_hours integer;$x$, $x$v_present_with_hours integer;
  v_company uuid;$x$,
  $x$  -- Count active employees (profiles with active status)$x$, $x$  -- Without a login and with more than one organization: once for each, so that nobody's numbers are added together.
  IF auth.uid() IS NULL AND coalesce(current_setting('app.working_company', true), '') = '' AND (SELECT count(*) FROM public.companies) > 1 THEN
    FOR v_company IN SELECT id FROM public.companies LOOP
      PERFORM set_config('app.working_company', v_company::text, true);
      PERFORM public.refresh_daily_admin_summary(p_date);
    END LOOP;
    PERFORM set_config('app.working_company', '', true);
    RETURN;
  END IF;

  -- Count active employees (profiles with active status)$x$,
  $x$ON CONFLICT (date) DO UPDATE$x$, $x$ON CONFLICT (company_id, date) DO UPDATE$x$);
call super_admin.change_function('public.set_company_label()',
  $x$coalesce(from_parent, from_person, (select min$x$, $x$coalesce(from_parent, from_person, nullif(current_setting('app.working_company', true), '')::uuid, (select min$x$);
call super_admin.change_function('public.is_in_my_company(text)',
  $x$p.company_id = public.current_company_id())$x$, $x$p.company_id = public.current_company_id())
                or exists (select 1 from super_admin.removed_people r where r.person = is_in_my_company.person and r.company_id = public.current_company_id())$x$);

-- 7g. The functions that reach the new tables get the owner that obeys the rules. Then the lock, also on staff files.
call super_admin.hand_over_functions();
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'staff' order by 1 loop call super_admin.lock_table(t); end loop;
end $$;
create policy "company files: staff" on storage.objects as restrictive for all to authenticated
  using (bucket_id <> all (array['attendance-photos', 'employee-photos', 'employee-docs', 'expense-bills', 'visit-photos', 'avatars', 'activity-attachments', 'activity-voice-notes', 'pod-uploads']) or public.is_in_my_company(owner_id))
  with check (bucket_id <> all (array['attendance-photos', 'employee-photos', 'employee-docs', 'expense-bills', 'visit-photos', 'avatars', 'activity-attachments', 'activity-voice-notes', 'pod-uploads']) or public.is_in_my_company(owner_id));

-- 7h. Night jobs for leave and for handing over work run once for each organization.
insert into super_admin.original_jobs select jobid, command from cron.job where jobname in ('monthly-leave-accrual', 'expire_user_delegations');
select cron.alter_job(jobid, command := format('select super_admin.for_each_organization(%L)', rtrim(o.command, '; '))) from super_admin.original_jobs o join cron.job j using (jobid)
  where jobname in ('monthly-leave-accrual', 'expire_user_delegations');

-- 7i. A new organization starts with a copy of the first one's rights per role, kinds of leave, leave and expense rules, approval steps and first-day tasks.
--     Not copied: anything about people, holidays, expense groups. A copied row's id is made from the new organization and the old id, so that links are easy to follow.
create function super_admin.copy_staff_settings()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare x record; cols text; vals text; one uuid := (select first_company from super_admin.settings);
        who text := coalesce(current_setting('request.jwt.claims', true), ''); before text := coalesce(current_setting('app.working_company', true), '');
begin
  perform set_config('request.jwt.claims', '', true), set_config('app.working_company', new.id::text, true);
  for x in select * from (values
      ('security_profiles', ''), ('profile_object_permissions', 'profile_id'), ('role_feature_config', 'role_id'),
      ('permission_set_groups', ''), ('permission_set_group_permissions', 'group_id'), ('role_definitions', ''),
      ('leave_types', ''), ('leave_policy', 'leave_type_id'), ('accrual_config', 'leave_type_id'),
      ('leave_type_policy_override', 'leave_type_id'), ('global_leave_policy', ''), ('regularization_policy', ''),
      ('auto_end_day_policy', ''), ('expense_master_config', ''), ('expense_categories', ''), ('approval_workflows', ''),
      ('workflow_steps', 'workflow_id'), ('expense_approval_rules', 'workflow_id'), ('onboarding_tasks', ''),
      ('activity_types', 'parent_id'), ('competencies', '')
    ) v(t, link) loop
    select string_agg(quote_ident(attname), ', ' order by attnum),
           string_agg(case when attname in ('id', x.link) then format('md5($1::text || o.%I::text)::uuid', attname)
                           when x.t = 'expense_approval_rules' and attname = 'condition_value' then
                             'case when o.condition_value ? ''category_id'' then jsonb_set(o.condition_value, ''{category_id}'', to_jsonb(md5($1::text || (o.condition_value ->> ''category_id''))::uuid)) else o.condition_value end'
                           else 'o.' || quote_ident(attname) end, ', ' order by attnum)
      into cols, vals from pg_attribute where attrelid = ('public.' || x.t)::regclass and attnum > 0 and not attisdropped and attname not in ('company_id', 'user_id', 'created_by', 'updated_by', 'specific_user_id');
    execute format('insert into public.%I (company_id, %s) select $1, %s from public.%I o where company_id = $2 %s on conflict do nothing', x.t, cols, vals, x.t,
                   case when x.t = 'leave_type_policy_override' then 'and user_id is null' else '' end) using new.id, one;
  end loop;
  perform set_config('request.jwt.claims', who, true), set_config('app.working_company', before, true);
  return null;
end $$;
revoke all on function super_admin.copy_staff_settings() from public;
create trigger copy_staff_settings after insert on public.companies for each row execute function super_admin.copy_staff_settings();
commit;
notify pgrst, 'reload schema';
