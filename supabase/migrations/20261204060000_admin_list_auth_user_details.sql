-- Fixes the admin user list showing names instead of email addresses, plus
-- "Pending" status and "Never" last login for every user.
--
-- Cause: admin-get-users read auth identity details through the GoTrue admin
-- API (auth.admin.listUsers). That API answers 500 "Database error finding
-- users" when a single auth.users row holds a value its Go driver cannot scan
-- into the expected type -- here banned_until = 'infinity', which the Supabase
-- Dashboard writes when a user is banned permanently:
--   sql: Scan error on column index 1, name "banned_until":
--   unsupported Scan, storing driver.Value type string into type *time.Time
-- One such row blanks email, email_confirmed_at and last_sign_in_at for ALL
-- users, and the old fallback chain then printed profiles.username (a display
-- name) under "Email".
--
-- This function reads auth.users directly, so the user list no longer depends
-- on that API at all.
create or replace function public.admin_list_auth_user_details()
returns table (
  id uuid,
  email text,
  email_confirmed_at timestamptz,
  last_sign_in_at timestamptz,
  phone text,
  is_banned boolean
)
language sql
security definer
set search_path = public
as $$
  select u.id,
         u.email::text,
         u.email_confirmed_at,
         u.last_sign_in_at,
         nullif(u.phone::text, ''),
         (u.banned_until is not null and u.banned_until > now())
  from auth.users u
  where u.deleted_at is null;
$$;

-- Service role only: this returns every user's email address, so it must never
-- be callable by anon or authenticated clients.
revoke all on function public.admin_list_auth_user_details() from public;
revoke all on function public.admin_list_auth_user_details() from anon;
revoke all on function public.admin_list_auth_user_details() from authenticated;
grant execute on function public.admin_list_auth_user_details() to service_role;
