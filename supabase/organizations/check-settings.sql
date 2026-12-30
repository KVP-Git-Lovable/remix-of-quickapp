-- CHECK: THE SETTINGS. Changes nothing. Run before step 1 and after every step, and compare with the table in RESULTS.md.
select 1 as nr, 'organizations' as what, count(*)::text as found from public.companies
union all select 2, 'tables with an organization lock', count(distinct tablename)::text from pg_policies where schemaname = 'public' and permissive = 'RESTRICTIVE' and 'super_admin_viewer' <> all(roles)
union all select 3, 'tables with an organization label', count(*)::text from information_schema.columns c join pg_class k on k.oid = format('public.%I', c.table_name)::regclass and k.relkind = 'r' where c.table_schema = 'public' and c.column_name = 'company_id'
union all select 4, 'people without an organization', count(*)::text from public.profiles p where to_jsonb(p) ->> 'company_id' is null
union all select 5, 'shops without an organization', count(*)::text from public.retailers r where to_jsonb(r) ->> 'company_id' is null
union all select 6, 'orders without an organization', count(*)::text from public.orders r where to_jsonb(r) ->> 'company_id' is null
union all select 7, 'file rules', count(*)::text from pg_policies where schemaname = 'storage'
union all select 8, 'file stores open to everybody', count(*)::text from storage.buckets where public
union all select 9, 'check at the front door of the web API', coalesce((select string_agg(c, ', ') from pg_db_role_setting s, unnest(s.setconfig) c where c like 'pgrst.db_pre_request=%'), 'none')
union all select 10, 'tables with live updates', count(*)::text from pg_publication_tables where pubname = 'supabase_realtime'
union all select 11, 'timer jobs (all / run per organization)', count(*) || ' / ' || count(*) filter (where command like '%for_each_organization%') from cron.job
union all select 12, 'roles that count as administrator', string_agg(name, ', ' order by name) from public.security_profiles where is_system
order by nr;
