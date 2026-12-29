/**
 * The marks of a read-only test session on the page.
 *
 * The label: a small button in the bottom left corner that says nothing is
 * saved and counts what was held back and which function calls could not be
 * sent as a read. It turns red when the guard reports a request that went past
 * it.
 *
 * Plain DOM, not a React component: it has to be there whatever the app
 * renders. It is a button on purpose. A test service that reads a page for an
 * AI lists the controls of the page and its main content; a plain element at
 * the end of the page is neither, and such a service then reports the label as
 * missing although it is on the page. A click on the label is passed on to
 * what lies under it, and it is left out of the Tab order.
 *
 * For tools that do not look at the page at all, the same state is in the page
 * title (it starts with `TITLE_MARK`) and on the `<html>` element
 * (`data-read-only-session`: `active` or `bypassed`).
 */
import { READ_ONLY_EVENT, type ReadOnlySessionState } from './guard';

export const BANNER_ID = 'read-only-session-banner';
export const TITLE_MARK = '[Read-only test]';

export function bannerText(state: ReadOnlySessionState): string {
  if (state.slippedPast.length > 0) return 'Read-only guard bypassed. Stop this test session.';
  const counts = [
    state.heldBackCount > 0 ? `held back: ${state.heldBackCount}` : '',
    state.couldNotReadCount > 0 ? `could not be read: ${state.couldNotReadCount}` : '',
  ].filter(Boolean).join(', ');
  return `Read-only test session: nothing is saved${counts ? ` (${counts})` : ''}`;
}

/** Gives a click on the label to the element that lies under it. */
function passOn(label: HTMLElement, event: MouseEvent): void {
  if (typeof document.elementFromPoint !== 'function') return;
  label.style.pointerEvents = 'none';
  const under = document.elementFromPoint(event.clientX, event.clientY);
  label.style.pointerEvents = '';
  if (under instanceof HTMLElement && under !== label) under.click();
}

/**
 * Keeps the mark at the start of the page title, whatever the app sets it to,
 * for as long as the label is on the page.
 */
function keepTitleMarked(): void {
  // The browser trims a title when it is read, so the mark has no space of its own.
  const mark = (): void => {
    if (!document.title.startsWith(TITLE_MARK)) document.title = `${TITLE_MARK} ${document.title}`.trim();
  };
  mark();
  if (typeof MutationObserver !== 'function' || !document.head) return;
  const watcher = new MutationObserver(() => {
    if (document.getElementById(BANNER_ID)) mark();
    else watcher.disconnect();
  });
  watcher.observe(document.head, { childList: true, subtree: true, characterData: true });
}

export function showReadOnlyBanner(state: ReadOnlySessionState): void {
  if (typeof document === 'undefined') return;

  const place = (): void => {
    if (!document.body || document.getElementById(BANNER_ID)) return;
    const label = document.createElement('button');
    label.id = BANNER_ID;
    label.type = 'button';
    label.tabIndex = -1;
    label.setAttribute('aria-live', 'polite');
    label.style.cssText = [
      'position:fixed',
      'left:8px',
      'bottom:8px',
      'z-index:2147483647',
      'cursor:default',
      'margin:0',
      'border:0',
      'padding:3px 10px',
      'border-radius:999px',
      'font:12px/1.5 system-ui,sans-serif',
      'color:#fff',
      'box-shadow:0 1px 4px rgba(0,0,0,.3)',
    ].join(';');
    document.body.appendChild(label);
    label.addEventListener('click', (event) => passOn(label, event));

    const paint = (): void => {
      const bypassed = state.slippedPast.length > 0;
      label.dataset.state = bypassed ? 'bypassed' : 'active';
      label.dataset.heldBack = String(state.heldBackCount);
      label.dataset.couldNotRead = String(state.couldNotReadCount);
      label.style.background = bypassed ? '#b91c1c' : 'rgba(17,24,39,.9)';
      label.textContent = bannerText(state);
      document.documentElement.dataset.readOnlySession = label.dataset.state;
    };
    paint();
    window.addEventListener(READ_ONLY_EVENT, paint);
    keepTitleMarked();
  };

  if (document.body) place();
  else document.addEventListener('DOMContentLoaded', place, { once: true });
}
