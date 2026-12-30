-- UNDO PART 5. No distributor, stock or van row is deleted; only the labels go. Refused once a second organization exists.
begin;
set local lock_timeout = '5s';
set local client_min_messages = warning;
set local app.allow_destructive = 'on';
do $$
declare t text; d text;
begin
  if (select count(*) from public.companies) > 1 then raise exception 'There is more than one organization. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part not in ('products', 'shops', 'orders', 'invoices', 'stock')) then raise exception 'Undo the later parts first. Nothing was changed.'; end if;
  drop trigger copy_stock_lists on public.companies;
  drop function super_admin.copy_stock_lists();
  drop trigger label_distributor_login on public.distributor_users;
  drop function super_admin.label_distributor_login();
  drop policy "company files: distributors and stock" on storage.objects;
  for t in select table_name from super_admin.separated where part = 'stock' loop
    execute format('drop policy company_isolation on public.%I', t);
    execute format('drop policy super_admin_can_view on public.%I', t);
    execute format('revoke all on public.%I from super_admin_viewer', t);
    execute format('drop trigger a0_company_label on public.%I', t);
  end loop;
  for d in select definition from super_admin.original_functions where part = 'stock' loop execute d; end loop;
end $$;
alter table public.distributor_types           drop constraint distributor_types_code_key,                    add constraint distributor_types_code_key unique (code);
alter table public.distributor_returns         drop constraint distributor_returns_return_number_key,         add constraint distributor_returns_return_number_key unique (return_number);
alter table public.distributor_company_returns drop constraint distributor_company_returns_return_number_key, add constraint distributor_company_returns_return_number_key unique (return_number);
alter table public.goods_receipt_notes         drop constraint goods_receipt_notes_grn_number_key,            add constraint goods_receipt_notes_grn_number_key unique (grn_number);
alter table public.primary_shipments           drop constraint primary_shipments_shipment_number_key,         add constraint primary_shipments_shipment_number_key unique (shipment_number);
alter table public.stock_adjustment_reasons    drop constraint stock_adjustment_reasons_code_key,             add constraint stock_adjustment_reasons_code_key unique (code);
alter table public.stock_adjustments           drop constraint stock_adjustments_adjustment_number_key,       add constraint stock_adjustments_adjustment_number_key unique (adjustment_number);
alter table public.stock_transfers             drop constraint stock_transfers_transfer_number_key,           add constraint stock_transfers_transfer_number_key unique (transfer_number);
alter table public.vans                        drop constraint vans_registration_number_key,                  add constraint vans_registration_number_key unique (registration_number);
alter table public.van_inward_grn              drop constraint van_inward_grn_grn_number_key,                 add constraint van_inward_grn_grn_number_key unique (grn_number);
alter table public.van_return_grn              drop constraint van_return_grn_return_grn_number_key,          add constraint van_return_grn_return_grn_number_key unique (return_grn_number);
alter table public.fleet_api_config            drop constraint fleet_api_config_provider_key,                 add constraint fleet_api_config_provider_key unique (provider);
drop index public.van_stock_challan_number_key; create unique index van_stock_challan_number_key on public.van_stock (challan_number) where challan_number is not null;
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated where part = 'stock' loop execute format('alter table public.%I drop column company_id', t); end loop;
  delete from super_admin.separated where part = 'stock';
end $$;
delete from super_admin.original_functions where part = 'stock';
alter table super_admin.original_functions drop column part;
drop function public.next_series_number(text, uuid), public.counter_suffix(uuid);
-- The functions stay with the owner that obeys the rules. That is harmless, and the undo of parts 1 to 3 gives them back.
commit;
notify pgrst, 'reload schema';
