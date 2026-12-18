import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseReportBlocks } from "./parseReport";
import { renderSalesReportPdf } from "./renderSalesReportPdf";
import type { SalesReport } from "./types";

const font = (n: string) => readFileSync(resolve(__dirname, "fonts", `${n}.ttf`)).toString("base64");
const fonts = { regular: font("Inter-Regular"), semibold: font("Inter-SemiBold"), bold: font("Inter-Bold"), serifBold: font("Lora-Bold") };

const report: SalesReport = {
  kind: "sales_report",
  version: 1,
  company: "Acme",
  title: "Monthly Sales Review — November 2026",
  subtitle: "Every salesperson against their own trailing 3-month average.",
  scopeLabel: "Team",
  sourceLine: "Source: live app data",
  periodLine: "Period: 1 Nov – 30 Nov 2026",
  baselineLine: "Baseline: avg of 3 completed months",
  generatedAt: "2026-12-17T09:00:00Z",
  fileName: "Monthly-Sales-Review-2026-11-01-to-2026-11-30.pdf",
  kpis: [{ value: "₹6.61L", label: "Revenue", note: "−5% · avg ₹6.98L", tone: "bad" }],
  callouts: [{ tone: "bad", title: "Read carefully", lines: ["**Revenue is down** against the baseline."] }],
  sections: [{
    title: "Volume & Revenue by Salesperson",
    tables: [{
      columns: [{ label: "Salesperson" }, { label: "Revenue", align: "right" }, { label: "Strike rate", align: "right" }],
      rows: Array.from({ length: 60 }, (_, i) => [
        { t: `Rep ${i}`, bold: true },
        { t: "", sub: "₹1,000 vs ₹900", bar: 0.5, bar2: 0.4, tone: "good" },
        { t: "41%", pill: true, tone: "warn" },
      ]),
    }],
  }],
};

describe("copilot sales report", () => {
  it("splits markdown from an embedded report block", () => {
    const content = `Here's your report.\n\n\`\`\`copilot-report\n${JSON.stringify(report)}\n\`\`\``;
    const parsed = parseReportBlocks(content);
    expect(parsed.markdown).toBe("Here's your report.");
    expect(parsed.reports).toHaveLength(1);
    expect(parsed.reports[0].title).toBe(report.title);
  });

  it("leaves ordinary messages alone and ignores malformed blocks", () => {
    expect(parseReportBlocks("| a | b |\n|---|---|\n| 1 | 2 |").reports).toHaveLength(0);
    const bad = parseReportBlocks("Hi\n\n```copilot-report\n{not json\n```");
    expect(bad.reports).toHaveLength(0);
    expect(bad.markdown).toBe("Hi");
  });

  it("renders a multi-page A4 PDF with the rupee glyph", () => {
    const doc = renderSalesReportPdf(report, fonts);
    expect(doc.getNumberOfPages()).toBeGreaterThan(1);
    const bytes = doc.output();
    expect(bytes.startsWith("%PDF-")).toBe(true);
  });
});
