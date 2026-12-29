// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  files: [] as { name: string; metadata: { size: number } | null }[],
  listError: null as unknown,
  linkError: null as unknown,
  phoneApp: false,
  buckets: [] as string[],
  listed: [] as unknown[][],
  links: [] as unknown[][],
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('sonner', () => ({ toast: fake.toast }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => fake.phoneApp } }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    storage: {
      from: (bucket: string) => {
        fake.buckets.push(bucket);
        return {
          list: async (...args: unknown[]) => {
            fake.listed.push(args);
            return fake.listError ? { data: null, error: fake.listError } : { data: fake.files, error: null };
          },
          createSignedUrl: async (...args: unknown[]) => {
            fake.links.push(args);
            return fake.linkError
              ? { data: null, error: fake.linkError }
              : { data: { signedUrl: `https://files.example/sign/${String(args[0])}?token=t&download=${String(args[0])}` }, error: null };
          },
        };
      },
    },
  },
}));

import { TallyConnectorDownload } from './TallyConnectorDownload';

const installers = [
  { name: 'QuickApp-Tally-Connector-Setup-0.6.2.exe', metadata: { size: 121582849 } },
  { name: 'QuickApp-Tally-Connector-Setup-0.7.0.exe', metadata: { size: 121587018 } },
  { name: 'QuickApp-Tally-Connector-Setup-0.7.0.exe.blockmap', metadata: { size: 127543 } },
];

let root: Root;
let clicked: { href: string; download: string }[];
const settle = () => act(async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const show = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root.render(<QueryClientProvider client={client}><TallyConnectorDownload /></QueryClientProvider>));
  await settle();
};
const text = () => document.body.textContent ?? '';
const button = () => [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Download connector'));

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  Object.assign(fake, { files: installers, listError: null, linkError: null, phoneApp: false, buckets: [], listed: [], links: [] });
  fake.toast.success.mockClear();
  fake.toast.error.mockClear();
  clicked = [];
  // The browser would start saving the file here; the test only notes which link it was given.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ href: this.href, download: this.download });
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.restoreAllMocks(); });

it('offers the newest installer in the bucket with its version and size', async () => {
  await show();
  expect(fake.buckets).toContain('tally-connector');
  expect(text()).toContain('QuickApp Tally Connector for Windows');
  expect(text()).toContain('Version 0.7.0 · 116 MB');
  expect(button()).toBeTruthy();
});

it('gives the browser a link for that file, made at the click, and leaves nothing behind on the page', async () => {
  await show();
  expect(fake.links).toEqual([]);
  act(() => button()!.click());
  await settle();
  expect(fake.links).toEqual([['QuickApp-Tally-Connector-Setup-0.7.0.exe', 3600, { download: 'QuickApp-Tally-Connector-Setup-0.7.0.exe' }]]);
  expect(clicked).toEqual([{
    href: 'https://files.example/sign/QuickApp-Tally-Connector-Setup-0.7.0.exe?token=t&download=QuickApp-Tally-Connector-Setup-0.7.0.exe',
    download: 'QuickApp-Tally-Connector-Setup-0.7.0.exe',
  }]);
  expect(document.querySelector('a')).toBeNull();
  expect(fake.toast.success).toHaveBeenCalledTimes(1);
  expect(fake.toast.error).not.toHaveBeenCalled();
  expect(button()!.disabled).toBe(false);
});

it('says so when the link cannot be made, and starts no download', async () => {
  fake.linkError = { message: 'Object not found' };
  await show();
  act(() => button()!.click());
  await settle();
  expect(clicked).toEqual([]);
  expect(fake.toast.error).toHaveBeenCalledWith('The download could not be started. Please try again.');
  expect(fake.toast.success).not.toHaveBeenCalled();
  expect(button()!.disabled).toBe(false);
});

it('shows no button to someone the storage gives no installer', async () => {
  fake.files = [];
  await show();
  expect(text()).toContain('No installer is available to you here. It is offered to system administrators once one has been uploaded.');
  expect(button()).toBeUndefined();
});

it('says that the look-up failed instead of claiming there is no installer', async () => {
  fake.listError = { message: 'network' };
  await show();
  expect(text()).toContain('The installer could not be looked up.');
  expect(text()).not.toContain('No installer is available');
  expect(button()).toBeUndefined();
});

it('only says where to get the connector inside the phone app, and asks the storage nothing', async () => {
  fake.phoneApp = true;
  await show();
  expect(text()).toContain('Open QuickApp in a browser on the Windows computer');
  expect(button()).toBeUndefined();
  expect(fake.listed).toEqual([]);
});
