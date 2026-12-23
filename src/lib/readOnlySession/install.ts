/**
 * Puts the read-only guard in place when the app was started as a read-only
 * test session, and does nothing otherwise.
 *
 * `src/main.tsx` imports this file first, before any code that talks to the
 * backend is loaded. Keep it there.
 */
import { showReadOnlyBanner } from './banner';
import { isReadOnlySession } from './flag';
import { installReadOnlyGuard } from './guard';

function hostOf(address: unknown): string[] {
  try {
    return typeof address === 'string' && address ? [new URL(address).hostname] : [];
  } catch {
    return [];
  }
}

if (isReadOnlySession()) {
  const guard = installReadOnlyGuard({ extraHosts: hostOf(import.meta.env.VITE_SUPABASE_URL) });
  showReadOnlyBanner(guard.state);
  // scripts/qa/check-readonly.mjs looks for this message in a built app. It
  // carries the setting as the build got it, so the words cannot be in a build
  // that was made without it. Change both together.
  console.info(
    `[read-only session] on (VITE_READ_ONLY_SESSION=${import.meta.env.VITE_READ_ONLY_SESSION}): the app can sign in and read; every change is held back in this browser.`,
  );
}
