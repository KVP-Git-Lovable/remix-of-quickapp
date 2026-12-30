-- PART 11: EVERYTHING ELSE THAT ORGANIZATIONS STILL SHARED: chat and AI helpers, notification rules, WhatsApp, marketing, coaching,
-- projects, institutional sales, reports, feedback, social posts, logs. And a door through which our server functions work for one organization.
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs parts 1 to 10. Everything runs or nothing does. Undo: UNDO.sql. Put the app's code in first (branch shared-data-per-organization).
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('super_admin.is_viewing(uuid)') is null then raise exception 'Parts 1 to 10 are not in place. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part = 'shared') then raise exception 'Part 11 is already in place. Nothing was changed.'; end if;
  if (select count(*) from public.companies) <> 1 then raise exception 'Expected exactly one company. Nothing was changed.'; end if;
end $$;
alter table super_admin.original_functions alter column part set default 'shared';

-- 11a. The tables.
insert into super_admin.separated (table_name, part, had_company)
select t, 'shared', t in ('feature_flag_audit', 'influencers', 'retailer_verification_policy') from unnest(array[
    'activity_tiers', 'agentic_marketing_runs', 'agentic_marketing_settings', 'ai_autonomous_actions', 'ai_feature_feedback', 'ai_insights',
    'ai_pitch_feedback', 'ai_workflows', 'analytics_likes', 'analytics_views', 'branding_request_items', 'branding_requests',
    'broadcast_notification_log', 'chat_conversations', 'chat_feedback', 'chat_messages', 'coach_badges', 'coach_chat_messages', 'coach_competencies',
    'coach_daily_nudges', 'coach_feedback', 'coach_learning_content', 'coach_quiz_attempts', 'coach_quiz_questions', 'coach_scenario_attempts',
    'coach_scenarios', 'coach_user_badges', 'coach_user_competency_scores', 'coach_user_overall_scores', 'coach_user_progress', 'coach_user_streaks',
    'competency_calculation_runs', 'competition_insights', 'copilot_conversations', 'copilot_feedback', 'copilot_messages', 'copilot_tool_audit',
    'copilot_user_memory', 'copilot_user_quotas', 'counter_sale_items', 'counter_sales', 'data_health_log', 'deleted_records_audit',
    'destructive_audit_log', 'exchange_rates', 'external_retailer_list_items', 'external_retailer_lists', 'failed_sync_log', 'feature_dependencies',
    'feature_flag_audit', 'feature_flags', 'feedback_module_config', 'feedback_policies', 'feedback_policy_rules', 'feedback_questions',
    'feedback_responses', 'google_ads_audit_log', 'google_ads_campaign_drafts', 'google_ads_settings', 'influencer_referrals', 'influencer_retailer_map',
    'influencers', 'inst_accounts', 'inst_contacts', 'inst_leads', 'inst_leads_journey_enrollments', 'inst_leads_journey_excluded_contacts',
    'inst_opportunities', 'inst_order_commitment_lines', 'inst_order_commitments', 'inst_price_book_entries', 'inst_price_books', 'inst_products',
    'inst_quote_line_items', 'inst_quotes', 'invoice_compression_logs', 'journey_cost_settings', 'journey_enrollments', 'journey_excluded_contacts',
    'journey_message_events', 'journey_message_log', 'journey_meta_ad_links', 'journey_relative_fires', 'journey_retry_schedule', 'journey_schedules',
    'journeys', 'marketing_contact_engagement_scores', 'marketing_contact_list_view_members', 'marketing_contact_list_views', 'marketing_contacts',
    'marketing_journey_enrollments', 'marketing_journey_excluded_contacts', 'marketing_leads_activity_log', 'meta_ad_accounts', 'meta_ad_sets',
    'meta_ads', 'meta_api_diagnostic_test_objects', 'meta_api_diagnostics', 'meta_campaigns', 'meta_connections', 'meta_custom_audiences',
    'meta_insights', 'meta_lead_forms', 'meta_lead_submissions', 'meta_organic_posts', 'meta_pages', 'module_usage_logs', 'notification_ai_log',
    'notification_event_log', 'notification_preferences', 'notification_rules', 'operational_activity_log', 'password_reset_attempts',
    'password_reset_tokens', 'permanent_deletion_log', 'person_engagement_scores', 'plan_enabled_metrics', 'pm_ai_insights', 'pm_ideas',
    'pm_knowledge_documents', 'pm_milestones', 'pm_project_members', 'pm_project_resources', 'pm_projects', 'pm_risks', 'pm_sections', 'pm_sprints',
    'pm_support_requests', 'pm_task_attachments', 'pm_task_collaborators', 'pm_task_comments', 'pm_task_dependencies', 'pm_task_templates', 'pm_tasks',
    'pm_template_attachments', 'pm_template_dependencies', 'pm_template_sections', 'pm_template_tasks', 'pm_templates', 'pm_time_logs', 'pos_customers',
    'process_gate_overrides', 'process_gates', 'push_content_execution_log', 'push_content_posts', 'push_content_templates', 'push_device_tokens',
    'qa_ai_feature_feedback', 'qa_custom_tests', 'qa_inst_leads', 'qa_social_comments', 'qa_social_likes', 'qa_social_post_attachments',
    'qa_social_posts', 'qa_social_reactions', 'qa_support_requests', 'qa_sync_audit_log', 'qa_test_logs', 'qa_test_runs', 'qa_user_data_usage',
    'qa_user_page_views', 'rb_report_folders', 'rb_report_pins', 'rb_saved_reports', 'recycle_bin', 'report_definitions', 'report_delivery_claims',
    'report_delivery_log', 'report_subscriptions', 'retailer_verification_policy', 'sardar_restore_audit_runs', 'sardar_restore_log', 'saved_reports',
    'scheduled_announcements', 'sensitive_data_access_log', 'social_comments', 'social_likes', 'social_post_attachments', 'social_posts',
    'social_reactions', 'support_requests', 'sync_audit_log', 'sync_deletions', 'unhandled_queries', 'user_autonomy_settings', 'user_context',
    'user_data_usage', 'user_page_views', 'user_period_allocations', 'user_push_content_subscriptions', 'user_sessions', 'whatsapp_config',
    'whatsapp_link_clicks', 'whatsapp_message_log', 'whatsapp_messages', 'whatsapp_phone_name_cache', 'whatsapp_pricing_config', 'whatsapp_requests',
    'whatsapp_sessions', 'whatsapp_templates', 'whatsapp_tracked_links', 'workflow_executions'
  ]) t;
-- Three have the column already. What has no organization in it belongs to the only one there is.
alter table public.influencers disable trigger user; alter table public.retailer_verification_policy disable trigger user;
update public.feature_flag_audit set company_id = (select id from public.companies) where company_id is null;
update public.influencers set company_id = (select id from public.companies) where company_id is null;
update public.retailer_verification_policy set company_id = (select id from public.companies) where company_id is null;
alter table public.influencers enable trigger user; alter table public.retailer_verification_policy enable trigger user;
-- These describe something that happened. They must never stop the work they describe, so a line may stay without a label (then nobody sees it).
create table super_admin.logs (table_name text primary key);
alter table super_admin.logs enable row level security;
insert into super_admin.logs select unnest(array['data_health_log', 'deleted_records_audit', 'destructive_audit_log', 'failed_sync_log', 'feature_flag_audit',
  'invoice_compression_logs', 'journey_message_events', 'meta_lead_submissions', 'module_usage_logs', 'notification_ai_log', 'notification_event_log', 'operational_activity_log',
  'password_reset_attempts', 'password_reset_tokens', 'permanent_deletion_log', 'recycle_bin', 'sensitive_data_access_log', 'sync_audit_log', 'sync_deletions',
  'unhandled_queries', 'user_data_usage', 'user_page_views', 'user_sessions', 'whatsapp_link_clicks', 'whatsapp_messages', 'whatsapp_requests']);

-- 11b. The organization of any record, for work without a login.
create function public.company_of_record(p_table text, p_id text)
returns uuid language plpgsql stable security definer set search_path = ''
as $$
declare c uuid;
begin
  if p_table is null or p_id is null or not (p_table = 'profiles' or exists (select 1 from super_admin.separated where table_name = p_table)) then return null; end if;
  if not exists (select 1 from pg_catalog.pg_attribute where attrelid = pg_catalog.to_regclass('public.' || quote_ident(p_table)) and attname = 'id' and not attisdropped) then return null; end if;
  execute format('select company_id from public.%I where id::text = $1', p_table) into c using p_id;
  return c;
end $$;
revoke all on function public.company_of_record(text, text) from public, anon, authenticated;
grant execute on function public.company_of_record(text, text) to quickapp_functions, service_role;

-- 11c. Labels. The label now also follows conversations, campaigns, contacts, projects and posts, and logs find their organization in what they describe.
call super_admin.change_function('public.set_company_label()',
  $x$  if new.company_id is null then
    new.company_id := coalesce($x$,
  $x$  if new.company_id is null and from_parent is null then
    from_parent := coalesce(
      public.company_of_record(coalesce(r ->> 'source_table', r ->> 'table_name', r ->> 'original_table', r ->> 'subject_table'),
                               coalesce(r ->> 'record_id', r ->> 'row_id', r ->> 'original_id', r ->> 'subject_id')),
      (select id from public.companies where id::text = coalesce(r -> 'record_data' ->> 'company_id', r -> 'row_data' ->> 'company_id')),
      case tg_table_name
        when 'password_reset_attempts' then (select p.company_id from auth.users u join public.profiles p on p.id = u.id where lower(u.email) = lower(r ->> 'email') limit 1)
        when 'invoice_compression_logs' then (select p.company_id from storage.objects o join public.profiles p on p.id::text = o.owner_id where o.bucket_id = 'invoices' and o.name = r ->> 'file_path' limit 1)
      end);
  end if;
  if new.company_id is null then
    new.company_id := coalesce($x$,
  $x$'fleet_api_log', 'notifications') then$x$, $x$'fleet_api_log', 'notifications')
     and not exists (select 1 from super_admin.logs where table_name = tg_table_name) then$x$);
call super_admin.change_function('super_admin.add_label_trigger(text)', $x$('source_id','retailers','id'),$x$,
  $x$('converted_to_retailer_id','retailers','id'), ('tagged_retailer_id','retailers','id'), ('contact_id','marketing_contacts','id'), ('journey_id','journeys','id'),
             ('post_id','social_posts','id'), ('notification_id','notifications','id'), ('rule_id','notification_rules','id'), ('subscription_id','report_subscriptions','id'),
             ('test_run_id','qa_test_runs','id'), ('template_section_id','pm_template_sections','id'), ('template_task_id','pm_template_tasks','id'),
             ('draft_id','google_ads_campaign_drafts','id'), ('source_id','retailers','id'),$x$,
  $x$'awarded_by_user_id',$x$, $x$'awarded_by_user_id','account_owner','actor','app_user','assignee_id','captured_by','connected_by','converted_by','deleted_by','deleted_from_bin_by',
          'performed_by_user_id','published_by','receiver_user_id','recipient_user_id','reporter_id','run_by','scope_user_id','sent_by','submitted_by','tester_id','triggered_by',$x$);
call super_admin.change_function('public.track_sync_deletion()',
  $x$sync_deletions(table_name, row_id, user_id, deleted_at)$x$, $x$sync_deletions(table_name, row_id, user_id, deleted_at, company_id)$x$,
  $x$auth.uid(), now());$x$, $x$auth.uid(), now(), coalesce((to_jsonb(OLD)->>'company_id')::uuid, public.current_company_id()));$x$);
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'shared' order by 1 loop call super_admin.add_label_column(t); end loop;
  for t in select table_name from super_admin.logs loop execute format('alter table public.%I alter column company_id drop not null', t); end loop;
  for t in select table_name from super_admin.separated where part = 'shared' order by 1 loop call super_admin.add_label_trigger(t); end loop;
end $$;

-- 11d. A row about a person must belong to that person's organization (logs excepted).
do $$
declare x record;
begin
  for x in select s.table_name, string_agg(quote_ident(attname), ', ' order by attnum) as cols, string_agg(quote_literal(attname), ', ' order by attnum) as args
           from super_admin.separated s join pg_attribute a on a.attrelid = ('public.' || quote_ident(s.table_name))::regclass and attnum > 0 and not attisdropped and atttypid = 'uuid'::regtype
           where part = 'shared' and s.table_name not in (select table_name from super_admin.logs) and s.table_name <> 'push_device_tokens'
             and attname in ('user_id', 'manager_id', 'assigned_to', 'assignee_id', 'collaborator_id', 'reporter_id', 'owner_id', 'account_owner', 'receiver_user_id', 'recipient_user_id') group by 1 loop
    execute format('create trigger a1_same_organization before insert or update of company_id, %s on public.%I for each row execute function super_admin.check_same_organization(%s)', x.cols, x.table_name, x.args);
  end loop;
end $$;

-- 11e. "No two alike", and "only one row of settings", count per organization. A shop's phone number can be known to two organizations.
alter table public.agentic_marketing_settings  drop constraint agentic_marketing_settings_pkey,  add constraint agentic_marketing_settings_pkey primary key (company_id, id);
alter table public.google_ads_settings         drop constraint google_ads_settings_pkey,         add constraint google_ads_settings_pkey primary key (company_id, id);
alter table public.competency_calculation_runs drop constraint competency_calculation_runs_pkey, add constraint competency_calculation_runs_pkey primary key (company_id, month_year);
alter table public.feedback_module_config      drop constraint feedback_module_config_pkey,      add constraint feedback_module_config_pkey primary key (company_id, module);
alter table public.user_context                drop constraint user_context_pkey,                add constraint user_context_pkey primary key (company_id, phone);
alter table public.whatsapp_phone_name_cache   drop constraint whatsapp_phone_name_cache_pkey,   add constraint whatsapp_phone_name_cache_pkey primary key (company_id, phone_key);
alter table public.exchange_rates          drop constraint exchange_rates_base_currency_quote_currency_effective_date__key, add constraint exchange_rates_base_currency_quote_currency_effective_date__key unique (company_id, base_currency, quote_currency, effective_date, source);
alter table public.feature_flags           drop constraint feature_flags_feature_key_key,                add constraint feature_flags_feature_key_key unique (company_id, feature_key);
alter table public.process_gates           drop constraint process_gates_gate_key_key,                   add constraint process_gates_gate_key_key unique (company_id, gate_key);
alter table public.scheduled_announcements drop constraint scheduled_announcements_announcement_type_key, add constraint scheduled_announcements_announcement_type_key unique (company_id, announcement_type);
alter table public.inst_order_commitments  drop constraint inst_order_commitments_commitment_number_key, add constraint inst_order_commitments_commitment_number_key unique (company_id, commitment_number);
alter table public.inst_products           drop constraint inst_products_product_code_key,               add constraint inst_products_product_code_key unique (company_id, product_code);
alter table public.inst_quotes             drop constraint inst_quotes_quote_number_key,                 add constraint inst_quotes_quote_number_key unique (company_id, quote_number);
alter table public.meta_custom_audiences   drop constraint meta_custom_audiences_external_id_key,        add constraint meta_custom_audiences_external_id_key unique (company_id, external_id);
alter table public.meta_lead_forms         drop constraint meta_lead_forms_external_id_key,              add constraint meta_lead_forms_external_id_key unique (company_id, external_id);
alter table public.meta_lead_submissions   drop constraint meta_lead_submissions_external_id_key,        add constraint meta_lead_submissions_external_id_key unique (company_id, external_id);
drop index public.google_ads_drafts_live_name_idx; create unique index google_ads_drafts_live_name_idx on public.google_ads_campaign_drafts (company_id, lower(name)) where status in ('publishing', 'published');
drop index public.idx_wa_session_phone;            create unique index idx_wa_session_phone on public.whatsapp_sessions (company_id, phone_number);
drop index public.idx_unhandled_queries_dedup;     create unique index idx_unhandled_queries_dedup on public.unhandled_queries (company_id, phone, message, created_date);

-- 11f. Small changes inside existing functions.
call super_admin.change_function('public.claim_competency_run(date,integer,text,boolean)', 'ON CONFLICT (month_year)', 'ON CONFLICT (company_id, month_year)');
call super_admin.change_function('public.sync_whatsapp_phone_name_cache()',
  $x$(phone_key, retailer_id, name, updated_at) VALUES (v_d10, NEW.id, NEW.name, now()) ON CONFLICT (phone_key)$x$,
  $x$(phone_key, retailer_id, name, updated_at, company_id) VALUES (v_d10, NEW.id, NEW.name, now(), NEW.company_id) ON CONFLICT (company_id, phone_key)$x$,
  $x$(phone_key, retailer_id, name, updated_at) VALUES ('91' || v_d10, NEW.id, NEW.name, now()) ON CONFLICT (phone_key)$x$,
  $x$(phone_key, retailer_id, name, updated_at, company_id) VALUES ('91' || v_d10, NEW.id, NEW.name, now(), NEW.company_id) ON CONFLICT (company_id, phone_key)$x$);
call super_admin.change_function('public.can_place_order_for_retailer(uuid)',
  $x$WHERE company_id IS NULL ORDER BY$x$, $x$WHERE company_id = (SELECT company_id FROM public.retailers WHERE id = p_retailer_id) ORDER BY$x$);
-- A notification rule reaches only people of its own organization, and only for that organization's events.
call super_admin.change_function('public.emit_notification_event(text,text,text,uuid,jsonb)',
  $x$  v_meta_out jsonb;$x$, $x$  v_meta_out jsonb;
  v_company uuid := coalesce(public.company_of_person(p_actor_user_id), public.company_of_record(p_source_table, p_record_id), public.current_company_id(),
                             nullif(current_setting('app.working_company', true), '')::uuid, (select min(id::text)::uuid from companies having count(*) = 1));$x$,
  $x$FROM leaderboard_snapshots WHERE$x$, $x$FROM leaderboard_snapshots WHERE company_id=v_company AND$x$,
  $x$FROM user_profiles up WHERE up.user_id IS NOT NULL;$x$, $x$FROM user_profiles up WHERE up.user_id IS NOT NULL AND up.company_id=v_company;$x$,
  $x$AND is_active=true LIMIT 1;$x$, $x$AND is_active=true AND company_id=v_company LIMIT 1;$x$,
  $x$AND is_active=true LOOP$x$, $x$AND is_active=true AND company_id=v_company LOOP$x$,
  $x$sp.name='System Administrator' AND sp.company_id = coalesce(public.company_of_person(p_actor_user_id), sp.company_id)$x$, $x$sp.name='System Administrator' AND sp.company_id = v_company$x$,
  $x$sp.name=v_rule.receiver_role AND sp.company_id = coalesce(public.company_of_person(p_actor_user_id), sp.company_id)$x$, $x$sp.name=v_rule.receiver_role AND sp.company_id = v_company$x$);
call super_admin.change_function('public.process_notification_event()',
  $x$WHERE is_active = true$x$, $x$WHERE is_active = true AND company_id = NEW.company_id$x$,
  $x$sp.company_id = coalesce(public.company_of_person(NEW.actor_user_id), sp.company_id)$x$, $x$sp.company_id = NEW.company_id$x$);
-- A test message to a phone: only to people of one's own organization.
call super_admin.change_function('public.notify_send_test_push(uuid,text,text)', $x$BEGIN
  SELECT function_url$x$, $x$BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_in_my_company(p_user_id::text) THEN RAISE EXCEPTION 'This person is not in your organization' USING ERRCODE = '42501'; END IF;
  SELECT function_url$x$);
call super_admin.change_function('public.get_retailer_photos_dec25_jan26()', $x$bucket_id = 'retailer-photos'$x$, $x$bucket_id = 'retailer-photos' AND (auth.role() = 'service_role' OR public.is_in_my_company(owner_id))$x$);
-- Left with their old owner: the count of failed password attempts (asked by visitors who are not logged in), the phone token that moves with whoever
-- logs in on that phone, and the function above that finds a record's organization.
call super_admin.change_function('super_admin.functions_that_skip_rules()', $x$'validate_invitation_token')$x$, $x$'validate_invitation_token', 'company_of_record', 'is_account_locked', 'claim_push_token')$x$);
call super_admin.hand_over_functions();

-- 11g. The lock.
do $$
declare t text;
begin
  -- Part 10 showed these four to super admins as "the same for everybody". Now they see those of the opened organization.
  foreach t in array array['feature_flags', 'feature_dependencies', 'exchange_rates', 'plan_enabled_metrics'] loop execute format('drop policy super_admin_can_view on public.%I', t); end loop;
  for t in select table_name from super_admin.separated where part = 'shared' order by 1 loop call super_admin.lock_table(t); end loop;
  for t in select table_name from super_admin.logs loop
    execute format('alter policy company_isolation on public.%I with check (company_id is null or company_id = any ((select public.visible_company_ids())::uuid[]))', t);
  end loop;
  -- Private to a person, or keys to somebody's account: not for super admins either.
  foreach t in array array['chat_conversations', 'chat_messages', 'chat_feedback', 'coach_chat_messages', 'copilot_conversations', 'copilot_messages', 'copilot_feedback', 'copilot_tool_audit',
                           'copilot_user_memory', 'saved_reports', 'user_sessions', 'push_device_tokens', 'password_reset_attempts', 'password_reset_tokens', 'meta_connections', 'meta_pages'] loop
    execute format('revoke select on public.%I from super_admin_viewer', t);
    execute format('drop policy super_admin_can_view on public.%I', t);
  end loop;
end $$;

-- The four competitor tables were the first to be separated and asked only "who is signed in?". Our server functions are not signed in, so they saw nothing there.
-- From here on they follow the same rule as all other tables.
do $$
declare t text; w text;
begin
  foreach t in array array['competition_master', 'competition_skus', 'competition_contacts', 'competition_data'] loop
    select with_check into w from pg_policies where schemaname = 'public' and tablename = t and policyname = 'company_isolation';
    w := replace(w, '(company_id = ( SELECT current_company_id() AS current_company_id))', '(company_id = any ((select public.visible_company_ids())::uuid[]))');
    if w !~ 'visible_company_ids' then raise exception 'The rule of % is not the expected one. Nothing was changed.', t; end if;
    execute format('alter policy company_isolation on public.%I using (company_id = any ((select public.visible_company_ids())::uuid[])) with check (%s)', t, w);
    execute format('alter table public.%I alter column company_id set default case when cardinality(public.visible_company_ids()) = 1 then (public.visible_company_ids())[1] end', t);
  end loop;
end $$;

-- 11h. What belongs to Quickapp itself. With one organization nothing changes. From the second one on:
--      the shared lists (pincodes, kinds of event, help articles) can be read but not changed from the app, and the technical records are closed to it.
create function public.quickapp_internal()
returns boolean language sql stable security definer set search_path = ''
as $$ select (select count(*) from public.companies) = 1 or ((select auth.uid()) is null and coalesce((select auth.role()), '') <> 'anon') $$;
revoke all on function public.quickapp_internal() from public;
create function public.is_first_organization()
returns boolean language sql stable security definer set search_path = ''
as $$ select public.current_company_id() = (select first_company from super_admin.settings) $$;
revoke all on function public.is_first_organization() from public;
grant execute on function public.is_first_organization() to anon, authenticated, service_role, quickapp_functions, super_admin_viewer;
grant execute on function public.quickapp_internal() to anon, authenticated, service_role, quickapp_functions, super_admin_viewer;
do $$
declare t text;
begin
  foreach t in array array['gamification_condition_fields', 'gamification_trigger_catalog', 'inventory_movement_types', 'notification_event_types', 'reportable_datasets', 'ai_agents',
                           'quickapp_help_agents', 'quickapp_help_articles', 'pincode_master', 'pincode_top_retailers', 'district_intelligence_cache'] loop
    execute format('create policy quickapp_only_adds on public.%I as restrictive for insert with check ((select public.quickapp_internal()))', t);
    execute format('create policy quickapp_only_changes on public.%I as restrictive for update using ((select public.quickapp_internal()))', t);
    execute format('create policy quickapp_only_removes on public.%I as restrictive for delete using ((select public.quickapp_internal()))', t);
  end loop;
  foreach t in array array['db_health_objects', 'db_health_snapshots', 'rls_baseline', 'securityaudit_events', 'license_config', 'invoice_compression_lock', 'push_config', 'sms_config',
                           'document_counters', 'quickapp_help_logs'] loop
    execute format('create policy quickapp_only on public.%I as restrictive for all using ((select public.quickapp_internal())) with check ((select public.quickapp_internal()))', t);
  end loop;
  -- Van challan numbers are counted inside a function that a logged-in person starts, and changes of the database are written down whoever makes them.
  execute 'alter policy quickapp_only on public.document_counters using ((select public.quickapp_internal()) or current_user = ''quickapp_functions'') with check ((select public.quickapp_internal()) or current_user = ''quickapp_functions'')';
  execute 'alter policy quickapp_only on public.securityaudit_events with check (true)';
  -- Enquiries from the website stay with the organization that is here today. Anybody can still send one.
  foreach t in array array['website_leads', 'roi_calculator_entries'] loop
    execute format('create policy first_organization_reads on public.%I as restrictive for select using ((select public.quickapp_internal()) or (select public.is_first_organization()))', t);
    execute format('create policy first_organization_changes on public.%I as restrictive for update using ((select public.quickapp_internal()) or (select public.is_first_organization()))', t);
    execute format('create policy first_organization_removes on public.%I as restrictive for delete using ((select public.quickapp_internal()) or (select public.is_first_organization()))', t);
  end loop;
end $$;

-- 11i. Files: projects, branding, social posts, marketing, products, shops and company pictures. Only one's own organization can list, replace or remove them.
create policy "company files: the rest" on storage.objects as restrictive for all to authenticated
  using (bucket_id <> all (array['pm-attachments', 'pm-knowledge', 'branding-photos', 'branding-documents', 'social-posts', 'whatsapp-media', 'meta-media', 'product-images', 'product-photos', 'retailer-photos',
                                 'company-assets', 'invoice-templates', 'user-attachments', 'profile-attachments', 'report-files', 'delivery-proofs']) or public.is_in_my_company(owner_id))
  with check (bucket_id <> all (array['pm-attachments', 'pm-knowledge', 'branding-photos', 'branding-documents', 'social-posts', 'whatsapp-media', 'meta-media', 'product-images', 'product-photos', 'retailer-photos',
                                 'company-assets', 'invoice-templates', 'user-attachments', 'profile-attachments', 'report-files', 'delivery-proofs']) or public.is_in_my_company(owner_id));

-- 11j. THE DOOR FOR OUR SERVER FUNCTIONS. They use the server key, which skips the lock on every table. From here on a function can say
--      which organization it works for (the line "x-organization"). For that request it then gets the same lock as everybody else, on every table
--      and every function. Only the server key can say this; from anybody else the line is ignored.
grant quickapp_functions to authenticator with inherit false, set true;
call super_admin.change_function('public.super_admin_front_door()',
  $x$  if auth.uid() is null then return; end if; $x$,
  $x$  if auth.role() = 'service_role' and nullif(current_setting('request.headers', true), '')::jsonb ? 'x-organization' then
    p := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-organization';
    if not exists (select 1 from public.companies where id::text = p) then raise exception 'Unknown organization.' using errcode = '42501'; end if;
    perform set_config('app.working_company', p, true);
    set local role quickapp_functions;
    return;
  end if;
  if auth.uid() is null then return; end if; $x$);

-- The list of invoice files to make smaller asked "is anybody signed in?" and gave the server every organization's files. With an organization named it now gives only
-- that one's.
call super_admin.change_function('public.get_invoice_compression_candidates(timestamptz,timestamptz,integer)',
  $x$(auth.uid() IS NULL OR public.is_in_my_company(owner_id))$x$,
  $x$((auth.uid() IS NULL AND nullif(current_setting('app.working_company', true), '') IS NULL) OR public.is_in_my_company(owner_id)
        OR owner_id IN (SELECT p.id::text FROM public.profiles p WHERE auth.uid() IS NULL AND p.company_id::text = current_setting('app.working_company', true)))$x$);

-- 11k. Night jobs that still mixed organizations: once for each.
insert into super_admin.original_jobs select jobid, command from cron.job where jobname in ('quarantine-orphan-orders', 'daily-data-health-checks');
select cron.alter_job(jobid, command := format('select super_admin.for_each_organization(%L)', rtrim(o.command, '; '))) from super_admin.original_jobs o join cron.job j using (jobid)
  where jobname in ('quarantine-orphan-orders', 'daily-data-health-checks');

-- 11l. A new organization starts with a copy of the first one's feature switches, process checks, feedback questions, notification rules and similar settings.
--      Not copied: anything written, sent, sold or learned: chats, templates, campaigns, contacts, lessons, projects, quotes, reports of people.
create function super_admin.copy_the_rest()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare x record; cols text; vals text; one uuid := (select first_company from super_admin.settings);
        who text := coalesce(current_setting('request.jwt.claims', true), ''); before text := coalesce(current_setting('app.working_company', true), '');
begin
  perform set_config('request.jwt.claims', '', true), set_config('app.working_company', new.id::text, true);
  for x in select * from (values
      ('feature_flags', '{}'::text[], ''), ('feature_dependencies', '{feature_id,depends_on_feature_id}', ''), ('process_gates', '{}', ''),
      ('feedback_module_config', '{}', ''), ('feedback_questions', '{}', 'and coalesce(cardinality(o.retailer_ids), 0) = 0'),
      ('feedback_policies', '{}', ''), ('feedback_policy_rules', '{policy_id}', ''),
      ('notification_rules', '{}', 'and o.receiver_user_id is null and coalesce(cardinality(o.retailer_target_ids), 0) = 0'),
      ('whatsapp_pricing_config', '{}', ''), ('exchange_rates', '{}', ''), ('scheduled_announcements', '{}', ''), ('retailer_verification_policy', '{}', ''),
      ('rb_report_folders', '{}', 'and exists (select 1 from public.rb_saved_reports s where s.folder_id = o.id and s.is_preset)'), ('rb_saved_reports', '{folder_id}', 'and o.is_preset')
    ) v(t, links, only_if) loop
    select string_agg(quote_ident(attname), ', ' order by attnum),
           string_agg(case when attname = 'id' or attname = any (x.links) then format('md5($1::text || o.%I::text)::uuid', attname) else 'o.' || quote_ident(attname) end, ', ' order by attnum)
      into cols, vals from pg_catalog.pg_attribute where attrelid = ('public.' || x.t)::regclass and attnum > 0 and not attisdropped
        and attname not in ('company_id', 'user_id', 'created_by', 'updated_by', 'receiver_user_id', 'last_fired_at');
    execute format('insert into public.%I (company_id, %s) select $1, %s from public.%I o where company_id = $2 %s on conflict do nothing', x.t, cols, vals, x.t, x.only_if) using new.id, one;
  end loop;
  -- Part 7 copied the switches per role. They must point to the new organization's own list of features.
  update public.role_feature_config set feature_id = md5(new.id::text || feature_id::text)::uuid
    where company_id = new.id and exists (select 1 from public.feature_flags f where f.company_id = new.id and f.id = md5(new.id::text || role_feature_config.feature_id::text)::uuid);
  perform set_config('request.jwt.claims', who, true), set_config('app.working_company', before, true);
  return null;
end $$;
revoke all on function super_admin.copy_the_rest() from public;
create trigger copy_the_rest after insert on public.companies for each row execute function super_admin.copy_the_rest();
alter table super_admin.original_functions alter column part set default 'screens';
commit;
notify pgrst, 'reload schema';
