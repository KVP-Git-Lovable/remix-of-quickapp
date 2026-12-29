import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  OPEN_CATALOGUE, applyCatalogue, getCachedCatalogue, lastKnownStrict, loadOrderCatalogue,
  type CatalogueFor, type OrderCatalogue,
} from '@/lib/orderCatalogue';

/**
 * The customer's price book for an order screen.
 *
 * `apply(products)` is safe to call at any time: until the book is known it
 * returns nothing when the rule was last seen on, rather than flashing the
 * product master's prices.
 */
export function useOrderCatalogue(who: CatalogueFor, options: { client?: any; enabled?: boolean } = {}) {
  const { client, enabled = true } = options;
  const { retailerId = null, userId = null, distributorId = null } = who;
  const [catalogue, setCatalogue] = useState<OrderCatalogue | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let answered = false;
    const target = { retailerId, userId, distributorId };
    setCatalogue(null);
    if (lastKnownStrict()) {
      getCachedCatalogue(target).then((c) => { if (!cancelled && !answered && c) setCatalogue(c); });
    }
    const load = () => loadOrderCatalogue(target, client).then((c) => {
      answered = true;
      if (!cancelled) setCatalogue(c);
    });
    load();
    window.addEventListener('online', load);
    return () => { cancelled = true; window.removeEventListener('online', load); };
  }, [enabled, retailerId, userId, distributorId, client]);

  const waiting = enabled && catalogue === null && lastKnownStrict();
  const current = useMemo<OrderCatalogue>(
    () => catalogue ?? (waiting ? { strict: true, book: null, items: [] } : OPEN_CATALOGUE),
    [catalogue, waiting],
  );
  const apply = useCallback(<T extends { id: string }>(products: T[]): T[] => applyCatalogue(products, current), [current]);

  return {
    catalogue: current,
    strict: current.strict,
    loading: waiting,
    bookName: current.book?.name ?? null,
    /** Set only when nothing can be ordered; says what to do about it. */
    message: waiting ? null : current.message ?? null,
    apply,
  };
}
