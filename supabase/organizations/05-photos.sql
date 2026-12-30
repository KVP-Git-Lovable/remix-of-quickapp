-- STEP 3c: MAKE COMPETITOR PHOTOS AND VOICE NOTES PRIVATE.
-- PREPROD VERSION. Tested on the practice copy only.
-- Needs step 1 (company labels on people).
-- The app saves these files in the storage folder "visits". An older folder, "competition-photos",
-- is no longer used by the app but is also open, so both are closed here.
--
-- BEFORE RUNNING, read-only: files with no known uploader would be hidden from everyone in the app.
--   select bucket_id, count(*) from storage.objects o
--   where bucket_id = 'visits' and not exists (select 1 from public.profiles p where p.id::text = o.owner_id)
--      or bucket_id = 'competition-photos' and not exists (select 1 from public.profiles p where p.id::text = (storage.foldername(o.name))[1])
--   group by 1;
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.current_company_id()') is null then
    raise exception 'Step 1 is not in place. Nothing was changed.';
  end if;
end $$;

-- Is this person in the same company as whoever is logged in?
create function public.is_in_my_company(person text)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.profiles p
                     where p.id::text = person and p.company_id = public.current_company_id()) $$;
revoke all on function public.is_in_my_company(text) from public, anon;
grant execute on function public.is_in_my_company(text) to authenticated, service_role;

-- Remember today's public/private setting, so the undo can put it back.
do $$
begin
  execute format('comment on function public.is_in_my_company(text) is %L',
    (select 'before step 3c: ' || coalesce(jsonb_object_agg(id, public), '{}')::text
     from storage.buckets where id in ('visits', 'competition-photos')));
end $$;

-- 1. Turn off the open web links. While a folder is "public", its links work for anyone, whatever the rules say.
update storage.buckets set public = false where id in ('visits', 'competition-photos');

-- 2. Replace "anyone can read", and "anyone logged in can change or delete any file".
drop policy "Anyone can read from visits bucket" on storage.objects;
drop policy "Authenticated users can update visits files" on storage.objects;
drop policy "Authenticated users can delete visits files" on storage.objects;
drop policy "Public can view competition photos" on storage.objects;
drop policy "Allow public read access to competition photos" on storage.objects;
drop policy "Admins can view all competition photos" on storage.objects;

-- 3. Same as for the reports: you see your own files, and admins see everyone's in their own company.
create policy "visits: own files, or admin in same company, can read" on storage.objects
  for select to authenticated
  using (bucket_id = 'visits' and (owner_id = (select auth.uid())::text
         or ((select public.has_role((select auth.uid()), 'admin'::public.app_role)) and public.is_in_my_company(owner_id))));
create policy "visits: own files can be changed" on storage.objects
  for update to authenticated
  using (bucket_id = 'visits' and owner_id = (select auth.uid())::text)
  with check (bucket_id = 'visits' and owner_id = (select auth.uid())::text);
create policy "visits: own files, or admin in same company, can delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'visits' and (owner_id = (select auth.uid())::text
         or ((select public.has_role((select auth.uid()), 'admin'::public.app_role)) and public.is_in_my_company(owner_id))));
create policy "competition-photos: admin in same company can read" on storage.objects
  for select to authenticated
  using (bucket_id = 'competition-photos'
         and (select public.has_role((select auth.uid()), 'admin'::public.app_role))
         and public.is_in_my_company((storage.foldername(name))[1]));
-- Unchanged: anyone logged in can upload to "visits", and people keep their own files in "competition-photos".

commit;

-- CHECK: must be 0 (folders still open).
select count(*) as still_public from storage.buckets where id in ('visits', 'competition-photos') and public;
