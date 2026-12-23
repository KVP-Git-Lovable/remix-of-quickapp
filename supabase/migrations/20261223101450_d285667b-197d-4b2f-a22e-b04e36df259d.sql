-- Zoho Payments (Sandbox) for the retailer portal: additive only.
-- New tables, one new trigger function on the new table. No existing table,
-- column, record, function, trigger or policy is changed, and no foreign key
-- points at an existing table (that would add triggers to it).

CREATE TABLE IF NOT EXISTS public.zoho_payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment text NOT NULL DEFAULT 'sandbox' CHECK (environment = 'sandbox'),
  retailer_id uuid NOT NULL,
  reference_number text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'pending', 'succeeded', 'failed', 'cancelled', 'expired')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'INR',
  cart_hash text NOT NULL,
  cart_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  totals jsonb NOT NULL DEFAULT '{}'::jsonb,
  payments_session_id text UNIQUE,
  session_expires_at timestamptz,
  payment_id text,
  payment_method text,
  zoho_status text,
  failure_reason text,
  verified_at timestamptz,
  verified_via text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS zoho_payment_attempts_retailer_idx
  ON public.zoho_payment_attempts (retailer_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS zoho_payment_attempts_payment_id_idx
  ON public.zoho_payment_attempts (payment_id) WHERE payment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.zoho_payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  live_mode boolean,
  payments_session_id text,
  payment_id text,
  attempt_id uuid REFERENCES public.zoho_payment_attempts(id) ON DELETE SET NULL,
  outcome text,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS zoho_payment_events_attempt_idx ON public.zoho_payment_events (attempt_id);
CREATE INDEX IF NOT EXISTS zoho_payment_events_session_idx ON public.zoho_payment_events (payments_session_id);

CREATE TABLE IF NOT EXISTS public.zoho_payment_test_retailers (
  retailer_id uuid PRIMARY KEY,
  note text,
  added_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- No access for visitors who are not signed in (the retailer portal): the
-- server functions use the service role. Signed-in people are limited by RLS
-- to system administrators.
REVOKE ALL ON public.zoho_payment_attempts, public.zoho_payment_events, public.zoho_payment_test_retailers FROM PUBLIC, anon;
GRANT SELECT ON public.zoho_payment_attempts, public.zoho_payment_events TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.zoho_payment_test_retailers TO authenticated;
GRANT ALL ON public.zoho_payment_attempts, public.zoho_payment_events, public.zoho_payment_test_retailers TO service_role;

ALTER TABLE public.zoho_payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zoho_payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zoho_payment_test_retailers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "System admins read payment attempts" ON public.zoho_payment_attempts;
CREATE POLICY "System admins read payment attempts" ON public.zoho_payment_attempts
  FOR SELECT TO authenticated USING (public.is_system_admin((select auth.uid())));

DROP POLICY IF EXISTS "System admins read payment events" ON public.zoho_payment_events;
CREATE POLICY "System admins read payment events" ON public.zoho_payment_events
  FOR SELECT TO authenticated USING (public.is_system_admin((select auth.uid())));

DROP POLICY IF EXISTS "System admins read test retailers" ON public.zoho_payment_test_retailers;
CREATE POLICY "System admins read test retailers" ON public.zoho_payment_test_retailers
  FOR SELECT TO authenticated USING (public.is_system_admin((select auth.uid())));
DROP POLICY IF EXISTS "System admins add test retailers" ON public.zoho_payment_test_retailers;
CREATE POLICY "System admins add test retailers" ON public.zoho_payment_test_retailers
  FOR INSERT TO authenticated WITH CHECK (public.is_system_admin((select auth.uid())));
DROP POLICY IF EXISTS "System admins remove test retailers" ON public.zoho_payment_test_retailers;
CREATE POLICY "System admins remove test retailers" ON public.zoho_payment_test_retailers
  FOR DELETE TO authenticated USING (public.is_system_admin((select auth.uid())));

CREATE OR REPLACE FUNCTION public.zoho_payment_set_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS zoho_payment_attempts_set_updated_at ON public.zoho_payment_attempts;
CREATE TRIGGER zoho_payment_attempts_set_updated_at
  BEFORE UPDATE ON public.zoho_payment_attempts
  FOR EACH ROW EXECUTE FUNCTION public.zoho_payment_set_updated_at();