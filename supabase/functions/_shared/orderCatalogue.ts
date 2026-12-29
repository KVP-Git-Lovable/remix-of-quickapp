// The customer's price book for orders taken outside the app (WhatsApp, voice).
// Same answer as src/lib/orderCatalogue.ts: `get_order_catalogue` decides which
// products can be ordered and at what price. With the rule off, `strict` is
// false and the product's own rate is used as before.

export interface CustomerBook {
  strict: boolean;
  id: string | null;
  name: string | null;
  version: number;
  rates: Map<string, number>;
  message: string | null;
}

const keyOf = (productId: string, variantId?: string | null) => `${productId}|${variantId ?? ""}`;

// deno-lint-ignore no-explicit-any
export async function loadCustomerBook(supabase: any, retailerId: string, userId?: string | null): Promise<CustomerBook> {
  const off: CustomerBook = { strict: false, id: null, name: null, version: 0, rates: new Map(), message: null };
  const { data, error } = await supabase.rpc("get_order_catalogue", {
    p_retailer_id: retailerId, p_user_id: userId ?? null, p_distributor_id: null,
  });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") return off; // database without the rule
    throw error; // never guess a price
  }
  if (!data?.strict) return off;
  return {
    strict: true,
    id: data.book?.id ?? null,
    name: data.book?.name ?? null,
    version: Number(data.book?.version ?? 0),
    // deno-lint-ignore no-explicit-any
    rates: new Map((data.items ?? []).map((i: any) => [keyOf(i.p, i.v), Number(i.r)])),
    message: data.message ?? null,
  };
}

/** The price to charge, or null when this customer's book does not sell it. */
export function bookRate(
  book: CustomerBook | undefined, productId: string, variantId: string | null | undefined, productRate: number,
): number | null {
  if (!book?.strict) return productRate;
  return book.rates.get(keyOf(productId, variantId)) ?? null;
}
