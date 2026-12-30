-- UNDO PARTS 1 TO 3 (also works if only the first ones were run). No product, shop or order is deleted; only the labels go.
-- Refused once a second organization exists, because without labels nobody could tell whose row is whose.
begin;
set local lock_timeout = '5s';
set local client_min_messages = warning;
set local app.allow_destructive = 'on';
do $$
declare t text; f regprocedure; v regclass; labelled boolean := to_regprocedure('public.visible_company_ids()') is not null;
begin
  if to_regclass('super_admin.separated') is null then raise exception 'Parts 1 to 3 are not in place. Nothing was changed.'; end if;
  if (select count(*) from public.companies) > 1 then raise exception 'There is more than one organization. Nothing was changed.'; end if;
  if exists (select 1 from super_admin.separated where part not in ('products', 'shops', 'orders')) then raise exception 'Undo the later parts first (invoices and payments, stock). Nothing was changed.'; end if;
  drop policy if exists company_isolation on public.profiles;
  drop event trigger new_table_for_functions;
  for t in select table_name from super_admin.separated loop
    execute format('drop policy if exists company_isolation on public.%I', t);
    execute format('drop policy if exists super_admin_can_view on public.%I', t);
    execute format('revoke all on public.%I from super_admin_viewer', t);
    if labelled then execute format('drop trigger a0_company_label on public.%I', t); end if;
  end loop;
  if labelled then
    alter table public.orders                 drop constraint orders_invoice_number_unique,          add constraint orders_invoice_number_unique unique (invoice_number);
    alter table public.packing_lists          drop constraint packing_lists_packing_list_number_key, add constraint packing_lists_packing_list_number_key unique (packing_list_number);
    alter table public.primary_orders         drop constraint primary_orders_order_number_key,       add constraint primary_orders_order_number_key unique (order_number);
    alter table public.delivery_challans      drop constraint delivery_challans_challan_number_key,  add constraint delivery_challans_challan_number_key unique (challan_number);
    alter table public.hsn_master             drop constraint hsn_master_hsn_code_key,               add constraint hsn_master_hsn_code_key unique (hsn_code);
    alter table public.price_book_setup_tasks drop constraint price_book_setup_tasks_task_key_key,   add constraint price_book_setup_tasks_task_key_key unique (task_key);
    alter table public.retailer_loyalty_tiers drop constraint tier_name_per_entity,                  add constraint tier_name_per_entity unique (entity_type, tier_name);
    drop index public.products_product_number_unique, public.price_books_one_auto_standard, public.price_books_code_unique, public.uq_taxmaster_active_rate;
    create unique index products_product_number_unique on public.products (product_number) where product_number is not null;
    create unique index price_books_one_auto_standard on public.price_books (is_auto_standard) where is_auto_standard;
    create unique index price_books_code_unique on public.price_books (lower(code)) where code is not null;
    create unique index uq_taxmaster_active_rate on public.tax_masters (total_rate) where is_active = true;
    for t in select table_name from super_admin.separated loop execute format('alter table public.%I drop column company_id', t); end loop;
    drop function public.set_company_label();
    drop function public.visible_company_ids();
    revoke all on function public.current_company_id() from anon;
  end if;
  for f in select oid from pg_proc where pg_get_userbyid(proowner) = 'quickapp_functions' loop execute format('alter function %s owner to postgres', f); end loop;
  for v in select oid from pg_class where relkind = 'v' and pg_get_userbyid(relowner) = 'quickapp_functions' loop execute format('alter view %s owner to postgres', v); end loop;
end $$;
drop owned by quickapp_functions;      -- its permissions and its rule on each table; it owns nothing any more
drop role quickapp_functions;
drop procedure super_admin.hand_over_functions();
drop procedure if exists super_admin.add_label_column(text);
drop procedure if exists super_admin.add_label_trigger(text);
drop procedure if exists super_admin.lock_table(text);
drop function super_admin.functions_that_skip_rules();
drop function super_admin.new_table_for_functions();
drop table super_admin.separated;
commit;
notify pgrst, 'reload schema';
