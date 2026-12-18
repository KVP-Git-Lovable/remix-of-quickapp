-- Staging sync, part 1: new tables, columns, rules and indexes
-- Generated from a structure comparison of the Remix of QuickApp database and the staging database (17 December 2026).
-- Adds what staging has and replaces changed functions and rules. No table, column with data, or record is removed. Safe to run again.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL check_function_bodies = off;
SET LOCAL search_path = public, extensions;
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('public.tally_agents') IS NULL OR to_regclass('public.retailers') IS NULL THEN
    RAISE EXCEPTION 'This update belongs to the Remix of QuickApp database (the one with the Tally connector). Nothing was changed.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.add_rule(p_table text, p_name text, p_definition text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = p_table::regclass AND conname = p_name) THEN
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', p_table, p_name, p_definition);
  END IF;
END $f$;

-- ----------------------------------------------------------------------
-- New value lists and number series
-- ----------------------------------------------------------------------
DO $$ BEGIN CREATE TYPE public.influencer_role AS ENUM ('plumber','painter','electrician','civil_contractor','architect','mason'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE public.influencer_referral_status AS ENUM ('new','contacted','converted','dropped','consumer_added','intent_recorded','accepted','serviced','drop','cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE SEQUENCE IF NOT EXISTS public.db_health_objects_id_seq AS bigint START 1 INCREMENT 1 MINVALUE 1 MAXVALUE 9223372036854775807;
CREATE SEQUENCE IF NOT EXISTS public.distributor_inventory_transactions_seq_seq AS bigint START 1 INCREMENT 1 MINVALUE 1 MAXVALUE 9223372036854775807;
CREATE SEQUENCE IF NOT EXISTS public.price_book_entry_audit_id_seq AS bigint START 1 INCREMENT 1 MINVALUE 1 MAXVALUE 9223372036854775807;
CREATE SEQUENCE IF NOT EXISTS public.stock_transfer_number_seq AS bigint START 1 INCREMENT 1 MINVALUE 1 MAXVALUE 9223372036854775807;
CREATE SEQUENCE IF NOT EXISTS public.stock_adjustment_number_seq AS bigint START 1 INCREMENT 1 MINVALUE 1 MAXVALUE 9223372036854775807;

-- ----------------------------------------------------------------------
-- New tables
-- ----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activity_tiers (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  action_id uuid NOT NULL,
  threshold_pct integer NOT NULL,
  points numeric DEFAULT 0 NOT NULL,
  sort integer DEFAULT 0 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  order_ordinal integer,
  basis text,
  operator text,
  threshold numeric,
  CONSTRAINT activity_tiers_pkey PRIMARY KEY (id),
  CONSTRAINT activity_tiers_basis_check CHECK (((basis IS NULL) OR (basis = ANY (ARRAY['order_value'::text, 'order_quantity'::text, 'order_weight'::text]))))
);
ALTER TABLE public.activity_tiers ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.agentic_marketing_runs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  object text NOT NULL,
  prompt text NOT NULL,
  status text DEFAULT 'planned'::text NOT NULL,
  plan jsonb,
  tool_calls jsonb DEFAULT '[]'::jsonb NOT NULL,
  model text,
  journey_id uuid,
  created_by uuid,
  approved_by uuid,
  error text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  template_id uuid,
  CONSTRAINT agentic_marketing_runs_pkey PRIMARY KEY (id),
  CONSTRAINT agentic_marketing_runs_object_check CHECK ((object = ANY (ARRAY['retailers'::text, 'distributors'::text, 'event_leads'::text, 'leads'::text, 'template'::text]))),
  CONSTRAINT agentic_marketing_runs_status_check CHECK ((status = ANY (ARRAY['planned'::text, 'approved'::text, 'rejected'::text, 'failed'::text])))
);
ALTER TABLE public.agentic_marketing_runs ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.agentic_marketing_settings (
  id boolean DEFAULT true NOT NULL,
  audience_cap integer DEFAULT 1000 NOT NULL,
  send_window_start integer DEFAULT 9 NOT NULL,
  send_window_end integer DEFAULT 21 NOT NULL,
  ad_spend_cap numeric DEFAULT 1500 NOT NULL,
  cost_per_message numeric DEFAULT 0.85 NOT NULL,
  updated_by uuid,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT agentic_marketing_settings_pkey PRIMARY KEY (id),
  CONSTRAINT agentic_marketing_settings_send_window_start_check CHECK (((send_window_start >= 0) AND (send_window_start <= 23))),
  CONSTRAINT agentic_marketing_settings_send_window_end_check CHECK (((send_window_end >= 1) AND (send_window_end <= 24))),
  CONSTRAINT agentic_marketing_settings_ad_spend_cap_check CHECK ((ad_spend_cap >= (0)::numeric)),
  CONSTRAINT agentic_marketing_settings_cost_per_message_check CHECK ((cost_per_message >= (0)::numeric)),
  CONSTRAINT agentic_marketing_settings_check CHECK ((send_window_end > send_window_start)),
  CONSTRAINT agentic_marketing_settings_id_check CHECK (id),
  CONSTRAINT agentic_marketing_settings_audience_cap_check CHECK ((audience_cap > 0))
);
ALTER TABLE public.agentic_marketing_settings ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.ai_pitch_feedback (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid DEFAULT auth.uid() NOT NULL,
  retailer_id uuid NOT NULL,
  category text NOT NULL,
  product_id uuid NOT NULL,
  variant_id uuid,
  variant_key text GENERATED ALWAYS AS (COALESCE((variant_id)::text, 'base'::text)) STORED,
  suggested_qty numeric,
  unit text,
  feedback text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  reason text,
  CONSTRAINT ai_pitch_feedback_pkey PRIMARY KEY (id),
  CONSTRAINT ai_pitch_feedback_unique UNIQUE (user_id, retailer_id, product_id, variant_key)
);
ALTER TABLE public.ai_pitch_feedback ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.beat_design_beats (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  run_id uuid NOT NULL,
  seq integer NOT NULL,
  suggested_name text,
  final_name text,
  name_source text,
  name_options jsonb DEFAULT '[]'::jsonb NOT NULL,
  existing_beat_id uuid,
  retailer_count integer DEFAULT 0 NOT NULL,
  centre_lat numeric,
  centre_lng numeric,
  span_km numeric,
  route_km numeric,
  localities jsonb DEFAULT '[]'::jsonb NOT NULL,
  notes text,
  CONSTRAINT beat_design_beats_pkey PRIMARY KEY (id),
  CONSTRAINT beat_design_beats_run_id_seq_key UNIQUE (run_id, seq)
);
ALTER TABLE public.beat_design_beats ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.beat_design_runs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  created_by uuid NOT NULL,
  scope_owner_id uuid,
  scope_label text,
  params jsonb DEFAULT '{}'::jsonb NOT NULL,
  status text DEFAULT 'draft'::text NOT NULL,
  summary jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  applied_at timestamp with time zone,
  applied_by uuid,
  undone_at timestamp with time zone,
  undone_by uuid,
  CONSTRAINT beat_design_runs_pkey PRIMARY KEY (id),
  CONSTRAINT beat_design_runs_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'applied'::text, 'discarded'::text])))
);
ALTER TABLE public.beat_design_runs ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.beat_design_stops (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  run_id uuid NOT NULL,
  design_beat_id uuid NOT NULL,
  retailer_id uuid NOT NULL,
  stop_no integer NOT NULL,
  leg_km numeric,
  previous_beat_id text,
  previous_beat_name text,
  moved boolean DEFAULT false NOT NULL,
  CONSTRAINT beat_design_stops_pkey PRIMARY KEY (id),
  CONSTRAINT beat_design_stops_run_id_retailer_id_key UNIQUE (run_id, retailer_id)
);
ALTER TABLE public.beat_design_stops ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.beat_design_undo (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  run_id uuid NOT NULL,
  retailer_id uuid NOT NULL,
  old_beat_id text,
  old_beat_name text,
  old_route_sequence integer,
  captured_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT beat_design_undo_pkey PRIMARY KEY (id),
  CONSTRAINT beat_design_undo_run_id_retailer_id_key UNIQUE (run_id, retailer_id)
);
ALTER TABLE public.beat_design_undo ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.competency_calculation_runs (
  month_year date NOT NULL,
  status text DEFAULT 'running'::text NOT NULL,
  trigger_source text DEFAULT 'schedule'::text NOT NULL,
  total_users integer DEFAULT 0 NOT NULL,
  processed_user_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  failed_users jsonb DEFAULT '[]'::jsonb NOT NULL,
  locked_until timestamp with time zone,
  started_at timestamp with time zone DEFAULT now() NOT NULL,
  finished_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT competency_calculation_runs_pkey PRIMARY KEY (month_year),
  CONSTRAINT competency_calculation_runs_status_check CHECK ((status = ANY (ARRAY['running'::text, 'completed'::text, 'failed'::text])))
);
ALTER TABLE public.competency_calculation_runs ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.db_health_objects (
  id bigint DEFAULT nextval('db_health_objects_id_seq'::regclass) NOT NULL,
  snapshot_id uuid NOT NULL,
  object_type text NOT NULL,
  object_schema text DEFAULT 'public'::text NOT NULL,
  parent_name text,
  object_name text NOT NULL,
  detail jsonb,
  CONSTRAINT db_health_objects_pkey PRIMARY KEY (id)
);
ALTER TABLE public.db_health_objects ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.db_health_snapshots (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  captured_at timestamp with time zone DEFAULT now() NOT NULL,
  captured_by uuid,
  source text DEFAULT 'manual'::text NOT NULL,
  table_count integer,
  view_count integer,
  column_count integer,
  rls_policy_count integer,
  rls_enabled_table_count integer,
  rls_disabled_table_count integer,
  function_count integer,
  trigger_count integer,
  index_count integer,
  foreign_key_count integer,
  enum_count integer,
  sequence_count integer,
  extension_count integer,
  cron_job_count integer,
  cron_job_active_count integer,
  edge_function_hint integer,
  total_row_estimate bigint,
  db_size_bytes bigint,
  notes text,
  CONSTRAINT db_health_snapshots_pkey PRIMARY KEY (id)
);
ALTER TABLE public.db_health_snapshots ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.distributor_invoice_settings (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  distributor_id uuid NOT NULL,
  setting_key text NOT NULL,
  enabled boolean NOT NULL,
  updated_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT distributor_invoice_settings_pkey PRIMARY KEY (id),
  CONSTRAINT distributor_invoice_settings_distributor_id_setting_key_key UNIQUE (distributor_id, setting_key)
);
ALTER TABLE public.distributor_invoice_settings ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.distributor_stock_snapshots (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  distributor_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  product_id uuid NOT NULL,
  variant_key uuid DEFAULT '00000000-0000-0000-0000-000000000000'::uuid NOT NULL,
  snapshot_date date NOT NULL,
  closing_qty integer DEFAULT 0 NOT NULL,
  damaged_qty integer DEFAULT 0 NOT NULL,
  expired_qty integer DEFAULT 0 NOT NULL,
  reserved_qty integer DEFAULT 0 NOT NULL,
  last_seq bigint,
  is_baseline boolean DEFAULT false NOT NULL,
  built_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT distributor_stock_snapshots_pkey PRIMARY KEY (id),
  CONSTRAINT distributor_stock_snapshots_distributor_id_warehouse_id_pro_key UNIQUE (distributor_id, warehouse_id, product_id, variant_key, snapshot_date)
);
ALTER TABLE public.distributor_stock_snapshots ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.document_counters (
  scope text NOT NULL,
  next_value bigint DEFAULT 1 NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT document_counters_pkey PRIMARY KEY (scope)
);
ALTER TABLE public.document_counters ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.employee_directory (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  company_id uuid,
  full_name text NOT NULL,
  employee_code text,
  email text,
  phone text,
  department text,
  location text,
  reports_to_directory_id uuid,
  reports_to_profile_id uuid,
  joining_date date,
  previous_experience text,
  bio text,
  social_links jsonb DEFAULT '{}'::jsonb NOT NULL,
  follows_company_page boolean DEFAULT false NOT NULL,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  portal_enabled boolean DEFAULT false NOT NULL,
  portal_pin text,
  CONSTRAINT employee_directory_pkey PRIMARY KEY (id)
);
ALTER TABLE public.employee_directory ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.employee_market_visits (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  employee_id uuid NOT NULL,
  employee_name text,
  retailer_id uuid,
  retailer_name text,
  is_new_retailer boolean DEFAULT false NOT NULL,
  territory_id uuid,
  territory_executive_id uuid,
  territory_executive_name text,
  retailer_photo_url text,
  latitude numeric,
  longitude numeric,
  visit_purpose text,
  retailer_response text,
  product_interest text,
  competitor_notes text,
  pricing_feedback text,
  supply_issues text,
  overall_sentiment text,
  next_action text,
  additional_notes text,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  joint_visit_partner_id uuid,
  joint_visit_partner_name text,
  joint_sales_feedback jsonb DEFAULT '{}'::jsonb NOT NULL,
  CONSTRAINT employee_market_visits_pkey PRIMARY KEY (id)
);
ALTER TABLE public.employee_market_visits ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.exchange_rates (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  base_currency text NOT NULL,
  quote_currency text NOT NULL,
  rate numeric NOT NULL,
  effective_date date DEFAULT CURRENT_DATE NOT NULL,
  source text DEFAULT 'manual'::text NOT NULL,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT exchange_rates_pkey PRIMARY KEY (id),
  CONSTRAINT exchange_rates_base_currency_quote_currency_effective_date__key UNIQUE (base_currency, quote_currency, effective_date, source),
  CONSTRAINT exchange_rates_rate_check CHECK ((rate > (0)::numeric))
);
ALTER TABLE public.exchange_rates ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.feedback_module_config (
  module text NOT NULL,
  label text NOT NULL,
  scored boolean DEFAULT true NOT NULL,
  display_scale numeric DEFAULT 10 NOT NULL,
  decimals integer DEFAULT 1 NOT NULL,
  bands jsonb DEFAULT '[]'::jsonb NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  description text,
  icon text DEFAULT 'MessageSquare'::text NOT NULL,
  color text DEFAULT 'blue'::text NOT NULL,
  is_builtin boolean DEFAULT false NOT NULL,
  show_on_visit boolean DEFAULT true NOT NULL,
  sort_order integer DEFAULT 100 NOT NULL,
  CONSTRAINT feedback_module_config_pkey PRIMARY KEY (module),
  CONSTRAINT feedback_module_config_bands_shape CHECK ((jsonb_typeof(bands) = 'array'::text)),
  CONSTRAINT feedback_module_config_scale_positive CHECK ((display_scale > (0)::numeric)),
  CONSTRAINT feedback_module_config_key_shape CHECK ((module ~ '^[a-z][a-z0-9_]{1,40}$'::text))
);
ALTER TABLE public.feedback_module_config ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.feedback_responses (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  module text NOT NULL,
  question_id uuid NOT NULL,
  subject_table text,
  subject_id uuid,
  user_id uuid NOT NULL,
  retailer_id uuid,
  visit_id uuid,
  value_number numeric,
  value_text text,
  value_option text,
  points numeric,
  max_points numeric,
  answered_at timestamp with time zone DEFAULT now() NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT feedback_responses_pkey PRIMARY KEY (id)
);
ALTER TABLE public.feedback_responses ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.fleet_api_config (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  provider text NOT NULL,
  mode text DEFAULT 'webhook'::text NOT NULL,
  is_enabled boolean DEFAULT false NOT NULL,
  webhook_secret text,
  api_base_url text,
  api_key_secret_name text,
  auth_header text DEFAULT 'Authorization'::text,
  auth_prefix text DEFAULT 'Bearer'::text,
  field_map jsonb DEFAULT '{}'::jsonb NOT NULL,
  odometer_unit text DEFAULT 'km'::text NOT NULL,
  reading_mode text DEFAULT 'cumulative'::text NOT NULL,
  records_path text,
  last_sync_at timestamp with time zone,
  last_error text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT fleet_api_config_pkey PRIMARY KEY (id),
  CONSTRAINT fleet_api_config_provider_key UNIQUE (provider),
  CONSTRAINT fleet_api_mode_chk CHECK ((mode = ANY (ARRAY['webhook'::text, 'poll'::text]))),
  CONSTRAINT fleet_api_unit_chk CHECK ((odometer_unit = ANY (ARRAY['km'::text, 'm'::text, 'miles'::text]))),
  CONSTRAINT fleet_api_rmode_chk CHECK ((reading_mode = ANY (ARRAY['cumulative'::text, 'trip'::text])))
);
ALTER TABLE public.fleet_api_config ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.fleet_api_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  provider text,
  direction text DEFAULT 'inbound'::text NOT NULL,
  device_id text,
  van_id uuid,
  status text NOT NULL,
  message text,
  payload jsonb,
  received_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT fleet_api_log_pkey PRIMARY KEY (id),
  CONSTRAINT fleet_log_dir_chk CHECK ((direction = ANY (ARRAY['inbound'::text, 'outbound'::text]))),
  CONSTRAINT fleet_log_status_chk CHECK ((status = ANY (ARRAY['ok'::text, 'rejected'::text, 'error'::text, 'ignored'::text])))
);
ALTER TABLE public.fleet_api_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.gam_points_targets (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  period_key text NOT NULL,
  target_points numeric NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT gam_points_targets_pkey PRIMARY KEY (id),
  CONSTRAINT gam_points_targets_user_id_period_key_key UNIQUE (user_id, period_key),
  CONSTRAINT gam_points_targets_target_points_check CHECK ((target_points > (0)::numeric))
);
ALTER TABLE public.gam_points_targets ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.gamification_condition_fields (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  trigger_type text NOT NULL,
  field_key text NOT NULL,
  label text NOT NULL,
  value_type text DEFAULT 'number'::text NOT NULL,
  unit text,
  help text,
  display_order integer DEFAULT 100 NOT NULL,
  CONSTRAINT gamification_condition_fields_pkey PRIMARY KEY (id),
  CONSTRAINT gamification_condition_fields_trigger_type_field_key_key UNIQUE (trigger_type, field_key)
);
ALTER TABLE public.gamification_condition_fields ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.gamification_points_history (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  period_key text NOT NULL,
  period_type text NOT NULL,
  period_start timestamp with time zone NOT NULL,
  period_end timestamp with time zone NOT NULL,
  opening_balance numeric DEFAULT 0 NOT NULL,
  points_earned numeric DEFAULT 0 NOT NULL,
  points_redeemed numeric DEFAULT 0 NOT NULL,
  points_expired numeric DEFAULT 0 NOT NULL,
  closing_balance numeric DEFAULT 0 NOT NULL,
  lifetime_earned numeric DEFAULT 0 NOT NULL,
  reset_mode text,
  archived_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT gamification_points_history_pkey PRIMARY KEY (id),
  CONSTRAINT gam_points_history_uniq UNIQUE (user_id, period_key)
);
ALTER TABLE public.gamification_points_history ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.gamification_settings (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  singleton boolean DEFAULT true NOT NULL,
  engine_enabled boolean DEFAULT false NOT NULL,
  currency_name text DEFAULT 'Points'::text NOT NULL,
  point_conversion numeric DEFAULT 1 NOT NULL,
  timezone text DEFAULT 'Asia/Kolkata'::text NOT NULL,
  leaderboard_enabled boolean DEFAULT true NOT NULL,
  notifications_enabled boolean DEFAULT true NOT NULL,
  default_award_mode text DEFAULT 'auto'::text NOT NULL,
  approval_fallback text DEFAULT 'manager'::text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  tab_games_enabled boolean DEFAULT true NOT NULL,
  tab_badges_enabled boolean DEFAULT true NOT NULL,
  tab_redemptions_enabled boolean DEFAULT true NOT NULL,
  redeem_min_points numeric DEFAULT 0 NOT NULL,
  redeem_multiple_of numeric,
  redeem_max_per_request numeric,
  redeem_cooldown_days integer DEFAULT 0 NOT NULL,
  redeem_requires_approval boolean DEFAULT true NOT NULL,
  reset_cadence text DEFAULT 'never'::text NOT NULL,
  reset_mode text DEFAULT 'expire'::text NOT NULL,
  reset_grace_days integer DEFAULT 0 NOT NULL,
  reset_lifetime_visible boolean DEFAULT true NOT NULL,
  last_reset_period text,
  leaderboard_banner_size integer DEFAULT 5 NOT NULL,
  leaderboard_show_my_rank boolean DEFAULT true NOT NULL,
  points_start_date date,
  CONSTRAINT gamification_settings_pkey PRIMARY KEY (id),
  CONSTRAINT gamification_settings_singleton_key UNIQUE (singleton),
  CONSTRAINT gam_settings_reset_cadence_chk CHECK ((reset_cadence = ANY (ARRAY['never'::text, 'monthly'::text, 'quarterly'::text, 'half_yearly'::text, 'annual'::text, 'financial_year'::text]))),
  CONSTRAINT gam_settings_reset_mode_chk CHECK ((reset_mode = ANY (ARRAY['expire'::text, 'carry_forward'::text]))),
  CONSTRAINT gamification_settings_singleton_true CHECK (singleton)
);
ALTER TABLE public.gamification_settings ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.gamification_trigger_catalog (
  trigger_type text NOT NULL,
  category text NOT NULL,
  label text NOT NULL,
  description text,
  is_wired boolean DEFAULT false NOT NULL,
  fires_from text,
  subject text DEFAULT 'user'::text NOT NULL,
  display_order integer DEFAULT 100 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT gamification_trigger_catalog_pkey PRIMARY KEY (trigger_type)
);
ALTER TABLE public.gamification_trigger_catalog ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.google_ads_audit_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  user_id uuid,
  action text NOT NULL,
  draft_id uuid,
  google_campaign_id text,
  customer_id text,
  result text NOT NULL,
  details jsonb DEFAULT '{}'::jsonb NOT NULL,
  error text,
  CONSTRAINT google_ads_audit_log_pkey PRIMARY KEY (id),
  CONSTRAINT google_ads_audit_log_result_check CHECK ((result = ANY (ARRAY['success'::text, 'blocked'::text, 'error'::text])))
);
ALTER TABLE public.google_ads_audit_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.google_ads_campaign_drafts (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  campaign_type text NOT NULL,
  name text NOT NULL,
  payload jsonb DEFAULT '{}'::jsonb NOT NULL,
  status text DEFAULT 'draft'::text NOT NULL,
  idempotency_key uuid DEFAULT gen_random_uuid() NOT NULL,
  google_campaign_id text,
  google_campaign_resource_name text,
  last_error text,
  validated_at timestamp with time zone,
  published_at timestamp with time zone,
  created_by uuid,
  updated_by uuid,
  published_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT google_ads_campaign_drafts_pkey PRIMARY KEY (id),
  CONSTRAINT google_ads_campaign_drafts_idempotency_key_key UNIQUE (idempotency_key),
  CONSTRAINT google_ads_campaign_drafts_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'validated'::text, 'publishing'::text, 'published'::text, 'failed'::text]))),
  CONSTRAINT google_ads_campaign_drafts_campaign_type_check CHECK ((campaign_type = ANY (ARRAY['SEARCH'::text, 'YOUTUBE'::text, 'DISPLAY'::text, 'DEMAND_GEN'::text]))),
  CONSTRAINT google_ads_campaign_drafts_name_check CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 128)))
);
ALTER TABLE public.google_ads_campaign_drafts ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.google_ads_settings (
  id boolean DEFAULT true NOT NULL,
  customer_id text,
  login_customer_id text,
  account_name text,
  currency_code text,
  time_zone text,
  max_daily_budget numeric(14,2),
  last_verified_at timestamp with time zone,
  updated_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT google_ads_settings_pkey PRIMARY KEY (id),
  CONSTRAINT google_ads_settings_login_customer_id_check CHECK (((login_customer_id IS NULL) OR (login_customer_id ~ '^[0-9]{10}$'::text))),
  CONSTRAINT google_ads_settings_max_daily_budget_check CHECK (((max_daily_budget IS NULL) OR (max_daily_budget > (0)::numeric))),
  CONSTRAINT google_ads_settings_id_check CHECK (id),
  CONSTRAINT google_ads_settings_customer_id_check CHECK (((customer_id IS NULL) OR (customer_id ~ '^[0-9]{10}$'::text)))
);
ALTER TABLE public.google_ads_settings ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.influencer_referrals (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  influencer_id uuid NOT NULL,
  retailer_name text NOT NULL,
  phone text,
  area text,
  notes text,
  status influencer_referral_status DEFAULT 'new'::influencer_referral_status NOT NULL,
  converted_retailer_id uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  consumer_name text,
  consumer_phone text,
  consumer_address text,
  interested_products jsonb DEFAULT '[]'::jsonb NOT NULL,
  tagged_retailer_id uuid,
  voice_transcript text,
  CONSTRAINT influencer_referrals_pkey PRIMARY KEY (id)
);
ALTER TABLE public.influencer_referrals ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.influencer_retailer_map (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  influencer_id uuid NOT NULL,
  retailer_id uuid NOT NULL,
  active boolean DEFAULT true NOT NULL,
  since date DEFAULT CURRENT_DATE NOT NULL,
  notes text,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT influencer_retailer_map_pkey PRIMARY KEY (id),
  CONSTRAINT influencer_retailer_map_influencer_id_retailer_id_key UNIQUE (influencer_id, retailer_id)
);
ALTER TABLE public.influencer_retailer_map ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.influencers (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  company_id uuid,
  name text NOT NULL,
  company text,
  phone text NOT NULL,
  email text,
  website text,
  role influencer_role NOT NULL,
  region text,
  territory_id uuid,
  pincode text,
  portal_enabled boolean DEFAULT false NOT NULL,
  portal_last_login_at timestamp with time zone,
  influenced_orders_count integer DEFAULT 0 NOT NULL,
  influenced_orders_value numeric(14,2) DEFAULT 0 NOT NULL,
  notes text,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT influencers_pkey PRIMARY KEY (id),
  CONSTRAINT influencers_company_id_phone_key UNIQUE (company_id, phone)
);
ALTER TABLE public.influencers ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.inst_leads_journey_enrollments (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid NOT NULL,
  lead_id uuid NOT NULL,
  current_node_id text,
  status text DEFAULT 'active'::text NOT NULL,
  enrolled_at timestamp with time zone DEFAULT now() NOT NULL,
  next_fire_at timestamp with time zone,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  retry_count integer DEFAULT 0 NOT NULL,
  CONSTRAINT inst_leads_journey_enrollments_pkey PRIMARY KEY (id),
  CONSTRAINT inst_leads_journey_enrollments_journey_id_lead_id_key UNIQUE (journey_id, lead_id),
  CONSTRAINT inst_leads_journey_enrollments_status_check CHECK ((status = ANY (ARRAY['active'::text, 'completed'::text, 'exited'::text, 'failed'::text, 'excluded'::text])))
);
ALTER TABLE public.inst_leads_journey_enrollments ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.inst_leads_journey_excluded_contacts (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid NOT NULL,
  lead_id uuid NOT NULL,
  reason text,
  excluded_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT inst_leads_journey_excluded_contacts_pkey PRIMARY KEY (id),
  CONSTRAINT inst_leads_journey_excluded_contacts_journey_id_lead_id_key UNIQUE (journey_id, lead_id)
);
ALTER TABLE public.inst_leads_journey_excluded_contacts ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.inventory_movement_types (
  code text NOT NULL,
  label text NOT NULL,
  effect text NOT NULL,
  family text NOT NULL,
  description text,
  is_active boolean DEFAULT true NOT NULL,
  sort_order integer DEFAULT 100 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  affects_balance boolean DEFAULT true NOT NULL,
  CONSTRAINT inventory_movement_types_pkey PRIMARY KEY (code),
  CONSTRAINT inventory_movement_types_effect_check CHECK ((effect = ANY (ARRAY['in'::text, 'out'::text, 'internal'::text])))
);
ALTER TABLE public.inventory_movement_types ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.invoice_compression_lock (
  key integer NOT NULL,
  locked_at timestamp with time zone,
  CONSTRAINT invoice_compression_lock_pkey PRIMARY KEY (key)
);
ALTER TABLE public.invoice_compression_lock ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.invoice_compression_logs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  file_path text NOT NULL,
  original_size_bytes bigint,
  compressed_size_bytes bigint,
  saved_bytes bigint,
  backup_path text,
  status text NOT NULL,
  error_message text,
  processed_at timestamp with time zone DEFAULT now() NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT invoice_compression_logs_pkey PRIMARY KEY (id),
  CONSTRAINT invoice_compression_logs_file_path_key UNIQUE (file_path),
  CONSTRAINT invoice_compression_logs_status_check CHECK ((status = ANY (ARRAY['COMPRESSED'::text, 'SKIPPED_NOT_SMALLER'::text, 'FAILED_VALIDATION'::text, 'ERROR'::text])))
);
ALTER TABLE public.invoice_compression_logs ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.invoice_generation_failures (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  order_id uuid,
  failed_at timestamp with time zone DEFAULT now() NOT NULL,
  sqlstate text,
  message text,
  context jsonb,
  CONSTRAINT invoice_generation_failures_pkey PRIMARY KEY (id)
);
ALTER TABLE public.invoice_generation_failures ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.journey_cost_settings (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid,
  whatsapp_cost_per_message numeric DEFAULT 0 NOT NULL,
  sms_cost_per_message numeric DEFAULT 0 NOT NULL,
  email_cost_per_message numeric DEFAULT 0 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT journey_cost_settings_pkey PRIMARY KEY (id)
);
ALTER TABLE public.journey_cost_settings ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.journey_enrollments (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid NOT NULL,
  retailer_id uuid NOT NULL,
  current_node_id text,
  status text DEFAULT 'active'::text NOT NULL,
  enrolled_at timestamp with time zone DEFAULT now() NOT NULL,
  next_fire_at timestamp with time zone,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  retry_count integer DEFAULT 0 NOT NULL,
  CONSTRAINT journey_enrollments_pkey PRIMARY KEY (id),
  CONSTRAINT journey_enrollments_journey_id_retailer_id_key UNIQUE (journey_id, retailer_id),
  CONSTRAINT journey_enrollments_status_check CHECK ((status = ANY (ARRAY['active'::text, 'completed'::text, 'exited'::text, 'failed'::text])))
);
ALTER TABLE public.journey_enrollments ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.journey_excluded_contacts (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid NOT NULL,
  retailer_id uuid NOT NULL,
  reason text,
  excluded_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT journey_excluded_contacts_pkey PRIMARY KEY (id),
  CONSTRAINT journey_excluded_contacts_journey_id_retailer_id_key UNIQUE (journey_id, retailer_id)
);
ALTER TABLE public.journey_excluded_contacts ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.journey_message_events (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_message_log_id uuid,
  event_type text NOT NULL,
  occurred_at timestamp with time zone DEFAULT now() NOT NULL,
  raw_payload jsonb,
  CONSTRAINT journey_message_events_pkey PRIMARY KEY (id),
  CONSTRAINT journey_message_events_log_event_unique UNIQUE (journey_message_log_id, event_type),
  CONSTRAINT journey_message_events_event_type_check CHECK ((event_type = ANY (ARRAY['sent'::text, 'delivered'::text, 'read'::text, 'clicked'::text, 'failed'::text])))
);
ALTER TABLE public.journey_message_events ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.journey_message_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid NOT NULL,
  enrollment_id uuid,
  retailer_id uuid,
  node_id text,
  channel text DEFAULT 'whatsapp'::text NOT NULL,
  status text DEFAULT 'queued'::text NOT NULL,
  provider_message_id text,
  error_code text,
  error_message text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  contact_id uuid,
  CONSTRAINT journey_message_log_pkey PRIMARY KEY (id),
  CONSTRAINT journey_message_log_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'sent'::text, 'delivered'::text, 'read'::text, 'failed'::text, 'rate_limited'::text]))),
  CONSTRAINT journey_message_log_channel_check CHECK ((channel = ANY (ARRAY['whatsapp'::text, 'sms'::text, 'email'::text, 'meta_ad'::text])))
);
ALTER TABLE public.journey_message_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.journey_meta_ad_links (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid NOT NULL,
  node_id text NOT NULL,
  meta_ad_set_row_id uuid NOT NULL,
  meta_custom_audience_row_id uuid NOT NULL,
  pushed_count integer DEFAULT 0 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT journey_meta_ad_links_pkey PRIMARY KEY (id),
  CONSTRAINT journey_meta_ad_links_journey_id_node_id_key UNIQUE (journey_id, node_id)
);
ALTER TABLE public.journey_meta_ad_links ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.journey_relative_fires (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid NOT NULL,
  enrollment_id uuid NOT NULL,
  node_id text NOT NULL,
  fire_at timestamp with time zone NOT NULL,
  fired boolean DEFAULT false NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT journey_relative_fires_pkey PRIMARY KEY (id)
);
ALTER TABLE public.journey_relative_fires ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.journey_retry_schedule (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  log_id uuid NOT NULL,
  journey_id uuid NOT NULL,
  scheduled_for timestamp with time zone NOT NULL,
  status text DEFAULT 'pending'::text NOT NULL,
  result_message text,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  processed_at timestamp with time zone,
  CONSTRAINT journey_retry_schedule_pkey PRIMARY KEY (id),
  CONSTRAINT journey_retry_schedule_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'running'::text, 'done'::text, 'failed'::text, 'skipped'::text, 'cancelled'::text])))
);
ALTER TABLE public.journey_retry_schedule ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.journey_schedules (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid NOT NULL,
  schedule_type text DEFAULT 'one_time'::text NOT NULL,
  start_at timestamp with time zone,
  recurrence_rule text,
  timezone text DEFAULT 'Asia/Kolkata'::text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  next_run_at timestamp with time zone,
  CONSTRAINT journey_schedules_pkey PRIMARY KEY (id),
  CONSTRAINT journey_schedules_schedule_type_check CHECK ((schedule_type = ANY (ARRAY['one_time'::text, 'recurring'::text])))
);
ALTER TABLE public.journey_schedules ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.journeys (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  name text NOT NULL,
  status text DEFAULT 'draft'::text NOT NULL,
  canvas_data jsonb DEFAULT '{}'::jsonb NOT NULL,
  segment_type text DEFAULT 'retailers'::text NOT NULL,
  filters jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  approval_status text DEFAULT 'draft'::text NOT NULL,
  approval_notes text,
  approved_by uuid,
  approved_at timestamp with time zone,
  deleted_at timestamp with time zone,
  deleted_by uuid,
  CONSTRAINT journeys_pkey PRIMARY KEY (id),
  CONSTRAINT journeys_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'active'::text, 'paused'::text, 'completed'::text, 'archived'::text])))
);
ALTER TABLE public.journeys ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.loyalty_tier_awards (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  tier_name text NOT NULL,
  tier_rank integer NOT NULL,
  achieved_at timestamp with time zone DEFAULT now() NOT NULL,
  period_key text,
  points_at_award numeric,
  CONSTRAINT loyalty_tier_awards_pkey PRIMARY KEY (id),
  CONSTRAINT tier_award_once UNIQUE (entity_type, entity_id, tier_name)
);
ALTER TABLE public.loyalty_tier_awards ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.loyalty_tier_config (
  entity_type text NOT NULL,
  points_basis text DEFAULT 'loyalty_points'::text NOT NULL,
  evaluation_period text DEFAULT 'lifetime'::text NOT NULL,
  value_per_point numeric DEFAULT 100 NOT NULL,
  protect_from_reset boolean DEFAULT true NOT NULL,
  allow_demotion boolean DEFAULT false NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  is_locked boolean DEFAULT true NOT NULL,
  locked_at timestamp with time zone DEFAULT now(),
  locked_by uuid,
  CONSTRAINT loyalty_tier_config_pkey PRIMARY KEY (entity_type),
  CONSTRAINT tier_basis_chk CHECK ((points_basis = ANY (ARRAY['loyalty_points'::text, 'order_value'::text]))),
  CONSTRAINT tier_period_chk CHECK ((evaluation_period = ANY (ARRAY['lifetime'::text, 'monthly'::text, 'quarterly'::text, 'half_yearly'::text, 'annual'::text, 'financial_year'::text]))),
  CONSTRAINT tier_cfg_entity_chk CHECK ((entity_type = ANY (ARRAY['retailer'::text, 'distributor'::text])))
);
ALTER TABLE public.loyalty_tier_config ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.marketing_contact_engagement_scores (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  contact_id uuid NOT NULL,
  score numeric DEFAULT 0 NOT NULL,
  last_event_at timestamp with time zone,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT marketing_contact_engagement_scores_pkey PRIMARY KEY (id),
  CONSTRAINT marketing_contact_engagement_scores_contact_id_key UNIQUE (contact_id)
);
ALTER TABLE public.marketing_contact_engagement_scores ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.marketing_contact_list_view_members (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  list_view_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  added_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT marketing_contact_list_view_members_pkey PRIMARY KEY (id),
  CONSTRAINT marketing_contact_list_view_members_list_view_id_contact_id_key UNIQUE (list_view_id, contact_id)
);
ALTER TABLE public.marketing_contact_list_view_members ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.marketing_contact_list_views (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  database_type text NOT NULL,
  name text NOT NULL,
  filters jsonb DEFAULT '[]'::jsonb NOT NULL,
  visible_columns jsonb DEFAULT '["name", "phone", "email", "state"]'::jsonb NOT NULL,
  is_shared boolean DEFAULT false NOT NULL,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT marketing_contact_list_views_pkey PRIMARY KEY (id),
  CONSTRAINT marketing_contact_list_views_database_type_check CHECK ((database_type = ANY (ARRAY['institutional'::text, 'distributor'::text, 'event'::text])))
);
ALTER TABLE public.marketing_contact_list_views ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.marketing_contacts (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  database_type text NOT NULL,
  name text NOT NULL,
  phone text,
  email text,
  website text,
  state text,
  country text,
  uploaded_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  address text,
  city text,
  pincode text,
  first_name text,
  last_name text,
  business_details text,
  status text DEFAULT 'new'::text NOT NULL,
  converted_to_retailer_id uuid,
  converted_at timestamp with time zone,
  converted_by uuid,
  lead_source text,
  CONSTRAINT marketing_contacts_pkey PRIMARY KEY (id),
  CONSTRAINT marketing_contacts_database_type_check CHECK ((database_type = ANY (ARRAY['institutional'::text, 'distributor'::text, 'event'::text]))),
  CONSTRAINT marketing_contacts_lead_source_check CHECK (((lead_source IS NULL) OR (lead_source = ANY (ARRAY['direct'::text, 'external'::text, 'purchased'::text])))),
  CONSTRAINT marketing_contacts_status_check CHECK ((status = ANY (ARRAY['new'::text, 'in_discussion'::text, 'interested'::text, 'not_interested'::text, 'wrong_data'::text, 'converted'::text])))
);
ALTER TABLE public.marketing_contacts ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.marketing_journey_enrollments (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  current_node_id text,
  status text DEFAULT 'active'::text NOT NULL,
  enrolled_at timestamp with time zone DEFAULT now() NOT NULL,
  next_fire_at timestamp with time zone,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  retry_count integer DEFAULT 0 NOT NULL,
  CONSTRAINT marketing_journey_enrollments_pkey PRIMARY KEY (id)
);
ALTER TABLE public.marketing_journey_enrollments ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.marketing_journey_excluded_contacts (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  reason text,
  excluded_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT marketing_journey_excluded_contacts_pkey PRIMARY KEY (id),
  CONSTRAINT marketing_journey_excluded_contacts_journey_id_contact_id_key UNIQUE (journey_id, contact_id)
);
ALTER TABLE public.marketing_journey_excluded_contacts ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.marketing_leads_activity_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  contact_id uuid NOT NULL,
  type text NOT NULL,
  body text,
  meta jsonb,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT marketing_leads_activity_log_pkey PRIMARY KEY (id),
  CONSTRAINT marketing_leads_activity_log_type_check CHECK ((type = ANY (ARRAY['status_change'::text, 'note'::text, 'list_view_added'::text, 'imported'::text])))
);
ALTER TABLE public.marketing_leads_activity_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_ad_accounts (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  connection_id uuid NOT NULL,
  ad_account_id text NOT NULL,
  account_name text,
  currency text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  timezone_name text,
  account_status integer,
  disable_reason text,
  CONSTRAINT meta_ad_accounts_pkey PRIMARY KEY (id),
  CONSTRAINT meta_ad_accounts_connection_id_ad_account_id_key UNIQUE (connection_id, ad_account_id)
);
ALTER TABLE public.meta_ad_accounts ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_ad_sets (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  campaign_id uuid NOT NULL,
  meta_ad_set_id text NOT NULL,
  name text NOT NULL,
  status text DEFAULT 'paused'::text NOT NULL,
  targeting jsonb DEFAULT '{}'::jsonb NOT NULL,
  daily_budget numeric,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  optimization_goal text,
  billing_event text,
  bid_strategy text,
  bid_amount numeric,
  budget_type text,
  placements jsonb,
  custom_audience_id text,
  page_id text,
  instagram_id text,
  timezone_name text,
  start_at timestamp with time zone,
  end_at timestamp with time zone,
  meta_effective_status text,
  published_at timestamp with time zone,
  last_synced_at timestamp with time zone,
  custom_audience_row_id uuid,
  CONSTRAINT meta_ad_sets_pkey PRIMARY KEY (id),
  CONSTRAINT meta_ad_sets_campaign_id_meta_ad_set_id_key UNIQUE (campaign_id, meta_ad_set_id)
);
ALTER TABLE public.meta_ad_sets ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_ads (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  ad_set_id uuid NOT NULL,
  meta_ad_id text NOT NULL,
  name text NOT NULL,
  status text DEFAULT 'paused'::text NOT NULL,
  creative jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  format text,
  primary_text text,
  headline text,
  description text,
  call_to_action text,
  destination_url text,
  display_link text,
  creative_type text,
  last_synced_at timestamp with time zone,
  lead_form_id text,
  CONSTRAINT meta_ads_pkey PRIMARY KEY (id),
  CONSTRAINT meta_ads_ad_set_id_meta_ad_id_key UNIQUE (ad_set_id, meta_ad_id)
);
ALTER TABLE public.meta_ads ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_api_diagnostic_test_objects (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  diagnostic_id uuid NOT NULL,
  object_type text NOT NULL,
  meta_object_id text,
  cleaned_up boolean DEFAULT false NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT meta_api_diagnostic_test_objects_pkey PRIMARY KEY (id)
);
ALTER TABLE public.meta_api_diagnostic_test_objects ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_api_diagnostics (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  check_name text NOT NULL,
  status text NOT NULL,
  detail text,
  run_at timestamp with time zone DEFAULT now() NOT NULL,
  run_by uuid,
  category text,
  endpoint text,
  method text,
  http_status integer,
  duration_ms integer,
  records integer,
  sample jsonb,
  CONSTRAINT meta_api_diagnostics_pkey PRIMARY KEY (id),
  CONSTRAINT meta_api_diagnostics_status_check CHECK ((status = ANY (ARRAY['pass'::text, 'fail'::text, 'warning'::text])))
);
ALTER TABLE public.meta_api_diagnostics ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_campaigns (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  ad_account_id uuid NOT NULL,
  meta_campaign_id text NOT NULL,
  name text NOT NULL,
  objective text,
  status text DEFAULT 'paused'::text NOT NULL,
  daily_budget numeric,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  buying_type text,
  budget_type text,
  bid_strategy text,
  spend_cap numeric,
  special_ad_categories text[],
  start_date timestamp with time zone,
  end_date timestamp with time zone,
  meta_effective_status text,
  published_at timestamp with time zone,
  last_synced_at timestamp with time zone,
  created_by uuid,
  CONSTRAINT meta_campaigns_pkey PRIMARY KEY (id),
  CONSTRAINT meta_campaigns_ad_account_id_meta_campaign_id_key UNIQUE (ad_account_id, meta_campaign_id)
);
ALTER TABLE public.meta_campaigns ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_connections (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  meta_user_id text,
  access_token_enc text,
  token_expires_at timestamp with time zone,
  status text DEFAULT 'disconnected'::text NOT NULL,
  connected_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  external_user_name text,
  business_id text,
  business_name text,
  scopes text[],
  default_page_id text,
  default_instagram_id text,
  default_ad_account_id text,
  default_ad_instagram_id text,
  default_ad_instagram_username text,
  CONSTRAINT meta_connections_pkey PRIMARY KEY (id),
  CONSTRAINT meta_connections_status_check CHECK ((status = ANY (ARRAY['connected'::text, 'disconnected'::text, 'error'::text])))
);
ALTER TABLE public.meta_connections ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_custom_audiences (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  connection_id uuid,
  ad_account_id text NOT NULL,
  external_id text,
  name text NOT NULL,
  description text,
  source text DEFAULT 'customer_list'::text NOT NULL,
  origin text DEFAULT 'file'::text NOT NULL,
  origin_ref text,
  identifier_schema text[] DEFAULT '{EMAIL,PHONE}'::text[] NOT NULL,
  row_count integer DEFAULT 0 NOT NULL,
  invalid_count integer DEFAULT 0 NOT NULL,
  duplicate_count integer DEFAULT 0 NOT NULL,
  status text DEFAULT 'ready'::text NOT NULL,
  meta_status jsonb DEFAULT '{}'::jsonb NOT NULL,
  error text,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT meta_custom_audiences_pkey PRIMARY KEY (id),
  CONSTRAINT meta_custom_audiences_external_id_key UNIQUE (external_id)
);
ALTER TABLE public.meta_custom_audiences ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_insights (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  date date NOT NULL,
  impressions bigint DEFAULT 0 NOT NULL,
  clicks bigint DEFAULT 0 NOT NULL,
  spend numeric DEFAULT 0 NOT NULL,
  reach bigint DEFAULT 0 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT meta_insights_pkey PRIMARY KEY (id),
  CONSTRAINT meta_insights_entity_type_entity_id_date_key UNIQUE (entity_type, entity_id, date),
  CONSTRAINT meta_insights_entity_type_check CHECK ((entity_type = ANY (ARRAY['campaign'::text, 'ad_set'::text, 'ad'::text])))
);
ALTER TABLE public.meta_insights ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_lead_forms (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  connection_id uuid,
  page_id text NOT NULL,
  external_id text,
  name text NOT NULL,
  questions jsonb DEFAULT '[]'::jsonb NOT NULL,
  privacy_policy_url text,
  privacy_link_text text,
  follow_up_action_url text,
  thank_you_page jsonb,
  context_card jsonb,
  locale text DEFAULT 'EN_US'::text NOT NULL,
  is_optimized_for_quality boolean DEFAULT false NOT NULL,
  block_display_for_non_targeted_viewer boolean DEFAULT false NOT NULL,
  status text DEFAULT 'ACTIVE'::text NOT NULL,
  leads_count integer DEFAULT 0 NOT NULL,
  imported boolean DEFAULT false NOT NULL,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT meta_lead_forms_pkey PRIMARY KEY (id),
  CONSTRAINT meta_lead_forms_external_id_key UNIQUE (external_id)
);
ALTER TABLE public.meta_lead_forms ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_lead_submissions (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  external_id text NOT NULL,
  form_external_id text,
  ad_external_id text,
  ad_id uuid,
  created_time timestamp with time zone,
  is_organic boolean,
  field_data jsonb DEFAULT '[]'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT meta_lead_submissions_pkey PRIMARY KEY (id),
  CONSTRAINT meta_lead_submissions_external_id_key UNIQUE (external_id)
);
ALTER TABLE public.meta_lead_submissions ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_organic_posts (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  page_id uuid,
  meta_post_id text,
  message text,
  media_url text,
  status text DEFAULT 'draft'::text NOT NULL,
  scheduled_for timestamp with time zone,
  published_at timestamp with time zone,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  post_type text DEFAULT 'text'::text NOT NULL,
  destination text DEFAULT 'facebook'::text NOT NULL,
  instagram_id text,
  instagram_post_id text,
  error_message text,
  CONSTRAINT meta_organic_posts_pkey PRIMARY KEY (id),
  CONSTRAINT meta_organic_posts_destination_check CHECK ((destination = ANY (ARRAY['facebook'::text, 'instagram'::text, 'both'::text]))),
  CONSTRAINT meta_organic_posts_post_type_check CHECK ((post_type = ANY (ARRAY['text'::text, 'image'::text, 'video'::text]))),
  CONSTRAINT meta_organic_posts_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'published'::text, 'failed'::text])))
);
ALTER TABLE public.meta_organic_posts ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.meta_pages (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  connection_id uuid NOT NULL,
  page_id text NOT NULL,
  page_name text,
  page_token_enc text,
  instagram_business_id text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  category text,
  picture_url text,
  instagram_username text,
  CONSTRAINT meta_pages_pkey PRIMARY KEY (id),
  CONSTRAINT meta_pages_connection_id_page_id_key UNIQUE (connection_id, page_id)
);
ALTER TABLE public.meta_pages ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.notification_ai_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  notification_id uuid,
  rule_id uuid,
  dataset_key text,
  scope_user_id uuid,
  status text DEFAULT 'pending'::text NOT NULL,
  row_count integer,
  model text,
  duration_ms integer,
  error text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  completed_at timestamp with time zone,
  CONSTRAINT notification_ai_log_pkey PRIMARY KEY (id)
);
ALTER TABLE public.notification_ai_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.notification_banner_dismissals (
  banner_id uuid NOT NULL,
  user_id uuid NOT NULL,
  dismissed_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT notification_banner_dismissals_pkey PRIMARY KEY (banner_id, user_id)
);
ALTER TABLE public.notification_banner_dismissals ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.notification_banners (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  title text NOT NULL,
  body text,
  cta_label text,
  cta_link text,
  theme text DEFAULT 'indigo'::text NOT NULL,
  audience_type text DEFAULT 'all'::text NOT NULL,
  audience_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  portals text[] DEFAULT ARRAY['field_sales_app'::text] NOT NULL,
  starts_at timestamp with time zone DEFAULT now() NOT NULL,
  ends_at timestamp with time zone,
  dismissible boolean DEFAULT true NOT NULL,
  priority integer DEFAULT 0 NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  display_mode text DEFAULT 'inline'::text NOT NULL,
  placement text DEFAULT 'everywhere'::text NOT NULL,
  source_kind text DEFAULT 'static'::text NOT NULL,
  source_config jsonb DEFAULT '{}'::jsonb NOT NULL,
  recurrence text DEFAULT 'always'::text NOT NULL,
  days_of_week smallint[] DEFAULT '{}'::smallint[] NOT NULL,
  days_of_month smallint[] DEFAULT '{}'::smallint[] NOT NULL,
  time_from time without time zone,
  time_to time without time zone,
  timezone text DEFAULT 'Asia/Kolkata'::text NOT NULL,
  daily_times time without time zone[] DEFAULT '{}'::time without time zone[] NOT NULL,
  slot_minutes integer DEFAULT 90 NOT NULL,
  show_logo boolean DEFAULT true NOT NULL,
  show_date boolean DEFAULT false NOT NULL,
  CONSTRAINT notification_banners_pkey PRIMARY KEY (id),
  CONSTRAINT notification_banners_audience_ids_check CHECK (((audience_type = 'all'::text) OR (COALESCE(array_length(audience_ids, 1), 0) >= 1))),
  CONSTRAINT notification_banners_portals_check CHECK ((COALESCE(array_length(portals, 1), 0) >= 1)),
  CONSTRAINT notification_banners_window_check CHECK (((ends_at IS NULL) OR (ends_at > starts_at))),
  CONSTRAINT notification_banners_portals_values_check CHECK ((portals <@ ARRAY['field_sales_app'::text, 'distributor_portal'::text, 'customer_portal'::text])),
  CONSTRAINT notification_banners_display_mode_check CHECK ((display_mode = ANY (ARRAY['inline'::text, 'popup'::text]))),
  CONSTRAINT notification_banners_placement_check CHECK ((placement = ANY (ARRAY['home'::text, 'everywhere'::text]))),
  CONSTRAINT notification_banners_source_kind_check CHECK ((source_kind = ANY (ARRAY['static'::text, 'top_performer'::text, 'new_schemes'::text, 'target_achievers'::text]))),
  CONSTRAINT notification_banners_audience_type_check CHECK ((audience_type = ANY (ARRAY['all'::text, 'role'::text, 'user'::text, 'territory'::text, 'beat'::text, 'distributor'::text, 'retailer'::text]))),
  CONSTRAINT notification_banners_recurrence_check CHECK ((recurrence = ANY (ARRAY['always'::text, 'daily'::text, 'weekly'::text, 'monthly'::text]))),
  CONSTRAINT notification_banners_recurrence_days_check CHECK ((((recurrence <> 'weekly'::text) OR (COALESCE(array_length(days_of_week, 1), 0) >= 1)) AND ((recurrence <> 'monthly'::text) OR (COALESCE(array_length(days_of_month, 1), 0) >= 1)))),
  CONSTRAINT notification_banners_slot_minutes_check CHECK (((slot_minutes >= 5) AND (slot_minutes <= 1440)))
);
ALTER TABLE public.notification_banners ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.operations_limit_reviews (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  kind text NOT NULL,
  order_id uuid,
  collection_id uuid,
  retailer_id uuid,
  user_id uuid,
  rule text NOT NULL,
  observed numeric,
  allowed numeric,
  mode text NOT NULL,
  message text NOT NULL,
  review_status text DEFAULT 'pending'::text NOT NULL,
  reviewed_by uuid,
  reviewed_at timestamp with time zone,
  notes text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT operations_limit_reviews_pkey PRIMARY KEY (id),
  CONSTRAINT operations_limit_reviews_kind_check CHECK ((kind = ANY (ARRAY['order'::text, 'collection'::text]))),
  CONSTRAINT operations_limit_reviews_review_status_check CHECK ((review_status = ANY (ARRAY['pending'::text, 'ok'::text, 'rejected'::text])))
);
ALTER TABLE public.operations_limit_reviews ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.performance_banner_dismissals (
  banner_id uuid NOT NULL,
  user_id uuid NOT NULL,
  dismissed_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT performance_banner_dismissals_pkey PRIMARY KEY (banner_id, user_id)
);
ALTER TABLE public.performance_banner_dismissals ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.performance_banners (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  title text NOT NULL,
  subtitle text,
  metric text NOT NULL,
  period text DEFAULT 'this_month'::text NOT NULL,
  board_size integer DEFAULT 5 NOT NULL,
  show_my_rank boolean DEFAULT true NOT NULL,
  theme text DEFAULT 'indigo'::text NOT NULL,
  portals text[] DEFAULT ARRAY['field_sales_app'::text] NOT NULL,
  audience_type text DEFAULT 'all'::text NOT NULL,
  audience_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  priority integer DEFAULT 0 NOT NULL,
  starts_at timestamp with time zone DEFAULT now() NOT NULL,
  ends_at timestamp with time zone,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  recurrence text DEFAULT 'always'::text NOT NULL,
  days_of_week smallint[] DEFAULT '{}'::smallint[] NOT NULL,
  days_of_month smallint[] DEFAULT '{}'::smallint[] NOT NULL,
  time_from time without time zone,
  time_to time without time zone,
  timezone text DEFAULT 'Asia/Kolkata'::text NOT NULL,
  daily_times time without time zone[] DEFAULT '{}'::time without time zone[] NOT NULL,
  slot_minutes integer DEFAULT 90 NOT NULL,
  cta_label text,
  cta_link text,
  show_logo boolean DEFAULT true NOT NULL,
  show_date boolean DEFAULT false NOT NULL,
  scope text DEFAULT 'everyone'::text NOT NULL,
  scope_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  exclude_user_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  exclude_profile_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  display_mode text DEFAULT 'inline'::text NOT NULL,
  placement text DEFAULT 'everywhere'::text NOT NULL,
  CONSTRAINT performance_banners_pkey PRIMARY KEY (id),
  CONSTRAINT performance_banners_recurrence_days_check CHECK ((((recurrence <> 'weekly'::text) OR (COALESCE(array_length(days_of_week, 1), 0) >= 1)) AND ((recurrence <> 'monthly'::text) OR (COALESCE(array_length(days_of_month, 1), 0) >= 1)))),
  CONSTRAINT performance_banners_display_mode_check CHECK ((display_mode = ANY (ARRAY['inline'::text, 'popup'::text]))),
  CONSTRAINT performance_banners_placement_check CHECK ((placement = ANY (ARRAY['home'::text, 'everywhere'::text]))),
  CONSTRAINT performance_banners_metric_check CHECK ((metric = ANY (ARRAY['gamification_points'::text, 'target_achievement'::text, 'new_retailers'::text, 'orders_placed'::text, 'order_value'::text, 'collection_value'::text]))),
  CONSTRAINT performance_banners_scope_check CHECK ((scope = ANY (ARRAY['everyone'::text, 'territory'::text, 'distributor'::text]))),
  CONSTRAINT performance_banners_period_check CHECK ((period = ANY (ARRAY['this_week'::text, 'last_week'::text, 'this_month'::text, 'last_month'::text, 'last_30_days'::text]))),
  CONSTRAINT performance_banners_board_size_check CHECK ((board_size >= 0)),
  CONSTRAINT performance_banners_portals_check CHECK (((portals <@ ARRAY['field_sales_app'::text, 'distributor_portal'::text, 'customer_portal'::text]) AND (COALESCE(array_length(portals, 1), 0) >= 1))),
  CONSTRAINT performance_banners_audience_type_check CHECK ((audience_type = ANY (ARRAY['all'::text, 'role'::text, 'user'::text, 'territory'::text, 'beat'::text, 'distributor'::text, 'retailer'::text]))),
  CONSTRAINT performance_banners_scope_ids_check CHECK (((scope = 'everyone'::text) OR (COALESCE(array_length(scope_ids, 1), 0) >= 1))),
  CONSTRAINT performance_banners_check CHECK (((ends_at IS NULL) OR (ends_at > starts_at))),
  CONSTRAINT performance_banners_slot_minutes_check CHECK (((slot_minutes >= 5) AND (slot_minutes <= 1440))),
  CONSTRAINT performance_banners_recurrence_check CHECK ((recurrence = ANY (ARRAY['always'::text, 'daily'::text, 'weekly'::text, 'monthly'::text])))
);
ALTER TABLE public.performance_banners ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.person_engagement_scores (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  retailer_id uuid NOT NULL,
  score numeric DEFAULT 0 NOT NULL,
  last_event_at timestamp with time zone,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT person_engagement_scores_pkey PRIMARY KEY (id),
  CONSTRAINT person_engagement_scores_retailer_id_key UNIQUE (retailer_id)
);
ALTER TABLE public.person_engagement_scores ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.price_book_entry_audit (
  id bigint DEFAULT nextval('price_book_entry_audit_id_seq'::regclass) NOT NULL,
  price_book_id uuid NOT NULL,
  entry_id uuid,
  product_id uuid,
  variant_id uuid,
  action text NOT NULL,
  changed_fields text[] DEFAULT '{}'::text[] NOT NULL,
  old_values jsonb,
  new_values jsonb,
  changed_by uuid,
  changed_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT price_book_entry_audit_pkey PRIMARY KEY (id),
  CONSTRAINT price_book_entry_audit_action_check CHECK ((action = ANY (ARRAY['created'::text, 'updated'::text, 'removed'::text])))
);
ALTER TABLE public.price_book_entry_audit ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.price_book_setup_tasks (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  task_key text NOT NULL,
  status text DEFAULT 'pending'::text NOT NULL,
  owner_user_id uuid,
  notes text,
  due_date date,
  completed_date date,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_by uuid,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT price_book_setup_tasks_pkey PRIMARY KEY (id),
  CONSTRAINT price_book_setup_tasks_task_key_key UNIQUE (task_key),
  CONSTRAINT price_book_setup_tasks_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'in_progress'::text, 'completed'::text, 'blocked'::text, 'not_applicable'::text])))
);
ALTER TABLE public.price_book_setup_tasks ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.primary_order_review_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  order_id uuid NOT NULL,
  event text NOT NULL,
  actor_user_id uuid,
  actor_side text NOT NULL,
  actor_name text,
  from_review_status text,
  to_review_status text,
  order_status text,
  note text,
  requested_changes jsonb,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT primary_order_review_log_pkey PRIMARY KEY (id),
  CONSTRAINT primary_order_review_log_event_check CHECK ((event = ANY (ARRAY['created_on_behalf'::text, 'reviewed'::text, 'disputed'::text, 'modification_requested'::text, 'reopened'::text, 'order_changed'::text]))),
  CONSTRAINT primary_order_review_log_actor_side_check CHECK ((actor_side = ANY (ARRAY['coordinator'::text, 'distributor'::text, 'system'::text])))
);
COMMENT ON TABLE public.primary_order_review_log IS 'Audit history for orders a coordinator placed on a distributor''s behalf: creation, review, dispute, modification request.';
ALTER TABLE public.primary_order_review_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.process_gate_overrides (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  gate_id uuid NOT NULL,
  scope_type text NOT NULL,
  scope_id uuid,
  scope_key text,
  is_active boolean,
  enforcement text,
  note text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_by uuid,
  CONSTRAINT process_gate_overrides_pkey PRIMARY KEY (id),
  CONSTRAINT process_gate_overrides_target_ck CHECK ((((scope_type = 'portal_role'::text) AND (scope_key IS NOT NULL) AND (scope_id IS NULL)) OR ((scope_type <> 'portal_role'::text) AND (scope_id IS NOT NULL) AND (scope_key IS NULL)))),
  CONSTRAINT process_gate_overrides_scope_type_check CHECK ((scope_type = ANY (ARRAY['user'::text, 'role'::text, 'company'::text, 'distributor'::text, 'portal_role'::text]))),
  CONSTRAINT process_gate_overrides_enforcement_check CHECK (((enforcement IS NULL) OR (enforcement = ANY (ARRAY['block'::text, 'warn'::text])))),
  CONSTRAINT process_gate_overrides_says_something_ck CHECK (((is_active IS NOT NULL) OR (enforcement IS NOT NULL)))
);
ALTER TABLE public.process_gate_overrides ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.process_gates (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  gate_key text NOT NULL,
  gate_name text NOT NULL,
  description text,
  requirement text NOT NULL,
  blocks_action text NOT NULL,
  enforcement text DEFAULT 'block'::text NOT NULL,
  audience text DEFAULT 'app'::text NOT NULL,
  message text NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  sort_order integer DEFAULT 0 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_by uuid,
  CONSTRAINT process_gates_pkey PRIMARY KEY (id),
  CONSTRAINT process_gates_gate_key_key UNIQUE (gate_key),
  CONSTRAINT process_gates_enforcement_check CHECK ((enforcement = ANY (ARRAY['block'::text, 'warn'::text]))),
  CONSTRAINT process_gates_requirement_check CHECK ((requirement = ANY (ARRAY['attendance_marked'::text, 'visit_check_in'::text, 'gps_fix'::text]))),
  CONSTRAINT process_gates_blocks_action_check CHECK ((blocks_action = ANY (ARRAY['order_create'::text, 'collection_create'::text, 'visit_start'::text, 'return_create'::text]))),
  CONSTRAINT process_gates_audience_check CHECK ((audience = ANY (ARRAY['app'::text, 'portal'::text, 'both'::text])))
);
COMMENT ON TABLE public.process_gates IS 'Prerequisite rules: what must be true before an action is allowed, and what happens when it is not.';
ALTER TABLE public.process_gates ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.product_audit_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  field_name text NOT NULL,
  old_value text,
  new_value text,
  changed_by uuid,
  changed_by_name text,
  changed_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT product_audit_log_pkey PRIMARY KEY (id),
  CONSTRAINT product_audit_log_entity_type_check CHECK ((entity_type = ANY (ARRAY['product'::text, 'variant'::text, 'uom_master'::text, 'order_items'::text, 'invoice_items'::text, 'retailer_payment_allocations'::text, 'retailer_pending_audit'::text, 'credit_note_items'::text, 'credit_ledger'::text, 'credit_notes'::text, 'orders'::text, 'invoices'::text, 'security_profiles'::text, 'profile_object_permissions'::text, 'user_object_permissions'::text, 'van_live_inventory'::text, 'van_stock_opening_edits'::text, 'primary_order_items'::text, 'distributor_return_items'::text, 'delivery_challan_items'::text, 'grn_items'::text, 'gamification_points'::text])))
);
ALTER TABLE public.product_audit_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.product_price_change_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  product_id uuid NOT NULL,
  sku text,
  product_name text,
  old_rate numeric,
  new_rate numeric,
  changed_by uuid,
  changed_at timestamp with time zone DEFAULT now() NOT NULL,
  unlocked_via_reauth boolean DEFAULT true NOT NULL,
  CONSTRAINT product_price_change_log_pkey PRIMARY KEY (id)
);
ALTER TABLE public.product_price_change_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.product_scheme_audit (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  scheme_id uuid,
  action text NOT NULL,
  actor_user_id uuid,
  scheme_name text,
  scheme_type text,
  discount_percentage numeric,
  discount_amount numeric,
  applicability_type text,
  is_active boolean,
  changed_fields text[],
  old_row jsonb,
  new_row jsonb,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT product_scheme_audit_pkey PRIMARY KEY (id)
);
ALTER TABLE public.product_scheme_audit ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.quickapp_help_agents (
  agent_id text NOT NULL,
  name text NOT NULL,
  default_language text DEFAULT 'kn'::text NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  notes text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT quickapp_help_agents_pkey PRIMARY KEY (agent_id)
);
ALTER TABLE public.quickapp_help_agents ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.quickapp_help_articles (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  module text NOT NULL,
  title text NOT NULL,
  keywords text[] DEFAULT '{}'::text[] NOT NULL,
  language text DEFAULT 'kn'::text NOT NULL,
  steps text[] DEFAULT '{}'::text[] NOT NULL,
  content text,
  priority integer DEFAULT 0 NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT quickapp_help_articles_pkey PRIMARY KEY (id)
);
ALTER TABLE public.quickapp_help_articles ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.quickapp_help_logs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  agent_id text,
  caller_phone text,
  detected_module text,
  detected_intent text,
  article_id uuid,
  question text,
  language text,
  answered boolean DEFAULT false NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT quickapp_help_logs_pkey PRIMARY KEY (id)
);
ALTER TABLE public.quickapp_help_logs ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.rb_report_folders (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  name text NOT NULL,
  description text,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT rb_report_folders_pkey PRIMARY KEY (id)
);
ALTER TABLE public.rb_report_folders ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.rb_report_pins (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  report_id uuid NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT rb_report_pins_pkey PRIMARY KEY (id),
  CONSTRAINT rb_report_pins_user_id_report_id_key UNIQUE (user_id, report_id)
);
ALTER TABLE public.rb_report_pins ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.rb_saved_reports (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  name text NOT NULL,
  description text,
  folder_id uuid,
  primary_object text NOT NULL,
  related_object text,
  columns jsonb DEFAULT '[]'::jsonb NOT NULL,
  group_rows jsonb DEFAULT '[]'::jsonb NOT NULL,
  group_columns jsonb DEFAULT '[]'::jsonb NOT NULL,
  filters jsonb DEFAULT '[]'::jsonb NOT NULL,
  chart_type text DEFAULT 'table'::text NOT NULL,
  display_options jsonb DEFAULT '{}'::jsonb NOT NULL,
  is_preset boolean DEFAULT false NOT NULL,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT rb_saved_reports_pkey PRIMARY KEY (id)
);
ALTER TABLE public.rb_saved_reports ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.report_definitions (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  name text NOT NULL,
  dataset_key text NOT NULL,
  layout text NOT NULL,
  config jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT report_definitions_pkey PRIMARY KEY (id),
  CONSTRAINT report_definitions_layout_check CHECK ((layout = ANY (ARRAY['tabular'::text, 'grouped'::text, 'matrix'::text])))
);
ALTER TABLE public.report_definitions ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.report_delivery_claims (
  subscription_id uuid NOT NULL,
  recipient_user_id uuid NOT NULL,
  period text NOT NULL,
  trigger_type text NOT NULL,
  claimed_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT report_delivery_claims_pkey PRIMARY KEY (subscription_id, recipient_user_id, period, trigger_type)
);
ALTER TABLE public.report_delivery_claims ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.report_delivery_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  subscription_id uuid,
  recipient_user_id uuid NOT NULL,
  period text NOT NULL,
  notification_id uuid,
  storage_path text,
  in_app_status text,
  push_status text,
  error text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  trigger_type text NOT NULL,
  CONSTRAINT report_delivery_log_pkey PRIMARY KEY (id),
  CONSTRAINT report_delivery_log_trigger_type_chk CHECK ((trigger_type = ANY (ARRAY['scheduled'::text, 'manual'::text])))
);
ALTER TABLE public.report_delivery_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.report_subscriptions (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  name text NOT NULL,
  report_definition_id uuid NOT NULL,
  cadence text NOT NULL,
  fire_day text,
  fire_time time without time zone DEFAULT '08:00:00'::time without time zone NOT NULL,
  timezone text DEFAULT 'Asia/Kolkata'::text NOT NULL,
  recipient_user_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  attachment_format text DEFAULT 'excel'::text NOT NULL,
  push_to_phone boolean DEFAULT true NOT NULL,
  scope text DEFAULT 'shared'::text NOT NULL,
  status text DEFAULT 'active'::text NOT NULL,
  last_fired_at timestamp with time zone,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  recipient_mode text DEFAULT 'named_users'::text NOT NULL,
  period_basis text DEFAULT 'current'::text NOT NULL,
  last_scheduled_fire_at timestamp with time zone,
  last_scheduled_period_key text,
  pdf_template jsonb DEFAULT '{}'::jsonb NOT NULL,
  respect_hierarchy boolean DEFAULT true NOT NULL,
  ai_enabled boolean DEFAULT false NOT NULL,
  ai_prompt text,
  admin_scope text DEFAULT 'global'::text NOT NULL,
  channels text[] DEFAULT ARRAY['in_app'::text] NOT NULL,
  email_recipients text[] DEFAULT ARRAY[]::text[] NOT NULL,
  whatsapp_recipients text[] DEFAULT ARRAY[]::text[] NOT NULL,
  whatsapp_exclude_user_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  CONSTRAINT report_subscriptions_pkey PRIMARY KEY (id),
  CONSTRAINT report_subscriptions_channels_known CHECK ((channels <@ ARRAY['in_app'::text, 'email'::text, 'whatsapp'::text])),
  CONSTRAINT report_subscriptions_channels_not_empty CHECK ((COALESCE(array_length(channels, 1), 0) >= 1)),
  CONSTRAINT report_subscriptions_ai_complete_chk CHECK (((ai_enabled = false) OR (btrim(COALESCE(ai_prompt, ''::text)) <> ''::text))),
  CONSTRAINT report_subscriptions_attachment_format_check CHECK ((attachment_format = ANY (ARRAY['excel'::text, 'pdf'::text, 'summary_only'::text]))),
  CONSTRAINT report_subscriptions_scope_check CHECK ((scope = ANY (ARRAY['shared'::text, 'per_recipient'::text]))),
  CONSTRAINT report_subscriptions_status_check CHECK ((status = ANY (ARRAY['active'::text, 'paused'::text, 'draft'::text]))),
  CONSTRAINT report_subscriptions_admin_scope_chk CHECK ((admin_scope = ANY (ARRAY['global'::text, 'own_hierarchy'::text]))),
  CONSTRAINT report_subscriptions_cadence_check CHECK ((cadence = ANY (ARRAY['today'::text, 'daily'::text, 'weekday'::text, 'weekly'::text, 'monthly'::text]))),
  CONSTRAINT report_subscriptions_recipient_mode_check CHECK ((recipient_mode = ANY (ARRAY['named_users'::text, 'all_managers'::text]))),
  CONSTRAINT report_subscriptions_period_basis_check CHECK ((period_basis = ANY (ARRAY['current'::text, 'previous'::text])))
);
ALTER TABLE public.report_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.reportable_datasets (
  key text NOT NULL,
  label text NOT NULL,
  description text,
  source text NOT NULL,
  dimensions jsonb DEFAULT '[]'::jsonb NOT NULL,
  measures jsonb DEFAULT '[]'::jsonb NOT NULL,
  supports_matrix boolean DEFAULT false NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT reportable_datasets_pkey PRIMARY KEY (key)
);
ALTER TABLE public.reportable_datasets ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.retailer_form_config (
  id boolean DEFAULT true NOT NULL,
  retail_types jsonb NOT NULL,
  categories jsonb NOT NULL,
  contact_titles jsonb NOT NULL,
  allow_custom_type boolean DEFAULT false NOT NULL,
  required_fields jsonb NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_by uuid,
  CONSTRAINT retailer_form_config_pkey PRIMARY KEY (id),
  CONSTRAINT retailer_form_config_id_check CHECK (id),
  CONSTRAINT retailer_form_config_lists CHECK (((jsonb_typeof(retail_types) = 'array'::text) AND (jsonb_typeof(categories) = 'array'::text) AND (jsonb_typeof(contact_titles) = 'array'::text) AND (jsonb_typeof(required_fields) = 'array'::text) AND (retail_types <> '[]'::jsonb) AND (categories <> '[]'::jsonb) AND (contact_titles <> '[]'::jsonb)))
);
ALTER TABLE public.retailer_form_config ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.retailer_loyalty_tiers (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  tier_name text NOT NULL,
  min_points numeric NOT NULL,
  max_points numeric,
  colour text NOT NULL,
  icon text,
  benefits text,
  sort_order integer DEFAULT 0 NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  entity_type text DEFAULT 'retailer'::text NOT NULL,
  CONSTRAINT retailer_loyalty_tiers_pkey PRIMARY KEY (id),
  CONSTRAINT tier_name_per_entity UNIQUE (entity_type, tier_name),
  CONSTRAINT tier_entity_type_chk CHECK ((entity_type = ANY (ARRAY['retailer'::text, 'distributor'::text]))),
  CONSTRAINT tier_range_sane CHECK (((max_points IS NULL) OR (max_points > min_points)))
);
ALTER TABLE public.retailer_loyalty_tiers ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.retailer_merge_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  source_id uuid NOT NULL,
  source_name text,
  target_id uuid NOT NULL,
  target_name text,
  merged_by uuid NOT NULL,
  merged_at timestamp with time zone DEFAULT now() NOT NULL,
  reason text,
  rows_moved integer DEFAULT 0 NOT NULL,
  detail jsonb DEFAULT '{}'::jsonb NOT NULL,
  fields_carried jsonb DEFAULT '{}'::jsonb NOT NULL,
  source_snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
  CONSTRAINT retailer_merge_log_pkey PRIMARY KEY (id)
);
ALTER TABLE public.retailer_merge_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.scheme_applications (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  scheme_id uuid NOT NULL,
  order_level text NOT NULL,
  order_id uuid NOT NULL,
  order_item_id uuid,
  retailer_id uuid,
  distributor_id uuid,
  qualifying_qty numeric(12,3),
  qualifying_unit text,
  order_value numeric(14,2),
  scheme_name text,
  scheme_type text,
  benefit_type text DEFAULT 'free_quantity'::text NOT NULL,
  free_quantity numeric(12,3) DEFAULT 0 NOT NULL,
  free_product_id uuid,
  discount_amount numeric(14,2) DEFAULT 0 NOT NULL,
  status text DEFAULT 'applied'::text NOT NULL,
  reversed_at timestamp with time zone,
  reversal_reason text,
  idempotency_key text,
  applied_at timestamp with time zone DEFAULT now() NOT NULL,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT scheme_applications_pkey PRIMARY KEY (id),
  CONSTRAINT scheme_applications_order_level_check CHECK ((order_level = ANY (ARRAY['primary'::text, 'secondary'::text]))),
  CONSTRAINT scheme_applications_benefit_type_check CHECK ((benefit_type = ANY (ARRAY['free_quantity'::text, 'discount'::text, 'both'::text]))),
  CONSTRAINT scheme_applications_status_check CHECK ((status = ANY (ARRAY['applied'::text, 'reversed'::text])))
);
COMMENT ON TABLE public.scheme_applications IS 'Every time a scheme was actually applied to an order, on either level. Supersedes primary_order_schemes, which was primary-only and never written. Unique per (order, scheme, line) so an offline replay cannot duplicate it.';
ALTER TABLE public.scheme_applications ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.scheme_free_product_stock_movements (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  scheme_free_product_id uuid NOT NULL,
  movement_type text NOT NULL,
  quantity numeric NOT NULL,
  running_balance numeric NOT NULL,
  order_id uuid,
  order_item_id uuid,
  notes text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  created_by uuid,
  CONSTRAINT scheme_free_product_stock_movements_pkey PRIMARY KEY (id),
  CONSTRAINT scheme_free_product_stock_movements_movement_type_check CHECK ((movement_type = ANY (ARRAY['stock_in'::text, 'order_consumption'::text, 'reversal'::text, 'adjustment'::text])))
);
COMMENT ON TABLE public.scheme_free_product_stock_movements IS 'Audit ledger for scheme_free_products.stock_quantity: every stock-in, order-driven consumption, cancellation reversal, and manual adjustment.';
ALTER TABLE public.scheme_free_product_stock_movements ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.scheme_free_products (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  name text NOT NULL,
  description text,
  unit text DEFAULT 'kg'::text NOT NULL,
  hsn_code text,
  image_url text,
  is_active boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  created_by uuid,
  updated_by uuid,
  stock_quantity numeric DEFAULT 0 NOT NULL,
  low_stock_threshold numeric,
  CONSTRAINT scheme_free_products_pkey PRIMARY KEY (id)
);
COMMENT ON TABLE public.scheme_free_products IS 'Admin-maintained list of non-catalogue free items (e.g. rice, sugar) usable as the Y product in Buy X Get Y Free schemes.';
ALTER TABLE public.scheme_free_products ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.stock_adjustment_approvals (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  adjustment_id uuid NOT NULL,
  action text NOT NULL,
  actor uuid,
  actor_name text,
  actor_role text,
  level text,
  notes text,
  acted_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT stock_adjustment_approvals_pkey PRIMARY KEY (id),
  CONSTRAINT stock_adjustment_approvals_action_check CHECK ((action = ANY (ARRAY['created'::text, 'submitted'::text, 'approved'::text, 'rejected'::text, 'posted'::text, 'cancelled'::text, 'reversed'::text, 'reopened'::text])))
);
ALTER TABLE public.stock_adjustment_approvals ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.stock_adjustment_attachments (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  adjustment_id uuid NOT NULL,
  storage_path text NOT NULL,
  file_name text,
  mime_type text,
  size_bytes bigint,
  kind text DEFAULT 'evidence'::text,
  uploaded_by uuid,
  uploaded_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT stock_adjustment_attachments_pkey PRIMARY KEY (id)
);
ALTER TABLE public.stock_adjustment_attachments ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.stock_adjustment_items (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  adjustment_id uuid NOT NULL,
  line_no integer NOT NULL,
  product_id uuid NOT NULL,
  variant_id uuid,
  product_name text NOT NULL,
  variant_name text,
  sku text,
  unit text DEFAULT 'g'::text NOT NULL,
  batch_number text,
  expiry_date date,
  system_qty numeric DEFAULT 0 NOT NULL,
  physical_qty numeric,
  adjustment_qty numeric NOT NULL,
  unit_cost numeric,
  total_value numeric,
  notes text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT stock_adjustment_items_pkey PRIMARY KEY (id),
  CONSTRAINT stock_adjustment_items_adjustment_id_product_id_variant_id__key UNIQUE (adjustment_id, product_id, variant_id, batch_number),
  CONSTRAINT stock_adjustment_items_adjustment_qty_check CHECK ((adjustment_qty <> (0)::numeric))
);
ALTER TABLE public.stock_adjustment_items ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.stock_adjustment_reasons (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  code text NOT NULL,
  label text NOT NULL,
  direction text DEFAULT 'both'::text NOT NULL,
  stock_bucket text DEFAULT 'none'::text NOT NULL,
  requires_evidence boolean DEFAULT false NOT NULL,
  requires_remarks boolean DEFAULT true NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  sort_order integer DEFAULT 100 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT stock_adjustment_reasons_pkey PRIMARY KEY (id),
  CONSTRAINT stock_adjustment_reasons_code_key UNIQUE (code),
  CONSTRAINT stock_adjustment_reasons_direction_check CHECK ((direction = ANY (ARRAY['increase'::text, 'decrease'::text, 'both'::text]))),
  CONSTRAINT stock_adjustment_reasons_stock_bucket_check CHECK ((stock_bucket = ANY (ARRAY['none'::text, 'damaged'::text, 'expired'::text])))
);
ALTER TABLE public.stock_adjustment_reasons ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.stock_adjustments (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  distributor_id uuid NOT NULL,
  adjustment_number text NOT NULL,
  warehouse_id uuid NOT NULL,
  adjustment_date date DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata'::text))::date NOT NULL,
  reason_id uuid NOT NULL,
  reference_number text,
  remarks text,
  status text DEFAULT 'draft'::text NOT NULL,
  direction text DEFAULT 'mixed'::text NOT NULL,
  required_level text DEFAULT 'manager'::text NOT NULL,
  total_lines integer DEFAULT 0 NOT NULL,
  increase_qty_base numeric DEFAULT 0 NOT NULL,
  decrease_qty_base numeric DEFAULT 0 NOT NULL,
  increase_value numeric DEFAULT 0 NOT NULL,
  decrease_value numeric DEFAULT 0 NOT NULL,
  value_incomplete boolean DEFAULT false NOT NULL,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  submitted_by uuid,
  submitted_at timestamp with time zone,
  approved_by uuid,
  approved_at timestamp with time zone,
  approval_notes text,
  rejected_by uuid,
  rejected_at timestamp with time zone,
  rejection_reason text,
  posted_at timestamp with time zone,
  cancelled_by uuid,
  cancelled_at timestamp with time zone,
  reversal_of uuid,
  reversed_by uuid,
  reversed_at timestamp with time zone,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT stock_adjustments_pkey PRIMARY KEY (id),
  CONSTRAINT stock_adjustments_adjustment_number_key UNIQUE (adjustment_number),
  CONSTRAINT stock_adjustments_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'approved'::text, 'rejected'::text, 'posted'::text, 'cancelled'::text, 'reversed'::text]))),
  CONSTRAINT stock_adjustments_required_level_check CHECK ((required_level = ANY (ARRAY['manager'::text, 'owner'::text]))),
  CONSTRAINT stock_adjustments_direction_check CHECK ((direction = ANY (ARRAY['increase'::text, 'decrease'::text, 'mixed'::text])))
);
ALTER TABLE public.stock_adjustments ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.stock_transfer_items (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  transfer_id uuid NOT NULL,
  line_no integer,
  product_id uuid,
  variant_id uuid,
  product_name text NOT NULL,
  variant_name text,
  sku text,
  unit text DEFAULT 'g'::text NOT NULL,
  requested_qty integer DEFAULT 0 NOT NULL,
  approved_qty integer,
  dispatched_qty integer DEFAULT 0 NOT NULL,
  received_qty integer DEFAULT 0 NOT NULL,
  damaged_qty integer DEFAULT 0 NOT NULL,
  shortage_qty integer DEFAULT 0 NOT NULL,
  batch_number text,
  expiry_date date,
  notes text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT stock_transfer_items_pkey PRIMARY KEY (id),
  CONSTRAINT sti_dispatched_positive CHECK ((dispatched_qty >= 0)),
  CONSTRAINT sti_received_positive CHECK ((received_qty >= 0)),
  CONSTRAINT sti_damaged_positive CHECK ((damaged_qty >= 0)),
  CONSTRAINT sti_shortage_positive CHECK ((shortage_qty >= 0)),
  CONSTRAINT sti_settled_within_dispatched CHECK ((((received_qty + damaged_qty) + shortage_qty) <= dispatched_qty)),
  CONSTRAINT sti_approved_positive CHECK (((approved_qty IS NULL) OR (approved_qty >= 0))),
  CONSTRAINT sti_requested_positive CHECK ((requested_qty >= 0))
);
COMMENT ON TABLE public.stock_transfer_items IS 'Transfer lines. Quantities are BASE UNITS. in_transit = dispatched - received - damaged - shortage.';
ALTER TABLE public.stock_transfer_items ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.stock_transfer_receipt_items (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  receipt_id uuid NOT NULL,
  transfer_item_id uuid NOT NULL,
  received_qty integer DEFAULT 0 NOT NULL,
  damaged_qty integer DEFAULT 0 NOT NULL,
  shortage_qty integer DEFAULT 0 NOT NULL,
  batch_number text,
  expiry_date date,
  notes text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT stock_transfer_receipt_items_pkey PRIMARY KEY (id),
  CONSTRAINT stri_nonneg CHECK (((received_qty >= 0) AND (damaged_qty >= 0) AND (shortage_qty >= 0)))
);
ALTER TABLE public.stock_transfer_receipt_items ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.stock_transfer_receipts (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  transfer_id uuid NOT NULL,
  grn_number text NOT NULL,
  received_by uuid,
  received_at timestamp with time zone DEFAULT now() NOT NULL,
  notes text,
  idempotency_key text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT stock_transfer_receipts_pkey PRIMARY KEY (id),
  CONSTRAINT st_receipt_idem_uniq UNIQUE (idempotency_key)
);
ALTER TABLE public.stock_transfer_receipts ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.stock_transfer_status_history (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  transfer_id uuid NOT NULL,
  from_status text,
  to_status text NOT NULL,
  changed_by uuid,
  changed_at timestamp with time zone DEFAULT now() NOT NULL,
  notes text,
  CONSTRAINT stock_transfer_status_history_pkey PRIMARY KEY (id)
);
ALTER TABLE public.stock_transfer_status_history ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  distributor_id uuid NOT NULL,
  transfer_number text NOT NULL,
  source_warehouse_id uuid NOT NULL,
  dest_warehouse_id uuid NOT NULL,
  status text DEFAULT 'draft'::text NOT NULL,
  is_direct boolean DEFAULT false NOT NULL,
  priority text DEFAULT 'normal'::text NOT NULL,
  required_by date,
  notes text,
  raised_by uuid,
  raised_at timestamp with time zone DEFAULT now() NOT NULL,
  approved_by uuid,
  approved_at timestamp with time zone,
  approval_notes text,
  rejected_by uuid,
  rejected_at timestamp with time zone,
  rejection_reason text,
  dispatched_by uuid,
  dispatched_at timestamp with time zone,
  dispatch_reference text,
  vehicle_number text,
  transporter_name text,
  received_by uuid,
  received_at timestamp with time zone,
  receipt_notes text,
  closed_by uuid,
  closed_at timestamp with time zone,
  cancelled_by uuid,
  cancelled_at timestamp with time zone,
  cancellation_reason text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT stock_transfers_pkey PRIMARY KEY (id),
  CONSTRAINT stock_transfers_transfer_number_key UNIQUE (transfer_number),
  CONSTRAINT stock_transfer_distinct_warehouses CHECK ((source_warehouse_id <> dest_warehouse_id)),
  CONSTRAINT stock_transfer_status_valid CHECK ((status = ANY (ARRAY['draft'::text, 'pending_approval'::text, 'approved'::text, 'rejected'::text, 'dispatched'::text, 'partially_received'::text, 'received'::text, 'closed'::text, 'cancelled'::text]))),
  CONSTRAINT stock_transfer_priority_valid CHECK ((priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text, 'urgent'::text])))
);
COMMENT ON TABLE public.stock_transfers IS 'Inter-warehouse stock transfer / indent header. One row = one complete movement document.';
ALTER TABLE public.stock_transfers ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.uom_category_display (
  category text NOT NULL,
  display_code text NOT NULL,
  decimals integer DEFAULT 2 NOT NULL,
  CONSTRAINT uom_category_display_pkey PRIMARY KEY (category)
);
ALTER TABLE public.uom_category_display ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.user_distributors (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  distributor_id uuid NOT NULL,
  is_primary boolean DEFAULT false NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  assigned_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT user_distributors_pkey PRIMARY KEY (id),
  CONSTRAINT user_distributors_user_id_distributor_id_key UNIQUE (user_id, distributor_id)
);
ALTER TABLE public.user_distributors ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.user_status_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  action text NOT NULL,
  performed_by uuid,
  reason text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT user_status_log_pkey PRIMARY KEY (id)
);
ALTER TABLE public.user_status_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.van_day_postings (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  van_stock_id uuid NOT NULL,
  product_id text NOT NULL,
  variant_id uuid,
  distributor_id uuid NOT NULL,
  available_posted numeric DEFAULT 0 NOT NULL,
  on_van_posted numeric DEFAULT 0 NOT NULL,
  damaged_posted numeric DEFAULT 0 NOT NULL,
  last_settled_at timestamp with time zone DEFAULT now() NOT NULL,
  expired_posted numeric DEFAULT 0 NOT NULL,
  CONSTRAINT van_day_postings_pkey PRIMARY KEY (id),
  CONSTRAINT van_day_postings_van_stock_id_product_id_key UNIQUE (van_stock_id, product_id)
);
COMMENT ON TABLE public.van_day_postings IS 'What dms_settle_van_day has already applied for a van-day and product. The difference between this and the day''s current facts is what the next settle writes, which is what makes settling idempotent.';
ALTER TABLE public.van_day_postings ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.van_expenses (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  van_id uuid NOT NULL,
  expense_date date DEFAULT CURRENT_DATE NOT NULL,
  category text NOT NULL,
  amount numeric NOT NULL,
  odometer_km numeric,
  quantity numeric,
  rate numeric,
  vendor text,
  reference_no text,
  notes text,
  bill_url text,
  recorded_by uuid,
  source text DEFAULT 'manual'::text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT van_expenses_pkey PRIMARY KEY (id),
  CONSTRAINT van_expenses_amount_check CHECK ((amount >= (0)::numeric)),
  CONSTRAINT van_expense_category_chk CHECK ((category = ANY (ARRAY['fuel'::text, 'service'::text, 'repair'::text, 'tyre'::text, 'rent'::text, 'insurance'::text, 'permit'::text, 'toll'::text, 'driver_salary'::text, 'fine'::text, 'cleaning'::text, 'other'::text]))),
  CONSTRAINT van_expense_source_chk CHECK ((source = ANY (ARRAY['manual'::text, 'device'::text, 'import'::text])))
);
ALTER TABLE public.van_expenses ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.van_odometer_readings (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  van_id uuid NOT NULL,
  reading_km numeric NOT NULL,
  recorded_at timestamp with time zone DEFAULT now() NOT NULL,
  source text DEFAULT 'device'::text NOT NULL,
  device_id text,
  latitude numeric,
  longitude numeric,
  raw jsonb,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT van_odometer_readings_pkey PRIMARY KEY (id),
  CONSTRAINT van_odometer_readings_reading_km_check CHECK ((reading_km >= (0)::numeric)),
  CONSTRAINT van_odo_source_chk CHECK ((source = ANY (ARRAY['device'::text, 'manual'::text, 'van_stock'::text])))
);
ALTER TABLE public.van_odometer_readings ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.van_service_schedule (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  van_id uuid NOT NULL,
  service_type text NOT NULL,
  interval_km numeric,
  interval_days integer,
  last_done_km numeric,
  last_done_date date,
  next_due_km numeric,
  next_due_date date,
  alert_before_km numeric DEFAULT 500,
  alert_before_days integer DEFAULT 7,
  is_active boolean DEFAULT true NOT NULL,
  notes text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT van_service_schedule_pkey PRIMARY KEY (id),
  CONSTRAINT van_service_interval_chk CHECK (((interval_km IS NOT NULL) OR (interval_days IS NOT NULL)))
);
ALTER TABLE public.van_service_schedule ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.van_settlement_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  van_stock_id uuid NOT NULL,
  product_name text,
  reason text NOT NULL,
  available_delta numeric,
  on_van_delta numeric,
  damaged_delta numeric,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  expired_delta numeric,
  CONSTRAINT van_settlement_log_pkey PRIMARY KEY (id)
);
COMMENT ON TABLE public.van_settlement_log IS 'Lines dms_auto_settle_van_day could not post to DMS inventory (refusals and errors). Rows are not removed when the van day is; read it alongside van_stock.';
ALTER TABLE public.van_settlement_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.whatsapp_link_clicks (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  tracked_link_id uuid NOT NULL,
  retailer_id uuid,
  clicked_at timestamp with time zone DEFAULT now() NOT NULL,
  user_agent text,
  ip_address text,
  contact_id uuid,
  CONSTRAINT whatsapp_link_clicks_pkey PRIMARY KEY (id)
);
ALTER TABLE public.whatsapp_link_clicks ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.whatsapp_message_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  retailer_id uuid,
  to_number text NOT NULL,
  template_id uuid,
  body text,
  status text DEFAULT 'queued'::text NOT NULL,
  twilio_sid text,
  error_code text,
  error_message text,
  journey_id uuid,
  sent_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT whatsapp_message_log_pkey PRIMARY KEY (id),
  CONSTRAINT whatsapp_message_log_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'sent'::text, 'delivered'::text, 'read'::text, 'failed'::text, 'undelivered'::text])))
);
ALTER TABLE public.whatsapp_message_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.whatsapp_messages (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  retailer_id uuid,
  order_id uuid,
  direction text NOT NULL,
  from_number text NOT NULL,
  to_number text NOT NULL,
  body text,
  media_url text,
  status text,
  twilio_sid text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT whatsapp_messages_pkey PRIMARY KEY (id),
  CONSTRAINT whatsapp_messages_direction_check CHECK ((direction = ANY (ARRAY['inbound'::text, 'outbound'::text])))
);
ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.whatsapp_pricing_config (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  category text NOT NULL,
  price_per_message numeric DEFAULT 0 NOT NULL,
  currency text DEFAULT 'INR'::text NOT NULL,
  effective_from date DEFAULT CURRENT_DATE NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT whatsapp_pricing_config_pkey PRIMARY KEY (id)
);
ALTER TABLE public.whatsapp_pricing_config ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.whatsapp_requests (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  retailer_id uuid,
  from_number text NOT NULL,
  body text,
  handled boolean DEFAULT false NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT whatsapp_requests_pkey PRIMARY KEY (id)
);
ALTER TABLE public.whatsapp_requests ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.whatsapp_templates (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  name text NOT NULL,
  category text DEFAULT 'UTILITY'::text NOT NULL,
  language text DEFAULT 'en'::text NOT NULL,
  body text NOT NULL,
  variables jsonb DEFAULT '[]'::jsonb NOT NULL,
  twilio_content_sid text,
  approval_status text DEFAULT 'draft'::text NOT NULL,
  rejection_reason text,
  created_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  status text DEFAULT 'draft'::text NOT NULL,
  user_initiated_approved boolean DEFAULT false NOT NULL,
  twilio_content_types jsonb,
  twilio_template_type text,
  twilio_media_url text,
  twilio_media_is_variable boolean DEFAULT false NOT NULL,
  twilio_required_variables text[] DEFAULT '{}'::text[] NOT NULL,
  twilio_synced_at timestamp with time zone,
  CONSTRAINT whatsapp_templates_pkey PRIMARY KEY (id),
  CONSTRAINT whatsapp_templates_approval_status_check CHECK ((approval_status = ANY (ARRAY['draft'::text, 'pending'::text, 'approved'::text, 'rejected'::text])))
);
ALTER TABLE public.whatsapp_templates ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.whatsapp_tracked_links (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  journey_id uuid,
  target_url text NOT NULL,
  short_code text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  retailer_id uuid,
  journey_message_log_id uuid,
  contact_id uuid,
  CONSTRAINT whatsapp_tracked_links_pkey PRIMARY KEY (id),
  CONSTRAINT whatsapp_tracked_links_short_code_key UNIQUE (short_code)
);
ALTER TABLE public.whatsapp_tracked_links ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.zoho_sync_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  retailer_id uuid,
  entity_type text DEFAULT 'contact'::text NOT NULL,
  action text NOT NULL,
  request_payload jsonb,
  response_payload jsonb,
  http_status integer,
  error_message text,
  synced_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  record_id uuid,
  CONSTRAINT zoho_sync_log_pkey PRIMARY KEY (id)
);
ALTER TABLE public.zoho_sync_log ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------
-- New columns on tables that already exist
-- ----------------------------------------------------------------------
ALTER TABLE public.approval_config
  ADD COLUMN IF NOT EXISTS require_all_levels boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS approver_user_ids uuid[],
  ADD COLUMN IF NOT EXISTS approver_role_ids uuid[],
  ADD COLUMN IF NOT EXISTS approval_modes text[];
ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS base_currency text DEFAULT 'INR'::text,
  ADD COLUMN IF NOT EXISTS allowed_currencies text[] DEFAULT ARRAY['INR'::text] NOT NULL,
  ADD COLUMN IF NOT EXISTS fx_mode text DEFAULT 'manual'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS multi_currency_enabled boolean DEFAULT false NOT NULL;
ALTER TABLE public.credit_ledger
  ADD COLUMN IF NOT EXISTS currency_code text DEFAULT 'INR'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS fx_rate numeric DEFAULT 1 NOT NULL,
  ADD COLUMN IF NOT EXISTS base_amount numeric;
ALTER TABLE public.credit_note_items
  ADD COLUMN IF NOT EXISTS reason text;
ALTER TABLE public.credit_notes
  ADD COLUMN IF NOT EXISTS currency_code text DEFAULT 'INR'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS fx_rate numeric DEFAULT 1 NOT NULL,
  ADD COLUMN IF NOT EXISTS base_amount numeric,
  ADD COLUMN IF NOT EXISTS distributor_id uuid;
ALTER TABLE public.distributor_inventory
  ADD COLUMN IF NOT EXISTS on_van_quantity numeric DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS variant_key uuid GENERATED ALWAYS AS (COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED;
ALTER TABLE public.distributor_inventory_transactions
  ADD COLUMN IF NOT EXISTS seq bigint DEFAULT nextval('distributor_inventory_transactions_seq_seq'::regclass) NOT NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key text;
ALTER TABLE public.distributor_saved_addresses
  ADD COLUMN IF NOT EXISTS address_type text DEFAULT 'shipping'::text NOT NULL;
ALTER TABLE public.distributors
  ADD COLUMN IF NOT EXISTS archived_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS archived_by uuid,
  ADD COLUMN IF NOT EXISTS billing_address text,
  ADD COLUMN IF NOT EXISTS billing_city text,
  ADD COLUMN IF NOT EXISTS billing_state text,
  ADD COLUMN IF NOT EXISTS billing_pincode text,
  ADD COLUMN IF NOT EXISTS delivery_address text,
  ADD COLUMN IF NOT EXISTS delivery_city text,
  ADD COLUMN IF NOT EXISTS delivery_state text,
  ADD COLUMN IF NOT EXISTS delivery_pincode text,
  ADD COLUMN IF NOT EXISTS delivery_contact_person text,
  ADD COLUMN IF NOT EXISTS delivery_contact_phone text,
  ADD COLUMN IF NOT EXISTS delivery_same_as_billing boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS invoice_identity_source text DEFAULT 'company'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS billing_country text DEFAULT 'India'::text,
  ADD COLUMN IF NOT EXISTS delivery_country text DEFAULT 'India'::text,
  ADD COLUMN IF NOT EXISTS invoice_template text DEFAULT 'template4'::text NOT NULL;
-- Bills of the distributors that exist today keep the company's name, as now. A new distributor starts with its own.
ALTER TABLE public.distributors ALTER COLUMN invoice_identity_source SET DEFAULT 'own'::text;
ALTER TABLE public.event_stock_audit
  ADD COLUMN IF NOT EXISTS variant_id uuid;
ALTER TABLE public.event_stock_items
  ADD COLUMN IF NOT EXISTS unit text,
  ADD COLUMN IF NOT EXISTS variant_id uuid;
ALTER TABLE public.feedback_questions
  ADD COLUMN IF NOT EXISTS field_key text,
  ADD COLUMN IF NOT EXISTS section text,
  ADD COLUMN IF NOT EXISTS help_text text,
  ADD COLUMN IF NOT EXISTS scored boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS scale_max integer,
  ADD COLUMN IF NOT EXISTS weight numeric DEFAULT 1 NOT NULL;
ALTER TABLE public.fy_target_config
  ADD COLUMN IF NOT EXISTS quantity_basis text DEFAULT 'direct'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS revenue_basis text DEFAULT 'direct'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS visits_basis text DEFAULT 'direct'::text NOT NULL;
ALTER TABLE public.gamification_actions
  ADD COLUMN IF NOT EXISTS conditions_json jsonb DEFAULT '[]'::jsonb NOT NULL,
  ADD COLUMN IF NOT EXISTS expiry_type text DEFAULT 'fy_end'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS expiry_days integer,
  ADD COLUMN IF NOT EXISTS validity_from date,
  ADD COLUMN IF NOT EXISTS validity_to date,
  ADD COLUMN IF NOT EXISTS cap_scope text DEFAULT 'none'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS cap_value integer,
  ADD COLUMN IF NOT EXISTS redemption_min integer,
  ADD COLUMN IF NOT EXISTS award_mode text DEFAULT 'auto'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS leaderboard boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS eligibility_mode text DEFAULT 'all'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS eligibility_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  ADD COLUMN IF NOT EXISTS is_tiered boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS kpi_id uuid,
  ADD COLUMN IF NOT EXISTS target_period text,
  ADD COLUMN IF NOT EXISTS tier_mode text DEFAULT 'highest'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS is_system boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS trigger_type text,
  ADD COLUMN IF NOT EXISTS overview jsonb DEFAULT '{}'::jsonb NOT NULL,
  ADD COLUMN IF NOT EXISTS eligibility_rules jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE public.gamification_daily_tracking
  ADD COLUMN IF NOT EXISTS period_key text DEFAULT to_char((now() AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD') NOT NULL,
  ADD COLUMN IF NOT EXISTS retailer_id uuid;
ALTER TABLE public.gamification_games
  ADD COLUMN IF NOT EXISTS category text DEFAULT 'orders'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS icon text,
  ADD COLUMN IF NOT EXISTS color text;
ALTER TABLE public.gamification_points
  ADD COLUMN IF NOT EXISTS expires_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS status text DEFAULT 'active'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS period_key text,
  ADD COLUMN IF NOT EXISTS retailer_id uuid,
  ADD COLUMN IF NOT EXISTS redemption_id uuid;
ALTER TABLE public.gamification_redemptions
  ADD COLUMN IF NOT EXISTS approval_request_id uuid,
  ADD COLUMN IF NOT EXISTS policy_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS period_key text,
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS paid_by uuid,
  ADD COLUMN IF NOT EXISTS paid_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS payment_mode text,
  ADD COLUMN IF NOT EXISTS payment_reference text,
  ADD COLUMN IF NOT EXISTS payment_note text,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamp with time zone;
ALTER TABLE public.inventory_batches
  ADD COLUMN IF NOT EXISTS variant_id uuid,
  ADD COLUMN IF NOT EXISTS variant_key uuid GENERATED ALWAYS AS (COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED;
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS currency_code text DEFAULT 'INR'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS fx_rate numeric DEFAULT 1 NOT NULL,
  ADD COLUMN IF NOT EXISTS base_amount numeric;
ALTER TABLE public.joint_sales_feedback
  ADD COLUMN IF NOT EXISTS action_items_status text,
  ADD COLUMN IF NOT EXISTS action_items_closed_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS action_items_closed_by uuid;
ALTER TABLE public.notification_rules
  ADD COLUMN IF NOT EXISTS timezone text DEFAULT 'Asia/Kolkata'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS ai_enabled boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS ai_dataset_key text,
  ADD COLUMN IF NOT EXISTS ai_prompt text,
  ADD COLUMN IF NOT EXISTS ai_lookback_days integer DEFAULT 7 NOT NULL,
  ADD COLUMN IF NOT EXISTS ai_scope text DEFAULT 'actor'::text NOT NULL;
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS read_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS is_dismissed boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS deleted_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS delivery_status text DEFAULT 'delivered'::text NOT NULL;
ALTER TABLE public.operations_config
  ADD COLUMN IF NOT EXISTS entry_price_edit_enabled boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS entry_price_edit_direction text DEFAULT 'both'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS edit_visible_in_visit_card boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS distributor_visit_enabled boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS distributor_visit_require_gps boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS primary_on_behalf_enabled boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS order_limit_enabled boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS order_limit_mode text DEFAULT 'block'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS order_limit_max_line_kg numeric DEFAULT 500 NOT NULL,
  ADD COLUMN IF NOT EXISTS order_limit_max_line_units numeric DEFAULT 5000 NOT NULL,
  ADD COLUMN IF NOT EXISTS order_limit_max_order_kg numeric DEFAULT 2000 NOT NULL,
  ADD COLUMN IF NOT EXISTS order_limit_max_order_value numeric DEFAULT 500000 NOT NULL,
  ADD COLUMN IF NOT EXISTS order_limit_avg_multiple numeric DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS order_limit_avg_min_orders integer DEFAULT 3 NOT NULL,
  ADD COLUMN IF NOT EXISTS order_limit_notify_manager boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS collection_limit_enabled boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS collection_limit_mode text DEFAULT 'block'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS collection_limit_max_amount numeric DEFAULT 200000 NOT NULL,
  ADD COLUMN IF NOT EXISTS collection_limit_max_vs_outstanding_pct numeric DEFAULT 200 NOT NULL,
  ADD COLUMN IF NOT EXISTS entry_price_edit_basis text DEFAULT 'incl_gst'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS cancel_enabled boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS transfer_enabled boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS transfer_approval_required boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS transfer_allow_direct boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS transfer_separation_of_duties boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS transfer_require_dispatch_reference boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS transfer_require_vehicle boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS transfer_max_qty_base numeric DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS adjustment_enabled boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS adjustment_approval_required boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS adjustment_separation_of_duties boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS adjustment_manager_max_qty_base numeric DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS adjustment_manager_max_value numeric DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS adjustment_evidence_above_qty_base numeric DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS adjustment_evidence_above_value numeric DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS adjustment_auto_post boolean DEFAULT true NOT NULL;
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS currency_code text DEFAULT 'INR'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS fx_rate numeric DEFAULT 1 NOT NULL,
  ADD COLUMN IF NOT EXISTS base_amount numeric,
  ADD COLUMN IF NOT EXISTS other_free_product_id uuid,
  ADD COLUMN IF NOT EXISTS price_book_id uuid,
  ADD COLUMN IF NOT EXISTS price_book_version integer,
  ADD COLUMN IF NOT EXISTS price_matched_on text,
  ADD COLUMN IF NOT EXISTS net_weight_g numeric,
  ADD COLUMN IF NOT EXISTS sku text;
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS influencer_id uuid,
  ADD COLUMN IF NOT EXISTS currency_code text DEFAULT 'INR'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS fx_rate numeric DEFAULT 1 NOT NULL,
  ADD COLUMN IF NOT EXISTS base_amount numeric;
ALTER TABLE public.price_book_entries
  ADD COLUMN IF NOT EXISTS mrp numeric,
  ADD COLUMN IF NOT EXISTS ptr numeric,
  ADD COLUMN IF NOT EXISTS pts numeric,
  ADD COLUMN IF NOT EXISTS distributor_price numeric,
  ADD COLUMN IF NOT EXISTS slab_quantity numeric,
  ADD COLUMN IF NOT EXISTS slab_price numeric;
ALTER TABLE public.price_books
  ADD COLUMN IF NOT EXISTS retailer_id uuid,
  ADD COLUMN IF NOT EXISTS user_id uuid,
  ADD COLUMN IF NOT EXISTS beat_id text,
  ADD COLUMN IF NOT EXISTS zone text,
  ADD COLUMN IF NOT EXISTS region text,
  ADD COLUMN IF NOT EXISTS retail_type text,
  ADD COLUMN IF NOT EXISTS retailer_category text,
  ADD COLUMN IF NOT EXISTS zoho_pricebook_id text,
  ADD COLUMN IF NOT EXISTS zoho_sync_status text DEFAULT 'not_synced'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS zoho_sync_error text,
  ADD COLUMN IF NOT EXISTS zoho_synced_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS zoho_sync_enabled boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS status text DEFAULT 'active'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS version integer DEFAULT 1 NOT NULL,
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS state text,
  ADD COLUMN IF NOT EXISTS district text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS tax_inclusive boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS code text,
  ADD COLUMN IF NOT EXISTS restricts_catalogue boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS is_auto_standard boolean DEFAULT false NOT NULL;
ALTER TABLE public.primary_order_items
  ADD COLUMN IF NOT EXISTS price_book_id uuid,
  ADD COLUMN IF NOT EXISTS price_matched_on text,
  ADD COLUMN IF NOT EXISTS price_book_version integer;
ALTER TABLE public.primary_orders
  ADD COLUMN IF NOT EXISTS influencer_id uuid,
  ADD COLUMN IF NOT EXISTS placed_on_behalf_by uuid,
  ADD COLUMN IF NOT EXISTS on_behalf_visit_id uuid,
  ADD COLUMN IF NOT EXISTS entry_source text DEFAULT 'portal'::text,
  ADD COLUMN IF NOT EXISTS review_status text,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS review_note text,
  ADD COLUMN IF NOT EXISTS billing_address text,
  ADD COLUMN IF NOT EXISTS billing_address_source text,
  ADD COLUMN IF NOT EXISTS billing_saved_address_id uuid,
  ADD COLUMN IF NOT EXISTS billing_gstin text,
  ADD COLUMN IF NOT EXISTS billing_state text,
  ADD COLUMN IF NOT EXISTS billing_contact_person text,
  ADD COLUMN IF NOT EXISTS billing_contact_phone text;
ALTER TABLE public.product_schemes
  ADD COLUMN IF NOT EXISTS discount_tax_treatment text DEFAULT 'exclusive'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS updated_by uuid,
  ADD COLUMN IF NOT EXISTS discount_gst_mode text,
  ADD COLUMN IF NOT EXISTS other_free_product_id uuid,
  ADD COLUMN IF NOT EXISTS free_product_source text DEFAULT 'catalogue'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS free_product_selection_mode text DEFAULT 'fixed'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS free_target_product_ids uuid[],
  ADD COLUMN IF NOT EXISTS free_target_other_product_ids uuid[],
  ADD COLUMN IF NOT EXISTS free_variant_id uuid,
  ADD COLUMN IF NOT EXISTS applies_to text DEFAULT 'both'::text NOT NULL;
ALTER TABLE public.product_variants
  ADD COLUMN IF NOT EXISTS mrp numeric;
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS is_focused boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS zoho_item_id text,
  ADD COLUMN IF NOT EXISTS zoho_sync_status text DEFAULT 'not_synced'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS zoho_sync_error text,
  ADD COLUMN IF NOT EXISTS zoho_synced_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS zoho_sync_enabled boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS mrp numeric;
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS deactivated_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS deactivated_by uuid,
  ADD COLUMN IF NOT EXISTS deactivation_reason text,
  ADD COLUMN IF NOT EXISTS reactivated_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS locale text,
  ADD COLUMN IF NOT EXISTS timezone text,
  ADD COLUMN IF NOT EXISTS currency text,
  ADD COLUMN IF NOT EXISTS account_type text DEFAULT 'internal'::text NOT NULL;
ALTER TABLE public.retailer_payment_collections
  ADD COLUMN IF NOT EXISTS currency_code text DEFAULT 'INR'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS fx_rate numeric DEFAULT 1 NOT NULL,
  ADD COLUMN IF NOT EXISTS base_amount numeric;
ALTER TABLE public.retailers
  ADD COLUMN IF NOT EXISTS advance_credit numeric DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS currency text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS pan_no text,
  ADD COLUMN IF NOT EXISTS legal_name text,
  ADD COLUMN IF NOT EXISTS zoho_contact_id text,
  ADD COLUMN IF NOT EXISTS zoho_synced_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS zoho_sync_status text DEFAULT 'pending'::text,
  ADD COLUMN IF NOT EXISTS zoho_sync_error text,
  ADD COLUMN IF NOT EXISTS legacy_direct_paid numeric DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS zoho_sync_enabled boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS "_pendingSync" boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS district text,
  ADD COLUMN IF NOT EXISTS route_sequence integer;
ALTER TABLE public.support_requests
  ADD COLUMN IF NOT EXISTS influencer_id uuid;
ALTER TABLE public.tax_masters
  ADD COLUMN IF NOT EXISTS zoho_tax_id text,
  ADD COLUMN IF NOT EXISTS zoho_sync_status text DEFAULT 'not_synced'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS zoho_sync_error text,
  ADD COLUMN IF NOT EXISTS zoho_synced_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS zoho_sync_enabled boolean DEFAULT true NOT NULL;
ALTER TABLE public.user_business_plan_distributors
  ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamp with time zone;
ALTER TABLE public.user_business_plan_month_products
  ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamp with time zone;
ALTER TABLE public.user_business_plan_months
  ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS visits_target numeric DEFAULT 0 NOT NULL;
ALTER TABLE public.user_business_plan_products
  ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamp with time zone;
ALTER TABLE public.user_business_plan_retailers
  ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true NOT NULL,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamp with time zone;
ALTER TABLE public.user_business_plans
  ADD COLUMN IF NOT EXISTS visits_target numeric DEFAULT 0 NOT NULL;
ALTER TABLE public.van_stock
  ADD COLUMN IF NOT EXISTS distributor_id uuid,
  ADD COLUMN IF NOT EXISTS variance_reason text,
  ADD COLUMN IF NOT EXISTS warehouse_id uuid,
  ADD COLUMN IF NOT EXISTS challan_number text,
  ADD COLUMN IF NOT EXISTS challan_generated_at timestamp with time zone;
ALTER TABLE public.van_stock_items
  ADD COLUMN IF NOT EXISTS returned_good_qty numeric,
  ADD COLUMN IF NOT EXISTS returned_damaged_qty numeric,
  ADD COLUMN IF NOT EXISTS counted_qty numeric,
  ADD COLUMN IF NOT EXISTS returned_expired_qty numeric DEFAULT 0 NOT NULL;
ALTER TABLE public.vans
  ADD COLUMN IF NOT EXISTS ownership_type text DEFAULT 'owned'::text NOT NULL,
  ADD COLUMN IF NOT EXISTS purchase_cost numeric,
  ADD COLUMN IF NOT EXISTS monthly_rent numeric,
  ADD COLUMN IF NOT EXISTS rent_start_date date,
  ADD COLUMN IF NOT EXISTS rent_end_date date,
  ADD COLUMN IF NOT EXISTS contract_reference text,
  ADD COLUMN IF NOT EXISTS distributor_id uuid,
  ADD COLUMN IF NOT EXISTS fastag_number text,
  ADD COLUMN IF NOT EXISTS fastag_provider text,
  ADD COLUMN IF NOT EXISTS fuel_type text,
  ADD COLUMN IF NOT EXISTS tank_capacity_litres numeric,
  ADD COLUMN IF NOT EXISTS expected_kmpl numeric,
  ADD COLUMN IF NOT EXISTS device_id text,
  ADD COLUMN IF NOT EXISTS device_provider text,
  ADD COLUMN IF NOT EXISTS current_odometer_km numeric,
  ADD COLUMN IF NOT EXISTS odometer_updated_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS driver_licence_number text,
  ADD COLUMN IF NOT EXISTS driver_licence_expiry date,
  ADD COLUMN IF NOT EXISTS monthly_driver_salary numeric;
ALTER TABLE public.visits
  ADD COLUMN IF NOT EXISTS activity_event_id uuid,
  ADD COLUMN IF NOT EXISTS distributor_id uuid;
ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS webhook_url text,
  ADD COLUMN IF NOT EXISTS sms_sender_number text;

-- ----------------------------------------------------------------------
-- Existing columns: wider types and one field that is no longer required
-- ----------------------------------------------------------------------
-- Every stock movement is saved in balance_qty; the older quantity column was still required, so saving one failed.
ALTER TABLE public.distributor_inventory_transactions ALTER COLUMN quantity DROP NOT NULL;
ALTER TABLE public.retailers ALTER COLUMN country SET DEFAULT 'India';
-- Ordered quantities may have decimals (weights).
DO $$
BEGIN
  IF (SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'public.primary_order_items'::regclass AND attname = 'quantity') = 'integer' THEN
    ALTER TABLE public.primary_order_items
      ALTER COLUMN approved_qty TYPE numeric(12,3),
      ALTER COLUMN backorder_qty TYPE numeric(12,3),
      ALTER COLUMN damaged_quantity TYPE numeric(12,3),
      ALTER COLUMN quantity TYPE numeric(12,3),
      ALTER COLUMN received_quantity TYPE numeric(12,3),
      ALTER COLUMN rejected_qty TYPE numeric(12,3);
  END IF;
END $$;
-- Leave balances may hold half days. remaining_balance is calculated from the other two, so it is rebuilt.
DO $$
BEGIN
  IF (SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'public.leave_balance'::regclass AND attname = 'opening_balance') = 'integer' THEN
    ALTER TABLE public.leave_balance DROP COLUMN remaining_balance;
    ALTER TABLE public.leave_balance ALTER COLUMN opening_balance TYPE numeric(10,2), ALTER COLUMN used_balance TYPE numeric(10,2);
    ALTER TABLE public.leave_balance ADD COLUMN remaining_balance numeric(10,2) GENERATED ALWAYS AS (opening_balance - used_balance) STORED;
  END IF;
END $$;

-- ----------------------------------------------------------------------
-- Old uniqueness rules and value checks that the new version replaces
-- ----------------------------------------------------------------------
ALTER TABLE public.distributor_inventory DROP CONSTRAINT IF EXISTS distributor_inventory_dist_prod_wh_unique;
ALTER TABLE public.distributor_inventory DROP CONSTRAINT IF EXISTS distributor_inventory_distributor_id_product_id_variant_id__key;
ALTER TABLE public.inventory_batches DROP CONSTRAINT IF EXISTS inventory_batches_dist_prod_batch_wh_unique;
ALTER TABLE public.inventory_batches DROP CONSTRAINT IF EXISTS inventory_batches_wh_prod_syscode_unique;
ALTER TABLE public.event_stock_items DROP CONSTRAINT IF EXISTS event_stock_items_event_stock_day_id_product_id_key;
ALTER TABLE public.gamification_daily_tracking DROP CONSTRAINT IF EXISTS gamification_daily_tracking_user_id_action_id_tracking_date_key;
ALTER TABLE public.price_book_entries DROP CONSTRAINT IF EXISTS price_book_entries_price_book_id_product_id_variant_id_key;
ALTER TABLE public.user_business_plan_months DROP CONSTRAINT IF EXISTS user_business_plan_months_business_plan_id_month_number_key;
ALTER TABLE public.fy_target_config DROP CONSTRAINT IF EXISTS fy_target_config_fy_year_key;
ALTER TABLE public.distributor_inventory_transactions DROP CONSTRAINT IF EXISTS distributor_inventory_transactions_transaction_type_check;
ALTER TABLE public.approval_config DROP CONSTRAINT IF EXISTS approval_config_approval_mode_check;
ALTER TABLE public.approval_config ADD CONSTRAINT approval_config_approval_mode_check CHECK (approval_mode = ANY (ARRAY['auto'::text, 'manager'::text, 'multi_level'::text, 'specific'::text, 'admin'::text, 'users'::text, 'roles'::text]));
ALTER TABLE public.distributor_inventory_transactions DROP CONSTRAINT IF EXISTS distributor_inventory_transactions_reference_type_check;
ALTER TABLE public.distributor_inventory_transactions ADD CONSTRAINT distributor_inventory_transactions_reference_type_check CHECK (((reference_type IS NULL) OR (reference_type = ANY (ARRAY['primary_order'::text, 'secondary_order'::text, 'retailer_return'::text, 'company_return'::text, 'adjustment'::text, 'opening_stock'::text, 'grn'::text, 'dispatch'::text, 'packing_list'::text, 'stock_transfer'::text]))));
ALTER TABLE public.leaderboard_snapshots DROP CONSTRAINT IF EXISTS leaderboard_snapshots_period_type_check;
ALTER TABLE public.leaderboard_snapshots ADD CONSTRAINT leaderboard_snapshots_period_type_check CHECK ((period_type = ANY (ARRAY['weekly'::text, 'monthly'::text, 'all_time'::text])));
ALTER TABLE public.price_books DROP CONSTRAINT IF EXISTS price_books_target_type_check;
ALTER TABLE public.price_books ADD CONSTRAINT price_books_target_type_check CHECK ((target_type = ANY (ARRAY['distributor'::text, 'retailer'::text, 'both'::text])));
ALTER TABLE public.retailer_visit_logs DROP CONSTRAINT IF EXISTS retailer_visit_logs_action_type_check;
ALTER TABLE public.retailer_visit_logs ADD CONSTRAINT retailer_visit_logs_action_type_check CHECK ((action_type = ANY (ARRAY['order'::text, 'feedback'::text, 'ai'::text, 'phone_order'::text, 'order_submitted'::text, 'checkout'::text, 'no_order'::text, 'analytics'::text, 'view_stock'::text, 'collection_tips'::text, 'payment'::text, 'view_order'::text, 'check_in'::text, 'proceed_to_cart'::text])));
ALTER TABLE public.gamification_points DROP CONSTRAINT IF EXISTS gamification_points_game_id_fkey;
ALTER TABLE public.gamification_points ADD CONSTRAINT gamification_points_game_id_fkey FOREIGN KEY (game_id) REFERENCES gamification_games(id) ON DELETE SET NULL;
ALTER TABLE public.expense_groups DROP CONSTRAINT IF EXISTS expense_groups_ta_type_check;
ALTER TABLE public.expense_groups ADD CONSTRAINT expense_groups_ta_type_check CHECK (ta_type = ANY (ARRAY['fixed'::text, 'from_beat'::text, 'from_gps'::text]));

-- ----------------------------------------------------------------------
-- Links that exist twice: the app cannot look up related records while there are two of them. One of each pair stays.
-- ----------------------------------------------------------------------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.approval_steps'::regclass AND conname = 'approval_steps_approval_request_id_fkey') THEN
    ALTER TABLE public.approval_steps DROP CONSTRAINT IF EXISTS fk_approval_steps_request;
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.leave_applications'::regclass AND conname = 'leave_applications_leave_type_id_fkey') THEN
    ALTER TABLE public.leave_applications DROP CONSTRAINT IF EXISTS fk_leave_applications_leave_type_id;
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.order_items'::regclass AND conname = 'order_items_product_id_fkey') THEN
    ALTER TABLE public.order_items DROP CONSTRAINT IF EXISTS order_items_product_fk;
  END IF;
END $$;

-- ----------------------------------------------------------------------
-- Targets saved twice: the newest entry stays active, the older ones are kept and marked inactive
-- ----------------------------------------------------------------------
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY business_plan_id, month_number ORDER BY created_at DESC, id DESC) AS rn FROM public.user_business_plan_months WHERE is_active
)
UPDATE public.user_business_plan_months m SET is_active = false, deactivated_at = now() FROM ranked r WHERE m.id = r.id AND r.rn > 1;
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY business_plan_id, month_number, product_id ORDER BY created_at DESC, id DESC) AS rn FROM public.user_business_plan_month_products WHERE is_active
)
UPDATE public.user_business_plan_month_products m SET is_active = false, deactivated_at = now() FROM ranked r WHERE m.id = r.id AND r.rn > 1;
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY business_plan_id, product_id ORDER BY created_at DESC, id DESC) AS rn FROM public.user_business_plan_products WHERE is_active
)
UPDATE public.user_business_plan_products m SET is_active = false, deactivated_at = now() FROM ranked r WHERE m.id = r.id AND r.rn > 1;
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY business_plan_id, retailer_id ORDER BY created_at DESC, id DESC) AS rn FROM public.user_business_plan_retailers WHERE is_active
)
UPDATE public.user_business_plan_retailers m SET is_active = false, deactivated_at = now() FROM ranked r WHERE m.id = r.id AND r.rn > 1;
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY business_plan_id, distributor_id ORDER BY created_at DESC, id DESC) AS rn FROM public.user_business_plan_distributors WHERE is_active
)
UPDATE public.user_business_plan_distributors m SET is_active = false, deactivated_at = now() FROM ranked r WHERE m.id = r.id AND r.rn > 1;

-- ----------------------------------------------------------------------
-- Rules on tables that already exist
-- ----------------------------------------------------------------------
SELECT pg_temp.add_rule('public.approval_config', 'approval_config_approval_modes_check', 'CHECK (((approval_modes IS NULL) OR (approval_modes <@ ARRAY[''manager''::text, ''specific''::text, ''admin''::text, ''users''::text, ''roles''::text])))');
SELECT pg_temp.add_rule('public.distributor_saved_addresses', 'distributor_saved_addresses_address_type_check', 'CHECK ((address_type = ANY (ARRAY[''shipping''::text, ''billing''::text, ''both''::text])))');
SELECT pg_temp.add_rule('public.distributors', 'distributors_invoice_identity_source_check', 'CHECK ((invoice_identity_source = ANY (ARRAY[''own''::text, ''company''::text])))');
SELECT pg_temp.add_rule('public.distributors', 'distributors_invoice_template_check', 'CHECK ((invoice_template = ANY (ARRAY[''template1''::text, ''template2''::text, ''template3''::text, ''template4''::text])))');
SELECT pg_temp.add_rule('public.feedback_questions', 'feedback_questions_options_shape', 'CHECK (((options IS NULL) OR (jsonb_typeof(options) = ''array''::text)))');
SELECT pg_temp.add_rule('public.fy_target_config', 'fy_target_config_quantity_basis_check', 'CHECK ((quantity_basis = ANY (ARRAY[''direct''::text, ''derived''::text, ''unset''::text])))');
SELECT pg_temp.add_rule('public.fy_target_config', 'fy_target_config_revenue_basis_check', 'CHECK ((revenue_basis = ANY (ARRAY[''direct''::text, ''derived''::text, ''unset''::text])))');
SELECT pg_temp.add_rule('public.fy_target_config', 'fy_target_config_visits_basis_check', 'CHECK ((visits_basis = ANY (ARRAY[''direct''::text, ''derived''::text, ''unset''::text])))');
SELECT pg_temp.add_rule('public.gamification_actions', 'gamification_actions_cap_scope_check', 'CHECK ((cap_scope = ANY (ARRAY[''none''::text, ''user_day''::text, ''user_month''::text, ''retailer''::text])))');
SELECT pg_temp.add_rule('public.gamification_actions', 'gamification_actions_eligibility_mode_check', 'CHECK ((eligibility_mode = ANY (ARRAY[''all''::text, ''manager''::text, ''territory''::text, ''users''::text])))');
SELECT pg_temp.add_rule('public.gamification_actions', 'gamification_actions_eligibility_rules_shape', 'CHECK (((jsonb_typeof(eligibility_rules) = ''object''::text) AND ((NOT (eligibility_rules ? ''include''::text)) OR (jsonb_typeof((eligibility_rules -> ''include''::text)) = ''array''::text)) AND ((NOT (eligibility_rules ? ''exclude''::text)) OR (jsonb_typeof((eligibility_rules -> ''exclude''::text)) = ''array''::text))))');
SELECT pg_temp.add_rule('public.gamification_actions', 'gamification_actions_expiry_type_check', 'CHECK ((expiry_type = ANY (ARRAY[''days''::text, ''never''::text, ''fy_end''::text])))');
SELECT pg_temp.add_rule('public.gamification_actions', 'gamification_actions_overview_shape', 'CHECK (((jsonb_typeof(overview) = ''object''::text) AND ((NOT (overview ? ''about''::text)) OR (jsonb_typeof((overview -> ''about''::text)) = ''string''::text)) AND ((NOT (overview ? ''steps''::text)) OR (jsonb_typeof((overview -> ''steps''::text)) = ''array''::text)) AND ((NOT (overview ? ''counts''::text)) OR (jsonb_typeof((overview -> ''counts''::text)) = ''array''::text)) AND ((NOT (overview ? ''excludes''::text)) OR (jsonb_typeof((overview -> ''excludes''::text)) = ''array''::text)) AND ((NOT (overview ? ''notes''::text)) OR (jsonb_typeof((overview -> ''notes''::text)) = ''array''::text))))');
SELECT pg_temp.add_rule('public.gamification_points', 'gamification_points_status_check', 'CHECK ((status = ANY (ARRAY[''active''::text, ''expired''::text, ''redeemed''::text, ''reserved''::text, ''reversed''::text])))');
SELECT pg_temp.add_rule('public.gamification_redemptions', 'gamification_redemptions_amount_check', 'CHECK (((points_redeemed > (0)::numeric) AND (voucher_amount >= (0)::numeric)))');
SELECT pg_temp.add_rule('public.gamification_redemptions', 'gamification_redemptions_status_check', 'CHECK ((status = ANY (ARRAY[''pending''::text, ''approved''::text, ''paid''::text, ''rejected''::text, ''cancelled''::text])))');
SELECT pg_temp.add_rule('public.joint_sales_feedback', 'joint_sales_feedback_action_items_status_check', 'CHECK (((action_items_status IS NULL) OR (action_items_status = ANY (ARRAY[''open''::text, ''done''::text, ''dropped''::text]))))');
SELECT pg_temp.add_rule('public.notification_rules', 'notification_rules_ai_complete_chk', 'CHECK (((ai_enabled = false) OR ((ai_dataset_key IS NOT NULL) AND (btrim(COALESCE(ai_prompt, ''''::text)) <> ''''::text))))');
SELECT pg_temp.add_rule('public.notification_rules', 'notification_rules_ai_lookback_chk', 'CHECK (((ai_lookback_days >= 1) AND (ai_lookback_days <= 90)))');
SELECT pg_temp.add_rule('public.notification_rules', 'notification_rules_ai_scope_chk', 'CHECK ((ai_scope = ANY (ARRAY[''actor''::text, ''hierarchy''::text, ''all''::text])))');
SELECT pg_temp.add_rule('public.operations_config', 'operations_config_collection_limit_mode_chk', 'CHECK ((collection_limit_mode = ANY (ARRAY[''block''::text, ''review''::text])))');
SELECT pg_temp.add_rule('public.operations_config', 'operations_config_entry_price_edit_basis_check', 'CHECK ((entry_price_edit_basis = ANY (ARRAY[''incl_gst''::text, ''excl_gst''::text])))');
SELECT pg_temp.add_rule('public.operations_config', 'operations_config_entry_price_edit_direction_check', 'CHECK ((entry_price_edit_direction = ANY (ARRAY[''higher_only''::text, ''both''::text])))');
SELECT pg_temp.add_rule('public.operations_config', 'operations_config_order_limit_mode_chk', 'CHECK ((order_limit_mode = ANY (ARRAY[''block''::text, ''review''::text])))');
SELECT pg_temp.add_rule('public.price_book_entries', 'price_book_entry_not_above_mrp', 'CHECK (((mrp IS NULL) OR (final_price IS NULL) OR (final_price <= mrp)))');
SELECT pg_temp.add_rule('public.price_books', 'price_books_status_check', 'CHECK ((status = ANY (ARRAY[''draft''::text, ''approved''::text, ''active''::text, ''expired''::text])))');
SELECT pg_temp.add_rule('public.primary_orders', 'primary_orders_billing_address_source_check', 'CHECK (((billing_address_source IS NULL) OR (billing_address_source = ANY (ARRAY[''distributor''::text, ''saved''::text, ''custom''::text]))))');
SELECT pg_temp.add_rule('public.primary_orders', 'primary_orders_entry_source_chk', 'CHECK (((entry_source IS NULL) OR (entry_source = ANY (ARRAY[''portal''::text, ''on_behalf''::text]))))');
SELECT pg_temp.add_rule('public.primary_orders', 'primary_orders_review_status_chk', 'CHECK (((review_status IS NULL) OR (review_status = ANY (ARRAY[''pending''::text, ''reviewed''::text, ''disputed''::text]))))');
SELECT pg_temp.add_rule('public.product_schemes', 'product_schemes_applies_to_check', 'CHECK ((applies_to = ANY (ARRAY[''primary''::text, ''secondary''::text, ''both''::text])))');
SELECT pg_temp.add_rule('public.product_schemes', 'product_schemes_discount_gst_mode_check', 'CHECK (((discount_gst_mode IS NULL) OR (discount_gst_mode = ANY (ARRAY[''without_gst''::text, ''with_gst''::text]))))');
SELECT pg_temp.add_rule('public.product_schemes', 'product_schemes_discount_tax_treatment_check', 'CHECK ((discount_tax_treatment = ANY (ARRAY[''inclusive''::text, ''exclusive''::text])))');
SELECT pg_temp.add_rule('public.product_schemes', 'product_schemes_free_product_selection_mode_check', 'CHECK ((free_product_selection_mode = ANY (ARRAY[''fixed''::text, ''user_choice''::text])))');
SELECT pg_temp.add_rule('public.product_schemes', 'product_schemes_free_product_source_check', 'CHECK ((free_product_source = ANY (ARRAY[''catalogue''::text, ''other''::text])))');
SELECT pg_temp.add_rule('public.profiles', 'profiles_account_type_check', 'CHECK ((account_type = ANY (ARRAY[''internal''::text, ''distributor_portal''::text, ''customer_portal''::text, ''influencer_portal''::text])))');
SELECT pg_temp.add_rule('public.vans', 'vans_ownership_type_chk', 'CHECK ((ownership_type = ANY (ARRAY[''owned''::text, ''rented''::text, ''distributor''::text, ''leased''::text])))');
SELECT pg_temp.add_rule('public.visits', 'visits_distributor_type_chk', 'CHECK (((distributor_id IS NULL) OR (COALESCE(visit_type, ''''::text) = ''distributor''::text)))');
SELECT pg_temp.add_rule('public.visits', 'visits_one_subject_chk', 'CHECK (((retailer_id IS NULL) OR (distributor_id IS NULL)))');

-- ----------------------------------------------------------------------
-- Links between tables
-- ----------------------------------------------------------------------
SELECT pg_temp.add_rule('public.activity_tiers', 'activity_tiers_action_id_fkey', 'FOREIGN KEY (action_id) REFERENCES gamification_actions(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.agentic_marketing_runs', 'agentic_marketing_runs_approved_by_fkey', 'FOREIGN KEY (approved_by) REFERENCES auth.users(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.agentic_marketing_runs', 'agentic_marketing_runs_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.agentic_marketing_runs', 'agentic_marketing_runs_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.agentic_marketing_runs', 'agentic_marketing_runs_template_id_fkey', 'FOREIGN KEY (template_id) REFERENCES whatsapp_templates(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.agentic_marketing_settings', 'agentic_marketing_settings_updated_by_fkey', 'FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.beat_design_beats', 'beat_design_beats_run_id_fkey', 'FOREIGN KEY (run_id) REFERENCES beat_design_runs(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.beat_design_stops', 'beat_design_stops_design_beat_id_fkey', 'FOREIGN KEY (design_beat_id) REFERENCES beat_design_beats(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.beat_design_stops', 'beat_design_stops_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.beat_design_stops', 'beat_design_stops_run_id_fkey', 'FOREIGN KEY (run_id) REFERENCES beat_design_runs(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.beat_design_undo', 'beat_design_undo_run_id_fkey', 'FOREIGN KEY (run_id) REFERENCES beat_design_runs(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.credit_notes', 'credit_notes_distributor_id_fkey', 'FOREIGN KEY (distributor_id) REFERENCES distributors(id)');
SELECT pg_temp.add_rule('public.db_health_objects', 'db_health_objects_snapshot_id_fkey', 'FOREIGN KEY (snapshot_id) REFERENCES db_health_snapshots(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.distributor_invoice_settings', 'distributor_invoice_settings_distributor_id_fkey', 'FOREIGN KEY (distributor_id) REFERENCES distributors(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.distributor_invoice_settings', 'distributor_invoice_settings_setting_key_fkey', 'FOREIGN KEY (setting_key) REFERENCES invoice_display_settings(setting_key) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.employee_directory', 'employee_directory_reports_to_directory_id_fkey', 'FOREIGN KEY (reports_to_directory_id) REFERENCES employee_directory(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.employee_market_visits', 'employee_market_visits_employee_id_fkey', 'FOREIGN KEY (employee_id) REFERENCES employee_directory(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.employee_market_visits', 'employee_market_visits_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.employee_market_visits', 'employee_market_visits_territory_id_fkey', 'FOREIGN KEY (territory_id) REFERENCES territories(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.event_stock_items', 'event_stock_items_variant_id_fkey', 'FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.feedback_responses', 'feedback_responses_question_id_fkey', 'FOREIGN KEY (question_id) REFERENCES feedback_questions(id) ON DELETE RESTRICT');
SELECT pg_temp.add_rule('public.gam_points_targets', 'gam_points_targets_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.gamification_condition_fields', 'gamification_condition_fields_trigger_type_fkey', 'FOREIGN KEY (trigger_type) REFERENCES gamification_trigger_catalog(trigger_type) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.gamification_redemptions', 'gamification_redemptions_approved_by_fkey', 'FOREIGN KEY (approved_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.gamification_redemptions', 'gamification_redemptions_paid_by_fkey', 'FOREIGN KEY (paid_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.influencer_referrals', 'influencer_referrals_influencer_id_fkey', 'FOREIGN KEY (influencer_id) REFERENCES influencers(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.influencer_retailer_map', 'influencer_retailer_map_influencer_id_fkey', 'FOREIGN KEY (influencer_id) REFERENCES influencers(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.inst_leads_journey_enrollments', 'inst_leads_journey_enrollments_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.inst_leads_journey_enrollments', 'inst_leads_journey_enrollments_lead_id_fkey', 'FOREIGN KEY (lead_id) REFERENCES inst_leads(id)');
SELECT pg_temp.add_rule('public.inst_leads_journey_excluded_contacts', 'inst_leads_journey_excluded_contacts_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.inst_leads_journey_excluded_contacts', 'inst_leads_journey_excluded_contacts_lead_id_fkey', 'FOREIGN KEY (lead_id) REFERENCES inst_leads(id)');
SELECT pg_temp.add_rule('public.inventory_batches', 'inventory_batches_variant_id_fkey', 'FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE RESTRICT');
SELECT pg_temp.add_rule('public.journey_cost_settings', 'journey_cost_settings_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journey_enrollments', 'journey_enrollments_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journey_enrollments', 'journey_enrollments_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.journey_excluded_contacts', 'journey_excluded_contacts_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journey_excluded_contacts', 'journey_excluded_contacts_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.journey_message_events', 'journey_message_events_journey_message_log_id_fkey', 'FOREIGN KEY (journey_message_log_id) REFERENCES journey_message_log(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journey_message_log', 'journey_message_log_enrollment_id_fkey', 'FOREIGN KEY (enrollment_id) REFERENCES journey_enrollments(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journey_message_log', 'journey_message_log_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journey_message_log', 'journey_message_log_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.journey_meta_ad_links', 'journey_meta_ad_links_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id)');
SELECT pg_temp.add_rule('public.journey_meta_ad_links', 'journey_meta_ad_links_meta_ad_set_row_id_fkey', 'FOREIGN KEY (meta_ad_set_row_id) REFERENCES meta_ad_sets(id)');
SELECT pg_temp.add_rule('public.journey_meta_ad_links', 'journey_meta_ad_links_meta_custom_audience_row_id_fkey', 'FOREIGN KEY (meta_custom_audience_row_id) REFERENCES meta_custom_audiences(id)');
SELECT pg_temp.add_rule('public.journey_relative_fires', 'journey_relative_fires_enrollment_id_fkey', 'FOREIGN KEY (enrollment_id) REFERENCES journey_enrollments(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journey_relative_fires', 'journey_relative_fires_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journey_retry_schedule', 'journey_retry_schedule_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.journey_retry_schedule', 'journey_retry_schedule_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journey_retry_schedule', 'journey_retry_schedule_log_id_fkey', 'FOREIGN KEY (log_id) REFERENCES journey_message_log(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journey_schedules', 'journey_schedules_journey_id_fkey', 'FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.journeys', 'journeys_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.journeys', 'journeys_deleted_by_fkey', 'FOREIGN KEY (deleted_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.marketing_contact_list_view_members', 'marketing_contact_list_view_members_contact_id_fkey', 'FOREIGN KEY (contact_id) REFERENCES marketing_contacts(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.marketing_contact_list_view_members', 'marketing_contact_list_view_members_list_view_id_fkey', 'FOREIGN KEY (list_view_id) REFERENCES marketing_contact_list_views(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.marketing_contacts', 'marketing_contacts_converted_to_retailer_id_fkey', 'FOREIGN KEY (converted_to_retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.marketing_leads_activity_log', 'marketing_leads_activity_log_contact_id_fkey', 'FOREIGN KEY (contact_id) REFERENCES marketing_contacts(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.marketing_leads_activity_log', 'marketing_leads_activity_log_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.meta_ad_accounts', 'meta_ad_accounts_connection_id_fkey', 'FOREIGN KEY (connection_id) REFERENCES meta_connections(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.meta_ad_sets', 'meta_ad_sets_campaign_id_fkey', 'FOREIGN KEY (campaign_id) REFERENCES meta_campaigns(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.meta_ad_sets', 'meta_ad_sets_custom_audience_row_id_fkey', 'FOREIGN KEY (custom_audience_row_id) REFERENCES meta_custom_audiences(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.meta_ads', 'meta_ads_ad_set_id_fkey', 'FOREIGN KEY (ad_set_id) REFERENCES meta_ad_sets(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.meta_api_diagnostic_test_objects', 'meta_api_diagnostic_test_objects_diagnostic_id_fkey', 'FOREIGN KEY (diagnostic_id) REFERENCES meta_api_diagnostics(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.meta_api_diagnostics', 'meta_api_diagnostics_run_by_fkey', 'FOREIGN KEY (run_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.meta_campaigns', 'meta_campaigns_ad_account_id_fkey', 'FOREIGN KEY (ad_account_id) REFERENCES meta_ad_accounts(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.meta_campaigns', 'meta_campaigns_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.meta_connections', 'meta_connections_connected_by_fkey', 'FOREIGN KEY (connected_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.meta_custom_audiences', 'meta_custom_audiences_connection_id_fkey', 'FOREIGN KEY (connection_id) REFERENCES meta_connections(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.meta_custom_audiences', 'meta_custom_audiences_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.meta_lead_forms', 'meta_lead_forms_connection_id_fkey', 'FOREIGN KEY (connection_id) REFERENCES meta_connections(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.meta_lead_forms', 'meta_lead_forms_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.meta_lead_submissions', 'meta_lead_submissions_ad_id_fkey', 'FOREIGN KEY (ad_id) REFERENCES meta_ads(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.meta_organic_posts', 'meta_organic_posts_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.meta_organic_posts', 'meta_organic_posts_page_id_fkey', 'FOREIGN KEY (page_id) REFERENCES meta_pages(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.meta_pages', 'meta_pages_connection_id_fkey', 'FOREIGN KEY (connection_id) REFERENCES meta_connections(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.notification_banner_dismissals', 'notification_banner_dismissals_banner_id_fkey', 'FOREIGN KEY (banner_id) REFERENCES notification_banners(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.notification_banner_dismissals', 'notification_banner_dismissals_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.notification_banners', 'notification_banners_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.notification_rules', 'notification_rules_ai_dataset_key_fkey', 'FOREIGN KEY (ai_dataset_key) REFERENCES reportable_datasets(key) ON UPDATE CASCADE ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.operations_limit_reviews', 'operations_limit_reviews_order_id_fkey', 'FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.order_items', 'order_items_other_free_product_id_fkey', 'FOREIGN KEY (other_free_product_id) REFERENCES scheme_free_products(id)');
SELECT pg_temp.add_rule('public.order_items', 'order_items_price_book_id_fkey', 'FOREIGN KEY (price_book_id) REFERENCES price_books(id)');
SELECT pg_temp.add_rule('public.orders', 'orders_influencer_id_fkey', 'FOREIGN KEY (influencer_id) REFERENCES influencers(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.performance_banner_dismissals', 'performance_banner_dismissals_banner_id_fkey', 'FOREIGN KEY (banner_id) REFERENCES performance_banners(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.performance_banner_dismissals', 'performance_banner_dismissals_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.person_engagement_scores', 'person_engagement_scores_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.price_book_setup_tasks', 'price_book_setup_tasks_owner_user_id_fkey', 'FOREIGN KEY (owner_user_id) REFERENCES profiles(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.price_books', 'price_books_retailer_fk', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.price_books', 'price_books_user_fk', 'FOREIGN KEY (user_id) REFERENCES profiles(id)');
SELECT pg_temp.add_rule('public.primary_order_items', 'primary_order_items_price_book_id_fkey', 'FOREIGN KEY (price_book_id) REFERENCES price_books(id)');
SELECT pg_temp.add_rule('public.primary_order_review_log', 'primary_order_review_log_order_id_fkey', 'FOREIGN KEY (order_id) REFERENCES primary_orders(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.primary_orders', 'primary_orders_billing_saved_address_id_fkey', 'FOREIGN KEY (billing_saved_address_id) REFERENCES distributor_saved_addresses(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.primary_orders', 'primary_orders_influencer_id_fkey', 'FOREIGN KEY (influencer_id) REFERENCES influencers(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.primary_orders', 'primary_orders_on_behalf_visit_id_fkey', 'FOREIGN KEY (on_behalf_visit_id) REFERENCES visits(id)');
SELECT pg_temp.add_rule('public.primary_orders', 'primary_orders_placed_on_behalf_by_fkey', 'FOREIGN KEY (placed_on_behalf_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.primary_orders', 'primary_orders_reviewed_by_fkey', 'FOREIGN KEY (reviewed_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.process_gate_overrides', 'process_gate_overrides_gate_id_fkey', 'FOREIGN KEY (gate_id) REFERENCES process_gates(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.product_price_change_log', 'product_price_change_log_changed_by_fkey', 'FOREIGN KEY (changed_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.product_price_change_log', 'product_price_change_log_product_id_fkey', 'FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.product_schemes', 'product_schemes_free_variant_id_fkey', 'FOREIGN KEY (free_variant_id) REFERENCES product_variants(id)');
SELECT pg_temp.add_rule('public.product_schemes', 'product_schemes_other_free_product_id_fkey', 'FOREIGN KEY (other_free_product_id) REFERENCES scheme_free_products(id)');
SELECT pg_temp.add_rule('public.quickapp_help_logs', 'quickapp_help_logs_article_id_fkey', 'FOREIGN KEY (article_id) REFERENCES quickapp_help_articles(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.rb_report_pins', 'rb_report_pins_report_id_fkey', 'FOREIGN KEY (report_id) REFERENCES rb_saved_reports(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.rb_saved_reports', 'rb_saved_reports_folder_id_fkey', 'FOREIGN KEY (folder_id) REFERENCES rb_report_folders(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.report_definitions', 'report_definitions_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.report_definitions', 'report_definitions_dataset_key_fkey', 'FOREIGN KEY (dataset_key) REFERENCES reportable_datasets(key) ON DELETE RESTRICT');
SELECT pg_temp.add_rule('public.report_delivery_log', 'report_delivery_log_subscription_id_fkey', 'FOREIGN KEY (subscription_id) REFERENCES report_subscriptions(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.report_subscriptions', 'report_subscriptions_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.report_subscriptions', 'report_subscriptions_report_definition_id_fkey', 'FOREIGN KEY (report_definition_id) REFERENCES report_definitions(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.scheme_applications', 'scheme_applications_distributor_id_fkey', 'FOREIGN KEY (distributor_id) REFERENCES distributors(id)');
SELECT pg_temp.add_rule('public.scheme_applications', 'scheme_applications_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.scheme_applications', 'scheme_applications_scheme_id_fkey', 'FOREIGN KEY (scheme_id) REFERENCES product_schemes(id) ON DELETE RESTRICT');
SELECT pg_temp.add_rule('public.scheme_free_product_stock_movements', 'scheme_free_product_stock_movements_scheme_free_product_id_fkey', 'FOREIGN KEY (scheme_free_product_id) REFERENCES scheme_free_products(id)');
SELECT pg_temp.add_rule('public.stock_adjustment_approvals', 'stock_adjustment_approvals_adjustment_id_fkey', 'FOREIGN KEY (adjustment_id) REFERENCES stock_adjustments(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.stock_adjustment_attachments', 'stock_adjustment_attachments_adjustment_id_fkey', 'FOREIGN KEY (adjustment_id) REFERENCES stock_adjustments(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.stock_adjustment_items', 'stock_adjustment_items_adjustment_id_fkey', 'FOREIGN KEY (adjustment_id) REFERENCES stock_adjustments(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.stock_adjustments', 'stock_adjustments_distributor_id_fkey', 'FOREIGN KEY (distributor_id) REFERENCES distributors(id)');
SELECT pg_temp.add_rule('public.stock_adjustments', 'stock_adjustments_reason_id_fkey', 'FOREIGN KEY (reason_id) REFERENCES stock_adjustment_reasons(id)');
SELECT pg_temp.add_rule('public.stock_adjustments', 'stock_adjustments_reversal_of_fkey', 'FOREIGN KEY (reversal_of) REFERENCES stock_adjustments(id)');
SELECT pg_temp.add_rule('public.stock_adjustments', 'stock_adjustments_warehouse_id_fkey', 'FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)');
SELECT pg_temp.add_rule('public.stock_transfer_items', 'stock_transfer_items_transfer_id_fkey', 'FOREIGN KEY (transfer_id) REFERENCES stock_transfers(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.stock_transfer_receipt_items', 'stock_transfer_receipt_items_receipt_id_fkey', 'FOREIGN KEY (receipt_id) REFERENCES stock_transfer_receipts(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.stock_transfer_receipt_items', 'stock_transfer_receipt_items_transfer_item_id_fkey', 'FOREIGN KEY (transfer_item_id) REFERENCES stock_transfer_items(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.stock_transfer_receipts', 'stock_transfer_receipts_transfer_id_fkey', 'FOREIGN KEY (transfer_id) REFERENCES stock_transfers(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.stock_transfer_status_history', 'stock_transfer_status_history_transfer_id_fkey', 'FOREIGN KEY (transfer_id) REFERENCES stock_transfers(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.stock_transfers', 'stock_transfers_dest_warehouse_id_fkey', 'FOREIGN KEY (dest_warehouse_id) REFERENCES warehouses(id)');
SELECT pg_temp.add_rule('public.stock_transfers', 'stock_transfers_distributor_id_fkey', 'FOREIGN KEY (distributor_id) REFERENCES distributors(id)');
SELECT pg_temp.add_rule('public.stock_transfers', 'stock_transfers_source_warehouse_id_fkey', 'FOREIGN KEY (source_warehouse_id) REFERENCES warehouses(id)');
SELECT pg_temp.add_rule('public.support_requests', 'support_requests_influencer_id_fkey', 'FOREIGN KEY (influencer_id) REFERENCES influencers(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.user_distributors', 'user_distributors_distributor_id_fkey', 'FOREIGN KEY (distributor_id) REFERENCES distributors(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.user_distributors', 'user_distributors_user_id_fkey', 'FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.van_day_postings', 'van_day_postings_van_stock_id_fkey', 'FOREIGN KEY (van_stock_id) REFERENCES van_stock(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.van_expenses', 'van_expenses_van_id_fkey', 'FOREIGN KEY (van_id) REFERENCES vans(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.van_odometer_readings', 'van_odometer_readings_van_id_fkey', 'FOREIGN KEY (van_id) REFERENCES vans(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.van_service_schedule', 'van_service_schedule_van_id_fkey', 'FOREIGN KEY (van_id) REFERENCES vans(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.van_stock', 'van_stock_distributor_id_fkey', 'FOREIGN KEY (distributor_id) REFERENCES distributors(id)');
SELECT pg_temp.add_rule('public.van_stock', 'van_stock_warehouse_id_fkey', 'FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)');
SELECT pg_temp.add_rule('public.vans', 'vans_distributor_id_fkey', 'FOREIGN KEY (distributor_id) REFERENCES distributors(id) ON DELETE RESTRICT');
SELECT pg_temp.add_rule('public.visits', 'visits_activity_event_id_fkey', 'FOREIGN KEY (activity_event_id) REFERENCES activity_events(id) ON DELETE SET NULL');
SELECT pg_temp.add_rule('public.visits', 'visits_distributor_id_fkey', 'FOREIGN KEY (distributor_id) REFERENCES distributors(id)');
SELECT pg_temp.add_rule('public.whatsapp_link_clicks', 'whatsapp_link_clicks_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.whatsapp_link_clicks', 'whatsapp_link_clicks_tracked_link_id_fkey', 'FOREIGN KEY (tracked_link_id) REFERENCES whatsapp_tracked_links(id) ON DELETE CASCADE');
SELECT pg_temp.add_rule('public.whatsapp_message_log', 'whatsapp_message_log_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.whatsapp_message_log', 'whatsapp_message_log_sent_by_fkey', 'FOREIGN KEY (sent_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.whatsapp_message_log', 'whatsapp_message_log_template_id_fkey', 'FOREIGN KEY (template_id) REFERENCES whatsapp_templates(id)');
SELECT pg_temp.add_rule('public.whatsapp_messages', 'whatsapp_messages_order_id_fkey', 'FOREIGN KEY (order_id) REFERENCES orders(id)');
SELECT pg_temp.add_rule('public.whatsapp_messages', 'whatsapp_messages_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.whatsapp_requests', 'whatsapp_requests_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.whatsapp_templates', 'whatsapp_templates_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES auth.users(id)');
SELECT pg_temp.add_rule('public.whatsapp_tracked_links', 'whatsapp_tracked_links_journey_message_log_id_fkey', 'FOREIGN KEY (journey_message_log_id) REFERENCES journey_message_log(id)');
SELECT pg_temp.add_rule('public.whatsapp_tracked_links', 'whatsapp_tracked_links_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id)');
SELECT pg_temp.add_rule('public.zoho_sync_log', 'zoho_sync_log_retailer_id_fkey', 'FOREIGN KEY (retailer_id) REFERENCES retailers(id) ON DELETE SET NULL');

-- ----------------------------------------------------------------------
-- Indexes
-- ----------------------------------------------------------------------
DROP INDEX IF EXISTS public.gamification_points_user_action_order_uniq;
CREATE UNIQUE INDEX IF NOT EXISTS gamification_points_user_action_order_uniq ON public.gamification_points USING btree (user_id, action_id, ((metadata ->> 'order_id'::text))) WHERE ((metadata ? 'order_id'::text) AND (NOT (metadata ? 'split_from'::text)));
CREATE INDEX IF NOT EXISTS agentic_marketing_runs_created_by_idx ON public.agentic_marketing_runs USING btree (created_by, created_at DESC);
CREATE INDEX IF NOT EXISTS agentic_marketing_runs_created_idx ON public.agentic_marketing_runs USING btree (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS distributor_inventory_dist_prod_var_wh_uniq ON public.distributor_inventory USING btree (distributor_id, product_id, variant_key, warehouse_id);
CREATE INDEX IF NOT EXISTS distributor_inventory_variant_idx ON public.distributor_inventory USING btree (variant_id) WHERE (variant_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS distributor_invoice_settings_distributor_idx ON public.distributor_invoice_settings USING btree (distributor_id);
CREATE UNIQUE INDEX IF NOT EXISTS distributor_saved_addresses_one_default_per_type ON public.distributor_saved_addresses USING btree (distributor_id, address_type) WHERE is_default;
CREATE INDEX IF NOT EXISTS distributors_live_idx ON public.distributors USING btree (id) WHERE (archived_at IS NULL);
CREATE UNIQUE INDEX IF NOT EXISTS event_stock_audit_rpc_order_product_variant_uniq ON public.event_stock_audit USING btree (order_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE (order_item_id IS NULL);
CREATE UNIQUE INDEX IF NOT EXISTS event_stock_items_day_product_variant_uniq ON public.event_stock_items USING btree (event_stock_day_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS gamification_redemptions_status_requested_idx ON public.gamification_redemptions USING btree (status, requested_at);
CREATE INDEX IF NOT EXISTS gamification_redemptions_user_idx ON public.gamification_redemptions USING btree (user_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS google_ads_audit_created_idx ON public.google_ads_audit_log USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS google_ads_audit_user_idx ON public.google_ads_audit_log USING btree (user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS google_ads_drafts_live_name_idx ON public.google_ads_campaign_drafts USING btree (lower(name)) WHERE (status = ANY (ARRAY['publishing'::text, 'published'::text]));
CREATE INDEX IF NOT EXISTS google_ads_drafts_status_idx ON public.google_ads_campaign_drafts USING btree (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_tiers_action ON public.activity_tiers USING btree (action_id, sort);
CREATE INDEX IF NOT EXISTS idx_bd_beats_run ON public.beat_design_beats USING btree (run_id, seq);
CREATE INDEX IF NOT EXISTS idx_bd_runs_owner ON public.beat_design_runs USING btree (scope_owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bd_stops_retailer ON public.beat_design_stops USING btree (retailer_id);
CREATE INDEX IF NOT EXISTS idx_bd_stops_run ON public.beat_design_stops USING btree (run_id, design_beat_id, stop_no);
CREATE INDEX IF NOT EXISTS idx_beats_updated_at ON public.beats USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_credit_notes_distributor_id ON public.credit_notes USING btree (distributor_id) WHERE (distributor_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_dbho_identity ON public.db_health_objects USING btree (object_type, parent_name, object_name);
CREATE INDEX IF NOT EXISTS idx_dbho_snapshot ON public.db_health_objects USING btree (snapshot_id, object_type);
CREATE INDEX IF NOT EXISTS idx_dbhs_captured_at ON public.db_health_snapshots USING btree (captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_dit_distributor_created ON public.distributor_inventory_transactions USING btree (distributor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dit_distributor_seq ON public.distributor_inventory_transactions USING btree (distributor_id, seq DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dit_idempotency_key ON public.distributor_inventory_transactions USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_dit_stream_asof ON public.distributor_inventory_transactions USING btree (distributor_id, product_id, warehouse_id, created_at DESC, seq DESC) INCLUDE (running_balance, unit);
CREATE INDEX IF NOT EXISTS idx_dit_stream_seq ON public.distributor_inventory_transactions USING btree (distributor_id, product_id, warehouse_id, seq);
CREATE INDEX IF NOT EXISTS idx_dss_lookup ON public.distributor_stock_snapshots USING btree (distributor_id, snapshot_date DESC);
CREATE INDEX IF NOT EXISTS idx_employee_directory_company ON public.employee_directory USING btree (company_id);
CREATE INDEX IF NOT EXISTS idx_employee_directory_reports_to ON public.employee_directory USING btree (reports_to_directory_id);
CREATE INDEX IF NOT EXISTS idx_enabled_units_updated_at ON public.enabled_units USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_exchange_rates_lookup ON public.exchange_rates USING btree (base_currency, quote_currency, effective_date DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_responses_module_user ON public.feedback_responses USING btree (module, user_id, answered_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_responses_question ON public.feedback_responses USING btree (question_id);
CREATE INDEX IF NOT EXISTS idx_feedback_responses_subject ON public.feedback_responses USING btree (subject_table, subject_id);
CREATE INDEX IF NOT EXISTS idx_fleet_log_status ON public.fleet_api_log USING btree (status, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_fleet_log_time ON public.fleet_api_log USING btree (received_at DESC);
CREATE INDEX IF NOT EXISTS idx_gam_condition_fields_trigger ON public.gamification_condition_fields USING btree (trigger_type, display_order);
CREATE INDEX IF NOT EXISTS idx_gam_hist_period ON public.gamification_points_history USING btree (period_key);
CREATE INDEX IF NOT EXISTS idx_gam_hist_user ON public.gamification_points_history USING btree (user_id);
CREATE INDEX IF NOT EXISTS idx_gam_points_user_status ON public.gamification_points USING btree (user_id, status);
CREATE INDEX IF NOT EXISTS idx_gam_redemptions_appr ON public.gamification_redemptions USING btree (approval_request_id);
CREATE INDEX IF NOT EXISTS idx_gam_redemptions_status ON public.gamification_redemptions USING btree (status);
CREATE INDEX IF NOT EXISTS idx_gam_redemptions_user ON public.gamification_redemptions USING btree (user_id);
CREATE INDEX IF NOT EXISTS idx_gamification_points_action_period ON public.gamification_points USING btree (action_id, period_key);
CREATE INDEX IF NOT EXISTS idx_gamification_points_user_status ON public.gamification_points USING btree (user_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_help_articles_keywords ON public.quickapp_help_articles USING gin (keywords);
CREATE INDEX IF NOT EXISTS idx_help_articles_language ON public.quickapp_help_articles USING btree (language);
CREATE INDEX IF NOT EXISTS idx_help_articles_module ON public.quickapp_help_articles USING btree (module);
CREATE INDEX IF NOT EXISTS idx_help_articles_title_trgm ON public.quickapp_help_articles USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_influencer_map_influencer ON public.influencer_retailer_map USING btree (influencer_id);
CREATE INDEX IF NOT EXISTS idx_influencer_map_retailer ON public.influencer_retailer_map USING btree (retailer_id) WHERE active;
CREATE INDEX IF NOT EXISTS idx_influencer_referrals_influencer ON public.influencer_referrals USING btree (influencer_id);
CREATE INDEX IF NOT EXISTS idx_influencers_company ON public.influencers USING btree (company_id);
CREATE INDEX IF NOT EXISTS idx_influencers_phone ON public.influencers USING btree (phone);
CREATE INDEX IF NOT EXISTS idx_influencers_role ON public.influencers USING btree (role);
CREATE INDEX IF NOT EXISTS idx_invoice_gen_fail_order ON public.invoice_generation_failures USING btree (order_id);
CREATE INDEX IF NOT EXISTS idx_invoice_gen_fail_time ON public.invoice_generation_failures USING btree (failed_at DESC);
CREATE INDEX IF NOT EXISTS idx_journey_meta_ad_links_journey ON public.journey_meta_ad_links USING btree (journey_id);
CREATE INDEX IF NOT EXISTS idx_journeys_deleted_at ON public.journeys USING btree (deleted_at) WHERE (deleted_at IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_jsf_mgr_rep_date ON public.joint_sales_feedback USING btree (manager_id, fse_user_id, feedback_date);
CREATE INDEX IF NOT EXISTS idx_marketing_contact_list_views_database_type ON public.marketing_contact_list_views USING btree (database_type);
CREATE INDEX IF NOT EXISTS idx_marketing_contacts_converted_to_retailer_id ON public.marketing_contacts USING btree (converted_to_retailer_id);
CREATE INDEX IF NOT EXISTS idx_marketing_contacts_database_type ON public.marketing_contacts USING btree (database_type);
CREATE INDEX IF NOT EXISTS idx_marketing_contacts_phone ON public.marketing_contacts USING btree (phone);
CREATE INDEX IF NOT EXISTS idx_marketing_contacts_state ON public.marketing_contacts USING btree (state);
CREATE INDEX IF NOT EXISTS idx_marketing_contacts_status ON public.marketing_contacts USING btree (status);
CREATE INDEX IF NOT EXISTS idx_marketing_journey_enrollments_due ON public.marketing_journey_enrollments USING btree (status, next_fire_at);
CREATE INDEX IF NOT EXISTS idx_marketing_journey_enrollments_journey ON public.marketing_journey_enrollments USING btree (journey_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON public.notifications USING btree (user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_items_price_book_id ON public.order_items USING btree (price_book_id) WHERE (price_book_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_orders_influencer ON public.orders USING btree (influencer_id) WHERE (influencer_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_pbe_lookup ON public.price_book_entries USING btree (price_book_id, product_id, variant_id, min_quantity);
CREATE INDEX IF NOT EXISTS idx_pincode_master_lat_long ON public.pincode_master USING btree (latitude, longitude) WHERE ((latitude IS NOT NULL) AND (longitude IS NOT NULL));
CREATE INDEX IF NOT EXISTS idx_po_review_log_order ON public.primary_order_review_log USING btree (order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_price_books_beat ON public.price_books USING btree (beat_id) WHERE (beat_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_price_books_city ON public.price_books USING btree (city) WHERE (city IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_price_books_district ON public.price_books USING btree (district) WHERE (district IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_price_books_resolve ON public.price_books USING btree (currency, is_active, effective_from, effective_to);
CREATE INDEX IF NOT EXISTS idx_price_books_retailer ON public.price_books USING btree (retailer_id) WHERE (retailer_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_price_books_state ON public.price_books USING btree (state) WHERE (state IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_price_books_status ON public.price_books USING btree (status);
CREATE INDEX IF NOT EXISTS idx_primary_order_items_price_book_id ON public.primary_order_items USING btree (price_book_id) WHERE (price_book_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_primary_orders_influencer ON public.primary_orders USING btree (influencer_id) WHERE (influencer_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_primary_orders_on_behalf ON public.primary_orders USING btree (placed_on_behalf_by, order_date) WHERE (placed_on_behalf_by IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_primary_orders_review ON public.primary_orders USING btree (review_status, order_date) WHERE (review_status IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_product_audit_log_entity ON public.product_audit_log USING btree (entity_type, entity_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_product_categories_updated_at ON public.product_categories USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_product_price_change_log_changed_at ON public.product_price_change_log USING btree (changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_product_price_change_log_product_id ON public.product_price_change_log USING btree (product_id);
CREATE INDEX IF NOT EXISTS idx_product_schemes_applies_to ON public.product_schemes USING btree (applies_to, is_active);
CREATE INDEX IF NOT EXISTS idx_product_schemes_updated_at ON public.product_schemes USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_product_uom_mapping_updated_at ON public.product_uom_mapping USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_product_variants_updated_at ON public.product_variants USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_products_is_focused ON public.products USING btree (is_focused) WHERE is_focused;
CREATE INDEX IF NOT EXISTS idx_products_updated_at ON public.products USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_profiles_account_type ON public.profiles USING btree (account_type);
CREATE INDEX IF NOT EXISTS idx_report_delivery_recipient ON public.report_delivery_log USING btree (recipient_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_report_delivery_sub ON public.report_delivery_log USING btree (subscription_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_report_delivery_sub_period_created ON public.report_delivery_log USING btree (subscription_id, period, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_report_subs_recipients ON public.report_subscriptions USING gin (recipient_user_ids);
CREATE INDEX IF NOT EXISTS idx_report_subs_status ON public.report_subscriptions USING btree (status) WHERE (status = 'active'::text);
CREATE INDEX IF NOT EXISTS idx_retailers_route_seq ON public.retailers USING btree (beat_id, route_sequence);
CREATE INDEX IF NOT EXISTS idx_retailers_updated_at ON public.retailers USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_retailers_zoho_contact_id ON public.retailers USING btree (zoho_contact_id) WHERE (zoho_contact_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_retailers_zoho_sync_status ON public.retailers USING btree (zoho_sync_status);
CREATE INDEX IF NOT EXISTS idx_sadj_appr_adj ON public.stock_adjustment_approvals USING btree (adjustment_id);
CREATE INDEX IF NOT EXISTS idx_sadj_att_adj ON public.stock_adjustment_attachments USING btree (adjustment_id);
CREATE INDEX IF NOT EXISTS idx_sadj_date ON public.stock_adjustments USING btree (adjustment_date);
CREATE INDEX IF NOT EXISTS idx_sadj_distributor ON public.stock_adjustments USING btree (distributor_id);
CREATE INDEX IF NOT EXISTS idx_sadj_items_adj ON public.stock_adjustment_items USING btree (adjustment_id);
CREATE INDEX IF NOT EXISTS idx_sadj_items_product ON public.stock_adjustment_items USING btree (product_id);
CREATE INDEX IF NOT EXISTS idx_sadj_reason ON public.stock_adjustments USING btree (reason_id);
CREATE INDEX IF NOT EXISTS idx_sadj_status ON public.stock_adjustments USING btree (distributor_id, status);
CREATE INDEX IF NOT EXISTS idx_sadj_warehouse ON public.stock_adjustments USING btree (warehouse_id);
CREATE INDEX IF NOT EXISTS idx_st_dest_wh ON public.stock_transfers USING btree (dest_warehouse_id);
CREATE INDEX IF NOT EXISTS idx_st_dispatched_at ON public.stock_transfers USING btree (dispatched_at DESC) WHERE (dispatched_at IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_st_distributor ON public.stock_transfers USING btree (distributor_id);
CREATE INDEX IF NOT EXISTS idx_st_open ON public.stock_transfers USING btree (distributor_id, status) WHERE (status = ANY (ARRAY['dispatched'::text, 'partially_received'::text]));
CREATE INDEX IF NOT EXISTS idx_st_raised_at ON public.stock_transfers USING btree (raised_at DESC);
CREATE INDEX IF NOT EXISTS idx_st_source_wh ON public.stock_transfers USING btree (source_warehouse_id);
CREATE INDEX IF NOT EXISTS idx_st_status ON public.stock_transfers USING btree (status);
CREATE INDEX IF NOT EXISTS idx_sth_transfer ON public.stock_transfer_status_history USING btree (transfer_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_sti_product ON public.stock_transfer_items USING btree (product_id);
CREATE INDEX IF NOT EXISTS idx_sti_transfer ON public.stock_transfer_items USING btree (transfer_id);
CREATE INDEX IF NOT EXISTS idx_str_transfer ON public.stock_transfer_receipts USING btree (transfer_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_stri_item ON public.stock_transfer_receipt_items USING btree (transfer_item_id);
CREATE INDEX IF NOT EXISTS idx_stri_receipt ON public.stock_transfer_receipt_items USING btree (receipt_id);
CREATE INDEX IF NOT EXISTS idx_sync_deletions_deleted_at ON public.sync_deletions USING btree (deleted_at);
CREATE INDEX IF NOT EXISTS idx_tax_components_updated_at ON public.tax_components USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_tax_masters_updated_at ON public.tax_masters USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_tier_awards_entity ON public.loyalty_tier_awards USING btree (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_uom_master_updated_at ON public.uom_master USING btree (updated_at);
CREATE INDEX IF NOT EXISTS idx_van_expenses_category ON public.van_expenses USING btree (category, expense_date);
CREATE INDEX IF NOT EXISTS idx_van_expenses_van_date ON public.van_expenses USING btree (van_id, expense_date);
CREATE INDEX IF NOT EXISTS idx_van_odo_van_time ON public.van_odometer_readings USING btree (van_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_van_service_van ON public.van_service_schedule USING btree (van_id);
CREATE INDEX IF NOT EXISTS idx_visits_activity_event_id ON public.visits USING btree (activity_event_id) WHERE (activity_event_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_visits_distributor_date ON public.visits USING btree (distributor_id, planned_date) WHERE (distributor_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_visits_user_date_distributor ON public.visits USING btree (user_id, planned_date) WHERE (distributor_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_zoho_sync_log_created ON public.zoho_sync_log USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_zoho_sync_log_retailer ON public.zoho_sync_log USING btree (retailer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS inst_leads_journey_enrollments_due_idx ON public.inst_leads_journey_enrollments USING btree (status, next_fire_at);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_batches_dist_prod_var_batch_wh_uniq ON public.inventory_batches USING btree (distributor_id, product_id, variant_key, batch_no, warehouse_id);
CREATE INDEX IF NOT EXISTS inventory_batches_variant_idx ON public.inventory_batches USING btree (variant_id) WHERE (variant_id IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_batches_wh_prod_var_syscode_uniq ON public.inventory_batches USING btree (warehouse_id, product_id, variant_key, system_batch_code);
CREATE INDEX IF NOT EXISTS journey_retry_schedule_due_idx ON public.journey_retry_schedule USING btree (status, scheduled_for);
CREATE INDEX IF NOT EXISTS marketing_contact_list_view_members_contact_idx ON public.marketing_contact_list_view_members USING btree (contact_id);
CREATE INDEX IF NOT EXISTS marketing_contact_list_view_members_list_view_idx ON public.marketing_contact_list_view_members USING btree (list_view_id);
CREATE INDEX IF NOT EXISTS marketing_leads_activity_log_contact_id_idx ON public.marketing_leads_activity_log USING btree (contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS meta_lead_submissions_ad_idx ON public.meta_lead_submissions USING btree (ad_id);
CREATE INDEX IF NOT EXISTS meta_lead_submissions_form_idx ON public.meta_lead_submissions USING btree (form_external_id);
CREATE INDEX IF NOT EXISTS notification_ai_log_created_idx ON public.notification_ai_log USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS notification_ai_log_notification_idx ON public.notification_ai_log USING btree (notification_id);
CREATE INDEX IF NOT EXISTS notification_banners_live_idx ON public.notification_banners USING btree (is_active, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS operations_limit_reviews_created_idx ON public.operations_limit_reviews USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS operations_limit_reviews_status_idx ON public.operations_limit_reviews USING btree (review_status, created_at DESC);
CREATE INDEX IF NOT EXISTS pbe_audit_book_idx ON public.price_book_entry_audit USING btree (price_book_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS pbe_audit_entry_idx ON public.price_book_entry_audit USING btree (entry_id);
CREATE INDEX IF NOT EXISTS performance_banners_live_idx ON public.performance_banners USING btree (is_active, starts_at, ends_at);
CREATE UNIQUE INDEX IF NOT EXISTS price_book_entries_unique_slab ON public.price_book_entries USING btree (price_book_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(uom_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(min_quantity, 1));
CREATE INDEX IF NOT EXISTS price_book_setup_tasks_status_idx ON public.price_book_setup_tasks USING btree (status);
CREATE UNIQUE INDEX IF NOT EXISTS price_books_code_unique ON public.price_books USING btree (lower(code)) WHERE (code IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS price_books_one_auto_standard ON public.price_books USING btree (is_auto_standard) WHERE is_auto_standard;
CREATE INDEX IF NOT EXISTS process_gate_overrides_gate_idx ON public.process_gate_overrides USING btree (gate_id);
CREATE UNIQUE INDEX IF NOT EXISTS process_gate_overrides_uniq ON public.process_gate_overrides USING btree (gate_id, scope_type, COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(scope_key, ''::text));
CREATE INDEX IF NOT EXISTS product_scheme_audit_created_idx ON public.product_scheme_audit USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS product_scheme_audit_scheme_idx ON public.product_scheme_audit USING btree (scheme_id, created_at DESC);
CREATE INDEX IF NOT EXISTS report_delivery_claims_claimed_idx ON public.report_delivery_claims USING btree (claimed_at DESC);
CREATE INDEX IF NOT EXISTS retailer_merge_log_source_idx ON public.retailer_merge_log USING btree (source_id);
CREATE INDEX IF NOT EXISTS retailer_merge_log_target_idx ON public.retailer_merge_log USING btree (target_id);
CREATE INDEX IF NOT EXISTS scheme_applications_by_retailer ON public.scheme_applications USING btree (retailer_id, scheme_id) WHERE (retailer_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS scheme_applications_by_scheme ON public.scheme_applications USING btree (scheme_id, status, applied_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS scheme_applications_idempotency ON public.scheme_applications USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS scheme_applications_unique_per_line ON public.scheme_applications USING btree (order_id, scheme_id, COALESCE(order_item_id, '00000000-0000-0000-0000-000000000000'::uuid));
-- One answer per question. It covers the whole table, otherwise the app cannot save answers to custom questions.
CREATE UNIQUE INDEX IF NOT EXISTS uq_feedback_responses_one_per_question ON public.feedback_responses USING btree (subject_table, subject_id, question_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_gam_tracking_user_action_period ON public.gamification_daily_tracking USING btree (user_id, action_id, period_key, COALESCE(retailer_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE UNIQUE INDEX IF NOT EXISTS uq_ubpd_active ON public.user_business_plan_distributors USING btree (business_plan_id, distributor_id) WHERE is_active;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ubpm_active ON public.user_business_plan_months USING btree (business_plan_id, month_number) WHERE is_active;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ubpmp_active ON public.user_business_plan_month_products USING btree (business_plan_id, month_number, product_id) WHERE is_active;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ubpp_active ON public.user_business_plan_products USING btree (business_plan_id, product_id) WHERE is_active;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ubpr_active ON public.user_business_plan_retailers USING btree (business_plan_id, retailer_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS user_distributors_distributor_idx ON public.user_distributors USING btree (distributor_id);
CREATE UNIQUE INDEX IF NOT EXISTS user_distributors_one_primary ON public.user_distributors USING btree (user_id) WHERE (is_primary AND is_active);
CREATE INDEX IF NOT EXISTS user_distributors_user_idx ON public.user_distributors USING btree (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_gam_points_target_tier_once ON public.gamification_points USING btree (action_id, user_id, period_key, ((metadata ->> 'tier_threshold'::text))) WHERE ((reference_type = 'target_tier'::text) AND (NOT (metadata ? 'split_from'::text)));
CREATE UNIQUE INDEX IF NOT EXISTS ux_gam_points_visit_tier_once ON public.gamification_points USING btree (action_id, user_id, period_key, ((metadata ->> 'tier_threshold'::text))) WHERE ((reference_type = 'visit_tier'::text) AND (NOT (metadata ? 'split_from'::text)));
CREATE UNIQUE INDEX IF NOT EXISTS ux_vans_device_id ON public.vans USING btree (device_id) WHERE (device_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS van_settlement_log_van_stock_idx ON public.van_settlement_log USING btree (van_stock_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS van_stock_challan_number_key ON public.van_stock USING btree (challan_number) WHERE (challan_number IS NOT NULL);
COMMIT;
