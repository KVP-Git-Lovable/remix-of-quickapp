-- Staging sync, part 3: views, triggers, access rules and storage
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
  IF to_regprocedure('public.gam_award_event(uuid,text,text,uuid,uuid,jsonb,boolean)') IS NULL OR to_regprocedure('public.lookup_pincode(text)') IS NULL THEN
    RAISE EXCEPTION 'Run the earlier parts of the staging sync first. Nothing was changed.';
  END IF;
END $$;


-- ----------------------------------------------------------------------
-- Views
-- ----------------------------------------------------------------------
CREATE OR REPLACE VIEW public.zoho_sync_readiness AS
WITH dup AS (
         SELECT lower(btrim(retailers.name)) AS k
           FROM retailers
          GROUP BY (lower(btrim(retailers.name)))
         HAVING (count(*) > 1)
        )
 SELECT r.id,
    r.name,
    r.state,
    r.city,
    r.pincode,
    r.phone,
    r.email,
    r.gst_number,
    r.currency,
    r.zoho_contact_id,
    r.zoho_sync_status,
        CASE
            WHEN (NOT r.zoho_sync_enabled) THEN 'not enabled for sync (pilot gate)'::text
            WHEN ((r.name IS NULL) OR (btrim(r.name) = ''::text)) THEN 'missing name'::text
            WHEN (d.k IS NOT NULL) THEN 'duplicate contact name'::text
            WHEN ((r.gst_number IS NOT NULL) AND (btrim(r.gst_number) <> ''::text) AND (length(btrim(r.gst_number)) <> 15)) THEN 'invalid GST format'::text
            ELSE NULL::text
        END AS blocker,
    (r.zoho_sync_enabled AND (r.name IS NOT NULL) AND (btrim(r.name) <> ''::text) AND (d.k IS NULL) AND ((r.gst_number IS NULL) OR (btrim(r.gst_number) = ''::text) OR (length(btrim(r.gst_number)) = 15))) AS is_ready,
        CASE
            WHEN ((r.gst_number IS NOT NULL) AND (length(btrim(r.gst_number)) = 15)) THEN 'business_gst'::text
            ELSE 'consumer'::text
        END AS gst_treatment,
    COALESCE(r.currency, 'INR'::text) AS currency_code,
    r.zoho_sync_enabled
   FROM (retailers r
     LEFT JOIN dup d ON ((d.k = lower(btrim(r.name)))));
CREATE OR REPLACE VIEW public.zoho_tax_sync_readiness AS
SELECT id,
    name,
    total_rate,
    zoho_tax_id,
    zoho_sync_status,
        CASE
            WHEN (NOT zoho_sync_enabled) THEN 'not enabled for sync'::text
            WHEN (NOT is_active) THEN 'inactive tax'::text
            WHEN ((name IS NULL) OR (btrim(name) = ''::text)) THEN 'missing name'::text
            WHEN ((total_rate IS NULL) OR (total_rate < (0)::numeric)) THEN 'missing/invalid total_rate'::text
            ELSE NULL::text
        END AS blocker,
    (zoho_sync_enabled AND is_active AND (name IS NOT NULL) AND (btrim(name) <> ''::text) AND (total_rate IS NOT NULL) AND (total_rate >= (0)::numeric)) AS is_ready
   FROM tax_masters t;
CREATE OR REPLACE VIEW public.zoho_item_sync_readiness AS
SELECT id,
    name,
    sku,
    rate,
    zoho_item_id,
    zoho_sync_status,
        CASE
            WHEN (NOT zoho_sync_enabled) THEN 'not enabled for sync'::text
            WHEN (NOT is_active) THEN 'inactive product'::text
            WHEN ((name IS NULL) OR (btrim(name) = ''::text)) THEN 'missing name'::text
            WHEN ((rate IS NULL) OR (rate < (0)::numeric)) THEN 'missing/invalid rate'::text
            ELSE NULL::text
        END AS blocker,
    (zoho_sync_enabled AND is_active AND (name IS NOT NULL) AND (btrim(name) <> ''::text) AND (rate IS NOT NULL) AND (rate >= (0)::numeric)) AS is_ready
   FROM products p;
CREATE OR REPLACE VIEW public.zoho_pricelist_sync_readiness AS
SELECT id,
    name,
    zoho_pricebook_id,
    zoho_sync_status,
    ( SELECT count(*) AS count
           FROM (price_book_entries pbe
             JOIN products pr ON ((pr.id = pbe.product_id)))
          WHERE ((pbe.price_book_id = pb.id) AND pbe.is_active AND (pr.zoho_item_id IS NOT NULL))) AS synced_item_entries,
        CASE
            WHEN (NOT zoho_sync_enabled) THEN 'not enabled for sync'::text
            WHEN (NOT is_active) THEN 'inactive price book'::text
            WHEN ((name IS NULL) OR (btrim(name) = ''::text)) THEN 'missing name'::text
            WHEN (NOT (EXISTS ( SELECT 1
               FROM (price_book_entries pbe
                 JOIN products pr ON ((pr.id = pbe.product_id)))
              WHERE ((pbe.price_book_id = pb.id) AND pbe.is_active AND (pr.zoho_item_id IS NOT NULL))))) THEN 'no entries with a Zoho-synced product yet'::text
            ELSE NULL::text
        END AS blocker,
    (zoho_sync_enabled AND is_active AND (name IS NOT NULL) AND (btrim(name) <> ''::text) AND (EXISTS ( SELECT 1
           FROM (price_book_entries pbe
             JOIN products pr ON ((pr.id = pbe.product_id)))
          WHERE ((pbe.price_book_id = pb.id) AND pbe.is_active AND (pr.zoho_item_id IS NOT NULL))))) AS is_ready
   FROM price_books pb;
CREATE OR REPLACE VIEW public.v_loyalty_status AS
WITH cfg AS (
         SELECT loyalty_tier_config.entity_type,
            loyalty_tier_config.points_basis,
            loyalty_tier_config.evaluation_period,
            loyalty_tier_config.value_per_point,
            loyalty_tier_config.protect_from_reset,
            loyalty_tier_config.allow_demotion,
            loyalty_tier_config.updated_at
           FROM loyalty_tier_config
        ), bounds AS (
         SELECT c.entity_type,
            c.points_basis,
            c.evaluation_period,
            c.value_per_point,
            c.protect_from_reset,
            c.allow_demotion,
            b.period_key,
            b.period_start,
            b.period_end
           FROM cfg c,
            LATERAL loyalty_period_bounds(c.evaluation_period) b(period_key, period_start, period_end)
        ), retailer_pts AS (
         SELECT 'retailer'::text AS entity_type,
            r_1.id AS entity_id,
            r_1.name AS entity_name,
            r_1.owner_id,
            COALESCE(sum(p.points) FILTER (WHERE ((p.earned_at >= b.period_start) AND (p.earned_at < b.period_end))), (0)::numeric) AS period_points,
            COALESCE(sum(p.points), (0)::numeric) AS lifetime_points,
            b.period_key
           FROM ((retailers r_1
             CROSS JOIN ( SELECT bounds.entity_type,
                    bounds.points_basis,
                    bounds.evaluation_period,
                    bounds.value_per_point,
                    bounds.protect_from_reset,
                    bounds.allow_demotion,
                    bounds.period_key,
                    bounds.period_start,
                    bounds.period_end
                   FROM bounds
                  WHERE (bounds.entity_type = 'retailer'::text)) b)
             LEFT JOIN retailer_loyalty_points p ON ((p.retailer_id = r_1.id)))
          GROUP BY r_1.id, r_1.name, r_1.owner_id, b.period_key
        ), distributor_pts AS (
         SELECT 'distributor'::text AS entity_type,
            d.id AS entity_id,
            d.name AS entity_name,
            NULL::uuid AS owner_id,
            floor((COALESCE(sum(o.total_amount) FILTER (WHERE ((o.order_date >= (b.period_start)::date) AND (o.order_date < (b.period_end)::date) AND (o.status = 'confirmed'::text))), (0)::numeric) / NULLIF(b.value_per_point, (0)::numeric))) AS period_points,
            floor((COALESCE(sum(o.total_amount) FILTER (WHERE (o.status = 'confirmed'::text)), (0)::numeric) / NULLIF(b.value_per_point, (0)::numeric))) AS lifetime_points,
            b.period_key
           FROM ((distributors d
             CROSS JOIN ( SELECT bounds.entity_type,
                    bounds.points_basis,
                    bounds.evaluation_period,
                    bounds.value_per_point,
                    bounds.protect_from_reset,
                    bounds.allow_demotion,
                    bounds.period_key,
                    bounds.period_start,
                    bounds.period_end
                   FROM bounds
                  WHERE (bounds.entity_type = 'distributor'::text)) b)
             LEFT JOIN orders o ON ((o.distributor_id = d.id)))
          GROUP BY d.id, d.name, b.period_key, b.value_per_point
        ), all_pts AS (
         SELECT retailer_pts.entity_type,
            retailer_pts.entity_id,
            retailer_pts.entity_name,
            retailer_pts.owner_id,
            retailer_pts.period_points,
            retailer_pts.lifetime_points,
            retailer_pts.period_key
           FROM retailer_pts
        UNION ALL
         SELECT distributor_pts.entity_type,
            distributor_pts.entity_id,
            distributor_pts.entity_name,
            distributor_pts.owner_id,
            distributor_pts.period_points,
            distributor_pts.lifetime_points,
            distributor_pts.period_key
           FROM distributor_pts
        ), current_tier AS (
         SELECT a.entity_type,
            a.entity_id,
            a.entity_name,
            a.owner_id,
            a.period_points,
            a.lifetime_points,
            a.period_key,
            t.tier_name,
            t.sort_order AS tier_rank
           FROM (all_pts a
             LEFT JOIN retailer_loyalty_tiers t ON (((t.entity_type = a.entity_type) AND t.is_active AND (a.period_points >= t.min_points) AND ((t.max_points IS NULL) OR (a.period_points < t.max_points)))))
        ), best AS (
         SELECT w.entity_type,
            w.entity_id,
            w.tier_name,
            w.tier_rank,
            w.achieved_at,
            row_number() OVER (PARTITION BY w.entity_type, w.entity_id ORDER BY w.tier_rank DESC) AS rn
           FROM loyalty_tier_awards w
        ), resolved AS (
         SELECT c.entity_type,
            c.entity_id,
            c.entity_name,
            c.owner_id,
            c.period_points,
            c.lifetime_points,
            c.period_key,
            c.tier_name,
            c.tier_rank,
            cfg.evaluation_period,
            cfg.points_basis,
            cfg.protect_from_reset,
            cfg.allow_demotion,
            b.tier_name AS best_tier_ever,
            b.achieved_at AS best_tier_at,
            COALESCE(
                CASE
                    WHEN ((cfg.protect_from_reset OR (NOT cfg.allow_demotion)) AND (COALESCE(b.tier_rank, 0) > COALESCE(c.tier_rank, 0))) THEN b.tier_name
                    ELSE c.tier_name
                END, c.tier_name, b.tier_name) AS effective_tier
           FROM ((current_tier c
             JOIN cfg ON ((cfg.entity_type = c.entity_type)))
             LEFT JOIN best b ON (((b.entity_type = c.entity_type) AND (b.entity_id = c.entity_id) AND (b.rn = 1))))
        )
 SELECT r.entity_type,
    r.entity_id,
    r.entity_name,
    r.owner_id,
    pr.full_name AS assigned_user,
    r.period_points,
    r.lifetime_points,
    r.period_key,
    r.evaluation_period,
    r.points_basis,
    r.protect_from_reset,
    r.allow_demotion,
    r.tier_name AS period_tier,
    r.best_tier_ever,
    r.best_tier_at,
    r.effective_tier,
    eff.colour AS tier_colour,
    eff.icon AS tier_icon,
    eff.benefits AS tier_benefits,
    eff.sort_order AS tier_rank,
    nx.tier_name AS next_tier,
    nx.min_points AS next_tier_at,
    GREATEST((nx.min_points - r.period_points), (0)::numeric) AS points_to_next
   FROM (((resolved r
     LEFT JOIN profiles pr ON ((pr.id = r.owner_id)))
     LEFT JOIN retailer_loyalty_tiers eff ON (((eff.entity_type = r.entity_type) AND (eff.tier_name = r.effective_tier))))
     LEFT JOIN LATERAL ( SELECT n.tier_name,
            n.min_points
           FROM retailer_loyalty_tiers n
          WHERE ((n.entity_type = r.entity_type) AND n.is_active AND (n.min_points > r.period_points))
          ORDER BY n.min_points
         LIMIT 1) nx ON (true));
CREATE OR REPLACE VIEW public.v_retailer_loyalty_status AS
SELECT s.entity_id AS retailer_id,
    s.entity_name AS retailer_name,
    r.beat_name,
    s.owner_id,
    s.assigned_user,
    s.lifetime_points,
    s.period_points,
    COALESCE(g.redeemed, (0)::bigint) AS points_redeemed,
    (s.lifetime_points - (COALESCE(g.redeemed, (0)::bigint))::numeric) AS points_balance,
    s.effective_tier AS tier_name,
    s.tier_colour,
    s.tier_icon,
    s.tier_benefits,
    s.tier_rank,
    s.next_tier,
    s.next_tier_at,
    s.points_to_next
   FROM ((v_loyalty_status s
     JOIN retailers r ON ((r.id = s.entity_id)))
     LEFT JOIN LATERAL ( SELECT sum(x.points_redeemed) AS redeemed
           FROM retailer_gift_redemptions x
          WHERE ((x.retailer_id = s.entity_id) AND (x.status = ANY (ARRAY['approved'::text, 'fulfilled'::text, 'completed'::text])))) g ON (true))
  WHERE (s.entity_type = 'retailer'::text);
CREATE OR REPLACE VIEW public.v_loyalty_retailer_overview AS
WITH conv AS (
         SELECT COALESCE(max(retailer_loyalty_programs.points_to_rupee_conversion), (10)::numeric) AS pts_per_rupee
           FROM retailer_loyalty_programs
          WHERE retailer_loyalty_programs.is_active
        ), sales AS (
         SELECT o.retailer_id,
            count(*) AS orders,
            COALESCE(sum(o.total_amount), (0)::numeric) AS revenue,
            min(o.order_date) AS first_order,
            max(o.order_date) AS last_order
           FROM orders o
          WHERE ((o.status = 'confirmed'::text) AND (o.retailer_id IS NOT NULL))
          GROUP BY o.retailer_id
        ), pts AS (
         SELECT p_1.retailer_id,
            COALESCE(sum(p_1.points), (0)::numeric) AS points_earned,
            count(*) AS award_count,
            max(p_1.earned_at) AS last_earned
           FROM retailer_loyalty_points p_1
          GROUP BY p_1.retailer_id
        ), gifts AS (
         SELECT g_1.retailer_id,
            count(*) AS gift_requests,
            count(*) FILTER (WHERE (g_1.status = ANY (ARRAY['approved'::text, 'fulfilled'::text, 'completed'::text]))) AS gifts_given,
            COALESCE(sum(g_1.points_redeemed) FILTER (WHERE (g_1.status = ANY (ARRAY['approved'::text, 'fulfilled'::text, 'completed'::text]))), (0)::bigint) AS points_redeemed
           FROM retailer_gift_redemptions g_1
          GROUP BY g_1.retailer_id
        ), subs AS (
         SELECT s_1.retailer_id,
            count(*) FILTER (WHERE (s_1.status = 'active'::text)) AS active_subscriptions
           FROM retailer_gift_subscriptions s_1
          GROUP BY s_1.retailer_id
        )
 SELECT r.id AS retailer_id,
    r.name AS retailer_name,
    r.phone,
    r.city,
    r.category,
    r.status,
    r.beat_name,
    r.owner_id,
    pr.full_name AS assigned_user,
    pr.designation AS assigned_user_role,
    COALESCE(s.orders, (0)::bigint) AS orders,
    COALESCE(s.revenue, (0)::numeric) AS revenue,
    s.first_order,
    s.last_order,
    COALESCE(p.points_earned, (0)::numeric) AS points_earned,
    COALESCE(p.award_count, (0)::bigint) AS award_count,
    p.last_earned,
    COALESCE(g.points_redeemed, (0)::bigint) AS points_redeemed,
    (COALESCE(p.points_earned, (0)::numeric) - (COALESCE(g.points_redeemed, (0)::bigint))::numeric) AS points_balance,
    COALESCE(g.gift_requests, (0)::bigint) AS gift_requests,
    COALESCE(g.gifts_given, (0)::bigint) AS gifts_given,
    COALESCE(sb.active_subscriptions, (0)::bigint) AS active_subscriptions,
    round((COALESCE(p.points_earned, (0)::numeric) / NULLIF(c.pts_per_rupee, (0)::numeric)), 2) AS points_value_rs,
        CASE
            WHEN (COALESCE(s.revenue, (0)::numeric) > (0)::numeric) THEN round((((100)::numeric * (COALESCE(p.points_earned, (0)::numeric) / NULLIF(c.pts_per_rupee, (0)::numeric))) / s.revenue), 2)
            ELSE NULL::numeric
        END AS loyalty_cost_pct,
    st.effective_tier AS tier_name,
    st.tier_colour,
    st.tier_icon,
    st.tier_rank,
    st.next_tier,
    st.points_to_next
   FROM (((((((retailers r
     CROSS JOIN conv c)
     LEFT JOIN sales s ON ((s.retailer_id = r.id)))
     LEFT JOIN pts p ON ((p.retailer_id = r.id)))
     LEFT JOIN gifts g ON ((g.retailer_id = r.id)))
     LEFT JOIN subs sb ON ((sb.retailer_id = r.id)))
     LEFT JOIN profiles pr ON ((pr.id = r.owner_id)))
     LEFT JOIN v_loyalty_status st ON (((st.entity_type = 'retailer'::text) AND (st.entity_id = r.id))));

-- ----------------------------------------------------------------------
-- Triggers
-- ----------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_activity_tiers_updated_at ON public.activity_tiers;
CREATE TRIGGER trg_activity_tiers_updated_at BEFORE UPDATE ON public.activity_tiers FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS agentic_marketing_runs_updated_at ON public.agentic_marketing_runs;
CREATE TRIGGER agentic_marketing_runs_updated_at BEFORE UPDATE ON public.agentic_marketing_runs FOR EACH ROW EXECUTE FUNCTION agentic_marketing_set_updated_at();
DROP TRIGGER IF EXISTS ai_pitch_feedback_updated ON public.ai_pitch_feedback;
CREATE TRIGGER ai_pitch_feedback_updated BEFORE UPDATE ON public.ai_pitch_feedback FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS ai_pitch_feedback_validate ON public.ai_pitch_feedback;
CREATE TRIGGER ai_pitch_feedback_validate BEFORE INSERT OR UPDATE ON public.ai_pitch_feedback FOR EACH ROW EXECUTE FUNCTION validate_ai_pitch_feedback();
DROP TRIGGER IF EXISTS trg_gam_redemption_approval_complete ON public.approval_requests;
CREATE TRIGGER trg_gam_redemption_approval_complete AFTER UPDATE OF status ON public.approval_requests FOR EACH ROW EXECUTE FUNCTION tg_gam_redemption_approval_complete();
DROP TRIGGER IF EXISTS trg_attendance_compute_hours ON public.attendance;
CREATE TRIGGER trg_attendance_compute_hours BEFORE INSERT OR UPDATE OF check_in_time, check_out_time ON public.attendance FOR EACH ROW EXECUTE FUNCTION tg_attendance_compute_hours();
DROP TRIGGER IF EXISTS trg_notification_attendance ON public.attendance;
CREATE TRIGGER trg_notification_attendance AFTER INSERT OR UPDATE OF check_out_time ON public.attendance FOR EACH ROW EXECUTE FUNCTION trigger_notification_attendance();
DROP TRIGGER IF EXISTS trg_beats_autofill_owner ON public.beats;
CREATE TRIGGER trg_beats_autofill_owner BEFORE INSERT ON public.beats FOR EACH ROW EXECUTE FUNCTION beats_autofill_owner();
DROP TRIGGER IF EXISTS trg_beats_enforce_name_length ON public.beats;
CREATE TRIGGER trg_beats_enforce_name_length BEFORE INSERT OR UPDATE ON public.beats FOR EACH ROW EXECUTE FUNCTION beats_enforce_name_length();
DROP TRIGGER IF EXISTS trg_syncdel_beats ON public.beats;
CREATE TRIGGER trg_syncdel_beats AFTER DELETE ON public.beats FOR EACH ROW EXECUTE FUNCTION track_sync_deletion();
DROP TRIGGER IF EXISTS update_competency_calculation_runs_updated_at ON public.competency_calculation_runs;
CREATE TRIGGER update_competency_calculation_runs_updated_at BEFORE UPDATE ON public.competency_calculation_runs FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.credit_ledger;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.credit_ledger FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.credit_note_items;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.credit_note_items FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.credit_notes;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.credit_notes FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.delivery_challan_items;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.delivery_challan_items FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_one_active_book_per_target_type ON public.distributor_price_books;
CREATE TRIGGER trg_one_active_book_per_target_type BEFORE INSERT OR UPDATE ON public.distributor_price_books FOR EACH ROW EXECUTE FUNCTION tg_one_active_book_per_target_type();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.distributor_return_items;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.distributor_return_items FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS guard_distributor_branding ON public.distributors;
CREATE TRIGGER guard_distributor_branding BEFORE UPDATE ON public.distributors FOR EACH ROW EXECUTE FUNCTION guard_distributor_branding_columns();
DROP TRIGGER IF EXISTS trg_distributors_mirror_level ON public.distributors;
CREATE TRIGGER trg_distributors_mirror_level BEFORE INSERT OR UPDATE OF type_id ON public.distributors FOR EACH ROW EXECUTE FUNCTION distributors_mirror_level_from_type();
DROP TRIGGER IF EXISTS trg_distributors_reject_cycle ON public.distributors;
CREATE TRIGGER trg_distributors_reject_cycle BEFORE INSERT OR UPDATE OF parent_id ON public.distributors FOR EACH ROW EXECUTE FUNCTION distributors_reject_cycle();
DROP TRIGGER IF EXISTS trg_distributors_validate_parent_type ON public.distributors;
CREATE TRIGGER trg_distributors_validate_parent_type BEFORE INSERT OR UPDATE OF parent_id, type_id ON public.distributors FOR EACH ROW EXECUTE FUNCTION distributors_validate_parent_type();
DROP TRIGGER IF EXISTS trg_employee_directory_updated ON public.employee_directory;
CREATE TRIGGER trg_employee_directory_updated BEFORE UPDATE ON public.employee_directory FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_emv_touch ON public.employee_market_visits;
CREATE TRIGGER trg_emv_touch BEFORE UPDATE ON public.employee_market_visits FOR EACH ROW EXECUTE FUNCTION emv_touch_updated_at();
DROP TRIGGER IF EXISTS trg_feedback_protect_builtin ON public.feedback_module_config;
CREATE TRIGGER trg_feedback_protect_builtin BEFORE DELETE OR UPDATE ON public.feedback_module_config FOR EACH ROW EXECUTE FUNCTION feedback_protect_builtin_module();
DROP TRIGGER IF EXISTS trg_gamification_games_block_delete_with_history ON public.gamification_games;
CREATE TRIGGER trg_gamification_games_block_delete_with_history BEFORE DELETE ON public.gamification_games FOR EACH ROW EXECUTE FUNCTION tg_gamification_games_block_delete_with_history();
DROP TRIGGER IF EXISTS trg_gamification_games_updated_at ON public.gamification_games;
CREATE TRIGGER trg_gamification_games_updated_at BEFORE UPDATE ON public.gamification_games FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.gamification_points;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.gamification_points FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_gamification_settings_updated_at ON public.gamification_settings;
CREATE TRIGGER trg_gamification_settings_updated_at BEFORE UPDATE ON public.gamification_settings FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS google_ads_drafts_updated_at ON public.google_ads_campaign_drafts;
CREATE TRIGGER google_ads_drafts_updated_at BEFORE UPDATE ON public.google_ads_campaign_drafts FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS google_ads_settings_updated_at ON public.google_ads_settings;
CREATE TRIGGER google_ads_settings_updated_at BEFORE UPDATE ON public.google_ads_settings FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.grn_items;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.grn_items FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_influencer_referrals_updated ON public.influencer_referrals;
CREATE TRIGGER trg_influencer_referrals_updated BEFORE UPDATE ON public.influencer_referrals FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_influencer_map_updated ON public.influencer_retailer_map;
CREATE TRIGGER trg_influencer_map_updated BEFORE UPDATE ON public.influencer_retailer_map FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_influencers_updated ON public.influencers;
CREATE TRIGGER trg_influencers_updated BEFORE UPDATE ON public.influencers FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.invoice_items;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.invoice_items FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.invoices;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS set_updated_at ON public.journey_cost_settings;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.journey_cost_settings FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.journey_enrollments;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.journey_enrollments FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.journey_relative_fires;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.journey_relative_fires FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.journey_schedules;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.journey_schedules FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS validate_journey_schedule_trigger ON public.journey_schedules;
CREATE TRIGGER validate_journey_schedule_trigger BEFORE INSERT OR UPDATE ON public.journey_schedules FOR EACH ROW EXECUTE FUNCTION validate_journey_schedule();
DROP TRIGGER IF EXISTS set_updated_at ON public.journeys;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.journeys FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.meta_ad_sets;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_ad_sets FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.meta_ads;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_ads FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.meta_campaigns;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_campaigns FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.meta_connections;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_connections FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.meta_organic_posts;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_organic_posts FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS notification_banners_set_updated_at ON public.notification_banners;
CREATE TRIGGER notification_banners_set_updated_at BEFORE UPDATE ON public.notification_banners FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS notifications_ai_summary_dispatch ON public.notifications;
CREATE TRIGGER notifications_ai_summary_dispatch AFTER INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION dispatch_ai_summary_for_notification();
DROP TRIGGER IF EXISTS trg_notifications_read_at ON public.notifications;
CREATE TRIGGER trg_notifications_read_at BEFORE UPDATE ON public.notifications FOR EACH ROW EXECUTE FUNCTION set_notification_read_at();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.order_items;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.order_items FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_derive_is_price_edited ON public.order_items;
CREATE TRIGGER trg_derive_is_price_edited BEFORE INSERT OR UPDATE ON public.order_items FOR EACH ROW EXECUTE FUNCTION tg_derive_is_price_edited();
DROP TRIGGER IF EXISTS trg_enforce_order_limits_ins ON public.order_items;
CREATE TRIGGER trg_enforce_order_limits_ins AFTER INSERT ON public.order_items REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION tg_enforce_order_limits();
DROP TRIGGER IF EXISTS trg_enforce_order_limits_upd ON public.order_items;
CREATE TRIGGER trg_enforce_order_limits_upd AFTER UPDATE ON public.order_items REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION tg_enforce_order_limits();
DROP TRIGGER IF EXISTS trg_order_item_from_price_book ON public.order_items;
CREATE TRIGGER trg_order_item_from_price_book BEFORE INSERT ON public.order_items FOR EACH ROW EXECUTE FUNCTION tg_order_item_from_price_book();
DROP TRIGGER IF EXISTS trg_order_items_capture_net_weight ON public.order_items;
CREATE TRIGGER trg_order_items_capture_net_weight BEFORE INSERT ON public.order_items FOR EACH ROW EXECUTE FUNCTION order_items_capture_net_weight();
DROP TRIGGER IF EXISTS trg_refresh_period_actuals_order_item ON public.order_items;
CREATE TRIGGER trg_refresh_period_actuals_order_item AFTER INSERT OR DELETE OR UPDATE ON public.order_items FOR EACH ROW EXECUTE FUNCTION tg_refresh_period_actuals_order_item();
DROP TRIGGER IF EXISTS a_block_hard_delete ON public.orders;
CREATE TRIGGER a_block_hard_delete BEFORE DELETE ON public.orders FOR EACH ROW EXECUTE FUNCTION tg_block_hard_delete();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.orders;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_gam_reverse_points_on_order_cancel ON public.orders;
CREATE TRIGGER trg_gam_reverse_points_on_order_cancel AFTER UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION tg_gam_reverse_points_on_order_cancel();
DROP TRIGGER IF EXISTS trg_order_supersede_on_replace ON public.orders;
CREATE TRIGGER trg_order_supersede_on_replace BEFORE UPDATE OF replaced_by_order_id ON public.orders FOR EACH ROW EXECUTE FUNCTION tg_order_supersede_on_replace();
DROP TRIGGER IF EXISTS trg_orders_autoattribute_influencer ON public.orders;
CREATE TRIGGER trg_orders_autoattribute_influencer BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION orders_autoattribute_influencer();
DROP TRIGGER IF EXISTS trg_orders_influencer_rollup ON public.orders;
CREATE TRIGGER trg_orders_influencer_rollup AFTER INSERT OR DELETE OR UPDATE OF influencer_id, total_amount ON public.orders FOR EACH ROW EXECUTE FUNCTION influencer_rollup_recalc();
DROP TRIGGER IF EXISTS trg_refresh_period_actuals_order ON public.orders;
CREATE TRIGGER trg_refresh_period_actuals_order AFTER INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION tg_refresh_period_actuals_order();
DROP TRIGGER IF EXISTS trg_reverse_scheme_applications_orders ON public.orders;
CREATE TRIGGER trg_reverse_scheme_applications_orders AFTER UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION tg_reverse_scheme_applications();
DROP TRIGGER IF EXISTS trg_stamp_order_currency ON public.orders;
CREATE TRIGGER trg_stamp_order_currency BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION tg_stamp_order_currency();
DROP TRIGGER IF EXISTS set_updated_at ON public.person_engagement_scores;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.person_engagement_scores FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS price_book_entry_audit_trg ON public.price_book_entries;
CREATE TRIGGER price_book_entry_audit_trg AFTER INSERT OR DELETE OR UPDATE ON public.price_book_entries FOR EACH ROW EXECUTE FUNCTION tg_price_book_entry_audit();
DROP TRIGGER IF EXISTS trg_price_book_version_del ON public.price_book_entries;
CREATE TRIGGER trg_price_book_version_del AFTER DELETE ON public.price_book_entries REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION tg_price_book_version();
DROP TRIGGER IF EXISTS trg_price_book_version_ins ON public.price_book_entries;
CREATE TRIGGER trg_price_book_version_ins AFTER INSERT ON public.price_book_entries REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION tg_price_book_version();
DROP TRIGGER IF EXISTS trg_price_book_version_upd ON public.price_book_entries;
CREATE TRIGGER trg_price_book_version_upd AFTER UPDATE ON public.price_book_entries REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION tg_price_book_version();
DROP TRIGGER IF EXISTS price_book_setup_tasks_touch ON public.price_book_setup_tasks;
CREATE TRIGGER price_book_setup_tasks_touch BEFORE UPDATE ON public.price_book_setup_tasks FOR EACH ROW EXECUTE FUNCTION price_book_setup_tasks_touch();
DROP TRIGGER IF EXISTS trg_guard_price_book_conflict ON public.price_books;
CREATE TRIGGER trg_guard_price_book_conflict BEFORE INSERT OR UPDATE ON public.price_books FOR EACH ROW EXECUTE FUNCTION guard_price_book_conflict();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.primary_order_items;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.primary_order_items FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_primary_item_from_price_book ON public.primary_order_items;
CREATE TRIGGER trg_primary_item_from_price_book BEFORE INSERT ON public.primary_order_items FOR EACH ROW EXECUTE FUNCTION tg_primary_item_from_price_book();
DROP TRIGGER IF EXISTS trg_log_on_behalf_order_change ON public.primary_orders;
CREATE TRIGGER trg_log_on_behalf_order_change AFTER UPDATE ON public.primary_orders FOR EACH ROW EXECUTE FUNCTION tg_log_on_behalf_order_change();
DROP TRIGGER IF EXISTS trg_reverse_scheme_applications_primary ON public.primary_orders;
CREATE TRIGGER trg_reverse_scheme_applications_primary AFTER UPDATE OF status ON public.primary_orders FOR EACH ROW EXECUTE FUNCTION tg_reverse_scheme_applications();
DROP TRIGGER IF EXISTS trg_syncdel_product_categories ON public.product_categories;
CREATE TRIGGER trg_syncdel_product_categories AFTER DELETE ON public.product_categories FOR EACH ROW EXECUTE FUNCTION track_sync_deletion();
DROP TRIGGER IF EXISTS trg_product_schemes_audit ON public.product_schemes;
CREATE TRIGGER trg_product_schemes_audit BEFORE INSERT OR DELETE OR UPDATE ON public.product_schemes FOR EACH ROW EXECUTE FUNCTION tg_product_schemes_audit();
DROP TRIGGER IF EXISTS trg_product_schemes_guard_high_global_discount ON public.product_schemes;
CREATE TRIGGER trg_product_schemes_guard_high_global_discount BEFORE INSERT OR UPDATE ON public.product_schemes FOR EACH ROW EXECUTE FUNCTION tg_product_schemes_guard_high_global_discount();
DROP TRIGGER IF EXISTS trg_syncdel_product_schemes ON public.product_schemes;
CREATE TRIGGER trg_syncdel_product_schemes AFTER DELETE ON public.product_schemes FOR EACH ROW EXECUTE FUNCTION track_sync_deletion();
DROP TRIGGER IF EXISTS trg_syncdel_product_uom_mapping ON public.product_uom_mapping;
CREATE TRIGGER trg_syncdel_product_uom_mapping AFTER DELETE ON public.product_uom_mapping FOR EACH ROW EXECUTE FUNCTION track_sync_deletion();
DROP TRIGGER IF EXISTS trg_product_variants_price_audit_log ON public.product_variants;
CREATE TRIGGER trg_product_variants_price_audit_log AFTER UPDATE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION trg_product_variant_price_audit_log();
DROP TRIGGER IF EXISTS trg_syncdel_product_variants ON public.product_variants;
CREATE TRIGGER trg_syncdel_product_variants AFTER DELETE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION track_sync_deletion();
DROP TRIGGER IF EXISTS trg_variant_to_standard_book ON public.product_variants;
CREATE TRIGGER trg_variant_to_standard_book AFTER INSERT ON public.product_variants FOR EACH ROW EXECUTE FUNCTION tg_product_to_standard_book();
DROP TRIGGER IF EXISTS trg_product_to_standard_book ON public.products;
CREATE TRIGGER trg_product_to_standard_book AFTER INSERT OR UPDATE OF is_active, name, sku, category_id, base_unit, unit, gst_percentage, tax_master_id, rate ON public.products FOR EACH ROW EXECUTE FUNCTION tg_product_to_standard_book();
DROP TRIGGER IF EXISTS trg_products_price_audit_log ON public.products;
CREATE TRIGGER trg_products_price_audit_log AFTER UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION trg_product_price_audit_log();
DROP TRIGGER IF EXISTS trg_syncdel_products ON public.products;
CREATE TRIGGER trg_syncdel_products AFTER DELETE ON public.products FOR EACH ROW EXECUTE FUNCTION track_sync_deletion();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.profile_object_permissions;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.profile_object_permissions FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_grant_new_object_to_sysadmin ON public.profile_object_permissions;
CREATE TRIGGER trg_grant_new_object_to_sysadmin AFTER INSERT ON public.profile_object_permissions FOR EACH ROW EXECUTE FUNCTION tg_grant_new_object_to_sysadmin();
DROP TRIGGER IF EXISTS a_block_hard_delete ON public.profiles;
CREATE TRIGGER a_block_hard_delete BEFORE DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION tg_block_hard_delete();
DROP TRIGGER IF EXISTS trg_help_agents_updated ON public.quickapp_help_agents;
CREATE TRIGGER trg_help_agents_updated BEFORE UPDATE ON public.quickapp_help_agents FOR EACH ROW EXECUTE FUNCTION tg_help_updated_at();
DROP TRIGGER IF EXISTS trg_help_articles_updated ON public.quickapp_help_articles;
CREATE TRIGGER trg_help_articles_updated BEFORE UPDATE ON public.quickapp_help_articles FOR EACH ROW EXECUTE FUNCTION tg_help_updated_at();
DROP TRIGGER IF EXISTS rb_report_folders_updated_at ON public.rb_report_folders;
CREATE TRIGGER rb_report_folders_updated_at BEFORE UPDATE ON public.rb_report_folders FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS rb_saved_reports_updated_at ON public.rb_saved_reports;
CREATE TRIGGER rb_saved_reports_updated_at BEFORE UPDATE ON public.rb_saved_reports FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS trg_report_definitions_updated ON public.report_definitions;
CREATE TRIGGER trg_report_definitions_updated BEFORE UPDATE ON public.report_definitions FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS trg_report_subscriptions_updated ON public.report_subscriptions;
CREATE TRIGGER trg_report_subscriptions_updated BEFORE UPDATE ON public.report_subscriptions FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS trg_reportable_datasets_updated ON public.reportable_datasets;
CREATE TRIGGER trg_reportable_datasets_updated BEFORE UPDATE ON public.reportable_datasets FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS update_retailer_form_config_updated_at ON public.retailer_form_config;
CREATE TRIGGER update_retailer_form_config_updated_at BEFORE UPDATE ON public.retailer_form_config FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS trg_guard_locked_tiers ON public.retailer_loyalty_tiers;
CREATE TRIGGER trg_guard_locked_tiers BEFORE INSERT OR DELETE OR UPDATE ON public.retailer_loyalty_tiers FOR EACH ROW EXECUTE FUNCTION tg_guard_locked_tiers();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.retailer_payment_allocations;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.retailer_payment_allocations FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_enforce_collection_limits ON public.retailer_payment_collections;
CREATE TRIGGER trg_enforce_collection_limits BEFORE INSERT ON public.retailer_payment_collections FOR EACH ROW EXECUTE FUNCTION tg_enforce_collection_limits();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.retailer_pending_audit;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.retailer_pending_audit FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_gam_on_retailer_verified ON public.retailers;
CREATE TRIGGER trg_gam_on_retailer_verified AFTER UPDATE OF verified ON public.retailers FOR EACH ROW EXECUTE FUNCTION gam_on_retailer_verified();
DROP TRIGGER IF EXISTS trg_guard_retailer_gps_coordinates ON public.retailers;
CREATE TRIGGER trg_guard_retailer_gps_coordinates BEFORE INSERT OR UPDATE OF latitude, longitude ON public.retailers FOR EACH ROW EXECUTE FUNCTION guard_retailer_gps_coordinates();
DROP TRIGGER IF EXISTS trg_retailer_sync_parent_from_distributor ON public.retailers;
CREATE TRIGGER trg_retailer_sync_parent_from_distributor BEFORE INSERT OR UPDATE OF distributor_id ON public.retailers FOR EACH ROW EXECUTE FUNCTION retailer_sync_parent_from_distributor();
DROP TRIGGER IF EXISTS trg_syncdel_retailers ON public.retailers;
CREATE TRIGGER trg_syncdel_retailers AFTER DELETE ON public.retailers FOR EACH ROW EXECUTE FUNCTION track_sync_deletion();
DROP TRIGGER IF EXISTS trg_scheme_applications_touch ON public.scheme_applications;
CREATE TRIGGER trg_scheme_applications_touch BEFORE UPDATE ON public.scheme_applications FOR EACH ROW EXECUTE FUNCTION tg_scheme_applications_touch();
DROP TRIGGER IF EXISTS set_scheme_free_products_updated_at ON public.scheme_free_products;
CREATE TRIGGER set_scheme_free_products_updated_at BEFORE UPDATE ON public.scheme_free_products FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.security_profiles;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.security_profiles FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_sadj_item_touch ON public.stock_adjustment_items;
CREATE TRIGGER trg_sadj_item_touch BEFORE UPDATE ON public.stock_adjustment_items FOR EACH ROW EXECUTE FUNCTION touch_stock_adjustment_updated_at();
DROP TRIGGER IF EXISTS trg_sadj_touch ON public.stock_adjustments;
CREATE TRIGGER trg_sadj_touch BEFORE UPDATE ON public.stock_adjustments FOR EACH ROW EXECUTE FUNCTION touch_stock_adjustment_updated_at();
DROP TRIGGER IF EXISTS trg_sti_touch ON public.stock_transfer_items;
CREATE TRIGGER trg_sti_touch BEFORE UPDATE ON public.stock_transfer_items FOR EACH ROW EXECUTE FUNCTION touch_stock_transfer_updated_at();
DROP TRIGGER IF EXISTS trg_st_touch ON public.stock_transfers;
CREATE TRIGGER trg_st_touch BEFORE UPDATE ON public.stock_transfers FOR EACH ROW EXECUTE FUNCTION touch_stock_transfer_updated_at();
DROP TRIGGER IF EXISTS trg_syncdel_tax_components ON public.tax_components;
CREATE TRIGGER trg_syncdel_tax_components AFTER DELETE ON public.tax_components FOR EACH ROW EXECUTE FUNCTION track_sync_deletion();
DROP TRIGGER IF EXISTS trg_syncdel_tax_masters ON public.tax_masters;
CREATE TRIGGER trg_syncdel_tax_masters AFTER DELETE ON public.tax_masters FOR EACH ROW EXECUTE FUNCTION track_sync_deletion();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.uom_master;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.uom_master FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_syncdel_uom_master ON public.uom_master;
CREATE TRIGGER trg_syncdel_uom_master AFTER DELETE ON public.uom_master FOR EACH ROW EXECUTE FUNCTION track_sync_deletion();
DROP TRIGGER IF EXISTS trg_sync_upt_from_bp_months ON public.user_business_plan_months;
CREATE TRIGGER trg_sync_upt_from_bp_months AFTER INSERT OR DELETE OR UPDATE ON public.user_business_plan_months FOR EACH STATEMENT EXECUTE FUNCTION tg_sync_upt_from_business_plans();
DROP TRIGGER IF EXISTS trg_sync_upt_from_bp ON public.user_business_plans;
CREATE TRIGGER trg_sync_upt_from_bp AFTER INSERT OR DELETE OR UPDATE ON public.user_business_plans FOR EACH STATEMENT EXECUTE FUNCTION tg_sync_upt_from_business_plans();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.user_object_permissions;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.user_object_permissions FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.van_live_inventory;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.van_live_inventory FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_van_sync_odometer ON public.van_odometer_readings;
CREATE TRIGGER trg_van_sync_odometer AFTER INSERT ON public.van_odometer_readings FOR EACH ROW EXECUTE FUNCTION tg_van_sync_odometer();
DROP TRIGGER IF EXISTS trg_van_stock_capture_distributor ON public.van_stock;
CREATE TRIGGER trg_van_stock_capture_distributor BEFORE INSERT ON public.van_stock FOR EACH ROW EXECUTE FUNCTION van_stock_capture_distributor();
DROP TRIGGER IF EXISTS trg_van_stock_settle_upd ON public.van_stock;
CREATE TRIGGER trg_van_stock_settle_upd AFTER UPDATE ON public.van_stock REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION tg_van_stock_auto_settle();
DROP TRIGGER IF EXISTS trg_van_items_settle_del ON public.van_stock_items;
CREATE TRIGGER trg_van_items_settle_del AFTER DELETE ON public.van_stock_items REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION tg_van_items_auto_settle();
DROP TRIGGER IF EXISTS trg_van_items_settle_ins ON public.van_stock_items;
CREATE TRIGGER trg_van_items_settle_ins AFTER INSERT ON public.van_stock_items REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION tg_van_items_auto_settle();
DROP TRIGGER IF EXISTS trg_van_items_settle_upd ON public.van_stock_items;
CREATE TRIGGER trg_van_items_settle_upd AFTER UPDATE ON public.van_stock_items REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION tg_van_items_auto_settle();
DROP TRIGGER IF EXISTS trg_audit_field_changes ON public.van_stock_opening_edits;
CREATE TRIGGER trg_audit_field_changes AFTER INSERT OR UPDATE ON public.van_stock_opening_edits FOR EACH ROW EXECUTE FUNCTION fn_audit_field_changes();
DROP TRIGGER IF EXISTS trg_vans_block_delete_with_history ON public.vans;
CREATE TRIGGER trg_vans_block_delete_with_history BEFORE DELETE ON public.vans FOR EACH ROW EXECUTE FUNCTION tg_vans_block_delete_with_history();
DROP TRIGGER IF EXISTS trg_award_visit_tiers ON public.visits;
CREATE TRIGGER trg_award_visit_tiers AFTER INSERT OR UPDATE ON public.visits FOR EACH ROW EXECUTE FUNCTION tg_award_visit_tiers();
DROP TRIGGER IF EXISTS set_updated_at ON public.whatsapp_message_log;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.whatsapp_message_log FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.whatsapp_pricing_config;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.whatsapp_pricing_config FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.whatsapp_templates;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.whatsapp_templates FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
-- The invoice is now made at the end of the save, when the order's lines are there.
DROP TRIGGER IF EXISTS trg_create_invoice_on_order_confirmed ON public.orders;
CREATE CONSTRAINT TRIGGER trg_create_invoice_on_order_confirmed AFTER INSERT OR UPDATE ON public.orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION create_invoice_on_order_confirmed();

-- ----------------------------------------------------------------------
-- Access rules of the new tables
-- ----------------------------------------------------------------------
DROP POLICY IF EXISTS "Admins manage activity tiers" ON public.activity_tiers;
CREATE POLICY "Admins manage activity tiers" ON public.activity_tiers FOR ALL TO authenticated
  USING (is_admin_or_manager())
  WITH CHECK (is_admin_or_manager());
DROP POLICY IF EXISTS "Authenticated can view activity tiers" ON public.activity_tiers;
CREATE POLICY "Authenticated can view activity tiers" ON public.activity_tiers FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS agentic_marketing_runs_delete_admin ON public.agentic_marketing_runs;
CREATE POLICY agentic_marketing_runs_delete_admin ON public.agentic_marketing_runs FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS agentic_marketing_runs_insert_admin ON public.agentic_marketing_runs;
CREATE POLICY agentic_marketing_runs_insert_admin ON public.agentic_marketing_runs FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS agentic_marketing_runs_select_authenticated ON public.agentic_marketing_runs;
CREATE POLICY agentic_marketing_runs_select_authenticated ON public.agentic_marketing_runs FOR SELECT TO authenticated
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS agentic_marketing_runs_update_admin ON public.agentic_marketing_runs;
CREATE POLICY agentic_marketing_runs_update_admin ON public.agentic_marketing_runs FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS agentic_marketing_settings_insert_admin ON public.agentic_marketing_settings;
CREATE POLICY agentic_marketing_settings_insert_admin ON public.agentic_marketing_settings FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS agentic_marketing_settings_select_authenticated ON public.agentic_marketing_settings;
CREATE POLICY agentic_marketing_settings_select_authenticated ON public.agentic_marketing_settings FOR SELECT TO authenticated
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS agentic_marketing_settings_update_admin ON public.agentic_marketing_settings;
CREATE POLICY agentic_marketing_settings_update_admin ON public.agentic_marketing_settings FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Own pitch feedback delete" ON public.ai_pitch_feedback;
CREATE POLICY "Own pitch feedback delete" ON public.ai_pitch_feedback FOR DELETE TO authenticated
  USING ((user_id = auth.uid()));
DROP POLICY IF EXISTS "Own pitch feedback insert" ON public.ai_pitch_feedback;
CREATE POLICY "Own pitch feedback insert" ON public.ai_pitch_feedback FOR INSERT TO authenticated
  WITH CHECK ((user_id = auth.uid()));
DROP POLICY IF EXISTS "Own pitch feedback select" ON public.ai_pitch_feedback;
CREATE POLICY "Own pitch feedback select" ON public.ai_pitch_feedback FOR SELECT TO authenticated
  USING (((user_id = auth.uid()) OR (user_id IN ( SELECT get_all_subordinates.subordinate_user_id
   FROM get_all_subordinates(auth.uid()) get_all_subordinates(subordinate_user_id, level, full_name)))));
DROP POLICY IF EXISTS "Own pitch feedback update" ON public.ai_pitch_feedback;
CREATE POLICY "Own pitch feedback update" ON public.ai_pitch_feedback FOR UPDATE TO authenticated
  USING ((user_id = auth.uid()))
  WITH CHECK ((user_id = auth.uid()));
DROP POLICY IF EXISTS bd_beats_read ON public.beat_design_beats;
CREATE POLICY bd_beats_read ON public.beat_design_beats FOR SELECT TO authenticated
  USING (user_has_permission(auth.uid(), 'action_beat_designer'::text, 'can_read'::text));
DROP POLICY IF EXISTS bd_beats_write ON public.beat_design_beats;
CREATE POLICY bd_beats_write ON public.beat_design_beats FOR ALL TO authenticated
  USING (user_has_permission(auth.uid(), 'action_beat_designer'::text, 'can_read'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'action_beat_designer'::text, 'can_read'::text));
DROP POLICY IF EXISTS bd_runs_read ON public.beat_design_runs;
CREATE POLICY bd_runs_read ON public.beat_design_runs FOR SELECT TO authenticated
  USING (user_has_permission(auth.uid(), 'action_beat_designer'::text, 'can_read'::text));
DROP POLICY IF EXISTS bd_runs_write ON public.beat_design_runs;
CREATE POLICY bd_runs_write ON public.beat_design_runs FOR ALL TO authenticated
  USING (user_has_permission(auth.uid(), 'action_beat_designer'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'action_beat_designer'::text, 'can_edit'::text));
DROP POLICY IF EXISTS bd_stops_read ON public.beat_design_stops;
CREATE POLICY bd_stops_read ON public.beat_design_stops FOR SELECT TO authenticated
  USING (user_has_permission(auth.uid(), 'action_beat_designer'::text, 'can_read'::text));
DROP POLICY IF EXISTS bd_stops_write ON public.beat_design_stops;
CREATE POLICY bd_stops_write ON public.beat_design_stops FOR ALL TO authenticated
  USING (user_has_permission(auth.uid(), 'action_beat_designer'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'action_beat_designer'::text, 'can_edit'::text));
DROP POLICY IF EXISTS bd_undo_read ON public.beat_design_undo;
CREATE POLICY bd_undo_read ON public.beat_design_undo FOR SELECT TO authenticated
  USING (user_has_permission(auth.uid(), 'action_beat_designer'::text, 'can_read'::text));
DROP POLICY IF EXISTS "Signed-in users can view competency run status" ON public.competency_calculation_runs;
CREATE POLICY "Signed-in users can view competency run status" ON public.competency_calculation_runs FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS db_health_objects_read ON public.db_health_objects;
CREATE POLICY db_health_objects_read ON public.db_health_objects FOR SELECT TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_db_health'::text, 'can_read'::text));
DROP POLICY IF EXISTS db_health_snapshots_read ON public.db_health_snapshots;
CREATE POLICY db_health_snapshots_read ON public.db_health_snapshots FOR SELECT TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_db_health'::text, 'can_read'::text));
DROP POLICY IF EXISTS distributor_invoice_settings_select ON public.distributor_invoice_settings;
CREATE POLICY distributor_invoice_settings_select ON public.distributor_invoice_settings FOR SELECT TO public
  USING ((auth.uid() IS NOT NULL));
DROP POLICY IF EXISTS distributor_invoice_settings_write ON public.distributor_invoice_settings;
CREATE POLICY distributor_invoice_settings_write ON public.distributor_invoice_settings FOR ALL TO public
  USING (user_has_permission(auth.uid(), 'module_distributor_master'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'module_distributor_master'::text, 'can_edit'::text));
DROP POLICY IF EXISTS dss_read ON public.distributor_stock_snapshots;
CREATE POLICY dss_read ON public.distributor_stock_snapshots FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM distributor_users du
  WHERE ((du.distributor_id = distributor_stock_snapshots.distributor_id) AND (du.auth_user_id = auth.uid()) AND COALESCE(du.is_active, true)))));
DROP POLICY IF EXISTS employee_directory_delete ON public.employee_directory;
CREATE POLICY employee_directory_delete ON public.employee_directory FOR DELETE TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role));
DROP POLICY IF EXISTS employee_directory_insert ON public.employee_directory;
CREATE POLICY employee_directory_insert ON public.employee_directory FOR INSERT TO authenticated
  WITH CHECK (((auth.uid() = created_by) OR has_role(auth.uid(), 'admin'::app_role)));
DROP POLICY IF EXISTS employee_directory_read_authenticated ON public.employee_directory;
CREATE POLICY employee_directory_read_authenticated ON public.employee_directory FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS employee_directory_update ON public.employee_directory;
CREATE POLICY employee_directory_update ON public.employee_directory FOR UPDATE TO authenticated
  USING (((auth.uid() = created_by) OR has_role(auth.uid(), 'admin'::app_role)))
  WITH CHECK (((auth.uid() = created_by) OR has_role(auth.uid(), 'admin'::app_role)));
DROP POLICY IF EXISTS emv_insert_auth ON public.employee_market_visits;
CREATE POLICY emv_insert_auth ON public.employee_market_visits FOR INSERT TO authenticated
  WITH CHECK (true);
DROP POLICY IF EXISTS emv_read_all_auth ON public.employee_market_visits;
CREATE POLICY emv_read_all_auth ON public.employee_market_visits FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS emv_update_own ON public.employee_market_visits;
CREATE POLICY emv_update_own ON public.employee_market_visits FOR UPDATE TO authenticated
  USING ((created_by = auth.uid()))
  WITH CHECK ((created_by = auth.uid()));
DROP POLICY IF EXISTS exchange_rates_read_authenticated ON public.exchange_rates;
CREATE POLICY exchange_rates_read_authenticated ON public.exchange_rates FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS exchange_rates_write_admins ON public.exchange_rates;
CREATE POLICY exchange_rates_write_admins ON public.exchange_rates FOR ALL TO authenticated
  USING (is_admin_or_manager())
  WITH CHECK (is_admin_or_manager());
DROP POLICY IF EXISTS "Admins manage feedback_module_config" ON public.feedback_module_config;
CREATE POLICY "Admins manage feedback_module_config" ON public.feedback_module_config FOR ALL TO authenticated
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Authenticated read feedback_module_config" ON public.feedback_module_config;
CREATE POLICY "Authenticated read feedback_module_config" ON public.feedback_module_config FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS "Admins manage feedback_responses" ON public.feedback_responses;
CREATE POLICY "Admins manage feedback_responses" ON public.feedback_responses FOR DELETE TO authenticated
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Read own or reporting-line feedback_responses" ON public.feedback_responses;
CREATE POLICY "Read own or reporting-line feedback_responses" ON public.feedback_responses FOR SELECT TO authenticated
  USING (((user_id = auth.uid()) OR is_system_admin(auth.uid()) OR COALESCE(report_can_view_user(auth.uid(), user_id), false)));
DROP POLICY IF EXISTS "Users insert their own feedback_responses" ON public.feedback_responses;
CREATE POLICY "Users insert their own feedback_responses" ON public.feedback_responses FOR INSERT TO authenticated
  WITH CHECK ((user_id = auth.uid()));
DROP POLICY IF EXISTS "Users update their own feedback_responses" ON public.feedback_responses;
CREATE POLICY "Users update their own feedback_responses" ON public.feedback_responses FOR UPDATE TO authenticated
  USING ((user_id = auth.uid()))
  WITH CHECK ((user_id = auth.uid()));
DROP POLICY IF EXISTS "admins manage fleet api" ON public.fleet_api_config;
CREATE POLICY "admins manage fleet api" ON public.fleet_api_config FOR ALL TO authenticated
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "read fleet log" ON public.fleet_api_log;
CREATE POLICY "read fleet log" ON public.fleet_api_log FOR SELECT TO authenticated
  USING (is_admin_or_manager());
DROP POLICY IF EXISTS "Admins can manage points targets" ON public.gam_points_targets;
CREATE POLICY "Admins can manage points targets" ON public.gam_points_targets FOR ALL TO public
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Authenticated can read points targets" ON public.gam_points_targets;
CREATE POLICY "Authenticated can read points targets" ON public.gam_points_targets FOR SELECT TO public
  USING (true);
DROP POLICY IF EXISTS "Admins manage condition fields" ON public.gamification_condition_fields;
CREATE POLICY "Admins manage condition fields" ON public.gamification_condition_fields FOR ALL TO public
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Authenticated read condition fields" ON public.gamification_condition_fields;
CREATE POLICY "Authenticated read condition fields" ON public.gamification_condition_fields FOR SELECT TO public
  USING (true);
DROP POLICY IF EXISTS "own or permitted points history" ON public.gamification_points_history;
CREATE POLICY "own or permitted points history" ON public.gamification_points_history FOR SELECT TO authenticated
  USING (((user_id = auth.uid()) OR gam_can_view_detail(user_id)));
DROP POLICY IF EXISTS "Admins manage gamification settings" ON public.gamification_settings;
CREATE POLICY "Admins manage gamification settings" ON public.gamification_settings FOR ALL TO authenticated
  USING (is_admin_or_manager())
  WITH CHECK (is_admin_or_manager());
DROP POLICY IF EXISTS "Authenticated can view gamification settings" ON public.gamification_settings;
CREATE POLICY "Authenticated can view gamification settings" ON public.gamification_settings FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS "Admins manage trigger catalog" ON public.gamification_trigger_catalog;
CREATE POLICY "Admins manage trigger catalog" ON public.gamification_trigger_catalog FOR ALL TO public
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Authenticated read trigger catalog" ON public.gamification_trigger_catalog;
CREATE POLICY "Authenticated read trigger catalog" ON public.gamification_trigger_catalog FOR SELECT TO public
  USING (true);
DROP POLICY IF EXISTS influencer_referrals_anon_insert ON public.influencer_referrals;
CREATE POLICY influencer_referrals_anon_insert ON public.influencer_referrals FOR INSERT TO anon
  WITH CHECK (true);
DROP POLICY IF EXISTS influencer_referrals_read ON public.influencer_referrals;
CREATE POLICY influencer_referrals_read ON public.influencer_referrals FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS influencer_referrals_write ON public.influencer_referrals;
CREATE POLICY influencer_referrals_write ON public.influencer_referrals FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (true);
DROP POLICY IF EXISTS influencer_map_read ON public.influencer_retailer_map;
CREATE POLICY influencer_map_read ON public.influencer_retailer_map FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS influencer_map_write ON public.influencer_retailer_map;
CREATE POLICY influencer_map_write ON public.influencer_retailer_map FOR ALL TO authenticated
  USING (((auth.uid() = created_by) OR has_role(auth.uid(), 'admin'::app_role)))
  WITH CHECK (((auth.uid() = created_by) OR has_role(auth.uid(), 'admin'::app_role)));
DROP POLICY IF EXISTS influencers_delete ON public.influencers;
CREATE POLICY influencers_delete ON public.influencers FOR DELETE TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role));
DROP POLICY IF EXISTS influencers_insert ON public.influencers;
CREATE POLICY influencers_insert ON public.influencers FOR INSERT TO authenticated
  WITH CHECK (((auth.uid() = created_by) OR has_role(auth.uid(), 'admin'::app_role)));
DROP POLICY IF EXISTS influencers_read ON public.influencers;
CREATE POLICY influencers_read ON public.influencers FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS influencers_update ON public.influencers;
CREATE POLICY influencers_update ON public.influencers FOR UPDATE TO authenticated
  USING (((auth.uid() = created_by) OR has_role(auth.uid(), 'admin'::app_role)))
  WITH CHECK (((auth.uid() = created_by) OR has_role(auth.uid(), 'admin'::app_role)));
DROP POLICY IF EXISTS inst_leads_journey_enrollments_delete_admin ON public.inst_leads_journey_enrollments;
CREATE POLICY inst_leads_journey_enrollments_delete_admin ON public.inst_leads_journey_enrollments FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS inst_leads_journey_enrollments_insert_admin ON public.inst_leads_journey_enrollments;
CREATE POLICY inst_leads_journey_enrollments_insert_admin ON public.inst_leads_journey_enrollments FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS inst_leads_journey_enrollments_select_authenticated ON public.inst_leads_journey_enrollments;
CREATE POLICY inst_leads_journey_enrollments_select_authenticated ON public.inst_leads_journey_enrollments FOR SELECT TO authenticated
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS inst_leads_journey_enrollments_update_admin ON public.inst_leads_journey_enrollments;
CREATE POLICY inst_leads_journey_enrollments_update_admin ON public.inst_leads_journey_enrollments FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS inst_leads_journey_excluded_delete_admin ON public.inst_leads_journey_excluded_contacts;
CREATE POLICY inst_leads_journey_excluded_delete_admin ON public.inst_leads_journey_excluded_contacts FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS inst_leads_journey_excluded_insert_admin ON public.inst_leads_journey_excluded_contacts;
CREATE POLICY inst_leads_journey_excluded_insert_admin ON public.inst_leads_journey_excluded_contacts FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS inst_leads_journey_excluded_select_authenticated ON public.inst_leads_journey_excluded_contacts;
CREATE POLICY inst_leads_journey_excluded_select_authenticated ON public.inst_leads_journey_excluded_contacts FOR SELECT TO authenticated
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS imt_read ON public.inventory_movement_types;
CREATE POLICY imt_read ON public.inventory_movement_types FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS "No direct client access to compression lock" ON public.invoice_compression_lock;
CREATE POLICY "No direct client access to compression lock" ON public.invoice_compression_lock FOR SELECT TO authenticated
  USING (false);
DROP POLICY IF EXISTS "Authenticated can view compression logs" ON public.invoice_compression_logs;
CREATE POLICY "Authenticated can view compression logs" ON public.invoice_compression_logs FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS "Invoice failures readable by invoice managers" ON public.invoice_generation_failures;
CREATE POLICY "Invoice failures readable by invoice managers" ON public.invoice_generation_failures FOR SELECT TO public
  USING ((user_has_permission(auth.uid(), 'admin_invoice_mgmt'::text, 'can_read'::text) OR user_has_permission(auth.uid(), 'module_invoices'::text, 'can_read'::text)));
DROP POLICY IF EXISTS journey_cost_settings_delete_admin ON public.journey_cost_settings;
CREATE POLICY journey_cost_settings_delete_admin ON public.journey_cost_settings FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_cost_settings_insert_admin ON public.journey_cost_settings;
CREATE POLICY journey_cost_settings_insert_admin ON public.journey_cost_settings FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_cost_settings_select_authenticated ON public.journey_cost_settings;
CREATE POLICY journey_cost_settings_select_authenticated ON public.journey_cost_settings FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS journey_cost_settings_update_admin ON public.journey_cost_settings;
CREATE POLICY journey_cost_settings_update_admin ON public.journey_cost_settings FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_enrollments_delete_admin ON public.journey_enrollments;
CREATE POLICY journey_enrollments_delete_admin ON public.journey_enrollments FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_enrollments_insert_admin ON public.journey_enrollments;
CREATE POLICY journey_enrollments_insert_admin ON public.journey_enrollments FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_enrollments_select_authenticated ON public.journey_enrollments;
CREATE POLICY journey_enrollments_select_authenticated ON public.journey_enrollments FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS journey_enrollments_update_admin ON public.journey_enrollments;
CREATE POLICY journey_enrollments_update_admin ON public.journey_enrollments FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_excluded_contacts_delete_admin ON public.journey_excluded_contacts;
CREATE POLICY journey_excluded_contacts_delete_admin ON public.journey_excluded_contacts FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_excluded_contacts_insert_admin ON public.journey_excluded_contacts;
CREATE POLICY journey_excluded_contacts_insert_admin ON public.journey_excluded_contacts FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_excluded_contacts_select_authenticated ON public.journey_excluded_contacts;
CREATE POLICY journey_excluded_contacts_select_authenticated ON public.journey_excluded_contacts FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS journey_excluded_contacts_update_admin ON public.journey_excluded_contacts;
CREATE POLICY journey_excluded_contacts_update_admin ON public.journey_excluded_contacts FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_message_events_delete_admin ON public.journey_message_events;
CREATE POLICY journey_message_events_delete_admin ON public.journey_message_events FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_message_events_insert_admin ON public.journey_message_events;
CREATE POLICY journey_message_events_insert_admin ON public.journey_message_events FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_message_events_select_authenticated ON public.journey_message_events;
CREATE POLICY journey_message_events_select_authenticated ON public.journey_message_events FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS journey_message_events_update_admin ON public.journey_message_events;
CREATE POLICY journey_message_events_update_admin ON public.journey_message_events FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_message_log_delete_admin ON public.journey_message_log;
CREATE POLICY journey_message_log_delete_admin ON public.journey_message_log FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_message_log_insert_admin ON public.journey_message_log;
CREATE POLICY journey_message_log_insert_admin ON public.journey_message_log FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_message_log_select_authenticated ON public.journey_message_log;
CREATE POLICY journey_message_log_select_authenticated ON public.journey_message_log FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS journey_message_log_update_admin ON public.journey_message_log;
CREATE POLICY journey_message_log_update_admin ON public.journey_message_log FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_meta_ad_links_delete_admin ON public.journey_meta_ad_links;
CREATE POLICY journey_meta_ad_links_delete_admin ON public.journey_meta_ad_links FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_meta_ad_links_insert_admin ON public.journey_meta_ad_links;
CREATE POLICY journey_meta_ad_links_insert_admin ON public.journey_meta_ad_links FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_meta_ad_links_select_authenticated ON public.journey_meta_ad_links;
CREATE POLICY journey_meta_ad_links_select_authenticated ON public.journey_meta_ad_links FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS journey_meta_ad_links_update_admin ON public.journey_meta_ad_links;
CREATE POLICY journey_meta_ad_links_update_admin ON public.journey_meta_ad_links FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_relative_fires_delete_admin ON public.journey_relative_fires;
CREATE POLICY journey_relative_fires_delete_admin ON public.journey_relative_fires FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_relative_fires_insert_admin ON public.journey_relative_fires;
CREATE POLICY journey_relative_fires_insert_admin ON public.journey_relative_fires FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_relative_fires_select_authenticated ON public.journey_relative_fires;
CREATE POLICY journey_relative_fires_select_authenticated ON public.journey_relative_fires FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS journey_relative_fires_update_admin ON public.journey_relative_fires;
CREATE POLICY journey_relative_fires_update_admin ON public.journey_relative_fires FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_retry_schedule_select_authenticated ON public.journey_retry_schedule;
CREATE POLICY journey_retry_schedule_select_authenticated ON public.journey_retry_schedule FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS journey_schedules_delete_admin ON public.journey_schedules;
CREATE POLICY journey_schedules_delete_admin ON public.journey_schedules FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_schedules_insert_admin ON public.journey_schedules;
CREATE POLICY journey_schedules_insert_admin ON public.journey_schedules FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journey_schedules_select_authenticated ON public.journey_schedules;
CREATE POLICY journey_schedules_select_authenticated ON public.journey_schedules FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS journey_schedules_update_admin ON public.journey_schedules;
CREATE POLICY journey_schedules_update_admin ON public.journey_schedules FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journeys_delete_admin ON public.journeys;
CREATE POLICY journeys_delete_admin ON public.journeys FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journeys_insert_admin ON public.journeys;
CREATE POLICY journeys_insert_admin ON public.journeys FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS journeys_select_authenticated ON public.journeys;
CREATE POLICY journeys_select_authenticated ON public.journeys FOR SELECT TO public
  USING (((auth.role() = 'authenticated'::text) AND (deleted_at IS NULL)));
DROP POLICY IF EXISTS journeys_update_admin ON public.journeys;
CREATE POLICY journeys_update_admin ON public.journeys FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "read tier awards" ON public.loyalty_tier_awards;
CREATE POLICY "read tier awards" ON public.loyalty_tier_awards FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS "admins write tier config" ON public.loyalty_tier_config;
CREATE POLICY "admins write tier config" ON public.loyalty_tier_config FOR ALL TO authenticated
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "read tier config" ON public.loyalty_tier_config;
CREATE POLICY "read tier config" ON public.loyalty_tier_config FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS marketing_contact_engagement_scores_delete_admin ON public.marketing_contact_engagement_scores;
CREATE POLICY marketing_contact_engagement_scores_delete_admin ON public.marketing_contact_engagement_scores FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contact_engagement_scores_insert_admin ON public.marketing_contact_engagement_scores;
CREATE POLICY marketing_contact_engagement_scores_insert_admin ON public.marketing_contact_engagement_scores FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contact_engagement_scores_select_authenticated ON public.marketing_contact_engagement_scores;
CREATE POLICY marketing_contact_engagement_scores_select_authenticated ON public.marketing_contact_engagement_scores FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS marketing_contact_engagement_scores_update_admin ON public.marketing_contact_engagement_scores;
CREATE POLICY marketing_contact_engagement_scores_update_admin ON public.marketing_contact_engagement_scores FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contact_list_view_members_delete_admin ON public.marketing_contact_list_view_members;
CREATE POLICY marketing_contact_list_view_members_delete_admin ON public.marketing_contact_list_view_members FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contact_list_view_members_insert_admin ON public.marketing_contact_list_view_members;
CREATE POLICY marketing_contact_list_view_members_insert_admin ON public.marketing_contact_list_view_members FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contact_list_view_members_select_authenticated ON public.marketing_contact_list_view_members;
CREATE POLICY marketing_contact_list_view_members_select_authenticated ON public.marketing_contact_list_view_members FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS marketing_contact_list_view_members_update_admin ON public.marketing_contact_list_view_members;
CREATE POLICY marketing_contact_list_view_members_update_admin ON public.marketing_contact_list_view_members FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contact_list_views_delete_admin ON public.marketing_contact_list_views;
CREATE POLICY marketing_contact_list_views_delete_admin ON public.marketing_contact_list_views FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contact_list_views_insert_admin ON public.marketing_contact_list_views;
CREATE POLICY marketing_contact_list_views_insert_admin ON public.marketing_contact_list_views FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contact_list_views_select_authenticated ON public.marketing_contact_list_views;
CREATE POLICY marketing_contact_list_views_select_authenticated ON public.marketing_contact_list_views FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS marketing_contact_list_views_update_admin ON public.marketing_contact_list_views;
CREATE POLICY marketing_contact_list_views_update_admin ON public.marketing_contact_list_views FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contacts_delete_admin ON public.marketing_contacts;
CREATE POLICY marketing_contacts_delete_admin ON public.marketing_contacts FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contacts_insert_admin ON public.marketing_contacts;
CREATE POLICY marketing_contacts_insert_admin ON public.marketing_contacts FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_contacts_select_authenticated ON public.marketing_contacts;
CREATE POLICY marketing_contacts_select_authenticated ON public.marketing_contacts FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS marketing_contacts_update_admin ON public.marketing_contacts;
CREATE POLICY marketing_contacts_update_admin ON public.marketing_contacts FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_journey_enrollments_delete_admin ON public.marketing_journey_enrollments;
CREATE POLICY marketing_journey_enrollments_delete_admin ON public.marketing_journey_enrollments FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_journey_enrollments_insert_admin ON public.marketing_journey_enrollments;
CREATE POLICY marketing_journey_enrollments_insert_admin ON public.marketing_journey_enrollments FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_journey_enrollments_select_authenticated ON public.marketing_journey_enrollments;
CREATE POLICY marketing_journey_enrollments_select_authenticated ON public.marketing_journey_enrollments FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS marketing_journey_enrollments_update_admin ON public.marketing_journey_enrollments;
CREATE POLICY marketing_journey_enrollments_update_admin ON public.marketing_journey_enrollments FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_journey_excluded_contacts_delete_admin ON public.marketing_journey_excluded_contacts;
CREATE POLICY marketing_journey_excluded_contacts_delete_admin ON public.marketing_journey_excluded_contacts FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_journey_excluded_contacts_insert_admin ON public.marketing_journey_excluded_contacts;
CREATE POLICY marketing_journey_excluded_contacts_insert_admin ON public.marketing_journey_excluded_contacts FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_journey_excluded_contacts_select_authenticated ON public.marketing_journey_excluded_contacts;
CREATE POLICY marketing_journey_excluded_contacts_select_authenticated ON public.marketing_journey_excluded_contacts FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS marketing_journey_excluded_contacts_update_admin ON public.marketing_journey_excluded_contacts;
CREATE POLICY marketing_journey_excluded_contacts_update_admin ON public.marketing_journey_excluded_contacts FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_leads_activity_log_delete_admin ON public.marketing_leads_activity_log;
CREATE POLICY marketing_leads_activity_log_delete_admin ON public.marketing_leads_activity_log FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_leads_activity_log_insert_admin ON public.marketing_leads_activity_log;
CREATE POLICY marketing_leads_activity_log_insert_admin ON public.marketing_leads_activity_log FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS marketing_leads_activity_log_select_authenticated ON public.marketing_leads_activity_log;
CREATE POLICY marketing_leads_activity_log_select_authenticated ON public.marketing_leads_activity_log FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS marketing_leads_activity_log_update_admin ON public.marketing_leads_activity_log;
CREATE POLICY marketing_leads_activity_log_update_admin ON public.marketing_leads_activity_log FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_ad_accounts_delete_admin ON public.meta_ad_accounts;
CREATE POLICY meta_ad_accounts_delete_admin ON public.meta_ad_accounts FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_ad_accounts_insert_admin ON public.meta_ad_accounts;
CREATE POLICY meta_ad_accounts_insert_admin ON public.meta_ad_accounts FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_ad_accounts_select_authenticated ON public.meta_ad_accounts;
CREATE POLICY meta_ad_accounts_select_authenticated ON public.meta_ad_accounts FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_ad_accounts_update_admin ON public.meta_ad_accounts;
CREATE POLICY meta_ad_accounts_update_admin ON public.meta_ad_accounts FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_ad_sets_delete_admin ON public.meta_ad_sets;
CREATE POLICY meta_ad_sets_delete_admin ON public.meta_ad_sets FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_ad_sets_insert_admin ON public.meta_ad_sets;
CREATE POLICY meta_ad_sets_insert_admin ON public.meta_ad_sets FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_ad_sets_select_authenticated ON public.meta_ad_sets;
CREATE POLICY meta_ad_sets_select_authenticated ON public.meta_ad_sets FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_ad_sets_update_admin ON public.meta_ad_sets;
CREATE POLICY meta_ad_sets_update_admin ON public.meta_ad_sets FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_ads_delete_admin ON public.meta_ads;
CREATE POLICY meta_ads_delete_admin ON public.meta_ads FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_ads_insert_admin ON public.meta_ads;
CREATE POLICY meta_ads_insert_admin ON public.meta_ads FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_ads_select_authenticated ON public.meta_ads;
CREATE POLICY meta_ads_select_authenticated ON public.meta_ads FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_ads_update_admin ON public.meta_ads;
CREATE POLICY meta_ads_update_admin ON public.meta_ads FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_api_diagnostic_test_objects_delete_admin ON public.meta_api_diagnostic_test_objects;
CREATE POLICY meta_api_diagnostic_test_objects_delete_admin ON public.meta_api_diagnostic_test_objects FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_api_diagnostic_test_objects_insert_admin ON public.meta_api_diagnostic_test_objects;
CREATE POLICY meta_api_diagnostic_test_objects_insert_admin ON public.meta_api_diagnostic_test_objects FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_api_diagnostic_test_objects_select_authenticated ON public.meta_api_diagnostic_test_objects;
CREATE POLICY meta_api_diagnostic_test_objects_select_authenticated ON public.meta_api_diagnostic_test_objects FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_api_diagnostic_test_objects_update_admin ON public.meta_api_diagnostic_test_objects;
CREATE POLICY meta_api_diagnostic_test_objects_update_admin ON public.meta_api_diagnostic_test_objects FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_api_diagnostics_delete_admin ON public.meta_api_diagnostics;
CREATE POLICY meta_api_diagnostics_delete_admin ON public.meta_api_diagnostics FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_api_diagnostics_insert_admin ON public.meta_api_diagnostics;
CREATE POLICY meta_api_diagnostics_insert_admin ON public.meta_api_diagnostics FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_api_diagnostics_select_authenticated ON public.meta_api_diagnostics;
CREATE POLICY meta_api_diagnostics_select_authenticated ON public.meta_api_diagnostics FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_api_diagnostics_update_admin ON public.meta_api_diagnostics;
CREATE POLICY meta_api_diagnostics_update_admin ON public.meta_api_diagnostics FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_campaigns_delete_admin ON public.meta_campaigns;
CREATE POLICY meta_campaigns_delete_admin ON public.meta_campaigns FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_campaigns_insert_admin ON public.meta_campaigns;
CREATE POLICY meta_campaigns_insert_admin ON public.meta_campaigns FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_campaigns_select_authenticated ON public.meta_campaigns;
CREATE POLICY meta_campaigns_select_authenticated ON public.meta_campaigns FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_campaigns_update_admin ON public.meta_campaigns;
CREATE POLICY meta_campaigns_update_admin ON public.meta_campaigns FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_connections_delete_admin ON public.meta_connections;
CREATE POLICY meta_connections_delete_admin ON public.meta_connections FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_connections_insert_admin ON public.meta_connections;
CREATE POLICY meta_connections_insert_admin ON public.meta_connections FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_connections_select_authenticated ON public.meta_connections;
CREATE POLICY meta_connections_select_authenticated ON public.meta_connections FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_connections_update_admin ON public.meta_connections;
CREATE POLICY meta_connections_update_admin ON public.meta_connections FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_custom_audiences_delete_admin ON public.meta_custom_audiences;
CREATE POLICY meta_custom_audiences_delete_admin ON public.meta_custom_audiences FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_custom_audiences_insert_admin ON public.meta_custom_audiences;
CREATE POLICY meta_custom_audiences_insert_admin ON public.meta_custom_audiences FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_custom_audiences_select_authenticated ON public.meta_custom_audiences;
CREATE POLICY meta_custom_audiences_select_authenticated ON public.meta_custom_audiences FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_custom_audiences_update_admin ON public.meta_custom_audiences;
CREATE POLICY meta_custom_audiences_update_admin ON public.meta_custom_audiences FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_insights_delete_admin ON public.meta_insights;
CREATE POLICY meta_insights_delete_admin ON public.meta_insights FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_insights_insert_admin ON public.meta_insights;
CREATE POLICY meta_insights_insert_admin ON public.meta_insights FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_insights_select_authenticated ON public.meta_insights;
CREATE POLICY meta_insights_select_authenticated ON public.meta_insights FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_insights_update_admin ON public.meta_insights;
CREATE POLICY meta_insights_update_admin ON public.meta_insights FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_lead_forms_delete_admin ON public.meta_lead_forms;
CREATE POLICY meta_lead_forms_delete_admin ON public.meta_lead_forms FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_lead_forms_insert_admin ON public.meta_lead_forms;
CREATE POLICY meta_lead_forms_insert_admin ON public.meta_lead_forms FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_lead_forms_select_authenticated ON public.meta_lead_forms;
CREATE POLICY meta_lead_forms_select_authenticated ON public.meta_lead_forms FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_lead_forms_update_admin ON public.meta_lead_forms;
CREATE POLICY meta_lead_forms_update_admin ON public.meta_lead_forms FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_lead_submissions_delete_admin ON public.meta_lead_submissions;
CREATE POLICY meta_lead_submissions_delete_admin ON public.meta_lead_submissions FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_lead_submissions_insert_admin ON public.meta_lead_submissions;
CREATE POLICY meta_lead_submissions_insert_admin ON public.meta_lead_submissions FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_lead_submissions_select_authenticated ON public.meta_lead_submissions;
CREATE POLICY meta_lead_submissions_select_authenticated ON public.meta_lead_submissions FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_lead_submissions_update_admin ON public.meta_lead_submissions;
CREATE POLICY meta_lead_submissions_update_admin ON public.meta_lead_submissions FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_organic_posts_delete_admin ON public.meta_organic_posts;
CREATE POLICY meta_organic_posts_delete_admin ON public.meta_organic_posts FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_organic_posts_insert_admin ON public.meta_organic_posts;
CREATE POLICY meta_organic_posts_insert_admin ON public.meta_organic_posts FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_organic_posts_select_authenticated ON public.meta_organic_posts;
CREATE POLICY meta_organic_posts_select_authenticated ON public.meta_organic_posts FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_organic_posts_update_admin ON public.meta_organic_posts;
CREATE POLICY meta_organic_posts_update_admin ON public.meta_organic_posts FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_pages_delete_admin ON public.meta_pages;
CREATE POLICY meta_pages_delete_admin ON public.meta_pages FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_pages_insert_admin ON public.meta_pages;
CREATE POLICY meta_pages_insert_admin ON public.meta_pages FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS meta_pages_select_authenticated ON public.meta_pages;
CREATE POLICY meta_pages_select_authenticated ON public.meta_pages FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS meta_pages_update_admin ON public.meta_pages;
CREATE POLICY meta_pages_update_admin ON public.meta_pages FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Admins can view AI log" ON public.notification_ai_log;
CREATE POLICY "Admins can view AI log" ON public.notification_ai_log FOR SELECT TO authenticated
  USING (is_admin_or_manager());
DROP POLICY IF EXISTS "People manage their own dismissals" ON public.notification_banner_dismissals;
CREATE POLICY "People manage their own dismissals" ON public.notification_banner_dismissals FOR ALL TO authenticated
  USING ((user_id = auth.uid()))
  WITH CHECK ((user_id = auth.uid()));
DROP POLICY IF EXISTS "Live banners are readable by their audience" ON public.notification_banners;
CREATE POLICY "Live banners are readable by their audience" ON public.notification_banners FOR SELECT TO public
  USING ((is_active AND ((starts_at IS NULL) OR (starts_at <= now())) AND ((ends_at IS NULL) OR (ends_at > now())) AND banner_audience_matches(audience_type, audience_ids, 'field_sales_app'::text)));
DROP POLICY IF EXISTS "Notification admins create banners" ON public.notification_banners;
CREATE POLICY "Notification admins create banners" ON public.notification_banners FOR INSERT TO authenticated
  WITH CHECK (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_create'::text));
DROP POLICY IF EXISTS "Notification admins delete banners" ON public.notification_banners;
CREATE POLICY "Notification admins delete banners" ON public.notification_banners FOR DELETE TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_delete'::text));
DROP POLICY IF EXISTS "Notification admins edit banners" ON public.notification_banners;
CREATE POLICY "Notification admins edit banners" ON public.notification_banners FOR UPDATE TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_edit'::text));
DROP POLICY IF EXISTS "Notification admins read every banner" ON public.notification_banners;
CREATE POLICY "Notification admins read every banner" ON public.notification_banners FOR SELECT TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_read'::text));
DROP POLICY IF EXISTS operations_limit_reviews_select ON public.operations_limit_reviews;
CREATE POLICY operations_limit_reviews_select ON public.operations_limit_reviews FOR SELECT TO authenticated
  USING (((user_id = auth.uid()) OR user_has_permission(auth.uid(), 'operations_config'::text, 'can_edit'::text)));
DROP POLICY IF EXISTS operations_limit_reviews_update ON public.operations_limit_reviews;
CREATE POLICY operations_limit_reviews_update ON public.operations_limit_reviews FOR UPDATE TO authenticated
  USING (user_has_permission(auth.uid(), 'operations_config'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'operations_config'::text, 'can_edit'::text));
DROP POLICY IF EXISTS "People manage their own spotlight dismissals" ON public.performance_banner_dismissals;
CREATE POLICY "People manage their own spotlight dismissals" ON public.performance_banner_dismissals FOR ALL TO public
  USING ((user_id = auth.uid()))
  WITH CHECK ((user_id = auth.uid()));
DROP POLICY IF EXISTS "Live spotlights are readable by their audience" ON public.performance_banners;
CREATE POLICY "Live spotlights are readable by their audience" ON public.performance_banners FOR SELECT TO public
  USING ((is_active AND (starts_at <= now()) AND ((ends_at IS NULL) OR (ends_at > now())) AND banner_audience_matches(audience_type, audience_ids, 'field_sales_app'::text)));
DROP POLICY IF EXISTS "Notification admins create scoreboards" ON public.performance_banners;
CREATE POLICY "Notification admins create scoreboards" ON public.performance_banners FOR INSERT TO public
  WITH CHECK (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_create'::text));
DROP POLICY IF EXISTS "Notification admins delete scoreboards" ON public.performance_banners;
CREATE POLICY "Notification admins delete scoreboards" ON public.performance_banners FOR DELETE TO public
  USING (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_delete'::text));
DROP POLICY IF EXISTS "Notification admins edit scoreboards" ON public.performance_banners;
CREATE POLICY "Notification admins edit scoreboards" ON public.performance_banners FOR UPDATE TO public
  USING (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_edit'::text));
DROP POLICY IF EXISTS "Notification admins read every scoreboard" ON public.performance_banners;
CREATE POLICY "Notification admins read every scoreboard" ON public.performance_banners FOR SELECT TO public
  USING (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_read'::text));
DROP POLICY IF EXISTS person_engagement_scores_delete_admin ON public.person_engagement_scores;
CREATE POLICY person_engagement_scores_delete_admin ON public.person_engagement_scores FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS person_engagement_scores_insert_admin ON public.person_engagement_scores;
CREATE POLICY person_engagement_scores_insert_admin ON public.person_engagement_scores FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS person_engagement_scores_select_authenticated ON public.person_engagement_scores;
CREATE POLICY person_engagement_scores_select_authenticated ON public.person_engagement_scores FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS person_engagement_scores_update_admin ON public.person_engagement_scores;
CREATE POLICY person_engagement_scores_update_admin ON public.person_engagement_scores FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS pbe_audit_read ON public.price_book_entry_audit;
CREATE POLICY pbe_audit_read ON public.price_book_entry_audit FOR SELECT TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_price_book'::text, 'can_read'::text));
DROP POLICY IF EXISTS price_book_setup_tasks_insert ON public.price_book_setup_tasks;
CREATE POLICY price_book_setup_tasks_insert ON public.price_book_setup_tasks FOR INSERT TO authenticated
  WITH CHECK (user_has_permission(auth.uid(), 'admin_price_book'::text, 'can_edit'::text));
DROP POLICY IF EXISTS price_book_setup_tasks_read ON public.price_book_setup_tasks;
CREATE POLICY price_book_setup_tasks_read ON public.price_book_setup_tasks FOR SELECT TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_price_book'::text, 'can_read'::text));
DROP POLICY IF EXISTS price_book_setup_tasks_write ON public.price_book_setup_tasks;
CREATE POLICY price_book_setup_tasks_write ON public.price_book_setup_tasks FOR UPDATE TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_price_book'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'admin_price_book'::text, 'can_edit'::text));
DROP POLICY IF EXISTS po_review_log_select ON public.primary_order_review_log;
CREATE POLICY po_review_log_select ON public.primary_order_review_log FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM primary_orders po
  WHERE ((po.id = primary_order_review_log.order_id) AND ((po.created_by_user_id = auth.uid()) OR (po.placed_on_behalf_by = auth.uid()) OR (po.source_distributor_id = get_distributor_id_for_auth_user()) OR is_subordinate_of(auth.uid(), po.created_by_user_id) OR user_has_permission(auth.uid(), 'module_primary_orders'::text, 'can_view_all'::text) OR is_system_admin(auth.uid()))))));
DROP POLICY IF EXISTS process_gate_overrides_read ON public.process_gate_overrides;
CREATE POLICY process_gate_overrides_read ON public.process_gate_overrides FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS process_gate_overrides_write ON public.process_gate_overrides;
CREATE POLICY process_gate_overrides_write ON public.process_gate_overrides FOR ALL TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_feature_toggle'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'admin_feature_toggle'::text, 'can_edit'::text));
DROP POLICY IF EXISTS process_gates_read ON public.process_gates;
CREATE POLICY process_gates_read ON public.process_gates FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS process_gates_write ON public.process_gates;
CREATE POLICY process_gates_write ON public.process_gates FOR ALL TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_feature_toggle'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'admin_feature_toggle'::text, 'can_edit'::text));
DROP POLICY IF EXISTS "Admins can view product audit log" ON public.product_audit_log;
CREATE POLICY "Admins can view product audit log" ON public.product_audit_log FOR SELECT TO public
  USING ((is_system_admin(auth.uid()) OR user_has_permission(auth.uid(), 'admin_products'::text, 'can_read'::text)));
DROP POLICY IF EXISTS audit_insert_service ON public.product_audit_log;
CREATE POLICY audit_insert_service ON public.product_audit_log FOR INSERT TO authenticated
  WITH CHECK (true);
DROP POLICY IF EXISTS audit_insert_service ON public.product_price_change_log;
CREATE POLICY audit_insert_service ON public.product_price_change_log FOR INSERT TO public
  WITH CHECK (true);
DROP POLICY IF EXISTS audit_select_admin_only ON public.product_price_change_log;
CREATE POLICY audit_select_admin_only ON public.product_price_change_log FOR SELECT TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Admins can view scheme audit" ON public.product_scheme_audit;
CREATE POLICY "Admins can view scheme audit" ON public.product_scheme_audit FOR SELECT TO authenticated
  USING (is_admin_or_manager());
DROP POLICY IF EXISTS product_scheme_audit_follows_scheme_visibility ON public.product_scheme_audit;
CREATE POLICY product_scheme_audit_follows_scheme_visibility ON public.product_scheme_audit FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM product_schemes ps
  WHERE (ps.id = product_scheme_audit.scheme_id))));
DROP POLICY IF EXISTS help_agents_read_auth ON public.quickapp_help_agents;
CREATE POLICY help_agents_read_auth ON public.quickapp_help_agents FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS help_articles_read_all ON public.quickapp_help_articles;
CREATE POLICY help_articles_read_all ON public.quickapp_help_articles FOR SELECT TO public
  USING ((is_active = true));
DROP POLICY IF EXISTS help_logs_admin_read ON public.quickapp_help_logs;
CREATE POLICY help_logs_admin_read ON public.quickapp_help_logs FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role));
DROP POLICY IF EXISTS rb_folders_delete ON public.rb_report_folders;
CREATE POLICY rb_folders_delete ON public.rb_report_folders FOR DELETE TO authenticated
  USING (rb_can_manage_reports());
DROP POLICY IF EXISTS rb_folders_insert ON public.rb_report_folders;
CREATE POLICY rb_folders_insert ON public.rb_report_folders FOR INSERT TO authenticated
  WITH CHECK (rb_can_manage_reports());
DROP POLICY IF EXISTS rb_folders_read ON public.rb_report_folders;
CREATE POLICY rb_folders_read ON public.rb_report_folders FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS rb_folders_update ON public.rb_report_folders;
CREATE POLICY rb_folders_update ON public.rb_report_folders FOR UPDATE TO authenticated
  USING (rb_can_manage_reports())
  WITH CHECK (rb_can_manage_reports());
DROP POLICY IF EXISTS rb_pins_own ON public.rb_report_pins;
CREATE POLICY rb_pins_own ON public.rb_report_pins FOR ALL TO authenticated
  USING ((user_id = auth.uid()))
  WITH CHECK ((user_id = auth.uid()));
DROP POLICY IF EXISTS rb_reports_delete ON public.rb_saved_reports;
CREATE POLICY rb_reports_delete ON public.rb_saved_reports FOR DELETE TO authenticated
  USING (rb_can_manage_reports());
DROP POLICY IF EXISTS rb_reports_insert ON public.rb_saved_reports;
CREATE POLICY rb_reports_insert ON public.rb_saved_reports FOR INSERT TO authenticated
  WITH CHECK (rb_can_manage_reports());
DROP POLICY IF EXISTS rb_reports_read ON public.rb_saved_reports;
CREATE POLICY rb_reports_read ON public.rb_saved_reports FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS rb_reports_update ON public.rb_saved_reports;
CREATE POLICY rb_reports_update ON public.rb_saved_reports FOR UPDATE TO authenticated
  USING (rb_can_manage_reports())
  WITH CHECK (rb_can_manage_reports());
DROP POLICY IF EXISTS "Admins/managers manage report definitions" ON public.report_definitions;
CREATE POLICY "Admins/managers manage report definitions" ON public.report_definitions FOR ALL TO public
  USING (is_admin_or_manager())
  WITH CHECK (is_admin_or_manager());
DROP POLICY IF EXISTS "Recipients can read linked definition" ON public.report_definitions;
CREATE POLICY "Recipients can read linked definition" ON public.report_definitions FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM report_subscriptions s
  WHERE ((s.report_definition_id = report_definitions.id) AND ((auth.uid() = s.created_by) OR (auth.uid() = ANY (s.recipient_user_ids)))))));
DROP POLICY IF EXISTS "Admins can view delivery claims" ON public.report_delivery_claims;
CREATE POLICY "Admins can view delivery claims" ON public.report_delivery_claims FOR SELECT TO authenticated
  USING (is_admin_or_manager());
DROP POLICY IF EXISTS "Admins/managers read delivery log" ON public.report_delivery_log;
CREATE POLICY "Admins/managers read delivery log" ON public.report_delivery_log FOR SELECT TO public
  USING (is_admin_or_manager());
DROP POLICY IF EXISTS "Recipients read own delivery log" ON public.report_delivery_log;
CREATE POLICY "Recipients read own delivery log" ON public.report_delivery_log FOR SELECT TO authenticated
  USING ((auth.uid() = recipient_user_id));
DROP POLICY IF EXISTS "Admins/managers manage subscriptions" ON public.report_subscriptions;
CREATE POLICY "Admins/managers manage subscriptions" ON public.report_subscriptions FOR ALL TO public
  USING (is_admin_or_manager())
  WITH CHECK (is_admin_or_manager());
DROP POLICY IF EXISTS "Recipients or creator can read subscription" ON public.report_subscriptions;
CREATE POLICY "Recipients or creator can read subscription" ON public.report_subscriptions FOR SELECT TO authenticated
  USING (((auth.uid() = created_by) OR (auth.uid() = ANY (recipient_user_ids))));
DROP POLICY IF EXISTS "Admins or managers can manage datasets" ON public.reportable_datasets;
CREATE POLICY "Admins or managers can manage datasets" ON public.reportable_datasets FOR ALL TO authenticated
  USING (is_admin_or_manager())
  WITH CHECK (is_admin_or_manager());
DROP POLICY IF EXISTS "Anyone signed in can read active datasets" ON public.reportable_datasets;
CREATE POLICY "Anyone signed in can read active datasets" ON public.reportable_datasets FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS retailer_form_config_edit ON public.retailer_form_config;
CREATE POLICY retailer_form_config_edit ON public.retailer_form_config FOR UPDATE TO authenticated
  USING (user_has_permission(auth.uid(), 'admin_retail_mgmt'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'admin_retail_mgmt'::text, 'can_edit'::text));
DROP POLICY IF EXISTS retailer_form_config_read ON public.retailer_form_config;
CREATE POLICY retailer_form_config_read ON public.retailer_form_config FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS "admins manage tiers" ON public.retailer_loyalty_tiers;
CREATE POLICY "admins manage tiers" ON public.retailer_loyalty_tiers FOR ALL TO authenticated
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "anyone signed in can read tiers" ON public.retailer_loyalty_tiers;
CREATE POLICY "anyone signed in can read tiers" ON public.retailer_loyalty_tiers FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS retailer_merge_log_select ON public.retailer_merge_log;
CREATE POLICY retailer_merge_log_select ON public.retailer_merge_log FOR SELECT TO authenticated
  USING (((merged_by = auth.uid()) OR user_has_permission(auth.uid(), 'action_retailer_merge'::text, 'can_read'::text) OR user_has_permission(auth.uid(), 'module_all_retailers'::text, 'can_read'::text)));
DROP POLICY IF EXISTS scheme_applications_insert ON public.scheme_applications;
CREATE POLICY scheme_applications_insert ON public.scheme_applications FOR INSERT TO authenticated
  WITH CHECK ((((order_level = 'secondary'::text) AND (EXISTS ( SELECT 1
   FROM orders o
  WHERE (o.id = scheme_applications.order_id)))) OR ((order_level = 'primary'::text) AND (EXISTS ( SELECT 1
   FROM primary_orders po
  WHERE (po.id = scheme_applications.order_id))))));
DROP POLICY IF EXISTS scheme_applications_select ON public.scheme_applications;
CREATE POLICY scheme_applications_select ON public.scheme_applications FOR SELECT TO authenticated
  USING ((((order_level = 'secondary'::text) AND (EXISTS ( SELECT 1
   FROM orders o
  WHERE (o.id = scheme_applications.order_id)))) OR ((order_level = 'primary'::text) AND (EXISTS ( SELECT 1
   FROM primary_orders po
  WHERE (po.id = scheme_applications.order_id))))));
DROP POLICY IF EXISTS scheme_applications_update ON public.scheme_applications;
CREATE POLICY scheme_applications_update ON public.scheme_applications FOR UPDATE TO authenticated
  USING ((((order_level = 'secondary'::text) AND (EXISTS ( SELECT 1
   FROM orders o
  WHERE (o.id = scheme_applications.order_id)))) OR ((order_level = 'primary'::text) AND (EXISTS ( SELECT 1
   FROM primary_orders po
  WHERE (po.id = scheme_applications.order_id))))));
DROP POLICY IF EXISTS scheme_free_product_stock_movements_select ON public.scheme_free_product_stock_movements;
CREATE POLICY scheme_free_product_stock_movements_select ON public.scheme_free_product_stock_movements FOR SELECT TO public
  USING (user_has_permission(auth.uid(), 'module_schemes'::text, 'can_read'::text));
DROP POLICY IF EXISTS scheme_free_products_anon_read_active ON public.scheme_free_products;
CREATE POLICY scheme_free_products_anon_read_active ON public.scheme_free_products FOR SELECT TO anon
  USING ((is_active = true));
DROP POLICY IF EXISTS scheme_free_products_authenticated_read_active ON public.scheme_free_products;
CREATE POLICY scheme_free_products_authenticated_read_active ON public.scheme_free_products FOR SELECT TO authenticated
  USING ((is_active = true));
DROP POLICY IF EXISTS scheme_free_products_delete ON public.scheme_free_products;
CREATE POLICY scheme_free_products_delete ON public.scheme_free_products FOR DELETE TO public
  USING (user_has_permission(auth.uid(), 'action_scheme_delete'::text, 'can_delete'::text));
DROP POLICY IF EXISTS scheme_free_products_insert ON public.scheme_free_products;
CREATE POLICY scheme_free_products_insert ON public.scheme_free_products FOR INSERT TO public
  WITH CHECK (user_has_permission(auth.uid(), 'action_scheme_create'::text, 'can_create'::text));
DROP POLICY IF EXISTS scheme_free_products_select ON public.scheme_free_products;
CREATE POLICY scheme_free_products_select ON public.scheme_free_products FOR SELECT TO public
  USING (user_has_permission(auth.uid(), 'module_schemes'::text, 'can_read'::text));
DROP POLICY IF EXISTS scheme_free_products_update ON public.scheme_free_products;
CREATE POLICY scheme_free_products_update ON public.scheme_free_products FOR UPDATE TO public
  USING (user_has_permission(auth.uid(), 'action_scheme_edit'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'action_scheme_edit'::text, 'can_edit'::text));
DROP POLICY IF EXISTS sadj_appr_read ON public.stock_adjustment_approvals;
CREATE POLICY sadj_appr_read ON public.stock_adjustment_approvals FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM stock_adjustments a
  WHERE (a.id = stock_adjustment_approvals.adjustment_id))));
DROP POLICY IF EXISTS sadj_att_read ON public.stock_adjustment_attachments;
CREATE POLICY sadj_att_read ON public.stock_adjustment_attachments FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM stock_adjustments a
  WHERE (a.id = stock_adjustment_attachments.adjustment_id))));
DROP POLICY IF EXISTS sadj_items_read ON public.stock_adjustment_items;
CREATE POLICY sadj_items_read ON public.stock_adjustment_items FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM stock_adjustments a
  WHERE (a.id = stock_adjustment_items.adjustment_id))));
DROP POLICY IF EXISTS sar_read ON public.stock_adjustment_reasons;
CREATE POLICY sar_read ON public.stock_adjustment_reasons FOR SELECT TO public
  USING ((auth.uid() IS NOT NULL));
DROP POLICY IF EXISTS sadj_read ON public.stock_adjustments;
CREATE POLICY sadj_read ON public.stock_adjustments FOR SELECT TO public
  USING (((EXISTS ( SELECT 1
   FROM distributor_users du
  WHERE ((du.auth_user_id = auth.uid()) AND (du.distributor_id = stock_adjustments.distributor_id) AND (du.is_active = true)))) OR can_view_distributor(distributor_id) OR has_role(auth.uid(), 'admin'::app_role) OR is_system_admin(auth.uid())));
DROP POLICY IF EXISTS "Distributors can view their transfer items" ON public.stock_transfer_items;
CREATE POLICY "Distributors can view their transfer items" ON public.stock_transfer_items FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM stock_transfers t
  WHERE ((t.id = stock_transfer_items.transfer_id) AND ((EXISTS ( SELECT 1
           FROM distributor_users du
          WHERE ((du.auth_user_id = auth.uid()) AND (du.distributor_id = t.distributor_id) AND (du.is_active = true)))) OR has_role(auth.uid(), 'admin'::app_role) OR is_system_admin(auth.uid()) OR can_view_distributor(t.distributor_id))))));
DROP POLICY IF EXISTS "Distributors can view their transfer receipt items" ON public.stock_transfer_receipt_items;
CREATE POLICY "Distributors can view their transfer receipt items" ON public.stock_transfer_receipt_items FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM (stock_transfer_receipts r
     JOIN stock_transfers t ON ((t.id = r.transfer_id)))
  WHERE ((r.id = stock_transfer_receipt_items.receipt_id) AND ((EXISTS ( SELECT 1
           FROM distributor_users du
          WHERE ((du.auth_user_id = auth.uid()) AND (du.distributor_id = t.distributor_id) AND (du.is_active = true)))) OR has_role(auth.uid(), 'admin'::app_role) OR is_system_admin(auth.uid()) OR can_view_distributor(t.distributor_id))))));
DROP POLICY IF EXISTS "Distributors can view their transfer receipts" ON public.stock_transfer_receipts;
CREATE POLICY "Distributors can view their transfer receipts" ON public.stock_transfer_receipts FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM stock_transfers t
  WHERE ((t.id = stock_transfer_receipts.transfer_id) AND ((EXISTS ( SELECT 1
           FROM distributor_users du
          WHERE ((du.auth_user_id = auth.uid()) AND (du.distributor_id = t.distributor_id) AND (du.is_active = true)))) OR has_role(auth.uid(), 'admin'::app_role) OR is_system_admin(auth.uid()) OR can_view_distributor(t.distributor_id))))));
DROP POLICY IF EXISTS "Distributors can view their transfer history" ON public.stock_transfer_status_history;
CREATE POLICY "Distributors can view their transfer history" ON public.stock_transfer_status_history FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM stock_transfers t
  WHERE ((t.id = stock_transfer_status_history.transfer_id) AND ((EXISTS ( SELECT 1
           FROM distributor_users du
          WHERE ((du.auth_user_id = auth.uid()) AND (du.distributor_id = t.distributor_id) AND (du.is_active = true)))) OR has_role(auth.uid(), 'admin'::app_role) OR is_system_admin(auth.uid()) OR can_view_distributor(t.distributor_id))))));
DROP POLICY IF EXISTS "Distributors can view their transfers" ON public.stock_transfers;
CREATE POLICY "Distributors can view their transfers" ON public.stock_transfers FOR SELECT TO public
  USING (((EXISTS ( SELECT 1
   FROM distributor_users du
  WHERE ((du.auth_user_id = auth.uid()) AND (du.distributor_id = stock_transfers.distributor_id) AND (du.is_active = true)))) OR has_role(auth.uid(), 'admin'::app_role) OR is_system_admin(auth.uid()) OR can_view_distributor(distributor_id)));
DROP POLICY IF EXISTS ucd_read ON public.uom_category_display;
CREATE POLICY ucd_read ON public.uom_category_display FOR SELECT TO public
  USING ((auth.uid() IS NOT NULL));
DROP POLICY IF EXISTS user_distributors_select ON public.user_distributors;
CREATE POLICY user_distributors_select ON public.user_distributors FOR SELECT TO public
  USING ((auth.uid() IS NOT NULL));
DROP POLICY IF EXISTS user_distributors_write ON public.user_distributors;
CREATE POLICY user_distributors_write ON public.user_distributors FOR ALL TO public
  USING (user_has_permission(auth.uid(), 'module_user_management'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'module_user_management'::text, 'can_edit'::text));
DROP POLICY IF EXISTS van_day_postings_read ON public.van_day_postings;
CREATE POLICY van_day_postings_read ON public.van_day_postings FOR SELECT TO authenticated
  USING (is_admin_or_manager());
DROP POLICY IF EXISTS "amend van expenses" ON public.van_expenses;
CREATE POLICY "amend van expenses" ON public.van_expenses FOR UPDATE TO authenticated
  USING (((recorded_by = auth.uid()) OR is_admin_or_manager()))
  WITH CHECK (((recorded_by = auth.uid()) OR is_admin_or_manager()));
DROP POLICY IF EXISTS "read van expenses" ON public.van_expenses;
CREATE POLICY "read van expenses" ON public.van_expenses FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS "record van expenses" ON public.van_expenses;
CREATE POLICY "record van expenses" ON public.van_expenses FOR INSERT TO authenticated
  WITH CHECK ((auth.uid() IS NOT NULL));
DROP POLICY IF EXISTS "remove van expenses" ON public.van_expenses;
CREATE POLICY "remove van expenses" ON public.van_expenses FOR DELETE TO authenticated
  USING (((recorded_by = auth.uid()) OR is_admin_or_manager()));
DROP POLICY IF EXISTS "read odometer" ON public.van_odometer_readings;
CREATE POLICY "read odometer" ON public.van_odometer_readings FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS "manage service schedule" ON public.van_service_schedule;
CREATE POLICY "manage service schedule" ON public.van_service_schedule FOR ALL TO authenticated
  USING (is_admin_or_manager())
  WITH CHECK (is_admin_or_manager());
DROP POLICY IF EXISTS "read service schedule" ON public.van_service_schedule;
CREATE POLICY "read service schedule" ON public.van_service_schedule FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS "View settlement log for visible van days" ON public.van_settlement_log;
CREATE POLICY "View settlement log for visible van days" ON public.van_settlement_log FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM van_stock vs
  WHERE (vs.id = van_settlement_log.van_stock_id))));
DROP POLICY IF EXISTS whatsapp_link_clicks_delete_admin ON public.whatsapp_link_clicks;
CREATE POLICY whatsapp_link_clicks_delete_admin ON public.whatsapp_link_clicks FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_link_clicks_insert_admin ON public.whatsapp_link_clicks;
CREATE POLICY whatsapp_link_clicks_insert_admin ON public.whatsapp_link_clicks FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_link_clicks_select_authenticated ON public.whatsapp_link_clicks;
CREATE POLICY whatsapp_link_clicks_select_authenticated ON public.whatsapp_link_clicks FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS whatsapp_link_clicks_update_admin ON public.whatsapp_link_clicks;
CREATE POLICY whatsapp_link_clicks_update_admin ON public.whatsapp_link_clicks FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_message_log_delete_admin ON public.whatsapp_message_log;
CREATE POLICY whatsapp_message_log_delete_admin ON public.whatsapp_message_log FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_message_log_insert_admin ON public.whatsapp_message_log;
CREATE POLICY whatsapp_message_log_insert_admin ON public.whatsapp_message_log FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_message_log_select_authenticated ON public.whatsapp_message_log;
CREATE POLICY whatsapp_message_log_select_authenticated ON public.whatsapp_message_log FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS whatsapp_message_log_update_admin ON public.whatsapp_message_log;
CREATE POLICY whatsapp_message_log_update_admin ON public.whatsapp_message_log FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_messages_delete_admin ON public.whatsapp_messages;
CREATE POLICY whatsapp_messages_delete_admin ON public.whatsapp_messages FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_messages_insert_admin ON public.whatsapp_messages;
CREATE POLICY whatsapp_messages_insert_admin ON public.whatsapp_messages FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_messages_select_authenticated ON public.whatsapp_messages;
CREATE POLICY whatsapp_messages_select_authenticated ON public.whatsapp_messages FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS whatsapp_messages_update_admin ON public.whatsapp_messages;
CREATE POLICY whatsapp_messages_update_admin ON public.whatsapp_messages FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_pricing_config_delete_admin ON public.whatsapp_pricing_config;
CREATE POLICY whatsapp_pricing_config_delete_admin ON public.whatsapp_pricing_config FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_pricing_config_insert_admin ON public.whatsapp_pricing_config;
CREATE POLICY whatsapp_pricing_config_insert_admin ON public.whatsapp_pricing_config FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_pricing_config_select_authenticated ON public.whatsapp_pricing_config;
CREATE POLICY whatsapp_pricing_config_select_authenticated ON public.whatsapp_pricing_config FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS whatsapp_pricing_config_update_admin ON public.whatsapp_pricing_config;
CREATE POLICY whatsapp_pricing_config_update_admin ON public.whatsapp_pricing_config FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_requests_delete_admin ON public.whatsapp_requests;
CREATE POLICY whatsapp_requests_delete_admin ON public.whatsapp_requests FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_requests_insert_admin ON public.whatsapp_requests;
CREATE POLICY whatsapp_requests_insert_admin ON public.whatsapp_requests FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_requests_select_authenticated ON public.whatsapp_requests;
CREATE POLICY whatsapp_requests_select_authenticated ON public.whatsapp_requests FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS whatsapp_requests_update_admin ON public.whatsapp_requests;
CREATE POLICY whatsapp_requests_update_admin ON public.whatsapp_requests FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_templates_delete_admin ON public.whatsapp_templates;
CREATE POLICY whatsapp_templates_delete_admin ON public.whatsapp_templates FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_templates_insert_admin ON public.whatsapp_templates;
CREATE POLICY whatsapp_templates_insert_admin ON public.whatsapp_templates FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_templates_select_authenticated ON public.whatsapp_templates;
CREATE POLICY whatsapp_templates_select_authenticated ON public.whatsapp_templates FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS whatsapp_templates_update_admin ON public.whatsapp_templates;
CREATE POLICY whatsapp_templates_update_admin ON public.whatsapp_templates FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_tracked_links_delete_admin ON public.whatsapp_tracked_links;
CREATE POLICY whatsapp_tracked_links_delete_admin ON public.whatsapp_tracked_links FOR DELETE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_tracked_links_insert_admin ON public.whatsapp_tracked_links;
CREATE POLICY whatsapp_tracked_links_insert_admin ON public.whatsapp_tracked_links FOR INSERT TO public
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS whatsapp_tracked_links_select_authenticated ON public.whatsapp_tracked_links;
CREATE POLICY whatsapp_tracked_links_select_authenticated ON public.whatsapp_tracked_links FOR SELECT TO public
  USING ((auth.role() = 'authenticated'::text));
DROP POLICY IF EXISTS whatsapp_tracked_links_update_admin ON public.whatsapp_tracked_links;
CREATE POLICY whatsapp_tracked_links_update_admin ON public.whatsapp_tracked_links FOR UPDATE TO public
  USING (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Authenticated read zoho sync log" ON public.zoho_sync_log;
CREATE POLICY "Authenticated read zoho sync log" ON public.zoho_sync_log FOR SELECT TO authenticated
  USING (true);
DROP POLICY IF EXISTS "Service role writes zoho sync log" ON public.zoho_sync_log;
CREATE POLICY "Service role writes zoho sync log" ON public.zoho_sync_log FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- ----------------------------------------------------------------------
-- Access rules of the new tables: which signed-in or signed-out callers may try at all
-- ----------------------------------------------------------------------
REVOKE ALL ON public.activity_tiers FROM anon, authenticated;
GRANT SELECT ON public.activity_tiers TO anon;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.activity_tiers TO authenticated;
REVOKE ALL ON public.agentic_marketing_runs FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.agentic_marketing_runs TO authenticated;
REVOKE ALL ON public.agentic_marketing_settings FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.agentic_marketing_settings TO authenticated;
REVOKE ALL ON public.ai_pitch_feedback FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.ai_pitch_feedback TO authenticated;
REVOKE ALL ON public.beat_design_beats FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.beat_design_beats TO authenticated;
REVOKE ALL ON public.beat_design_runs FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.beat_design_runs TO authenticated;
REVOKE ALL ON public.beat_design_stops FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.beat_design_stops TO authenticated;
REVOKE ALL ON public.beat_design_undo FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.beat_design_undo TO authenticated;
REVOKE ALL ON public.competency_calculation_runs FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.competency_calculation_runs TO authenticated;
REVOKE ALL ON public.db_health_objects FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.db_health_objects TO authenticated;
REVOKE ALL ON public.db_health_snapshots FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.db_health_snapshots TO authenticated;
REVOKE ALL ON public.distributor_invoice_settings FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.distributor_invoice_settings TO authenticated;
REVOKE ALL ON public.distributor_stock_snapshots FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.distributor_stock_snapshots TO authenticated;
REVOKE ALL ON public.document_counters FROM anon, authenticated;
REVOKE ALL ON public.employee_directory FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.employee_directory TO authenticated;
REVOKE ALL ON public.employee_market_visits FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.employee_market_visits TO authenticated;
REVOKE ALL ON public.exchange_rates FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.exchange_rates TO authenticated;
REVOKE ALL ON public.feedback_module_config FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.feedback_module_config TO authenticated;
REVOKE ALL ON public.feedback_responses FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.feedback_responses TO authenticated;
REVOKE ALL ON public.fleet_api_config FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.fleet_api_config TO authenticated;
REVOKE ALL ON public.fleet_api_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.fleet_api_log TO authenticated;
REVOKE ALL ON public.gam_points_targets FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.gam_points_targets TO authenticated;
REVOKE ALL ON public.gamification_condition_fields FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.gamification_condition_fields TO authenticated;
REVOKE ALL ON public.gamification_points_history FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.gamification_points_history TO authenticated;
REVOKE ALL ON public.gamification_settings FROM anon, authenticated;
GRANT SELECT ON public.gamification_settings TO anon;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.gamification_settings TO authenticated;
REVOKE ALL ON public.gamification_trigger_catalog FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.gamification_trigger_catalog TO authenticated;
REVOKE ALL ON public.google_ads_audit_log FROM anon, authenticated;
REVOKE ALL ON public.google_ads_campaign_drafts FROM anon, authenticated;
REVOKE ALL ON public.google_ads_settings FROM anon, authenticated;
REVOKE ALL ON public.influencer_referrals FROM anon, authenticated;
GRANT INSERT, SELECT ON public.influencer_referrals TO anon;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.influencer_referrals TO authenticated;
REVOKE ALL ON public.influencer_retailer_map FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.influencer_retailer_map TO authenticated;
REVOKE ALL ON public.influencers FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.influencers TO authenticated;
REVOKE ALL ON public.inst_leads_journey_enrollments FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.inst_leads_journey_enrollments TO authenticated;
REVOKE ALL ON public.inst_leads_journey_excluded_contacts FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.inst_leads_journey_excluded_contacts TO authenticated;
REVOKE ALL ON public.inventory_movement_types FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.inventory_movement_types TO authenticated;
REVOKE ALL ON public.invoice_compression_lock FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.invoice_compression_lock TO authenticated;
REVOKE ALL ON public.invoice_compression_logs FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.invoice_compression_logs TO authenticated;
REVOKE ALL ON public.invoice_generation_failures FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.invoice_generation_failures TO authenticated;
REVOKE ALL ON public.journey_cost_settings FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.journey_cost_settings TO authenticated;
REVOKE ALL ON public.journey_enrollments FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.journey_enrollments TO authenticated;
REVOKE ALL ON public.journey_excluded_contacts FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.journey_excluded_contacts TO authenticated;
REVOKE ALL ON public.journey_message_events FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.journey_message_events TO authenticated;
REVOKE ALL ON public.journey_message_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.journey_message_log TO authenticated;
REVOKE ALL ON public.journey_meta_ad_links FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.journey_meta_ad_links TO authenticated;
REVOKE ALL ON public.journey_relative_fires FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.journey_relative_fires TO authenticated;
REVOKE ALL ON public.journey_retry_schedule FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.journey_retry_schedule TO authenticated;
REVOKE ALL ON public.journey_schedules FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.journey_schedules TO authenticated;
REVOKE ALL ON public.journeys FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.journeys TO authenticated;
REVOKE ALL ON public.loyalty_tier_awards FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.loyalty_tier_awards TO authenticated;
REVOKE ALL ON public.loyalty_tier_config FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.loyalty_tier_config TO authenticated;
REVOKE ALL ON public.marketing_contact_engagement_scores FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.marketing_contact_engagement_scores TO authenticated;
REVOKE ALL ON public.marketing_contact_list_view_members FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.marketing_contact_list_view_members TO authenticated;
REVOKE ALL ON public.marketing_contact_list_views FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.marketing_contact_list_views TO authenticated;
REVOKE ALL ON public.marketing_contacts FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.marketing_contacts TO authenticated;
REVOKE ALL ON public.marketing_journey_enrollments FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.marketing_journey_enrollments TO authenticated;
REVOKE ALL ON public.marketing_journey_excluded_contacts FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.marketing_journey_excluded_contacts TO authenticated;
REVOKE ALL ON public.marketing_leads_activity_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.marketing_leads_activity_log TO authenticated;
REVOKE ALL ON public.meta_ad_accounts FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_ad_accounts TO authenticated;
REVOKE ALL ON public.meta_ad_sets FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_ad_sets TO authenticated;
REVOKE ALL ON public.meta_ads FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_ads TO authenticated;
REVOKE ALL ON public.meta_api_diagnostic_test_objects FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_api_diagnostic_test_objects TO authenticated;
REVOKE ALL ON public.meta_api_diagnostics FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_api_diagnostics TO authenticated;
REVOKE ALL ON public.meta_campaigns FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_campaigns TO authenticated;
REVOKE ALL ON public.meta_connections FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_connections TO authenticated;
REVOKE ALL ON public.meta_custom_audiences FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_custom_audiences TO authenticated;
REVOKE ALL ON public.meta_insights FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_insights TO authenticated;
REVOKE ALL ON public.meta_lead_forms FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_lead_forms TO authenticated;
REVOKE ALL ON public.meta_lead_submissions FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_lead_submissions TO authenticated;
REVOKE ALL ON public.meta_organic_posts FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_organic_posts TO authenticated;
REVOKE ALL ON public.meta_pages FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.meta_pages TO authenticated;
REVOKE ALL ON public.notification_ai_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.notification_ai_log TO authenticated;
REVOKE ALL ON public.notification_banner_dismissals FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.notification_banner_dismissals TO authenticated;
REVOKE ALL ON public.notification_banners FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.notification_banners TO authenticated;
REVOKE ALL ON public.operations_limit_reviews FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.operations_limit_reviews TO authenticated;
REVOKE ALL ON public.performance_banner_dismissals FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.performance_banner_dismissals TO authenticated;
REVOKE ALL ON public.performance_banners FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.performance_banners TO authenticated;
REVOKE ALL ON public.person_engagement_scores FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.person_engagement_scores TO authenticated;
REVOKE ALL ON public.price_book_entry_audit FROM anon, authenticated;
GRANT SELECT ON public.price_book_entry_audit TO authenticated;
REVOKE ALL ON public.price_book_setup_tasks FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.price_book_setup_tasks TO authenticated;
REVOKE ALL ON public.primary_order_review_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.primary_order_review_log TO authenticated;
REVOKE ALL ON public.process_gate_overrides FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.process_gate_overrides TO authenticated;
REVOKE ALL ON public.process_gates FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.process_gates TO authenticated;
REVOKE ALL ON public.product_audit_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.product_audit_log TO authenticated;
REVOKE ALL ON public.product_price_change_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.product_price_change_log TO authenticated;
REVOKE ALL ON public.product_scheme_audit FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.product_scheme_audit TO authenticated;
REVOKE ALL ON public.quickapp_help_agents FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.quickapp_help_agents TO authenticated;
REVOKE ALL ON public.quickapp_help_articles FROM anon, authenticated;
GRANT SELECT ON public.quickapp_help_articles TO anon;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.quickapp_help_articles TO authenticated;
REVOKE ALL ON public.quickapp_help_logs FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.quickapp_help_logs TO authenticated;
REVOKE ALL ON public.rb_report_folders FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.rb_report_folders TO authenticated;
REVOKE ALL ON public.rb_report_pins FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.rb_report_pins TO authenticated;
REVOKE ALL ON public.rb_saved_reports FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.rb_saved_reports TO authenticated;
REVOKE ALL ON public.report_definitions FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.report_definitions TO authenticated;
REVOKE ALL ON public.report_delivery_claims FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.report_delivery_claims TO authenticated;
REVOKE ALL ON public.report_delivery_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.report_delivery_log TO authenticated;
REVOKE ALL ON public.report_subscriptions FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.report_subscriptions TO authenticated;
REVOKE ALL ON public.reportable_datasets FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.reportable_datasets TO authenticated;
REVOKE ALL ON public.retailer_form_config FROM anon, authenticated;
GRANT SELECT, UPDATE ON public.retailer_form_config TO authenticated;
REVOKE ALL ON public.retailer_loyalty_tiers FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.retailer_loyalty_tiers TO authenticated;
REVOKE ALL ON public.retailer_merge_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.retailer_merge_log TO authenticated;
REVOKE ALL ON public.scheme_applications FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.scheme_applications TO authenticated;
REVOKE ALL ON public.scheme_free_product_stock_movements FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.scheme_free_product_stock_movements TO authenticated;
REVOKE ALL ON public.scheme_free_products FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.scheme_free_products TO authenticated;
REVOKE ALL ON public.stock_adjustment_approvals FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.stock_adjustment_approvals TO authenticated;
REVOKE ALL ON public.stock_adjustment_attachments FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.stock_adjustment_attachments TO authenticated;
REVOKE ALL ON public.stock_adjustment_items FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.stock_adjustment_items TO authenticated;
REVOKE ALL ON public.stock_adjustment_reasons FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.stock_adjustment_reasons TO authenticated;
REVOKE ALL ON public.stock_adjustments FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.stock_adjustments TO authenticated;
REVOKE ALL ON public.stock_transfer_items FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.stock_transfer_items TO authenticated;
REVOKE ALL ON public.stock_transfer_receipt_items FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.stock_transfer_receipt_items TO authenticated;
REVOKE ALL ON public.stock_transfer_receipts FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.stock_transfer_receipts TO authenticated;
REVOKE ALL ON public.stock_transfer_status_history FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.stock_transfer_status_history TO authenticated;
REVOKE ALL ON public.stock_transfers FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.stock_transfers TO authenticated;
REVOKE ALL ON public.uom_category_display FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.uom_category_display TO authenticated;
REVOKE ALL ON public.user_distributors FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.user_distributors TO authenticated;
REVOKE ALL ON public.user_status_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.user_status_log TO authenticated;
REVOKE ALL ON public.van_day_postings FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.van_day_postings TO authenticated;
REVOKE ALL ON public.van_expenses FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.van_expenses TO authenticated;
REVOKE ALL ON public.van_odometer_readings FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.van_odometer_readings TO authenticated;
REVOKE ALL ON public.van_service_schedule FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.van_service_schedule TO authenticated;
REVOKE ALL ON public.van_settlement_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.van_settlement_log TO authenticated;
REVOKE ALL ON public.whatsapp_link_clicks FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.whatsapp_link_clicks TO authenticated;
REVOKE ALL ON public.whatsapp_message_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.whatsapp_message_log TO authenticated;
REVOKE ALL ON public.whatsapp_messages FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.whatsapp_messages TO authenticated;
REVOKE ALL ON public.whatsapp_pricing_config FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.whatsapp_pricing_config TO authenticated;
REVOKE ALL ON public.whatsapp_requests FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.whatsapp_requests TO authenticated;
REVOKE ALL ON public.whatsapp_templates FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.whatsapp_templates TO authenticated;
REVOKE ALL ON public.whatsapp_tracked_links FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.whatsapp_tracked_links TO authenticated;
REVOKE ALL ON public.zoho_sync_log FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.zoho_sync_log TO authenticated;
REVOKE ALL ON public.v_loyalty_retailer_overview FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.v_loyalty_retailer_overview TO authenticated;
REVOKE ALL ON public.v_loyalty_status FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.v_loyalty_status TO authenticated;
REVOKE ALL ON public.v_retailer_loyalty_status FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.v_retailer_loyalty_status TO authenticated;
REVOKE ALL ON public.zoho_item_sync_readiness FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.zoho_item_sync_readiness TO authenticated;
REVOKE ALL ON public.zoho_pricelist_sync_readiness FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.zoho_pricelist_sync_readiness TO authenticated;
REVOKE ALL ON public.zoho_sync_readiness FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.zoho_sync_readiness TO authenticated;
REVOKE ALL ON public.zoho_tax_sync_readiness FROM anon, authenticated;
GRANT INSERT, DELETE, SELECT, UPDATE ON public.zoho_tax_sync_readiness TO authenticated;

-- ----------------------------------------------------------------------
-- Access rules of existing tables
-- ----------------------------------------------------------------------
DROP POLICY IF EXISTS "Allow delete for all users" ON public.distributor_types;
DROP POLICY IF EXISTS "Allow insert for all users" ON public.distributor_types;
DROP POLICY IF EXISTS "Allow read for all users" ON public.distributor_types;
DROP POLICY IF EXISTS "Allow update for all users" ON public.distributor_types;
DROP POLICY IF EXISTS "Field staff can delete distributors" ON public.distributors;
DROP POLICY IF EXISTS "Authenticated users can delete feedback_policies" ON public.feedback_policies;
DROP POLICY IF EXISTS "Authenticated users can insert feedback_policies" ON public.feedback_policies;
DROP POLICY IF EXISTS "Authenticated users can update feedback_policies" ON public.feedback_policies;
DROP POLICY IF EXISTS "Authenticated users can delete feedback_questions" ON public.feedback_questions;
DROP POLICY IF EXISTS "Authenticated users can insert feedback_questions" ON public.feedback_questions;
DROP POLICY IF EXISTS "Authenticated users can update feedback_questions" ON public.feedback_questions;
DROP POLICY IF EXISTS "Admins can manage all redemptions" ON public.gamification_redemptions;
DROP POLICY IF EXISTS "Users can create their own redemption requests" ON public.gamification_redemptions;
DROP POLICY IF EXISTS "Users can view their own redemptions" ON public.gamification_redemptions;
-- Chat memory of the WhatsApp assistant (phone numbers). Only the server reads it; this rule let every signed-in user read and change it.
DROP POLICY IF EXISTS user_context_service_access ON public.user_context;
DROP POLICY IF EXISTS "Distributor master managers can delete a distributor" ON public.distributors;
CREATE POLICY "Distributor master managers can delete a distributor" ON public.distributors FOR DELETE TO authenticated
  USING (user_has_permission(auth.uid(), 'module_distributor_master'::text, 'can_delete'::text));
DROP POLICY IF EXISTS orders_select_event_team ON public.orders;
CREATE POLICY orders_select_event_team ON public.orders FOR SELECT TO authenticated
  USING (((visit_id IS NOT NULL) AND user_has_permission(auth.uid(), 'module_orders'::text, 'can_read'::text) AND is_event_team_member_by_visit(auth.uid(), visit_id)));
DROP POLICY IF EXISTS order_items_select_event_team ON public.order_items;
CREATE POLICY order_items_select_event_team ON public.order_items FOR SELECT TO authenticated
  USING ((user_has_permission(auth.uid(), 'module_orders'::text, 'can_read'::text) AND (EXISTS ( SELECT 1
   FROM orders o
  WHERE ((o.id = order_items.order_id) AND (o.visit_id IS NOT NULL) AND is_event_team_member_by_visit(auth.uid(), o.visit_id))))));
DROP POLICY IF EXISTS van_stock_items_select_distributor_portal ON public.van_stock_items;
CREATE POLICY van_stock_items_select_distributor_portal ON public.van_stock_items FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM (van_stock vs
     JOIN vans v ON ((v.id = vs.van_id)))
  WHERE ((vs.id = van_stock_items.van_stock_id) AND (v.distributor_id IS NOT NULL) AND (v.distributor_id = get_distributor_id_for_auth_user())))));
DROP POLICY IF EXISTS "Distributor master managers can add a type" ON public.distributor_types;
CREATE POLICY "Distributor master managers can add a type" ON public.distributor_types FOR INSERT TO authenticated
  WITH CHECK (user_has_permission(auth.uid(), 'module_distributor_master'::text, 'can_create'::text));
DROP POLICY IF EXISTS "Distributor master managers can change a type" ON public.distributor_types;
CREATE POLICY "Distributor master managers can change a type" ON public.distributor_types FOR UPDATE TO authenticated
  USING (user_has_permission(auth.uid(), 'module_distributor_master'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'module_distributor_master'::text, 'can_edit'::text));
DROP POLICY IF EXISTS "Distributor master managers can remove a type" ON public.distributor_types;
CREATE POLICY "Distributor master managers can remove a type" ON public.distributor_types FOR DELETE TO authenticated
  USING (user_has_permission(auth.uid(), 'module_distributor_master'::text, 'can_delete'::text));
DROP POLICY IF EXISTS "Signed-in users can read distributor types" ON public.distributor_types;
CREATE POLICY "Signed-in users can read distributor types" ON public.distributor_types FOR SELECT TO authenticated
  USING (true);
ALTER POLICY "Users can update order items" ON public.primary_order_items
  USING ((EXISTS ( SELECT 1
   FROM primary_orders po
  WHERE ((po.id = primary_order_items.order_id) AND ((po.created_by_user_id = auth.uid()) OR ((po.source_distributor_id = get_distributor_id_for_auth_user()) AND (COALESCE(po.entry_source, 'portal'::text) <> 'on_behalf'::text)) OR is_system_admin(auth.uid()))))))
  WITH CHECK ((EXISTS ( SELECT 1
   FROM primary_orders po
  WHERE ((po.id = primary_order_items.order_id) AND ((po.created_by_user_id = auth.uid()) OR ((po.source_distributor_id = get_distributor_id_for_auth_user()) AND (COALESCE(po.entry_source, 'portal'::text) <> 'on_behalf'::text)) OR is_system_admin(auth.uid()))))));
DROP POLICY IF EXISTS scheme_policy_config_write ON public.scheme_policy_config;
CREATE POLICY scheme_policy_config_write ON public.scheme_policy_config FOR ALL TO public
  USING (user_has_permission(auth.uid(), 'action_scheme_edit'::text, 'can_edit'::text))
  WITH CHECK (user_has_permission(auth.uid(), 'action_scheme_edit'::text, 'can_edit'::text));
DROP POLICY IF EXISTS "Managers can view team beat plans" ON public.beat_plans;
CREATE POLICY "Managers can view team beat plans" ON public.beat_plans FOR SELECT TO authenticated
  USING ((is_subordinate_of(auth.uid(), user_id) OR user_has_permission(auth.uid(), 'module_visits'::text, 'can_view_all'::text)));
DROP POLICY IF EXISTS scheme_applicability_select_distributor_portal ON public.scheme_applicability;
CREATE POLICY scheme_applicability_select_distributor_portal ON public.scheme_applicability FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM distributor_users du
  WHERE ((du.auth_user_id = auth.uid()) AND (du.is_active IS NOT FALSE) AND (scheme_applicability.applicability_level = 'distributor'::text) AND (scheme_applicability.entity_id = du.distributor_id)))));
DROP POLICY IF EXISTS "Allow anon read enabled_units for portal" ON public.enabled_units;
CREATE POLICY "Allow anon read enabled_units for portal" ON public.enabled_units FOR SELECT TO anon
  USING (true);
DROP POLICY IF EXISTS "Allow anon read active products for portal" ON public.products;
CREATE POLICY "Allow anon read active products for portal" ON public.products FOR SELECT TO anon
  USING ((is_active = true));
DROP POLICY IF EXISTS "System admins can manage products" ON public.products;
CREATE POLICY "System admins can manage products" ON public.products FOR ALL TO authenticated
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "System admins can manage product variants" ON public.product_variants;
CREATE POLICY "System admins can manage product variants" ON public.product_variants FOR ALL TO authenticated
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Notification admins delete leaderboard snapshots" ON public.leaderboard_snapshots;
CREATE POLICY "Notification admins delete leaderboard snapshots" ON public.leaderboard_snapshots FOR DELETE TO public
  USING (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_delete'::text));
DROP POLICY IF EXISTS "Notification admins restore leaderboard snapshots" ON public.leaderboard_snapshots;
CREATE POLICY "Notification admins restore leaderboard snapshots" ON public.leaderboard_snapshots FOR INSERT TO public
  WITH CHECK (user_has_permission(auth.uid(), 'admin_notification_rules'::text, 'can_delete'::text));
DROP POLICY IF EXISTS "Managers and can_view_all users can view team van stock" ON public.van_stock;
CREATE POLICY "Managers and can_view_all users can view team van stock" ON public.van_stock FOR SELECT TO public
  USING ((user_has_permission(auth.uid(), 'admin_van_sales'::text, 'can_view_all'::text) OR (EXISTS ( SELECT 1
   FROM get_all_subordinates(auth.uid()) gs(subordinate_user_id, level, full_name)
  WHERE (gs.subordinate_user_id = van_stock.user_id)))));
DROP POLICY IF EXISTS van_stock_select_distributor_portal ON public.van_stock;
CREATE POLICY van_stock_select_distributor_portal ON public.van_stock FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM vans v
  WHERE ((v.id = van_stock.van_id) AND (v.distributor_id IS NOT NULL) AND (v.distributor_id = get_distributor_id_for_auth_user())))));
DROP POLICY IF EXISTS van_stock_adjustments_select_distributor_portal ON public.van_stock_adjustments;
CREATE POLICY van_stock_adjustments_select_distributor_portal ON public.van_stock_adjustments FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM (van_stock vs
     JOIN vans v ON ((v.id = vs.van_id)))
  WHERE ((vs.id = van_stock_adjustments.van_stock_id) AND (v.distributor_id IS NOT NULL) AND (v.distributor_id = get_distributor_id_for_auth_user())))));
DROP POLICY IF EXISTS "Admins manage feedback_policies" ON public.feedback_policies;
CREATE POLICY "Admins manage feedback_policies" ON public.feedback_policies FOR ALL TO authenticated
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
ALTER POLICY "Users can delete own activity events" ON public.activity_events
  USING (((auth.uid() = user_id) AND user_has_permission(auth.uid(), 'action_activity_delete'::text, 'can_delete'::text)));
ALTER POLICY "Users can update own activity events" ON public.activity_events
  USING (((auth.uid() = user_id) AND user_has_permission(auth.uid(), 'action_activity_edit'::text, 'can_edit'::text)));
DROP POLICY IF EXISTS activity_events_select_team ON public.activity_events;
CREATE POLICY activity_events_select_team ON public.activity_events FOR SELECT TO authenticated
  USING ((auth.uid() = ANY (COALESCE(sales_reps, '{}'::uuid[]))));
DROP POLICY IF EXISTS event_stock_days_team ON public.event_stock_days;
CREATE POLICY event_stock_days_team ON public.event_stock_days FOR ALL TO authenticated
  USING (is_event_team_member(auth.uid(), event_id))
  WITH CHECK (is_event_team_member(auth.uid(), event_id));
DROP POLICY IF EXISTS event_stock_items_team ON public.event_stock_items;
CREATE POLICY event_stock_items_team ON public.event_stock_items FOR ALL TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM event_stock_days d
  WHERE ((d.id = event_stock_items.event_stock_day_id) AND is_event_team_member(auth.uid(), d.event_id)))))
  WITH CHECK ((EXISTS ( SELECT 1
   FROM event_stock_days d
  WHERE ((d.id = event_stock_items.event_stock_day_id) AND is_event_team_member(auth.uid(), d.event_id)))));
ALTER POLICY po_dist_update ON public.primary_orders
  USING (((get_distributor_id_for_auth_user() IS NOT NULL) AND (source_distributor_id = get_distributor_id_for_auth_user()) AND (COALESCE(entry_source, 'portal'::text) <> 'on_behalf'::text)))
  WITH CHECK (((get_distributor_id_for_auth_user() IS NOT NULL) AND (distributor_id = get_distributor_id_for_auth_user()) AND (source_distributor_id = get_distributor_id_for_auth_user()) AND (COALESCE(entry_source, 'portal'::text) <> 'on_behalf'::text)));
DROP POLICY IF EXISTS "Allow anon read portal schemes" ON public.product_schemes;
CREATE POLICY "Allow anon read portal schemes" ON public.product_schemes FOR SELECT TO anon
  USING (((is_active = true) AND (show_in_portal = true)));
DROP POLICY IF EXISTS schemes_select_distributor_portal ON public.product_schemes;
CREATE POLICY schemes_select_distributor_portal ON public.product_schemes FOR SELECT TO authenticated
  USING (((is_active = true) AND (EXISTS ( SELECT 1
   FROM distributor_users du
  WHERE ((du.auth_user_id = auth.uid()) AND (du.is_active IS NOT FALSE)))) AND ((COALESCE(applicability_type, 'global'::text) <> 'targeted'::text) OR (EXISTS ( SELECT 1
   FROM (scheme_applicability sa
     JOIN distributor_users du2 ON ((du2.auth_user_id = auth.uid())))
  WHERE ((sa.scheme_id = product_schemes.id) AND (sa.applicability_level = 'distributor'::text) AND (sa.entity_id = du2.distributor_id)))))));
ALTER POLICY visits_insert ON public.visits
  WITH CHECK (((auth.uid() = user_id) AND ((user_has_permission(auth.uid(), 'action_visit_create'::text, 'can_create'::text) AND user_has_beat_access(auth.uid(), ( SELECT r.beat_id
   FROM retailers r
  WHERE (r.id = visits.retailer_id)))) OR ((COALESCE(visit_type, ''::text) = 'activity'::text) AND user_has_permission(auth.uid(), 'action_activity_create'::text, 'can_create'::text)) OR ((COALESCE(visit_type, ''::text) = 'distributor'::text) AND (distributor_id IS NOT NULL) AND user_has_permission(auth.uid(), 'action_distributor_visit_create'::text, 'can_create'::text) AND user_has_distributor_access(auth.uid(), distributor_id) AND COALESCE(( SELECT oc.distributor_visit_enabled
   FROM operations_config oc
  ORDER BY oc.id
 LIMIT 1), true)))));
ALTER POLICY visits_select ON public.visits
  USING ((user_has_permission(auth.uid(), 'module_visits'::text, 'can_read'::text) AND ((auth.uid() = user_id) OR is_subordinate_of(auth.uid(), user_id) OR user_has_permission(auth.uid(), 'module_visits'::text, 'can_view_all'::text) OR (EXISTS ( SELECT 1
   FROM retailers r
  WHERE ((r.id = visits.retailer_id) AND user_has_beat_access(auth.uid(), r.beat_id)))) OR ((distributor_id IS NOT NULL) AND user_has_distributor_access(auth.uid(), distributor_id)))));
ALTER POLICY visits_update ON public.visits
  USING (((auth.uid() = user_id) AND (user_has_permission(auth.uid(), 'action_visit_edit'::text, 'can_edit'::text) OR ((distributor_id IS NOT NULL) AND user_has_permission(auth.uid(), 'action_distributor_visit_create'::text, 'can_create'::text)))))
  WITH CHECK (((auth.uid() = user_id) AND (user_has_permission(auth.uid(), 'action_visit_edit'::text, 'can_edit'::text) OR ((distributor_id IS NOT NULL) AND user_has_permission(auth.uid(), 'action_distributor_visit_create'::text, 'can_create'::text)))));
DROP POLICY IF EXISTS "Allow anon read uom_master for portal" ON public.uom_master;
CREATE POLICY "Allow anon read uom_master for portal" ON public.uom_master FOR SELECT TO anon
  USING (true);
DROP POLICY IF EXISTS "Admins manage feedback_questions" ON public.feedback_questions;
CREATE POLICY "Admins manage feedback_questions" ON public.feedback_questions FOR ALL TO authenticated
  USING (is_system_admin(auth.uid()))
  WITH CHECK (is_system_admin(auth.uid()));
DROP POLICY IF EXISTS "Auth delete ubpr" ON public.user_business_plan_retailers;
CREATE POLICY "Auth delete ubpr" ON public.user_business_plan_retailers FOR DELETE TO authenticated
  USING ((auth.uid() IS NOT NULL));
DROP POLICY IF EXISTS "Auth delete ubpd" ON public.user_business_plan_distributors;
CREATE POLICY "Auth delete ubpd" ON public.user_business_plan_distributors FOR DELETE TO authenticated
  USING ((auth.uid() IS NOT NULL));
DROP POLICY IF EXISTS "Admins can create plan months for any user" ON public.user_business_plan_months;
CREATE POLICY "Admins can create plan months for any user" ON public.user_business_plan_months FOR INSERT TO public
  WITH CHECK (is_admin_or_manager());
DROP POLICY IF EXISTS "Admins can delete any plan months" ON public.user_business_plan_months;
CREATE POLICY "Admins can delete any plan months" ON public.user_business_plan_months FOR DELETE TO public
  USING (is_admin_or_manager());
DROP POLICY IF EXISTS "Admins can update any plan months" ON public.user_business_plan_months;
CREATE POLICY "Admins can update any plan months" ON public.user_business_plan_months FOR UPDATE TO public
  USING (is_admin_or_manager());
DROP POLICY IF EXISTS "Auth delete ubpm" ON public.user_business_plan_months;
CREATE POLICY "Auth delete ubpm" ON public.user_business_plan_months FOR DELETE TO authenticated
  USING ((auth.uid() IS NOT NULL));
DROP POLICY IF EXISTS "Van administrators can create vans" ON public.vans;
CREATE POLICY "Van administrators can create vans" ON public.vans FOR INSERT TO authenticated
  WITH CHECK ((user_has_permission(auth.uid(), 'admin_van_create'::text, 'can_create'::text) OR user_has_permission(auth.uid(), 'admin_van_sales'::text, 'can_create'::text)));
DROP POLICY IF EXISTS "Van administrators can update vans" ON public.vans;
CREATE POLICY "Van administrators can update vans" ON public.vans FOR UPDATE TO authenticated
  USING ((user_has_permission(auth.uid(), 'admin_van_edit'::text, 'can_edit'::text) OR user_has_permission(auth.uid(), 'admin_van_sales'::text, 'can_edit'::text)))
  WITH CHECK ((user_has_permission(auth.uid(), 'admin_van_edit'::text, 'can_edit'::text) OR user_has_permission(auth.uid(), 'admin_van_sales'::text, 'can_edit'::text)));
DROP POLICY IF EXISTS vans_insert_distributor_portal ON public.vans;
CREATE POLICY vans_insert_distributor_portal ON public.vans FOR INSERT TO authenticated
  WITH CHECK (((distributor_id IS NOT NULL) AND (distributor_id = get_distributor_id_for_auth_user())));
DROP POLICY IF EXISTS vans_select_distributor_portal ON public.vans;
CREATE POLICY vans_select_distributor_portal ON public.vans FOR SELECT TO authenticated
  USING (((distributor_id IS NOT NULL) AND (distributor_id = get_distributor_id_for_auth_user())));
DROP POLICY IF EXISTS vans_update_distributor_portal ON public.vans;
CREATE POLICY vans_update_distributor_portal ON public.vans FOR UPDATE TO authenticated
  USING (((distributor_id IS NOT NULL) AND (distributor_id = get_distributor_id_for_auth_user())))
  WITH CHECK (((distributor_id IS NOT NULL) AND (distributor_id = get_distributor_id_for_auth_user())));
DROP POLICY IF EXISTS "Authenticated can read gamification_actions" ON public.gamification_actions;
CREATE POLICY "Authenticated can read gamification_actions" ON public.gamification_actions FOR SELECT TO authenticated
  USING (true);
ALTER POLICY "Admins can view all points" ON public.gamification_points
  USING ((has_role(auth.uid(), 'admin'::app_role) AND (COALESCE(status, 'active'::text) <> 'reversed'::text)));
ALTER POLICY "Users can view their own gamification points" ON public.gamification_points
  USING (((auth.uid() = user_id) AND (COALESCE(status, 'active'::text) <> 'reversed'::text)));
DROP POLICY IF EXISTS "Admins can delete redemptions" ON public.gamification_redemptions;
CREATE POLICY "Admins can delete redemptions" ON public.gamification_redemptions FOR DELETE TO public
  USING (COALESCE(is_admin_or_manager(), false));
DROP POLICY IF EXISTS "Redemptions are visible to the rep and their managers" ON public.gamification_redemptions;
CREATE POLICY "Redemptions are visible to the rep and their managers" ON public.gamification_redemptions FOR SELECT TO public
  USING (((auth.uid() = user_id) OR COALESCE(is_admin_or_manager(), false) OR COALESCE(report_can_view_user(auth.uid(), user_id), false)));
DROP POLICY IF EXISTS "Users delete own notifications" ON public.notifications;
CREATE POLICY "Users delete own notifications" ON public.notifications FOR DELETE TO authenticated
  USING (((user_id = auth.uid()) OR has_role(auth.uid(), 'admin'::app_role)));
DROP POLICY IF EXISTS "Admins manage gamification_games" ON public.gamification_games;
CREATE POLICY "Admins manage gamification_games" ON public.gamification_games FOR ALL TO authenticated
  USING (is_admin_or_manager())
  WITH CHECK (is_admin_or_manager());
DROP POLICY IF EXISTS "Authenticated can read gamification_games" ON public.gamification_games;
CREATE POLICY "Authenticated can read gamification_games" ON public.gamification_games FOR SELECT TO authenticated
  USING (true);

-- ----------------------------------------------------------------------
-- Live updates in the app
-- ----------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'event_stock_days') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.event_stock_days;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'event_stock_items') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.event_stock_items;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'journey_enrollments') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.journey_enrollments;
  END IF;
END $$;

-- ----------------------------------------------------------------------
-- Storage areas
-- ----------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES
  ('avatars', 'avatars', false, NULL, NULL),
  ('pm-attachments', 'pm-attachments', false, NULL, NULL),
  ('pm-knowledge', 'pm-knowledge', false, NULL, NULL),
  ('order-payment-proofs', 'order-payment-proofs', false, 5242880, ARRAY['image/jpeg', 'image/jpg', 'image/png', 'application/pdf']),
  ('pod-uploads', 'pod-uploads', false, NULL, NULL),
  ('product-images', 'product-images', true, NULL, NULL),
  ('activity-attachments', 'activity-attachments', false, NULL, NULL),
  ('activity-voice-notes', 'activity-voice-notes', false, NULL, NULL),
  ('report-files', 'report-files', false, NULL, NULL),
  ('invoices-backup', 'invoices-backup', false, NULL, NULL),
  ('gamification-icons', 'gamification-icons', true, 262144, ARRAY['image/png', 'image/jpeg', 'image/webp']),
  ('whatsapp-media', 'whatsapp-media', true, NULL, NULL),
  ('meta-media', 'meta-media', true, NULL, NULL),
  ('google-ads-creatives', 'google-ads-creatives', false, 3145728, ARRAY['image/png', 'image/jpeg', 'image/gif']),
  ('stock-adjustment-evidence', 'stock-adjustment-evidence', false, NULL, NULL)
ON CONFLICT (id) DO NOTHING;
DROP POLICY IF EXISTS "Admins can view all payment proofs" ON storage.objects;
CREATE POLICY "Admins can view all payment proofs" ON storage.objects FOR SELECT TO authenticated
  USING (((bucket_id = 'order-payment-proofs'::text) AND (is_system_admin(auth.uid()) OR has_role(auth.uid(), 'admin'::app_role))));
DROP POLICY IF EXISTS "Authenticated users can delete pm attachments" ON storage.objects;
CREATE POLICY "Authenticated users can delete pm attachments" ON storage.objects FOR DELETE TO public
  USING (((bucket_id = 'pm-attachments'::text) AND (auth.uid() IS NOT NULL)));
DROP POLICY IF EXISTS "Authenticated users can update pm attachments" ON storage.objects;
CREATE POLICY "Authenticated users can update pm attachments" ON storage.objects FOR UPDATE TO public
  USING (((bucket_id = 'pm-attachments'::text) AND (auth.uid() IS NOT NULL)))
  WITH CHECK (((bucket_id = 'pm-attachments'::text) AND (auth.uid() IS NOT NULL)));
DROP POLICY IF EXISTS "Authenticated users can upload pm attachments" ON storage.objects;
CREATE POLICY "Authenticated users can upload pm attachments" ON storage.objects FOR INSERT TO public
  WITH CHECK (((bucket_id = 'pm-attachments'::text) AND (auth.uid() IS NOT NULL)));
DROP POLICY IF EXISTS "Authenticated users can view pm attachments" ON storage.objects;
CREATE POLICY "Authenticated users can view pm attachments" ON storage.objects FOR SELECT TO public
  USING (((bucket_id = 'pm-attachments'::text) AND (auth.uid() IS NOT NULL)));
DROP POLICY IF EXISTS "Distributors can delete own payment proofs" ON storage.objects;
CREATE POLICY "Distributors can delete own payment proofs" ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'order-payment-proofs'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR ((storage.foldername(name))[1] IN ( SELECT (distributor_users.distributor_id)::text AS distributor_id
   FROM distributor_users
  WHERE ((distributor_users.auth_user_id = auth.uid()) AND (distributor_users.is_active = true)))))));
DROP POLICY IF EXISTS "Distributors can update own payment proofs" ON storage.objects;
CREATE POLICY "Distributors can update own payment proofs" ON storage.objects FOR UPDATE TO authenticated
  USING (((bucket_id = 'order-payment-proofs'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR ((storage.foldername(name))[1] IN ( SELECT (distributor_users.distributor_id)::text AS distributor_id
   FROM distributor_users
  WHERE ((distributor_users.auth_user_id = auth.uid()) AND (distributor_users.is_active = true)))))))
  WITH CHECK (((bucket_id = 'order-payment-proofs'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR ((storage.foldername(name))[1] IN ( SELECT (distributor_users.distributor_id)::text AS distributor_id
   FROM distributor_users
  WHERE ((distributor_users.auth_user_id = auth.uid()) AND (distributor_users.is_active = true)))))));
DROP POLICY IF EXISTS "Distributors can upload payment proofs" ON storage.objects;
CREATE POLICY "Distributors can upload payment proofs" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'order-payment-proofs'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR ((storage.foldername(name))[1] IN ( SELECT (distributor_users.distributor_id)::text AS distributor_id
   FROM distributor_users
  WHERE ((distributor_users.auth_user_id = auth.uid()) AND (distributor_users.is_active = true)))) OR (NOT (EXISTS ( SELECT 1
   FROM distributor_users
  WHERE ((distributor_users.auth_user_id = auth.uid()) AND (distributor_users.is_active = true))))))));
DROP POLICY IF EXISTS "Distributors can view own payment proofs" ON storage.objects;
CREATE POLICY "Distributors can view own payment proofs" ON storage.objects FOR SELECT TO authenticated
  USING (((bucket_id = 'order-payment-proofs'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR ((storage.foldername(name))[1] IN ( SELECT (distributor_users.distributor_id)::text AS distributor_id
   FROM distributor_users
  WHERE ((distributor_users.auth_user_id = auth.uid()) AND (distributor_users.is_active = true)))) OR (NOT (EXISTS ( SELECT 1
   FROM distributor_users
  WHERE ((distributor_users.auth_user_id = auth.uid()) AND (distributor_users.is_active = true))))) OR is_system_admin(auth.uid()) OR has_role(auth.uid(), 'admin'::app_role))));
DROP POLICY IF EXISTS "Portal owners remove own branding" ON storage.objects;
CREATE POLICY "Portal owners remove own branding" ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'company-assets'::text) AND ((storage.foldername(name))[1] = ANY (ARRAY['distributor-logos'::text, 'distributor-qr-codes'::text])) AND ((storage.foldername(name))[2] = (get_distributor_id_for_auth_user())::text) AND distributor_portal_can_manage_branding()));
DROP POLICY IF EXISTS "Portal owners replace own branding" ON storage.objects;
CREATE POLICY "Portal owners replace own branding" ON storage.objects FOR UPDATE TO authenticated
  USING (((bucket_id = 'company-assets'::text) AND ((storage.foldername(name))[1] = ANY (ARRAY['distributor-logos'::text, 'distributor-qr-codes'::text])) AND ((storage.foldername(name))[2] = (get_distributor_id_for_auth_user())::text) AND distributor_portal_can_manage_branding()))
  WITH CHECK (((bucket_id = 'company-assets'::text) AND ((storage.foldername(name))[1] = ANY (ARRAY['distributor-logos'::text, 'distributor-qr-codes'::text])) AND ((storage.foldername(name))[2] = (get_distributor_id_for_auth_user())::text) AND distributor_portal_can_manage_branding()));
DROP POLICY IF EXISTS "Portal owners upload own branding" ON storage.objects;
CREATE POLICY "Portal owners upload own branding" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'company-assets'::text) AND ((storage.foldername(name))[1] = ANY (ARRAY['distributor-logos'::text, 'distributor-qr-codes'::text])) AND ((storage.foldername(name))[2] = (get_distributor_id_for_auth_user())::text) AND distributor_portal_can_manage_branding()));
DROP POLICY IF EXISTS "Project members can upload knowledge docs" ON storage.objects;
CREATE POLICY "Project members can upload knowledge docs" ON storage.objects FOR INSERT TO public
  WITH CHECK (((bucket_id = 'pm-knowledge'::text) AND (auth.uid() IS NOT NULL)));
DROP POLICY IF EXISTS "Project members can view knowledge docs" ON storage.objects;
CREATE POLICY "Project members can view knowledge docs" ON storage.objects FOR SELECT TO public
  USING (((bucket_id = 'pm-knowledge'::text) AND (auth.uid() IS NOT NULL)));
DROP POLICY IF EXISTS "Public read access for avatars" ON storage.objects;
CREATE POLICY "Public read access for avatars" ON storage.objects FOR SELECT TO public
  USING ((bucket_id = 'avatars'::text));
DROP POLICY IF EXISTS "Uploader can delete knowledge docs" ON storage.objects;
CREATE POLICY "Uploader can delete knowledge docs" ON storage.objects FOR DELETE TO public
  USING (((bucket_id = 'pm-knowledge'::text) AND ((auth.uid())::text = (storage.foldername(name))[1])));
DROP POLICY IF EXISTS "Users can delete own avatar" ON storage.objects;
CREATE POLICY "Users can delete own avatar" ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'avatars'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
DROP POLICY IF EXISTS "Users can update own avatar" ON storage.objects;
CREATE POLICY "Users can update own avatar" ON storage.objects FOR UPDATE TO authenticated
  USING (((bucket_id = 'avatars'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
DROP POLICY IF EXISTS "Users can upload own avatar" ON storage.objects;
CREATE POLICY "Users can upload own avatar" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'avatars'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
DROP POLICY IF EXISTS activity_obj_delete ON storage.objects;
CREATE POLICY activity_obj_delete ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'activity-attachments'::text) AND user_has_permission(auth.uid(), 'activity_attachments'::text, 'can_delete'::text)));
DROP POLICY IF EXISTS activity_obj_insert ON storage.objects;
CREATE POLICY activity_obj_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'activity-attachments'::text) AND user_has_permission(auth.uid(), 'activity_attachments'::text, 'can_create'::text)));
DROP POLICY IF EXISTS activity_obj_read ON storage.objects;
CREATE POLICY activity_obj_read ON storage.objects FOR SELECT TO authenticated
  USING (((bucket_id = 'activity-attachments'::text) AND user_has_permission(auth.uid(), 'activity_attachments'::text, 'can_read'::text)));
DROP POLICY IF EXISTS activity_voice_delete ON storage.objects;
CREATE POLICY activity_voice_delete ON storage.objects FOR DELETE TO public
  USING (((bucket_id = 'activity-voice-notes'::text) AND user_has_permission(auth.uid(), 'action_activity_create'::text, 'can_create'::text)));
DROP POLICY IF EXISTS activity_voice_insert ON storage.objects;
CREATE POLICY activity_voice_insert ON storage.objects FOR INSERT TO public
  WITH CHECK (((bucket_id = 'activity-voice-notes'::text) AND user_has_permission(auth.uid(), 'action_activity_create'::text, 'can_create'::text)));
DROP POLICY IF EXISTS activity_voice_read ON storage.objects;
CREATE POLICY activity_voice_read ON storage.objects FOR SELECT TO public
  USING (((bucket_id = 'activity-voice-notes'::text) AND user_has_permission(auth.uid(), 'action_activity_create'::text, 'can_create'::text)));
DROP POLICY IF EXISTS admins_view_attendance_photos ON storage.objects;
CREATE POLICY admins_view_attendance_photos ON storage.objects FOR SELECT TO public
  USING (((bucket_id = 'attendance-photos'::text) AND has_role(auth.uid(), 'admin'::app_role)));
DROP POLICY IF EXISTS gamification_icons_auth_delete ON storage.objects;
CREATE POLICY gamification_icons_auth_delete ON storage.objects FOR DELETE TO authenticated
  USING ((bucket_id = 'gamification-icons'::text));
DROP POLICY IF EXISTS gamification_icons_auth_update ON storage.objects;
CREATE POLICY gamification_icons_auth_update ON storage.objects FOR UPDATE TO authenticated
  USING ((bucket_id = 'gamification-icons'::text));
DROP POLICY IF EXISTS gamification_icons_auth_write ON storage.objects;
CREATE POLICY gamification_icons_auth_write ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'gamification-icons'::text));
DROP POLICY IF EXISTS gamification_icons_public_read ON storage.objects;
CREATE POLICY gamification_icons_public_read ON storage.objects FOR SELECT TO public
  USING ((bucket_id = 'gamification-icons'::text));
DROP POLICY IF EXISTS managers_view_subordinate_attendance_photos ON storage.objects;
CREATE POLICY managers_view_subordinate_attendance_photos ON storage.objects FOR SELECT TO public
  USING (((bucket_id = 'attendance-photos'::text) AND (((storage.foldername(name))[1])::uuid IN ( SELECT get_all_subordinates.subordinate_user_id
   FROM get_all_subordinates(auth.uid()) get_all_subordinates(subordinate_user_id, level, full_name)
  WHERE (get_all_subordinates.level > 0)))));
DROP POLICY IF EXISTS meta_media_auth_delete ON storage.objects;
CREATE POLICY meta_media_auth_delete ON storage.objects FOR DELETE TO authenticated
  USING ((bucket_id = 'meta-media'::text));
DROP POLICY IF EXISTS meta_media_auth_update ON storage.objects;
CREATE POLICY meta_media_auth_update ON storage.objects FOR UPDATE TO authenticated
  USING ((bucket_id = 'meta-media'::text));
DROP POLICY IF EXISTS meta_media_auth_write ON storage.objects;
CREATE POLICY meta_media_auth_write ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'meta-media'::text));
DROP POLICY IF EXISTS meta_media_public_read ON storage.objects;
CREATE POLICY meta_media_public_read ON storage.objects FOR SELECT TO public
  USING ((bucket_id = 'meta-media'::text));
DROP POLICY IF EXISTS "pod-uploads read auth" ON storage.objects;
CREATE POLICY "pod-uploads read auth" ON storage.objects FOR SELECT TO authenticated
  USING ((bucket_id = 'pod-uploads'::text));
DROP POLICY IF EXISTS "pod-uploads update auth" ON storage.objects;
CREATE POLICY "pod-uploads update auth" ON storage.objects FOR UPDATE TO authenticated
  USING ((bucket_id = 'pod-uploads'::text));
DROP POLICY IF EXISTS "pod-uploads write auth" ON storage.objects;
CREATE POLICY "pod-uploads write auth" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'pod-uploads'::text));
DROP POLICY IF EXISTS product_images_auth_delete ON storage.objects;
CREATE POLICY product_images_auth_delete ON storage.objects FOR DELETE TO authenticated
  USING ((bucket_id = 'product-images'::text));
DROP POLICY IF EXISTS product_images_auth_update ON storage.objects;
CREATE POLICY product_images_auth_update ON storage.objects FOR UPDATE TO authenticated
  USING ((bucket_id = 'product-images'::text));
DROP POLICY IF EXISTS product_images_auth_write ON storage.objects;
CREATE POLICY product_images_auth_write ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'product-images'::text));
DROP POLICY IF EXISTS product_images_public_read ON storage.objects;
CREATE POLICY product_images_public_read ON storage.objects FOR SELECT TO public
  USING ((bucket_id = 'product-images'::text));
DROP POLICY IF EXISTS sadj_evidence_delete ON storage.objects;
CREATE POLICY sadj_evidence_delete ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'stock-adjustment-evidence'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
DROP POLICY IF EXISTS sadj_evidence_insert ON storage.objects;
CREATE POLICY sadj_evidence_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'stock-adjustment-evidence'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
DROP POLICY IF EXISTS sadj_evidence_read ON storage.objects;
CREATE POLICY sadj_evidence_read ON storage.objects FOR SELECT TO authenticated
  USING ((bucket_id = 'stock-adjustment-evidence'::text));
DROP POLICY IF EXISTS whatsapp_media_auth_delete ON storage.objects;
CREATE POLICY whatsapp_media_auth_delete ON storage.objects FOR DELETE TO authenticated
  USING ((bucket_id = 'whatsapp-media'::text));
DROP POLICY IF EXISTS whatsapp_media_auth_update ON storage.objects;
CREATE POLICY whatsapp_media_auth_update ON storage.objects FOR UPDATE TO authenticated
  USING ((bucket_id = 'whatsapp-media'::text));
DROP POLICY IF EXISTS whatsapp_media_auth_write ON storage.objects;
CREATE POLICY whatsapp_media_auth_write ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'whatsapp-media'::text));
DROP POLICY IF EXISTS whatsapp_media_public_read ON storage.objects;
CREATE POLICY whatsapp_media_public_read ON storage.objects FOR SELECT TO public
  USING ((bucket_id = 'whatsapp-media'::text));
COMMIT;
