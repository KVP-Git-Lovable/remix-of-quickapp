-- PART 4: INVOICES AND PAYMENTS, EACH ORGANIZATION ITS OWN.
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs parts 1, 2 and 3 of shops, orders and products. Everything runs or nothing does. Undo: UNDO.sql
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('super_admin.lock_table(text)') is null then raise exception 'Parts 1 to 3 are not in place. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part = 'invoices') then raise exception 'Part 4 is already in place. Nothing was changed.'; end if;
  if (select count(*) from public.companies) <> 1 then raise exception 'Expected exactly one company. Nothing was changed.'; end if;
  if exists (select 1 from public.invoices where company_id is null) then raise exception 'Some invoices have no company yet. Nothing was changed.'; end if;
end $$;

-- 4a. The tables.
insert into super_admin.separated (table_name, part, had_company)
select t, 'invoices', t = 'invoices' from unnest(array[
    'credit_ledger', 'credit_management_config', 'credit_note_config', 'credit_note_items', 'credit_notes', 'custom_invoice_templates',
    'customers', 'distributor_invoice_settings', 'distributor_payments', 'distributor_retailer_ledger', 'distributor_secondary_invoice_items',
    'distributor_secondary_invoices', 'eway_bills', 'inst_collections', 'inst_invoice_lines', 'inst_invoices',
    'invoice_display_settings', 'invoice_document_settings', 'invoice_generation_failures', 'invoice_items', 'invoices',
    'payment_allocations', 'primary_invoices', 'primary_return_notes', 'qa_distributor_payments', 'retailer_payment_allocations',
    'retailer_payment_collections', 'zoho_payment_attempts', 'zoho_payment_events', 'zoho_payment_refunds',
    'zoho_payment_test_retailers', 'zoho_sync_log'
  ]) t;

-- 4b. Labels. As in part 2: existing rows are labelled without counting as an edit.
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'invoices' order by 1 loop
    call super_admin.add_label_column(t);
    call super_admin.add_label_trigger(t);
  end loop;
end $$;
-- These record failures and messages from outside. They must never fail themselves, so they may stay without a label.
alter table public.invoice_generation_failures alter column company_id drop not null;
alter table public.zoho_payment_events         alter column company_id drop not null;
alter table public.zoho_sync_log               alter column company_id drop not null;

-- 4c. "No two alike" counts per organization. Not changed: the invoice number format settings, because the app's save button
--     depends on the old rule (see WITH-APP-UPDATE.sql and RESULTS.md).
alter table public.invoices                 drop constraint invoices_invoice_number_key,                 add constraint invoices_invoice_number_key unique (company_id, invoice_number);
alter table public.credit_notes             drop constraint credit_notes_credit_note_number_key,         add constraint credit_notes_credit_note_number_key unique (company_id, credit_note_number);
alter table public.primary_invoices         drop constraint primary_invoices_invoice_number_key,         add constraint primary_invoices_invoice_number_key unique (company_id, invoice_number);
alter table public.primary_return_notes     drop constraint primary_return_notes_return_number_key,      add constraint primary_return_notes_return_number_key unique (company_id, return_number);
alter table public.inst_invoices            drop constraint inst_invoices_invoice_number_key,            add constraint inst_invoices_invoice_number_key unique (company_id, invoice_number);
alter table public.inst_collections         drop constraint inst_collections_collection_number_key,      add constraint inst_collections_collection_number_key unique (company_id, collection_number);
alter table public.distributor_invoice_settings drop constraint distributor_invoice_settings_setting_key_fkey;
alter table public.invoice_display_settings drop constraint invoice_display_settings_setting_key_key,    add constraint invoice_display_settings_setting_key_key unique (company_id, setting_key);
alter table public.distributor_invoice_settings add constraint distributor_invoice_settings_setting_key_fkey foreign key (company_id, setting_key) references public.invoice_display_settings (company_id, setting_key) on delete cascade;

-- 4d. Number series. The organization that is here today keeps its running numbers. Every new one starts at 1 with its own series,
--     so nobody's invoice numbers have gaps because of somebody else.
alter table super_admin.settings add column first_company uuid references public.companies(id);
update super_admin.settings set first_company = (select id from public.companies);
create table super_admin.number_series (company_id uuid not null references public.companies(id), kind text not null, last_number bigint not null, primary key (company_id, kind));
alter table super_admin.number_series enable row level security;

create function public.next_document_number(p_kind text, p_company uuid default null)
returns bigint language plpgsql security definer set search_path = ''
as $$
declare c uuid; n bigint;
begin
  if p_kind not in ('invoice', 'primary_invoice', 'payment_receipt') then raise exception 'Unknown number series: %', p_kind; end if;
  if auth.uid() is not null then c := public.current_company_id();
  else c := coalesce(p_company, nullif(current_setting('app.working_company', true), '')::uuid); end if;
  if c is null or c = (select first_company from super_admin.settings) then
    return case p_kind when 'invoice' then nextval('public.invoice_number_seq') when 'primary_invoice' then nextval('public.primary_invoice_seq')
                       else nextval('public.payment_receipt_seq') end;
  end if;
  insert into super_admin.number_series as s values (c, p_kind, 1)
    on conflict (company_id, kind) do update set last_number = s.last_number + 1 returning last_number into n;
  return n;
end $$;
revoke all on function public.next_document_number(text, uuid) from public, anon;
grant execute on function public.next_document_number(text, uuid) to authenticated, service_role, quickapp_functions;

-- The next number for one organization, in that organization's own format. For work without a login; a logged-in person always gets their own.
create function public.document_number_for(p_kind text, p_company uuid)
returns text language plpgsql security definer set search_path = 'public'
as $$
declare before text := coalesce(current_setting('app.working_company', true), ''); n text;
begin
  perform set_config('app.working_company', coalesce(p_company::text, ''), true);
  n := case p_kind when 'invoice' then public.generate_invoice_number() when 'primary_invoice' then public.generate_primary_invoice_number() end;
  perform set_config('app.working_company', before, true);
  return n;
end $$;
revoke all on function public.document_number_for(text, uuid) from public, anon, authenticated;
grant execute on function public.document_number_for(text, uuid) to service_role, quickapp_functions;

-- 4e. Small changes inside existing functions. The originals are kept, so the undo can put them back.
create table super_admin.original_functions (function_name text primary key, definition text not null);
alter table super_admin.original_functions enable row level security;
create procedure super_admin.change_function(f regprocedure, variadic changes text[]) language plpgsql set search_path = ''
as $$          -- changes come in twos: the text that must be there exactly once, and what replaces it
declare d text := pg_get_functiondef(f); i int := 1;
begin
  insert into super_admin.original_functions values (f::text, d) on conflict do nothing;
  while i < cardinality(changes) loop
    if (length(d) - length(replace(d, changes[i], ''))) / length(changes[i]) <> 1 then
      raise exception '% is not as expected (looked for "%"). Nothing was changed.', f, changes[i];
    end if;
    d := replace(d, changes[i], changes[i+1]);
    i := i + 2;
  end loop;
  execute d;
end $$;

-- The invoice belongs to the organization of its order. Before, it took the first company in the list.
call super_admin.change_function('public.create_invoice_for_order(uuid)',
  'SELECT id INTO v_company_id FROM public.companies ORDER BY created_at NULLS LAST LIMIT 1;', 'v_company_id := v_order.company_id;',
  'public.generate_invoice_number()', $x$public.document_number_for('invoice', v_order.company_id)$x$);
call super_admin.change_function('public.set_invoice_number()', 'generate_invoice_number()', $x$public.document_number_for('invoice', NEW.company_id)$x$);
call super_admin.change_function('public.invoice_secondary_packing_list_at_dispatch(uuid)',
  'public.generate_invoice_number()', $x$public.document_number_for('invoice', v_order.company_id)$x$);
call super_admin.change_function('public.finalize_primary_invoice_atomic(uuid)',
  'public.generate_primary_invoice_number()', $x$public.document_number_for('primary_invoice', v_inv.company_id)$x$);
call super_admin.change_function('public.generate_payment_receipt_number()',
  $x$nextval('payment_receipt_seq')$x$, $x$public.next_document_number('payment_receipt', NEW.company_id)$x$);
-- The currency of an order: from its own organization's base currency.
call super_admin.change_function('public.tg_stamp_order_currency()',
  'DECLARE v_ccy text; v_fx numeric;', $x$DECLARE v_ccy text; v_fx numeric; v_before text := COALESCE(current_setting('app.working_company', true), '');$x$,
  'v_ccy := public.resolve_retailer_currency', $x$PERFORM set_config('app.working_company', NEW.company_id::text, true);
    v_ccy := public.resolve_retailer_currency$x$,
  'v_fx  := public.resolve_fx_to_base(v_ccy);', $x$v_fx  := public.resolve_fx_to_base(v_ccy);
    PERFORM set_config('app.working_company', v_before, true);$x$);
call super_admin.change_function('public.generate_invoice_number()', $x$nextval('public.invoice_number_seq')$x$, $x$public.next_document_number('invoice')$x$);
call super_admin.change_function('public.generate_primary_invoice_number()', $x$nextval('public.primary_invoice_seq')$x$, $x$public.next_document_number('primary_invoice')$x$);
call super_admin.change_function('public.get_invoice_seq_preview()', 'SELECT CASE WHEN is_called',
  $x$SELECT CASE WHEN public.current_company_id() <> (SELECT first_company FROM super_admin.settings)
              THEN COALESCE((SELECT last_number FROM super_admin.number_series WHERE company_id = public.current_company_id() AND kind = 'invoice'), 0) + 1
              WHEN is_called$x$);
-- It has to see every invoice of the organization to find a free number, whoever saves the invoice.
alter function public.set_invoice_number() security definer set search_path to 'public';
-- Lists of saved invoice files: own organization only. (The server still sees all.)
do $$
declare f regprocedure;
begin
  for f in select unnest(array['public.list_invoice_files_in_range(timestamptz,timestamptz)', 'public.get_invoice_filenames_q1_2026()',
                               'public.get_invoice_filenames_apr_2026()', 'public.get_invoice_filenames_may_2026()',
                               'public.get_invoice_compression_candidates(timestamptz,timestamptz,integer)']::regprocedure[]) loop
    call super_admin.change_function(f, $x$bucket_id = 'invoices'$x$, $x$bucket_id = 'invoices' AND (auth.uid() IS NULL OR public.is_in_my_company(owner_id))$x$);
  end loop;
  call super_admin.change_function('public.count_invoices_in_range(timestamptz,timestamptz)',
    'WHERE i.created_at >= p_from', 'WHERE i.company_id = ANY (public.visible_company_ids()) AND i.created_at >= p_from',
    $x$bucket_id = 'invoices'
      AND$x$, $x$bucket_id = 'invoices' AND (auth.uid() IS NULL OR public.is_in_my_company(owner_id))
      AND$x$);
end $$;

-- 4f. The functions that reach the new tables, or the company details, get the owner that obeys the rules.
call super_admin.hand_over_functions();

-- 4g. The lock.
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'invoices' order by 1 loop call super_admin.lock_table(t); end loop;
  foreach t in array array['invoice_generation_failures', 'zoho_payment_events', 'zoho_sync_log'] loop
    execute format('alter policy company_isolation on public.%I with check (company_id is null or company_id = any ((select public.visible_company_ids())::uuid[]))', t);
  end loop;
end $$;
-- The company details too: name, address, GSTIN, bank account, QR code. The app and the database functions ask for "the" company in
-- about 40 places. With this lock the answer is always one's own.
create policy company_isolation on public.companies as restrictive for all
  using (id = any ((select public.visible_company_ids())::uuid[]))
  with check (id = any ((select public.visible_company_ids())::uuid[]));

-- 4h. Saved invoice files and payment proofs: only the organization of whoever saved them can list, open through the app, or replace them.
create policy "company files: invoices and payment proofs" on storage.objects as restrictive for all to authenticated
  using (bucket_id not in ('invoices', 'order-payment-proofs') or public.is_in_my_company(owner_id))
  with check (bucket_id not in ('invoices', 'order-payment-proofs') or public.is_in_my_company(owner_id));

-- 4i. A new organization starts with the same invoice on/off switches as the first one, otherwise its settings page would be empty.
create function super_admin.copy_invoice_switches()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.invoice_display_settings (company_id, setting_key, enabled, setting_category, display_label, sort_order)
    select new.id, setting_key, enabled, setting_category, display_label, sort_order from public.invoice_display_settings
    where company_id = (select first_company from super_admin.settings);
  return null;
end $$;
revoke all on function super_admin.copy_invoice_switches() from public;
create trigger copy_invoice_switches after insert on public.companies for each row execute function super_admin.copy_invoice_switches();
commit;
notify pgrst, 'reload schema';
