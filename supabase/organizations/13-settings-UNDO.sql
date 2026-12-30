-- UNDO PART 6. No points, targets or settings are deleted; only the labels go. Refused once a second organization exists.
begin;
set local lock_timeout = '5s';
set local client_min_messages = warning;
set local app.allow_destructive = 'on';
do $$
declare t text; d text;
begin
  if (select count(*) from public.companies) > 1 then raise exception 'There is more than one organization. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part not in ('products', 'shops', 'orders', 'invoices', 'stock', 'settings')) then raise exception 'Undo the later parts first. Nothing was changed.'; end if;
  perform cron.alter_job(jobid, command := o.command) from super_admin.original_jobs o join cron.job using (jobid);
  drop table super_admin.original_jobs;
  drop function super_admin.for_each_organization(text);
  drop trigger copy_settings on public.companies;
  drop function super_admin.copy_settings();
  for t in select table_name from super_admin.separated where part = 'settings' loop
    execute format('drop policy company_isolation on public.%I', t);
    execute format('drop policy super_admin_can_view on public.%I', t);
    execute format('revoke all on public.%I from super_admin_viewer', t);
    execute format('drop trigger a0_company_label on public.%I', t);
  end loop;
  for d in select definition from super_admin.original_functions where part = 'settings' loop execute d; end loop;
end $$;
alter table public.approval_config              drop constraint approval_config_entity_type_key,                 add constraint approval_config_entity_type_key unique (entity_type);
alter table public.competency_templates         drop constraint competency_templates_competency_code_key,        add constraint competency_templates_competency_code_key unique (competency_code);
alter table public.fy_target_config             drop constraint fy_target_config_fy_year_plan_name_key,          add constraint fy_target_config_fy_year_plan_name_key unique (fy_year, target_plan_name);
alter table public.gamification_settings        drop constraint gamification_settings_singleton_key,             add constraint gamification_settings_singleton_key unique (singleton);
alter table public.scheme_policy_config         drop constraint scheme_policy_config_policy_name_key,            add constraint scheme_policy_config_policy_name_key unique (policy_name);
alter table public.target_kpi_definitions       drop constraint target_kpi_definitions_kpi_key_key,              add constraint target_kpi_definitions_kpi_key_key unique (kpi_key);
alter table public.target_parameter_definitions drop constraint target_parameter_definitions_parameter_key_key,  add constraint target_parameter_definitions_parameter_key_key unique (parameter_key);
alter table public.target_types                 drop constraint target_types_name_key,                           add constraint target_types_name_key unique (name);
alter table public.uom_category                 drop constraint uom_category_code_key,                           add constraint uom_category_code_key unique (code);
alter table public.uom_master                   drop constraint uom_master_code_key,                             add constraint uom_master_code_key unique (code);
alter table public.week_off_config              drop constraint week_off_config_day_of_week_key,                 add constraint week_off_config_day_of_week_key unique (day_of_week);
alter table public.operations_config            drop constraint operations_config_pkey,                          add constraint operations_config_pkey primary key (id);
alter table public.retailer_form_config         drop constraint retailer_form_config_pkey,                       add constraint retailer_form_config_pkey primary key (id);
alter table public.loyalty_tier_config          drop constraint loyalty_tier_config_pkey,                        add constraint loyalty_tier_config_pkey primary key (entity_type);
alter table public.uom_category_display         drop constraint uom_category_display_pkey,                       add constraint uom_category_display_pkey primary key (category);
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'settings' and not had_company loop execute format('alter table public.%I drop column company_id', t); end loop;
end $$;
drop index public.company_feature_config_company_idx, public.company_product_categories_company_idx;
alter table public.company_feature_config alter column company_id drop default;
alter table public.company_product_categories alter column company_id drop default;
delete from super_admin.separated where part = 'settings';
delete from super_admin.original_functions where part = 'settings';
alter table super_admin.original_functions drop constraint original_functions_pkey, add constraint original_functions_pkey primary key (function_name);
alter table super_admin.original_functions alter column part set default 'stock';
drop function public.company_of_person(uuid);
-- The functions stay with the owner that obeys the rules. That is harmless, and the undo of parts 1 to 3 gives them back.
commit;
notify pgrst, 'reload schema';
