import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Truck, LogIn, LogOut, ClipboardList, ShoppingCart } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { usePermissions } from '@/hooks/usePermissions';
import { CustomFeedbackModal } from '@/modules/feedback/CustomFeedbackModal';
import { OnBehalfPrimaryOrderDialog } from './OnBehalfPrimaryOrderDialog';
import {
  useDistributorVisits, checkInDistributorVisit, checkOutDistributorVisit,
  visitIsOpen, type DistributorVisit,
} from '@/hooks/useDistributorVisits';

/**
 * Distributor visits on the My Visits page.
 *
 * Shown as its own section above the retailer list, the way activities are:
 * that page's card list is built around retailers, beats and beat points, none
 * of which a distributor visit has.
 */

const istToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

const fmtTime = (t: string | null) =>
  t ? new Date(t).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : null;

export function DistributorVisitsTable({
  userId, selectedDate, onChanged, readOnly,
}: {
  userId: string | undefined;
  selectedDate: string;
  onChanged?: () => void;
  readOnly?: boolean;
}) {
  const { can } = usePermissions();
  const { items, refresh } = useDistributorVisits(userId, selectedDate);
  const [busy, setBusy] = useState(false);
  const [feedbackVisit, setFeedbackVisit] = useState<DistributorVisit | null>(null);
  const [orderVisit, setOrderVisit] = useState<DistributorVisit | null>(null);
  const [orderCount, setOrderCount] = useState<Record<string, number>>({});

  const mayOrder = can('action_primary_order_on_behalf', 'create');
  const isToday = selectedDate === istToday();

  useEffect(() => {
    if (!items.length) { setOrderCount({}); return; }
    (async () => {
      const { data } = await (supabase as any)
        .from('primary_orders')
        .select('on_behalf_visit_id')
        .in('on_behalf_visit_id', items.map((v) => v.id));
      const c: Record<string, number> = {};
      for (const r of data ?? []) c[r.on_behalf_visit_id] = (c[r.on_behalf_visit_id] ?? 0) + 1;
      setOrderCount(c);
    })();
  }, [items]);

  const act = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      refresh();
      onChanged?.();
    } catch (e: any) {
      toast.error(e?.message ?? 'That did not go through.');
    } finally {
      setBusy(false);
    }
  };

  if (!items.length) return null;

  return (
    <>
      <Card className="shadow-card">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
            <Truck className="h-4 w-4 text-primary" />
            Distributor visits
            <Badge variant="secondary" className="ml-auto text-xs">{items.length}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="divide-y">
            {items.map((v) => {
              const open = visitIsOpen(v);
              const orders = orderCount[v.id] ?? 0;
              return (
                <div key={v.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium">{v.distributor_name}</span>
                      {open && <Badge variant="secondary" className="text-xs">In progress</Badge>}
                      {v.status === 'productive' && <Badge className="text-xs">Productive</Badge>}
                      {v.status === 'unproductive' && (
                        <Badge variant="destructive" className="text-xs">Unproductive</Badge>
                      )}
                      {orders > 0 && (
                        <Badge variant="outline" className="text-xs">
                          {orders} order{orders === 1 ? '' : 's'}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {v.check_in_time
                        ? `In ${fmtTime(v.check_in_time)}${v.check_out_time ? ` · out ${fmtTime(v.check_out_time)}` : ''}`
                        : 'Not checked in yet'}
                    </p>
                  </div>

                  {!readOnly && (
                    <div className="flex flex-wrap gap-1.5">
                      {!v.check_in_time && isToday && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => act(() => checkInDistributorVisit(v.id), 'Checked in')}
                        >
                          <LogIn className="mr-1 h-3.5 w-3.5" />
                          Check in
                        </Button>
                      )}
                      {v.check_in_time && (
                        <Button size="sm" variant="ghost" onClick={() => setFeedbackVisit(v)}>
                          <ClipboardList className="mr-1 h-3.5 w-3.5" />
                          Feedback
                        </Button>
                      )}
                      {open && mayOrder && (
                        <Button size="sm" variant="outline" onClick={() => setOrderVisit(v)}>
                          <ShoppingCart className="mr-1 h-3.5 w-3.5" />
                          Primary order
                        </Button>
                      )}
                      {open && (
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => act(
                            () => checkOutDistributorVisit(v.id, 'productive'),
                            'Checked out',
                          )}
                        >
                          <LogOut className="mr-1 h-3.5 w-3.5" />
                          Check out
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {feedbackVisit && (
        <CustomFeedbackModal
          open={!!feedbackVisit}
          onClose={() => { setFeedbackVisit(null); refresh(); onChanged?.(); }}
          module="distributor_visit"
          moduleLabel="Distributor Visit"
          subjectTable="visits"
          subjectId={feedbackVisit.id}
          subjectName={feedbackVisit.distributor_name}
          visitId={feedbackVisit.id}
        />
      )}

      {orderVisit && (
        <OnBehalfPrimaryOrderDialog
          open={!!orderVisit}
          onOpenChange={(o) => { if (!o) setOrderVisit(null); }}
          distributorId={orderVisit.distributor_id}
          distributorName={orderVisit.distributor_name}
          visitId={orderVisit.id}
          onPlaced={() => { refresh(); onChanged?.(); }}
        />
      )}
    </>
  );
}
