-- PART 5: STOCK, DISTRIBUTORS AND VANS, EACH ORGANIZATION ITS OWN.
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs parts 1 to 4. Everything runs or nothing does. Undo: UNDO.sql
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('super_admin.original_functions') is null then raise exception 'Parts 1 to 4 are not in place. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part = 'stock') then raise exception 'Part 5 is already in place. Nothing was changed.'; end if;
  if (select count(*) from public.companies) <> 1 then raise exception 'Expected exactly one company. Nothing was changed.'; end if;
end $$;

-- 5a. The tables: distributors and suppliers, then stock, then vans.
--     Not here, because they are lists every organization shares: units of measure (uom_*) and kinds of stock movement.
insert into super_admin.separated (table_name, part)
select t, 'stock' from unnest(array[
    'distributor_attachments', 'distributor_beat_mappings', 'distributor_business_plan_month_products',
    'distributor_business_plan_months', 'distributor_business_plan_products', 'distributor_business_plan_retailers',
    'distributor_business_plans', 'distributor_claims', 'distributor_collection_policy', 'distributor_company_return_items',
    'distributor_company_returns', 'distributor_contacts', 'distributor_credit_limits', 'distributor_evaluation_tasks',
    'distributor_ideas', 'distributor_inventory', 'distributor_inventory_transactions', 'distributor_item_mappings',
    'distributor_locations', 'distributor_payment_config', 'distributor_return_items', 'distributor_returns',
    'distributor_saved_addresses', 'distributor_stock_snapshots', 'distributor_support_requests', 'distributor_types',
    'distributor_users', 'distributors', 'qa_distributor_attachments', 'qa_distributor_business_plan_month_products',
    'qa_distributor_business_plan_months', 'qa_distributor_business_plan_products', 'qa_distributor_business_plan_retailers',
    'qa_distributor_business_plans', 'qa_distributor_contacts', 'qa_distributor_evaluation_tasks',
    'qa_distributor_payment_config', 'qa_distributor_users', 'qa_distributors', 'stockist_attachments', 'stockist_contacts',
    'stockist_locations', 'user_business_plan_distributors', 'user_distributors', 'vendors',

    'event_stock_audit', 'event_stock_days', 'event_stock_items', 'goods_receipt_notes', 'grn_items', 'inventory_batches',
    'inventory_valuation_config', 'opening_stock_entries', 'primary_return_items', 'primary_shipments',
    'stock_adjustment_approvals', 'stock_adjustment_attachments', 'stock_adjustment_items', 'stock_adjustment_reasons',
    'stock_adjustments', 'stock_transfer_items', 'stock_transfer_receipt_items', 'stock_transfer_receipts',
    'stock_transfer_status_history', 'stock_transfers', 'warehouses',

    'fleet_api_config', 'fleet_api_log', 'van_beat_assignments', 'van_closing_stock', 'van_closing_stock_items',
    'van_day_postings', 'van_expenses', 'van_inward_grn', 'van_inward_grn_items', 'van_live_inventory',
    'van_odometer_readings', 'van_order_fulfillment', 'van_return_grn', 'van_return_grn_items', 'van_sales_settings',
    'van_service_schedule', 'van_settlement_log', 'van_stock', 'van_stock_adjustments', 'van_stock_items',
    'van_stock_opening_edits', 'vans'
  ]) t;
-- Functions changed below are kept for the undo, marked as belonging to this part.
alter table super_admin.original_functions add column part text not null default 'invoices';
alter table super_admin.original_functions alter column part set default 'stock';

-- 5b. The label also follows a distributor, a warehouse, a van or a van's day, and refuses to join those of two organizations.
--     The tables of parts 2 and 4 get this too: an order of A can no longer be given to a distributor or van of B.
insert into super_admin.original_functions (function_name, definition)
  select 'label trigger on ' || table_name, replace(pg_get_triggerdef(g.oid), 'CREATE TRIGGER', 'CREATE OR REPLACE TRIGGER')
  from super_admin.separated join pg_trigger g on g.tgrelid = ('public.' || quote_ident(table_name))::regclass and g.tgname = 'a0_company_label';
call super_admin.change_function('super_admin.add_label_trigger(text)', $x$('source_id','retailers','id'),$x$,
  $x$('distributor_id','distributors','id'), ('source_distributor_id','distributors','id'), ('warehouse_id','warehouses','id'),
             ('van_id','vans','id'), ('assigned_van_id','vans','id'), ('van_stock_id','van_stock','id'), ('source_id','retailers','id'),$x$,
  $x$'awarded_by_user_id')$x$, $x$'awarded_by_user_id','uploaded_by','updated_by','recorded_by','assigned_by','approved_by')$x$);
call super_admin.change_function('public.set_company_label()', $x$'zoho_sync_log')$x$, $x$'zoho_sync_log', 'fleet_api_log')$x$);
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'stock' order by 1 loop call super_admin.add_label_column(t); end loop;
  for t in select table_name from super_admin.separated order by 1 loop call super_admin.add_label_trigger(t); end loop;
end $$;
alter table public.fleet_api_log alter column company_id drop not null;    -- messages from outside, which must always be kept

-- 5c. "No two alike" counts per organization. Not changed: the email of a distributor's login and the tracker device of a van,
--     because one login or one device can only belong to one organization anyway.
alter table public.distributor_types           drop constraint distributor_types_code_key,                    add constraint distributor_types_code_key unique (company_id, code);
alter table public.distributor_returns         drop constraint distributor_returns_return_number_key,         add constraint distributor_returns_return_number_key unique (company_id, return_number);
alter table public.distributor_company_returns drop constraint distributor_company_returns_return_number_key, add constraint distributor_company_returns_return_number_key unique (company_id, return_number);
alter table public.goods_receipt_notes         drop constraint goods_receipt_notes_grn_number_key,            add constraint goods_receipt_notes_grn_number_key unique (company_id, grn_number);
alter table public.primary_shipments           drop constraint primary_shipments_shipment_number_key,         add constraint primary_shipments_shipment_number_key unique (company_id, shipment_number);
alter table public.stock_adjustment_reasons    drop constraint stock_adjustment_reasons_code_key,             add constraint stock_adjustment_reasons_code_key unique (company_id, code);
alter table public.stock_adjustments           drop constraint stock_adjustments_adjustment_number_key,       add constraint stock_adjustments_adjustment_number_key unique (company_id, adjustment_number);
alter table public.stock_transfers             drop constraint stock_transfers_transfer_number_key,           add constraint stock_transfers_transfer_number_key unique (company_id, transfer_number);
alter table public.vans                        drop constraint vans_registration_number_key,                  add constraint vans_registration_number_key unique (company_id, registration_number);
alter table public.van_inward_grn              drop constraint van_inward_grn_grn_number_key,                 add constraint van_inward_grn_grn_number_key unique (company_id, grn_number);
alter table public.van_return_grn              drop constraint van_return_grn_return_grn_number_key,          add constraint van_return_grn_return_grn_number_key unique (company_id, return_grn_number);
alter table public.fleet_api_config            drop constraint fleet_api_config_provider_key,                 add constraint fleet_api_config_provider_key unique (company_id, provider);
drop index public.van_stock_challan_number_key; create unique index van_stock_challan_number_key on public.van_stock (company_id, challan_number) where challan_number is not null;

-- 5d. Number series. The first organization keeps its running numbers, every new one starts at 1.
create function public.next_series_number(p_series text, p_company uuid default null)
returns bigint language plpgsql security definer set search_path = ''
as $$
declare c uuid; n bigint;
begin
  if p_series not in ('primary_order_seq', 'distributor_claim_seq', 'distributor_support_seq', 'distributor_idea_seq', 'distributor_return_seq',
                      'distributor_company_return_seq', 'distributor_invoice_seq', 'stock_adjustment_number_seq', 'stock_transfer_number_seq') then
    raise exception 'Unknown number series: %', p_series;
  end if;
  if auth.uid() is not null then c := public.current_company_id();
  else c := coalesce(p_company, nullif(current_setting('app.working_company', true), '')::uuid); end if;
  if c is null or c = (select first_company from super_admin.settings) then return nextval(('public.' || p_series)::regclass); end if;
  insert into super_admin.number_series as s values (c, p_series, 1)
    on conflict (company_id, kind) do update set last_number = s.last_number + 1 returning last_number into n;
  return n;
end $$;
revoke all on function public.next_series_number(text, uuid) from public, anon;
grant execute on function public.next_series_number(text, uuid) to authenticated, service_role, quickapp_functions;
call super_admin.change_function('public.generate_primary_order_number()', $x$NEXTVAL('primary_order_seq')$x$, $x$public.next_series_number('primary_order_seq', NEW.company_id)$x$);
call super_admin.change_function('public.generate_distributor_claim_number()', $x$NEXTVAL('distributor_claim_seq')$x$, $x$public.next_series_number('distributor_claim_seq', NEW.company_id)$x$);
call super_admin.change_function('public.generate_support_ticket_number()', $x$NEXTVAL('distributor_support_seq')$x$, $x$public.next_series_number('distributor_support_seq', NEW.company_id)$x$);
call super_admin.change_function('public.generate_idea_number()', $x$NEXTVAL('distributor_idea_seq')$x$, $x$public.next_series_number('distributor_idea_seq', NEW.company_id)$x$);
call super_admin.change_function('public.generate_distributor_return_number()', $x$NEXTVAL('distributor_return_seq')$x$, $x$public.next_series_number('distributor_return_seq', NEW.company_id)$x$);
call super_admin.change_function('public.generate_company_return_number()', $x$NEXTVAL('distributor_company_return_seq')$x$, $x$public.next_series_number('distributor_company_return_seq', NEW.company_id)$x$);
call super_admin.change_function('public.generate_adjustment_number()', $x$nextval('public.stock_adjustment_number_seq')$x$, $x$public.next_series_number('stock_adjustment_number_seq')$x$);
call super_admin.change_function('public.generate_transfer_number()', $x$nextval('public.stock_transfer_number_seq')$x$, $x$public.next_series_number('stock_transfer_number_seq')$x$);
-- The app uses this one for the numbers of distributor invoices.
call super_admin.change_function('public.nextval_text(text)', 'SELECT nextval(seq_name)::text;',
  $x$SELECT CASE WHEN seq_name IN ('distributor_invoice_seq', 'public.distributor_invoice_seq') THEN public.next_series_number('distributor_invoice_seq')
              ELSE nextval(seq_name) END::text;$x$);
-- Challan numbers of vans are kept in a table of counters: a counter of its own for each new organization.
create function public.counter_suffix(p_company uuid)
returns text language sql stable security definer set search_path = ''
as $$ select case when p_company = first_company then '' else ':' || p_company end from super_admin.settings $$;
revoke all on function public.counter_suffix(uuid) from public, anon, authenticated;
grant execute on function public.counter_suffix(uuid) to quickapp_functions, service_role;
call super_admin.change_function('public.assign_van_stock_challan(uuid)', $x$v_scope := 'van_challan:' || v_year;$x$,
  $x$v_scope := 'van_challan:' || v_year || (SELECT public.counter_suffix(vs.company_id) FROM public.van_stock vs WHERE vs.id = p_van_stock_id);$x$);

-- 5e. Readings from a van's tracker use the settings of the organization that owns the van.
call super_admin.change_function('public.fleet_ingest_reading(text,text,numeric,timestamptz,numeric,numeric,jsonb)',
  'SELECT * INTO cfg FROM fleet_api_config WHERE provider = p_provider;',
  $x$SELECT * INTO cfg FROM fleet_api_config WHERE provider = p_provider
     AND company_id = COALESCE((SELECT company_id FROM vans WHERE device_id = p_device_id), company_id) ORDER BY is_enabled DESC, created_at LIMIT 1;$x$,
  E'last_error = NULL\n   WHERE provider = p_provider;', E'last_error = NULL\n   WHERE id = cfg.id;');

-- 5f. A distributor's own login belongs to the organization of the distributor.
create function super_admin.label_distributor_login()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare c uuid;
begin
  if new.auth_user_id is null then return null; end if;
  select company_id into c from public.profiles where id = new.auth_user_id;
  if c is null then update public.profiles set company_id = new.company_id where id = new.auth_user_id;
  elsif c <> new.company_id then raise exception 'This login belongs to another organization than the distributor.' using errcode = '42501'; end if;
  return null;
end $$;
revoke all on function super_admin.label_distributor_login() from public;
create trigger label_distributor_login after insert or update of auth_user_id, distributor_id, company_id on public.distributor_users
  for each row execute function super_admin.label_distributor_login();

-- 5g. The functions that reach the new tables get the owner that obeys the rules. Then the lock.
call super_admin.hand_over_functions();
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'stock' order by 1 loop call super_admin.lock_table(t); end loop;
end $$;
alter policy company_isolation on public.fleet_api_log with check (company_id is null or company_id = any ((select public.visible_company_ids())::uuid[]));

-- 5h. Saved files of distributors, and photos that prove a stock correction: only the organization of whoever saved them.
create policy "company files: distributors and stock" on storage.objects as restrictive for all to authenticated
  using (bucket_id not in ('distributor-attachments', 'stock-adjustment-evidence') or public.is_in_my_company(owner_id))
  with check (bucket_id not in ('distributor-attachments', 'stock-adjustment-evidence') or public.is_in_my_company(owner_id));

-- 5i. A new organization starts with a copy of the first one's distributor types, reasons for stock corrections, and stock and van settings.
create function super_admin.copy_stock_lists()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare t text; cols text;
begin
  foreach t in array array['distributor_types', 'stock_adjustment_reasons', 'inventory_valuation_config', 'van_sales_settings'] loop
    select string_agg(quote_ident(attname), ', ') into cols from pg_attribute
      where attrelid = ('public.' || t)::regclass and attnum > 0 and not attisdropped and attname not in ('id', 'company_id', 'updated_by');
    execute format('insert into public.%I (company_id, %s) select $1, %s from public.%I where company_id = $2', t, cols, cols, t)
      using new.id, (select first_company from super_admin.settings);
  end loop;
  return null;
end $$;
revoke all on function super_admin.copy_stock_lists() from public;
create trigger copy_stock_lists after insert on public.companies for each row execute function super_admin.copy_stock_lists();
commit;
notify pgrst, 'reload schema';
