import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase as defaultClient } from '@/integrations/supabase/client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchPortalPrices, type PortalShopRef } from '@/lib/portalPrices';

export interface ResolvedPriceRow {
  product_id: string;
  variant_id: string | null;
  min_quantity: number;
  price: number;
  currency: string;
  price_book_id: string | null;
  price_book_name: string | null;
  matched_on: string | null;
  score: number | null;
}

/**
 * Pick the winning price row for a line.
 * - candidates: same product AND (same variant OR product-level row) AND min_quantity <= qty
 * - prefer variant-specific over product-level, then the HIGHEST min_quantity
 */
export function pickResolvedPrice(
  rows: ResolvedPriceRow[] | undefined,
  productId: string | null | undefined,
  variantId: string | null | undefined,
  quantity: number,
): ResolvedPriceRow | null {
  if (!rows?.length || !productId) return null;
  const qty = Number(quantity) > 0 ? Number(quantity) : 1;

  let best: ResolvedPriceRow | null = null;
  for (const r of rows) {
    if (r.product_id !== productId) continue;
    const variantMatch = variantId ? r.variant_id === variantId : false;
    if (!variantMatch && r.variant_id !== null) continue;
    if (Number(r.min_quantity ?? 1) > qty) continue;

    if (!best) { best = r; continue; }
    const bestVariantMatch = best.variant_id !== null;
    if (variantMatch !== bestVariantMatch) {
      if (variantMatch) best = r;
      continue;
    }
    if (Number(r.min_quantity ?? 1) > Number(best.min_quantity ?? 1)) best = r;
  }
  return best;
}

/** The shop's own prices in the customer portal. */
export const useResolvedRetailerPrices = (
  shop: PortalShopRef | null | undefined,
  client?: SupabaseClient<any>,
) => {
  const sb = (client ?? defaultClient) as SupabaseClient<any>;

  const query = useQuery({
    queryKey: ['resolved-retailer-prices', shop?.id, shop?.phone],
    queryFn: () => fetchPortalPrices(shop!, sb),
    enabled: !!shop?.id,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const rows = query.data;

  const resolve = useCallback(
    (productId: string | null | undefined, variantId: string | null | undefined, quantity: number) =>
      pickResolvedPrice(rows, productId, variantId, quantity),
    [rows],
  );

  const priceBookName = useMemo(() => rows?.[0]?.price_book_name ?? null, [rows]);
  const currency = useMemo(() => rows?.[0]?.currency ?? null, [rows]);

  /** False until the prices are known; `failed` when they could not be loaded. */
  const ready = rows !== undefined;
  const failed = query.isError && !ready;

  return { ...query, rows: rows ?? [], resolve, priceBookName, currency, ready, failed };
};
