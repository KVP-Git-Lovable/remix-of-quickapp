import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ getUser: vi.fn(), signInWithPassword: vi.fn(), updateUser: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth } }));

import { changePassword } from './changePassword';

describe('changePassword', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.getUser.mockResolvedValue({ data: { user: { email: 'rep@example.com' } } });
    auth.signInWithPassword.mockResolvedValue({ error: null });
    auth.updateUser.mockResolvedValue({ error: null });
  });

  it('sends the current password along with the new one', async () => {
    expect(await changePassword('old-pass', 'new-pass')).toEqual({ ok: true });
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'new-pass', current_password: 'old-pass' });
  });

  it('stops at a wrong current password, changing nothing', async () => {
    auth.signInWithPassword.mockResolvedValue({ error: { code: 'invalid_credentials', message: 'Invalid login credentials' } });
    expect(await changePassword('nope', 'new-pass')).toEqual({ ok: false, wrongCurrent: true, message: 'Current password is incorrect' });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('does not blame the password for a network failure', async () => {
    auth.signInWithPassword.mockResolvedValue({ error: { message: 'Failed to fetch' } });
    expect(await changePassword('old-pass', 'new-pass')).toEqual({ ok: false, wrongCurrent: false, message: 'Failed to fetch' });
  });

  it('passes on why the server refused the new password', async () => {
    auth.updateUser.mockResolvedValue({ error: { code: 'same_password', message: 'New password should be different from the old password.' } });
    expect(await changePassword('old-pass', 'old-pass')).toEqual({ ok: false, wrongCurrent: false, message: 'New password should be different from the old password.' });
  });
});
