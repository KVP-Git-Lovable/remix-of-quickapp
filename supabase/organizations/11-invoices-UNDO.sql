-- UNDO PART 4. No invoice or payment is deleted; only the labels go. Refused once a second organization exists.
begin;
set local lock_timeout = '5s';
set local client_min_messages = warning;
set local app.allow_destructive = 'on';
do $$
declare t text; d text;
begin
  if (select count(*) from public.companies) > 1 then raise exception 'There is more than one organization. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part not in ('products', 'shops', 'orders', 'invoices')) then raise exception 'Undo the later parts first (stock, distributors and vans). Nothing was changed.'; end if;
  drop trigger copy_invoice_switches on public.companies;
  drop function super_admin.copy_invoice_switches();
  drop policy "company files: invoices and payment proofs" on storage.objects;
  drop policy company_isolation on public.companies;
  for t in select table_name from super_admin.separated where part = 'invoices' loop
    execute format('drop policy company_isolation on public.%I', t);
    execute format('drop policy super_admin_can_view on public.%I', t);
    execute format('revoke all on public.%I from super_admin_viewer', t);
    execute format('drop trigger a0_company_label on public.%I', t);
  end loop;
  for d in select definition from super_admin.original_functions loop execute d; end loop;
end $$;
alter function public.set_invoice_number() security invoker;
alter table public.invoices                 drop constraint invoices_invoice_number_key,                 add constraint invoices_invoice_number_key unique (invoice_number);
alter table public.credit_notes             drop constraint credit_notes_credit_note_number_key,         add constraint credit_notes_credit_note_number_key unique (credit_note_number);
alter table public.primary_invoices         drop constraint primary_invoices_invoice_number_key,         add constraint primary_invoices_invoice_number_key unique (invoice_number);
alter table public.primary_return_notes     drop constraint primary_return_notes_return_number_key,      add constraint primary_return_notes_return_number_key unique (return_number);
alter table public.inst_invoices            drop constraint inst_invoices_invoice_number_key,            add constraint inst_invoices_invoice_number_key unique (invoice_number);
alter table public.inst_collections         drop constraint inst_collections_collection_number_key,      add constraint inst_collections_collection_number_key unique (collection_number);
alter table public.distributor_invoice_settings drop constraint distributor_invoice_settings_setting_key_fkey;
alter table public.invoice_display_settings drop constraint invoice_display_settings_setting_key_key,    add constraint invoice_display_settings_setting_key_key unique (setting_key);
alter table public.distributor_invoice_settings add constraint distributor_invoice_settings_setting_key_fkey foreign key (setting_key) references public.invoice_display_settings (setting_key) on delete cascade;
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'invoices' and not had_company loop execute format('alter table public.%I drop column company_id', t); end loop;
end $$;
drop index public.invoices_company_idx;
alter table public.invoices alter column company_id drop default, alter column company_id drop not null;
drop procedure super_admin.change_function(regprocedure, text[]);
drop table super_admin.original_functions;
drop function public.next_document_number(text, uuid), public.document_number_for(text, uuid);
drop table super_admin.number_series;
alter table super_admin.settings drop column first_company;
delete from super_admin.separated where part = 'invoices';
-- The functions stay with the owner that obeys the rules. That is harmless, and the undo of parts 1 to 3 gives them back.
commit;
notify pgrst, 'reload schema';
