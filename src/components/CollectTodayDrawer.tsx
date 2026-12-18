import { useCallback, useEffect, useMemo, useState } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { PaymentMarkingModal } from "@/components/PaymentMarkingModal";
import { IndianRupee, Loader2, Phone } from "lucide-react";

/** One shop on today's round that still owes money.
 *  Shape of public.get_collection_worklist(). */
interface WorklistRow {
  retailer_id: string;
  retailer_name: string;
  beat_name: string | null;
  phone: string | null;
  pending_amount: number | null;
  visit_status: string | null;
  open_invoices: number | null;
  oldest_invoice_on: string | null;
}

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** The day being looked at, yyyy-mm-dd. */
  date: string;
  /** Whose round. Left out, the server uses the signed-in rep. */
  userId?: string | null;
  /** Fired after money is recorded, so the caller can refresh its own totals. */
  onCollected?: () => void;
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

const dayMonth = (d: string | null) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "";

const daysOld = (d: string | null) => {
  if (!d) return 0;
  const ms = Date.now() - new Date(d).getTime();
  return Math.max(0, Math.floor(ms / 86400000));
};

export function CollectTodayDrawer({ open, onOpenChange, date, userId, onCollected }: Props) {
  const [rows, setRows] = useState<WorklistRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [collectFrom, setCollectFrom] = useState<WorklistRow | null>(null);

  /* Every figure on this screen comes from get_collection_worklist, which reads
     retailers.pending_amount - the same column the retailer card and the All
     Pending Payments page read. Adding up orders here instead is how two
     screens end up disagreeing about what one shop owes. */
  const load = useCallback(async () => {
    if (!date) return;
    setLoading(true);
    try {
      const { data, error } = await (supabase as any).rpc("get_collection_worklist", {
        p_date: date,
        ...(userId ? { p_user_id: userId } : {}),
      });
      if (error) throw error;
      setRows((data as WorklistRow[]) ?? []);
    } catch (e) {
      console.error("[CollectTodayDrawer] could not load the collection list", e);
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [date, userId]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const total = useMemo(
    () => rows.reduce((s, r) => s + Number(r.pending_amount || 0), 0),
    [rows]
  );

  /* The row is dropped once the shop is square, otherwise it keeps what is
     still owed - so the drawer and the tile behind it stay in step without a
     second round trip. */
  const applyCollection = (retailerId: string, newPending: number) => {
    setRows(prev =>
      prev
        .map(r => (r.retailer_id === retailerId ? { ...r, pending_amount: newPending } : r))
        .filter(r => Number(r.pending_amount || 0) > 0)
    );
    setCollectFrom(null);
    onCollected?.();
  };

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
          <SheetHeader className="shrink-0 border-b bg-background px-5 py-4 pr-12">
            <SheetTitle className="text-left">To collect on this round</SheetTitle>
            <p className="text-left text-xs text-muted-foreground">
              Only the shops planned for {dayMonth(date)} that still owe money.
            </p>
          </SheetHeader>

          <div className="shrink-0 border-b bg-muted/40 px-5 py-3">
            <div className="flex items-baseline justify-between">
              <span className="text-sm text-muted-foreground">
                {rows.length} shop{rows.length === 1 ? "" : "s"}
              </span>
              <span className="text-2xl font-bold tabular-nums text-destructive">{rupees(total)}</span>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading
              </div>
            ) : rows.length === 0 ? (
              <div className="px-5 py-16 text-center">
                <p className="font-medium">Nothing to collect</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  No shop on this round has an outstanding balance.
                </p>
              </div>
            ) : (
              rows.map(r => (
                <div key={r.retailer_id} className="border-b px-5 py-3 last:border-b-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{r.retailer_name}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                        <span>{r.beat_name || "Unassigned"}</span>
                        {Number(r.open_invoices || 0) > 0 && (
                          <span>
                            · {r.open_invoices} open invoice{Number(r.open_invoices) === 1 ? "" : "s"}
                          </span>
                        )}
                        {r.oldest_invoice_on && (
                          <span>· oldest {daysOld(r.oldest_invoice_on)} days</span>
                        )}
                        {r.visit_status && (
                          <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal">
                            {r.visit_status}
                          </Badge>
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="font-semibold tabular-nums text-destructive">
                        {rupees(Number(r.pending_amount || 0))}
                      </div>
                    </div>
                  </div>

                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" className="gap-1.5" onClick={() => setCollectFrom(r)}>
                      <IndianRupee className="h-4 w-4" />
                      Collect
                    </Button>
                    {r.phone && (
                      <Button asChild size="sm" variant="outline" className="gap-1.5">
                        <a href={`tel:${r.phone}`}>
                          <Phone className="h-4 w-4" />
                          Call
                        </a>
                      </Button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* The same sheet the home page and the retailer card use, so a collection
          taken here behaves identically - invoice picker, FIFO fallback and all. */}
      {collectFrom && (
        <PaymentMarkingModal
          open={!!collectFrom}
          onOpenChange={v => { if (!v) setCollectFrom(null); }}
          retailerId={collectFrom.retailer_id}
          currentPendingAmount={Number(collectFrom.pending_amount || 0)}
          onPaymentMarked={newPending => applyCollection(collectFrom.retailer_id, newPending)}
        />
      )}
    </>
  );
}
