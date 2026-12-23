-- =====================================================================
-- No duplicates: an order or a payment that reaches the database twice (an
-- offline device that sends again after a lost answer) is stored once, and
-- the retailer's outstanding amount changes once.
--
-- Orders: sync_order_with_items, called as the signed-in sales rep exactly as
-- the app's offline sync calls it (src/hooks/useOfflineSync.ts): the same
-- order twice, then again under a new order id with the same idempotency key.
-- Payments: the app's upsert on the collection's own id
-- (onConflict: 'id'), sent twice.
-- Runs in a transaction that is rolled back. Throwaway database only.
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  rep uuid := gen_random_uuid();
  retailer uuid; p uuid;
  v_order_id uuid := gen_random_uuid();
  pay_id uuid := gen_random_uuid();
  ord jsonb; items jsonb; res jsonb;
  pending_after_first numeric; pending_after_repeat numeric;
  n bigint; failures text[] := '{}';
BEGIN
  INSERT INTO auth.users (id, email) VALUES (rep, 'dup-rep@example.invalid');
  INSERT INTO public.profiles (id, username, full_name) VALUES (rep, 'qa-dup-rep', 'QA Duplicate Rep');
  INSERT INTO public.products (sku, name, rate) VALUES ('QA-DUP-1', 'QA Duplicate Product', 50) RETURNING id INTO p;
  INSERT INTO public.retailers (user_id, beat_id, name, address, pending_amount)
    VALUES (rep, 'qa-beat', 'QA Duplicate Retailer', 'Test street', 500) RETURNING id INTO retailer;

  ord := jsonb_build_object(
    'id', v_order_id, 'idempotency_key', 'qa-dup-order-1', 'user_id', rep,
    'retailer_id', retailer, 'retailer_name', 'QA Duplicate Retailer',
    'subtotal', 100, 'total_amount', 100, 'status', 'confirmed', 'is_credit_order', true,
    'credit_pending_amount', 100);
  items := jsonb_build_array(jsonb_build_object(
    'product_id', p, 'product_name', 'QA Duplicate Product', 'quantity', 2, 'rate', 50, 'total', 100));

  -- Signed in as the sales rep.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', rep, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  res := public.sync_order_with_items(ord, items);
  IF res->>'status' IS DISTINCT FROM 'ok' THEN
    failures := failures || format('order: the first send was not saved (%s)', res::text);
  END IF;
  RESET ROLE;
  SELECT pending_amount INTO pending_after_first FROM public.retailers WHERE id = retailer;
  SET LOCAL ROLE authenticated;

  -- The same order again, as after a lost answer.
  res := public.sync_order_with_items(ord, items);
  IF res->>'status' IS DISTINCT FROM 'duplicate' THEN
    failures := failures || format('order: the repeated send was not recognised as a duplicate (%s)', res::text);
  END IF;
  -- Again under a new order id with the same idempotency key.
  res := public.sync_order_with_items(ord || jsonb_build_object('id', gen_random_uuid()), items);
  IF res->>'status' IS DISTINCT FROM 'duplicate' THEN
    failures := failures || format('order: a new id with the same key was not recognised as a duplicate (%s)', res::text);
  END IF;
  RESET ROLE;

  SELECT count(*) INTO n FROM public.orders WHERE idempotency_key = 'qa-dup-order-1';
  IF n <> 1 THEN failures := failures || format('order: %s orders stored instead of 1', n); END IF;
  SELECT count(*) INTO n FROM public.order_items WHERE order_items.order_id = v_order_id;
  IF n <> 1 THEN failures := failures || format('order: %s order lines stored instead of 1', n); END IF;
  SELECT pending_amount INTO pending_after_repeat FROM public.retailers WHERE id = retailer;
  IF pending_after_repeat IS DISTINCT FROM pending_after_first THEN
    failures := failures || format('order: the outstanding amount changed again on the repeat (%s, then %s)', pending_after_first, pending_after_repeat);
  END IF;
  IF cardinality(failures) = 0 THEN RAISE NOTICE 'ok: an order sent three times is stored once'; END IF;

  -- Payments: the app's upsert on the collection id, twice.
  INSERT INTO public.retailer_payment_collections (id, retailer_id, amount, collected_by_user_id, payment_method)
    VALUES (pay_id, retailer, 100, rep, 'cash')
    ON CONFLICT (id) DO UPDATE SET amount = excluded.amount, payment_method = excluded.payment_method;
  SELECT pending_amount INTO pending_after_first FROM public.retailers WHERE id = retailer;
  INSERT INTO public.retailer_payment_collections (id, retailer_id, amount, collected_by_user_id, payment_method)
    VALUES (pay_id, retailer, 100, rep, 'cash')
    ON CONFLICT (id) DO UPDATE SET amount = excluded.amount, payment_method = excluded.payment_method;
  SELECT count(*) INTO n FROM public.retailer_payment_collections WHERE retailer_id = retailer;
  IF n <> 1 THEN failures := failures || format('payment: %s payments stored instead of 1', n); END IF;
  SELECT pending_amount INTO pending_after_repeat FROM public.retailers WHERE id = retailer;
  IF pending_after_repeat IS DISTINCT FROM pending_after_first THEN
    failures := failures || format('payment: the outstanding amount changed again on the repeat (%s, then %s)', pending_after_first, pending_after_repeat);
  END IF;
  IF n = 1 AND pending_after_repeat IS NOT DISTINCT FROM pending_after_first THEN
    RAISE NOTICE 'ok: a payment sent twice is stored once and counted once';
  END IF;

  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'Duplicate prevention failed: %', array_to_string(failures, '; ');
  END IF;
END
$$;

ROLLBACK;
