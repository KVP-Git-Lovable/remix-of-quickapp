-- =====================================================================
-- Zoho Payments (Sandbox): the payments counted for one order, or for one
-- cart, can never be more than what is owed (trigger
-- zoho_payment_guard_balance on zoho_payment_attempts).
--
-- Order of 3,000: 2,000 accepted, a second 2,000 refused, 1,000 accepted,
-- then nothing more. Failed, cancelled and expired attempts are not counted.
-- A success reported twice is one payment. A late success above the balance
-- is stored as not counted. The order itself is never changed.
-- Runs in a transaction that is rolled back. Throwaway database only.
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  rep uuid := gen_random_uuid();
  retailer uuid; o uuid := gen_random_uuid(); o2 uuid := gen_random_uuid();
  a1 uuid; a2 uuid; a3 uuid; x uuid;
  n numeric; st text; before_order jsonb; failures text[] := '{}';

BEGIN
  INSERT INTO auth.users (id, email) VALUES (rep, 'zoho-balance@example.invalid');
  INSERT INTO public.profiles (id, username, full_name) VALUES (rep, 'qa-zoho-balance', 'QA Zoho Balance');
  INSERT INTO public.retailers (user_id, beat_id, name, address) VALUES (rep, 'qa-beat', 'QA Zoho Retailer', 'Test street') RETURNING id INTO retailer;
  INSERT INTO public.orders (id, idempotency_key, user_id, retailer_id, retailer_name, subtotal, total_amount, status, order_source)
    VALUES (o, 'qa-zoho-1', rep, retailer, 'QA Zoho Retailer', 3000, 3000, 'confirmed', 'portal_order'),
           (o2, 'qa-zoho-2', rep, retailer, 'QA Zoho Retailer', 500, 500, 'confirmed', 'portal_order');
  SELECT to_jsonb(t) INTO before_order FROM public.orders t WHERE id = o;

  CREATE TEMP TABLE opened (id uuid) ON COMMIT DROP;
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
  -- Zoho confirms a payment: sent twice, as a webhook and a check would.
  CREATE FUNCTION pg_temp.confirm(p_id uuid) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    UPDATE public.zoho_payment_attempts SET status = 'succeeded', payment_id = 'pay-' || p_id, verified_at = now()
      WHERE id = p_id AND status <> 'succeeded';
    UPDATE public.zoho_payment_attempts SET status = 'succeeded', payment_id = 'pay-' || p_id, verified_at = now()
      WHERE id = p_id AND status <> 'succeeded';
    SELECT status INTO v FROM public.zoho_payment_attempts WHERE id = p_id;
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.paid(p_order uuid) RETURNS numeric LANGUAGE sql AS
    $f$ SELECT coalesce(sum(amount), 0) FROM public.zoho_payment_attempts WHERE order_id = p_order AND status = 'succeeded' $f$;
  -- An attempt that ended long ago, as a closed payment window is.
  CREATE FUNCTION pg_temp.end_attempt(p_id uuid, p_status text) RETURNS void LANGUAGE sql AS
    $f$ UPDATE public.zoho_payment_attempts SET status = p_status, session_expires_at = now() - interval '1 hour' WHERE id = p_id $f$;

  -- 1. More than the order total is refused outright.
  IF pg_temp.open_attempt(retailer, o, 3000.01) IS NOT NULL THEN failures := array_append(failures, ('a payment above the order total was opened')::text); END IF;

  -- 2. Failed, cancelled and expired attempts are never counted.
  FOREACH st IN ARRAY ARRAY['failed', 'cancelled', 'expired'] LOOP
    x := pg_temp.open_attempt(retailer, o, 3000);
    IF x IS NULL THEN failures := array_append(failures, (format('a full payment was refused after a %s attempt', st))::text); CONTINUE; END IF;
    PERFORM pg_temp.end_attempt(x, st);
  END LOOP;
  IF pg_temp.paid(o) <> 0 THEN failures := array_append(failures, ('an unsuccessful attempt was counted as paid')::text); END IF;

  -- 3. First part payment of 2,000: accepted and confirmed (twice).
  a1 := pg_temp.open_attempt(retailer, o, 2000);
  IF a1 IS NULL THEN failures := array_append(failures, ('the first 2,000 was refused')::text);
  ELSIF pg_temp.confirm(a1) <> 'succeeded' THEN failures := array_append(failures, ('the first 2,000 was not counted')::text); END IF;
  IF pg_temp.paid(o) <> 2000 THEN failures := array_append(failures, (format('after the first payment %s is counted, not 2,000 (a repeat was counted?)', pg_temp.paid(o)))::text); END IF;

  -- 4. A second 2,000 is refused; so is one paisa too many.
  IF pg_temp.open_attempt(retailer, o, 2000) IS NOT NULL THEN failures := array_append(failures, ('a second 2,000 was opened for a 3,000 order')::text); END IF;
  IF pg_temp.open_attempt(retailer, o, 1000.01) IS NOT NULL THEN failures := array_append(failures, ('1,000.01 was opened with 1,000 left')::text); END IF;

  -- 5. Exactly the rest is accepted; while it is open nothing else is.
  a2 := pg_temp.open_attempt(retailer, o, 1000);
  IF a2 IS NULL THEN failures := array_append(failures, ('the remaining 1,000 was refused')::text); END IF;
  IF pg_temp.open_attempt(retailer, o, 1) IS NOT NULL THEN failures := array_append(failures, ('a second payment was opened beside an open one')::text); END IF;
  IF pg_temp.confirm(a2) <> 'succeeded' THEN failures := array_append(failures, ('the remaining 1,000 was not counted')::text); END IF;
  IF pg_temp.paid(o) <> 3000 THEN failures := array_append(failures, (format('paid in full is %s, not 3,000', pg_temp.paid(o)))::text); END IF;

  -- 6. A fully paid order takes nothing more.
  IF pg_temp.open_attempt(retailer, o, 1) IS NOT NULL THEN failures := array_append(failures, ('a payment was opened for a fully paid order')::text); END IF;

  -- 7. A late success for a closed attempt, above the balance, is stored but not counted.
  UPDATE public.zoho_payment_attempts SET status = 'succeeded', payment_id = 'late' WHERE id = x RETURNING status INTO st;
  IF st <> 'failed' OR pg_temp.paid(o) <> 3000 THEN failures := array_append(failures, (format('a late payment above the balance was counted (status %s, paid %s)', st, pg_temp.paid(o)))::text); END IF;

  -- 8. Many part payments in a row: 500 order, 7 x 80 -> six accepted (480), the 7th refused, 20 accepted.
  FOR i IN 1..7 LOOP
    x := pg_temp.open_attempt(retailer, o2, 80);
    IF x IS NOT NULL THEN PERFORM pg_temp.confirm(x); END IF;
  END LOOP;
  IF pg_temp.paid(o2) <> 480 THEN failures := array_append(failures, (format('7 x 80 on a 500 order counted %s, not 480', pg_temp.paid(o2)))::text); END IF;
  x := pg_temp.open_attempt(retailer, o2, 20);
  IF x IS NULL OR pg_temp.confirm(x) <> 'succeeded' OR pg_temp.paid(o2) <> 500 THEN failures := array_append(failures, ('the last 20 of the 500 order was not accepted')::text); END IF;

  -- 9. What staff collected counts too: 100 collected on a new 300 order leaves 200.
  o2 := gen_random_uuid();
  INSERT INTO public.orders (id, idempotency_key, user_id, retailer_id, retailer_name, subtotal, total_amount, amount_collected, status, order_source)
    VALUES (o2, 'qa-zoho-3', rep, retailer, 'QA Zoho Retailer', 300, 300, 100, 'confirmed', 'portal_order');
  IF pg_temp.open_attempt(retailer, o2, 200.01) IS NOT NULL THEN failures := array_append(failures, ('more than total less collected was opened')::text); END IF;
  IF pg_temp.open_attempt(retailer, o2, 200) IS NULL THEN failures := array_append(failures, ('total less collected was refused')::text); END IF;

  -- 10. A cart: two part payments above its total are refused; attached to an
  -- order, they cannot exceed that order either.
  CREATE FUNCTION pg_temp.open_cart(p_retailer uuid, p_amount numeric) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE v uuid;
  BEGIN
    INSERT INTO public.zoho_payment_attempts (retailer_id, reference_number, status, amount, cart_hash, totals, payments_session_id, session_expires_at)
      VALUES (p_retailer, 'QAT-' || replace(gen_random_uuid()::text, '-', ''), 'pending', p_amount, 'cart-hash-1',
        jsonb_build_object('total', 3039.96, 'cart_since', now() - interval '1 minute'),
        'sess-' || gen_random_uuid(), now() + interval '15 minutes')
      RETURNING id INTO v;
    RETURN v;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE '%ZOHO_BALANCE_EXCEEDED%' THEN RETURN NULL; END IF;
    RAISE;
  END $f$;
  -- A payment for an earlier cart with the same contents is not this cart's.
  INSERT INTO public.zoho_payment_attempts (retailer_id, reference_number, status, amount, cart_hash, totals, created_at)
    VALUES (retailer, 'QAT-OLDCART', 'succeeded', 3039.96, 'cart-hash-1', '{"total": 3039.96}', now() - interval '1 day');
  a3 := pg_temp.open_cart(retailer, 2000);
  IF a3 IS NULL OR pg_temp.confirm(a3) <> 'succeeded' THEN failures := array_append(failures, ('the cart''s first 2,000 was refused')::text); END IF;
  IF pg_temp.open_cart(retailer, 2000) IS NOT NULL THEN failures := array_append(failures, ('a second 2,000 was opened for a 3,039.96 cart')::text); END IF;
  x := pg_temp.open_cart(retailer, 1039.96);
  IF x IS NULL OR pg_temp.confirm(x) <> 'succeeded' THEN failures := array_append(failures, ('the cart''s remaining 1,039.96 was refused')::text); END IF;
  IF pg_temp.open_cart(retailer, 0.01) IS NOT NULL THEN failures := array_append(failures, ('a payment was opened for a fully paid cart')::text); END IF;

  -- 10b. A cart that was paid twice before this rule existed (2 x 2,000 on
  -- 3,039.96): placed as an order, the first payment is attached, the second
  -- is refused and stays a payment of the cart. Nothing is deleted.
  o2 := gen_random_uuid();
  INSERT INTO public.orders (id, idempotency_key, user_id, retailer_id, retailer_name, subtotal, total_amount, status, order_source)
    VALUES (o2, 'qa-zoho-4', rep, retailer, 'QA Zoho Retailer', 3039.96, 3039.96, 'confirmed', 'portal_order');
  ALTER TABLE public.zoho_payment_attempts DISABLE TRIGGER zoho_payment_attempts_guard_balance;
  INSERT INTO public.zoho_payment_attempts (retailer_id, reference_number, status, amount, cart_hash, totals)
    VALUES (retailer, 'QAT-OLD-1', 'succeeded', 2000, 'cart-hash-old', '{"total": 3039.96}') RETURNING id INTO a1;
  INSERT INTO public.zoho_payment_attempts (retailer_id, reference_number, status, amount, cart_hash, totals)
    VALUES (retailer, 'QAT-OLD-2', 'succeeded', 2000, 'cart-hash-old', '{"total": 3039.96}') RETURNING id INTO a2;
  ALTER TABLE public.zoho_payment_attempts ENABLE TRIGGER zoho_payment_attempts_guard_balance;
  UPDATE public.zoho_payment_attempts SET order_id = o2 WHERE id = a1;
  BEGIN
    UPDATE public.zoho_payment_attempts SET order_id = o2 WHERE id = a2;
    failures := array_append(failures, 'a second 2,000 was attached to a 3,039.96 order');
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%ZOHO_BALANCE_EXCEEDED%' THEN RAISE; END IF;
  END;
  IF pg_temp.paid(o2) <> 2000 OR (SELECT status FROM public.zoho_payment_attempts WHERE id = a2) <> 'succeeded' THEN
    failures := array_append(failures, 'the earlier double payment was not kept as one attached and one untouched');
  END IF;
  IF pg_temp.open_attempt(retailer, o2, 1039.97) IS NOT NULL OR pg_temp.open_attempt(retailer, o2, 1039.96) IS NULL THEN
    failures := array_append(failures, 'the rest of the order with an earlier double payment is not exactly 1,039.96');
  END IF;

  -- 11. Nothing in the order changed.
  IF (SELECT to_jsonb(t) FROM public.orders t WHERE id = o) IS DISTINCT FROM before_order THEN
    failures := array_append(failures, ('the order was changed by its test payments')::text);
  END IF;

  IF array_length(failures, 1) > 0 THEN
    RAISE EXCEPTION E'Zoho payment balance: % failure(s)\n - %', array_length(failures, 1), array_to_string(failures, E'\n - ');
  END IF;
  RAISE NOTICE 'order 3,000: 2,000 ok, second 2,000 refused, 1,000 ok, then closed; unsuccessful attempts and repeats not counted; cart capped; order unchanged';
END $$;

ROLLBACK;
