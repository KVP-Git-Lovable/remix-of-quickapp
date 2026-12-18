CREATE TABLE public.competency_calculation_runs (
  month_year date PRIMARY KEY,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  trigger_source text NOT NULL DEFAULT 'schedule',
  total_users integer NOT NULL DEFAULT 0,
  processed_user_ids uuid[] NOT NULL DEFAULT '{}',
  failed_users jsonb NOT NULL DEFAULT '[]'::jsonb,
  locked_until timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.competency_calculation_runs TO authenticated;
GRANT ALL ON public.competency_calculation_runs TO service_role;

ALTER TABLE public.competency_calculation_runs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Signed-in users can view competency run status"
ON public.competency_calculation_runs FOR SELECT TO authenticated USING (true);

CREATE TRIGGER update_competency_calculation_runs_updated_at
BEFORE UPDATE ON public.competency_calculation_runs
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Atomically claim the run lease for a month. Returns the row when claimed, nothing otherwise.
CREATE OR REPLACE FUNCTION public.claim_competency_run(p_month date, p_lease_seconds integer, p_source text, p_force boolean DEFAULT false)
RETURNS SETOF public.competency_calculation_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  INSERT INTO public.competency_calculation_runs AS r (month_year, status, trigger_source, locked_until)
  VALUES (p_month, 'running', p_source, now() + make_interval(secs => p_lease_seconds))
  ON CONFLICT (month_year) DO UPDATE
    SET status = 'running',
        trigger_source = EXCLUDED.trigger_source,
        locked_until = EXCLUDED.locked_until,
        processed_user_ids = CASE WHEN p_force THEN '{}'::uuid[] ELSE r.processed_user_ids END,
        failed_users = CASE WHEN p_force THEN '[]'::jsonb ELSE r.failed_users END,
        started_at = CASE WHEN p_force THEN now() ELSE r.started_at END,
        finished_at = NULL
    WHERE (r.locked_until IS NULL OR r.locked_until < now())
      AND (p_force OR r.status <> 'completed')
  RETURNING r.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_competency_run(date, integer, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_competency_run(date, integer, text, boolean) TO service_role;

INSERT INTO public.competency_templates (role_type, competency_name, competency_code, description, category, weightage, calculation_formula, icon, sort_order, is_active)
VALUES
  ('field_manager', 'Team Achievement', 'FSM_TEAM_ACHIEVEMENT', 'Average competency score of your team for the month', 'leadership', 25.00, '{"type":"team_average_score"}', 'Users', 1, true),
  ('field_manager', 'Team Productivity', 'FSM_TEAM_PRODUCTIVITY', 'Share of team visits that ended in an order', 'leadership', 20.00, '{"type":"team_conversion"}', 'TrendingUp', 2, true),
  ('field_manager', 'Coaching Effectiveness', 'FSM_COACHING', 'How many team members you coached and how many acknowledged it', 'development', 15.00, '{"type":"coaching_coverage"}', 'GraduationCap', 3, true),
  ('field_manager', 'Planning Excellence', 'FSM_PLANNING', 'Beat plans created for the team and visits executed against them', 'discipline', 15.00, '{"type":"team_planning"}', 'Calendar', 4, true),
  ('field_manager', 'Talent Development', 'FSM_TALENT', 'Month-on-month growth in team member scores', 'development', 15.00, '{"type":"team_growth"}', 'Sparkles', 5, true),
  ('field_manager', 'Coverage Management', 'FSM_COVERAGE', 'Share of the team''s active retailers visited in the month', 'productivity', 10.00, '{"type":"team_retailer_coverage"}', 'MapPin', 6, true)
ON CONFLICT (competency_code) DO NOTHING;