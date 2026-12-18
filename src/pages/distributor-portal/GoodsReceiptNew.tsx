import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import {
  prefetchAllProductUnits,
  getCachedProductUnits,
  type ProductUnit,
} from '@/lib/uomEngine';
import { resolveEntryUnit, firstUnresolvable } from '@/lib/entryUnits';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { 
  ArrowLeft, Package, CheckCircle2, AlertTriangle, Truck,
  FileCheck, ClipboardCheck, RotateCcw
} from 'lucide-react';
import { toast } from 'sonner';
import { format } from 'date-fns';

interface GRNItem {
  id: string;
  order_item_id: string;
  product_id: string;
  product_name: string;
  variant_id?: string;
  variant_name?: string;
  ordered_quantity: number;
  received_quantity: number;
  returned_quantity: number;
  return_reason: string;
  damaged_quantity: number;
  batch_number: string;
  expiry_date: string;
  unit: string;
  unit_price: number;
}

const RETURN_REASONS = [
  'damaged', 'expired', 'wrong_product', 'excess', 'quality_issue', 'short_supply', 'other'
];

const GoodsReceiptNew = () => {
  const navigate = useNavigate();
  const { orderId } = useParams();
  const [order, setOrder] = useState<any>(null);
  const [items, setItems] = useState<GRNItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notes, setNotes] = useState('');
  const distributorId = localStorage.getItem('distributor_id');

  useEffect(() => {
    if (!distributorId) { navigate('/distributor-portal/login'); return; }
    if (orderId) loadOrderDetails();
  }, [orderId, distributorId]);

  const loadOrderDetails = async () => {
    try {
      const [{ data: orderData, error: orderError }, { data: itemsData, error: itemsError }] = await Promise.all([
        supabase.from('primary_orders').select('*').eq('id', orderId).single(),
        supabase.from('primary_order_items').select('*').eq('order_id', orderId),
      ]);
      if (orderError) throw orderError;
      if (itemsError) throw itemsError;

      setOrder(orderData);
      setItems(itemsData?.map(item => ({
        id: crypto.randomUUID(),
        order_item_id: item.id,
        product_id: item.product_id,
        product_name: item.product_name,
        variant_id: item.variant_id || undefined,
        variant_name: item.variant_name || undefined,
        ordered_quantity: item.quantity,
        received_quantity: item.quantity,
        returned_quantity: 0,
        return_reason: '',
        damaged_quantity: 0,
        batch_number: item.batch_number || '',
        expiry_date: item.expiry_date || '',
        unit: item.unit,
        unit_price: item.unit_price,
      })) || []);
    } catch (error) {
      console.error('Error loading order:', error);
      toast.error('Failed to load order details');
      navigate('/distributor-portal/goods-receipt');
    } finally {
      setLoading(false);
    }
  };

  const updateItem = (itemId: string, field: string, value: any) => {
    setItems(prev => prev.map(item => {
      if (item.id !== itemId) return item;
      const updated = { ...item, [field]: value };
      // Received capped at ordered; returned capped at received (returned is a subset of what was received)
      if (field === 'received_quantity') {
        updated.received_quantity = Math.max(0, Math.min(updated.ordered_quantity, Number(value) || 0));
        // Keep returned <= received
        if (updated.returned_quantity > updated.received_quantity) {
          updated.returned_quantity = updated.received_quantity;
        }
      }
      if (field === 'returned_quantity') {
        updated.returned_quantity = Math.max(0, Math.min(updated.received_quantity, Number(value) || 0));
      }
      return updated;
    }));
  };

  /** Each received product's configured units. */
  const [productUnits, setProductUnits] = useState<Record<string, ProductUnit[]>>({});

  useEffect(() => {
    if (items.length === 0) return;
    let cancelled = false;
    void (async () => {
      await prefetchAllProductUnits();
      if (cancelled) return;
      const map: Record<string, ProductUnit[]> = {};
      for (const it of items) {
        const units = getCachedProductUnits(it.product_id);
        if (units && units.length > 0) map[it.product_id] = units;
      }
      setProductUnits(map);
    })();
    return () => { cancelled = true; };
  }, [items]);

  const handleConfirmGRN = async () => {
    if (!order || !distributorId) return;

    // Checked before anything is written: this function inserts the GRN, its
    // items and the order-item updates before it ever reaches the stock
    // posting, so refusing partway would leave a receipt recorded against
    // stock that never moved.
    const receiving = items
      .filter(i => i.received_quantity > 0)
      .map(i => ({
        product_id: i.product_id,
        product_name: i.product_name,
        entryUnit: i.unit,
      }));

    const blocked = firstUnresolvable(receiving, productUnits);
    if (blocked) {
      toast.error(
        `${blocked.message} The receipt was not saved.`,
        { duration: 10000 },
      );
      return;
    }

    setSaving(true);

    try {
      // Generate GRN number
      const { data: grnNumData } = await supabase.rpc('generate_grn_number');
      const grnNumber = grnNumData || `GRN-${Date.now()}`;

      const allFullyReceived = items.every(i => i.received_quantity >= i.ordered_quantity && i.returned_quantity === 0);
      const receiptType = allFullyReceived ? 'full' : 'partial';

      // Create GRN
      const { data: grn, error: grnError } = await supabase
        .from('goods_receipt_notes')
        .insert({
          grn_number: grnNumber,
          order_id: orderId,
          distributor_id: distributorId,
          receipt_type: receiptType,
          status: 'confirmed',
          received_at: new Date().toISOString(),
          confirmed_at: new Date().toISOString(),
          notes,
        })
        .select('id')
        .single();

      if (grnError) throw grnError;

      // Create GRN items
      const grnItems = items.map(item => ({
        grn_id: grn.id,
        order_item_id: item.order_item_id,
        product_id: item.product_id,
        variant_id: item.variant_id || null,
        product_name: item.product_name,
        variant_name: item.variant_name || null,
        ordered_quantity: item.ordered_quantity,
        received_quantity: item.received_quantity,
        returned_quantity: item.returned_quantity,
        return_reason: item.return_reason || null,
        damaged_quantity: item.damaged_quantity,
        batch_number: item.batch_number || null,
        expiry_date: item.expiry_date || null,
        unit: item.unit,
        unit_price: item.unit_price,
      }));

      const { error: grnItemsError } = await supabase.from('grn_items').insert(grnItems);
      if (grnItemsError) throw grnItemsError;

      // Update order items with received quantities
      for (const item of items) {
        const { error: updErr } = await supabase.from('primary_order_items').update({
          received_quantity: item.received_quantity,
          batch_number: item.batch_number || null,
          expiry_date: item.expiry_date || null,
        }).eq('id', item.order_item_id);
        if (updErr) throw updErr;
      }

      // Receive into the warehouse the order was actually shipped to. This used
      // to resolve the *default* warehouse unconditionally, so goods sent to a
      // second warehouse were booked into the first one and the stock had to be
      // corrected by hand afterwards.
      //
      // The named warehouse is still checked against this distributor, so a
      // stale or foreign shipping_warehouse_id cannot divert stock; if it does
      // not check out we fall back to the default warehouse rather than failing
      // a receipt that is otherwise good.
      let warehouseId: string | null = null;

      if (order.shipping_warehouse_id) {
        const { data: shipTo, error: shipToError } = await supabase
          .from('warehouses')
          .select('id')
          .eq('id', order.shipping_warehouse_id)
          .eq('distributor_id', distributorId)
          .maybeSingle();
        if (shipToError) throw shipToError;
        warehouseId = shipTo?.id ?? null;
      }

      if (!warehouseId) {
        const { data: warehouse, error: whError } = await supabase
          .from('warehouses')
          .select('id')
          .eq('distributor_id', distributorId)
          .order('is_default', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (whError) throw whError;
        warehouseId = warehouse?.id ?? null;
      }

      if (!warehouseId) {
        throw new Error('No warehouse configured for this distributor. Please create a warehouse before confirming a GRN.');
      }

      // Update inventory + batches + transaction ledger via the atomic GRN RPC.
      // This keeps distributor_inventory.quantity, inventory_batches, and
      // distributor_inventory_transactions in sync automatically.
      for (const item of items) {
        if (item.received_quantity <= 0) continue;

        // The line is in the order's unit; stock is held in the product's
        // base unit. Checked above, so this cannot be null here.
        const resolved = resolveEntryUnit(
          { product_id: item.product_id, product_name: item.product_name, entryUnit: item.unit },
          productUnits,
        );
        if (!resolved.ok) throw new Error(resolved.message);

        const { data: rpcData, error: rpcErr } = await supabase.rpc('execute_stock_action', {
          p_distributor_id: distributorId,
          p_product_id: item.product_id,
          p_action: 'GRN',
          p_quantity: Math.round(item.received_quantity * resolved.factor),
          p_notes: `GRN ${grnNumber} from order ${order.order_number}`,
          p_created_by: null,
          p_warehouse_id: warehouseId,
          p_batch_no: item.batch_number?.trim() || null, // auto-generate if empty
          p_expiry_date: item.expiry_date || null,
          p_reference_id: grn.id,
          p_reference_number: grnNumber,
          p_supplier_batch_code: item.batch_number?.trim() || null,
          p_mfg_date: null,
          // Stock is keyed on (product, variant, warehouse). Without this a
          // variant receipt landed on the base product's row.
          p_variant_id: (item as any).variant_id ?? null,
        } as any);
        if (rpcErr) throw rpcErr;
        const result = typeof rpcData === 'string' ? JSON.parse(rpcData) : rpcData;
        if (!result?.success) {
          throw new Error(`${item.product_name}: ${result?.error || 'Failed to update inventory'}`);
        }
      }


      // Create return note if any items returned
      const returnedItems = items.filter(i => i.returned_quantity > 0);
      if (returnedItems.length > 0) {
        const { data: retNumData } = await supabase.rpc('generate_return_number');
        const returnNumber = retNumData || `RET-${Date.now()}`;

        const totalReturnValue = returnedItems.reduce((sum, i) => sum + (i.returned_quantity * i.unit_price), 0);

        const { data: returnNote } = await supabase.from('primary_return_notes').insert({
          return_number: returnNumber,
          order_id: orderId,
          grn_id: grn.id,
          distributor_id: distributorId,
          status: 'submitted',
          total_return_value: totalReturnValue,
          notes: `Auto-created from GRN ${grnNumber}`,
        }).select('id').single();

        if (returnNote) {
          await supabase.from('primary_return_items').insert(
            returnedItems.map(i => ({
              return_note_id: returnNote.id,
              product_id: i.product_id,
              variant_id: i.variant_id || null,
              product_name: i.product_name,
              variant_name: i.variant_name || null,
              quantity: i.returned_quantity,
              unit: i.unit,
              unit_price: i.unit_price,
              return_reason: i.return_reason || 'other',
              batch_number: i.batch_number || null,
              condition: i.return_reason || 'damaged',
            }))
          );
        }
      }

      // Update order status
      const anyReceived = items.some(i => i.received_quantity > 0);
      let newStatus = order.status;
      if (allFullyReceived) newStatus = 'delivered';
      else if (anyReceived) newStatus = 'partially_delivered';

      await supabase.from('primary_orders').update({
        status: newStatus,
        actual_delivery_date: new Date().toISOString().split('T')[0],
      }).eq('id', orderId);

      // Log status change
      await supabase.from('primary_order_status_history').insert({
        order_id: orderId!,
        status: newStatus,
        notes: `GRN ${grnNumber} confirmed. ${receiptType} receipt.`,
      });

      toast.success(`GRN ${grnNumber} confirmed! Inventory updated.`);
      navigate('/distributor-portal/goods-receipt');
    } catch (error: any) {
      console.error('Error confirming GRN:', error);
      toast.error(error?.message || 'Failed to confirm GRN');
    } finally {
      setSaving(false);
    }
  };

  const totalOrdered = items.reduce((sum, i) => sum + i.ordered_quantity, 0);
  const totalReceived = items.reduce((sum, i) => sum + i.received_quantity, 0);
  const totalReturned = items.reduce((sum, i) => sum + i.returned_quantity, 0);
  const allMatch = items.every(i => i.received_quantity === i.ordered_quantity && i.returned_quantity === 0);

  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <p>Order not found</p>
      </div>
    );
  }

  return (
    <div>
      <header className="sticky-header-safe z-50 bg-card border-b shadow-sm">
        <div className="dms-page-header w-full px-4 py-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Button variant="ghost" size="icon" onClick={() => navigate('/distributor-portal/goods-receipt')}>
                <ArrowLeft className="w-5 h-5" />
              </Button>
              <div>
                <h1 className="font-semibold text-foreground flex items-center gap-2">
                  <ClipboardCheck className="w-5 h-5 text-primary" />
                  Create GRN
                </h1>
                <p className="text-xs text-muted-foreground">
                  {order.order_number} • {format(new Date(order.order_date), 'dd MMM yyyy')}
                </p>
              </div>
            </div>
            <Badge className="bg-blue-100 text-blue-700">
              <Truck className="w-3 h-3 mr-1" />
              {order.status.replace('_', ' ')}
            </Badge>
          </div>
        </div>
      </header>

      <main className="w-full px-4 py-6 space-y-4">
        {/* Summary */}
        <Card className="border-l-4 border-l-primary">
          <CardContent className="p-4">
            <div className="grid grid-cols-4 gap-3 text-center">
              <div>
                <p className="text-xs text-muted-foreground">Items</p>
                <p className="text-lg font-bold">{items.length}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Ordered</p>
                <p className="text-lg font-bold">{totalOrdered}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Received</p>
                <p className={`text-lg font-bold ${allMatch ? 'text-green-600' : 'text-orange-600'}`}>{totalReceived}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Returned</p>
                <p className={`text-lg font-bold ${totalReturned > 0 ? 'text-destructive' : ''}`}>{totalReturned}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Status */}
        {allMatch ? (
          <Card className="bg-green-50 border-green-200 dark:bg-green-950/20 dark:border-green-800">
            <CardContent className="p-3 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-green-600" />
              <span className="text-sm text-green-700 dark:text-green-400">Full receipt — order will be marked as delivered.</span>
            </CardContent>
          </Card>
        ) : (
          <Card className="bg-orange-50 border-orange-200 dark:bg-orange-950/20 dark:border-orange-800">
            <CardContent className="p-3 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-orange-600" />
              <span className="text-sm text-orange-700 dark:text-orange-400">Partial receipt — order will be marked accordingly.</span>
            </CardContent>
          </Card>
        )}

        {/* Items */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Package className="w-4 h-4" />
              Verify & Receive Items
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {items.map((item) => (
              <div key={item.id} className="p-4 rounded-lg bg-muted/50 space-y-3">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="font-medium text-foreground">{item.product_name}</p>
                    {item.variant_name && <p className="text-sm text-muted-foreground">{item.variant_name}</p>}
                  </div>
                  <Badge variant="outline">Ordered: {item.ordered_quantity} {item.unit}</Badge>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="text-xs text-muted-foreground block mb-1">Received Qty</label>
                    <Input
                      type="number" min={0} max={item.ordered_quantity}
                      value={item.received_quantity}
                      onChange={(e) => updateItem(item.id, 'received_quantity', e.target.value)}
                      className={item.received_quantity !== item.ordered_quantity ? 'border-orange-300' : ''}
                    />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground block mb-1">Returned Qty</label>
                    <Input
                      type="number" min={0} max={item.ordered_quantity - item.received_quantity}
                      value={item.returned_quantity}
                      onChange={(e) => updateItem(item.id, 'returned_quantity', e.target.value)}
                      className={item.returned_quantity > 0 ? 'border-destructive' : ''}
                    />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground block mb-1">Batch No.</label>
                    <Input
                      placeholder="Batch"
                      value={item.batch_number}
                      onChange={(e) => updateItem(item.id, 'batch_number', e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground block mb-1">Expiry Date</label>
                    <Input
                      type="date"
                      value={item.expiry_date}
                      onChange={(e) => updateItem(item.id, 'expiry_date', e.target.value)}
                    />
                  </div>
                </div>

                {item.returned_quantity > 0 && (
                  <div>
                    <label className="text-xs text-muted-foreground block mb-1">
                      <RotateCcw className="w-3 h-3 inline mr-1" />
                      Return Reason
                    </label>
                    <Select value={item.return_reason} onValueChange={(v) => updateItem(item.id, 'return_reason', v)}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select reason..." />
                      </SelectTrigger>
                      <SelectContent>
                        {RETURN_REASONS.map(r => (
                          <SelectItem key={r} value={r}>{r.replace('_', ' ')}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {(item.received_quantity !== item.ordered_quantity || item.returned_quantity > 0) && (
                  <p className="text-xs text-orange-600 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" />
                    Ordered {item.ordered_quantity}, receiving {item.received_quantity}
                    {item.returned_quantity > 0 && `, returning ${item.returned_quantity}`}
                  </p>
                )}
              </div>
            ))}
          </CardContent>
        </Card>

        {/* Notes */}
        <Card>
          <CardContent className="p-4">
            <label className="text-sm font-medium block mb-2">GRN Notes</label>
            <Textarea
              placeholder="Any remarks about this receipt..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
            />
          </CardContent>
        </Card>

        {/* Actions */}
        <div className="flex gap-3">
          <Button variant="outline" className="flex-1" onClick={() => navigate('/distributor-portal/goods-receipt')}>
            Cancel
          </Button>
          <Button
            className="flex-1"
            onClick={handleConfirmGRN}
            disabled={saving || totalReceived === 0}
          >
            {saving ? (
              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2" />
            ) : (
              <FileCheck className="w-4 h-4 mr-2" />
            )}
            Confirm GRN & Update Inventory
          </Button>
        </div>
      </main>
    </div>
  );
};

export default GoodsReceiptNew;
