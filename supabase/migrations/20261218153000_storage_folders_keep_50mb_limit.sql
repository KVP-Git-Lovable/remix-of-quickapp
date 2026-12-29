-- Storage folders without an upload limit of their own keep the 50 MB they had.
--
-- A folder (bucket) without a limit takes the project's limit. That limit was
-- 50 MB until 18 December 2026, when it was raised to 300 MB so that the
-- installer of the Tally connector (116 MB) fits in the folder
-- `tally-connector` (20261218120000_tally_connector_download.sql). The 27
-- folders without a limit went up with it.
--
-- This gives every folder that has no limit of its own 50 MB, which is what
-- applied to it until that day. Folders with a limit of their own keep it
-- (`tally-connector` 300 MB, `visits` 50 MB, `order-payment-proofs` 5 MB,
-- `google-ads-creatives` 3 MB, `gamification-icons` 256 KB). No file is
-- touched: a limit is checked only when a file is uploaded, and the largest
-- file in these folders was 9.5 MB.
--
-- Safe to run twice. A folder created later has no limit unless it is given
-- one, so give every new folder its own.

UPDATE storage.buckets
SET file_size_limit = 52428800
WHERE file_size_limit IS NULL;
