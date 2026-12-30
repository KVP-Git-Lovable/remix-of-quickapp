-- CLOSE THE THREE BILL LISTS TO PEOPLE WITHOUT A LOGIN.
-- PREPROD VERSION. Tested on the practice copy only. Undo: UNDO.sql
-- These three functions list the file names of saved bills. Today anyone on the internet can run them.
-- Afterwards only logged-in people and our own server can. The app itself does not use them.
begin;
set local lock_timeout = '5s';
revoke execute on function public.get_invoice_filenames_q1_2026(), public.get_invoice_filenames_apr_2026(), public.get_invoice_filenames_may_2026() from public, anon;
commit;

-- CHECK: "visitor" must be false, the other two true.
select proname, has_function_privilege('anon', oid, 'execute') as visitor, has_function_privilege('authenticated', oid, 'execute') as logged_in,
       has_function_privilege('service_role', oid, 'execute') as server
from pg_proc where pronamespace = 'public'::regnamespace and proname like 'get\_invoice\_filenames\_%' order by 1;
