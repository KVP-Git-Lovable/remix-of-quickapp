-- The installer of the Windows connector, downloadable from the Tally Connector page.
--
-- A private storage bucket holds one file per connector version, named
--   QuickApp-Tally-Connector-Setup-<version>.exe
-- The page lists the bucket and offers the highest version
-- (src/lib/tallyConnectorDownload.ts), so a new connector is released by
-- uploading one file. No code changes, and the installer is never kept in the
-- repository: it is larger than GitHub's limit of 100 MB for a file.
--
-- Only system administrators can list or download, as with everything else
-- about Tally. The bucket is private so that the installer is not served to
-- anyone on the internet at the project's cost; the page asks for a link that
-- works for one hour at the moment of the click.
--
-- There is on purpose no rule for uploading, replacing or deleting: nobody can
-- do that through the app. A new version is uploaded by the project's owners
-- (Supabase dashboard, Storage).
--
-- Additive: no existing bucket, rule or record is touched. Safe to run twice.

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('tally-connector', 'tally-connector', false, 314572800)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "System administrators can download the Tally connector" ON storage.objects;
CREATE POLICY "System administrators can download the Tally connector"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'tally-connector' AND public.is_system_admin((SELECT auth.uid())));
