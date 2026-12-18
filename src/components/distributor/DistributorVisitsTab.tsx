import { useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  CalendarPlus, LogIn, LogOut, ClipboardList, ShoppingCart, MapPin, Info,
} from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { usePermissions } from '@/hooks/usePermissions';
import { useAuth } from '@/hooks/useAuth';
import { CustomFeedbackModal } from '@/modules/feedback/CustomFeedbackModal';
import { OnBehalfPrimaryOrderDialog } from './OnBehalfPrimaryOrderDialog';
import {
  useVisitsForDistributor, useAssignedDistributors,
  scheduleDistributorVisit, checkInDistributorVisit, checkOutDistributorVisit,
  visitIsOpen, type DistributorVisit,
} from '@/hooks/useDistributorVisits';

/**
 * The Visit tab in Distributor Master: schedule a visit, work it, and see the
 * history. A scheduled visit also appears on the user's My Visits page for the
 * day, because both read the same `visits` rows.
 */

const istToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

const fmtDate = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
  });

const fmtTime = (t: string | null) =>
  t ? new Date(t).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—';

const statusTone = (s: string): 'default' | 'secondary' | 'outline' | 'destructive' => {
  if (s === 'productive') return 'default';
  if (s === 'unproductive') return 'destructive';
  if (s === 'in_progress') return 'secondary';
  return 'outline';
};

const statusLabel = (s: string) =>
  ({ planned: 'Planned', in_progress: 'In progress', productive: 'Productive', unproductive: 'Unproductive', cancelled: 'Cancelled' } as Record<string, string>)[s] ?? s;

export function DistributorVisitsTab({
  distributorId, distributorName,
}: {
  distributorId: string;
  distributorName: string;
}) {
  const { user } = useAuth();
  const { can } = usePermissions();
  const { items, loading, refresh } = useVisitsForDistributor(distributorId);
  const { distributors: assigned, loading: assignedLoading } = useAssignedDistributors();

  const [date, setDate] = useState(istToday());
  const [busy, setBusy] = useState(false);
  const [feedbackVisit, setFeedbackVisit] = useState<DistributorVisit | null>(null);
  const [orderVisit, setOrderVisit] = useState<DistributorVisit | null>(null);
  const [ordersByVisit, setOrdersByVisit] = useState<Record<string, { n: number; value: number }>>({});
  const [feedbackByVisit, setFeedbackByVisit] = useState<Record<string, number>>({});

  const mayVisit = can('action_distributor_visit_create', 'create');
  const mayOrder = can('action_primary_order_on_behalf', 'create');
  const isAssigned = assigned.some((d) => d.id === distributorId);

  // What each visit produced, so the history is worth reading.
  useEffect(() => {
    if (!items.length) { setOrdersByVisit({}); setFeedbackByVisit({}); return; }
    const ids = items.map((v) => v.id);
    (async () => {
      const [ordRes, fbRes] = await Promise.all([
        (supabase as any)
          .from('primary_orders')
          .select('on_behalf_visit_id, total_amount')
          .in('on_behalf_visit_id', ids),
        (supabase as any)
          .from('feedback_responses')
          .select('subject_id')
          .eq('module', 'distributor_visit')
          .eq('subject_table', 'visits')
          .in('subject_id', ids),
      ]);

      const o: Record<string, { n: number; value: number }> = {};
      for (const r of ordRes.data ?? []) {
        const k = r.on_behalf_visit_id;
        o[k] = { n: (o[k]?.n ?? 0) + 1, value: (o[k]?.value ?? 0) + Number(r.total_amount ?? 0) };
      }
      setOrdersByVisit(o);

      const f: Record<string, number> = {};
      for (const r of fbRes.data ?? []) f[r.subject_id] = (f[r.subject_id] ?? 0) + 1;
      setFeedbackByVisit(f);
    })();
  }, [items]);

  const myOpenToday = useMemo(
    () => items.find((v) => v.user_id === user?.id && v.planned_date === istToday() && visitIsOpen(v)),
    [items, user?.id],
  );

  const schedule = async () => {
    setBusy(true);
    try {
      await scheduleDistributorVisit(distributorId, date);
      toast.success(`Visit to ${distributorName} scheduled for ${fmtDate(date)}`, {
        description: 'It will show on your My Visits page for that day.',
      });
      refresh();
    } catch (e: any) {
      toast.error(e?.message ?? 'The visit could not be scheduled.', { duration: 8000 });
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try { await fn(); toast.success(ok); refresh(); }
    catch (e: any) { toast.error(e?.message ?? 'That did not go through.'); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <Card className="shadow-card">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <CalendarPlus className="h-4 w-4" />
            Schedule a visit
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {!mayVisit ? (
            <p className="text-sm text-muted-foreground">
              Your profile does not have permission to schedule distributor visits.
            </p>
          ) : !assignedLoading && !isAssigned ? (
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              {distributorName} is not assigned to you, so you cannot schedule a visit to them.
              Distributor assignments are managed in the admin panel.
            </p>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-0">
                <Label className="text-xs">Visit date</Label>
                <Input
                  type="date"
                  className="mt-1 w-44"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </div>
              <Button onClick={schedule} disabled={busy || !date}>
                <CalendarPlus className="mr-1.5 h-4 w-4" />
                Schedule
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {myOpenToday && (
        <Card className="border-primary/30 shadow-card">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <MapPin className="h-4 w-4 text-primary" />
              You are checked in here
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setFeedbackVisit(myOpenToday)}>
              <ClipboardList className="mr-1.5 h-4 w-4" />
              Distributor feedback
            </Button>
            {mayOrder && (
              <Button variant="outline" size="sm" onClick={() => setOrderVisit(myOpenToday)}>
                <ShoppingCart className="mr-1.5 h-4 w-4" />
                Add primary order
              </Button>
            )}
            <Button
              size="sm"
              disabled={busy}
              onClick={() => act(() => checkOutDistributorVisit(myOpenToday.id, 'productive'), 'Checked out')}
            >
              <LogOut className="mr-1.5 h-4 w-4" />
              Check out
            </Button>
          </CardContent>
        </Card>
      )}

      <Card className="shadow-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Visit history</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <p className="p-6 text-center text-sm text-muted-foreground">Loading…</p>
          ) : items.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">
              No visits to {distributorName} yet.
            </p>
          ) : (
            <div className="divide-y">
              {items.map((v) => {
                const mine = v.user_id === user?.id;
                const open = visitIsOpen(v);
                const ord = ordersByVisit[v.id];
                const fb = feedbackByVisit[v.id] ?? 0;
                return (
                  <div key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{fmtDate(v.planned_date)}</span>
                        <Badge variant={statusTone(v.status)} className="text-xs">
                          {statusLabel(v.status)}
                        </Badge>
                        {mine && <Badge variant="outline" className="text-xs">You</Badge>}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {v.visited_by && !mine ? `${v.visited_by} · ` : ''}
                        in {fmtTime(v.check_in_time)} · out {fmtTime(v.check_out_time)}
                        {fb > 0 && ` · ${fb} feedback answers`}
                        {ord && ` · ${ord.n} order${ord.n === 1 ? '' : 's'} ₹${ord.value.toLocaleString('en-IN')}`}
                      </p>
                    </div>

                    {mine && v.planned_date === istToday() && !v.check_in_time && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => act(() => checkInDistributorVisit(v.id), 'Checked in')}
                      >
                        <LogIn className="mr-1.5 h-4 w-4" />
                        Check in
                      </Button>
                    )}
                    {mine && !open && v.check_in_time && (
                      <Button size="sm" variant="ghost" onClick={() => setFeedbackVisit(v)}>
                        <ClipboardList className="mr-1.5 h-4 w-4" />
                        {fb > 0 ? 'View feedback' : 'Add feedback'}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {feedbackVisit && (
        <CustomFeedbackModal
          open={!!feedbackVisit}
          onClose={() => { setFeedbackVisit(null); refresh(); }}
          module="distributor_visit"
          moduleLabel="Distributor Visit"
          subjectTable="visits"
          subjectId={feedbackVisit.id}
          subjectName={`${distributorName} · ${fmtDate(feedbackVisit.planned_date)}`}
          visitId={feedbackVisit.id}
        />
      )}

      {orderVisit && (
        <OnBehalfPrimaryOrderDialog
          open={!!orderVisit}
          onOpenChange={(o) => { if (!o) setOrderVisit(null); }}
          distributorId={distributorId}
          distributorName={distributorName}
          visitId={orderVisit.id}
          onPlaced={refresh}
        />
      )}
    </div>
  );
}
