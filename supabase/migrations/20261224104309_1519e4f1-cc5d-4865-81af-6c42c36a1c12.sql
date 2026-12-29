-- Zoho Payments (Sandbox): refunds. Additive, on the payment tables only.
-- A refund is a row of its own: the payment attempt it belongs to is never
-- changed, and nothing in orders, invoices, collections, credit records or
-- Tally is read for writing. Safe to run twice.

CREATE TABLE IF NOT EXISTS public.zoho_payment_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment text NOT NULL DEFAULT 'sandbox' CHECK (environment = 'sandbox'),
  attempt_id uuid NOT NULL REFERENCES public.zoho_payment_attempts(id) ON DELETE RESTRICT,
  retailer_id uuid NOT NULL,
  payment_id text NOT NULL,
  reference_number text NOT NULL UNIQUE,
  request_key text NOT NULL UNIQUE,
  source text NOT NULL DEFAULT 'quickapp' CHECK (source IN ('quickapp', 'zoho')),
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'pending', 'succeeded', 'failed', 'rejected')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'INR',
  reason text NOT NULL DEFAULT 'requested_by_customer'
    CHECK (reason IN ('duplicate', 'fraudulent', 'requested_by_customer', 'others', 'system_initiated')),
  note text,
  zoho_refund_id text UNIQUE,
  zoho_status text,
  failure_reason text,
  requested_by uuid,
  confirmed_at timestamptz,
  confirmed_via text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.zoho_payment_refunds IS
  'Zoho Payments Sandbox: the refund history of test payments. One row per refund request or refund reported by Zoho; rows are never deleted. requested = sent or about to be sent, Zoho has not answered; pending = Zoho accepted it; succeeded / failed = Zoho''s final word; rejected = Zoho refused the request.';

CREATE INDEX IF NOT EXISTS zoho_payment_refunds_attempt_idx
  ON public.zoho_payment_refunds (attempt_id, created_at DESC);
CREATE INDEX IF NOT EXISTS zoho_payment_refunds_payment_idx
  ON public.zoho_payment_refunds (payment_id);
CREATE INDEX IF NOT EXISTS zoho_payment_refunds_retailer_idx
  ON public.zoho_payment_refunds (retailer_id, created_at DESC);
-- At most one refund per payment waits for Zoho.
CREATE UNIQUE INDEX IF NOT EXISTS zoho_payment_refunds_one_open_per_payment_idx
  ON public.zoho_payment_refunds (attempt_id) WHERE status IN ('requested', 'pending');

REVOKE ALL ON public.zoho_payment_refunds FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.zoho_payment_refunds TO authenticated;
GRANT ALL ON public.zoho_payment_refunds TO service_role;

ALTER TABLE public.zoho_payment_refunds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "System admins read payment refunds" ON public.zoho_payment_refunds;
CREATE POLICY "System admins read payment refunds" ON public.zoho_payment_refunds
  FOR SELECT TO authenticated USING (public.is_system_admin((select auth.uid())));

DROP TRIGGER IF EXISTS zoho_payment_refunds_set_updated_at ON public.zoho_payment_refunds;
CREATE TRIGGER zoho_payment_refunds_set_updated_at
  BEFORE UPDATE ON public.zoho_payment_refunds
  FOR EACH ROW EXECUTE FUNCTION public.zoho_payment_set_updated_at();

-- The refunds of one payment can never be more than the payment, also when
-- two requests arrive at the same moment. A confirmed refund is final, and
-- the history is kept: no row is deleted, no amount is changed.
CREATE OR REPLACE FUNCTION public.zoho_payment_refund_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_paid numeric;
  v_status text;
  v_payment text;
  v_other numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ZOHO_REFUND_HISTORY_KEPT' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.attempt_id <> OLD.attempt_id OR NEW.amount <> OLD.amount OR NEW.payment_id <> OLD.payment_id
       OR NEW.request_key <> OLD.request_key OR NEW.reference_number <> OLD.reference_number
       OR NEW.retailer_id <> OLD.retailer_id OR NEW.currency <> OLD.currency
       OR (OLD.zoho_refund_id IS NOT NULL AND NEW.zoho_refund_id IS DISTINCT FROM OLD.zoho_refund_id) THEN
      RAISE EXCEPTION 'ZOHO_REFUND_FIXED' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status = 'succeeded' AND NEW.status <> 'succeeded' THEN
      RAISE EXCEPTION 'ZOHO_REFUND_FINAL' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- A failed or rejected refund takes nothing from the payment.
  IF NEW.status NOT IN ('requested', 'pending', 'succeeded') THEN
    RETURN NEW;
  END IF;
  -- A refund that already held its amount.
  IF TG_OP = 'UPDATE' AND OLD.status IN ('requested', 'pending', 'succeeded') THEN
    RETURN NEW;
  END IF;

  -- One at a time per payment.
  PERFORM pg_advisory_xact_lock(hashtextextended('zoho_refund:' || NEW.attempt_id::text, 0));
  SELECT a.amount, a.status, a.payment_id INTO v_paid, v_status, v_payment
    FROM public.zoho_payment_attempts a WHERE a.id = NEW.attempt_id;
  IF v_status IS DISTINCT FROM 'succeeded' THEN
    RAISE EXCEPTION 'ZOHO_REFUND_NOT_PAID' USING ERRCODE = 'P0001';
  END IF;
  IF v_payment IS DISTINCT FROM NEW.payment_id THEN
    RAISE EXCEPTION 'ZOHO_REFUND_WRONG_PAYMENT' USING ERRCODE = 'P0001';
  END IF;
  SELECT coalesce(sum(r.amount), 0) INTO v_other
    FROM public.zoho_payment_refunds r
   WHERE r.attempt_id = NEW.attempt_id AND r.id <> NEW.id
     AND r.status IN ('requested', 'pending', 'succeeded');
  IF v_other + NEW.amount > v_paid + 0.005 THEN
    RAISE EXCEPTION 'ZOHO_REFUND_EXCEEDS' USING ERRCODE = 'P0001',
      DETAIL = format('refundable %s', greatest(0, v_paid - v_other));
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.zoho_payment_refund_guard() IS
  'Zoho Payments Sandbox: refuses a refund that would take the refunds of one payment above the payment, a change to a confirmed refund, and the deletion of a refund. Reads zoho_payment_attempts, changes nothing outside zoho_payment_refunds.';

DROP TRIGGER IF EXISTS zoho_payment_refunds_guard ON public.zoho_payment_refunds;
CREATE TRIGGER zoho_payment_refunds_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.zoho_payment_refunds
  FOR EACH ROW EXECUTE FUNCTION public.zoho_payment_refund_guard();

-- The refund a notification was about.
ALTER TABLE public.zoho_payment_events ADD COLUMN IF NOT EXISTS refund_id text;
CREATE INDEX IF NOT EXISTS zoho_payment_events_refund_idx
  ON public.zoho_payment_events (refund_id) WHERE refund_id IS NOT NULL;

-- The balance safeguard of payments: a payment counts for what was paid less
-- what Zoho confirmed as refunded. Otherwise unchanged.
CREATE OR REPLACE FUNCTION public.zoho_payment_guard_balance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_cap numeric;
  v_other numeric;
  v_since timestamptz;
  v_new numeric;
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

  -- What this attempt takes: its amount, less what was refunded of it.
  v_new := NEW.amount;
  IF NEW.status = 'succeeded' THEN
    v_new := greatest(0, NEW.amount - coalesce((SELECT sum(r.amount) FROM public.zoho_payment_refunds r
                                                 WHERE r.attempt_id = NEW.id AND r.status = 'succeeded'), 0));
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
    -- Paid (less refunds), open, or closed here while Zoho's payment window can still be paid.
    SELECT coalesce(sum(a.amount - CASE WHEN a.status = 'succeeded' THEN least(a.amount, coalesce(
             (SELECT sum(r.amount) FROM public.zoho_payment_refunds r
               WHERE r.attempt_id = a.id AND r.status = 'succeeded'), 0)) ELSE 0 END), 0) INTO v_other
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
    SELECT coalesce(sum(a.amount - CASE WHEN a.status = 'succeeded' THEN least(a.amount, coalesce(
             (SELECT sum(r.amount) FROM public.zoho_payment_refunds r
               WHERE r.attempt_id = a.id AND r.status = 'succeeded'), 0)) ELSE 0 END), 0) INTO v_other
      FROM public.zoho_payment_attempts a
     WHERE a.retailer_id = NEW.retailer_id AND a.cart_hash = NEW.cart_hash
       AND a.order_id IS NULL AND a.id <> NEW.id AND a.created_at >= v_since
       AND (a.status IN ('created', 'pending', 'succeeded')
            OR (a.payments_session_id IS NOT NULL AND a.session_expires_at > now() - interval '5 minutes'));
  END IF;

  IF v_other + v_new > v_cap + 0.005 THEN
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

COMMENT ON FUNCTION public.zoho_payment_guard_balance() IS
  'Zoho Payments Sandbox: refuses a payment attempt that would take the payments of one order or one cart above what is owed. A payment counts for its amount less its confirmed refunds. Reads orders and zoho_payment_refunds, changes nothing outside zoho_payment_attempts.';