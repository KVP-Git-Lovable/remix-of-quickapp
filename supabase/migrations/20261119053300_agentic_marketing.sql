-- Agentic Marketing: run log + guardrail settings, and new Leads journey-enrollment
-- plumbing (inst_leads has no existing journey mechanism, unlike retailers/marketing_contacts).
-- RLS policy shape mirrors journeys/journey_enrollments/marketing_contact_list_views exactly:
-- select_authenticated for any signed-in user, insert/update/delete gated to is_system_admin.
-- All actual writes from the app go through the agentic-marketing edge function's service-role
-- client, which bypasses RLS; these policies only govern direct client reads/writes.

create table if not exists public.agentic_marketing_runs (
  id uuid primary key default gen_random_uuid(),
  object text not null check (object in ('retailers','distributors','event_leads','leads')),
  prompt text not null,
  status text not null default 'planned' check (status in ('planned','approved','rejected','failed')),
  plan jsonb,
  tool_calls jsonb not null default '[]'::jsonb,
  model text,
  journey_id uuid references public.journeys(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  approved_by uuid references auth.users(id) on delete set null,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agentic_marketing_runs_created_idx on public.agentic_marketing_runs (created_at desc);
create index if not exists agentic_marketing_runs_created_by_idx on public.agentic_marketing_runs (created_by, created_at desc);

create table if not exists public.agentic_marketing_settings (
  id boolean primary key default true check (id),
  audience_cap int not null default 1000 check (audience_cap > 0),
  send_window_start int not null default 9 check (send_window_start between 0 and 23),
  send_window_end int not null default 21 check (send_window_end between 1 and 24),
  ad_spend_cap numeric not null default 1500 check (ad_spend_cap >= 0),
  cost_per_message numeric not null default 0.85 check (cost_per_message >= 0),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  check (send_window_end > send_window_start)
);
insert into public.agentic_marketing_settings (id) values (true) on conflict (id) do nothing;

create or replace function public.agentic_marketing_set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists agentic_marketing_runs_updated_at on public.agentic_marketing_runs;
create trigger agentic_marketing_runs_updated_at before update on public.agentic_marketing_runs
  for each row execute function public.agentic_marketing_set_updated_at();

alter table public.agentic_marketing_runs enable row level security;
alter table public.agentic_marketing_settings enable row level security;

create policy "agentic_marketing_runs_select_authenticated" on public.agentic_marketing_runs
  for select to authenticated using (auth.role() = 'authenticated');
create policy "agentic_marketing_runs_insert_admin" on public.agentic_marketing_runs
  for insert with check (is_system_admin(auth.uid()));
create policy "agentic_marketing_runs_update_admin" on public.agentic_marketing_runs
  for update using (is_system_admin(auth.uid()));
create policy "agentic_marketing_runs_delete_admin" on public.agentic_marketing_runs
  for delete using (is_system_admin(auth.uid()));

create policy "agentic_marketing_settings_select_authenticated" on public.agentic_marketing_settings
  for select to authenticated using (auth.role() = 'authenticated');
create policy "agentic_marketing_settings_insert_admin" on public.agentic_marketing_settings
  for insert with check (is_system_admin(auth.uid()));
create policy "agentic_marketing_settings_update_admin" on public.agentic_marketing_settings
  for update using (is_system_admin(auth.uid()));

grant select on public.agentic_marketing_runs to authenticated;
grant select on public.agentic_marketing_settings to authenticated;
grant all on public.agentic_marketing_runs to service_role;
grant all on public.agentic_marketing_settings to service_role;

-- marketing_contacts rows of type 'event' can already exist (its own CHECK allows
-- institutional/distributor/event); only the list-view's CHECK is behind, blocking a
-- saved filter view from being created for the 'event' category. Widen it to match.
alter table public.marketing_contact_list_views drop constraint marketing_contact_list_views_database_type_check;
alter table public.marketing_contact_list_views add constraint marketing_contact_list_views_database_type_check
  check (database_type in ('institutional','distributor','event'));

-- New audience/enrollment plumbing for the Leads object (inst_leads). Mirrors
-- journey_enrollments's exact live shape (retailer_id -> lead_id), except the status
-- CHECK here correctly includes 'excluded' (journey_enrollments' own CHECK is missing
-- it even though journey-actions/process-journeys both write that status to it today --
-- a pre-existing, out-of-scope issue; not reproduced here).
create table if not exists public.inst_leads_journey_enrollments (
  id uuid primary key default gen_random_uuid(),
  journey_id uuid not null references public.journeys(id) on delete cascade,
  lead_id uuid not null references public.inst_leads(id),
  current_node_id text,
  status text not null default 'active' check (status in ('active','completed','exited','failed','excluded')),
  enrolled_at timestamptz not null default now(),
  next_fire_at timestamptz,
  updated_at timestamptz not null default now(),
  retry_count integer not null default 0,
  unique (journey_id, lead_id)
);
create index if not exists inst_leads_journey_enrollments_due_idx
  on public.inst_leads_journey_enrollments (status, next_fire_at);

create table if not exists public.inst_leads_journey_excluded_contacts (
  id uuid primary key default gen_random_uuid(),
  journey_id uuid not null references public.journeys(id) on delete cascade,
  lead_id uuid not null references public.inst_leads(id),
  reason text,
  excluded_at timestamptz not null default now(),
  unique (journey_id, lead_id)
);

alter table public.inst_leads_journey_enrollments enable row level security;
alter table public.inst_leads_journey_excluded_contacts enable row level security;

create policy "inst_leads_journey_enrollments_select_authenticated" on public.inst_leads_journey_enrollments
  for select to authenticated using (auth.role() = 'authenticated');
create policy "inst_leads_journey_enrollments_insert_admin" on public.inst_leads_journey_enrollments
  for insert with check (is_system_admin(auth.uid()));
create policy "inst_leads_journey_enrollments_update_admin" on public.inst_leads_journey_enrollments
  for update using (is_system_admin(auth.uid()));
create policy "inst_leads_journey_enrollments_delete_admin" on public.inst_leads_journey_enrollments
  for delete using (is_system_admin(auth.uid()));

create policy "inst_leads_journey_excluded_select_authenticated" on public.inst_leads_journey_excluded_contacts
  for select to authenticated using (auth.role() = 'authenticated');
create policy "inst_leads_journey_excluded_insert_admin" on public.inst_leads_journey_excluded_contacts
  for insert with check (is_system_admin(auth.uid()));
create policy "inst_leads_journey_excluded_delete_admin" on public.inst_leads_journey_excluded_contacts
  for delete using (is_system_admin(auth.uid()));

grant select on public.inst_leads_journey_enrollments to authenticated;
grant select on public.inst_leads_journey_excluded_contacts to authenticated;
grant all on public.inst_leads_journey_enrollments to service_role;
grant all on public.inst_leads_journey_excluded_contacts to service_role;
