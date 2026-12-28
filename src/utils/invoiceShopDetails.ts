/** What the customer portal knows about its logged-in shop (`CustomerPortalUser`). */
export interface PortalShop {
  id: string;
  name: string;
  phone?: string;
  address?: string;
}

/**
 * The "bill to" details of an invoice.
 *
 * Staff read them from the shop's record. The customer portal has no staff
 * login, so the database refuses it that record; there the details the shop
 * got when it logged in are used, and only on that shop's own invoices.
 * The portal login does not return a GST number, so none is filled in.
 */
export function invoiceShopDetails<T extends object>(
  shopRecord: T | null | undefined,
  billedShopId: string | null | undefined,
  portalShop?: PortalShop,
): T | Partial<Omit<PortalShop, "id">> {
  if (shopRecord) return shopRecord;
  if (!portalShop || portalShop.id !== billedShopId) return {};
  const { name, phone, address } = portalShop;
  return { name, phone, address };
}
