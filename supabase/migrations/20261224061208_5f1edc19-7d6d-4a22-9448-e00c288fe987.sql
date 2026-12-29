-- Zoho Payments (Sandbox): Zoho's word about a payment is always stored, also
-- when its order no longer exists (a notification must not fail for ever).
-- Opening a new payment for a missing order is still refused.
CREATE OR REPLACE FUNCTION public.zoho_payment_guard_balance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_cap numeric;
  v_other numeric;
  v_since timestamptz;
BEGIN
  -- An attempt that is not open and not paid takes nothing from the balance.
  IF NEW.status NOT IN ('created', 'pending', 'succeeded') THEN
    RETURN NEW;
  END IF;
  -- An attempt that already held its amount and is not becoming a success.
  IF TG_OP = 'UPDATE' AND OLD.status IN ('created', 'pending', 'succeeded')
     AND OLD.amount = NEW.amount AND OLD.order_id IS NOT DISTINCT FROM NEW.order_id
     AND OLD.cart_hash = NEW.cart_hash
     AND (NEW.status <> 'succeeded' OR OLD.status = 'succeeded') THEN
    RETURN NEW;
  END IF;

  IF NEW.order_id IS NOT NULL THEN
    -- One at a time per order.
    PERFORM pg_advisory_xact_lock(hashtextextended('zoho_pay:o:' || NEW.order_id::text, 0));
    SELECT round(greatest(0, coalesce(o.total_amount, 0) - coalesce(o.amount_collected, 0)), 2)
      INTO v_cap FROM public.orders o WHERE o.id = NEW.order_id;
    IF v_cap IS NULL THEN
      IF TG_OP = 'UPDATE' AND NEW.status = 'succeeded' AND OLD.order_id IS NOT DISTINCT FROM NEW.order_id THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'ZOHO_ORDER_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;
    -- Paid, open, or closed here while Zoho's payment window can still be paid.
    SELECT coalesce(sum(a.amount), 0) INTO v_other
      FROM public.zoho_payment_attempts a
     WHERE a.order_id = NEW.order_id AND a.id <> NEW.id
       AND (a.status IN ('created', 'pending', 'succeeded')
            OR (a.payments_session_id IS NOT NULL AND a.session_expires_at > now() - interval '5 minutes'));
  ELSE
    -- One at a time per cart of a retailer.
    PERFORM pg_advisory_xact_lock(hashtextextended('zoho_pay:c:' || NEW.retailer_id::text || ':' || NEW.cart_hash, 0));
    v_cap := round(coalesce((NEW.totals->>'total')::numeric, NEW.amount), 2);
    -- Payments made for an earlier cart with the same contents are not this cart's.
    v_since := coalesce((NEW.totals->>'cart_since')::timestamptz, '-infinity'::timestamptz);
    SELECT coalesce(sum(a.amount), 0) INTO v_other
      FROM public.zoho_payment_attempts a
     WHERE a.retailer_id = NEW.retailer_id AND a.cart_hash = NEW.cart_hash
       AND a.order_id IS NULL AND a.id <> NEW.id AND a.created_at >= v_since
       AND (a.status IN ('created', 'pending', 'succeeded')
            OR (a.payments_session_id IS NOT NULL AND a.session_expires_at > now() - interval '5 minutes'));
  END IF;

  IF v_other + NEW.amount > v_cap + 0.005 THEN
    IF NEW.status = 'succeeded' AND (TG_OP = 'INSERT' OR OLD.status <> 'succeeded') THEN
      -- Zoho's word is kept (payment number, Zoho status), but it is never counted as paid.
      NEW.status := 'failed';
      NEW.failure_reason := 'Zoho reports this payment as paid, but it is more than what was still owed. It is not counted and must be refunded.';
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'ZOHO_BALANCE_EXCEEDED' USING ERRCODE = 'P0001',
      DETAIL = format('remaining %s', greatest(0, v_cap - v_other));
  END IF;
  RETURN NEW;
END;
$$;