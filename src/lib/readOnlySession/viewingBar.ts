/**
 * The bar on top of the app while a super admin looks at an organization: which
 * one it is, that nothing can be changed, and the way back.
 *
 * Plain DOM for the same reason as the label in `banner.ts`: it has to be there
 * whatever the app renders. It stands before the app in the page and pushes it
 * down; the app's own top bar has a fixed place and is moved by the style below.
 */
import { SUPER_ADMIN_PATH, VIEWING_KEY, type ViewedOrganization } from './viewing';

export const VIEWING_BAR_ID = 'super-admin-viewing-bar';

export function showViewingBar(organization: ViewedOrganization): void {
  const place = (): void => {
    if (document.getElementById(VIEWING_BAR_ID)) return;
    const bar = document.createElement('div');
    bar.id = VIEWING_BAR_ID;
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:sticky;top:0;z-index:2147483000;display:flex;align-items:center;justify-content:space-between;gap:12px;'
      + 'padding:calc(env(safe-area-inset-top,0px) + 6px) 14px 6px;background:#fbbf24;color:#1f2937;font:500 14px/1.4 system-ui,sans-serif;pointer-events:auto';
    const text = document.createElement('span');
    text.append('You are looking at ');
    const name = document.createElement('strong');
    name.textContent = organization.name;
    text.append(name, '. View only: nothing can be changed.');
    const back = document.createElement('button');
    back.type = 'button';
    back.textContent = 'Back to organizations';
    back.style.cssText = 'flex:none;border:0;border-radius:6px;padding:5px 12px;background:#1f2937;color:#fff;font:inherit;cursor:pointer';
    back.addEventListener('click', () => window.location.assign(SUPER_ADMIN_PATH));
    bar.append(text, back);
    const style = document.createElement('style');
    style.textContent = `.navbar-safe-area{top:var(--${VIEWING_BAR_ID},0px)!important}`;
    document.head.append(style);
    document.body.prepend(bar);
    const measure = (): void =>
      document.documentElement.style.setProperty(`--${VIEWING_BAR_ID}`, `${bar.offsetHeight}px`);
    measure();
    window.addEventListener('resize', measure);
  };
  if (document.body) place();
  else document.addEventListener('DOMContentLoaded', place, { once: true });

  // Another tab opened a different organization, went back or signed out. The
  // database knows one opened organization per person, so this page is out of date.
  window.addEventListener('storage', (event) => {
    if (event.key === VIEWING_KEY || event.key === null) window.location.reload();
  });
}
