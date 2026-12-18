import { supabase } from '@/integrations/supabase/client';

export type ChangePasswordResult =
  | { ok: true }
  | { ok: false; wrongCurrent: boolean; message: string };

const WRONG_CURRENT = 'Current password is incorrect';

/**
 * Change the signed-in person's password, proving they know the old one.
 *
 * The auth server can be set to refuse a new password unless the old one comes
 * with it, as `current_password` in the same request. It answers a missing and
 * a wrong one with the same sentence, so both are turned into one a person can
 * act on. The old password is also checked by signing in with it first, so it
 * is never ignored on a server where that setting is off.
 */
export async function changePassword(currentPassword: string, newPassword: string): Promise<ChangePasswordResult> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email) {
    return { ok: false, wrongCurrent: false, message: 'Unable to verify your session. Please sign in again.' };
  }

  const { error: signInError } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
  });
  if (signInError) {
    // A network or rate-limit failure is not a wrong password; say what it was.
    const wrongCurrent = signInError.code === 'invalid_credentials'
      || /invalid login credentials/i.test(signInError.message);
    return { ok: false, wrongCurrent, message: wrongCurrent ? WRONG_CURRENT : signInError.message };
  }

  const { error } = await supabase.auth.updateUser({
    password: newPassword,
    // Sent as is by the client, but newer than its typed attributes.
    current_password: currentPassword,
  } as Parameters<typeof supabase.auth.updateUser>[0]);
  if (error) {
    const wrongCurrent = /^current_password_/.test(error.code ?? '')
      || /current password required/i.test(error.message);
    return { ok: false, wrongCurrent, message: wrongCurrent ? WRONG_CURRENT : error.message };
  }

  return { ok: true };
}
