import type { SupabaseClient } from '@supabase/supabase-js';
import type { ResolvedPriceRow } from '@/hooks/useResolvedRetailerPrices';
import { fetchAllPaginated } from '@/utils/fetchAllPaginated';
import { portalUnit } from '@/lib/portalUnit';

export interface PortalShopRef { id: string; phone: string }

export const PRICES_FAILED = 'We could not load your prices. Check your connection and try again, or sign in again.';

/**
 * The shop's own prices, from its price list. Throws when they cannot be
 * loaded: a general price must never be shown as if it were the shop's own.
 */
export async function fetchPortalPrices(client: SupabaseClient): Promise<ResolvedPriceRow[]> {
  // The database knows from the pass which shop is asking.
  const data = await fetchAllPaginated<ResolvedPriceRow>((from, to) => client.rpc('portal_my_prices').range(from, to));
  return data.map((r) => ({
    product_id: r.product_id,
    variant_id: r.variant_id ?? null,
    min_quantity: Number(r.min_quantity) || 1,
    price: Number(r.price) || 0,
    currency: r.currency || 'INR',
    price_book_id: r.price_book_id ?? null,
    price_book_name: r.price_book_name ?? null,
    matched_on: r.matched_on ?? null,
    score: r.score ?? null,
  }));
}

interface PricedProduct {
  id: string;
  rate?: number | null;
  unit?: string | null;
  product_variants?: { id: string; price?: number | null }[] | null;
}

/**
 * Products for the voice and chat order cards, with the shop's price for one
 * unit. `rows` is null when the prices could not be loaded: then no price is
 * shown there (the cart shows the message and stops the order).
 */
export function withPortalPrices<T extends PricedProduct>(products: T[], rows: ResolvedPriceRow[] | null): T[] {
  const own = new Map<string, number>();
  for (const r of rows ?? []) {
    if (r.min_quantity <= 1) own.set(`${r.product_id}|${r.variant_id ?? ''}`, r.price);
  }
  return products.map((p) => ({
    ...p,
    unit: portalUnit(p.unit),
    rate: rows ? own.get(`${p.id}|`) ?? p.rate ?? 0 : 0,
    ...(p.product_variants ? {
      product_variants: p.product_variants.map((v) => ({
        ...v, price: rows ? own.get(`${p.id}|${v.id}`) ?? v.price ?? null : 0,
      })),
    } : {}),
  }));
}
