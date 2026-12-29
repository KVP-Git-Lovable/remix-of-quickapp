-- =====================================================================
-- Zoho Payments (Sandbox): refunds, as the database sees them.
--
-- The refunds of one payment can never be more than the payment; only one
-- refund per payment waits for Zoho; the same request is stored once; a
-- confirmed refund is final and the history is never deleted or changed in
-- amount; a refunded amount no longer counts as paid, so the order can be
-- paid for it again; payment attempts and orders are never changed.
-- The functions' side of the same scenarios, with a stand-in Zoho, is in
-- supabase/functions/_shared/zoho-payments/refunds.test.ts.
-- Runs in a transaction that is rolled back. Throwaway database only.
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  rep uuid := gen_random_uuid();
  retailer uuid; o uuid := gen_random_uuid();
  a uuid; b uuid; c uuid; r1 uuid; r2 uuid; r3 uuid; x uuid;
  st text; n int; before_orders jsonb; before_attempts jsonb; failures text[] := '{}';
BEGIN
  INSERT INTO auth.users (id, email) VALUES (rep, 'zoho-refund@example.invalid');
  INSERT INTO public.profiles (id, username, full_name) VALUES (rep, 'qa-zoho-refund', 'QA Zoho Refund');
  INSERT INTO public.retailers (user_id, beat_id, name, address) VALUES (rep, 'qa-beat', 'QA Zoho Refund Retailer', 'Test street') RETURNING id INTO retailer;
  INSERT INTO public.orders (id, idempotency_key, user_id, retailer_id, retailer_name, subtotal, total_amount, status, order_source)
    VALUES (o, 'qa-zoho-r1', rep, retailer, 'QA Zoho Refund Retailer', 3000, 3000, 'confirmed', 'portal_order');
  SELECT to_jsonb(t) INTO before_orders FROM public.orders t WHERE id = o;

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
  CREATE FUNCTION pg_temp.confirm(p_id uuid) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    UPDATE public.zoho_payment_attempts SET status = 'succeeded', failure_reason = NULL, payment_id = 'pay-' || p_id,
        verified_at = now(), session_expires_at = now() - interval '1 hour'
      WHERE id = p_id AND status <> 'succeeded';
    SELECT status INTO v FROM public.zoho_payment_attempts WHERE id = p_id;
    RETURN v;
  END $f$;
  -- A refund as the functions store it; null with the database's reason in a notice when it is refused.
  CREATE FUNCTION pg_temp.refund(p_attempt uuid, p_amount numeric, p_status text, p_key text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql AS $f$
  DECLARE v uuid;
  BEGIN
    INSERT INTO public.zoho_payment_refunds (attempt_id, retailer_id, payment_id, reference_number, request_key, status, amount)
      SELECT t.id, t.retailer_id, coalesce(t.payment_id, 'none'), 'QAR-' || replace(gen_random_uuid()::text, '-', ''),
             coalesce(p_key, gen_random_uuid()::text), p_status, p_amount
        FROM public.zoho_payment_attempts t WHERE t.id = p_attempt
      RETURNING id INTO v;
    RETURN v;
  EXCEPTION WHEN raise_exception OR unique_violation THEN
    IF SQLERRM LIKE '%ZOHO_REFUND_%' OR SQLSTATE = '23505' THEN RETURN NULL; END IF;
    RAISE;
  END $f$;
  -- Whether an UPDATE or DELETE of a refund is refused with the given word.
  CREATE FUNCTION pg_temp.refused(p_sql text, p_word text) RETURNS boolean LANGUAGE plpgsql AS $f$
  BEGIN
    EXECUTE p_sql;
    RETURN false;
  EXCEPTION WHEN raise_exception THEN RETURN SQLERRM LIKE '%' || p_word || '%';
  END $f$;
  CREATE FUNCTION pg_temp.refunded(p_attempt uuid) RETURNS numeric LANGUAGE sql AS
    $f$ SELECT coalesce(sum(amount), 0) FROM public.zoho_payment_refunds WHERE attempt_id = p_attempt AND status = 'succeeded' $f$;

  -- A payment of 2,000 on the 3,000 order, confirmed.
  a := pg_temp.open_attempt(retailer, o, 2000);
  IF pg_temp.confirm(a) <> 'succeeded' THEN failures := array_append(failures, 'the 2,000 payment was not confirmed'); END IF;

  -- 1. A payment that is not confirmed cannot be refunded.
  b := pg_temp.open_attempt(retailer, o, 500);
  IF pg_temp.refund(b, 100, 'requested') IS NOT NULL THEN failures := array_append(failures, 'an unconfirmed payment was refunded'); END IF;
  UPDATE public.zoho_payment_attempts SET status = 'cancelled', session_expires_at = now() - interval '1 hour' WHERE id = b;
  IF pg_temp.refund(b, 100, 'succeeded') IS NOT NULL THEN failures := array_append(failures, 'a cancelled payment was refunded'); END IF;

  -- 2. More than the payment is refused, also by one paisa; zero and negative too.
  IF pg_temp.refund(a, 2000.01, 'requested') IS NOT NULL THEN failures := array_append(failures, 'a refund above the payment was stored'); END IF;
  BEGIN
    INSERT INTO public.zoho_payment_refunds (attempt_id, retailer_id, payment_id, reference_number, request_key, amount)
      VALUES (a, retailer, 'pay-' || a, 'QAR-ZERO', 'qa-zero', 0);
    failures := array_append(failures, 'a refund of zero was stored');
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- 3. A partial refund of 500: asked, then confirmed. The same request twice is one refund.
  r1 := pg_temp.refund(a, 500, 'requested', 'qa-key-1');
  IF r1 IS NULL THEN failures := array_append(failures, 'a refund of 500 was refused'); END IF;
  IF pg_temp.refund(a, 500, 'requested', 'qa-key-1') IS NOT NULL THEN failures := array_append(failures, 'the same refund request was stored twice'); END IF;
  -- 4. Only one refund per payment waits for Zoho.
  IF pg_temp.refund(a, 100, 'requested') IS NOT NULL OR pg_temp.refund(a, 100, 'pending') IS NOT NULL THEN
    failures := array_append(failures, 'a second refund was stored while one waits for Zoho');
  END IF;
  -- While it is not confirmed the payment counts in full: 1,000 is left on the order, not more.
  IF pg_temp.open_attempt(retailer, o, 1000.01) IS NOT NULL THEN failures := array_append(failures, 'an unconfirmed refund already freed the order''s balance'); END IF;
  UPDATE public.zoho_payment_refunds SET status = 'pending', zoho_refund_id = 'rf-1' WHERE id = r1;
  UPDATE public.zoho_payment_refunds SET status = 'succeeded', confirmed_at = now() WHERE id = r1 AND status <> 'succeeded';
  UPDATE public.zoho_payment_refunds SET status = 'succeeded', confirmed_at = now() WHERE id = r1 AND status <> 'succeeded';
  IF pg_temp.refunded(a) <> 500 THEN failures := array_append(failures, format('after one refund of 500, %s is counted as refunded', pg_temp.refunded(a))); END IF;

  -- 5. A confirmed refund is final; nothing in the history is changed or deleted.
  IF NOT pg_temp.refused(format('UPDATE public.zoho_payment_refunds SET status = ''failed'' WHERE id = %L', r1), 'ZOHO_REFUND_FINAL') THEN failures := array_append(failures, 'a confirmed refund was taken back'); END IF;
  IF NOT pg_temp.refused(format('UPDATE public.zoho_payment_refunds SET amount = 5 WHERE id = %L', r1), 'ZOHO_REFUND_FIXED') THEN failures := array_append(failures, 'the amount of a refund was changed'); END IF;
  IF NOT pg_temp.refused(format('UPDATE public.zoho_payment_refunds SET zoho_refund_id = ''other'' WHERE id = %L', r1), 'ZOHO_REFUND_FIXED') THEN failures := array_append(failures, 'Zoho''s refund number of a refund was changed'); END IF;
  IF NOT pg_temp.refused(format('DELETE FROM public.zoho_payment_refunds WHERE id = %L', r1), 'ZOHO_REFUND_HISTORY_KEPT') THEN failures := array_append(failures, 'a refund was deleted'); END IF;
  BEGIN
    DELETE FROM public.zoho_payment_attempts WHERE id = a;
    failures := array_append(failures, 'a payment with refunds was deleted');
  EXCEPTION WHEN restrict_violation OR foreign_key_violation THEN NULL;
  END;

  -- 6. A refunded amount no longer counts as paid: 1,500 of the 3,000 order is open again, not more.
  IF pg_temp.open_attempt(retailer, o, 1500.01) IS NOT NULL THEN failures := array_append(failures, 'more than the order''s balance after a refund was opened'); END IF;
  c := pg_temp.open_attempt(retailer, o, 1500);
  IF c IS NULL THEN failures := array_append(failures, 'the refunded 500 did not become payable again');
  ELSE UPDATE public.zoho_payment_attempts SET status = 'expired', session_expires_at = now() - interval '1 hour' WHERE id = c; END IF;

  -- 7. Several partial refunds: 500 + 700 + 800 = the payment; then nothing more.
  r2 := pg_temp.refund(a, 700, 'succeeded');
  IF pg_temp.refund(a, 800.01, 'succeeded') IS NOT NULL THEN failures := array_append(failures, 'refunds above the payment were stored (500 + 700 + 800.01)'); END IF;
  -- A failed and a rejected refund take nothing.
  x := pg_temp.refund(a, 800, 'failed'); x := pg_temp.refund(a, 800, 'rejected');
  r3 := pg_temp.refund(a, 800, 'succeeded');
  IF r2 IS NULL OR r3 IS NULL OR pg_temp.refunded(a) <> 2000 THEN failures := array_append(failures, format('500 + 700 + 800 counted as %s refunded, not 2,000', pg_temp.refunded(a))); END IF;
  IF pg_temp.refund(a, 0.01, 'succeeded') IS NOT NULL OR pg_temp.refund(a, 0.01, 'requested') IS NOT NULL THEN failures := array_append(failures, 'a fully refunded payment was refunded again'); END IF;
  -- A refund that failed cannot come back as a success once the payment is used up.
  IF NOT pg_temp.refused(format('UPDATE public.zoho_payment_refunds SET status = ''succeeded'' WHERE id = %L', x), 'ZOHO_REFUND_EXCEEDS') THEN failures := array_append(failures, 'a late success took the refunds above the payment'); END IF;

  -- 8. A fully refunded payment counts for nothing: the whole 3,000 can be paid again, not more.
  IF pg_temp.open_attempt(retailer, o, 3000.01) IS NOT NULL THEN failures := array_append(failures, 'more than the order was opened after a full refund'); END IF;
  c := pg_temp.open_attempt(retailer, o, 3000);
  IF c IS NULL OR pg_temp.confirm(c) <> 'succeeded' THEN failures := array_append(failures, 'the order could not be paid again after a full refund'); END IF;
  IF pg_temp.open_attempt(retailer, o, 1) IS NOT NULL THEN failures := array_append(failures, 'a payment was opened for an order paid again in full'); END IF;

  -- 9. The same Zoho refund number is stored once (a refund made in Zoho, reported twice).
  INSERT INTO public.zoho_payment_refunds (attempt_id, retailer_id, payment_id, reference_number, request_key, source, status, amount, zoho_refund_id)
    VALUES (c, retailer, 'pay-' || c, 'ZOHO-rf-9', 'zoho:rf-9', 'zoho', 'succeeded', 400, 'rf-9');
  BEGIN
    INSERT INTO public.zoho_payment_refunds (attempt_id, retailer_id, payment_id, reference_number, request_key, source, status, amount, zoho_refund_id)
      VALUES (c, retailer, 'pay-' || c, 'ZOHO-rf-9b', 'zoho:rf-9b', 'zoho', 'succeeded', 400, 'rf-9');
    failures := array_append(failures, 'the same Zoho refund was stored twice');
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- A refund must name the payment's own Zoho payment number.
  IF NOT pg_temp.refused(format('INSERT INTO public.zoho_payment_refunds (attempt_id, retailer_id, payment_id, reference_number, request_key, amount) VALUES (%L, %L, ''another-payment'', ''QAR-W'', ''qa-w'', 1)', c, retailer), 'ZOHO_REFUND_WRONG_PAYMENT') THEN
    failures := array_append(failures, 'a refund naming another Zoho payment was stored');
  END IF;

  -- 10. Refunds never change a payment attempt or the order.
  SELECT count(*) INTO n FROM public.zoho_payment_attempts WHERE id IN (a, c) AND status = 'succeeded';
  IF n <> 2 OR (SELECT amount FROM public.zoho_payment_attempts WHERE id = a) <> 2000 THEN failures := array_append(failures, 'a payment attempt was changed by its refunds'); END IF;
  IF (SELECT to_jsonb(t) FROM public.orders t WHERE id = o) IS DISTINCT FROM before_orders THEN failures := array_append(failures, 'the order was changed by a refund'); END IF;

  -- 11. Signed-in people can only read refunds, and visitors cannot reach them.
  IF has_table_privilege('authenticated', 'public.zoho_payment_refunds', 'INSERT') OR has_table_privilege('authenticated', 'public.zoho_payment_refunds', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.zoho_payment_refunds', 'DELETE') OR has_table_privilege('anon', 'public.zoho_payment_refunds', 'SELECT') THEN
    failures := array_append(failures, 'refunds can be written from the app, or read without signing in');
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.zoho_payment_refunds'::regclass) THEN failures := array_append(failures, 'row level security is off for refunds'); END IF;

  IF array_length(failures, 1) > 0 THEN
    RAISE EXCEPTION E'Zoho payment refunds: % failure(s)\n - %', array_length(failures, 1), array_to_string(failures, E'\n - ');
  END IF;
  RAISE NOTICE 'refunds never above the payment; one waiting refund per payment; a request stored once; confirmed refunds final and history kept; refunded amounts payable again, never more; attempts and orders unchanged';
END $$;

ROLLBACK;
