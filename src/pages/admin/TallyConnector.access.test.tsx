// @vitest-environment jsdom
// Who gets to see the Tally Connector page. The database gives Tally data and
// pairing to system administrators only; the page must not show its controls
// to anybody else, whatever other admin permission their profile has.
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  hasAdminAccess: true,
  systemAdmin: true as boolean | null,
  checkError: null as { message: string } | null,
  asked: [] as { fn: string; args: unknown }[],
  tables: [] as string[],
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('react-router-dom', () => ({
  Navigate: ({ to }: { to: string }) => <div data-testid="sent-to">{to}</div>,
}));
vi.mock('@/hooks/useAdminAccess', () => ({
  useAdminAccess: () => ({ hasAdminAccess: fake.hasAdminAccess, loading: false, user: { id: 'user-1' } }),
}));
vi.mock('@/components/Layout', () => ({ Layout: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/admin/AdminPageHeader', () => ({ AdminPageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('@/components/admin/TallyConnectionMonitor', () => ({ TallyConnectionBanner: () => null, TallyConnectionMonitor: () => null }));
vi.mock('@/components/admin/TallyConnectorDownload', () => ({ TallyConnectorDownload: () => null }));
vi.mock('@/components/admin/TallySyncJobDialog', () => ({ TallySyncJobDialog: () => null }));
vi.mock('@/integrations/supabase/client', () => {
  // Every table read answers "no rows", however the page builds its query.
  const noRows = (): unknown => new Proxy(() => undefined, {
    get: (_target, key) => (key === 'then'
      ? (done: (answer: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(done)
      : () => noRows()),
  });
  return {
    supabase: {
      rpc: (fn: string, args: unknown) => {
        fake.asked.push({ fn, args });
        return Promise.resolve(fake.checkError ? { data: null, error: fake.checkError } : { data: fake.systemAdmin, error: null });
      },
      from: (table: string) => { fake.tables.push(table); return noRows(); },
    },
  };
});

import TallyConnector from './TallyConnector';

let root: Root;
const settle = () => act(async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const show = async () => { act(() => root.render(<TallyConnector />)); await settle(); };
const text = () => document.body.textContent ?? '';
const CONTROLS = 'Local TallyPrime connection';

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  Object.assign(fake, { hasAdminAccess: true, systemAdmin: true, checkError: null, asked: [], tables: [] });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

it('sends a person without any admin permission to the dashboard', async () => {
  fake.hasAdminAccess = false;
  fake.systemAdmin = false;
  await show();

  expect(document.querySelector('[data-testid="sent-to"]')?.textContent).toBe('/dashboard');
  expect(text()).not.toContain(CONTROLS);
  expect(fake.tables).toEqual([]);
});

it('shows no controls and reads no Tally data for an admin who is not a system administrator', async () => {
  fake.systemAdmin = false;
  await show();

  expect(fake.asked).toEqual([{ fn: 'is_system_admin', args: { _user_id: 'user-1' } }]);
  expect(text()).toContain('System administrator access required');
  expect(text()).not.toContain(CONTROLS);
  expect(fake.tables).toEqual([]);
});

it('shows no controls while the answer is not known', async () => {
  fake.checkError = { message: 'network down' };
  await show();

  expect(text()).toContain('Unable to check your permissions');
  expect(text()).toContain('network down');
  expect(text()).not.toContain(CONTROLS);
  expect(fake.tables).toEqual([]);
});

it('opens for a system administrator', async () => {
  await show();

  expect(fake.tables).toContain('companies');
  expect(text()).not.toContain('System administrator access required');
  expect(text()).toContain(CONTROLS);
});
