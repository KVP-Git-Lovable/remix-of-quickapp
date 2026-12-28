import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.53.0'
import { OUTSIDE_ORGANIZATION, onlyOrganization, organizationOf } from '../_shared/organization.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Account types that belong to a separate product (distributor portal, customer
// portal, ...). They get an auth login, so handle_new_user() gives them a
// profiles row, but they are NOT staff and must not appear in User Management.
const STAFF_ACCOUNT_TYPE = 'internal'

Deno.serve(async (req) => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader?.startsWith('Bearer ')) {
      return new Response(
        JSON.stringify({ error: 'Missing authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Opt-in only: without this flag the caller gets staff alone.
    let includePortalUsers = false
    try {
      const body = await req.json()
      includePortalUsers = body?.includePortalUsers === true
    } catch {
      // No body, or not JSON. Default stands.
    }

    // Validate JWT using anon client + getUser
    const supabaseAuth = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    )

    const { data: { user: caller }, error: callerError } = await supabaseAuth.auth.getUser()
    if (callerError || !caller) {
      console.error('Auth error:', callerError)
      return new Response(
        JSON.stringify({ error: 'Invalid token' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const userId = caller.id

    // Create service role client for admin queries
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false
        }
      }
    )

    // Check if user has admin_user_list permission via profile_object_permissions
    const { data: profileData } = await supabaseAdmin
      .from('user_profiles')
      .select('profile_id')
      .eq('user_id', userId)
      .single()

    let hasPermission = false
    if (profileData?.profile_id) {
      const { data: perms } = await supabaseAdmin
        .from('profile_object_permissions')
        .select('can_read')
        .eq('profile_id', profileData.profile_id)
        .eq('object_name', 'admin_user_list')
        .eq('can_read', true)
        .limit(1)
      hasPermission = (perms && perms.length > 0) || false
    }

    if (!hasPermission) {
      return new Response(
        JSON.stringify({ error: 'You do not have permission to view users' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Everything below stays within the caller's organization.
    const org = await organizationOf(supabaseAdmin, userId)
    if (!org) {
      return new Response(
        JSON.stringify({ error: OUTSIDE_ORGANIZATION }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Fetch profiles directly (avoids Supabase auth.admin.listUsers bug with NULL confirmation_token)
    let profilesQuery = onlyOrganization(
      supabaseAdmin
        .from('profiles')
        .select('id, username, full_name, phone_number, recovery_email, created_at, profile_picture_url, user_status, account_type'),
      org
    )

    // Staff only, unless the caller explicitly asked for everyone. A profile
    // whose account_type is somehow null is treated as staff, so a person can
    // never be hidden from User Management by a missing value.
    if (!includePortalUsers) {
      profilesQuery = profilesQuery.or(`account_type.eq.${STAFF_ACCOUNT_TYPE},account_type.is.null`)
    }

    const { data: profiles, error: profilesError } = await profilesQuery

    if (profilesError) {
      console.error('Error fetching profiles:', profilesError)
      return new Response(
        JSON.stringify({ error: 'Failed to fetch profiles' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Roles and sign-in details are asked for these people only, in groups: the
    // ids travel in the address, and one answer holds at most 1000 rows.
    const ids = (profiles || []).map(profile => profile.id)
    const groups: string[][] = []
    for (let i = 0; i < ids.length; i += 100) groups.push(ids.slice(i, i + 100))

    // Get user roles
    const roleAnswers = await Promise.all(groups.map(group =>
      supabaseAdmin
        .from('user_roles')
        .select('user_id, role, assigned_at')
        .in('user_id', group)
    ))
    const rolesError = roleAnswers.find(answer => answer.error)?.error
    const userRoles = roleAnswers.flatMap(answer => answer.data ?? [])

    if (rolesError) {
      console.error('Error fetching user roles:', rolesError)
    }

    // Fetch auth identity details (email / verification / last sign-in).
    //
    // PRIMARY: a service-role-only SECURITY DEFINER RPC that reads auth.users
    // directly. The GoTrue admin API (auth.admin.listUsers) answers
    // 500 "Database error finding users" whenever a single auth.users row holds
    // a value its Go driver cannot scan -- e.g. banned_until = 'infinity', which
    // is what the Supabase Dashboard writes when a user is banned permanently.
    // One such row blanks the email, status and last-login of EVERY user here,
    // so the admin API is kept only as a fallback.
    const emailMap = new Map<string, { email: string | null; email_confirmed_at: string | null; last_sign_in_at: string | null; phone: string | null }>()

    const authAnswers = await Promise.all(groups.map(group =>
      supabaseAdmin
        .rpc('admin_list_auth_user_details')
        .in('id', group)
    ))
    const authDetailsError = authAnswers.find(answer => answer.error)?.error
    const authDetails = authAnswers.flatMap(answer => answer.data ?? [])

    if (authDetailsError) {
      console.error('admin_list_auth_user_details failed:', authDetailsError)
    } else {
      for (const u of authDetails as any[]) {
        emailMap.set(u.id, {
          email: u.email ?? null,
          email_confirmed_at: u.email_confirmed_at ?? null,
          last_sign_in_at: u.last_sign_in_at ?? null,
          phone: u.phone ?? null,
        })
      }
    }

    // FALLBACK: only when the RPC is unavailable or returned nothing.
    if (emailMap.size === 0) {
      console.warn('admin_list_auth_user_details returned no rows; falling back to auth.admin.listUsers')
      try {
        let page = 1
        const perPage = 1000
        while (true) {
          const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.listUsers({ page, perPage })
          if (authErr) {
            console.error('Error listing auth users (page ' + page + '):', authErr)
            break
          }
          const users = authData?.users || []
          for (const u of users) {
            emailMap.set(u.id, {
              email: u.email ?? null,
              email_confirmed_at: u.email_confirmed_at ?? null,
              last_sign_in_at: u.last_sign_in_at ?? null,
              phone: u.phone ?? null,
            })
          }
          if (users.length < perPage) break
          page += 1
        }
      } catch (e) {
        console.error('Exception fetching auth users:', e)
      }
    }

    // Combine all data
    const usersWithDetails = (profiles || []).map(profile => {
      const roleData = userRoles?.find(r => r.user_id === profile.id)
      const authInfo = emailMap.get(profile.id)

      // Never fall back to profiles.username: in this app that column holds a
      // display name, and using it here is what made the Email column show
      // names. Only a real address (or an explicit 'No email') may appear.
      const recoveryEmail = (profile.recovery_email || '').trim()
      const resolvedEmail = authInfo?.email
        || (recoveryEmail.includes('@') ? recoveryEmail : null)
        || 'No email'

      return {
        id: profile.id,
        email: resolvedEmail,
        username: profile.username || 'N/A',
        full_name: profile.full_name || 'N/A',
        phone_number: profile.phone_number || 'N/A',
        recovery_email: profile.recovery_email || 'N/A',
        account_type: profile.account_type || STAFF_ACCOUNT_TYPE,
        role: roleData?.role || 'user',
        assigned_at: roleData?.assigned_at || profile.created_at,
        created_at: profile.created_at,
        last_sign_in_at: authInfo?.last_sign_in_at || null,
        email_confirmed_at: authInfo?.email_confirmed_at || null,
        confirmed_at: authInfo?.email_confirmed_at || null,
        phone: authInfo?.phone || null,
        app_metadata: {},
        user_metadata: {},
        profile: {
          id: profile.id,
          username: profile.username || 'N/A',
          full_name: profile.full_name || 'N/A',
          created_at: profile.created_at,
          profile_picture_url: profile.profile_picture_url,
          user_status: profile.user_status || 'active',
          account_type: profile.account_type || STAFF_ACCOUNT_TYPE
        }
      }
    })
    console.log(`Successfully fetched ${usersWithDetails.length} users (includePortalUsers=${includePortalUsers})`)

    return new Response(
      JSON.stringify({ users: usersWithDetails }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )

  } catch (error) {
    console.error('Error in admin-get-users function:', error)
    return new Response(
      JSON.stringify({ error: 'Internal server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})