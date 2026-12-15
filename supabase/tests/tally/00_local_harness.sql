-- =====================================================================
-- LOCAL TEST HARNESS ONLY. NEVER run this against a hosted Supabase project.
--
-- Creates the minimum Supabase-shaped surroundings that the Tally migrations
-- depend on (roles, auth.uid(), pgcrypto in "extensions", and stub versions of
-- the QuickApp tables/functions they reference) inside a throwaway database.
-- run_local.sh applies this, then the real Tally migrations, then the tests.
-- =====================================================================
\set ON_ERROR_STOP on

DO $$
BEGIN
  IF current_database() !~ '^tally_test' THEN
    RAISE EXCEPTION 'Refusing to run: the harness only runs in a database named tally_test*';
  END IF;
END;
$$;

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
END;
$$;
ALTER ROLE service_role BYPASSRLS;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA public, extensions, auth TO anon, authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA extensions TO anon, authenticated, service_role;

-- Supabase exposes the verified JWT subject through this setting.
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

-- ---- Stubs of existing QuickApp objects (only the columns Tally touches) ----
CREATE TABLE public.companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE public.security_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  is_system boolean NOT NULL DEFAULT false
);
CREATE TABLE public.user_profiles (
  user_id uuid PRIMARY KEY,
  profile_id uuid REFERENCES public.security_profiles(id)
);
-- Same definition as migration 20260319045113.
CREATE OR REPLACE FUNCTION public.is_system_admin(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles up
    JOIN public.security_profiles sp ON sp.id = up.profile_id
    WHERE up.user_id = _user_id AND sp.is_system = true
  )
$$;
CREATE OR REPLACE FUNCTION public.update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  closing_stock integer DEFAULT 0,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stock_quantity integer DEFAULT 0,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.retailers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  name text,
  pending_amount numeric DEFAULT 0,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.retailer_payment_collections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  retailer_id uuid,
  amount numeric,
  payment_method text,
  notes text,
  collected_by_user_id uuid,
  revenue_owner_id uuid,
  collected_at timestamptz
);
