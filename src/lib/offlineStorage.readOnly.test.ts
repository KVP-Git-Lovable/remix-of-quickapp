/**
 * A save that a read-only test session holds back is kept by the app in its
 * offline sync queue, to be sent later. These tests pin that such a session
 * has a queue of its own, which a normal session on the same browser never
 * reads, so the held-back save is never sent.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshStorage() {
  vi.resetModules();
  return (await import('./offlineStorage')).offlineStorage;
}

const storedUnder = (name: string): boolean => Object.keys(localStorage).some((key) => key.endsWith(`.${name}`));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('the offline stores of a read-only test session', () => {
  it('are its own: a normal session does not find what was queued there', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubEnv('VITE_READ_ONLY_SESSION', 'true');
    const readOnly = await freshStorage();
    await readOnly.addToSyncQueue('CREATE_RETAILER', { name: 'Test shop' });

    expect(await readOnly.getSyncQueue()).toHaveLength(1);
    expect(storedUnder('readonly_offline_syncQueue')).toBe(true);
    expect(storedUnder('offline_syncQueue')).toBe(false);

    vi.unstubAllEnvs();
    const normal = await freshStorage();
    expect(await normal.getSyncQueue()).toEqual([]);
    expect(await normal.hasUnsyncedItems()).toBe(false);
  });

  it('leave the stores of a normal session as they were', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const normal = await freshStorage();
    await normal.addToSyncQueue('CREATE_RETAILER', { name: 'Real shop' });

    expect(storedUnder('offline_syncQueue')).toBe(true);
    expect(storedUnder('readonly_offline_syncQueue')).toBe(false);

    vi.stubEnv('VITE_READ_ONLY_SESSION', 'true');
    const readOnly = await freshStorage();
    expect(await readOnly.getSyncQueue()).toEqual([]);

    vi.unstubAllEnvs();
    expect(await (await freshStorage()).getSyncQueue()).toHaveLength(1);
  });
});

describe('signing out of a read-only test session', () => {
  // A normal sign-out wipes everything the app kept on the device when its own
  // stores hold nothing unsent. A read-only session cannot know that about the
  // stores of a normal session on the same browser, so it must leave them.
  it('keeps the unsent records of a normal session and clears the rest', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const normal = await freshStorage();
    await normal.addToSyncQueue('CREATE_ORDER', { retailer: 'Real shop' });

    vi.stubEnv('VITE_READ_ONLY_SESSION', 'true');
    const readOnly = await freshStorage();
    await readOnly.addToSyncQueue('CREATE_RETAILER', { name: 'Test shop' });
    const { Preferences } = await import('@capacitor/preferences');
    await Preferences.set({ key: 'lastActivity_shop_2026-12-21', value: '10:00' });

    const { clearDeviceAfterReadOnlySession } = await import('./readOnlySession/device');
    await clearDeviceAfterReadOnlySession();

    expect(storedUnder('readonly_offline_syncQueue')).toBe(false);
    expect(storedUnder('lastActivity_shop_2026-12-21')).toBe(false);
    expect(storedUnder('offline_syncQueue')).toBe(true);

    vi.unstubAllEnvs();
    const queue = await (await freshStorage()).getSyncQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ action: 'CREATE_ORDER', data: { retailer: 'Real shop' } });
  });

  // The sign-out code is long and needs a signed-in app around it, so this
  // looks at its text: the read-only branch has to stand in front of the wipe.
  it('is what the sign-out code does instead of wiping everything', async () => {
    const source = (await import('../hooks/useAuth.tsx?raw')).default;
    expect(source).toMatch(
      /if \(isReadOnlySession\(\)\) \{[^}]*await clearDeviceAfterReadOnlySession\(\);\s*\} else \{\s*await Preferences\.clear\(\);/,
    );
    expect(source.match(/Preferences\.clear\(\)/g)).toHaveLength(1);
  });
});
