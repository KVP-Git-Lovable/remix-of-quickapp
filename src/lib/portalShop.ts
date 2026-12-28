/**
 * Tells the database which shop the customer portal is open for.
 *
 * The portal signs in by phone number only, so its requests reach the database
 * without a user. With every request the shop and its phone number are sent
 * along, and the database shows only rows of that shop's organization. A
 * database without organizations, and a request of a signed-in user, ignore
 * them.
 */
import { supabase } from '@/integrations/supabase/client';
import { customerPortalSupabase } from '@/integrations/supabase/portal-client';

export interface PortalShop { id: string; phone: string }

/** The headers of the client's table and database function requests. */
const headersOf = (client: unknown): Headers =>
  (client as { rest: { headers: Headers } }).rest.headers;

/** From now on both clients of the portal ask for this shop; null: for none. */
export function setPortalShop(shop: PortalShop | null): void {
  const phone = shop?.phone?.replace(/\D/g, '').slice(-10);
  for (const headers of [supabase, customerPortalSupabase].map(headersOf)) {
    if (shop?.id && phone) {
      headers.set('x-portal-shop', shop.id);
      headers.set('x-portal-phone', phone);
    } else {
      headers.delete('x-portal-shop');
      headers.delete('x-portal-phone');
    }
  }
}
