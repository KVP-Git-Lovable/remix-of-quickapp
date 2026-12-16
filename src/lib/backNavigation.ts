/** Pages whose Back button leads to a fixed page when the app has no earlier page to return to. */
const PARENT_PAGE: Record<string, string> = {
  '/admin/connectors': '/admin-controls',
};

/**
 * Where the Back button of the top bar leads: -1 is the page before this one.
 *
 * The length of the browser's history says nothing about the app: it also counts
 * pages of other sites, pages further ahead, and those of the window around the
 * Lovable preview. React Router numbers the app's own pages in history.state.idx.
 */
export function backTarget(pathname: string, historyState: unknown, historyLength: number): string | -1 {
  const parent = PARENT_PAGE[pathname.replace(/\/+$/, '')];
  if (!parent) return historyLength > 1 ? -1 : '/dashboard';
  const index = (historyState as { idx?: unknown } | null)?.idx;
  return typeof index === 'number' && index > 0 ? -1 : parent;
}
