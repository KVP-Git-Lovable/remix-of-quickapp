-- Google Ads module (single Google Ads account, managed through the existing Lovable Google Ads connector).
--
-- Nothing here stores Google credentials. The browser has NO direct access to these tables:
-- row level security is on, there are no policies, and table privileges are revoked from anon/authenticated.
-- Every read and write goes through the admin-checked edge functions (google-ads-reports, google-ads-campaigns),
-- which use the service role.

-- ── 1. Account settings (one row) ─────────────────────────────────────────────
create table if not exists public.google_ads_settings (
  id boolean primary key default true check (id),            -- singleton row
  customer_id text check (customer_id is null or customer_id ~ '^[0-9]{10}$'),
  login_customer_id text check (login_customer_id is null or login_customer_id ~ '^[0-9]{10}$'), -- reserved for a future manager account; unused today
  account_name text,
  currency_code text,
  time_zone text,
  -- Daily budget guard, in the account currency. NULL = not set yet = publishing and enabling are blocked.
  max_daily_budget numeric(14,2) check (max_daily_budget is null or max_daily_budget > 0),
  last_verified_at timestamptz,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The account given for the staging project. It can be changed later from Google Ads > Settings.
insert into public.google_ads_settings (id, customer_id, account_name, currency_code, time_zone)
values (true, '9311382668', 'Staging - Quickapp', 'INR', 'Asia/Calcutta')
on conflict (id) do nothing;

-- ── 2. Local drafts and the publish ledger ───────────────────────────────────
create table if not exists public.google_ads_campaign_drafts (
  id uuid primary key default gen_random_uuid(),
  campaign_type text not null check (campaign_type in ('SEARCH', 'YOUTUBE', 'DISPLAY', 'DEMAND_GEN')),
  name text not null check (char_length(btrim(name)) between 1 and 128),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'draft' check (status in ('draft', 'validated', 'publishing', 'published', 'failed')),
  idempotency_key uuid not null default gen_random_uuid() unique,
  google_campaign_id text,
  google_campaign_resource_name text,
  last_error text,
  validated_at timestamptz,
  published_at timestamptz,
  created_by uuid,
  updated_by uuid,
  published_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Two drafts with the same name cannot both be live at once (second line of defence against double publishing).
create unique index if not exists google_ads_drafts_live_name_idx
  on public.google_ads_campaign_drafts (lower(name))
  where status in ('publishing', 'published');

create index if not exists google_ads_drafts_status_idx on public.google_ads_campaign_drafts (status, updated_at desc);

-- ── 3. Audit log (append only from the functions) ────────────────────────────
create table if not exists public.google_ads_audit_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid,
  action text not null,
  draft_id uuid,
  google_campaign_id text,
  customer_id text,
  result text not null check (result in ('success', 'blocked', 'error')),
  details jsonb not null default '{}'::jsonb,   -- never holds secrets
  error text
);
create index if not exists google_ads_audit_created_idx on public.google_ads_audit_log (created_at desc);
create index if not exists google_ads_audit_user_idx on public.google_ads_audit_log (user_id, created_at desc);

-- ── 4. Keep updated_at fresh (existing helper) ───────────────────────────────
drop trigger if exists google_ads_settings_updated_at on public.google_ads_settings;
create trigger google_ads_settings_updated_at before update on public.google_ads_settings
  for each row execute function public.update_updated_at_column();

drop trigger if exists google_ads_drafts_updated_at on public.google_ads_campaign_drafts;
create trigger google_ads_drafts_updated_at before update on public.google_ads_campaign_drafts
  for each row execute function public.update_updated_at_column();

-- ── 5. Browser has no access ─────────────────────────────────────────────────
alter table public.google_ads_settings enable row level security;
alter table public.google_ads_campaign_drafts enable row level security;
alter table public.google_ads_audit_log enable row level security;

revoke all on public.google_ads_settings from anon, authenticated;
revoke all on public.google_ads_campaign_drafts from anon, authenticated;
revoke all on public.google_ads_audit_log from anon, authenticated;

-- ── 6. Atomic "claim this draft for publishing" ──────────────────────────────
-- Only one caller can move a draft to 'publishing'. A lock that is older than 5 minutes (crashed attempt) can be taken over.
create or replace function public.google_ads_claim_draft_for_publish(p_id uuid, p_user uuid)
returns setof public.google_ads_campaign_drafts
language sql
security definer
set search_path = public
as $$
  update public.google_ads_campaign_drafts
     set status = 'publishing', updated_by = p_user, updated_at = now()
   where id = p_id
     and (status in ('draft', 'validated', 'failed')
          or (status = 'publishing' and updated_at < now() - interval '5 minutes'))
  returning *;
$$;

revoke all on function public.google_ads_claim_draft_for_publish(uuid, uuid) from public, anon, authenticated;
grant execute on function public.google_ads_claim_draft_for_publish(uuid, uuid) to service_role;

-- ── 7. Permissions: System Administrator gets the Google Ads section ─────────
-- The read-only permission (comm_gads_view) exists for other profiles to be given later; it is assigned to nobody by default.
-- Writes are checked in the functions against system administrators regardless of any profile permission.
insert into public.profile_object_permissions
  (profile_id, object_name, can_read, can_create, can_edit, can_delete, can_view_all, can_modify_all, permission_type)
select sp.id, o.object_name, true, true, true, true, true, true, 'feature'
from public.security_profiles sp
cross join (values ('comm_gads'), ('comm_gads_view'), ('comm_gads_manage')) as o(object_name)
where sp.is_system
  and not exists (
    select 1 from public.profile_object_permissions p
    where p.profile_id = sp.id and p.object_name = o.object_name
  );
