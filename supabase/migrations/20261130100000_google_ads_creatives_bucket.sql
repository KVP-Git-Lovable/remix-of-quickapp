-- Private picture storage for Google Ads Demand Gen campaigns.
--
-- Adds exactly ONE new storage bucket. It is private (public = false) and this migration adds NO storage policies,
-- so the browser cannot list, read or write it. Only the admin-checked edge function google-ads-campaigns can
-- (it uses the service role). Pictures are limited to 3 MB and to PNG, JPEG and GIF.
-- Nothing existing is changed.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('google-ads-creatives', 'google-ads-creatives', false, 3145728, array['image/png', 'image/jpeg', 'image/gif'])
on conflict (id) do nothing;
