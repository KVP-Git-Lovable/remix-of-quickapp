import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";

import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { IndianRupee, Camera } from "lucide-react";
import { CameraCapture } from "./CameraCapture";

/** One open credit invoice, as get_retailer_open_invoices returns it. */
interface OpenInvoice {
  order_id: string;
  invoice_number: string | null;
  invoice_date: string | null;
  total_amount: number | null;
  paid_amount: number | null;
  outstanding: number | null;
  days_old: number | null;
}

/** "10 Jan 2026" -- the rep is matching this against a paper invoice, so the
 *  year matters as much as the day. */
const invoiceDate = (d: string | null) =>
  d
    ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
    : "no date";

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

interface PaymentMarkingModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  retailerId: string;
  currentPendingAmount: number;
  onPaymentMarked: (newPendingAmount: number) => void;
}

export const PaymentMarkingModal = ({
  open,
  onOpenChange,
  retailerId,
  currentPendingAmount,
  onPaymentMarked
}: PaymentMarkingModalProps) => {
  const [paymentAmount, setPaymentAmount] = useState<string>("");
  const [loading, setLoading] = useState(false);
  // A payment can arrive in more than one mode at once -- 1000 by UPI and 200
  // in cash is one payment, not two. The modes are a set, and each carries its
  // own amount once there is more than one.
  const [selectedMethods, setSelectedMethods] = useState<string[]>(["cash"]);
  const [legAmounts, setLegAmounts] = useState<Record<string, string>>({});
  const isSplit = selectedMethods.length > 1;
  // Everything that only makes sense for a single mode (the proof photo and its
  // labels) still reads one method: the first one chosen.
  const paymentMethod = selectedMethods[0] ?? "cash";
  const [openInvoices, setOpenInvoices] = useState<OpenInvoice[]>([]);
  /* Which invoices this money is against. "auto" is the default and settles the
     oldest invoice first; "pick" lets the rep say, because a shop often pays
     against one specific bill and refuses the older ones. `picked` is ordered:
     the money goes to the invoices in the order they were ticked. */
  const [allocMode, setAllocMode] = useState<"auto" | "pick">("auto");
  const [picked, setPicked] = useState<string[]>([]);
  const [pickAmounts, setPickAmounts] = useState<Record<string, string>>({});
  const [cameraOpen, setCameraOpen] = useState(false);
  const [capturedProof, setCapturedProof] = useState<Blob | null>(null);
  const [proofPreview, setProofPreview] = useState<string | null>(null);

  /* The rep picks from these, so they carry the invoice's own number and date
     rather than the order's: an edited order keeps its old invoice row as
     'superseded', and showing that number would have them matching a bill that
     no longer stands. Oldest first, which is also the order the money is
     applied in when nothing is picked. */
  useEffect(() => {
    if (!open || !retailerId) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await (supabase as any).rpc("get_retailer_open_invoices", {
        p_retailer_id: retailerId,
      });
      if (cancelled) return;
      if (error) {
        // Non-fatal: the payment itself still works, the rep just loses the preview.
        console.error("Could not load open invoices", error);
        setOpenInvoices([]);
        return;
      }
      setOpenInvoices((data as unknown as OpenInvoice[]) ?? []);
    })();
    return () => { cancelled = true; };
  }, [open, retailerId]);

  const togglePick = (orderId: string) => {
    setPicked(prev =>
      prev.includes(orderId) ? prev.filter(x => x !== orderId) : [...prev, orderId]);
    setPickAmounts(a => {
      const { [orderId]: _drop, ...rest } = a;
      return rest;
    });
  };

  const outstandingOf = (orderId: string) =>
    Number(openInvoices.find(i => i.order_id === orderId)?.outstanding ?? 0);

  /** What the rep typed against the ticked invoices. A blank box means the whole
   *  balance, so it counts as that invoice's full outstanding. */
  const pickedTotal = picked.reduce((sum, id) => {
    const typed = parseFloat(pickAmounts[id] ?? "");
    return sum + (Number.isFinite(typed) && typed > 0 ? typed : outstandingOf(id));
  }, 0);

  const isTargeting = allocMode === "pick" && picked.length > 0;

  /** The selection in the shape the RPC wants, in the order it was ticked.
   *  An empty result means FIFO, which is the server's default. */
  const buildAllocations = (): Array<{ order_id: string; amount?: number }> | null => {
    if (!isTargeting) return null;
    return picked.map(id => {
      const typed = parseFloat(pickAmounts[id] ?? "");
      return Number.isFinite(typed) && typed > 0
        ? { order_id: id, amount: typed }
        : { order_id: id };
    });
  };

  /** Catches the two mistakes the rep can make here before the round trip.
   *  The server refuses both as well -- this just says so sooner. */
  const allocationProblem = (amount: number): string | null => {
    if (!isTargeting) return null;
    for (const id of picked) {
      const typed = parseFloat(pickAmounts[id] ?? "");
      if (!Number.isFinite(typed) || typed <= 0) continue;
      const out = outstandingOf(id);
      const label = openInvoices.find(i => i.order_id === id)?.invoice_number ?? "that invoice";
      if (typed > out) {
        return `${label} has only ${rupees(out)} outstanding, so ${rupees(typed)} cannot go against it.`;
      }
    }
    const typedTotal = picked.reduce((s, id) => {
      const t = parseFloat(pickAmounts[id] ?? "");
      return s + (Number.isFinite(t) && t > 0 ? t : 0);
    }, 0);
    if (typedTotal > amount + 0.01) {
      return `You have put ${rupees(typedTotal)} against invoices but are only collecting ${rupees(amount)}.`;
    }
    return null;
  };

  const handleCameraCapture = async (blob: Blob) => {
    setCapturedProof(blob);
    const preview = URL.createObjectURL(blob);
    setProofPreview(preview);
    setCameraOpen(false);
  };

  /* Uploads to the same place the order-level proof in Cart.tsx uses, and in
     the same shape. This used to write to an "order-documents" bucket that
     does not exist in either project, so the upload threw and every cheque
     collection died on "Failed to mark payment"; cash went through because it
     has no photo. The bucket is private and its policy requires the first
     folder segment to be the uploader's own id, so the path is built that way
     and the stored value is the PATH -- a public URL would 404 here. Readers
     sign it. */
  const uploadPaymentProof = async (): Promise<string | null> => {
    if (!capturedProof) return null;

    const { data: { session } } = await supabase.auth.getSession();
    const uploaderId = session?.user?.id;
    if (!uploaderId) throw new Error("Please sign in again before uploading a payment proof");

    const path = `${uploaderId}/payment-proof-${retailerId}-${Date.now()}.jpg`;
    const { data, error } = await supabase.storage
      .from("expense-bills")
      .upload(path, capturedProof, {
        contentType: capturedProof.type || "image/jpeg",
        upsert: false,
      });

    if (error) {
      console.error("Error uploading payment proof:", error);
      throw error;
    }

    return data.path;
  };

  const PAYMENT_METHODS = [
    { value: "cash", label: "Cash" },
    { value: "cheque", label: "Cheque" },
    { value: "upi", label: "UPI" },
    { value: "neft", label: "NEFT" },
  ];
  // Modes that offer a proof photo. Attaching one is always allowed...
  const PROOF_METHODS = ["cheque", "upi", "neft"];
  // ...but only a cheque is held back until the photo is there. A UPI or NEFT
  // transfer is already evidenced by the transaction itself, so the rep can
  // record it and attach the screenshot or not.
  const PROOF_REQUIRED_METHODS = ["cheque"];
  const requiresProof = selectedMethods.some(m => PROOF_METHODS.includes(m));
  const proofRequired = selectedMethods.some(m => PROOF_REQUIRED_METHODS.includes(m));
  /** The mode the proof photo is for -- the first one that offers one. */
  const proofFor = selectedMethods.find(m => PROOF_METHODS.includes(m)) ?? paymentMethod;

  const legTotal = selectedMethods.reduce(
    (sum, m) => sum + (parseFloat(legAmounts[m] ?? "") || 0), 0);

  /* What the legs have to add up to: the amount typed into Partial, or the
     whole outstanding figure when the rep is taking a full payment. Shown
     while the amounts are entered rather than only on submit. */
  const splitTarget = paymentAmount.trim()
    ? Math.max(0, parseFloat(paymentAmount) || 0)
    : currentPendingAmount;
  const splitGap = Number((legTotal - splitTarget).toFixed(2));
  const splitBalances = !isSplit || (splitTarget > 0 && Math.abs(splitGap) <= 0.01
    && selectedMethods.filter(m => (parseFloat(legAmounts[m] ?? "") || 0) > 0).length >= 2);

  const toggleMethod = (m: string) => {
    setSelectedMethods(prev => {
      if (prev.includes(m)) {
        // Never leave nothing selected -- the last one stays put.
        if (prev.length === 1) return prev;
        const next = prev.filter(x => x !== m);
        setLegAmounts(a => { const { [m]: _drop, ...rest } = a; return rest; });
        return next;
      }
      return [...prev, m];
    });
  };

  // Records the collection + runs FIFO allocation against credit orders.
  /**
   * Records the collection(s) and runs FIFO allocation against credit orders.
   *
   * Single and split go down the same path: one server call that writes every
   * leg and allocates them inside one transaction. Inserting the legs from here
   * instead is how a payment ends up half recorded, with an allocation that
   * never ran against the rest.
   */
  const recordCollectionAndAllocate = async (
    legs: Array<{ method: string; amount: number }>,
    proofUrl: string | null
  ): Promise<{ newPendingAmount: number; allocatedCount: number; unallocated: number }> => {
    const allocations = buildAllocations();
    const { data, error } = await (supabase as any).rpc(
      "record_payment_collection_split",
      {
        p_retailer_id: retailerId,
        p_splits: legs.map(l => ({ method: l.method, amount: l.amount })),
        p_proof_url: proofUrl,
        // Left out when nothing is picked, so the server takes its FIFO default
        // and nothing changes for the order screen or the offline queue.
        ...(allocations ? { p_allocations: allocations } : {}),
      }
    );

    if (error) {
      console.error("[PaymentMarkingModal] split collection failed:", error);
      throw error;
    }

    const result = (data as any) || {};
    return {
      newPendingAmount: Number(result.new_pending_amount ?? 0),
      allocatedCount: Number(result.allocations ?? 0),
      unallocated: Number(result.unallocated_amount ?? 0),
    };
  };

  /** Says where the money went, naming the invoices when the rep chose them. */
  const settledMessage = (allocatedCount: number, unallocated: number) => {
    const names = picked
      .map(id => openInvoices.find(i => i.order_id === id)?.invoice_number)
      .filter(Boolean);
    const head = isTargeting && names.length
      ? `Payment recorded against ${names.join(", ")}.`
      : allocatedCount > 0
        ? `Payment recorded. Settled ${allocatedCount} invoice(s), oldest first.`
        : "Payment recorded.";
    return unallocated > 0.01
      ? `${head} ${rupees(unallocated)} is left as advance.`
      : head;
  };

  /** The chosen modes as legs. One mode takes the whole amount; several split
   *  it by what was typed against each, and must add up to it. */
  const buildLegs = (amount: number): Array<{ method: string; amount: number }> | null => {
    if (!isSplit) return [{ method: paymentMethod, amount }];
    const legs = selectedMethods
      .map(m => ({ method: m, amount: parseFloat(legAmounts[m] ?? "") || 0 }))
      .filter(l => l.amount > 0);
    if (legs.length < 2) {
      toast.error("Enter an amount against at least two modes, or pick just one mode");
      return null;
    }
    // Rounding: amounts are entered to the rupee, so anything beyond a paisa
    // apart is a real mismatch rather than a float artefact.
    if (Math.abs(legs.reduce((t, l) => t + l.amount, 0) - amount) > 0.01) {
      toast.error(
        `The modes add up to ₹${legs.reduce((t, l) => t + l.amount, 0).toLocaleString("en-IN")}, ` +
        `but the payment is ₹${amount.toLocaleString("en-IN")}`
      );
      return null;
    }
    return legs;
  };

  /* A single blanket message is why this took a photograph of a phone to
     diagnose: the rep saw "Failed to mark payment" whether the bucket was
     missing, the session had lapsed or the allocation refused. Say which. */
  const paymentError = (error: unknown) =>
    toast.error(
      `Couldn't record the payment: ${
        (error as any)?.message || 'please try again'
      }`,
    );

  const handleFullPayment = async () => {
    if (proofRequired && !capturedProof) {
      toast.error("Please capture cheque photo");
      return;
    }

    const problem = allocationProblem(currentPendingAmount);
    if (problem) { toast.error(problem); return; }

    setLoading(true);
    try {
      let proofUrl = null;
      if (capturedProof) {
        proofUrl = await uploadPaymentProof();
      }

      /* Always the full outstanding figure, never legTotal. Passing legTotal
         made buildLegs compare the split against itself, so ANY total passed:
         500 cash + 300 UPI against 74,534 pending recorded 800 and told the
         rep "Full payment marked successfully". A full payment has to add up
         to what is owed; anything less is a partial, entered below. */
      const legs = buildLegs(currentPendingAmount);
      if (!legs) { setLoading(false); return; }

      const { newPendingAmount, allocatedCount, unallocated } =
        await recordCollectionAndAllocate(legs, proofUrl);

      toast.success(settledMessage(allocatedCount, unallocated));
      onPaymentMarked(newPendingAmount);
      onOpenChange(false);
      resetForm();
    } catch (error) {
      console.error("Error marking full payment:", error);
      paymentError(error);
    } finally {
      setLoading(false);
    }
  };

  const handleCustomPayment = async () => {
    const amount = parseFloat(paymentAmount);
    
    if (isNaN(amount) || amount <= 0) {
      toast.error("Please enter a valid amount");
      return;
    }

    if (amount > currentPendingAmount) {
      toast.error("Payment amount cannot exceed pending amount");
      return;
    }

    if (proofRequired && !capturedProof) {
      toast.error("Please capture cheque photo");
      return;
    }

    const problem = allocationProblem(amount);
    if (problem) { toast.error(problem); return; }

    setLoading(true);
    try {
      let proofUrl = null;
      if (capturedProof) {
        proofUrl = await uploadPaymentProof();
      }

      const legs = buildLegs(amount);
      if (!legs) { setLoading(false); return; }

      const { newPendingAmount, allocatedCount, unallocated } =
        await recordCollectionAndAllocate(legs, proofUrl);

      toast.success(
        `${rupees(amount)} collected. ${settledMessage(allocatedCount, unallocated)}`
      );
      onPaymentMarked(newPendingAmount);
      onOpenChange(false);
      resetForm();
    } catch (error) {
      console.error("Error marking custom payment:", error);
      paymentError(error);
    } finally {
      setLoading(false);
    }
  };

  const resetForm = () => {
    setPaymentAmount("");
    setSelectedMethods(["cash"]);
    setLegAmounts({});
    setAllocMode("auto");
    setPicked([]);
    setPickAmounts({});
    setCapturedProof(null);
    setProofPreview(null);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Header pinned, body scrolls, Cancel pinned. The dialog is
          position:fixed, so with one long scroller a tall collection -- invoice
          picker, cheque photo, split amounts -- ran off the bottom of the
          screen and took the title with it, leaving the rep scrolling a sheet
          with no heading and no reachable button. pr-12 keeps the title clear
          of the close button, which the primitive pins to the top right. */}
      <DialogContent className="flex max-h-[90vh] w-[95%] flex-col gap-0 overflow-hidden rounded-lg p-0 sm:max-w-md">
        <DialogHeader className="shrink-0 border-b bg-background px-5 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2">
            <IndianRupee className="w-5 h-5" />
            Mark Payment Received
          </DialogTitle>
        </DialogHeader>

        {/* min-h-0, not flex-1: flex-1 sets the basis to 0, so the sheet
            measured itself as header + nothing + footer and collapsed to a
            stub. Sizing to content lets it grow until max-h-[90vh] bites,
            and only then does this pane shrink and scroll -- so a short
            collection stays compact and a long one fills the screen. */}
          <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
          <div className="rounded-lg bg-muted p-4">
            <p className="text-sm text-muted-foreground">Current Pending Amount</p>
            <p className="text-2xl font-bold">₹{currentPendingAmount.toLocaleString()}</p>
          </div>

          {openInvoices.length > 0 && (
            <div className="rounded-lg border">
              <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
                <span className="text-xs font-medium">
                  {openInvoices.length} open invoice{openInvoices.length > 1 ? "s" : ""}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setAllocMode(m => (m === "auto" ? "pick" : "auto"));
                    setPicked([]);
                    setPickAmounts({});
                  }}
                >
                  {allocMode === "auto" ? "Choose invoices" : "Oldest first instead"}
                </Button>
              </div>

              {/* The rule in force, spelled out every time. A rep who cannot see
                  which invoice the money lands on has to trust it blindly, and
                  that is exactly the question that gets asked afterwards. */}
              <p className="border-b bg-muted/40 px-3 py-1.5 text-[11px] leading-snug text-muted-foreground">
                {allocMode === "auto"
                  ? "No invoice chosen, so this money clears the oldest invoice first."
                  : picked.length === 0
                    ? "Tick the invoices this payment is against. Tick none and it clears the oldest invoice first."
                    : `Chosen invoices take ${rupees(pickedTotal)}. Anything left over clears the oldest invoice first.`}
              </p>

              <div className="max-h-56 overflow-y-auto">
                {openInvoices.map((inv) => {
                  const isPicked = picked.includes(inv.order_id);
                  const out = Number(inv.outstanding || 0);
                  return (
                    <div
                      key={inv.order_id}
                      className={`flex items-center gap-2 border-b px-3 py-2 last:border-b-0${
                        isPicked ? " bg-primary/5" : ""}`}
                    >
                      {allocMode === "pick" && (
                        <Checkbox
                          checked={isPicked}
                          onCheckedChange={() => togglePick(inv.order_id)}
                          aria-label={`Pay against invoice ${inv.invoice_number ?? ""}`}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-xs">
                          {inv.invoice_number ?? inv.order_id.slice(0, 8)}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {invoiceDate(inv.invoice_date)}
                          {Number(inv.days_old || 0) > 0
                            ? ` · ${inv.days_old} day${Number(inv.days_old) === 1 ? "" : "s"} old`
                            : ""}
                        </div>
                      </div>
                      {allocMode === "pick" && isPicked ? (
                        <div className="shrink-0 text-right">
                          <Input
                            type="number"
                            inputMode="decimal"
                            className="h-8 w-24 text-right"
                            placeholder="Full"
                            value={pickAmounts[inv.order_id] ?? ""}
                            onChange={e =>
                              setPickAmounts(a => ({ ...a, [inv.order_id]: e.target.value }))}
                          />
                          <div className="mt-0.5 text-[10px] text-muted-foreground">
                            of {rupees(out)}
                          </div>
                        </div>
                      ) : (
                        <span className="shrink-0 text-sm tabular-nums">{rupees(out)}</span>
                      )}
                    </div>
                  );
                })}
              </div>

              {isTargeting && (
                <div className="space-y-1 border-t bg-muted/30 px-3 py-2 text-[12px]">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">
                      Against {picked.length} invoice{picked.length > 1 ? "s" : ""}
                    </span>
                    <span className="font-medium tabular-nums">{rupees(pickedTotal)}</span>
                  </div>
                  {/* Blank boxes mean "the whole balance", so this is a
                      reminder, not an error -- the server applies only as much
                      as was actually collected. */}
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    Leave a box empty to clear that invoice in full. The order
                    you tick them in is the order the money is applied in.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Payment Method Selection */}
          <div className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <Label>Payment Method</Label>
              <span className="text-[11px] text-muted-foreground">
                Tap more than one to split
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {PAYMENT_METHODS.map(m => (
                <Button
                  key={m.value}
                  type="button"
                  variant={selectedMethods.includes(m.value) ? "default" : "outline"}
                  className="w-full h-auto py-3 whitespace-normal leading-tight text-center"
                  onClick={() => toggleMethod(m.value)}
                  aria-pressed={selectedMethods.includes(m.value)}
                >
                  {m.label}
                </Button>
              ))}
            </div>

            {isSplit && (
              <div className="space-y-2 rounded-lg border p-3">
                <p className="text-[12px] text-muted-foreground">
                  How much came in by each mode.
                </p>
                {selectedMethods.map(m => (
                  <div key={m} className="flex items-center gap-2">
                    <span className="w-20 shrink-0 text-[13px]">
                      {PAYMENT_METHODS.find(x => x.value === m)?.label ?? m}
                    </span>
                    <Input
                      type="number"
                      inputMode="decimal"
                      className="h-9"
                      placeholder="0"
                      value={legAmounts[m] ?? ""}
                      onChange={e => setLegAmounts(a => ({ ...a, [m]: e.target.value }))}
                    />
                  </div>
                ))}
                <div className="flex items-center justify-between border-t pt-2 text-[13px]">
                  <span className="text-muted-foreground">Total</span>
                  <span className={`font-semibold tabular-nums${
                    splitTarget > 0 && Math.abs(splitGap) > 0.01 ? " text-destructive" : ""}`}>
                    ₹{legTotal.toLocaleString("en-IN")}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-muted-foreground">
                    {paymentAmount.trim() ? "Paying now" : "Outstanding"}
                  </span>
                  <span className="tabular-nums">₹{splitTarget.toLocaleString("en-IN")}</span>
                </div>
                {/* Named in rupees, because "they do not match" leaves the rep
                    doing the subtraction standing in a shop. */}
                {splitTarget > 0 && Math.abs(splitGap) > 0.01 && (
                  <p className="rounded bg-destructive/10 px-2 py-1 text-[12px] font-medium text-destructive">
                    {splitGap > 0
                      ? `₹${splitGap.toLocaleString("en-IN")} too much — the modes add up to more than you are collecting.`
                      : `₹${Math.abs(splitGap).toLocaleString("en-IN")} still to go — the modes must add up to ₹${splitTarget.toLocaleString("en-IN")}.`}
                  </p>
                )}
                {splitTarget > 0 && Math.abs(splitGap) <= 0.01 && (
                  <p className="text-[12px] font-medium text-emerald-600">Balances.</p>
                )}
              </div>
            )}
          </div>

          {/* Camera Capture for Cheque/UPI/NEFT */}
          {requiresProof && (
            <div className="space-y-2">
              <Label>
                {proofFor === "cheque" ? "Cheque Photo" : proofFor === "upi" ? "UPI Screenshot" : "NEFT Proof"}
                {!proofRequired && <span className="ml-1 font-normal text-muted-foreground">(optional)</span>}
              </Label>
              {proofPreview ? (
                <div className="space-y-2">
                  <img
                    src={proofPreview}
                    alt="Payment proof preview"
                    className="w-full h-48 object-cover rounded-lg border"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setCameraOpen(true)}
                    className="w-full"
                  >
                    <Camera className="w-4 h-4 mr-2" />
                    Retake Photo
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCameraOpen(true)}
                  className="w-full"
                >
                  <Camera className="w-4 h-4 mr-2" />
                  Capture {proofFor === "cheque" ? "Cheque" : proofFor === "upi" ? "UPI" : "NEFT"} Photo
                </Button>
              )}
            </div>
          )}

          <div className="space-y-2">
            <Button
              onClick={handleFullPayment}
              disabled={loading || currentPendingAmount === 0 || !splitBalances}
              className="w-full"
              size="lg"
            >
              Received Full Payment
            </Button>

            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-background px-2 text-muted-foreground">Or</span>
              </div>
            </div>

            <div className="space-y-3">
              <Label htmlFor="payment-amount">Partial Payment Amount</Label>
              <Input
                id="payment-amount"
                type="number"
                placeholder="Enter amount"
                value={paymentAmount}
                onChange={(e) => setPaymentAmount(e.target.value)}
                min="0"
                max={currentPendingAmount}
                step="0.01"
              />
              
              {paymentAmount && parseFloat(paymentAmount) > 0 && (
                <div className="bg-muted/50 p-3 rounded-lg space-y-1 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Paying Now:</span>
                    <span className="font-semibold">₹{parseFloat(paymentAmount).toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Remaining Pending:</span>
                    <span className="font-semibold text-orange-600">
                      ₹{(currentPendingAmount - parseFloat(paymentAmount)).toLocaleString()}
                    </span>
                  </div>
                </div>
              )}

              <Button
                onClick={handleCustomPayment}
                disabled={loading || !paymentAmount || currentPendingAmount === 0 || !splitBalances}
                variant="outline"
                className="w-full"
              >
                Mark Partial Payment
              </Button>
            </div>
          </div>
        </div>

        <CameraCapture
          isOpen={cameraOpen}
          onClose={() => setCameraOpen(false)}
          onCapture={handleCameraCapture}
          title={`Capture ${proofFor === "cheque" ? "Cheque" : proofFor === "upi" ? "UPI" : "NEFT"} Photo`}
          description={`Take a clear photo of the ${proofFor === "cheque" ? "cheque" : proofFor === "upi" ? "UPI transaction" : "NEFT transfer proof"}`}
        />

        <DialogFooter className="shrink-0 border-t bg-background px-5 py-3">
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={loading}
          >
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
