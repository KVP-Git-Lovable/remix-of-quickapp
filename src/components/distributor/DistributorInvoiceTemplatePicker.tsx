import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Check, Download, Eye } from "lucide-react";
import InvoicePreview from "@/components/invoice/InvoicePreview";
import { getInvoiceDisplaySettingsMap, DisplaySettingsMap } from "@/hooks/useInvoiceDisplaySettings";
import { useSignedUrl } from "@/hooks/useSignedUrl";
import { stateLabel } from "@/lib/indianStates";
import { renderInvoicePreviewToPdfBlob } from "@/utils/renderInvoicePreviewPdf";
// Shared downloader: it routes through the native file APIs inside the
// Android build instead of a browser-only anchor click.
import { downloadPDF } from "@/utils/fileDownloader";

/**
 * Which of the four designs a distributor's own invoices print on.
 *
 * A distributor that bills under its own name had no say in this at all --
 * `companies.invoice_template` governed every invoice in the system, so a
 * distributor's bill came out on whatever the admin had picked. They also had
 * no way to see what their bill looked like before a shop received one.
 *
 * The preview is deliberately fed from THIS distributor's row rather than the
 * company's, and through the same `InvoicePreview` the admin uses, so what
 * they see here is their own name, GST, state, bank and logo in the real
 * layout -- not a generic mock-up that could drift from the printed article.
 */

type TemplateId = "template1" | "template2" | "template3" | "template4";

const TEMPLATES: { id: TemplateId; name: string; description: string; swatch: string }[] = [
  {
    id: "template4",
    name: "Green Accent Professional",
    description: "Dark header with green totals. The company default — safest choice if you are unsure.",
    swatch: "bg-gradient-to-r from-gray-800 via-gray-800 to-green-600",
  },
  {
    id: "template3",
    name: "Classic Mono",
    description: "Plain black and white. Prints cleanly on any printer and photocopies well.",
    swatch: "bg-gradient-to-r from-gray-800 to-gray-600",
  },
  {
    id: "template1",
    name: "Blue Professional",
    description: "Blue and cyan header with a light tinted body.",
    swatch: "bg-gradient-to-r from-blue-400 to-cyan-400",
  },
  {
    id: "template2",
    name: "Purple Modern",
    description: "Purple and pink header with a light tinted body.",
    swatch: "bg-gradient-to-r from-purple-400 to-pink-400",
  },
];

/**
 * Stand-in lines, so the preview shows a filled table rather than an empty one.
 * `gst_percentage` is set because the preview computes CGST/SGST from the line
 * the way a real one does -- leave it off and the tax rows all read zero, which
 * would show a bill that cannot occur.
 */
const SAMPLE_CART = [
  { id: "1", product_name: "GOLD 1KG", quantity: 10, unit: "KG", rate: 323.81, total: 3238.1, gst_percentage: 5 },
  { id: "2", product_name: "DAKSHIN GOLD Horeca 5Kg", quantity: 5, unit: "KG", rate: 219.05, total: 1095.25, gst_percentage: 5 },
  { id: "3", product_name: "RL POUCH 250G", quantity: 4, unit: "KG", rate: 304.76, total: 1219.04, gst_percentage: 5 },
];

const SAMPLE_RETAILER = {
  name: "Sample Retailer Store",
  address: "123 Main Road, Market Area",
  phone: "9876543210",
  gst_number: "",
};

interface Props {
  distributorId: string;
  readOnly?: boolean;
}

export default function DistributorInvoiceTemplatePicker({ distributorId, readOnly = false }: Props) {
  const [selected, setSelected] = useState<TemplateId>("template4");
  const [saved, setSaved] = useState<TemplateId>("template4");
  const [dist, setDist] = useState<any>(null);
  const [preview, setPreview] = useState<TemplateId | null>(null);
  const [display, setDisplay] = useState<DisplaySettingsMap>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);

  // Branding images are stored as storage URLs, so they have to be resolved
  // the same way the profile card does it rather than used raw.
  const signedLogo = useSignedUrl(dist?.logo_url || "");
  const signedQr = useSignedUrl(dist?.qr_code_url || "");

  const load = useCallback(async () => {
    const [{ data }, settings] = await Promise.all([
      supabase.from("distributors").select("*").eq("id", distributorId).maybeSingle(),
      getInvoiceDisplaySettingsMap(),
    ]);
    setDisplay(settings);
    if (data) {
      const d = data as any;
      setDist(d);
      const t = (d.invoice_template as TemplateId) || "template4";
      setSelected(t);
      setSaved(t);
    }
    setLoading(false);
  }, [distributorId]);

  useEffect(() => { load(); }, [load]);

  const save = async () => {
    setSaving(true);
    // `.select()` so an UPDATE that RLS filters down to zero rows is caught:
    // without it PostgREST returns no error and the save looks like it worked.
    const { data: rows, error } = await supabase
      .from("distributors")
      .update({ invoice_template: selected, updated_at: new Date().toISOString() })
      .eq("id", distributorId)
      .select("id");
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    if (!rows || rows.length === 0) {
      toast.error("Not saved - your account cannot change this distributor's settings.");
      return;
    }
    setSaved(selected);
    toast.success("Invoice design saved");
  };

  /**
   * Download exactly what the dialog is showing. It goes through the shared
   * renderer, which mounts the SAME InvoicePreview off-screen and rasterises
   * it, so the PDF is a copy of the preview rather than a second layout that
   * could drift from it. Sample lines are marked in the filename so a
   * specimen is never mistaken for a real bill.
   */
  const download = async () => {
    if (!preview || !companyForPreview) return;
    setDownloading(true);
    try {
      const blob = await renderInvoicePreviewToPdfBlob({
        company: companyForPreview,
        retailer: SAMPLE_RETAILER,
        cartItems: SAMPLE_CART,
        orderId: "INV2026-00000",
        displaySettings: display,
        templateStyle: preview,
      });
      const safeName = (dist?.name || "invoice").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
      await downloadPDF(blob, `${safeName}-${preview}-sample.pdf`);
    } catch (e: any) {
      console.error("Invoice preview download failed:", e);
      toast.error(e?.message || "Could not build the PDF");
    } finally {
      setDownloading(false);
    }
  };

  /**
   * The distributor as the invoice's "company". Same read-through the profile
   * form uses, so a state captured at onboarding shows here too rather than
   * printing blank.
   */
  const companyForPreview = dist
    ? {
        name: dist.name,
        address: dist.billing_address || dist.address || "",
        contact_phone: dist.phone || "",
        email: dist.email || "",
        gstin: dist.gst_number || "",
        state: stateLabel(dist.state || dist.billing_state, dist.gst_number),
        bank_name: dist.bank_name || "",
        bank_account: dist.bank_account || "",
        ifsc: dist.ifsc || "",
        account_holder_name: dist.account_holder_name || dist.name,
        qr_upi: dist.qr_upi || "",
        // Without this the payment block prints the UPI id but no QR, which is
        // the one part of the bill a retailer actually scans.
        qr_code_url: signedQr || "",
        logo_url: signedLogo || "",
        terms_conditions: dist.terms_conditions || "",
      }
    : null;

  if (loading) return null;

  const dirty = selected !== saved;

  return (
    <div className="border-t pt-4 mt-4">
      <h3 className="text-lg font-semibold">Invoice Design</h3>
      <p className="text-xs text-muted-foreground mb-4">
        Pick the layout your invoices print on. Preview shows your own name, GST, bank and
        logo in the real layout, with sample lines.
      </p>

      <RadioGroup
        value={selected}
        onValueChange={(v) => !readOnly && setSelected(v as TemplateId)}
        className="grid grid-cols-1 sm:grid-cols-2 gap-3"
      >
        {TEMPLATES.map((t) => (
          <div
            key={t.id}
            className={`relative rounded-lg border p-3 transition-colors ${
              selected === t.id ? "border-primary bg-primary/5" : "hover:bg-muted/40"
            }`}
          >
            <div className={`h-1.5 w-full rounded-full mb-3 ${t.swatch}`} />
            <div className="flex items-start gap-2">
              <RadioGroupItem value={t.id} id={`tpl-${t.id}`} disabled={readOnly} className="mt-1" />
              <div className="min-w-0 flex-1">
                <Label htmlFor={`tpl-${t.id}`} className={readOnly ? "" : "cursor-pointer"}>
                  <span className="flex items-center gap-1.5 font-medium text-sm">
                    {t.name}
                    {saved === t.id && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                  </span>
                  <span className="block text-xs text-muted-foreground mt-1 leading-snug">
                    {t.description}
                  </span>
                </Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2 h-7 text-xs"
                  onClick={(e) => { e.preventDefault(); setPreview(t.id); }}
                >
                  <Eye className="h-3.5 w-3.5 mr-1.5" />
                  Preview invoice
                </Button>
              </div>
            </div>
          </div>
        ))}
      </RadioGroup>

      {!readOnly && (
        <Button type="button" onClick={save} disabled={saving || !dirty} className="mt-4">
          {saving ? "Saving..." : dirty ? "Save invoice design" : "Saved"}
        </Button>
      )}

      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
          {/* The invoice is a full page inside a scrolling dialog, so actions
              placed after it sit below the fold and are easy to miss. They
              stay pinned to the top instead, visible the moment it opens. */}
          <DialogHeader className="sticky top-0 z-10 bg-background pb-3 pr-8 border-b">
            <DialogTitle>
              {TEMPLATES.find((t) => t.id === preview)?.name} — preview
            </DialogTitle>
            {preview && companyForPreview && (
              <div className="flex flex-wrap gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={download} disabled={downloading}>
                  <Download className="h-4 w-4 mr-2" />
                  {downloading ? "Preparing PDF..." : "Download this invoice"}
                </Button>
                {!readOnly && preview !== selected && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => { setSelected(preview); setPreview(null); }}
                  >
                    Use this design
                  </Button>
                )}
              </div>
            )}
          </DialogHeader>
          {preview && !companyForPreview && (
            <p className="text-sm text-muted-foreground py-8 text-center">
              Could not read this distributor's details, so there is nothing to
              preview. Reload the page and try again.
            </p>
          )}
          {preview && companyForPreview && (
            <>
              <div className="mt-2">
                <InvoicePreview
                  company={companyForPreview}
                  retailer={SAMPLE_RETAILER}
                  cartItems={SAMPLE_CART}
                  orderId="INV2026-00000"
                  templateStyle={preview}
                  displaySettings={display}
                />
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
