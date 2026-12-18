import { useEffect, useState } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useWarehouses } from '@/hooks/useWarehouses';
import StockTransfersPanel from '@/components/distributor-portal/transfers/StockTransfersPanel';

/**
 * Inter-warehouse stock transfers.
 *
 * Stock Overview answers "what do I hold", Stock Movement answers "what moved
 * over a period", Inventory Ledger lists every entry. None of them is a place
 * to *carry out* a move, which is a document with its own lifecycle -- raised,
 * approved, dispatched, received -- and its own register. That is this page.
 */
export default function StockTransfers() {
  const distributorId = localStorage.getItem('distributor_id');
  const { warehouses } = useWarehouses(distributorId);
  const [products, setProducts] = useState<{ id: string; name: string }[]>([]);
  const [tick, setTick] = useState(0);

  // The register filter needs the products this distributor actually stocks,
  // not the whole catalogue.
  useEffect(() => {
    if (!distributorId) return;
    (async () => {
      const { data } = await supabase
        .from('distributor_inventory')
        .select('product_id, product_name')
        .eq('distributor_id', distributorId);
      const seen = new Map<string, string>();
      (data ?? []).forEach((r: any) => {
        if (r.product_id && !seen.has(r.product_id)) seen.set(r.product_id, r.product_name ?? 'Product');
      });
      setProducts([...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)));
    })();
  }, [distributorId, tick]);

  if (!distributorId) {
    return <div className="p-6 text-sm text-muted-foreground">No distributor selected.</div>;
  }

  return (
    <div className="space-y-4 pb-12">
      <div className="dms-page-header">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <ArrowLeftRight className="h-6 w-6 text-primary" /> Stock Transfers
        </h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Move stock between your warehouses on an indent, and see every movement that has been made.
        </p>
      </div>

      <StockTransfersPanel
        distributorId={distributorId}
        warehouses={warehouses.map((w) => ({ id: w.id, name: w.name, code: (w as any).code }))}
        products={products}
        onStockChanged={() => setTick((t) => t + 1)}
      />
    </div>
  );
}
