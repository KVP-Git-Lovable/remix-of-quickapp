-- UNDO of close-bill-lists.sql: anyone can run the three bill lists again, as before.
begin;
grant execute on function public.get_invoice_filenames_q1_2026(), public.get_invoice_filenames_apr_2026(), public.get_invoice_filenames_may_2026() to public, anon;
commit;
