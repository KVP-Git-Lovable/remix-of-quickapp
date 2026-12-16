-- =====================================================================
-- New notifications reach an open QuickApp at once.
--
-- The bell (src/hooks/useNotifications.ts) and the pop-up about the Tally
-- connection (src/components/notifications/TallyConnectionPopup.tsx) listen for
-- new rows in notifications, but the table was never part of the realtime
-- publication, so nothing arrived until the page was opened again.
--
-- Additive: no row, column, policy or function is changed. Realtime applies the
-- existing read policies of the table, so nobody receives a notification that
-- they could not already read.
--
-- The whole table is published on purpose. A row filter on a column outside the
-- primary key would make every UPDATE of notifications fail.
-- =====================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime' AND NOT puballtables)
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'notifications') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
  END IF;
END;
$$;
