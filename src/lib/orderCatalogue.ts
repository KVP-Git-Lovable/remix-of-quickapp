import { supabase as defaultClient } from '@/integrations/supabase/client';
import { offlineStorage, STORES } from '@/lib/offlineStorage';
import type { ResolvedPriceRow } from '@/lib/priceBookCache';

/**
 * What a customer may order, and at what price.
 *
 * The product master says which products exist. The customer's price book says
 * which of them can be sold and for how much. Every order screen asks
 * `get_order_catalogue` and passes its products through `applyCatalogue`, so no
 * screen decides for itself, and the server checks the saved lines again.
 *
 * While the "order only from price books" switch is off the answer is
 * `{ strict: false }` and products pass through untouched.
 */
export interface CatalogueItem { p: string; v: string | null; r: number }
/** A quantity slab (`q`) or a pack price (`u`, holding `c` base units). */
export interface CatalogueExtra {
  p: string; v: string | null; q: number; r: number;
  u: string | null; uc: string | null; c: number | null;
}
export interface OrderCatalogue {
  strict: boolean;
  book?: { id: string; name: string; version: number; matched_on: string; currency: string } | null;
  items?: CatalogueItem[];
  extra?: CatalogueExtra[];
  /** Why nothing can be ordered, in words for the person ordering. */
  message?: string | null;
}

export interface CatalogueFor {
  retailerId?: string | null;
  userId?: string | null;
  distributorId?: string | null;
}

export const OPEN_CATALOGUE: OrderCatalogue = { strict: false };
const LAST_MODE_KEY = 'price_book_only_mode';

const cacheKey = (w: CatalogueFor) =>
  `catalogue:${w.distributorId ? `d:${w.distributorId}` : w.retailerId ?? 'walk-in'}`;

/** The rule as it stood the last time the server answered. */
export const lastKnownStrict = (): boolean => {
  try { return localStorage.getItem(LAST_MODE_KEY) === '1'; } catch { return false; }
};

export async function getCachedCatalogue(who: CatalogueFor): Promise<OrderCatalogue | null> {
  try {
    const hit = await offlineStorage.getById<{ catalogue: OrderCatalogue }>(
      STORES.PRICE_BOOK_PRICES, cacheKey(who));
    return hit?.catalogue ?? null;
  } catch {
    return null;
  }
}

export async function fetchOrderCatalogue(
  who: CatalogueFor, client: any = defaultClient,
): Promise<OrderCatalogue> {
  const { data, error } = await client.rpc('get_order_catalogue', {
    p_retailer_id: who.retailerId ?? null,
    p_user_id: who.userId ?? null,
    p_distributor_id: who.distributorId ?? null,
  });
  if (error) {
    // This database does not have the rule yet.
    if (error.code === 'PGRST202' || error.code === '42883') return OPEN_CATALOGUE;
    throw error;
  }
  const catalogue = (data ?? OPEN_CATALOGUE) as OrderCatalogue;
  try { localStorage.setItem(LAST_MODE_KEY, catalogue.strict ? '1' : '0'); } catch { /* private mode */ }
  if (catalogue.strict) {
    const id = cacheKey(who);
    offlineStorage.save(STORES.PRICE_BOOK_PRICES, { id, retailer_id: id, catalogue })
      .catch((e) => console.warn('[orderCatalogue] cache failed', e));
  }
  return catalogue;
}

/** Server first; offline, the copy from last time. Never falls back to the product master. */
export async function loadOrderCatalogue(who: CatalogueFor, client?: any): Promise<OrderCatalogue> {
  try {
    return await fetchOrderCatalogue(who, client);
  } catch (e) {
    console.warn('[orderCatalogue] could not reach the server', e);
    if (!lastKnownStrict()) return OPEN_CATALOGUE;
    return (await getCachedCatalogue(who)) ?? {
      strict: true, book: null, items: [], extra: [],
      message: "This customer's price book is not on this device yet. Connect to the internet and open the order again.",
    };
  }
}

const keyOf = (p: string, v?: string | null) => `${p}|${v ?? ''}`;

export const catalogueRates = (c: OrderCatalogue): Map<string, number> =>
  new Map((c.items ?? []).map((i) => [keyOf(i.p, i.v), Number(i.r)]));

export const inCatalogue = (c: OrderCatalogue, productId: string, variantId?: string | null): boolean =>
  !c.strict || (c.items ?? []).some((i) => i.p === productId && (i.v ?? null) === (variantId ?? null));

/**
 * Keeps only what the book sells and puts the book's price where the product
 * master's was, so anything downstream that reads `rate` or `price` is right.
 * A product sold only through its variants stays, marked `variants_only`.
 */
export function applyCatalogue<T extends { id: string }>(products: T[], c: OrderCatalogue): T[] {
  if (!c.strict) return products;
  const rates = catalogueRates(c);
  const out: T[] = [];
  for (const p of products as any[]) {
    const field = Array.isArray(p.variants) ? 'variants' : Array.isArray(p.product_variants) ? 'product_variants' : null;
    const variants = field
      ? p[field].filter((v: any) => rates.has(keyOf(p.id, v.id))).map((v: any) => ({
          ...v, price: rates.get(keyOf(p.id, v.id)), discount_percentage: 0, discount_amount: 0,
        }))
      : [];
    const base = rates.get(keyOf(p.id));
    if (base == null && variants.length === 0) continue;
    out.push({
      ...p,
      rate: base ?? 0,
      ...(base == null ? { variants_only: true } : {}),
      ...(field ? { [field]: variants } : {}),
    });
  }
  return out;
}

/** The same book as price rows, for the quantity-slab and pack lookup. */
export function catalogueToPriceRows(c: OrderCatalogue): ResolvedPriceRow[] {
  if (!c.strict || !c.book) return [];
  const b = c.book;
  const row = (p: string, v: string | null, q: number, price: number, x?: CatalogueExtra): ResolvedPriceRow => ({
    product_id: p, variant_id: v ?? null, min_quantity: q, price,
    uom_id: x?.u ?? null, uom_code: x?.uc ?? null, conversion_to_base: x?.c ?? null,
    currency: b.currency, price_book_id: b.id, price_book_name: b.name, matched_on: b.matched_on, score: 0,
  });
  return [
    ...(c.items ?? []).map((i) => row(i.p, i.v, 1, Number(i.r))),
    ...(c.extra ?? []).map((x) => row(x.p, x.v, Number(x.q) || 1, Number(x.r), x)),
  ];
}
