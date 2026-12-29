import interRegularUrl from "./fonts/Inter-Regular.ttf?url";
import interSemiBoldUrl from "./fonts/Inter-SemiBold.ttf?url";
import interBoldUrl from "./fonts/Inter-Bold.ttf?url";
import loraBoldUrl from "./fonts/Lora-Bold.ttf?url";
import type { ReportFonts } from "./renderSalesReportPdf";
import type { SalesReport } from "./types";

let fontsPromise: Promise<ReportFonts> | null = null;

async function fontBase64(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load report font (${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Loads the report fonts once per session. */
export function loadReportFonts(): Promise<ReportFonts> {
  if (!fontsPromise) {
    fontsPromise = Promise.all([
      fontBase64(interRegularUrl),
      fontBase64(interSemiBoldUrl),
      fontBase64(interBoldUrl),
      fontBase64(loraBoldUrl),
    ]).then(([regular, semibold, bold, serifBold]) => ({ regular, semibold, bold, serifBold }));
    fontsPromise.catch(() => {
      fontsPromise = null;
    });
  }
  return fontsPromise;
}

/** Renders the report and saves it (browser download, or the device's
 * Documents folder in the native app via the shared file downloader). */
export async function downloadSalesReport(report: SalesReport): Promise<boolean> {
  const [{ renderSalesReportPdf }, { downloadPDF }, fonts] = await Promise.all([
    import("./renderSalesReportPdf"),
    import("@/utils/fileDownloader"),
    loadReportFonts(),
  ]);
  const doc = renderSalesReportPdf(report, fonts);
  const blob = doc.output("blob");
  return downloadPDF(blob, report.fileName || "Sales-Review.pdf");
}
