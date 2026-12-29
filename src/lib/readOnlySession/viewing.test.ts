import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadOnlyGuard } from './guard';
import { decideStart, SUPER_ADMIN_KEY, VIEWING_KEY } from './viewing';
import { VIEWING_BAR_ID } from './viewingBar';

const signIn = (id: string) => localStorage.setItem('sb-abc-auth-token', JSON.stringify({ user: { id } }));
const open = (userId: string) => {
  localStorage.setItem(SUPER_ADMIN_KEY, userId);
  localStorage.setItem(VIEWING_KEY, JSON.stringify({ id: 'org', name: 'Green <b>Farms</b>', userId }));
};

beforeEach(() => localStorage.clear());

describe('how a page starts', () => {
  it('is normal for everyone who is not a super admin', () => {
    expect(decideStart(localStorage, '/dashboard')).toEqual({ kind: 'normal' });
    signIn('staff');
    expect(decideStart(localStorage, '/dashboard')).toEqual({ kind: 'normal' });
  });

  it('shows the opened organization to the super admin who opened it', () => {
    signIn('super');
    open('super');
    expect(decideStart(localStorage, '/admin')).toEqual({
      kind: 'viewing',
      organization: { id: 'org', name: 'Green <b>Farms</b>', userId: 'super' },
    });
    expect(decideStart(localStorage, '/super-admin')).toEqual({ kind: 'normal' });
  });

  it('sends a super admin without an opened organization to the list', () => {
    signIn('super');
    localStorage.setItem(SUPER_ADMIN_KEY, 'super');
    expect(decideStart(localStorage, '/dashboard')).toEqual({ kind: 'to-super-admin' });
    localStorage.setItem(VIEWING_KEY, 'not a mark');
    expect(decideStart(localStorage, '/dashboard')).toEqual({ kind: 'to-super-admin' });
    expect(localStorage.getItem(VIEWING_KEY)).toBeNull();
  });

  it.each([['someone else is signed in', () => signIn('staff')], ['nobody is signed in', () => undefined]])(
    'forgets the opened organization when %s',
    (_, whoIsHere) => {
      open('super');
      whoIsHere();
      expect(decideStart(localStorage, '/dashboard')).toEqual({ kind: 'normal' });
      expect(localStorage.getItem(VIEWING_KEY)).toBeNull();
      expect(localStorage.getItem(SUPER_ADMIN_KEY)).toBeNull();
    },
  );
});

describe('the app while a super admin looks at an organization', () => {
  afterEach(() => {
    (globalThis as { __readOnlyGuard?: ReadOnlyGuard }).__readOnlyGuard?.remove();
    document.getElementById(VIEWING_BAR_ID)?.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('holds back every change and says which organization it is', async () => {
    const network = vi.fn(async () => new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', network);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    signIn('super');
    open('super');
    vi.resetModules();
    await import('./install');

    expect(document.getElementById(VIEWING_BAR_ID)?.textContent).toContain('Green <b>Farms</b>');
    const answer = await fetch('https://abcdefghijklmnopqrst.supabase.co/rest/v1/retailers', { method: 'POST', body: '{}' });
    expect(answer.status).toBe(403);
    expect((await answer.json()).message).toBe('View only: nothing was saved.');
    expect(network).not.toHaveBeenCalled();
    expect((await import('./flag')).isReadOnlySession()).toBe(true);
  });
});
