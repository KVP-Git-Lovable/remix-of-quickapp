import { useState } from "react";
import { Download, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { SalesReport } from "../../report/types";

/** Chat card for a generated sales report, with a "Download PDF" button. */
export function ReportCard({ report }: { report: SalesReport }) {
  const [busy, setBusy] = useState(false);

  const onDownload = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { downloadSalesReport } = await import("../../report/downloadSalesReport");
      await downloadSalesReport(report);
    } catch (err) {
      console.error("[copilot] report pdf", err);
      toast.error("Couldn't create the PDF. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const highlights = report.kpis.slice(0, 4);

  return (
    <div className="not-prose mt-3 rounded-xl border border-border bg-card overflow-hidden">
      <div className="flex items-start gap-3 px-4 py-3 bg-[#F6F4EF] dark:bg-muted border-b border-border">
        <div className="mt-0.5 rounded-lg bg-[#1B2340] p-2 text-white">
          <FileText className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-[#5B5BD6]">
            {(report.company || "QuickApp")} · PDF report
          </p>
          <p className="font-semibold text-sm text-foreground leading-snug">{report.title}</p>
          <p className="text-xs text-muted-foreground truncate">
            {report.periodLine.replace(/^Period:\s*/, "")} · {report.scopeLabel}
          </p>
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border">
        {highlights.map((k) => (
          <div key={k.label} className="bg-card px-3 py-2">
            <p className="text-sm font-bold text-foreground">{k.value}</p>
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{k.label}</p>
            <p
              className={
                "text-[11px] " +
                (k.tone === "good" ? "text-emerald-700" : k.tone === "bad" ? "text-red-700" : "text-muted-foreground")
              }
            >
              {k.note}
            </p>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2 px-4 py-2.5">
        <p className="text-xs text-muted-foreground">
          {report.sections.length} sections · {report.fileName}
        </p>
        <Button size="sm" onClick={onDownload} disabled={busy} className="shrink-0">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          Download PDF
        </Button>
      </div>
    </div>
  );
}
