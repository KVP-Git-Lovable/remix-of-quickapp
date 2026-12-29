-- Price books as the only source of what can be sold and at what price.
--
--   Product master = what products exist
--   Price book     = which of them can be sold, to whom, and at what price
--   Order line     = a snapshot of what was bought and under which book
--
-- Two feature flags:
--   price_book_only_ordering   (OFF) the strict rule. While it is off, pricing
--                              behaves exactly as it did before this migration.
--   auto_standard_price_book   (ON)  a product whose details are complete is
--                              added to one standard price book by itself.
--
-- Safe to run twice. Changes no existing price book, price, order or product.

-- ---------------------------------------------------------------- 1. columns

alter table public.price_books drop constraint if exists price_books_target_type_check;
alter table public.price_books add constraint price_books_target_type_check
  check (target_type = any (array['distributor'::text, 'retailer'::text, 'both'::text]));

alter table public.price_books
  add column if not exists is_auto_standard boolean not null default false;
comment on column public.price_books.is_auto_standard is
  'The one standard book filled from the product master. Ignored by pricing until price_book_only_ordering is on.';
create unique index if not exists price_books_one_auto_standard
  on public.price_books (is_auto_standard) where is_auto_standard;

alter table public.order_items         add column if not exists sku text;
alter table public.primary_order_items add column if not exists price_book_version integer;

insert into public.feature_flags (feature_key, feature_name, description, category, is_enabled)
select 'price_book_only_ordering', 'Order only from price books',
       'When on, only products in the customer''s price book can be ordered, at that book''s price. The product master price is never used.',
       'pricing', false
where not exists (select 1 from public.feature_flags where feature_key = 'price_book_only_ordering');

insert into public.feature_flags (feature_key, feature_name, description, category, is_enabled)
select 'auto_standard_price_book', 'Add complete products to the standard price book',
       'When on, a product is added to the standard price book as soon as its name, SKU, category, unit, GST and price are filled in.',
       'pricing', true
where not exists (select 1 from public.feature_flags where feature_key = 'auto_standard_price_book');

-- ---------------------------------------------------------------- 2. helpers

create or replace function public.price_book_only_mode()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select is_enabled from public.feature_flags
                   where feature_key = 'price_book_only_ordering' limit 1), false);
$$;

create or replace function public.price_book_targets(p_book_target text, p_wanted text)
returns boolean language sql immutable set search_path to 'public' as $$
  select p_book_target = 'both'
      or coalesce(p_book_target, 'retailer') = coalesce(p_wanted, 'retailer');
$$;

-- How many base units one `unit` of this product holds. NULL when the product
-- does not define that unit, which callers read as "priced per price unit".
create or replace function public.price_unit_factor(p_product_id uuid, p_uom_id uuid, p_label text)
returns numeric language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_code text := upper(btrim(replace(coalesce(p_label, ''), '.', '')));
  v_f numeric;
begin
  if p_uom_id is not null then
    select m.conversion_to_base into v_f from public.product_uom_mapping m
     where m.product_id = p_product_id and m.uom_id = p_uom_id and m.is_active limit 1;
    if v_f > 0 then return v_f; end if;
  end if;
  v_code := case
    when v_code in ('KG','KGS','KILOGRAM','KILOGRAMS') then 'KG'
    when v_code in ('G','GM','GMS','GRAM','GRAMS') then 'GRAM'
    when v_code in ('PC','PCS','PIECE','PIECES') then 'PIECE'
    when v_code in ('L','LTR','LITRE','LITRES','LITER','LITERS') then 'LITRE'
    when v_code in ('ML','MILLILITRE','MILLILITER','MILLILITRES','MILLILITERS') then 'ML'
    else v_code end;
  if v_code = '' then return null; end if;

  select m.conversion_to_base into v_f
    from public.product_uom_mapping m join public.uom_master u on u.id = m.uom_id
   where m.product_id = p_product_id and m.is_active
     and (upper(u.code) = v_code or upper(u.name) = v_code)
   order by (upper(u.code) = v_code) desc limit 1;
  if v_f > 0 then return v_f; end if;

  -- KG/GRAM and LITRE/ML are fixed ratios even when only one is set up.
  select case when v_code in ('KG','LITRE') then m.conversion_to_base * 1000
              else m.conversion_to_base / 1000 end into v_f
    from public.product_uom_mapping m join public.uom_master u on u.id = m.uom_id
   where m.product_id = p_product_id and m.is_active
     and upper(u.code) = case v_code when 'KG' then 'GRAM' when 'GRAM' then 'KG'
                                     when 'LITRE' then 'ML' when 'ML' then 'LITRE' end
   limit 1;
  return case when v_f > 0 then v_f end;
end $$;

-- Base units held by the unit the product's price is quoted in.
create or replace function public.price_basis_factor(p_product_id uuid, p_variant_id uuid)
returns numeric language plpgsql stable security definer set search_path to 'public' as $$
declare v_basis uuid; v_base text; v_f numeric;
begin
  select coalesce((select v.price_basis_uom_id from public.product_variants v where v.id = p_variant_id),
                  p.price_basis_uom_id), coalesce(p.base_unit, p.unit)
    into v_basis, v_base from public.products p where p.id = p_product_id;
  if v_basis is not null then
    v_f := public.price_unit_factor(p_product_id, v_basis, null);
    if v_f is not null then return v_f; end if;
  end if;
  select m.conversion_to_base into v_f from public.product_uom_mapping m
   where m.product_id = p_product_id and m.is_active and m.is_price_basis limit 1;
  if v_f > 0 then return v_f; end if;
  -- Weight products are priced per KG even when their base unit is the gram.
  return public.price_unit_factor(p_product_id, null,
    case when upper(btrim(coalesce(v_base,''))) in ('G','GM','GMS','GRAM','GRAMS') then 'KG' else v_base end);
end $$;

-- ------------------------------------------------- 3. exactly one book applies

-- Shops: shop > salesperson > beat > territory > city > district > state >
-- region > zone > retail type > shop category > distributor category >
-- the shop's distributor > standard. A book with no target that is not marked
-- standard never applies: nobody said who it is for.
create or replace function public.winning_price_book_for_retailer(
  p_retailer_id uuid, p_user_id uuid default null, p_on date default null, p_target text default 'retailer')
returns table (id uuid, name text, version integer, currency text, matched_on text, score integer)
language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_on date := coalesce(p_on, (now() at time zone 'Asia/Kolkata')::date);
  v_base text; v_ccy text; r public.retailers%rowtype;
  v_zone text; v_region text; v_dcat text; v_user uuid;
begin
  select coalesce(c.base_currency, 'INR') into v_base from public.companies c limit 1;
  v_base := coalesce(v_base, 'INR');
  v_ccy := coalesce(public.resolve_retailer_currency(p_retailer_id), v_base);
  select * into r from public.retailers x where x.id = p_retailer_id;
  -- An order placed by the shop itself is saved under its salesperson.
  v_user := coalesce(p_user_id, r.owner_id, r.user_id);
  select t.zone, t.region into v_zone, v_region from public.territories t where t.id = r.territory_id;
  select coalesce(dt.code, dt.name, d.parent_type) into v_dcat
    from public.distributors d left join public.distributor_types dt on dt.id = d.type_id
   where d.id = r.distributor_id;

  return query
  select pb.id, pb.name, pb.version, v_ccy, s.matched_on, s.score
  from public.price_books pb
  cross join lateral (
    select x.score, x.matched_on from (values
      (130, 'retailer',             pb.retailer_id = p_retailer_id),
      (120, 'user',                 pb.user_id = v_user),
      (110, 'beat',                 pb.beat_id = r.beat_id::text),
      (100, 'territory',            pb.territory_id::text = r.territory_id::text),
      ( 95, 'city',                 pb.city = r.city),
      ( 90, 'district',             pb.district = r.district),
      ( 80, 'state',                pb.state = r.state),
      ( 70, 'region',               pb.region = v_region),
      ( 60, 'zone',                 pb.zone = v_zone),
      ( 55, 'retail_type',          pb.retail_type = r.retail_type),
      ( 45, 'retailer_category',    pb.retailer_category = r.category),
      ( 30, 'distributor_category', pb.distributor_category = v_dcat),
      ( 20, 'distributor_assignment', exists (select 1 from public.distributor_price_books a
              where a.price_book_id = pb.id and a.distributor_id = r.distributor_id and coalesce(a.is_active, true))),
      ( 10, 'currency_standard',    coalesce(pb.is_standard, false))
    ) x(score, matched_on, hit)
    where x.hit order by x.score desc limit 1
  ) s
  where coalesce(pb.is_active, true)
    and public.price_book_targets(pb.target_type, p_target)
    and coalesce(pb.currency, v_base) = v_ccy
    and (pb.effective_from is null or pb.effective_from <= v_on)
    and (pb.effective_to   is null or pb.effective_to   >= v_on)
    and (pb.retailer_id          is null or pb.retailer_id = p_retailer_id)
    and (pb.user_id              is null or pb.user_id = v_user)
    and (pb.beat_id              is null or pb.beat_id = r.beat_id::text)
    and (pb.city                 is null or pb.city = r.city)
    and (pb.district             is null or pb.district = r.district)
    and (pb.state                is null or pb.state = r.state)
    and (pb.region               is null or pb.region = v_region)
    and (pb.zone                 is null or pb.zone = v_zone)
    and (pb.retail_type          is null or pb.retail_type = r.retail_type)
    and (pb.retailer_category    is null or pb.retailer_category = r.category)
    and (pb.distributor_category is null or pb.distributor_category = v_dcat)
    and (pb.territory_id is null or pb.territory_id::text = r.territory_id::text
         or coalesce(pb.apply_to_all_territories, false))
  order by s.score desc, (pb.target_type = p_target) desc, pb.is_auto_standard,
           (pb.effective_to is not null) desc, pb.effective_from desc nulls last, pb.created_at desc, pb.id
  limit 1;
end $$;

-- Distributors: assigned book > distributor type > territory > state > region >
-- zone > standard. An assigned book ignores the other targets, as before.
create or replace function public.winning_price_book_for_distributor(
  p_distributor_id uuid, p_on date default null)
returns table (id uuid, name text, version integer, currency text, matched_on text, score integer)
language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_on date := coalesce(p_on, (now() at time zone 'Asia/Kolkata')::date);
  v_base text; v_ccy text; v_terr text; v_state text; v_zone text; v_region text; v_dcat text;
begin
  select coalesce(c.base_currency, 'INR') into v_base from public.companies c limit 1;
  v_base := coalesce(v_base, 'INR');
  select coalesce(d.currency, v_base), d.territory_id::text, d.state, t.zone, t.region,
         coalesce(dt.code, dt.name, d.parent_type)
    into v_ccy, v_terr, v_state, v_zone, v_region, v_dcat
    from public.distributors d
    left join public.distributor_types dt on dt.id = d.type_id
    left join public.territories t on t.id = d.territory_id
   where d.id = p_distributor_id;
  v_ccy := coalesce(v_ccy, v_base);

  return query
  select pb.id, pb.name, pb.version, v_ccy, s.matched_on, s.score
  from public.price_books pb
  cross join lateral (
    select exists (select 1 from public.distributor_price_books a
                   where a.price_book_id = pb.id and a.distributor_id = p_distributor_id
                     and coalesce(a.is_active, true)) as assigned
  ) a
  cross join lateral (
    select x.score, x.matched_on from (values
      (100, 'distributor_assignment', a.assigned),
      ( 50, 'distributor_category',   pb.distributor_category = v_dcat),
      ( 40, 'territory',              pb.territory_id::text = v_terr),
      ( 30, 'state',                  pb.state = v_state),
      ( 25, 'region',                 pb.region = v_region),
      ( 20, 'zone',                   pb.zone = v_zone),
      ( 10, 'currency_standard',      coalesce(pb.is_standard, false))
    ) x(score, matched_on, hit)
    where x.hit order by x.score desc limit 1
  ) s
  where coalesce(pb.is_active, true)
    and public.price_book_targets(pb.target_type, 'distributor')
    and coalesce(pb.currency, v_base) = v_ccy
    and (pb.effective_from is null or pb.effective_from <= v_on)
    and (pb.effective_to   is null or pb.effective_to   >= v_on)
    and (a.assigned or (
          pb.retailer_id is null and pb.user_id is null and pb.beat_id is null
      and (pb.distributor_category is null or pb.distributor_category = v_dcat)
      and (pb.state  is null or pb.state = v_state)
      and (pb.region is null or pb.region = v_region)
      and (pb.zone   is null or pb.zone = v_zone)
      and (pb.territory_id is null or pb.territory_id::text = v_terr
           or coalesce(pb.apply_to_all_territories, false))))
  order by s.score desc, (pb.target_type = 'distributor') desc, pb.is_auto_standard,
           (pb.effective_to is not null) desc, pb.effective_from desc nulls last, pb.created_at desc, pb.id
  limit 1;
end $$;

-- The rows of one book that can be ordered: active product, active variant, a price.
create or replace function public.orderable_price_book_rows(
  p_book_id uuid, p_currency text, p_matched_on text, p_score integer)
returns table (product_id uuid, variant_id uuid, min_quantity numeric, price numeric, currency text,
               price_book_id uuid, price_book_name text, matched_on text, score integer,
               uom_id uuid, uom_code text, conversion_to_base numeric)
language sql stable security definer set search_path to 'public' as $$
  select e.product_id, e.variant_id, coalesce(e.min_quantity, 1)::numeric,
         coalesce(e.final_price, e.list_price)::numeric, p_currency,
         pb.id, pb.name, p_matched_on, p_score,
         e.uom_id, coalesce(um.code, e.uom)::text, m.conversion_to_base::numeric
    from public.price_book_entries e
    join public.price_books pb on pb.id = e.price_book_id
    join public.products p on p.id = e.product_id and coalesce(p.is_active, true)
    left join public.product_variants v on v.id = e.variant_id
    left join public.uom_master um on um.id = e.uom_id
    left join public.product_uom_mapping m on m.product_id = e.product_id and m.uom_id = e.uom_id
   where e.price_book_id = p_book_id
     and coalesce(e.is_active, true)
     and (e.variant_id is null or coalesce(v.is_active, true))
     and coalesce(e.final_price, e.list_price) > 0
   order by e.product_id, e.variant_id, e.uom_id, coalesce(e.min_quantity, 1);
$$;

-- What an order screen needs in one answer: is the strict rule on, which book
-- applies, and every product it allows with its price per price unit. One JSON
-- value, so the 1,000-row limit on API answers cannot cut the list short.
create or replace function public.get_order_catalogue(
  p_retailer_id uuid default null, p_user_id uuid default null, p_distributor_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare b record; v_items jsonb; v_extra jsonb;
begin
  if not public.price_book_only_mode() then
    return jsonb_build_object('strict', false);
  end if;
  if p_distributor_id is not null then
    select * into b from public.winning_price_book_for_distributor(p_distributor_id);
  else
    select * into b from public.winning_price_book_for_retailer(p_retailer_id, p_user_id);
  end if;
  if b.id is null then
    return jsonb_build_object('strict', true, 'book', null, 'items', '[]'::jsonb,
      'message', 'No price book is set up for this customer, so nothing can be ordered. Ask your admin to assign one in Price Books.');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('p', x.product_id, 'v', x.variant_id, 'r', x.rate)), '[]'::jsonb)
    into v_items
  from (
    select distinct on (q.product_id, q.variant_id) q.product_id, q.variant_id,
           case when q.uom_id is null then q.price
                else round(q.price / nullif(q.conversion_to_base, 0)
                     * coalesce(public.price_basis_factor(q.product_id, q.variant_id), q.conversion_to_base), 4)
           end as rate
      from public.orderable_price_book_rows(b.id, b.currency, b.matched_on, b.score) q
     order by q.product_id, q.variant_id, (q.uom_id is null) desc, q.min_quantity
  ) x where x.rate > 0;

  -- Quantity slabs and pack prices, which sit on top of the price above.
  select coalesce(jsonb_agg(jsonb_build_object('p', q.product_id, 'v', q.variant_id, 'q', q.min_quantity,
           'r', q.price, 'u', q.uom_id, 'uc', q.uom_code, 'c', q.conversion_to_base)), '[]'::jsonb)
    into v_extra
    from public.orderable_price_book_rows(b.id, b.currency, b.matched_on, b.score) q
   where q.uom_id is not null or q.min_quantity > 1;

  return jsonb_build_object('strict', true, 'extra', v_extra,
    'book', jsonb_build_object('id', b.id, 'name', b.name, 'version', b.version,
                               'matched_on', b.matched_on, 'currency', b.currency),
    'items', v_items,
    'message', case when jsonb_array_length(v_items) = 0
      then format('The price book "%s" has no active products with a price, so nothing can be ordered. Ask your admin to add products to it.', b.name) end);
end $$;

-- ------------------------------------- 4. the existing pricing functions obey

-- The four resolvers keep their bodies. While the strict rule is off they skip
-- the automatic book, so nothing changes; while it is on they answer from the
-- one winning book. Fails loudly if a body is not the one this was written for.
do $mig$
declare
  f record; d text; n text;
  c_ret  constant text := 'COALESCE(pb.target_type,''retailer'') = COALESCE(p_target_type,''retailer'')';
  c_dist constant text := 'COALESCE(pb.target_type,''retailer'') = ''distributor''';
  c_rows constant text := E'  RETURN QUERY\n  WITH candidates AS (';
  c_one  constant text := '  IF p_product_id IS NULL THEN RETURN NULL; END IF;';
begin
  for f in select p.oid, p.proname::text as fname from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('resolve_prices_for_retailer','resolve_prices_for_distributor',
                                'resolve_product_price','resolve_price_for_distributor','simulate_product_price')
  loop
    d := pg_get_functiondef(f.oid);
    continue when position('price_book_targets' in d) > 0;
    n := replace(d, c_ret,
      'public.price_book_targets(pb.target_type, p_target_type) AND (NOT pb.is_auto_standard OR public.price_book_only_mode())');
    n := replace(n, c_dist,
      'public.price_book_targets(pb.target_type, ''distributor'') AND NOT pb.is_auto_standard');
    if n = d then raise exception 'price book migration: % has an unexpected body', f.fname; end if;

    if f.fname = 'resolve_prices_for_retailer' then
      d := replace(n, c_rows, E'  IF public.price_book_only_mode() THEN\n    RETURN QUERY SELECT q.* FROM public.winning_price_book_for_retailer(p_retailer_id, p_user_id, NULL, COALESCE(p_target_type,''retailer'')) w\n      CROSS JOIN LATERAL public.orderable_price_book_rows(w.id, w.currency, w.matched_on, w.score) q;\n    RETURN;\n  END IF;\n\n' || c_rows);
    elsif f.fname = 'resolve_prices_for_distributor' then
      d := replace(n, c_rows, E'  IF public.price_book_only_mode() THEN\n    RETURN QUERY SELECT q.* FROM public.winning_price_book_for_distributor(p_distributor_id) w\n      CROSS JOIN LATERAL public.orderable_price_book_rows(w.id, w.currency, w.matched_on, w.score) q;\n    RETURN;\n  END IF;\n\n' || c_rows);
    elsif f.fname = 'resolve_product_price' then
      d := replace(n, c_one, c_one || E'\n  IF public.price_book_only_mode() THEN\n    RETURN public.strict_book_price((SELECT to_jsonb(w) FROM public.winning_price_book_for_retailer(p_retailer_id, p_user_id, NULL, COALESCE(p_target_type,''retailer'')) w), p_product_id, p_variant_id, p_quantity, p_target_type);\n  END IF;');
    elsif f.fname = 'resolve_price_for_distributor' then
      d := replace(n, c_one, c_one || E'\n  IF public.price_book_only_mode() THEN\n    RETURN public.strict_book_price((SELECT to_jsonb(w) FROM public.winning_price_book_for_distributor(p_distributor_id) w), p_product_id, p_variant_id, p_quantity, ''distributor'');\n  END IF;');
    else
      d := n || ' ';
    end if;
    if d = n then raise exception 'price book migration: could not add the strict rule to %', f.fname; end if;
    execute d;
  end loop;
end $mig$;

create or replace function public.strict_book_price(
  p_book jsonb, p_product_id uuid, p_variant_id uuid, p_quantity numeric, p_target text)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select coalesce(
    (select jsonb_build_object('price', q.price, 'currency', q.currency, 'source', 'price_book',
              'price_book_id', q.price_book_id, 'price_book_name', q.price_book_name,
              'matched_on', q.matched_on, 'score', q.score, 'min_quantity', q.min_quantity,
              'target_type', coalesce(p_target, 'retailer'))
       from public.orderable_price_book_rows((p_book->>'id')::uuid, p_book->>'currency',
              p_book->>'matched_on', (p_book->>'score')::int) q
      where q.product_id = p_product_id and q.variant_id is not distinct from p_variant_id
        and q.min_quantity <= greatest(coalesce(p_quantity, 1), 1)
      order by (q.uom_id is null) desc, q.min_quantity desc limit 1),
    jsonb_build_object('price', 0, 'currency', coalesce(p_book->>'currency', 'INR'),
      'source', 'not_in_price_book', 'price_book_id', p_book->>'id', 'price_book_name', p_book->>'name',
      'matched_on', 'none', 'score', 0, 'min_quantity', 1, 'target_type', coalesce(p_target, 'retailer')));
$$;

-- ------------------------------------------------- 5. the server checks orders

-- Is this product in the book, and is this the book's price for this unit?
-- Prices the book held on or after the order date also count, so an order taken
-- offline before a price change still goes through at the price the shop agreed.
-- Returns NULL when fine, otherwise the sentence to show.
create or replace function public.price_book_line_problem(
  p_book_id uuid, p_book_name text, p_product_id uuid, p_variant_id uuid, p_product_name text,
  p_quantity numeric, p_price numeric, p_uom_id uuid, p_uom_code text, p_unit text,
  p_on date, p_check_price boolean)
returns text language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_name text; v_active boolean; v_unit numeric; v_basis numeric; v_expected numeric; c record;
  v_found boolean := false;
begin
  select coalesce(v.variant_name, p.name), coalesce(p.is_active, true) and coalesce(v.is_active, true)
    into v_name, v_active
    from public.products p left join public.product_variants v on v.id = p_variant_id
   where p.id = p_product_id;
  v_name := coalesce(nullif(btrim(p_product_name), ''), v_name, 'A product');
  if not coalesce(v_active, false) then
    return format('%s is inactive and cannot be ordered. Remove it and try again.', v_name);
  end if;

  v_unit := coalesce(public.price_unit_factor(p_product_id, p_uom_id, p_uom_code),
                     public.price_unit_factor(p_product_id, null, p_unit));
  v_basis := public.price_basis_factor(p_product_id, p_variant_id);

  for c in
    -- Any slab the quantity qualifies for counts: a cart keeps its price when the
    -- quantity is changed afterwards. A pack the book prices itself only has that price.
    (select 1 as rank, coalesce(e.final_price, e.list_price) as price, e.uom_id, (e.uom_id is not null) as pack
       from (select x.*, case when x.uom_id is not null
                     then public.price_unit_factor(p_product_id, x.uom_id, null) end as holds,
                    min(coalesce(x.min_quantity, 1)) over (partition by x.uom_id) as first_slab,
                    bool_or(x.uom_id is null) over () as has_base
               from public.price_book_entries x
              where x.price_book_id = p_book_id and x.product_id = p_product_id
                and x.variant_id is not distinct from p_variant_id
                and coalesce(x.is_active, true) and coalesce(x.final_price, x.list_price) > 0) e
      where (coalesce(e.min_quantity, 1) <= p_quantity or coalesce(e.min_quantity, 1) = e.first_slab)
        and (e.holds = v_unit or not e.has_base
             or (e.uom_id is null and not exists (select 1 from public.price_book_entries o
                  where o.price_book_id = p_book_id and o.product_id = p_product_id
                    and o.variant_id is not distinct from p_variant_id and o.uom_id is not null
                    and coalesce(o.is_active, true) and coalesce(o.final_price, o.list_price) > 0
                    and public.price_unit_factor(p_product_id, o.uom_id, null) = v_unit))))
    union all
    (select 2, (a.old_values->>'final_price')::numeric,
            coalesce((a.old_values->>'uom_id')::uuid, e.uom_id),
            coalesce((a.old_values->>'uom_id')::uuid, e.uom_id) is not null
       from public.price_book_entry_audit a
       left join public.price_book_entries e on e.id = a.entry_id
      where a.price_book_id = p_book_id and a.product_id = p_product_id
        and a.variant_id is not distinct from p_variant_id
        and a.old_values ? 'final_price'
        -- A changed price stays valid for that day's orders; a removed product stops
        -- at once, and only orders dated before the removal still go through.
        and (a.changed_at at time zone 'Asia/Kolkata')::date >= p_on + (a.action = 'removed')::int)
    order by 1
  loop
    v_found := true;
    if not p_check_price then return null; end if;
    if c.pack then
      v_expected := c.price * coalesce(v_unit / nullif(public.price_unit_factor(p_product_id, c.uom_id, null), 0), 1);
    else
      v_expected := c.price * coalesce(v_unit / nullif(v_basis, 0), 1);
    end if;
    if abs(coalesce(p_price, 0) - v_expected) <= greatest(0.011, v_expected * 0.001) then
      return null;
    end if;
  end loop;

  if not v_found then
    return format('%s is not in the price book "%s", so it cannot be ordered.', v_name, p_book_name);
  end if;
  return format('The price of %s does not match the price book "%s". Refresh the products and try again.', v_name, p_book_name);
end $$;

create or replace function public.tg_order_item_from_price_book()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare o public.orders%rowtype; b record; v_problem text; v_price numeric; v_counter boolean;
begin
  if new.sku is null and new.product_id is not null then
    select coalesce((select v.sku from public.product_variants v where v.id = new.variant_id), p.sku)
      into new.sku from public.products p where p.id = new.product_id;
  end if;
  if not public.price_book_only_mode() then return new; end if;

  select * into o from public.orders where id = new.order_id;
  -- A backorder carries forward lines that were already accepted at their price.
  if coalesce(o.is_backorder, false) or o.parent_order_id is not null then return new; end if;
  -- Free goods come from a scheme, not a price book.
  if coalesce(new.rate, 0) = 0 and coalesce(new.total, 0) = 0
     and (new.other_free_product_id is not null or new.category = 'Free Item'
          or coalesce(new.product_name, '') ilike '%(FREE)%') then
    return new;
  end if;
  if new.product_id is null then
    raise exception '% is not linked to a product, so it cannot be ordered.', coalesce(new.product_name, 'A line')
      using errcode = 'check_violation';
  end if;

  select * into b from public.winning_price_book_for_retailer(
    o.retailer_id, coalesce(o.placed_by_user_id, o.user_id), o.order_date);
  if b.id is null then
    raise exception 'No price book is set up for this customer, so the order cannot be placed. Ask your admin to assign one in Price Books.'
      using errcode = 'check_violation';
  end if;

  v_counter := coalesce(o.sales_channel, '') in ('counter', 'event');
  -- original_rate is the price before a scheme or an allowed price edit.
  v_price := coalesce(nullif(new.original_rate, 0),
                      new.rate + coalesce(new.discount_amount, 0) / nullif(new.quantity, 0));
  v_problem := public.price_book_line_problem(b.id, b.name, new.product_id, new.variant_id, new.product_name,
    new.quantity, v_price, new.uom_id, new.uom_code, new.unit, coalesce(o.order_date, current_date), not v_counter);
  -- Some screens send the price already reduced, with the discount beside it.
  if v_problem is not null and new.original_rate is null then
    v_problem := public.price_book_line_problem(b.id, b.name, new.product_id, new.variant_id, new.product_name,
      new.quantity, new.rate, new.uom_id, new.uom_code, new.unit, coalesce(o.order_date, current_date), not v_counter);
  end if;
  if v_problem is not null then
    raise exception '%', v_problem using errcode = 'check_violation';
  end if;

  -- A hand-typed price is only allowed where the company's own settings allow it.
  if not v_counter and new.original_rate is not null and abs(new.rate - new.original_rate) > 0.011
     and coalesce(new.discount_amount, 0) = 0 and coalesce(o.discount_amount, 0) = 0
     and not coalesce((select c.entry_price_edit_enabled from public.operations_config c where c.id = 1), false)
     and not public.user_has_permission(auth.uid(), 'action_order_edit', 'can_edit')
     and not public.user_has_permission(auth.uid(), 'order_edit', 'can_edit') then
    raise exception 'The price of % was changed, and changing prices on an order is switched off.', new.product_name
      using errcode = 'check_violation';
  end if;

  new.price_book_id := b.id;
  new.price_book_version := b.version;
  new.price_matched_on := b.matched_on;
  return new;
end $$;

drop trigger if exists trg_order_item_from_price_book on public.order_items;
create trigger trg_order_item_from_price_book before insert on public.order_items
  for each row execute function public.tg_order_item_from_price_book();

create or replace function public.tg_primary_item_from_price_book()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare o public.primary_orders%rowtype; b record; v_problem text;
begin
  if not public.price_book_only_mode() then return new; end if;
  select * into o from public.primary_orders where id = new.order_id;
  if coalesce(o.is_backorder, false) or o.parent_order_id is not null then return new; end if;
  if coalesce(new.unit_price, 0) = 0 and coalesce(new.line_total, 0) = 0
     and coalesce(new.product_name, '') ilike '%(FREE)%' then return new; end if;

  select * into b from public.winning_price_book_for_distributor(o.distributor_id, o.order_date::date);
  if b.id is null then
    raise exception 'No price book is set up for this distributor, so the order cannot be placed. Ask your admin to assign one in Price Books.'
      using errcode = 'check_violation';
  end if;
  v_problem := public.price_book_line_problem(b.id, b.name, new.product_id, new.variant_id, new.product_name,
    new.quantity, new.unit_price, new.uom_id, new.uom_code, new.unit, coalesce(o.order_date::date, current_date), true);
  if v_problem is not null then
    raise exception '%', v_problem using errcode = 'check_violation';
  end if;
  new.price_book_id := b.id;
  new.price_book_version := b.version;
  new.price_matched_on := b.matched_on;
  return new;
end $$;

drop trigger if exists trg_primary_item_from_price_book on public.primary_order_items;
create trigger trg_primary_item_from_price_book before insert on public.primary_order_items
  for each row execute function public.tg_primary_item_from_price_book();

-- --------------------------------------------------------------- 6. versions

-- The conflict check must not stop a version count going up.
do $mig$
declare d text; n text;
begin
  d := pg_get_functiondef('public.guard_price_book_conflict()'::regprocedure);
  if position('only the version moved' in d) = 0 then
    n := replace(d, E'  IF NOT COALESCE(NEW.is_active, true) THEN',
      E'  -- only the version moved: nothing to check\n  IF TG_OP = ''UPDATE'' AND NEW.version IS DISTINCT FROM OLD.version\n     AND (to_jsonb(NEW) - ''version'' - ''updated_at'') = (to_jsonb(OLD) - ''version'' - ''updated_at'') THEN\n    RETURN NEW;\n  END IF;\n  IF NOT COALESCE(NEW.is_active, true) THEN');
    if n = d then raise exception 'price book migration: guard_price_book_conflict has an unexpected body'; end if;
    execute n;
  end if;
end $mig$;

create or replace function public.tg_price_book_version()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  update public.price_books set version = version + 1
   where id in (select distinct c.price_book_id from changed c);
  return null;
end $$;
drop trigger if exists trg_price_book_version_ins on public.price_book_entries;
create trigger trg_price_book_version_ins after insert on public.price_book_entries
  referencing new table as changed for each statement execute function public.tg_price_book_version();
drop trigger if exists trg_price_book_version_upd on public.price_book_entries;
create trigger trg_price_book_version_upd after update on public.price_book_entries
  referencing new table as changed for each statement execute function public.tg_price_book_version();
drop trigger if exists trg_price_book_version_del on public.price_book_entries;
create trigger trg_price_book_version_del after delete on public.price_book_entries
  referencing old table as changed for each statement execute function public.tg_price_book_version();

-- Filling a book must not send one Zoho update per product: a book whose own
-- Zoho switch is off is now left alone. Only where those triggers exist.
do $mig$
declare f record; d text; n text;
begin
  for f in select p.oid, p.proname::text as fname from pg_proc p where p.pronamespace = 'public'::regnamespace
            and p.proname in ('trg_zoho_auto_sync_pricebook', 'trg_zoho_auto_sync_pricebook_entry') loop
    d := pg_get_functiondef(f.oid);
    continue when position('zoho_sync_enabled' in d) > 0;
    n := replace(d, E'  BEGIN\n    PERFORM net.http_post(',
      case when f.fname = 'trg_zoho_auto_sync_pricebook'
        then E'  IF NOT NEW.zoho_sync_enabled THEN RETURN NEW; END IF;\n'
        else E'  IF EXISTS (SELECT 1 FROM public.price_books b WHERE b.id = v_price_book_id AND NOT b.zoho_sync_enabled) THEN\n    RETURN COALESCE(NEW, OLD);\n  END IF;\n' end
      || E'  BEGIN\n    PERFORM net.http_post(');
    if n = d then raise exception 'price book migration: % has an unexpected body', f.fname; end if;
    execute n;
  end loop;
end $mig$;

-- ----------------------------------------- 7. filling a book from the products

-- What is still missing before a product can be sold. Empty = complete.
create or replace function public.product_missing_details(p public.products)
returns text[] language sql stable set search_path to 'public' as $$
  select array_remove(array[
    case when coalesce(btrim(p.name), '') = '' then 'name' end,
    case when coalesce(btrim(p.sku), '') = '' then 'SKU' end,
    case when p.category_id is null then 'category' end,
    case when coalesce(btrim(p.base_unit), btrim(p.unit), '') = '' then 'unit' end,
    case when p.gst_percentage is null and p.tax_master_id is null then 'GST' end,
    case when coalesce(p.rate, 0) <= 0 then 'price' end], null);
$$;

-- Adds products that are not in the book yet. Never touches a price already there.
create or replace function public.add_products_to_price_book(
  p_book_id uuid, p_product_ids uuid[], p_adjust_percent numeric, p_skip_removed boolean)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare v_added integer;
begin
  insert into public.price_book_entries
    (price_book_id, product_id, variant_id, list_price, discount_percent, final_price, min_quantity, mrp)
  select p_book_id, x.product_id, x.variant_id, x.price, 0, x.price, 1,
         case when x.mrp >= x.price then x.mrp end
  from (
    select p.id as product_id, null::uuid as variant_id, p.mrp,
           round(p.rate * (1 + coalesce(p_adjust_percent, 0) / 100), 4) as price
      from public.products p
     where coalesce(p.is_active, true) and cardinality(public.product_missing_details(p)) = 0
       and (p_product_ids is null or p.id = any (p_product_ids))
    union all
    select p.id, v.id, coalesce(nullif(v.mrp, 0), p.mrp),
           round(coalesce(nullif(v.price, 0), p.rate) * (1 + coalesce(p_adjust_percent, 0) / 100), 4)
      from public.product_variants v join public.products p on p.id = v.product_id
     where coalesce(p.is_active, true) and coalesce(v.is_active, true)
       and cardinality(public.product_missing_details(p)) = 0
       and (p_product_ids is null or p.id = any (p_product_ids))
  ) x
  where x.price > 0
    and not exists (select 1 from public.price_book_entries e
                     where e.price_book_id = p_book_id and e.product_id = x.product_id
                       and e.variant_id is not distinct from x.variant_id)
    -- A product someone took out of the book stays out.
    and not (p_skip_removed and exists (select 1 from public.price_book_entry_audit a
                     where a.price_book_id = p_book_id and a.product_id = x.product_id
                       and a.variant_id is not distinct from x.variant_id and a.action = 'removed'));
  get diagnostics v_added = row_count;
  return v_added;
end $$;

create or replace function public.ensure_standard_price_book()
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare v_id uuid;
begin
  select id into v_id from public.price_books where is_auto_standard limit 1;
  if v_id is not null then return v_id; end if;
  insert into public.price_books
    (name, description, price_book_type, target_type, currency, is_standard, is_active,
     is_auto_standard, apply_to_all_territories, created_by, zoho_sync_enabled)
  values ('Standard Price Book',
     'Filled from the product master. Products are added when their details are complete. Edit prices or remove products here.',
     'standard', 'both', coalesce((select base_currency from public.companies limit 1), 'INR'),
     -- No start date: it also covers back-dated orders and orders taken offline before today.
     true, true, true, true, auth.uid(), false)
  on conflict do nothing
  returning id into v_id;
  if v_id is null then select id into v_id from public.price_books where is_auto_standard limit 1; end if;
  return v_id;
end $$;

create or replace function public.tg_product_to_standard_book()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_product uuid;
begin
  if not coalesce((select is_enabled from public.feature_flags
                    where feature_key = 'auto_standard_price_book'), false) then return null; end if;
  if tg_table_name = 'products' then
    if not coalesce(new.is_active, true) or cardinality(public.product_missing_details(new)) > 0 then return null; end if;
    -- Only when it becomes complete. After that the book owns the price.
    if tg_op = 'UPDATE' and coalesce(old.is_active, true)
       and cardinality(public.product_missing_details(old)) = 0 then return null; end if;
    v_product := new.id;
  else
    v_product := new.product_id;
  end if;
  -- Never let this stop a product being saved. Anything missed shows in the
  -- price book readiness check.
  begin
    perform public.add_products_to_price_book(public.ensure_standard_price_book(), array[v_product], 0, true);
  exception when others then
    raise warning 'could not add product % to the standard price book: %', v_product, sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists trg_product_to_standard_book on public.products;
create trigger trg_product_to_standard_book
  after insert or update of is_active, name, sku, category_id, base_unit, unit, gst_percentage, tax_master_id, rate
  on public.products for each row execute function public.tg_product_to_standard_book();
drop trigger if exists trg_variant_to_standard_book on public.product_variants;
create trigger trg_variant_to_standard_book after insert on public.product_variants
  for each row execute function public.tg_product_to_standard_book();

-- The manual option on the price book pages.
create or replace function public.fill_price_book_from_products(
  p_price_book_id uuid, p_adjust_percent numeric default 0)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_added integer; v_incomplete integer;
begin
  if not (public.has_role(auth.uid(), 'admin'::app_role)
          or public.user_has_permission(auth.uid(), 'admin_price_book_create', 'can_create')
          or public.user_has_permission(auth.uid(), 'admin_price_book_edit', 'can_edit')) then
    raise exception 'You do not have permission to change price books.';
  end if;
  if coalesce(p_adjust_percent, 0) not between -90 and 200 then
    raise exception 'The percentage must be between -90 and 200.';
  end if;
  if not exists (select 1 from public.price_books where id = p_price_book_id) then
    raise exception 'That price book no longer exists.';
  end if;
  v_added := public.add_products_to_price_book(p_price_book_id, null, p_adjust_percent, false);
  select count(*) into v_incomplete from public.products p
   where coalesce(p.is_active, true) and cardinality(public.product_missing_details(p)) > 0;
  return jsonb_build_object('added', v_added, 'incomplete', v_incomplete);
end $$;

-- The products already in the master go in now, with the same rules.
do $mig$
begin
  if (select is_enabled from public.feature_flags where feature_key = 'auto_standard_price_book')
     and exists (select 1 from public.products p
                  where coalesce(p.is_active, true) and cardinality(public.product_missing_details(p)) = 0) then
    perform public.add_products_to_price_book(public.ensure_standard_price_book(), null, 0, true);
  end if;
end $mig$;

-- --------------------------------------- 8. check before switching on the rule

create or replace function public.price_book_readiness()
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare v jsonb;
begin
  if not (public.has_role(auth.uid(), 'admin'::app_role)
          or public.user_has_permission(auth.uid(), 'admin_price_book', 'can_read')) then
    raise exception 'You do not have permission to view price books.';
  end if;
  with shop as (
    select r.id, r.name, r.territory_id, w.id as book_id, w.name as book, w.matched_on
      from public.retailers r
      left join lateral public.winning_price_book_for_retailer(r.id, coalesce(r.owner_id, r.user_id)) w on true
  ), dist as (
    select d.id, d.name, w.id as book_id, w.name as book, w.matched_on
      from public.distributors d
      left join lateral public.winning_price_book_for_distributor(d.id) w on true
  ), cnt as (
    select e.price_book_id, count(distinct e.product_id) filter (
             where coalesce(e.is_active, true) and coalesce(p.is_active, true)
               and coalesce(e.final_price, e.list_price) > 0) as orderable,
           count(distinct e.product_id) filter (where not coalesce(p.is_active, true)) as inactive
      from public.price_book_entries e join public.products p on p.id = e.product_id group by 1
  ), diff as (
    select distinct pb.name as book, coalesce(v.variant_name, p.name) as product,
           coalesce(nullif(v.price, 0), p.rate) as master_price, e.final_price as book_price
      from public.price_book_entries e
      join public.price_books pb on pb.id = e.price_book_id
      join public.products p on p.id = e.product_id and coalesce(p.is_active, true)
      left join public.product_variants v on v.id = e.variant_id
     where e.uom_id is null and coalesce(e.min_quantity, 1) = 1 and coalesce(e.is_active, true)
       and e.price_book_id in (select book_id from shop union select book_id from dist)
       and abs(e.final_price - coalesce(nullif(v.price, 0), p.rate, 0)) > 0.01
  )
  select jsonb_build_object(
    'strict', public.price_book_only_mode(),
    'standard_book', (select jsonb_build_object('id', pb.id, 'name', pb.name, 'active', pb.is_active,
        'products', coalesce(c.orderable, 0)) from public.price_books pb left join cnt c on c.price_book_id = pb.id
        where pb.is_auto_standard),
    'active_products', (select count(*) from public.products where coalesce(is_active, true)),
    'incomplete', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'sku', p.sku,
        'missing', to_jsonb(public.product_missing_details(p))) order by p.name), '[]'::jsonb)
        from public.products p where coalesce(p.is_active, true) and cardinality(public.product_missing_details(p)) > 0),
    'not_in_any_book', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'sku', p.sku) order by p.name), '[]'::jsonb)
        from public.products p where coalesce(p.is_active, true) and cardinality(public.product_missing_details(p)) = 0
         and not exists (select 1 from public.price_book_entries e join public.price_books b on b.id = e.price_book_id
                          where e.product_id = p.id and coalesce(e.is_active, true) and coalesce(b.is_active, true))),
    'shops_total', (select count(*) from shop),
    'shops_without_territory', (select count(*) from shop where territory_id is null),
    'shops_by_book', (select coalesce(jsonb_agg(to_jsonb(g) order by g.customers desc), '[]'::jsonb) from (
        select s.book_id, s.book, s.matched_on, count(*) as customers, coalesce(max(c.orderable), 0) as products
          from shop s left join cnt c on c.price_book_id = s.book_id group by 1, 2, 3) g),
    'distributors', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'book', d.book,
        'matched_on', d.matched_on, 'products', coalesce(c.orderable, 0), 'inactive', coalesce(c.inactive, 0))
        order by coalesce(c.orderable, 0), d.name), '[]'::jsonb)
        from dist d left join cnt c on c.price_book_id = d.book_id),
    'price_differences', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
        from (select * from diff order by book, product limit 200) x),
    'price_difference_count', (select count(*) from diff)
  ) into v;
  return v;
end $$;

-- ---------------------------------------------------------------- 9. access

revoke all on function public.add_products_to_price_book(uuid, uuid[], numeric, boolean) from public, anon, authenticated;
revoke all on function public.ensure_standard_price_book() from public, anon, authenticated;
revoke all on function public.price_book_line_problem(uuid, text, uuid, uuid, text, numeric, numeric, uuid, text, text, date, boolean) from public, anon, authenticated;
revoke all on function public.winning_price_book_for_retailer(uuid, uuid, date, text) from public, anon;
revoke all on function public.winning_price_book_for_distributor(uuid, date) from public, anon;
revoke all on function public.orderable_price_book_rows(uuid, text, text, integer) from public, anon;
revoke all on function public.strict_book_price(jsonb, uuid, uuid, numeric, text) from public, anon;
revoke all on function public.fill_price_book_from_products(uuid, numeric) from public, anon;
revoke all on function public.price_book_readiness() from public, anon;
grant execute on function public.winning_price_book_for_retailer(uuid, uuid, date, text) to authenticated, service_role;
grant execute on function public.winning_price_book_for_distributor(uuid, date) to authenticated, service_role;
grant execute on function public.orderable_price_book_rows(uuid, text, text, integer) to authenticated, service_role;
grant execute on function public.strict_book_price(jsonb, uuid, uuid, numeric, text) to authenticated, service_role;
grant execute on function public.fill_price_book_from_products(uuid, numeric) to authenticated, service_role;
grant execute on function public.price_book_readiness() to authenticated, service_role;
-- The shop portal reads prices without a staff login, as it already does.
grant execute on function public.price_book_only_mode() to anon, authenticated, service_role;
grant execute on function public.get_order_catalogue(uuid, uuid, uuid) to anon, authenticated, service_role;
