/**
 * What a read-only test session may clear on the device when it signs out.
 *
 * The app keeps records that are still to be sent in its offline stores
 * (`offlineStorage.ts`). A read-only session has stores of its own, with keys
 * that start with `readonly_`. A normal session that used the same browser
 * before may still hold unsent records in its stores, with keys that start
 * with `offline_`. A normal sign-out wipes everything when its own stores hold
 * nothing unsent; a read-only session cannot know that about the other
 * stores, so it leaves them alone and clears the rest.
 */
import { Preferences } from '@capacitor/preferences';

/** True for a key of an offline store that belongs to a normal session. */
export const belongsToNormalSession = (key: string): boolean => key.startsWith('offline_');

export async function clearDeviceAfterReadOnlySession(): Promise<void> {
  const { keys } = await Preferences.keys();
  await Promise.all(
    keys.filter((key) => !belongsToNormalSession(key)).map((key) => Preferences.remove({ key })),
  );
}
