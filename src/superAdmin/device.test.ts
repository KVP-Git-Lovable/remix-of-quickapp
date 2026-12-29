import { expect, it } from 'vitest';
import { SUPER_ADMIN_KEY, VIEWING_KEY } from '@/lib/readOnlySession/viewing';
import { rememberOpened } from './device';

it('leaves nothing of the last organization, and keeps the sign-in and unsent records', async () => {
  const stays = ['sb-abc-auth-token', 'CapacitorStorage.offline_orders', 'preferredLanguage'];
  const goes = ['cached_profile', 'permissions_1', 'header_branding_cache', 'CapacitorStorage.readonly_offline_retailers', 'CapacitorStorage.visit_status_cache'];
  [...stays, ...goes].forEach((key) => localStorage.setItem(key, 'x'));
  sessionStorage.setItem('anything', 'x');

  await rememberOpened({ id: 'org', name: 'Farms' }, 'super');

  expect(Object.keys(localStorage).sort()).toEqual([...stays, SUPER_ADMIN_KEY, VIEWING_KEY].sort());
  expect(sessionStorage).toHaveLength(0);
});
