-- Agent-drafted WhatsApp templates: a run's plan can now be kind:"template" instead of
-- kind:"journey"/"question". A template-kind run isn't audience-scoped, so it stores
-- object='template' (widening the existing CHECK) and, on approval, records the created
-- whatsapp_templates row here (mirrors journey_id's existing shape).

alter table public.agentic_marketing_runs add column if not exists template_id uuid references public.whatsapp_templates(id) on delete set null;

alter table public.agentic_marketing_runs drop constraint agentic_marketing_runs_object_check;
alter table public.agentic_marketing_runs add constraint agentic_marketing_runs_object_check
  check (object in ('retailers','distributors','event_leads','leads','template'));
