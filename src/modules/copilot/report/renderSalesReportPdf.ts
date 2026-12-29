// Draws a SalesReport as an A4 PDF with jsPDF, in the layout of the
// "Weekly Sales Review" sample: a header card, navy section banners, KPI
// tiles with a coloured left edge, tinted call-out boxes and light tables
// with inline bars and percentage pills.
//
// Pure drawing: fonts come in as base64 TTF strings so this also runs
// outside the browser (see loadReportFonts in downloadSalesReport.ts).
import { jsPDF } from "jspdf";
import type { ReportCallout, ReportCell, ReportKpi, ReportSection, ReportTable, SalesReport, Tone } from "./types";

export interface ReportFonts {
  regular: string;
  semibold: string;
  bold: string;
  serifBold: string;
}

type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

const C = {
  ink: hex("#1C1B19"),
  body: hex("#3F3B36"),
  soft: hex("#6E6862"),
  faint: hex("#9A948C"),
  rule: hex("#E6E2DA"),
  headerFill: hex("#F6F4EF"),
  headerBorder: hex("#E2DDD2"),
  eyebrow: hex("#5B5BD6"),
  navy: hex("#1B2340"),
  white: hex("#FFFFFF"),
  track: hex("#F1EFEA"),
  baseBar: hex("#A39E96"),
  indigoBar: hex("#5B5BD6"),
};

const TONE: Record<Tone, { fg: RGB; bg: RGB; edge: RGB }> = {
  good: { fg: hex("#1E7A46"), bg: hex("#E3F2E8"), edge: hex("#1E7A46") },
  bad: { fg: hex("#B5452A"), bg: hex("#FBE8E1"), edge: hex("#B5452A") },
  warn: { fg: hex("#9A6B12"), bg: hex("#FAF0DA"), edge: hex("#9A7B1C") },
  muted: { fg: hex("#9A948C"), bg: hex("#F1EFEA"), edge: hex("#1E7A46") },
  neutral: { fg: hex("#3F3B36"), bg: hex("#F1EFEA"), edge: hex("#1E7A46") },
};

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 44; // side margin
const TOP = 40;
const BOTTOM = 44;
const CW = PAGE_W - M * 2;

type FontKey = "regular" | "semibold" | "bold" | "serif";

export function renderSalesReportPdf(report: SalesReport, fonts: ReportFonts): jsPDF {
  const doc = new jsPDF({ unit: "pt", format: "a4", compress: true });
  doc.addFileToVFS("Inter-Regular.ttf", fonts.regular);
  doc.addFont("Inter-Regular.ttf", "Inter", "normal");
  doc.addFileToVFS("Inter-SemiBold.ttf", fonts.semibold);
  doc.addFont("Inter-SemiBold.ttf", "InterSemi", "normal");
  doc.addFileToVFS("Inter-Bold.ttf", fonts.bold);
  doc.addFont("Inter-Bold.ttf", "Inter", "bold");
  doc.addFileToVFS("Lora-Bold.ttf", fonts.serifBold);
  doc.addFont("Lora-Bold.ttf", "Lora", "bold");
  doc.setProperties({ title: report.title, subject: report.subtitle, creator: "QuickApp Copilot" });

  let y = TOP;

  const font = (k: FontKey, size: number, color: RGB = C.ink, spacing = 0) => {
    if (k === "regular") doc.setFont("Inter", "normal");
    else if (k === "semibold") doc.setFont("InterSemi", "normal");
    else if (k === "bold") doc.setFont("Inter", "bold");
    else doc.setFont("Lora", "bold");
    doc.setFontSize(size);
    doc.setTextColor(...color);
    doc.setCharSpace(spacing);
  };
  const fill = (c: RGB) => doc.setFillColor(...c);
  const stroke = (c: RGB, w = 0.6) => {
    doc.setDrawColor(...c);
    doc.setLineWidth(w);
  };
  const width = (s: string) => doc.getTextWidth(s);

  const newPage = () => {
    doc.addPage();
    y = TOP;
  };
  const ensure = (h: number) => {
    if (y + h > PAGE_H - BOTTOM) newPage();
  };

  /** Clips text to a width, adding an ellipsis. Uses the current font. */
  const clip = (s: string, w: number) => {
    if (width(s) <= w) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (width(s.slice(0, mid) + "…") <= w) lo = mid;
      else hi = mid - 1;
    }
    return s.slice(0, lo).trimEnd() + "…";
  };

  /** Lays out text with **bold** runs, wrapped to `w`. Returns line count;
   * draws only when `draw` is true. */
  const rich = (text: string, x: number, top: number, w: number, size: number, color: RGB, lead: number, draw: boolean) => {
    const tokens: Array<{ word: string; bold: boolean; space: boolean }> = [];
    text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).forEach((part) => {
      const bold = part.startsWith("**") && part.endsWith("**");
      const raw = bold ? part.slice(2, -2) : part;
      raw.split(/(\s+)/).forEach((w) => {
        if (!w) return;
        if (/^\s+$/.test(w)) tokens.push({ word: " ", bold, space: true });
        else tokens.push({ word: w, bold, space: false });
      });
    });
    let line = 0;
    let cx = 0;
    const baseline = () => top + size + line * lead;
    for (const t of tokens) {
      font(t.bold ? "bold" : "regular", size, color);
      const tw = width(t.word);
      if (t.space) {
        if (cx > 0) cx += tw;
        continue;
      }
      if (cx > 0 && cx + tw > w) {
        line += 1;
        cx = 0;
      }
      if (draw) doc.text(t.word, x + cx, baseline());
      cx += tw;
    }
    return line + 1;
  };

  // ---------------------------------------------------------------- header
  {
    const pad = 22;
    const innerW = CW - pad * 2;
    font("regular", 10.5, C.soft);
    const subLines = doc.splitTextToSize(report.subtitle, innerW) as string[];
    font("serif", 21, C.ink);
    const titleLines = doc.splitTextToSize(report.title, innerW) as string[];
    const meta = [`${report.sourceLine}    ${report.periodLine}`, `${report.baselineLine}    Scope: ${report.scopeLabel}`];
    font("regular", 8.5, C.faint);
    const metaLines = meta.flatMap((m) => doc.splitTextToSize(m, innerW) as string[]);
    const h = pad + 12 + 14 + titleLines.length * 25 + 6 + subLines.length * 15 + 10 + metaLines.length * 13 + pad - 6;
    fill(C.headerFill);
    stroke(C.headerBorder);
    doc.roundedRect(M, y, CW, h, 10, 10, "FD");
    let hy = y + pad + 8;
    const eyebrow = `${(report.company || "QuickApp").toUpperCase()} · QUICKAPP`.replace("QUICKAPP · QUICKAPP", "QUICKAPP");
    font("semibold", 8, C.eyebrow, 0.9);
    doc.text(eyebrow, M + pad, hy);
    hy += 22;
    font("serif", 21, C.ink);
    titleLines.forEach((l) => {
      doc.text(l, M + pad, hy);
      hy += 25;
    });
    hy += 2;
    font("regular", 10.5, C.soft);
    subLines.forEach((l) => {
      doc.text(l, M + pad, hy);
      hy += 15;
    });
    hy += 6;
    font("regular", 8.5, C.faint);
    metaLines.forEach((l) => {
      doc.text(l, M + pad, hy);
      hy += 13;
    });
    y += h + 22;
  }

  // ------------------------------------------------------------- building blocks
  const banner = (title: string, right?: string) => {
    const h = 32;
    fill(C.navy);
    doc.roundedRect(M, y, CW, h, 7, 7, "F");
    font("bold", 11.5, C.white);
    doc.text(clip(title, CW - 160), M + 16, y + 20.5);
    if (right) {
      font("regular", 8, hex("#C9CCD8"), 0.8);
      doc.text(right.toUpperCase(), M + CW - 16, y + 20, { align: "right" });
    }
    y += h + 12;
  };

  const introHeight = (text: string | undefined, size = 8.8) => {
    if (!text) return 0;
    font("regular", size, C.soft);
    return (doc.splitTextToSize(text, CW) as string[]).length * (size + 4.5) + 8;
  };

  /** Column geometry, row height and header height for a table. */
  const tableMetrics = (t: ReportTable) => {
    const PADX = 4;
    const weights = t.columns.map((c) => c.w ?? 1);
    const total = weights.reduce((s, w) => s + w, 0);
    const colW = weights.map((w) => (w / total) * CW);
    const colX = colW.map((_, i) => M + colW.slice(0, i).reduce((s, w) => s + w, 0));
    const hasBars = t.rows.some((r) => r.some((c) => c.bar !== undefined));
    const hasSub = t.rows.some((r) => r.some((c) => c.sub && (c.bar !== undefined || !c.t)));
    const rowH = hasBars && hasSub ? 30 : hasBars ? 26 : 21;
    font("semibold", 6.8, C.soft, 0.55);
    const headLines = t.columns.map((c, i) => doc.splitTextToSize(c.label.toUpperCase(), colW[i] - PADX * 2) as string[]);
    const headH = Math.max(...headLines.map((l) => l.length)) * 8.5 + 10;
    return { colW, colX, rowH, headLines, headH };
  };

  /** Space a table needs so its heading, intro, header and first rows stay together. */
  const tableLeadHeight = (t: ReportTable) => {
    const { rowH, headH } = tableMetrics(t);
    return (t.heading ? 20 : 0) + introHeight(t.intro, 8.6) + headH + rowH * Math.min(3, t.rows.length);
  };

  const intro = (text: string, size = 8.8) => {
    font("regular", size, C.soft);
    const lines = doc.splitTextToSize(text, CW) as string[];
    lines.forEach((l) => {
      doc.text(l, M, y + size);
      y += size + 4.5;
    });
    y += 8;
  };

  const kpiTiles = (kpis: ReportKpi[]) => {
    const cols = 4;
    const gap = 9;
    const tw = (CW - gap * (cols - 1)) / cols;
    for (let i = 0; i < kpis.length; i += cols) {
      const row = kpis.slice(i, i + cols);
      // Measure the tallest tile in this row.
      const heights = row.map((k) => {
        font("regular", 7.2, C.soft);
        const labelLines = (doc.splitTextToSize(k.label.toUpperCase(), tw - 28) as string[]).length;
        font("regular", 7.6, C.soft);
        const noteLines = (doc.splitTextToSize(k.note, tw - 28) as string[]).length;
        return 16 + 20 + 6 + labelLines * 10 + 3 + noteLines * 10.5 + 10;
      });
      const h = Math.max(...heights);
      ensure(h + gap);
      row.forEach((k, j) => {
        const x = M + j * (tw + gap);
        const tone = TONE[k.tone] ?? TONE.neutral;
        fill(C.white);
        stroke(C.rule);
        doc.roundedRect(x, y, tw, h, 6, 6, "FD");
        fill(tone.edge);
        doc.roundedRect(x, y, 3, h, 1.5, 1.5, "F");
        let ty = y + 16 + 15;
        font("bold", 17, C.ink);
        doc.text(clip(k.value, tw - 28), x + 14, ty);
        ty += 13;
        font("regular", 7.2, C.soft, 0.6);
        (doc.splitTextToSize(k.label.toUpperCase(), tw - 28) as string[]).forEach((l) => {
          doc.text(l, x + 14, ty);
          ty += 10;
        });
        ty += 3;
        font("regular", 7.6, k.tone === "good" || k.tone === "bad" || k.tone === "warn" ? tone.fg : C.faint, 0.1);
        (doc.splitTextToSize(k.note, tw - 28) as string[]).forEach((l) => {
          doc.text(l, x + 14, ty);
          ty += 10.5;
        });
      });
      y += h + gap;
    }
    y += 2;
  };

  const callout = (c: ReportCallout) => {
    const tone = TONE[c.tone];
    const pad = 16;
    const w = CW - pad * 2 - 4;
    const size = 9.4;
    const lead = 14;
    const lineCounts = c.lines.map((l) => rich(l, 0, 0, w, size, C.ink, lead, false));
    const h = pad + 10 + 10 + lineCounts.reduce((s, n) => s + n * lead + 5, 0) + pad - 8;
    ensure(h + 10);
    fill(tone.bg);
    doc.roundedRect(M, y, CW, h, 7, 7, "F");
    fill(tone.edge);
    doc.roundedRect(M, y, 3, h, 1.5, 1.5, "F");
    font("semibold", 7.8, tone.fg, 0.8);
    doc.text(c.title.toUpperCase(), M + pad + 4, y + pad + 6);
    let cy = y + pad + 14;
    c.lines.forEach((l, i) => {
      rich(l, M + pad + 4, cy, w, size, C.ink, lead, true);
      cy += lineCounts[i] * lead + 5;
    });
    y += h + 12;
  };

  const table = (t: ReportTable) => {
    ensure(tableLeadHeight(t));
    if (t.heading) {
      font("bold", 11, C.ink);
      doc.text(t.heading, M, y + 11);
      y += 20;
    }
    if (t.intro) intro(t.intro, 8.6);

    const { colW, colX, rowH, headLines, headH } = tableMetrics(t);
    const PADX = 4;

    const drawHeader = () => {
      font("semibold", 6.8, C.soft, 0.55);
      const maxLines = Math.max(...headLines.map((l) => l.length));
      t.columns.forEach((c, i) => {
        const lines = headLines[i];
        lines.forEach((l, k) => {
          const ly = y + 8 + (maxLines - lines.length + k) * 8.5;
          if (c.align === "right") doc.text(l, colX[i] + colW[i] - PADX, ly, { align: "right" });
          else doc.text(l, colX[i] + PADX, ly);
        });
      });
      y += headH;
      stroke(C.rule, 0.7);
      doc.line(M, y - 3, M + CW, y - 3);
    };

    drawHeader();

    for (const row of t.rows) {
      if (y + rowH > PAGE_H - BOTTOM) {
        newPage();
        drawHeader();
      }
      row.forEach((cell, i) => drawCell(cell, colX[i], colW[i], t.columns[i]?.align ?? "left", rowH));
      y += rowH;
      stroke(C.rule, 0.5);
      doc.line(M, y - 1, M + CW, y - 1);
    }
    y += 14;
  };

  const drawCell = (cell: ReportCell, x: number, w: number, align: "left" | "right", rowH: number) => {
    const PADX = 4;
    const right = x + w - PADX;
    const tone = cell.tone ? TONE[cell.tone] : null;
    const textY = y + rowH / 2 + 3;

    if (cell.bar !== undefined) {
      // Bars sit at the top of the cell, value text underneath.
      const bw = Math.min(56, w * 0.6);
      const bx = align === "right" ? right - bw : x + PADX;
      const by = y + 5;
      fill(C.track);
      doc.roundedRect(bx, by, bw, 4, 2, 2, "F");
      const curColor = tone && cell.bar2 !== undefined ? tone.edge : C.indigoBar;
      const len = Math.max(cell.bar > 0 ? 2 : 0, Math.min(1, cell.bar) * bw);
      if (len) {
        fill(curColor);
        doc.roundedRect(bx, by, len, 4, 2, 2, "F");
      }
      if (cell.bar2 !== undefined) {
        const len2 = Math.max(cell.bar2 > 0 ? 2 : 0, Math.min(1, cell.bar2) * bw);
        fill(C.track);
        doc.roundedRect(bx, by + 6, bw, 4, 2, 2, "F");
        if (len2) {
          fill(C.baseBar);
          doc.roundedRect(bx, by + 6, len2, 4, 2, 2, "F");
        }
      }
      const valueY = y + (cell.bar2 !== undefined ? 23 : 19);
      const label = cell.t || cell.sub || "";
      if (cell.t) font("regular", 9, C.ink);
      else font("regular", 7.6, C.soft);
      const s = clip(label, w - PADX * 2);
      if (align === "right") doc.text(s, right, valueY, { align: "right" });
      else doc.text(s, x + PADX, valueY);
      return;
    }

    if (cell.pill) {
      font("semibold", 7.8, tone?.fg ?? C.body);
      const tw = width(cell.t) + 12;
      const px = align === "right" ? right - tw : x + PADX;
      fill(tone?.bg ?? C.track);
      doc.roundedRect(px, textY - 8.5, tw, 12, 6, 6, "F");
      doc.text(cell.t, px + 6, textY);
      return;
    }

    if (cell.bold) font("semibold", 9, C.ink);
    else font("regular", 9, cell.tone ? (cell.tone === "muted" ? C.faint : tone!.fg) : C.ink);
    let main = cell.t;
    let sub = cell.sub ?? "";
    const avail = w - PADX * 2;
    if (sub) {
      // "151 (79%)": the bracketed part is drawn lighter.
      const mainW = width(main + " ");
      font("regular", 8.6, C.faint);
      sub = clip(sub, Math.max(10, avail - mainW));
      const subW = width(sub);
      if (cell.bold) font("semibold", 9, C.ink);
      else font("regular", 9, cell.tone ? (cell.tone === "muted" ? C.faint : tone!.fg) : C.ink);
      main = clip(main, avail - subW - 3);
      const mw = width(main);
      const startX = align === "right" ? right - subW - 3 - mw : x + PADX;
      doc.text(main, startX, textY);
      font("regular", 8.6, C.faint);
      doc.text(sub, startX + mw + 3, textY);
      return;
    }
    const s = clip(main, avail);
    if (align === "right") doc.text(s, right, textY, { align: "right" });
    else doc.text(s, x + PADX, textY);
  };

  const section = (s: ReportSection) => {
    ensure(44 + introHeight(s.intro) + (s.tables[0] ? tableLeadHeight(s.tables[0]) : 60));
    banner(s.title);
    if (s.intro) intro(s.intro);
    s.tables.forEach(table);
    if (s.callout) callout(s.callout);
    y += 8;
  };

  // ------------------------------------------------------------------ body
  banner("At a Glance", "vs baseline average");
  kpiTiles(report.kpis);
  y += 2;
  report.callouts.forEach(callout);
  y += 10;
  report.sections.forEach(section);

  // ---------------------------------------------------------------- footers
  const pages = doc.getNumberOfPages();
  const stamp = new Date(report.generatedAt).toLocaleString("en-IN", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    font("regular", 7.2, C.faint);
    doc.text(`${report.title} · generated by QuickApp Copilot, ${stamp}`, M, PAGE_H - 22);
    doc.text(`Page ${p} of ${pages}`, PAGE_W - M, PAGE_H - 22, { align: "right" });
  }
  doc.setCharSpace(0);
  return doc;
}
