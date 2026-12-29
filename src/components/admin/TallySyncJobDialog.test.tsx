// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TallySyncJobDialog, type TallySyncJobRow } from './TallySyncJobDialog';

const row: TallySyncJobRow = {
  id: 'j1', idempotency_key: 'auto:run_sync:demo', direction: 'TALLY_TO_APP', record_type: 'RUN_SYNC', status: 'synced', payload: { auto: true },
  tally_response: { scope: 'core', uploaded_count: 141, total_discovered: 141, counts: { ledgers: 139, units: 2 } },
  error_message: null, tally_guid: null, tally_alter_id: '962', created_at: '2026-12-16T05:40:00Z', synced_at: '2026-12-16T05:44:06Z',
};

let root: Root;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

it('shows plain words first and the raw data only on request', () => {
  act(() => root.render(<TallySyncJobDialog job={row} onClose={() => {}} />));
  const dialog = () => document.querySelector('[role="dialog"]')!.textContent!;
  expect(dialog()).toContain('QuickApp received the latest list from TallyPrime: 141 records.');
  expect(dialog()).not.toContain('uploaded_count');
  expect(dialog()).not.toContain('RUN_SYNC');
  const toggle = [...document.querySelectorAll('button')].find((button) => button.textContent?.includes('Technical details'))!;
  act(() => toggle.click());
  expect(dialog()).toContain('uploaded_count');
  expect(dialog()).toContain('auto:run_sync:demo');
});

it('closes, and shows nothing without a job', () => {
  const onClose = vi.fn();
  act(() => root.render(<TallySyncJobDialog job={row} onClose={onClose} />));
  act(() => [...document.querySelectorAll('button')].find((button) => button.textContent === 'Close')!.click());
  expect(onClose).toHaveBeenCalledOnce();
  act(() => root.render(<TallySyncJobDialog job={null} onClose={onClose} />));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
