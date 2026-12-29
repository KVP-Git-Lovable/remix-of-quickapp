import { useCallback, useEffect, useRef, useState } from 'react';
import {
  loadPortalPaymentSelection,
  normalizePortalPaymentSelection,
  savePortalPaymentSelection,
  type PortalPaymentSelection,
} from '@/lib/portalPaymentSelection';

const CHANGE_EVENT = 'customer-portal-payment-selection-changed';

/**
 * The mode and method are shared by the catalogue and the cart for one
 * retailer, and remembered on the device. The partial amount is not: it lives
 * only in the screen that shows the field, starts empty, and is emptied again
 * when the scope (another retailer, another order) changes. An order card
 * uses a retailer-and-order scope.
 */
export function usePortalPaymentSelection(scope: string) {
  const [selection, setSelection] = useState<PortalPaymentSelection>(() => loadPortalPaymentSelection(scope));
  const selectionRef = useRef(selection);
  const scopeRef = useRef(scope);

  useEffect(() => {
    const sync = () => {
      const stored = loadPortalPaymentSelection(scope);
      // The amount typed on this screen stays while the mode is still Partial
      // Payment; it never comes from the device or from another scope.
      const amount = scopeRef.current === scope && stored.mode === 'partial' ? selectionRef.current.partialAmount : '';
      scopeRef.current = scope;
      const next = { ...stored, partialAmount: amount };
      selectionRef.current = next;
      setSelection(next);
    };
    sync();
    window.addEventListener(CHANGE_EVENT, sync);
    return () => window.removeEventListener(CHANGE_EVENT, sync);
  }, [scope]);

  const updateSelection = useCallback((patch: Partial<PortalPaymentSelection>) => {
    const current = selectionRef.current;
    const next = normalizePortalPaymentSelection({
      ...current, ...patch,
      // Choosing Partial Payment always starts with an empty amount.
      ...(patch.mode && patch.mode !== current.mode && patch.partialAmount === undefined ? { partialAmount: '' } : {}),
    });
    selectionRef.current = next;
    setSelection(next);
    if (next.mode !== current.mode || next.method !== current.method) {
      savePortalPaymentSelection(scope, next);
      window.dispatchEvent(new Event(CHANGE_EVENT));
    }
  }, [scope]);

  /** Empties the amount, as after a confirmed payment. */
  const clearPartialAmount = useCallback(() => updateSelection({ partialAmount: '' }), [updateSelection]);

  return { selection, updateSelection, clearPartialAmount };
}
