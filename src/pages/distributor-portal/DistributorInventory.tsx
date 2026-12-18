import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import {
  prefetchAllProductUnits,
  getCachedProductUnits,
  defaultSalesUnitIn,
  fromBaseIn,
  type ProductUnit,
} from '@/lib/uomEngine';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Warehouse, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { useWarehouses } from '@/hooks/useWarehouses';
import InventorySummaryCards from '@/components/distributor-portal/inventory/InventorySummaryCards';
import StockOverviewTable from '@/components/distributor-portal/inventory/StockOverviewTable';
import StockByUnitPanel from '@/components/distributor-portal/inventory/StockByUnitPanel';
import StockActionsPanel from '@/components/distributor-portal/inventory/StockActionsPanel';
import RecentTransactionsPanel from '@/components/distributor-portal/inventory/RecentTransactionsPanel';
import TransactionsLedgerPanel from '@/components/distributor-portal/inventory/TransactionsLedgerPanel';
import OpeningStockDialog from '@/components/distributor-portal/inventory/OpeningStockDialog';
import WarehouseManagement from '@/components/distributor-portal/inventory/WarehouseManagement';
import { normaliseUnit } from '@/lib/inventory/ledgerTypes';
import { NEAR_EXPIRY_DAYS } from '@/components/distributor-portal/inventory/expiry';

/** A batch still sellable but inside the near-expiry window. Carries the
 *  warehouse so the card can honour the same filters as the table. */
interface NearExpiryBatch {
  product_id: string;
  warehouse_id: string | null;
  available_qty: number | null;
  expiry_date: string | null;
}

interface InventoryRow {
  id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  available_quantity: number;
  reserved_quantity: number;
  damaged_quantity: number;
  expired_quantity: number;
  /** Issued to a van and not yet sold, returned or written off. Still owned,
   *  but not sellable from the warehouse, so it is kept out of available. */
  on_van_quantity: number;
  updated_at: string;
  warehouse_id: string | null;
}

/** Unit codes as a person writes them, matching the stock table below. */
/* One spelling per unit, shared with the ledger screens. The local
   version knew only KG and GRAM, so PIECE came through raw and sat next
   to a lowercase "kg" as "20 PIECE". */
const UNIT_LABEL = (code: string) => normaliseUnit(code) || code;

const DistributorInventory = () => {
  const navigate = useNavigate();
  const [inventory, setInventory] = useState<InventoryRow[]>([]);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [txnError, setTxnError] = useState<string | null>(null);
  const [allProducts, setAllProducts] = useState<{ id: string; name: string; unit?: string }[]>([]);
  /** Base products AND their variants, for the opening-stock picker.
   *  Kept separate from allProducts because that list is keyed by product id
   *  for the unit map and the transaction name lookup, and a variant carries
   *  its PARENT's product id -- putting both in one list would collide. */
  const [pickerProducts, setPickerProducts] = useState<
    { id: string; name: string; unit?: string; variantId?: string | null; variantName?: string | null }[]
  >([]);
  /** Configured units per product, for the summary cards. */
  const [productUoms, setProductUoms] = useState<Record<string, ProductUnit[]>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [productFilter, setProductFilter] = useState('all');
  const [openingStockOpen, setOpeningStockOpen] = useState(false);
  /** Batches carrying no expiry date. They cannot be ordered by FEFO and will
   *  never raise an expiry warning, so they are counted where someone will see
   *  them rather than discovered when the stock is already old. */
  const [undatedBatches, setUndatedBatches] = useState(0);
  const [nearExpiryBatches, setNearExpiryBatches] = useState<NearExpiryBatch[]>([]);
  /** Set when Add Batch is pressed on a product row, so the dialog opens on
   *  that product rather than on a list of everything. */
  const [addBatchProductId, setAddBatchProductId] = useState<string | null>(null);
  const [warehouseFilter, setWarehouseFilter] = useState('all');

  const distributorId = localStorage.getItem('distributor_id');
  const { warehouses, defaultWarehouse, loading: whLoading, reload: reloadWarehouses, createWarehouse, updateWarehouse, deleteWarehouse } = useWarehouses(distributorId);
  const distributorUser = (() => {
    try { return JSON.parse(localStorage.getItem('distributor_user') || '{}'); } catch { return {}; }
  })();
  const entityType = distributorUser?.distributor_type || 'Distributor';
  const entityName = distributorUser?.distributors?.name || distributorUser?.distributor_name || 'Inventory';

  const hasWarehouses = warehouses.length > 0;

  const loadData = useCallback(async () => {
    if (!distributorId) return;
    setLoadError(null);
    try {
      // Verify auth session is still valid
      const { data: { session } } = await supabase.auth.getSession();
      const isImpersonated = distributorUser?.is_impersonated;
      
      if (!session && !isImpersonated) {
        setLoadError('Session expired. Please log in again.');
        setLoading(false);
        return;
      }

      const invResult = await supabase
        .from('distributor_inventory')
        .select('id, product_id, product_name, quantity, reserved_quantity, damaged_quantity, expired_quantity, on_van_quantity, updated_at, warehouse_id, expiry_date')
        .eq('distributor_id', distributorId)
        .not('product_id', 'is', null)
        .order('product_name');

      if (invResult.error) throw invResult.error;
      // quantity and on_van_quantity are disjoint: dms_settle_van_day moves
      // stock OUT of quantity when it is issued to a van, so available needs
      // no further adjustment for it.
      /* A batch past its expiry date is not "Ready to sell".
         available_quantity only ever subtracted expired_quantity, a column set
         on 3 of 121 rows, so 99 expired batches -- about 2,126 kg -- sat in
         Available while the row beside them read "expired 11 days ago" and the
         Expired card read 0. The date is what decides it. */
      const todayStr = new Date().toISOString().slice(0, 10);
      const rows = (invResult.data || []).map(row => {
        const qty = (row as any).quantity || 0;
        const reserved = (row as any).reserved_quantity || 0;
        const damaged = (row as any).damaged_quantity || 0;
        const flagged = (row as any).expired_quantity || 0;
        const pastExpiry = !!(row as any).expiry_date && (row as any).expiry_date < todayStr;
        const sellable = Math.max(0, qty - reserved - damaged - flagged);
        return {
          ...row,
          on_van_quantity: (row as any).on_van_quantity || 0,
          // quantity and on_van_quantity are disjoint: dms_settle_van_day moves
          // stock OUT of quantity when it is issued to a van, so available
          // needs no further adjustment for it.
          available_quantity: pastExpiry ? 0 : sellable,
          // What the "Expired" column claims to show: stock past its date,
          // plus anything already flagged expired by hand.
          expired_quantity: flagged + (pastExpiry ? sellable : 0),
          past_expiry: pastExpiry,
        };
      });
      setInventory(rows as InventoryRow[]);

      const { count: undated } = await supabase
        .from('inventory_batches')
        .select('id', { count: 'exact', head: true })
        .eq('distributor_id', distributorId)
        .is('expiry_date', null);
      setUndatedBatches(undated || 0);

      /* Near-expiry is a per-BATCH question, so it is read from batches rather
         than from distributor_inventory.expiry_date. That column holds one
         date per product/warehouse -- whatever the first entry happened to set
         -- while a product routinely holds several batches with different
         dates, and it is the nearest of those that is the problem. In staging
         the two disagree outright: 0 inventory rows fall inside the window
         against 1 batch row.

         Bounded server-side to the window itself, so this stays one small read
         however many batches accumulate. The lower bound is today, because
         stock that has already expired belongs to the Expired card; counting
         it here as well would overstate what is still worth shifting. */
      const today = new Date();
      const horizon = new Date(today);
      horizon.setDate(horizon.getDate() + NEAR_EXPIRY_DAYS);
      const iso = (d: Date) => d.toISOString().slice(0, 10);

      const { data: nearRows } = await supabase
        .from('inventory_batches')
        .select('product_id, warehouse_id, available_qty, expiry_date')
        .eq('distributor_id', distributorId)
        .gte('expiry_date', iso(today))
        .lte('expiry_date', iso(horizon));
      setNearExpiryBatches((nearRows || []) as NearExpiryBatch[]);

      // Load transactions separately. The column is balance_qty; the panels
      // render it as `quantity`, so map it here the way the ledger does.
      const txnResult = await supabase
        .from('distributor_inventory_transactions')
        .select('id, reference_type, transaction_type, balance_qty, unit, notes, created_at, product_name, product_id, batch_number')
        .eq('distributor_id', distributorId)
        .order('created_at', { ascending: false })
        .limit(10);
      // Deliberately not thrown: a failure here should not blank the whole
      // inventory screen. It is surfaced on the panel instead, because the
      // silent `data || []` this replaces showed an empty state for four
      // months while the query was in fact being rejected.
      if (txnResult.error) {
        console.error('Error loading recent transactions:', txnResult.error);
        setTxnError(txnResult.error.message || 'Could not load recent transactions');
        setTransactions([]);
      } else {
        setTxnError(null);
        setTransactions((txnResult.data || []).map(t => ({ ...t, quantity: (t as any).balance_qty })));
      }

      const [prodResult, variantResult] = await Promise.all([
        supabase
          .from('products')
          .select('id, name, unit')
          .eq('is_active', true)
          .order('name'),
        // Variants are stock in their own right -- a 500G pack is not the same
        // stock as the 250G pack. Without this the picker could only ever
        // offer base products, which is why variants never appeared.
        supabase
          .from('product_variants')
          .select('id, product_id, variant_name, base_unit')
          .eq('is_active', true)
          .order('variant_name'),
      ]);
      // Not thrown, for the same reason as the transactions query above: this
      // feeds the product filter and the opening-stock picker, and losing
      // those should not cost the whole screen. But an empty picker with no
      // explanation is indistinguishable from a distributor who stocks
      // nothing, so the failure is said out loud.
      if (prodResult.error) {
        console.error('Error loading products:', prodResult.error);
        toast.error('Could not load the product list. Filters and pickers may be incomplete.');
      }
      const loadedProducts = (prodResult.data || []).map(p => ({ id: p.id, name: p.name, unit: p.unit || undefined }));
      setAllProducts(loadedProducts);

      if (variantResult.error) {
        console.error('Error loading product variants:', variantResult.error);
        toast.error('Could not load product variants. The opening-stock list may be incomplete.');
      }
      // Each variant is listed directly beneath its parent, so the picker reads
      // as a hierarchy rather than a flat alphabetical mix.
      const variantsByProduct = new Map<string, { id: string; variant_name: string; base_unit: string | null }[]>();
      for (const v of variantResult.data || []) {
        const list = variantsByProduct.get(v.product_id) || [];
        list.push({ id: v.id, variant_name: v.variant_name, base_unit: v.base_unit });
        variantsByProduct.set(v.product_id, list);
      }
      const picker: typeof pickerProducts = [];
      for (const p of loadedProducts) {
        picker.push({ id: p.id, name: p.name, unit: p.unit, variantId: null, variantName: null });
        for (const v of variantsByProduct.get(p.id) || []) {
          picker.push({
            id: p.id,
            name: `${p.name} - ${v.variant_name}`,
            unit: v.base_unit || p.unit,
            variantId: v.id,
            variantName: v.variant_name,
          });
        }
      }
      setPickerProducts(picker);
    } catch (error: any) {
      console.error('Error loading inventory:', error);
      setLoadError(error?.message || 'Failed to load inventory');
      toast.error('Failed to load inventory');
    } finally {
      setLoading(false);
    }
  }, [distributorId]);

  useEffect(() => {
    if (!distributorId) {
      navigate('/distributor-portal/login');
      return;
    }
    loadData();
  }, [distributorId, navigate, loadData]);

  // Keyed on the ids themselves rather than the array, which is rebuilt on
  // every load; depending on the array would refetch the whole configuration
  // each time a quantity moved.
  const inventoryProductIdKey = [...new Set(inventory.map(i => i.product_id))].sort().join(',');

  useEffect(() => {
    if (!inventoryProductIdKey) return;
    let cancelled = false;
    void (async () => {
      // One shared in-memory cache for the app; this fills it and then takes a
      // snapshot for the products on screen.
      await prefetchAllProductUnits();
      if (cancelled) return;
      const map: Record<string, ProductUnit[]> = {};
      for (const id of inventoryProductIdKey.split(',')) {
        const units = getCachedProductUnits(id);
        if (units && units.length > 0) map[id] = units;
      }
      setProductUoms(map);
    })();
    return () => { cancelled = true; };
  }, [inventoryProductIdKey]);

  useEffect(() => {
    if (!distributorId) return;
    const invChannel = supabase
      .channel('inv-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'distributor_inventory', filter: `distributor_id=eq.${distributorId}` }, () => loadData())
      .subscribe();
    const txnChannel = supabase
      .channel('txn-changes')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'distributor_inventory_transactions', filter: `distributor_id=eq.${distributorId}` }, () => loadData())
      .subscribe();
    return () => { supabase.removeChannel(invChannel); supabase.removeChannel(txnChannel); };
  }, [distributorId, loadData]);

  let filteredInventory = inventory;
  if (warehouseFilter !== 'all') {
    filteredInventory = filteredInventory.filter(i => i.warehouse_id === warehouseFilter);
  }
  if (productFilter !== 'all') {
    filteredInventory = filteredInventory.filter(i => i.product_id === productFilter);
  }

  const productUnitMap = Object.fromEntries(allProducts.map(p => [p.id, p.unit || '']));
  const products = inventory.map(i => ({ id: i.product_id, name: i.product_name, unit: productUnitMap[i.product_id] }));
  const uniqueProducts = products.filter((p, idx, arr) => arr.findIndex(x => x.id === p.id) === idx);

  // The cards read the same configured units the table below them does.
  //
  // They used to convert with products.unit, the legacy text column, which for
  // these products reads 'piece' while the configured base is GRAM. There is no
  // gram-to-kilo rule for 'piece', so nothing converted and the raw base figure
  // came through: a card reading 1 directly above a column reading 0.001 kg,
  // both meaning one gram. The conversion was written correctly and fed the
  // wrong unit.
  const summaryDisplayData = (() => {
    /* Totalled per unit, never across them.
       Adding 80.72 kg to 20 pcs produced "100.72", a number with no unit and
       no meaning -- which is exactly what the Available card was showing. */
    const buckets = new Map<string, {
      available: number; reserved: number; damaged: number; expired: number;
      onVan: number; nearExpiry: number;
    }>();
    const bucket = (u: string) => {
      let b = buckets.get(u);
      if (!b) {
        b = { available: 0, reserved: 0, damaged: 0, expired: 0, onVan: 0, nearExpiry: 0 };
        buckets.set(u, b);
      }
      return b;
    };

    /* The same base->sales-unit conversion the cards use, pulled out so the
       near-expiry batches can be converted on exactly the same terms. A
       variant has no UOM mapping of its own and inherits its parent's, so this
       is keyed on product id for batches too. */
    const convertFor = (productId: string) => {
      const uoms = productUoms[productId];
      const target = defaultSalesUnitIn(uoms)?.code;
      const label = target ? UNIT_LABEL(target) : '';
      const conv = (q: number) => {
        if (!uoms || !target) return q || 0;
        const v = fromBaseIn(uoms, q || 0, target);
        return typeof v === 'number' && Number.isFinite(v) ? v : (q || 0);
      };
      return { conv, label };
    };
    const unitsSeen = new Set<string>();

    filteredInventory.forEach(i => {
      // Without a configured unit the base figure is the honest one; the card
      // then reports mixed units rather than a converted number, which is the
      // same thing the row does.
      const { conv, label } = convertFor(i.product_id);
      unitsSeen.add(label);
      const b = bucket(label || 'units');
      b.available += conv(i.available_quantity);
      b.reserved  += conv(i.reserved_quantity);
      b.damaged   += conv(i.damaged_quantity);
      b.expired   += conv(i.expired_quantity);
      b.onVan     += conv(i.on_van_quantity || 0);
    });

    /* Near-expiry is a slice of Available, not a sixth state, so it is summed
       separately and deliberately left out of the owned total -- adding it
       would count the same stock twice.

       Filtered on the same terms as the cards above: a warehouse or product
       filter that narrows the other five has to narrow this one too, or the
       card would report stock the user has just filtered away. */
    nearExpiryBatches.forEach(nb => {
      if (warehouseFilter !== 'all' && nb.warehouse_id !== warehouseFilter) return;
      if (productFilter !== 'all' && nb.product_id !== productFilter) return;
      const qty = nb.available_qty || 0;
      if (qty <= 0) return;
      const { conv, label } = convertFor(nb.product_id);
      unitsSeen.add(label);
      bucket(label || 'units').nearExpiry += conv(qty);
    });

    const byUnit = [...buckets.entries()]
      .map(([u, b]) => ({ unit: u, ...b }))
      .sort((a, b) => b.available - a.available);
    const available = byUnit.reduce((t, b) => t + b.available, 0);
    const reserved  = byUnit.reduce((t, b) => t + b.reserved, 0);
    const damaged   = byUnit.reduce((t, b) => t + b.damaged, 0);
    const expired   = byUnit.reduce((t, b) => t + b.expired, 0);
    const onVan     = byUnit.reduce((t, b) => t + b.onVan, 0);
    const nearExpiry = byUnit.reduce((t, b) => t + b.nearExpiry, 0);

    const unit = unitsSeen.size === 1 ? [...unitsSeen][0] : undefined;
    // byUnit is what the cards render; the flat totals remain for any caller
    // that still wants one number for a single-unit catalogue.
    return { available, reserved, damaged, expired, onVan, nearExpiry, unit, byUnit };
  })();

  if (loading || whLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center space-y-4">
        <div className="rounded-full bg-destructive/10 p-4">
          <AlertTriangle className="w-8 h-8 text-destructive" />
        </div>
        <h2 className="text-lg font-semibold text-foreground">Failed to Load Inventory</h2>
        <p className="text-sm text-muted-foreground max-w-md">{loadError}</p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => { setLoading(true); loadData(); }}>
            Retry
          </Button>
          <Button variant="default" onClick={() => navigate('/distributor-portal/login')}>
            Re-Login
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <div className="dms-page-header flex items-center justify-between">
        <h1 className="text-lg font-semibold">Inventory Management</h1>
        <div className="flex items-center gap-3">
          <span className="text-sm text-slate-300">Entity: <span className="text-white font-medium">{entityType}</span></span>
          {hasWarehouses && (
            <>
              <Select value={warehouseFilter} onValueChange={setWarehouseFilter}>
                <SelectTrigger className="w-[160px] h-8 text-xs bg-slate-700 border-slate-600 text-white">
                  <SelectValue placeholder="All Warehouses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Warehouses</SelectItem>
                  {warehouses.map(w => (
                    <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={productFilter} onValueChange={setProductFilter}>
                <SelectTrigger className="w-[150px] h-8 text-xs bg-slate-700 border-slate-600 text-white">
                  <SelectValue placeholder="All Products" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Products</SelectItem>
                  {uniqueProducts.map(p => (
                    <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                onClick={() => setOpeningStockOpen(true)}
                className="bg-teal-100 text-teal-800 hover:bg-teal-200 border border-teal-200 text-sm h-8"
              >
                <Plus className="w-4 h-4 mr-1" /> Add Opening Stock
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Subtitle */}
      <p className="text-sm font-medium text-foreground">
        {entityType}: <span className="font-semibold">{entityName}</span> <span className="text-muted-foreground">▾</span>
      </p>

      {/* Warehouse Management (always visible) */}
      <WarehouseManagement
        warehouses={warehouses}
        loading={whLoading}
        onCreateWarehouse={createWarehouse}
        onUpdateWarehouse={updateWarehouse}
        onDeleteWarehouse={deleteWarehouse}
        defaultOpen={!hasWarehouses}
      />

      {/* Blocking gate if no warehouses */}
      {!hasWarehouses ? (
        <div className="flex flex-col items-center justify-center py-16 text-center space-y-4">
          <div className="rounded-full bg-amber-100 p-4">
            <AlertTriangle className="w-8 h-8 text-amber-600" />
          </div>
          <h2 className="text-lg font-semibold text-foreground">No Warehouses Found</h2>
          <p className="text-sm text-muted-foreground max-w-md">
            Please create at least one warehouse before managing inventory.
            Use the "Add Warehouse" button above to get started.
          </p>
        </div>
      ) : (
        <>
          {/* Summary Pills */}
          <InventorySummaryCards
            data={{ ...summaryDisplayData, undatedBatches }}
            loading={loading}
          />

          {/* Stock read by unit family, brand and SKU. Kept separate from the
              pills above because those report one figure per state across the
              whole warehouse, which cannot be stated in a single unit once the
              distributor holds more than one kind of goods. */}
          <StockByUnitPanel
            distributorId={distributorId!}
            warehouseId={warehouseFilter === 'all' ? null : warehouseFilter}
          />

          {/* Stock Overview Table */}
          <StockOverviewTable
            inventory={filteredInventory as any}
            productFilter={productFilter}
            onProductFilterChange={setProductFilter}
            products={uniqueProducts}
            distributorId={distributorId!}
            onAddBatch={(productId) => {
              setAddBatchProductId(productId);
              setOpeningStockOpen(true);
            }}
          />

          {/* Stock Actions */}
          <StockActionsPanel
            distributorId={distributorId!}
            products={uniqueProducts}
            onActionComplete={loadData}
          />

          {/* Recent Transactions */}
          <RecentTransactionsPanel
            transactions={transactions.map(txn => ({
              ...txn,
              product_name: txn.product_name || (txn.product_id ? (allProducts.find(p => p.id === txn.product_id)?.name || inventory.find(i => i.product_id === txn.product_id)?.product_name) : null),
            }))}
            loading={loading}
            error={txnError}
          />

          {/* Full Transactions Ledger */}
          <TransactionsLedgerPanel
            distributorId={distributorId!}
            products={uniqueProducts}
            warehouses={warehouses.map(w => ({ id: w.id, name: w.name }))}
          />

          {/* Opening Stock Dialog */}
          <OpeningStockDialog
            open={openingStockOpen}
            initialProductId={addBatchProductId}
            onOpenChange={(v) => {
              setOpeningStockOpen(v);
              if (!v) setAddBatchProductId(null);
            }}
            distributorId={distributorId!}
            products={pickerProducts.length > 0 ? pickerProducts : (allProducts.length > 0 ? allProducts : uniqueProducts)}
            onSuccess={loadData}
          />
        </>
      )}
    </div>
  );
};

export default DistributorInventory;
