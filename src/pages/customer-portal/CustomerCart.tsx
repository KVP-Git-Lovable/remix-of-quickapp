import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { useOutletContext, useNavigate } from 'react-router-dom';
import PaymentModeMethodSection from '@/components/customer-portal/PaymentModeMethodSection';
import { OnlinePaymentHistory, PayNowButton, TestPaymentNote, useOnlinePayments } from '@/components/customer-portal/ZohoPayNow';
import { customerPortalSupabase } from '@/integrations/supabase/portal-client';
import { VIEW_ONLY, isViewOnly, portalCatalogueClient, portalPass } from '@/lib/portalShop';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Trash2, Plus, Minus, Loader2, ShoppingCart, Send, Gift } from 'lucide-react';
import { toast } from 'sonner';
import { CustomerPortalUser } from '@/hooks/useCustomerPortalAuth';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useResolvedRetailerPrices } from '@/hooks/useResolvedRetailerPrices';
import { useOrderCatalogue } from '@/hooks/useOrderCatalogue';
import { inCatalogue } from '@/lib/orderCatalogue';
import { formatCurrency } from '@/lib/money';
import { getLocalTodayDate } from '@/utils/dateUtils';
import { resolveProduct } from '@/utils/resolveProduct';
import { portalLineUnit } from '@/lib/portalUnit';
import { PRICES_FAILED } from '@/lib/portalPrices';
import { PriceBookNotice } from '@/components/pricebooks/PriceBookNotice';
import { cartPaidTotal, checkPayment, linkPaymentToOrder, paymentAllowsOrder, type PaymentResult } from '@/lib/zohoPayments';
import { usePortalPaymentSelection } from '@/hooks/usePortalPaymentSelection';
import { payableAmount, paymentSelectionError, placeOrderError, requiresOnlinePayment, roundPaymentAmount } from '@/lib/portalPaymentSelection';

interface ContextType {
  retailer: CustomerPortalUser;
  cartCount: number;
}

interface CartItem {
  id: string;
  product_id: string;
  quantity: number;
  unit: string;
  source: string;
  product_name: string;
  product_price: number;
  product_category: string;
  category_id?: string;
  gst_percentage: number;
}

interface CartScheme {
  id: string;
  name: string;
  scheme_type: string;
  product_id: string | null;
  category_id: string | null;
  condition_quantity: number | null;
  buy_quantity: number | null;
  buy_quantity_unit: string | null;
  discount_percentage: number | null;
  discount_amount: number | null;
  free_quantity: number | null;
}

const isGramUnit = (unit: string) => {
  const u = (unit || '').toLowerCase().trim();
  return u === 'grams' || u === 'g' || u === 'gram';
};

const getConvertedPrice = (price: number, unit: string) =>
  isGramUnit(unit) ? price / 1000 : price;

const CustomerCart = () => {
  const { retailer } = useOutletContext<ContextType>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [submitting, setSubmitting] = useState(false);
  const [paidCheckout, setPaidCheckout] = useState<{ result: PaymentResult; cart: string } | null>(null);
  const { selection: paymentSelection, updateSelection: updatePaymentSelection, clearPartialAmount } = usePortalPaymentSelection(retailer.id);
  const [localQuantities, setLocalQuantities] = useState<Record<string, number>>({});
  const debounceTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // Pay Now (test payments) is offered to every retailer while the Sandbox is set up.
  const { data: onlinePayments } = useOnlinePayments(retailer);
  const payNowOffered = onlinePayments?.enabled === true;

  // Database-resolved price book prices (variant + quantity slab + currency aware)
  const { resolve: resolveDbPrice, currency: pbCurrency, ready: pricesReady, failed: pricesFailed, refetch: refetchPrices } = useResolvedRetailerPrices(retailer, customerPortalSupabase);
  // Something added before it left this shop's price book cannot be ordered any more.
  const { catalogue: orderBook } = useOrderCatalogue({ retailerId: retailer.id }, { client: portalCatalogueClient });

  // Fetch cart items + products + categories in one query chain
  const { data: rawItems = [], isLoading: loading, refetch } = useQuery({
    queryKey: ['customer-cart', retailer.id],
    queryFn: async () => {
      const { data: cartData, error } = await customerPortalSupabase
        .from('customer_portal_cart')
        .select('*')
        .eq('retailer_id', retailer.id)
        .order('created_at', { ascending: false });

      if (error) throw error;
      if (!cartData || cartData.length === 0) return [];

      const productIds = [...new Set(cartData.map((c: any) => c.product_id))];

      const productsRes = await customerPortalSupabase
        .from('products')
        .select('id, name, rate, unit, category_id, gst_percentage')
        .in('id', productIds);

      const productMap = new Map((productsRes.data || []).map((p: any) => [p.id, p]));

      // Fetch category names for order items
      const categoryIds = [...new Set((productsRes.data || []).map((p: any) => p.category_id).filter(Boolean))];
      let categoryMap: Record<string, string> = {};
      if (categoryIds.length > 0) {
        const { data: cats } = await customerPortalSupabase.from('product_categories').select('id, name').in('id', categoryIds);
        if (cats) for (const c of cats) categoryMap[c.id] = c.name;
      }

      return cartData.map((c: any) => {
        const product = productMap.get(c.product_id) as any;
        // Shared resolver: variant overrides win; nulls inherit base. Cart currently
        // stores product_id only (no variant_id) so we pass null variant — pricing
        // and gst still flow through the resolver so behavior matches order entry.
        const r = resolveProduct(product || { id: c.product_id }, null);
        return {
          id: c.id,
          product_id: c.product_id,
          quantity: c.quantity,
          unit: portalLineUnit(c.unit, product?.unit),
          source: c.source,
          product_name: r.display_name || 'Unknown Product',
          product_price: Number(r.rate ?? 0),
          product_category: product?.category_id ? (categoryMap[product.category_id] || 'General') : 'General',
          category_id: r.category_id || undefined,
          gst_percentage: Number(r.gst_percentage ?? 0) || 0,
        } as CartItem;
      });
    },
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    // Live updates carry no shop, so they stop once there are several organizations.
    refetchInterval: 15000,
  });

  // Apply price-book prices on top of the catalog default so quantity slabs
  // re-evaluate live as the customer changes quantities.
  const items = useMemo(
    () =>
      rawItems.map((item) => {
        const qty = localQuantities[item.id] ?? item.quantity;
        const row = resolveDbPrice(item.product_id, null, qty);
        return row
          ? {
              ...item,
              product_price: Number(row.price),
              price_book_id: row.price_book_id,
              price_matched_on: row.matched_on,
            }
          : item;
      }),
    [rawItems, localQuantities, resolveDbPrice],
  );
  const money = useCallback((n: number) => formatCurrency(n, pbCurrency || 'INR'), [pbCurrency]);



  // Realtime: refresh cart when items are added/updated/removed for this retailer
  useEffect(() => {
    if (!retailer?.id) return;
    const channel = customerPortalSupabase
      .channel(`customer-cart-${retailer.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'customer_portal_cart',
          filter: `retailer_id=eq.${retailer.id}`,
        },
        () => {
          queryClient.invalidateQueries({ queryKey: ['customer-cart', retailer.id] });
        }
      )
      .subscribe();
    return () => {
      customerPortalSupabase.removeChannel(channel);
    };
  }, [retailer?.id, queryClient]);

  // Fetch active schemes
  const { data: schemes = [] } = useQuery({
    queryKey: ['cart-schemes'],
    queryFn: async () => {
      const all: any[] = [];
      const pageSize = 1000;
      let from = 0;
      while (true) {
        const { data, error } = await customerPortalSupabase
          .from('product_schemes')
          .select('id, name, scheme_type, product_id, category_id, condition_quantity, buy_quantity, buy_quantity_unit, discount_percentage, discount_amount, free_quantity, is_active, start_date, end_date')
          .eq('is_active', true)
          .eq('show_in_portal', true)
          .range(from, from + pageSize - 1);
        if (error) return [];
        if (!data?.length) break;
        all.push(...data);
        if (data.length < pageSize) break;
        from += pageSize;
      }
      const data = all;

      const now = new Date();
      return (data || []).filter((s: any) => {
        if (s.start_date && now < new Date(s.start_date)) return false;
        if (s.end_date) {
          const end = new Date(s.end_date);
          end.setHours(23, 59, 59, 999);
          if (now > end) return false;
        }
        return true;
      }) as CartScheme[];
    },
    staleTime: 5 * 60 * 1000,
  });

  const getItemScheme = (item: CartItem): CartScheme | null => {
    return schemes.find(
      s => s.product_id === item.product_id ||
        (s.category_id && s.category_id === item.category_id) ||
        (!s.product_id && !s.category_id)
    ) || null;
  };

  // Optimistic quantity update with debounced DB write
  const getQuantity = (item: CartItem) => localQuantities[item.id] ?? item.quantity;

  const updateQuantity = useCallback((itemId: string, newQty: number) => {
    if (isViewOnly()) return void toast.error(VIEW_ONLY);
    if (newQty < 1) return;
    // Optimistic local update
    setLocalQuantities(prev => ({ ...prev, [itemId]: newQty }));

    // Debounce DB write
    if (debounceTimers.current[itemId]) clearTimeout(debounceTimers.current[itemId]);
    debounceTimers.current[itemId] = setTimeout(async () => {
      try {
        const { error } = await customerPortalSupabase
          .from('customer_portal_cart')
          .update({ quantity: newQty })
          .eq('id', itemId);

        if (error) throw error;
      } catch (error) {
        console.error('Failed to update cart quantity:', error);
        setLocalQuantities(prev => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
        toast.error('Failed to update quantity');
        refetch();
      }
    }, 500);
  }, [refetch]);

  const removeItem = async (itemId: string) => {
    if (isViewOnly()) return void toast.error(VIEW_ONLY);
    // Optimistic removal from query cache
    queryClient.setQueryData(['customer-cart', retailer.id], (old: CartItem[] | undefined) =>
      (old || []).filter(i => i.id !== itemId)
    );
    try {
      const { error } = await customerPortalSupabase.from('customer_portal_cart').delete().eq('id', itemId);
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ['customer-cart-count'] });
    } catch (error) {
      console.error('Failed to remove cart item:', error);
      toast.error('Failed to remove');
      refetch();
    }
  };

  const submitOrder = async () => {
    if (isViewOnly()) return void toast.error(VIEW_ONLY);
    const currentItems = items.map(i => ({ ...i, quantity: getQuantity(i) }));
    if (currentItems.length === 0 || !pricesReady) return;
    const notSold = currentItems.filter((i) => !inCatalogue(orderBook, i.product_id));
    if (notSold.length > 0) {
      toast.error(`No longer available: ${notSold.map((i) => i.product_name).join(', ')}. Remove ${notSold.length === 1 ? 'it' : 'them'} to place your order.`);
      return;
    }
    setSubmitting(true);
    try {
      const selectionError = placeOrderError(paymentSelection, grandTotal, cartPaid);
      if (selectionError) {
        toast.error(selectionError);
        return;
      }
      // Full Payment needs the whole total confirmed; Partial Payment at least one confirmed payment.
      const mustBePaid = paymentSelection.mode === 'full' ? grandTotal : 0.01;
      let paidAttemptId: string | null = null;
      if (requiresOnlinePayment(paymentSelection)) {
        // The payment made on this screen, or the one the server lists for this same cart.
        paidAttemptId = (paidCheckout?.cart === cartSnapshot ? paidCheckout.result.attempt_id : null)
          ?? (cartPaidTotal(onlinePayments?.cart, roundPaymentAmount(grandTotal)) > 0 ? onlinePayments?.cart?.attempt_id ?? null : null);
        if (!paidAttemptId) {
          toast.error('Pay first');
          return;
        }
        // Reconfirm with the existing retailer-scoped server check before any business write.
        const verified = await checkPayment({ retailerId: retailer.id, phone: retailer.phone }, paidAttemptId);
        if (!paymentAllowsOrder(verified, cartSnapshot, cartSnapshot, mustBePaid)) {
          toast.error('Pay first');
          return;
        }
      }
      const subtotalSnapshot = currentItems.reduce(
        (sum, i) => sum + i.quantity * getConvertedPrice(i.product_price, i.unit),
        0,
      );
      // Per-line tax from product master
      const perItemTax = currentItems.map((item) => {
        const lineSub = item.quantity * getConvertedPrice(item.product_price, item.unit);
        const lineDisc = computeLineDiscount(item, lineSub);
        const taxable = Math.max(0, lineSub - lineDisc);
        const gstPct = item.gst_percentage || 0;
        const tax = taxable * (gstPct / 100);
        return { lineSub, taxable, tax, cgst: tax / 2, sgst: tax / 2 };
      });
      const taxAmountSnapshot = perItemTax.reduce((s, x) => s + x.tax, 0);
      const cgstSnapshot = taxAmountSnapshot / 2;
      const sgstSnapshot = taxAmountSnapshot / 2;
      const totalAmount = subtotalSnapshot - discountTotal + taxAmountSnapshot;

      let userId: string | null = retailer.owner_id || null;
      if (!userId) {
        const { data: r } = await customerPortalSupabase
          .from('retailers')
          .select('owner_id, user_id')
          .eq('id', retailer.id)
          .maybeSingle();
        userId = r?.owner_id || r?.user_id || null;
      }

      const today = getLocalTodayDate();
      if (!userId) {
        toast.error('Unable to place order: retailer has no assigned sales representative.');
        return;
      }

      // Auto-create visit
      let visitId: string | null = null;
      const { data: existingVisit } = await customerPortalSupabase.from('visits').select('id')
        .eq('user_id', userId).eq('retailer_id', retailer.id).eq('planned_date', today).maybeSingle();
      if (existingVisit) {
        visitId = existingVisit.id;
      } else {
        const { data: newVisit, error: visitError } = await customerPortalSupabase.from('visits').insert({
          user_id: userId, retailer_id: retailer.id, planned_date: today,
          status: 'planned', visit_type: 'portal_order',
        }).select('id').single();

        if (visitError) throw visitError;
        visitId = newVisit?.id ?? null;
      }

      // Resolve distributor_id for the retailer
      let distributorId: string | null = retailer.distributor_id || null;
      if (!distributorId) {
        const { data: mapping } = await customerPortalSupabase
          .from('distributor_retailer_mappings')
          .select('distributor_id')
          .eq('retailer_id', retailer.id)
          .limit(1)
          .maybeSingle();
        distributorId = mapping?.distributor_id || null;
      }
      if (!distributorId) {
        const { data: ret } = await customerPortalSupabase
          .from('retailers')
          .select('distributor_id')
          .eq('id', retailer.id)
          .maybeSingle();
        distributorId = ret?.distributor_id || null;
      }
      // Fallback: resolve via beat's distributor
      if (!distributorId && retailer.beat_id) {
        const { data: beat } = await customerPortalSupabase
          .from('beats')
          .select('distributor_id')
          .eq('id', retailer.beat_id)
          .maybeSingle();
        distributorId = beat?.distributor_id || null;
      }
      if (!distributorId) {
        console.warn('[CustomerCart] No distributor resolved for retailer', retailer.id, '- order will have NULL distributor_id');
      }

      if (!currentItems || currentItems.length === 0) {
        toast.error('Your cart is empty. Add items before placing an order.');
        return;
      }

      const orderPayload = {
        retailer_id: retailer.id, retailer_name: retailer.name,
        total_amount: totalAmount, subtotal: subtotalSnapshot,
        discount_amount: discountTotal,
        status: 'confirmed', order_source: 'portal_order',
        beat_id: retailer.beat_id || null, territory_id: retailer.territory_id || null,
        user_id: userId, order_date: today, visit_id: visitId,
        distributor_id: distributorId,
        // A Sandbox payment or an offline collection choice never records real
        // money here. Staff collects and records it through the existing flow.
        is_credit_order: true,
        credit_pending_amount: totalAmount,
        credit_paid_amount: 0,
        payment_method: paymentSelection.mode === 'credit' ? 'credit' : paymentSelection.method,
        payment_status: 'pending',
        idempotency_key: (typeof crypto !== 'undefined' && 'randomUUID' in crypto) ? crypto.randomUUID() : `portal-${retailer.id}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      };

      const createOrder = (payload: typeof orderPayload & { invoice_number?: string }) =>
        customerPortalSupabase.from('orders').insert([payload] as any).select('id').single();

      let { data: order, error: orderError } = await createOrder(orderPayload);
      if (orderError?.code === '23505' && orderError?.message?.includes('orders_invoice_number_unique')) {
        const fallback = `INV${new Date().getFullYear()}-${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;
        const retry = await createOrder({ ...orderPayload, invoice_number: fallback });
        order = retry.data;
        orderError = retry.error;
      }
      if (orderError) throw orderError;

      const orderItems = currentItems.map((item, idx) => {
        const effectivePrice = getConvertedPrice(item.product_price, item.unit);
        const tax = perItemTax[idx];
        return {
          order_id: order!.id, product_id: item.product_id,
          product_name: item.product_name, category: item.product_category,
          quantity: item.quantity, rate: effectivePrice,
          total: item.quantity * effectivePrice, unit: item.unit,
          cgst_amount: tax.cgst,
          sgst_amount: tax.sgst,
          discount_amount: Math.max(0, tax.lineSub - tax.taxable),
          price_book_id: (item as any).price_book_id ?? null,
          price_matched_on: (item as any).price_matched_on ?? null,
        };
      });

      const { error: itemsError } = await customerPortalSupabase.from('order_items').insert(orderItems);
      if (itemsError) {
        // Roll back the header so we never leave an order without items.
        await customerPortalSupabase.from('orders').delete().eq('id', order!.id);
        throw itemsError;
      }

      // The cart's test payments now belong to this order, so My Orders can
      // never take more for it than is left. The order is placed either way.
      if (requiresOnlinePayment(paymentSelection) && paidAttemptId) {
        const who = { retailerId: retailer.id, phone: retailer.phone };
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await linkPaymentToOrder(who, paidAttemptId, order!.id);
            break;
          } catch (linkError) {
            console.error('Could not attach the test payment to the order:', linkError);
          }
        }
      }


      const { error: clearCartError } = await customerPortalSupabase
        .from('customer_portal_cart')
        .delete()
        .eq('retailer_id', retailer.id);

      if (clearCartError) throw clearCartError;

      queryClient.invalidateQueries({ queryKey: ['customer-cart-count'] });
      queryClient.invalidateQueries({ queryKey: ['customer-cart'] });
      toast.success('Order placed successfully!');

      // Navigate immediately to success page — don't block on WhatsApp send
      navigate(`/customer-portal/order-success/${order!.id}`, {
        state: {
          total: totalAmount,
          savings: discountTotal,
          orderDate: today,
          displayId: order!.id.slice(0, 8).toUpperCase(),
        },
      });

      // Fire WhatsApp confirmation in the background (non-blocking)
      (() => {
        try {
          const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
          const anonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
          fetch(`${supabaseUrl}/functions/v1/send-order-confirmation-whatsapp`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'apikey': anonKey,
            },
            body: JSON.stringify({ orderId: order!.id, retailerId: retailer.id, pass: portalPass() }),
            keepalive: true,
          })
            .then(async (res) => {
              const result = await res.json().catch(() => ({}));
              console.log('WhatsApp confirmation result:', res.status, result);
            })
            .catch((whatsappErr) => {
              console.error('WhatsApp confirmation failed:', whatsappErr);
            });
        } catch (whatsappErr) {
          console.error('WhatsApp confirmation dispatch failed:', whatsappErr);
        }
      })();
    } catch (err: any) {
      console.error('Submit order error:', err);
      toast.error(err?.message || 'Failed to place order');
    } finally {
      setSubmitting(false);
    }
  };

  const subtotal = items.reduce((sum, i) => sum + getQuantity(i) * getConvertedPrice(i.product_price, i.unit), 0);

  // Calculate scheme discounts
  const discountTotal = items.reduce((sum, item) => {
    const qty = getQuantity(item);
    const scheme = getItemScheme(item);
    if (!scheme) return sum;
    const reqQty = scheme.condition_quantity || scheme.buy_quantity || 0;
    if (reqQty > 0 && qty < reqQty) return sum;
    const lineTotal = qty * getConvertedPrice(item.product_price, item.unit);
    if (scheme.discount_percentage) return sum + lineTotal * (scheme.discount_percentage / 100);
    if (scheme.discount_amount) return sum + scheme.discount_amount;
    return sum;
  }, 0);

  // Per-line GST sourced from product master, split equally into CGST + SGST
  const computeLineDiscount = (item: CartItem, lineTotal: number): number => {
    const scheme = getItemScheme(item);
    if (!scheme) return 0;
    const qty = getQuantity(item);
    const reqQty = scheme.condition_quantity || scheme.buy_quantity || 0;
    if (reqQty > 0 && qty < reqQty) return 0;
    if (scheme.discount_percentage) return lineTotal * (scheme.discount_percentage / 100);
    if (scheme.discount_amount) return scheme.discount_amount;
    return 0;
  };

  const gstTotal = items.reduce((sum, item) => {
    const qty = getQuantity(item);
    const lineTotal = qty * getConvertedPrice(item.product_price, item.unit);
    const lineDisc = computeLineDiscount(item, lineTotal);
    const taxable = Math.max(0, lineTotal - lineDisc);
    return sum + taxable * ((item.gst_percentage || 0) / 100);
  }, 0);
  const cgstTotal = gstTotal / 2;
  const sgstTotal = gstTotal / 2;
  const grandTotal = subtotal - discountTotal + gstTotal;
  const cartSnapshot = JSON.stringify({ retailer: retailer.id, currency: pbCurrency || 'INR', total: grandTotal,
    items: items.map(i => ({ id: i.id, product: i.product_id, quantity: getQuantity(i), unit: i.unit, price: i.product_price, gst: i.gst_percentage }))
      .sort((a, b) => a.id.localeCompare(b.id)) });
  // What the server confirmed for this cart: from its payment list, and at once
  // from the answer to the payment just made here. Never from what was typed.
  const cartPaid = Math.max(
    cartPaidTotal(onlinePayments?.cart, roundPaymentAmount(grandTotal)),
    paidCheckout?.cart === cartSnapshot && paidCheckout.result.status === 'succeeded'
      ? Number(paidCheckout.result.paid_total ?? paidCheckout.result.amount) || 0 : 0,
  );
  const cartRemaining = roundPaymentAmount(Math.max(0, grandTotal - cartPaid));
  const paymentAmount = payableAmount(paymentSelection, cartRemaining);
  const paymentError = paymentSelectionError(paymentSelection, cartRemaining);

  return (
    <div className="px-4 pt-4 pb-24 max-w-lg mx-auto">
      

      {pricesFailed ? (
        <div className="space-y-3">
          <PriceBookNotice message={PRICES_FAILED} />
          <Button variant="outline" className="w-full" onClick={() => refetchPrices()}>Try again</Button>
        </div>
      ) : loading || !pricesReady ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : items.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <ShoppingCart size={48} className="mx-auto mb-3 opacity-30" />
          <p className="font-medium">Your cart is empty</p>
          <p className="text-sm mt-1">Browse products and add items to get started</p>
          <Button className="mt-4" onClick={() => navigate('/customer-portal/home')}>
            Browse Products
          </Button>
        </div>
      ) : (
        <>
          <div className="space-y-1.5 mb-3">
            {items.map(item => {
              const qty = getQuantity(item);
              const scheme = getItemScheme(item);
              const reqQty = scheme ? (scheme.condition_quantity || scheme.buy_quantity || 0) : 0;
              const unitLabel = scheme?.buy_quantity_unit || item.unit || 'units';
              const isUnlocked = scheme && reqQty > 0 && qty >= reqQty;
              const isClose = scheme && reqQty > 0 && qty > 0 && qty < reqQty;
              const unitDisplay = isGramUnit(item.unit) ? 'g' : (item.unit || 'pcs');
              const convPrice = getConvertedPrice(item.product_price, item.unit);

              return (
                <Card key={item.id} className={`px-2.5 py-2 ${isUnlocked ? 'border-l-[3px] border-l-emerald-500' : ''}`}>
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex-1 min-w-0">
                      <h3 className="font-semibold text-xs text-foreground truncate leading-tight">{item.product_name}</h3>
                      <p className="text-[10px] text-muted-foreground leading-tight mt-0.5">
                        {money(convPrice)}/{unitDisplay} × {qty} = {money(qty * convPrice)}
                      </p>
                      {item.source !== 'manual' && (
                        <span className="text-[9px] text-muted-foreground/70 capitalize">Via {item.source}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5">
                      <Button variant="outline" size="icon" className="h-8 w-8 rounded-full" onClick={() => updateQuantity(item.id, qty - 1)}>
                        <Minus size={14} />
                      </Button>
                      <div className="flex flex-col items-center w-9">
                        <span className="text-sm font-bold leading-none">{qty}</span>
                        <span className="text-[9px] text-muted-foreground leading-none mt-0.5">{unitDisplay}</span>
                      </div>
                      <Button variant="outline" size="icon" className="h-8 w-8 rounded-full" onClick={() => updateQuantity(item.id, qty + 1)}>
                        <Plus size={14} />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => removeItem(item.id)}>
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </div>
                  {isUnlocked && (
                    <div className="mt-1 inline-flex items-center gap-1 text-[9px] font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-900/30 px-1.5 py-px rounded whitespace-nowrap">
                      <Gift size={9} /> {scheme.name}{scheme.discount_percentage ? ` · ${scheme.discount_percentage}% off` : ''}{scheme.discount_amount ? ` · ${money(Number(scheme.discount_amount))} off` : ''}{scheme.scheme_type === 'buy_x_get_y' && scheme.free_quantity ? ` · Get ${scheme.free_quantity} free` : ''}
                    </div>
                  )}
                  {isClose && (
                    <button
                      type="button"
                      onClick={() => updateQuantity(item.id, reqQty)}
                      className="mt-1.5 w-full flex items-center justify-between gap-2 text-[11px] font-semibold text-amber-800 dark:text-amber-300 bg-amber-100 dark:bg-amber-900/30 border border-amber-300/60 dark:border-amber-800/60 px-2 py-1.5 rounded hover:bg-amber-200/80 dark:hover:bg-amber-900/50 transition-colors"
                    >
                      <span className="flex items-center gap-1.5">
                        <Gift size={12} className="shrink-0" />
                        Add {reqQty - qty} more {unitLabel} to avail "{scheme.name}"
                      </span>
                      <span className="text-[10px] font-bold uppercase tracking-wide shrink-0 bg-amber-500 text-white px-1.5 py-0.5 rounded">Add</span>
                    </button>
                  )}
                </Card>
              );
            })}
          </div>

          {/* Scheme summary */}
          {(() => {
            const appliedSchemes = items.filter(item => {
              const s = getItemScheme(item);
              const req = s ? (s.condition_quantity || s.buy_quantity || 0) : 0;
              return s && req > 0 && getQuantity(item) >= req;
            }).map(item => getItemScheme(item)!);
            
            if (appliedSchemes.length > 0) {
              return (
                <Card className="px-2.5 py-2 mb-2 border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/20">
                  <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                    <Gift size={11} /> {appliedSchemes.length} offer{appliedSchemes.length > 1 ? 's' : ''} applied
                  </p>
                  {appliedSchemes.map(s => (
                    <p key={s.id} className="text-[10px] text-emerald-600 dark:text-emerald-400 mt-0.5">• {s.name}</p>
                  ))}
                </Card>
              );
            }
            return null;
          })()}

          <Card className="px-3 py-2.5 mb-3 bg-primary/5 border-primary/20">
            <div className="flex justify-between items-center">
              <span className="text-xs text-muted-foreground">Subtotal</span>
              <span className="text-xs font-medium text-foreground">{money(subtotal)}</span>
            </div>
            {discountTotal > 0 && (
              <div className="flex justify-between items-center mt-0.5">
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">Offer Discount</span>
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">-{money(discountTotal)}</span>
              </div>
            )}
            {gstTotal > 0 && (
              <>
                <div className="flex justify-between items-center mt-0.5">
                  <span className="text-[11px] text-muted-foreground">CGST</span>
                  <span className="text-[11px] text-muted-foreground">{money(cgstTotal)}</span>
                </div>
                <div className="flex justify-between items-center mt-0.5">
                  <span className="text-[11px] text-muted-foreground">SGST</span>
                  <span className="text-[11px] text-muted-foreground">{money(sgstTotal)}</span>
                </div>
              </>
            )}
            <div className="flex justify-between items-center pt-1.5 mt-1.5 border-t border-border/40">
              <span className="font-semibold text-sm text-foreground">Total</span>
              <span className="text-lg font-bold text-primary">{money(grandTotal)}</span>
            </div>
          </Card>

          <PaymentModeMethodSection
            selection={paymentSelection}
            onChange={updatePaymentSelection}
            outstanding={cartRemaining}
            paid={cartPaid}
            currency={pbCurrency || 'INR'}
            disabled={submitting}
            className="mb-3"
            action={payNowOffered ? (
              <PayNowButton
                retailer={retailer}
                total={grandTotal}
                amount={paymentAmount}
                method={paymentSelection.method}
                disabled={submitting || !!paymentError}
                className="h-7 rounded-full px-3"
                onPriceChanged={() => refetch()}
                onVerified={result => { setPaidCheckout({ result, cart: cartSnapshot }); clearPartialAmount(); }}
              />
            ) : undefined}
          />
          {payNowOffered && <TestPaymentNote className="mb-3" />}

          <div>
            <Button className="w-full h-12 font-semibold gap-2 text-sm" onClick={submitOrder} disabled={submitting}>
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send size={16} />}
              {submitting ? 'Placing Order...' : `Place Order · ${items.length} item${items.length > 1 ? 's' : ''}`}
            </Button>
          </div>
        </>
      )}
      {!loading && onlinePayments && (
        <OnlinePaymentHistory payments={onlinePayments.payments} className="mt-4" />
      )}
    </div>
  );
};

export default CustomerCart;
