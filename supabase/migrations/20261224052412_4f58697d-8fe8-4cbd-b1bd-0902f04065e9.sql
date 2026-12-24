-- Zoho Payments (Sandbox): link a test payment attempt to the order it was started from.
-- Additive, on the payment table only. No foreign key on purpose: a foreign key
-- would add triggers to orders. Nothing in orders is read or changed here.
ALTER TABLE public.zoho_payment_attempts ADD COLUMN IF NOT EXISTS order_id uuid;

COMMENT ON COLUMN public.zoho_payment_attempts.order_id IS
  'The order a Sandbox test payment was started from in My Orders; null for a cart payment. Not a foreign key: the order is never changed by a payment attempt.';

CREATE INDEX IF NOT EXISTS zoho_payment_attempts_order_idx
  ON public.zoho_payment_attempts (order_id, created_at DESC) WHERE order_id IS NOT NULL;

-- At most one open payment per order.
CREATE UNIQUE INDEX IF NOT EXISTS zoho_payment_attempts_one_open_per_order_idx
  ON public.zoho_payment_attempts (order_id) WHERE order_id IS NOT NULL AND status IN ('created', 'pending');