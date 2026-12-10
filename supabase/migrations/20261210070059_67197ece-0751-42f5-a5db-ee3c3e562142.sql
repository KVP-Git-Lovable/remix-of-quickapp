REVOKE ALL ON public.tally_agents FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.tally_masters_cache FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.tally_entity_mappings FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.tally_sync_queue FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.tally_agents TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tally_masters_cache TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tally_entity_mappings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tally_sync_queue TO authenticated;

GRANT ALL ON public.tally_agents TO service_role;
GRANT ALL ON public.tally_masters_cache TO service_role;
GRANT ALL ON public.tally_entity_mappings TO service_role;
GRANT ALL ON public.tally_sync_queue TO service_role;