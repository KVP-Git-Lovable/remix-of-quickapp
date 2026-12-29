// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { expect, it } from 'vitest';
import { backTarget } from './backNavigation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('leaves the Tally Connector page, also when it was opened directly', async () => {
  let navigate!: NavigateFunction;
  let path = '';
  const Page = () => { navigate = useNavigate(); path = useLocation().pathname; return null; };
  const go = (to: string | -1) => act(async () => {
    if (to === -1) navigate(-1); else navigate(to);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  const back = () => go(backTarget(path, window.history.state, window.history.length));

  // Opened directly, with pages of something else before it in the browser.
  window.history.pushState(null, '', '/somewhere-else');
  window.history.pushState(null, '', '/admin/connectors');
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<BrowserRouter><Page /></BrowserRouter>); });
  expect(window.history.length).toBeGreaterThan(1);
  await back();
  expect(path).toBe('/admin-controls');

  // Opened from another page of the app.
  await go('/dashboard');
  await go('/admin/connectors');
  await back();
  expect(path).toBe('/dashboard');

  await act(async () => { root.unmount(); });
});

it('leaves every other page as it was', () => {
  expect(backTarget('/retailers', null, 3)).toBe(-1);
  expect(backTarget('/retailers', { idx: 0 }, 1)).toBe('/dashboard');
});
