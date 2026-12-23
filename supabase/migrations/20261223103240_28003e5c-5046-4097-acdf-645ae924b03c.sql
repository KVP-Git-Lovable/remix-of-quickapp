-- Only the three new Zoho Payments tables are touched. Signed-in people keep
-- exactly what the first migration meant them to have; privileges the tables
-- inherited from the database's defaults are taken away. Safe to run twice.
REVOKE ALL ON public.zoho_payment_attempts, public.zoho_payment_events, public.zoho_payment_test_retailers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.zoho_payment_attempts, public.zoho_payment_events TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.zoho_payment_test_retailers TO authenticated;