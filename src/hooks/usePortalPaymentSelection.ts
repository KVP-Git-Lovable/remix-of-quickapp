import { useCallback, useEffect, useRef, useState } from 'react';
import {
  loadPortalPaymentSelection,
  normalizePortalPaymentSelection,
  savePortalPaymentSelection,
  type PortalPaymentSelection,
} from '@/lib/portalPaymentSelection';

const CHANGE_EVENT = 'customer-portal-payment-selection-changed';

/**
 * The choice is shared by the catalogue and the cart for one retailer. An
 * order card can use a retailer-and-order scope so its partial amount is
 * never mixed with another order's.
 */
export function usePortalPaymentSelection(scope: string) {
  const [selection, setSelection] = useState<PortalPaymentSelection>(() => loadPortalPaymentSelection(scope));
  const selectionRef = useRef(selection);

  useEffect(() => {
    const sync = () => {
      const next = loadPortalPaymentSelection(scope);
      selectionRef.current = next;
      setSelection(next);
    };
    sync();
    window.addEventListener(CHANGE_EVENT, sync);
    return () => window.removeEventListener(CHANGE_EVENT, sync);
  }, [scope]);

  const updateSelection = useCallback((patch: Partial<PortalPaymentSelection>) => {
    const next = normalizePortalPaymentSelection({ ...selectionRef.current, ...patch });
    selectionRef.current = next;
    savePortalPaymentSelection(scope, next);
    setSelection(next);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, [scope]);

  return { selection, updateSelection };
}
