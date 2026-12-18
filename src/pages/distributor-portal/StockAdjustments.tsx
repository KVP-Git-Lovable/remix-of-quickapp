import { SlidersHorizontal } from 'lucide-react';
import { useWarehouses } from '@/hooks/useWarehouses';
import StockAdjustmentsPanel from '@/components/distributor-portal/adjustments/StockAdjustmentsPanel';

/**
 * Stock adjustments.
 *
 * Replaces the earlier single-screen version, which wrote its changes
 * straight to stock with no document, no reason master, no approval and no
 * way to undo a mistake -- and whose history list could never populate,
 * because it filtered on a transaction_type value ('adjustment') that no row
 * in the ledger has ever carried.
 *
 * An adjustment is now a document with a lifecycle: drafted, submitted,
 * approved, posted. Stock moves only at posting, and a posted document is
 * corrected by a reversal rather than being edited away.
 */
export default function StockAdjustments() {
  const distributorId = localStorage.getItem('distributor_id');
  const { warehouses } = useWarehouses(distributorId);

  if (!distributorId) {
    return <div className="p-6 text-sm text-muted-foreground">No distributor selected.</div>;
  }

  return (
    <div className="space-y-4 pb-12">
      <div className="dms-page-header">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <SlidersHorizontal className="h-6 w-6 text-primary" /> Stock Adjustments
        </h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Put the system right when the shelf and the screen disagree, with a reason,
          evidence and an approval behind every correction.
        </p>
      </div>

      <StockAdjustmentsPanel
        distributorId={distributorId}
        warehouses={warehouses.map(w => ({ id: w.id, name: w.name, code: (w as any).code }))}
      />
    </div>
  );
}
