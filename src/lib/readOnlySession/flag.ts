/**
 * A read-only test session is the app started with VITE_READ_ONLY_SESSION=true
 * (`npm run dev:readonly`, which loads `.env.readonly`). In it the app can sign
 * in and read, and every change is held back in the browser, so a test cannot
 * save real data or queue a Tally job.
 *
 * The rules are in `rules.ts`; `guard.ts` applies them to every request.
 * This file stands alone so other code can ask without loading the guard.
 */
export function isReadOnlySession(): boolean {
  return import.meta.env.VITE_READ_ONLY_SESSION === 'true';
}
