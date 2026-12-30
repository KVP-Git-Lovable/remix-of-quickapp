-- UNDO STEP 3c: puts back the rules and the public/private setting there were before. No files are touched.
begin;
set local lock_timeout = '5s';
drop policy "visits: own files, or admin in same company, can read" on storage.objects;
drop policy "visits: own files can be changed" on storage.objects;
drop policy "visits: own files, or admin in same company, can delete" on storage.objects;
drop policy "competition-photos: admin in same company can read" on storage.objects;
create policy "Anyone can read from visits bucket" on storage.objects for select to public
  using ((bucket_id = 'visits'::text));
create policy "Authenticated users can update visits files" on storage.objects for update to authenticated
  using ((bucket_id = 'visits'::text));
create policy "Authenticated users can delete visits files" on storage.objects for delete to authenticated
  using ((bucket_id = 'visits'::text));
create policy "Public can view competition photos" on storage.objects for select to public
  using ((bucket_id = 'competition-photos'::text));
create policy "Allow public read access to competition photos" on storage.objects for select to public
  using ((bucket_id = 'competition-photos'::text));
create policy "Admins can view all competition photos" on storage.objects for select to public
  using (((bucket_id = 'competition-photos'::text) AND (EXISTS ( SELECT 1
   FROM public.user_roles
  WHERE ((user_roles.user_id = auth.uid()) AND (user_roles.role = 'admin'::public.app_role))))));
-- Put back the setting that step 3c wrote down.
update storage.buckets b set public = v.value::boolean
from jsonb_each_text(replace(obj_description('public.is_in_my_company(text)'::regprocedure, 'pg_proc'), 'before step 3c: ', '')::jsonb) v
where b.id = v.key;
drop function public.is_in_my_company(text);
commit;
