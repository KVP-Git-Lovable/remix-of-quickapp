-- CHECK: WHO SEES HOW MUCH. Changes nothing (it works in a temporary list that disappears).
-- Run it before step 1 and keep the answer. Run it again after every step and compare.
-- The numbers must stay the same. Only step 19 changes some of them, on purpose, for field staff and the sales manager.
begin;
set local statement_timeout = '110s';
create temp table seen (person text, list text, number text) on commit drop;
do $$
declare p record; t text; n bigint; v text;
begin
  for p in
    select * from (
      (select 1 o, 'administrator' person, 'authenticated' r, up.user_id::text uid, '{}' h from public.user_profiles up join public.security_profiles s on s.id = up.profile_id where s.name = 'System Administrator' order by up.user_id limit 1)
      union all (select 2, 'sales manager', 'authenticated', up.user_id::text, '{}' from public.user_profiles up join public.security_profiles s on s.id = up.profile_id where s.name = 'Sales Manager' order by up.user_id limit 1)
      union all (select 3, 'field person', 'authenticated', (select o.user_id::text from public.retailers o join public.user_profiles up on up.user_id = o.user_id join public.security_profiles s on s.id = up.profile_id where s.name = 'Field Sales Executive' group by o.user_id order by count(*) desc, o.user_id limit 1), '{}')
      union all (select 4, 'shop in the portal', 'anon', null, json_build_object('x-portal-shop', id, 'x-portal-phone', right(regexp_replace(phone, '\D', '', 'g'), 10))::text from public.retailers where portal_enabled and phone is not null order by id limit 1)
      union all (select 5, 'visitor, not logged in', 'anon', null, '{}')) x order by o
  loop
    foreach t in array array['retailers','products','orders','invoices','visits','beats','distributors','employees','attendance','price_books','product_schemes']
    loop
      perform set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub', p.uid, 'role', p.r, 'aal', 'aal1'))::text, true);
      perform set_config('request.headers', p.h, true);
      begin
        perform set_config('role', p.r, true);
        execute format('select count(*) from (select 1 from public.%I) x', t) into n; v := n::text;
      exception when insufficient_privilege then v := 'closed'; when undefined_table or undefined_column then v := 'no such list';
      end;
      perform set_config('role', 'none', true);
      insert into seen values (p.person, t, v);
    end loop;
  end loop;
end $$;
select person, string_agg(list || ' ' || number, ', ' order by list) as sees from seen group by person order by person;
commit;
