/**
 * Settings for a service role client that works for one shop of the customer
 * portal. Database functions (rpc) then use only rows of that shop's
 * organization. Direct table queries of the service role are not limited by
 * it: filter those by the shop, or with onlyOrganization. A database without
 * organizations ignores the header.
 *
 * It says which organization, not who is asking: check the shop's phone number
 * as before.
 */
export const forPortalShop = (retailerId: string) => ({ global: { headers: { "x-portal-shop": retailerId } } });
