/**
 * The app keeps lists, settings and permissions on the device. Between two
 * organizations all of it has to go, or one would show in the other.
 */
import { SUPER_ADMIN_KEY, VIEWING_KEY } from '@/lib/readOnlySession/viewing';

const STAYS = [
  /^sb-/, // the sign-in
  new RegExp(`^${SUPER_ADMIN_KEY}$`),
  /^CapacitorStorage\.offline_/, // may hold records of a staff member that are still to be sent
  /^(preferredLanguage|i18nextLng|theme|permissions_requested|pwa-dismiss-count)$/,
];

export async function forgetOrganization(): Promise<void> {
  Object.keys(localStorage)
    .filter((key) => !STAYS.some((rule) => rule.test(key)))
    .forEach((key) => localStorage.removeItem(key));
  sessionStorage.clear();

  if ('caches' in window) await Promise.all((await caches.keys()).map((name) => caches.delete(name)));
  if ('serviceWorker' in navigator) {
    await Promise.all((await navigator.serviceWorker.getRegistrations()).map((worker) => worker.unregister()));
  }
  for (const { name } of (await window.indexedDB?.databases?.()) ?? []) {
    if (name && !name.startsWith('firebase')) window.indexedDB.deleteDatabase(name);
  }
}

export async function rememberOpened(organization: { id: string; name: string }, userId: string): Promise<void> {
  await forgetOrganization();
  localStorage.setItem(SUPER_ADMIN_KEY, userId);
  localStorage.setItem(VIEWING_KEY, JSON.stringify({ id: organization.id, name: organization.name, userId }));
}
