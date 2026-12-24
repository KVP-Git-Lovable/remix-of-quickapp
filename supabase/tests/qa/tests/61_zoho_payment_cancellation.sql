-- =====================================================================
-- Zoho Payments (Sandbox): cancelled, failed and expired payments and late
-- or repeated notifications, as the database sees them.
--
-- A cancelled payment is not counted; while its payment window can still be
-- paid it holds its amount; a success that arrives late is counted when it
-- fits and stored as "not counted, must be refunded" when it does not; a
-- notification is stored once. The order itself is never changed.
-- The functions' side of the same scenarios, with a stand-in Zoho, is in
-- supabase/functions/_shared/zoho-payments/cancellation.test.ts.
-- Runs in a transaction that is rolled back. Throwaway database only.
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  rep uuid := gen_random_uuid();
  retailer uuid; o uuid := gen_random_uuid(); o2 uuid := gen_random_uuid();
  a uuid; b uuid; c uuid; x uuid;
  st text; reason text; n int; before_orders jsonb; failures text[] := '{}';
BEGIN
  INSERT INTO auth.users (id, email) VALUES (rep, 'zoho-cancel@example.invalid');
  INSERT INTO public.profiles (id, username, full_name) VALUES (rep, 'qa-zoho-cancel', 'QA Zoho Cancel');
  INSERT INTO public.retailers (user_id, beat_id, name, address) VALUES (rep, 'qa-beat', 'QA Zoho Cancel Retailer', 'Test street') RETURNING id INTO retailer;
  INSERT INTO public.orders (id, idempotency_key, user_id, retailer_id, retailer_name, subtotal, total_amount, status, order_source)
    VALUES (o, 'qa-zoho-c1', rep, retailer, 'QA Zoho Cancel Retailer', 3000, 3000, 'confirmed', 'portal_order'),
           (o2, 'qa-zoho-c2', rep, retailer, 'QA Zoho Cancel Retailer', 500, 500, 'confirmed', 'portal_order');
  SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) INTO before_orders FROM public.orders t WHERE id IN (o, o2);

  CREATE FUNCTION pg_temp.open_attempt(p_retailer uuid, p_order uuid, p_amount numeric) RETURNS uuid
  LANGUAGE plpgsql AS $f$
  DECLARE v uuid;
  BEGIN
    INSERT INTO public.zoho_payment_attempts (retailer_id, order_id, reference_number, status, amount, cart_hash, totals,
        payments_session_id, session_expires_at)
      VALUES (p_retailer, p_order, 'QAT-' || replace(gen_random_uuid()::text, '-', ''), 'pending', p_amount,
        'order:' || p_order, jsonb_build_object('total', p_amount),
        'sess-' || gen_random_uuid(), now() + interval '15 minutes')
      RETURNING id INTO v;
    RETURN v;
  EXCEPTION WHEN raise_exception OR unique_violation THEN
    IF SQLERRM LIKE '%ZOHO_BALANCE_EXCEEDED%' OR SQLSTATE = '23505' THEN RETURN NULL; END IF;
    RAISE;
  END $f$;
  -- Zoho's success as the functions store it: never over a success.
  CREATE FUNCTION pg_temp.confirm(p_id uuid) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    UPDATE public.zoho_payment_attempts SET status = 'succeeded', failure_reason = NULL, payment_id = 'pay-' || p_id, verified_at = now()
      WHERE id = p_id AND status <> 'succeeded';
    SELECT status INTO v FROM public.zoho_payment_attempts WHERE id = p_id;
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.paid(p_order uuid) RETURNS numeric LANGUAGE sql AS
    $f$ SELECT coalesce(sum(amount), 0) FROM public.zoho_payment_attempts WHERE order_id = p_order AND status = 'succeeded' $f$;

  -- 1. A payment of 2,000 is cancelled (window closed): nothing is counted.
  a := pg_temp.open_attempt(retailer, o, 2000);
  UPDATE public.zoho_payment_attempts SET status = 'cancelled', failure_reason = 'The payment window was closed.' WHERE id = a;
  IF pg_temp.paid(o) <> 0 THEN failures := array_append(failures, 'a cancelled payment was counted'); END IF;

  -- 2. While its window can still be paid it holds its amount: a second
  -- 2,000 is refused, the 1,000 beside it is accepted.
  IF pg_temp.open_attempt(retailer, o, 2000) IS NOT NULL THEN failures := array_append(failures, 'a second 2,000 was opened beside a cancelled one whose window is still open'); END IF;
  b := pg_temp.open_attempt(retailer, o, 1000);
  IF b IS NULL THEN failures := array_append(failures, 'the 1,000 beside the cancelled 2,000 was refused'); END IF;

  -- 3. The cancelled payment cannot be reopened beside the open one (one
  -- open payment per order): why a failed try must never reopen it.
  BEGIN
    UPDATE public.zoho_payment_attempts SET status = 'pending' WHERE id = a;
    failures := array_append(failures, 'a cancelled payment was reopened beside an open one');
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- 4. The success for the cancelled payment arrives late (paid in another
  -- tab): it is counted, once, and the open 1,000 can still be paid.
  IF pg_temp.confirm(a) <> 'succeeded' OR pg_temp.confirm(a) <> 'succeeded' OR pg_temp.paid(o) <> 2000 THEN
    failures := array_append(failures, format('a late success after a cancellation was not counted once (paid %s)', pg_temp.paid(o)));
  END IF;
  IF pg_temp.confirm(b) <> 'succeeded' OR pg_temp.paid(o) <> 3000 THEN failures := array_append(failures, 'the 1,000 beside it was not counted'); END IF;

  -- 5. A cancellation or failure that arrives after the success changes
  -- nothing, written the way the functions write it.
  UPDATE public.zoho_payment_attempts SET status = 'cancelled' WHERE id = a AND status <> 'succeeded';
  UPDATE public.zoho_payment_attempts SET status = 'failed' WHERE id = a AND status <> 'succeeded';
  IF (SELECT status FROM public.zoho_payment_attempts WHERE id = a) <> 'succeeded' THEN failures := array_append(failures, 'a confirmed payment was marked cancelled'); END IF;

  -- 6. Order of 500: cancelled, failed and expired attempts whose windows
  -- are over free the whole balance, and a retry is accepted.
  FOREACH st IN ARRAY ARRAY['cancelled', 'failed', 'expired'] LOOP
    x := pg_temp.open_attempt(retailer, o2, 500);
    IF x IS NULL THEN failures := array_append(failures, format('a retry was refused after a %s attempt', st)); CONTINUE; END IF;
    UPDATE public.zoho_payment_attempts SET status = st, session_expires_at = now() - interval '1 hour' WHERE id = x;
    IF st = 'cancelled' THEN c := x; END IF;
  END LOOP;
  IF pg_temp.paid(o2) <> 0 THEN failures := array_append(failures, 'an unsuccessful attempt reduced the balance'); END IF;
  x := pg_temp.open_attempt(retailer, o2, 500);
  IF x IS NULL OR pg_temp.confirm(x) <> 'succeeded' OR pg_temp.paid(o2) <> 500 THEN failures := array_append(failures, 'the retry after three unsuccessful attempts was not counted'); END IF;

  -- 7. The success for the long-cancelled attempt arrives after the order
  -- was paid by the retry: stored with Zoho's payment number, never counted,
  -- marked as to be refunded. Delivered again, it changes nothing.
  FOR i IN 1..2 LOOP
    UPDATE public.zoho_payment_attempts SET status = 'succeeded', failure_reason = NULL, payment_id = 'late-pay'
      WHERE id = c AND status <> 'succeeded' RETURNING status, failure_reason INTO st, reason;
    IF st <> 'failed' OR reason NOT LIKE '%must be refunded%' OR pg_temp.paid(o2) <> 500 THEN
      failures := array_append(failures, format('a late success above the balance was counted (status %s, paid %s)', st, pg_temp.paid(o2)));
    END IF;
  END LOOP;
  IF (SELECT payment_id FROM public.zoho_payment_attempts WHERE id = c) <> 'late-pay' THEN failures := array_append(failures, 'Zoho''s payment number of the uncounted payment was not kept'); END IF;

  -- 8. The same notification stored twice is refused; a refund notification
  -- is only a stored event (there is no refund table or column).
  INSERT INTO public.zoho_payment_events (event_id, event_type, attempt_id, outcome, payload) VALUES ('qa-evt-1', 'payment.failed', a, 'applied', '{}');
  BEGIN
    INSERT INTO public.zoho_payment_events (event_id, event_type, attempt_id, outcome, payload) VALUES ('qa-evt-1', 'payment.failed', a, 'applied', '{}');
    failures := array_append(failures, 'the same notification was stored twice');
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  SELECT count(*) INTO n FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name LIKE 'zoho_payment%' AND column_name ILIKE '%refund%';
  IF n <> 0 OR to_regclass('public.zoho_payment_refunds') IS NOT NULL THEN
    failures := array_append(failures, 'refund records exist now: this test and the refund tests need to be written for them');
  END IF;

  -- 9. Nothing in the orders changed.
  IF (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM public.orders t WHERE id IN (o, o2)) IS DISTINCT FROM before_orders THEN
    failures := array_append(failures, 'an order was changed by its test payments');
  END IF;

  IF array_length(failures, 1) > 0 THEN
    RAISE EXCEPTION E'Zoho payment cancellation: % failure(s)\n - %', array_length(failures, 1), array_to_string(failures, E'\n - ');
  END IF;
  RAISE NOTICE 'cancelled, failed and expired payments not counted; held while the window is open; late success counted once or stored as to be refunded; notifications stored once; orders unchanged';
END $$;

ROLLBACK;
