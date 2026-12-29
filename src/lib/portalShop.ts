/**
 * The login of the customer portal.
 *
 * A shop proves its phone number with a code and gets a pass (server function
 * portal-login). Every request of the portal client sends the pass along, and
 * the database shows only what belongs to the shop it was given for. The pass
 * is the only thing that counts: what else is kept here is for the screens.
 *
 * Every portal screen uses customerPortalSupabase. The client of the staff app
 * has no pass, and in a browser where staff are signed in it would answer with
 * the rights of that person.
 */
import { customerPortalSupabase } from '@/integrations/supabase/portal-client';

const STORAGE_KEY = 'customer_portal_user';

export interface CustomerPortalUser {
  id: string;
  name: string;
  phone: string;
  address?: string;
  beat_id?: string;
  territory_id?: string;
  distributor_id?: string;
  owner_id?: string;
  /** Opened by staff: they only look. */
  view_only?: boolean;
}

interface PortalSession { pass: string; shop: CustomerPortalUser }

let current: PortalSession | null = null;

/** The headers of the client's table and database function requests. */
const headers = (): Headers => (customerPortalSupabase as unknown as { rest: { headers: Headers } }).rest.headers;

function keepSession(session: PortalSession | null): void {
  current = session;
  if (session) headers().set('x-portal-pass', session.pass);
  else headers().delete('x-portal-pass');
}

/** The pass, for server functions, which take it in their request. */
export const portalPass = (): string => current?.pass ?? '';

export const isViewOnly = (): boolean => current?.shop.view_only === true;
export const VIEW_ONLY = 'You are only looking at this portal. Changes are switched off.';

/** Staff who look at a shop keep that in their own tab; a shop stays logged in on the device. */
const storeFor = (shop: CustomerPortalUser): Storage => (shop.view_only ? sessionStorage : localStorage);

export function savePortalSession(pass: string, shop: CustomerPortalUser): void {
  storeFor(shop).setItem(STORAGE_KEY, JSON.stringify({ pass, shop }));
  keepSession({ pass, shop });
}

/** What this tab or device is logged in to. A login from before the codes has no pass and is dropped. */
export function restorePortalSession(): CustomerPortalUser | null {
  for (const store of [sessionStorage, localStorage]) {
    const kept = store.getItem(STORAGE_KEY);
    if (!kept) continue;
    try {
      const session = JSON.parse(kept) as Partial<PortalSession>;
      if (session.pass && session.shop?.id) {
        keepSession(session as PortalSession);
        return session.shop;
      }
    } catch { /* dropped below */ }
    store.removeItem(STORAGE_KEY);
  }
  keepSession(null);
  return null;
}

/** Forgets the login on this device. Tells the server too, so that the pass is worth nothing any more. */
export function endPortalSession(): void {
  if (!current) return;
  // Asked with the headers of this moment, before they are taken off below.
  customerPortalSupabase.rpc('portal_log_out').then(({ error }) => {
    if (error) console.warn('The server could not be told about the log out:', error.message);
  });
  storeFor(current.shop).removeItem(STORAGE_KEY);
  keepSession(null);
}

/** The shop the pass is for, as the server knows it now; null when the pass no longer works. */
export async function askPortalShop(): Promise<CustomerPortalUser | null> {
  const { data, error } = await customerPortalSupabase.rpc('portal_my_shop');
  if (error) throw error;
  return data ?? null;
}

/** For staff who arrive with a pass of their own from the shop's page in the app. */
export async function openPortalAsStaff(pass: string): Promise<CustomerPortalUser | null> {
  keepSession({ pass, shop: { id: '', name: '', phone: '', view_only: true } });
  const shop = await askPortalShop().catch(() => null);
  if (!shop?.view_only) {
    keepSession(null);
    return null;
  }
  savePortalSession(pass, shop);
  return shop;
}

/** Asks for the shop's own price book, in the shape lib/orderCatalogue calls. */
export const portalCatalogueClient = { rpc: () => customerPortalSupabase.rpc('portal_my_catalogue') };
