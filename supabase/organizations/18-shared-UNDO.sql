-- UNDO PART 11. No data is deleted; only the labels go. Refused once a second organization exists.
begin;
set local lock_timeout = '5s';
set local client_min_messages = warning;
set local app.allow_destructive = 'on';
do $$
declare t text; d text;
begin
  if (select count(*) from public.companies) > 1 then raise exception 'There is more than one organization. Nothing was changed.'; end if;
  if not exists (select 1 from super_admin.separated where part = 'shared') then raise exception 'Part 11 is not in place. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part not in ('products', 'shops', 'orders', 'invoices', 'stock', 'settings', 'staff', 'portals', 'shared')) then raise exception 'Undo the later parts first. Nothing was changed.'; end if;
  perform cron.alter_job(jobid, command := o.command) from super_admin.original_jobs o join cron.job j using (jobid) where j.jobname in ('quarantine-orphan-orders', 'daily-data-health-checks');
  delete from super_admin.original_jobs o using cron.job j where j.jobid = o.jobid and j.jobname in ('quarantine-orphan-orders', 'daily-data-health-checks');
  drop trigger copy_the_rest on public.companies;
  drop function super_admin.copy_the_rest();
  drop policy "company files: the rest" on storage.objects;
  for t in select table_name from super_admin.separated where part = 'shared' loop
    execute format('drop policy company_isolation on public.%I', t);
    execute format('drop policy if exists super_admin_can_view on public.%I', t);
    execute format('revoke all on public.%I from super_admin_viewer', t);
    execute format('drop trigger a0_company_label on public.%I', t);
    execute format('drop trigger if exists a1_same_organization on public.%I', t);
  end loop;
  foreach t in array array['competition_master', 'competition_skus', 'competition_contacts', 'competition_data'] loop
    select replace(with_check, '(company_id = ANY (( SELECT visible_company_ids() AS visible_company_ids)::uuid[]))', '(company_id = (select public.current_company_id()))') into d
      from pg_policies where schemaname = 'public' and tablename = t and policyname = 'company_isolation';
    execute format('alter policy company_isolation on public.%I using (company_id = (select public.current_company_id())) with check (%s)', t, d);
    execute format('alter table public.%I alter column company_id set default public.current_company_id()', t);
  end loop;
  foreach t in array array['feature_flags', 'feature_dependencies', 'exchange_rates', 'plan_enabled_metrics'] loop
    execute format('grant select on public.%I to super_admin_viewer', t);
    execute format('create policy super_admin_can_view on public.%I for select to super_admin_viewer using (true)', t);
  end loop;
  for t, d in select tablename, policyname from pg_policies where schemaname = 'public' and policyname in
      ('quickapp_only', 'quickapp_only_adds', 'quickapp_only_changes', 'quickapp_only_removes', 'first_organization_reads', 'first_organization_changes', 'first_organization_removes') loop
    execute format('drop policy %I on public.%I', d, t);
  end loop;
  for d in select definition from super_admin.original_functions where part = 'shared' loop execute d; end loop;
end $$;
revoke quickapp_functions from authenticator;
drop function public.quickapp_internal(), public.is_first_organization(), public.company_of_record(text, text);
drop table super_admin.logs;
alter table public.agentic_marketing_settings  drop constraint agentic_marketing_settings_pkey,  add constraint agentic_marketing_settings_pkey primary key (id);
alter table public.google_ads_settings         drop constraint google_ads_settings_pkey,         add constraint google_ads_settings_pkey primary key (id);
alter table public.competency_calculation_runs drop constraint competency_calculation_runs_pkey, add constraint competency_calculation_runs_pkey primary key (month_year);
alter table public.feedback_module_config      drop constraint feedback_module_config_pkey,      add constraint feedback_module_config_pkey primary key (module);
alter table public.user_context                drop constraint user_context_pkey,                add constraint user_context_pkey primary key (phone);
alter table public.whatsapp_phone_name_cache   drop constraint whatsapp_phone_name_cache_pkey,   add constraint whatsapp_phone_name_cache_pkey primary key (phone_key);
alter table public.exchange_rates          drop constraint exchange_rates_base_currency_quote_currency_effective_date__key, add constraint exchange_rates_base_currency_quote_currency_effective_date__key unique (base_currency, quote_currency, effective_date, source);
alter table public.feature_flags           drop constraint feature_flags_feature_key_key,                add constraint feature_flags_feature_key_key unique (feature_key);
alter table public.process_gates           drop constraint process_gates_gate_key_key,                   add constraint process_gates_gate_key_key unique (gate_key);
alter table public.scheduled_announcements drop constraint scheduled_announcements_announcement_type_key, add constraint scheduled_announcements_announcement_type_key unique (announcement_type);
alter table public.inst_order_commitments  drop constraint inst_order_commitments_commitment_number_key, add constraint inst_order_commitments_commitment_number_key unique (commitment_number);
alter table public.inst_products           drop constraint inst_products_product_code_key,               add constraint inst_products_product_code_key unique (product_code);
alter table public.inst_quotes             drop constraint inst_quotes_quote_number_key,                 add constraint inst_quotes_quote_number_key unique (quote_number);
alter table public.meta_custom_audiences   drop constraint meta_custom_audiences_external_id_key,        add constraint meta_custom_audiences_external_id_key unique (external_id);
alter table public.meta_lead_forms         drop constraint meta_lead_forms_external_id_key,              add constraint meta_lead_forms_external_id_key unique (external_id);
alter table public.meta_lead_submissions   drop constraint meta_lead_submissions_external_id_key,        add constraint meta_lead_submissions_external_id_key unique (external_id);
drop index public.google_ads_drafts_live_name_idx; create unique index google_ads_drafts_live_name_idx on public.google_ads_campaign_drafts (lower(name)) where status in ('publishing', 'published');
drop index public.idx_wa_session_phone;            create unique index idx_wa_session_phone on public.whatsapp_sessions (phone_number);
drop index public.idx_unhandled_queries_dedup;     create unique index idx_unhandled_queries_dedup on public.unhandled_queries (phone, message, created_date);
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'shared' and not had_company loop execute format('alter table public.%I drop column company_id', t); end loop;
  for t in select table_name from super_admin.separated where part = 'shared' and had_company loop
    execute format('drop index public.%I', t || '_company_idx');
    execute format('alter table public.%I alter column company_id drop default, alter column company_id drop not null', t);
  end loop;
end $$;
-- The app looks for the one verification policy "without an organization".
alter table public.retailer_verification_policy disable trigger user;
update public.retailer_verification_policy set company_id = null;
alter table public.retailer_verification_policy enable trigger user;
delete from super_admin.separated where part = 'shared';
delete from super_admin.original_functions where part = 'shared';
alter table super_admin.original_functions alter column part set default 'screens';
-- The functions that part 11 handed over stay with that owner. That is harmless, and the undo of parts 1 to 3 gives them back.
commit;
notify pgrst, 'reload schema';
