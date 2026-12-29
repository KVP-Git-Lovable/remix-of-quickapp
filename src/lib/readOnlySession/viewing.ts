/**
 * A super admin looking at an organization ("view only").
 *
 * The super admin pages (`src/superAdmin`) leave a mark in this browser with
 * the organization that was opened, and then load the ordinary app. The app
 * sees the mark at its start and runs as a read-only session until the super
 * admin goes back to the list. The database decides by itself what a super
 * admin may see and refuses every change; the mark only makes the app behave
 * to match.
 *
 * The mark counts only for the person who left it. When someone else is signed
 * in it is thrown away, so staff on a shared browser never end up in it.
 *
 * This file stands alone: it is loaded before anything else (`install.ts`).
 */
export interface ViewedOrganization {
  id: string;
  name: string;
  /** The super admin who opened it. */
  userId: string;
}

export const VIEWING_KEY = 'super_admin_viewing';
/** Set while a super admin is signed in on this browser. Holds their user id. */
export const SUPER_ADMIN_KEY = 'super_admin_user_id';
export const SUPER_ADMIN_PATH = '/super-admin';

export const isSuperAdminPage = (path: string): boolean =>
  path === SUPER_ADMIN_PATH || path.startsWith(`${SUPER_ADMIN_PATH}/`);

/** The person signed in on this browser, from the session the Supabase client keeps. */
function signedInUserId(storage: Storage): string | null {
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key || !/^sb-.+-auth-token$/.test(key)) continue;
    try {
      const id: unknown = JSON.parse(storage.getItem(key) ?? 'null')?.user?.id;
      if (typeof id === 'string') return id;
    } catch {
      // Not a session.
    }
  }
  return null;
}

export type Start =
  | { kind: 'normal' }
  | { kind: 'viewing'; organization: ViewedOrganization }
  /** A super admin without an opened organization has nothing to see in the app. */
  | { kind: 'to-super-admin' };

export function decideStart(storage: Storage, path: string): Start {
  if (isSuperAdminPage(path)) return { kind: 'normal' };
  const superAdmin = storage.getItem(SUPER_ADMIN_KEY);
  const mark = storage.getItem(VIEWING_KEY);
  if (!superAdmin && !mark) return { kind: 'normal' };

  const person = signedInUserId(storage);
  if (!person || person !== superAdmin) {
    storage.removeItem(VIEWING_KEY);
    storage.removeItem(SUPER_ADMIN_KEY);
    return { kind: 'normal' };
  }
  try {
    const found: unknown = JSON.parse(mark ?? 'null');
    if (typeof found === 'object' && found !== null && 'id' in found && 'name' in found && 'userId' in found
      && typeof found.id === 'string' && typeof found.name === 'string' && found.userId === person) {
      return { kind: 'viewing', organization: { id: found.id, name: found.name, userId: person } };
    }
  } catch {
    // Not a mark of ours.
  }
  storage.removeItem(VIEWING_KEY);
  return { kind: 'to-super-admin' };
}

function startOfThisPage(): Start {
  try {
    return decideStart(window.localStorage, window.location.pathname);
  } catch {
    // No storage in this browser: nothing can have been opened.
    return { kind: 'normal' };
  }
}

/** Decided once, when the page loads. Opening and leaving an organization load the page anew. */
export const pageStart: Start = startOfThisPage();

/** The organization a super admin is looking at on this page, or null. */
export const viewedOrganization = (): ViewedOrganization | null =>
  pageStart.kind === 'viewing' ? pageStart.organization : null;
