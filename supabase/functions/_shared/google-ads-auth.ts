// Who is calling a Google Ads function.
//   - Must be logged in (token checked with auth.getUser, never trusted from the request body).
//   - "admin"  = system administrator (is_system_admin). Only admins may create, edit, publish, pause, enable or change budgets.
//   - "viewer" = a profile that was given the read-only permission comm_gads_view. Nobody has it by default.
// Everything else is refused. The browser's hidden buttons are not relied upon.

export interface Caller {
  userId: string;
  isAdmin: boolean;
  canView: boolean;
}

export type AuthResult = { ok: true; caller: Caller } | { ok: false; status: 401 | 403 | 500; message: string };

export async function authenticate(db: any, authHeader: string | null): Promise<AuthResult> {
  if (!authHeader) return { ok: false, status: 401, message: 'Missing authorization' };
  const { data, error } = await db.auth.getUser(authHeader.replace(/^Bearer\s+/i, ''));
  const user = data?.user;
  if (error || !user) return { ok: false, status: 401, message: 'Unauthorized' };

  const { data: isAdmin, error: adminError } = await db.rpc('is_system_admin', { _user_id: user.id });
  if (adminError) return { ok: false, status: 500, message: 'Could not check permissions' }; // fail closed
  if (isAdmin) return { ok: true, caller: { userId: user.id, isAdmin: true, canView: true } };

  // Read-only access for non-admins: the comm_gads_view permission on one of the user's profiles.
  const { data: links, error: linkError } = await db.from('user_profiles').select('profile_id').eq('user_id', user.id);
  if (linkError) return { ok: false, status: 500, message: 'Could not check permissions' };
  const profileIds = (links || []).map((l: any) => l.profile_id).filter(Boolean);
  let canView = false;
  if (profileIds.length > 0) {
    const { data: perms, error: permError } = await db.from('profile_object_permissions')
      .select('id').in('profile_id', profileIds).eq('object_name', 'comm_gads_view').eq('can_read', true).limit(1);
    if (permError) return { ok: false, status: 500, message: 'Could not check permissions' };
    canView = (perms || []).length > 0;
  }
  if (!canView) return { ok: false, status: 403, message: 'You do not have access to Google Ads' };
  return { ok: true, caller: { userId: user.id, isAdmin: false, canView: true } };
}
