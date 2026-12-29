import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.53.0'

// Creates an organization together with the login of its first admin, for a
// super admin. With `first_admin_id` it finishes the login of an organization
// whose earlier attempt stopped halfway.
//
// Who may do this is decided by the database, in the functions that are called
// with the caller's own login. The service role is used only after that.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const answer = (body: Record<string, unknown>, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

// 32 characters that are not mistaken for one another, so every byte gives one of them evenly.
const LETTERS = 'abcdefghjkmnpqrstuvwxyzACDEFGHJK'

/** Four groups of four with a number and a sign at the end, for example "hWqa-Tcxe-pmGd-ZuKj-47". */
function temporaryPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18))
  const letters = [...bytes.slice(0, 16)].map((byte) => LETTERS[byte % 32]).join('')
  return `${letters.match(/.{4}/g)!.join('-')}-${bytes[16] % 8 + 2}${bytes[17] % 8 + 2}`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader?.startsWith('Bearer ')) return answer({ error: 'Please sign in again.' }, 401)

    const url = Deno.env.get('SUPABASE_URL') ?? ''
    const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false },
    })
    const body = await req.json().catch(() => ({}))
    const text = (value: unknown): string => (typeof value === 'string' ? value : '')

    // Both calls are refused for anyone but a super admin who used the phone code.
    let firstAdminId = text(body?.first_admin_id)
    if (firstAdminId) {
      const { data, error } = await caller.rpc('super_admin_list_organizations')
      if (error) return answer({ error: error.message }, 403)
      const waiting = (data as Array<{ first_admin_id: string | null; waiting_for_first_admin: boolean }>)
        .some((row) => row.first_admin_id === firstAdminId && row.waiting_for_first_admin)
      if (!waiting) return answer({ error: 'This organization already has its admin.' }, 409)
    } else {
      const { data, error } = await caller.rpc('super_admin_create_organization', {
        p_name: text(body?.name),
        p_admin_name: text(body?.admin_name),
        p_admin_email: text(body?.admin_email),
      })
      if (error) return answer({ error: error.message }, error.code === '42501' ? 403 : 400)
      firstAdminId = data.first_admin_id
    }

    const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
      auth: { autoRefreshToken: false, persistSession: false },
    })
    const unfinished = (what: string, error: unknown): Response => {
      console.error(what, error)
      return answer({
        error: 'The organization is saved, but the login of its admin is not ready. Use "Create it now" in the list to try again.',
      }, 500)
    }

    const { data: request, error: requestError } = await service
      .rpc('super_admin_open_request', { p_first_admin_id: firstAdminId })
      .maybeSingle()
    if (requestError || !request) return unfinished('Could not read the request:', requestError)
    const { email, full_name, user_id } = request as { email: string; full_name: string; user_id: string | null }

    const password = temporaryPassword()
    let userId = user_id
    if (!userId) {
      const { data, error } = await service.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name, username: email.split('@')[0] },
      })
      if (error || !data.user) return unfinished('Could not create the login:', error)
      userId = data.user.id
    }

    // Links only a login that has this email and is used nowhere else.
    const { error: linkError } = await service.rpc('super_admin_link_first_admin', {
      p_first_admin_id: firstAdminId,
      p_user_id: userId,
    })
    if (linkError) return unfinished('Could not link the login:', linkError)

    // A login left over from an earlier attempt has a password nobody knows.
    if (user_id) {
      const { error } = await service.auth.admin.updateUserById(userId, { password, email_confirm: true })
      if (error) {
        console.error('Could not set the password:', error)
        return answer({ error: `The login of ${email} is ready, but it has no password yet. Ask the admin to use "Forgot your password?" on the sign-in page.` }, 500)
      }
    }

    return answer({ email, temporary_password: password })
  } catch (error) {
    console.error('Error in super-admin-create-organization:', error)
    return answer({ error: 'Something went wrong. Please try again.' }, 500)
  }
})
