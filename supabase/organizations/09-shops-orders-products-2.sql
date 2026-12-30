-- PART 2: LABEL EVERY PRODUCT, SHOP AND ORDER ROW WITH ITS ORGANIZATION.
-- PREPROD VERSION. Tested on the practice copy only. Needs part 1.
-- Existing rows are labelled without counting as an edit, so nothing is sent to Tally, no invoice is made, no "last edited" moves.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('super_admin.separated') is null then raise exception 'Part 1 is not in place. Nothing was changed.'; end if;
  if (select count(*) from public.companies) <> 1 then raise exception 'Expected exactly one company. Nothing was changed.'; end if;
  if exists (select 1 from public.profiles p where company_id is null and not exists (select 1 from super_admin.people s where s.user_id = p.id))
     then raise exception 'Some people have no company yet. Finish steps 1 and 2 first.'; end if;
end $$;

-- 2a. Which organizations may this request see?
--   Logged in: their own (none, if they have none). A super admin: the one they opened.
--   Not logged in (our server, night jobs, the shop portal): not limited here, as today,
--   unless a database function says which organization it is working for (app.working_company). That can only narrow it.
create function public.visible_company_ids()
returns uuid[] language sql stable security definer set search_path = ''
as $$
  select case when (select auth.uid()) is null then
                case when nullif(current_setting('app.working_company', true), '') is not null
                     then array[current_setting('app.working_company', true)::uuid]
                     else (select coalesce(array_agg(id), '{}') from public.companies) end
              else array_remove(array[public.current_company_id()], null) end
$$;
revoke all on function public.visible_company_ids() from public;
grant execute on function public.visible_company_ids() to anon, authenticated, service_role, super_admin_viewer, quickapp_functions;
grant execute on function public.current_company_id() to anon, quickapp_functions;       -- a visitor simply gets "none"

-- 2b. The label. New rows get the organization of whoever is logged in.
create procedure super_admin.add_label_column(t text) language plpgsql set search_path = ''
as $$
declare c uuid := (select id from public.companies);
begin
    if (select had_company from super_admin.separated where table_name = t) then     -- it has the column already
      execute format('alter table public.%I alter column company_id set default public.current_company_id(), alter column company_id set not null', t);
      execute format('create index %I on public.%I (company_id)', left(t, 50) || '_company_idx', t);
      return;
    end if;
    execute format('alter table public.%I add column company_id uuid not null default %L references public.companies(id) on delete restrict', t, c);
    execute format('alter table public.%I alter column company_id set default public.current_company_id()', t);
    execute format('create index %I on public.%I (company_id)', left(t, 50) || '_company_idx', t);
end $$;
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated order by 1 loop call super_admin.add_label_column(t); end loop;
end $$;

-- This log also covers things that are not separated yet (invoices, payments), so a line may stay without a label. Nobody logged in sees such a line.
alter table public.product_audit_log alter column company_id drop not null;

-- 2c. When nobody is logged in, the label comes from what the row belongs to (an order item from its order, an order
--     from its shop), else from the person named in it, else from the only organization there is.
--     It also refuses to join things of two organizations, such as an order of A for a shop of B, whoever asks.
create function public.set_company_label()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare r jsonb := to_jsonb(new); i int := 0; found_company uuid; from_parent uuid; from_person uuid; parents uuid[] := '{}'; names text[] := '{}'; entity_table text;
begin
  while i < tg_nargs loop          -- arguments come in fours: column, table, its key, the key's type
    if r ->> tg_argv[i] is not null then
      execute format('select company_id from public.%I where %I = $1::%s limit 1', tg_argv[i+1], tg_argv[i+2], tg_argv[i+3])
        into found_company using r ->> tg_argv[i];
      if found_company is not null then
        if tg_argv[i+1] = 'profiles' then from_person := coalesce(from_person, found_company);
        else from_parent := coalesce(from_parent, found_company); parents := parents || found_company; names := names || tg_argv[i]; end if;
      end if;
    end if;
    i := i + 4;
  end loop;
  -- Some logs name what they belong to as "entity type" + "entity id", so look there too.
  if new.company_id is null and from_parent is null and r ->> 'entity_id' is not null then
    entity_table := case r ->> 'entity_type' when 'product' then 'products' when 'variant' then 'product_variants' when 'retailer' then 'retailers'
                                             when 'user' then 'profiles' when 'fse' then 'profiles' else r ->> 'entity_type' end;
    if entity_table = 'profiles' or exists (select 1 from super_admin.separated where table_name = entity_table) then
      execute format('select company_id from public.%I where id::text = $1', entity_table) into from_parent using r ->> 'entity_id';
    end if;
  end if;
  if new.company_id is null then
    new.company_id := coalesce(from_parent, from_person, (select min(id::text)::uuid from public.companies having count(*) = 1));
  end if;
  if new.company_id is null and tg_table_name not in ('product_audit_log', 'invoice_generation_failures', 'zoho_payment_events', 'zoho_sync_log') then    -- a log line must never block the change it describes
    raise exception 'It is not clear which organization this % row belongs to.', tg_table_name using errcode = '23502';
  end if;
  for i in 1 .. cardinality(parents) loop
    if parents[i] <> new.company_id then
      raise exception 'This % row and its % belong to different organizations.', tg_table_name, names[i] using errcode = '42501';
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.set_company_label() from public, anon, authenticated;

create procedure super_admin.add_label_trigger(the_table text) language plpgsql set search_path = 'public'
as $$
declare t record; m record; args text; cols text;
begin
  for t in select table_name, ('public.' || quote_ident(table_name))::regclass as rel from super_admin.separated where table_name = the_table loop
    args := ''; cols := 'company_id';
    for m in
      with own as (select attname::text as col, attnum, atttypid from pg_attribute where attrelid = t.rel and attnum > 0 and not attisdropped),
      linked as (          -- real links
        select o.col, c.confrelid::regclass::text as ref, k.attname::text as key, format_type(k.atttypid, null) as typ, 1 as rank
        from pg_constraint c join own o on o.attnum = c.conkey[1] join pg_attribute k on k.attrelid = c.confrelid and k.attnum = c.confkey[1]
        where c.conrelid = t.rel and c.contype = 'f' and cardinality(c.conkey) = 1
          and c.confrelid in (select ('public.' || quote_ident(table_name))::regclass from super_admin.separated)
      ), named as (        -- links by name only
        select o.col, x.ref, x.key, format_type(k.atttypid, null) as typ, 2 as rank
        from own o join (values ('retailer_id','retailers','id'), ('converted_retailer_id','retailers','id'), ('order_id','orders','id'),
             ('replacement_order_id','orders','id'), ('original_order_id','orders','id'), ('order_item_id','order_items','id'),
             ('product_id','products','id'), ('free_product_id','products','id'), ('suggested_product_id','products','id'),
             ('variant_id','product_variants','id'), ('visit_id','visits','id'), ('price_book_id','price_books','id'),
             ('entry_id','price_book_entries','id'), ('scheme_id','product_schemes','id'), ('packing_list_id','packing_lists','id'),
             ('beat_plan_id','beat_plans','id'), ('category_id','product_categories','id'), ('tax_master_id','tax_masters','id'),
             ('challan_id','delivery_challans','id'), ('beat_id','beats','beat_id'),
             ('source_id','retailers','id'), ('target_id','retailers','id')) x0(col, base, key) on x0.col = o.col and (x0.col not in ('source_id','target_id') or t.table_name = 'retailer_merge_log')
        cross join lateral (select case when t.table_name like 'qa\_%' and exists (select 1 from super_admin.separated where table_name = 'qa_' || x0.base)
                                        then 'qa_' || x0.base else x0.base end as ref, x0.key) x
        join pg_attribute k on k.attrelid = ('public.' || quote_ident(x.ref))::regclass and k.attname = x.key and k.atttypid = o.atttypid
        where x.ref <> t.table_name
      ), people as (
        select o.col, 'profiles' as ref, 'id' as key, 'uuid' as typ, 3 as rank
        from own o where atttypid = 'uuid'::regtype and col in ('user_id','owner_id','created_by','assigned_to','assigned_user_id','performed_by','changed_by',
          'actor_id','actor_user_id','fse_user_id','primary_user_id','requested_by','edited_by','cancelled_by','shared_by_user_id','new_user_id','new_owner_id','agent_id','awarded_by_user_id')
      )
      select distinct on (col) * from (select * from linked union all select * from named union all select * from people) a order by col, rank
    loop
      args := args || format(', %L, %L, %L, %L', m.col, m.ref, m.key, m.typ);
      if m.rank < 3 then cols := cols || ', ' || quote_ident(m.col); end if;
    end loop;
    -- "a0" so that it runs before the other automatic actions on the table.
    execute format('create or replace trigger a0_company_label before insert or update of %s on %s for each row execute function public.set_company_label(%s)',
                   cols, t.rel, substr(args, 3));
  end loop;
end $$;
do $$
declare t text;
begin
  for t in select table_name from super_admin.separated order by 1 loop call super_admin.add_label_trigger(t); end loop;
end $$;

-- 2d. "No two alike" now counts per organization, so B can use the same order number, HSN code or price book code as A.
--     The names stay the same. Product and variant SKUs are NOT changed here: the app's product import depends on them (see RESULTS.md).
alter table public.orders                 drop constraint orders_invoice_number_unique,          add constraint orders_invoice_number_unique unique (company_id, invoice_number);
alter table public.packing_lists          drop constraint packing_lists_packing_list_number_key, add constraint packing_lists_packing_list_number_key unique (company_id, packing_list_number);
alter table public.primary_orders         drop constraint primary_orders_order_number_key,       add constraint primary_orders_order_number_key unique (company_id, order_number);
alter table public.delivery_challans      drop constraint delivery_challans_challan_number_key,  add constraint delivery_challans_challan_number_key unique (company_id, challan_number);
alter table public.hsn_master             drop constraint hsn_master_hsn_code_key,               add constraint hsn_master_hsn_code_key unique (company_id, hsn_code);
alter table public.price_book_setup_tasks drop constraint price_book_setup_tasks_task_key_key,   add constraint price_book_setup_tasks_task_key_key unique (company_id, task_key);
alter table public.retailer_loyalty_tiers drop constraint tier_name_per_entity,                  add constraint tier_name_per_entity unique (company_id, entity_type, tier_name);
drop index public.products_product_number_unique; create unique index products_product_number_unique on public.products (company_id, product_number) where product_number is not null;
drop index public.price_books_one_auto_standard;  create unique index price_books_one_auto_standard on public.price_books (company_id, is_auto_standard) where is_auto_standard;
drop index public.price_books_code_unique;        create unique index price_books_code_unique on public.price_books (company_id, lower(code)) where code is not null;
drop index public.uq_taxmaster_active_rate;       create unique index uq_taxmaster_active_rate on public.tax_masters (company_id, total_rate) where is_active = true;
commit;
notify pgrst, 'reload schema';
