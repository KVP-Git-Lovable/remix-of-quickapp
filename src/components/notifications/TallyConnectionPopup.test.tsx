// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | null,
  newest: null as Record<string, unknown> | null,
  error: null as unknown,
  filters: [] as unknown[][],
  changed: (_payload: unknown) => {},
  subscribed: (_status: string) => {},
  removed: 0,
  navigate: vi.fn(),
  pathname: '/dashboard',
  queryClient: { invalidateQueries: vi.fn() },
}));

vi.mock('react-router-dom', () => ({ useNavigate: () => fake.navigate, useLocation: () => ({ pathname: fake.pathname }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => fake.queryClient }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: fake.user }) }));
vi.mock('@/hooks/useAdminAccess', () => ({ useAdminAccess: () => ({ hasAdminAccess: true }) }));
vi.mock('@/integrations/supabase/client', () => {
  const query = {
    select: () => query, order: () => query, limit: () => query,
    eq: (...filter: unknown[]) => { fake.filters.push(filter); return query; },
    maybeSingle: async () => ({ data: fake.newest, error: fake.error }),
  };
  const channel = {
    on: (_type: string, _filter: unknown, callback: (payload: unknown) => void) => { fake.changed = callback; return channel; },
    subscribe: (callback: (status: string) => void) => { fake.subscribed = callback; return channel; },
  };
  return { supabase: { from: () => query, channel: () => channel, removeChannel: () => { fake.removed += 1; } } };
});

import { TallyConnectionPopup } from './TallyConnectionPopup';

const interrupted = { id: 'n1', title: 'Tally sync interrupted', message: 'TallyPrime is closed.', is_read: false, created_at: new Date().toISOString(), metadata: { state: 'interrupted', reason: 'tally_unreachable' } };
const restored = { ...interrupted, id: 'n2', title: 'Tally sync restored', message: 'Working again after 2 minutes.', metadata: { state: 'restored', reason: 'tally_unreachable' } };
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const arrive = async (row: Record<string, unknown>, type = 'tally_connection') => {
  fake.newest = row;
  fake.changed({ new: { ...row, type } });
  await pass(400);
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const box = document.body.appendChild(document.createElement('div'));
const draw = () => act(async () => { root ??= createRoot(box); root.render(<TallyConnectionPopup />); });
const close = () => act(async () => { root?.unmount(); root = null; });
const shown = (role: 'alert' | 'status') => box.querySelector(`[role="${role}"]`)?.textContent ?? null;
const click = (find: (button: HTMLButtonElement) => boolean) => act(async () => { [...box.querySelectorAll('button')].find(find)!.click(); });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date() });
  localStorage.clear();
  Object.assign(fake, { user: { id: 'u1' }, newest: null, error: null, filters: [], removed: 0, pathname: '/dashboard' });
  fake.navigate.mockClear();
  fake.queryClient.invalidateQueries.mockClear();
});
afterEach(async () => { await close(); vi.useRealTimers(); });

describe('TallyConnectionPopup', () => {
  it('shows nothing without an alert, and asks only for the alerts of this person', async () => {
    await draw();
    await pass(0);
    expect(box.innerHTML).toBe('');
    expect(fake.filters).toEqual([['user_id', 'u1'], ['type', 'tally_connection']]);
  });

  it('pops up when the connection is interrupted, and "restored" replaces it and leaves by itself', async () => {
    await draw();
    await pass(0);
    await arrive(interrupted);
    expect(shown('alert')).toContain('TallyPrime is closed.');
    await pass(60 * 60_000);
    expect(shown('alert')).toBeTruthy();
    await arrive(restored);
    expect(shown('alert')).toBeNull();
    expect(shown('status')).toContain('Tally sync restored');
    await pass(5_000);
    expect(shown('status')).toBeTruthy();
    await pass(1_000);
    expect(shown('status')).toBeNull();
  });

  it('stays closed after it was closed, also when the app is opened again', async () => {
    fake.newest = interrupted;
    await draw();
    await pass(0);
    await click((button) => button.getAttribute('aria-label') === 'Close');
    expect(shown('alert')).toBeNull();
    await close();
    expect(fake.removed).toBe(1);
    await draw();
    await pass(400);
    expect(shown('alert')).toBeNull();
  });

  it('goes away when the alert is read in the bell', async () => {
    fake.newest = interrupted;
    await draw();
    await pass(0);
    await arrive({ ...interrupted, is_read: true });
    expect(shown('alert')).toBeNull();
  });

  it('finds out what it missed when the live connection comes back', async () => {
    await draw();
    await pass(0);
    fake.newest = interrupted;
    fake.subscribed('SUBSCRIBED');
    await pass(400);
    expect(shown('alert')).toBeTruthy();
  });

  it('keeps what it shows when QuickApp cannot be reached, and ignores other notifications', async () => {
    fake.newest = interrupted;
    await draw();
    await pass(0);
    fake.error = new Error('offline');
    await arrive(restored);
    expect(shown('alert')).toBeTruthy();
    fake.error = null;
    expect(fake.queryClient.invalidateQueries).toHaveBeenCalledTimes(1);
    await arrive(restored, 'info');
    expect(shown('alert')).toBeTruthy();
    expect(fake.queryClient.invalidateQueries).toHaveBeenCalledTimes(1);
  });

  it('does not open the page again when it is open already', async () => {
    fake.pathname = '/admin/connectors';
    fake.newest = interrupted;
    await draw();
    await pass(0);
    await click((button) => button.textContent === 'View details');
    expect(fake.navigate).not.toHaveBeenCalled();
    expect(shown('alert')).toBeNull();
  });

  it('disappears when the person signs out, and leads to the page', async () => {
    fake.newest = interrupted;
    await draw();
    await pass(0);
    await click((button) => button.textContent === 'View details');
    expect(fake.navigate).toHaveBeenCalledWith('/admin/connectors');
    await arrive({ ...interrupted, id: 'n3' });
    expect(shown('alert')).toBeTruthy();
    fake.user = null;
    await draw();
    await pass(0);
    expect(shown('alert')).toBeNull();
  });
});
