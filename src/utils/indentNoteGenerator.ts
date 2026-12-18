/**
 * The printable indent / stock transfer note.
 *
 * This is the paper that travels with the goods, so it has to answer the
 * driver's and the receiving storekeeper's questions without anyone opening
 * the app: where it came from, where it is going, who to call at each end,
 * what vehicle it is on, and what should be in the load.
 *
 * It deliberately carries no prices. A transfer moves a company's own stock
 * between its own godowns -- there is no sale, so a value on the page would
 * only invite someone to treat it as an invoice.
 */
import { formatBaseQty } from '@/hooks/useStockTransfers';

export interface IndentNoteParty {
  name?: string | null;
  code?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  landmark?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
  formatted_address?: string | null;
  contact_person?: string | null;
  contact_phone?: string | null;
}

export interface IndentNoteData {
  header: any;
  items: any[];
  receipts?: any[];
  source_address?: IndentNoteParty | null;
  dest_address?: IndentNoteParty | null;
  company?: any;
}

const INK: [number, number, number] = [31, 41, 55];
const MUTED: [number, number, number] = [107, 114, 128];
const LINE: [number, number, number] = [229, 231, 235];

const STATUS_WORD: Record<string, string> = {
  draft: 'DRAFT',
  pending_approval: 'AWAITING APPROVAL',
  approved: 'APPROVED',
  rejected: 'REJECTED',
  dispatched: 'IN TRANSIT',
  partially_received: 'PARTLY RECEIVED',
  received: 'RECEIVED',
  closed: 'CLOSED',
  cancelled: 'CANCELLED',
};

const dmy = (v?: string | null) => {
  if (!v) return '--';
  const d = new Date(v);
  return Number.isNaN(d.getTime())
    ? '--'
    : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const dmyTime = (v?: string | null) => {
  if (!v) return '--';
  const d = new Date(v);
  return Number.isNaN(d.getTime())
    ? '--'
    : `${dmy(v)}, ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
};

/** Address as the lines you would write on an envelope, blanks dropped. */
const addressLines = (p?: IndentNoteParty | null): string[] => {
  if (!p) return [];
  const parts = [p.address_line1, p.address_line2, p.landmark].filter(Boolean) as string[];
  const town = [p.city, p.state].filter(Boolean).join(', ');
  const tail = [town, p.pincode].filter(Boolean).join(' - ');
  if (tail) parts.push(tail);
  // Fall back to whatever the map gave us, rather than printing nothing.
  if (parts.length === 0 && p.formatted_address) return [p.formatted_address];
  return parts;
};

export async function generateIndentNotePDF(data: IndentNoteData): Promise<Blob> {
  const { default: jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');

  const { header: h, items = [], source_address, dest_address, company = {} } = data;
  const doc = new jsPDF();
  const W = doc.internal.pageSize.width;
  const M = 14;

  /* ---------------------------------------------------------- letterhead */
  doc.setFillColor(...INK);
  doc.rect(0, 0, W, 34, 'F');

  let nameX = M;
  if (company?.logo_url) {
    try {
      const res = await fetch(company.logo_url);
      const blob = await res.blob();
      const b64 = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onloadend = () => resolve(r.result as string);
        r.onerror = reject;
        r.readAsDataURL(blob);
      });
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = reject;
        img.src = b64;
      });
      const maxH = 16, maxW = 32;
      let lw = maxH * (img.width / img.height), lh = maxH;
      if (lw > maxW) { lw = maxW; lh = maxW / (img.width / img.height); }
      doc.addImage(b64, company.logo_url.toLowerCase().includes('.png') ? 'PNG' : 'JPEG', M, 8, lw, lh);
      nameX = M + lw + 4;
    } catch {
      // A missing logo must not cost the driver their paperwork.
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold').setFontSize(13);
  doc.text(String(company?.name ?? 'DISTRIBUTOR').toUpperCase(), nameX, 14);

  doc.setFont('helvetica', 'normal').setFontSize(7.5);
  let ly = 19;
  for (const line of addressLines({
    address_line1: company?.address, city: company?.city,
    state: company?.state, pincode: company?.pincode,
  }).slice(0, 2)) {
    doc.text(line, nameX, ly); ly += 3.6;
  }
  const contact = [company?.phone && `Tel ${company.phone}`, company?.email].filter(Boolean).join('   ');
  if (contact) { doc.text(contact, nameX, ly); ly += 3.6; }
  if (company?.gst_number) doc.text(`GSTIN ${company.gst_number}`, nameX, ly);

  doc.setFont('helvetica', 'bold').setFontSize(17);
  doc.text('STOCK TRANSFER', W - M, 14, { align: 'right' });
  doc.setFont('helvetica', 'normal').setFontSize(8.5);
  doc.text('INDENT / DELIVERY NOTE', W - M, 19.5, { align: 'right' });
  doc.setFont('helvetica', 'bold').setFontSize(10);
  doc.text(String(h?.transfer_number ?? ''), W - M, 26.5, { align: 'right' });

  /* ------------------------------------------------- status + key dates */
  let y = 42;
  doc.setTextColor(...INK);
  doc.setFont('helvetica', 'bold').setFontSize(8);
  const status = STATUS_WORD[h?.status] ?? String(h?.status ?? '').toUpperCase();
  const sw = doc.getTextWidth(status) + 6;
  doc.setDrawColor(...INK);
  doc.roundedRect(M, y - 5, sw, 7, 1.2, 1.2, 'S');
  doc.text(status, M + 3, y);

  doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...MUTED);
  const facts = [
    `Raised  ${dmy(h?.raised_at)}`,
    h?.required_by ? `Required by  ${dmy(h.required_by)}` : null,
    h?.priority && h.priority !== 'normal' ? `Priority  ${String(h.priority).toUpperCase()}` : null,
    h?.is_direct ? 'Direct transfer' : null,
  ].filter(Boolean) as string[];
  doc.text(facts.join('     '), M + sw + 5, y);

  /* ----------------------------------------------------- from / to boxes */
  y += 8;
  const colW = (W - M * 2 - 5) / 2;
  const boxTop = y;

  const party = (title: string, p: IndentNoteParty | null | undefined, x: number) => {
    let yy = boxTop + 6;
    doc.setFont('helvetica', 'bold').setFontSize(7).setTextColor(...MUTED);
    doc.text(title, x + 4, yy);
    yy += 5;
    doc.setFont('helvetica', 'bold').setFontSize(9.5).setTextColor(...INK);
    const label = String(p?.name ?? '--');
    doc.text(label, x + 4, yy);
    if (p?.code) {
      // Measure while the name's own font is still set: switching first would
      // measure 9.5pt text at 7pt and print the code on top of the name.
      const nameW = doc.getTextWidth(label);
      doc.setFont('helvetica', 'normal').setFontSize(7).setTextColor(...MUTED);
      doc.text(`(${p.code})`, x + 4 + nameW + 2, yy);
    }
    yy += 4.5;
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(60, 60, 60);
    const lines = addressLines(p);
    if (lines.length === 0) {
      doc.setTextColor(...MUTED);
      doc.text('No address on file', x + 4, yy);
      yy += 4;
      doc.setTextColor(60, 60, 60);
    } else {
      for (const l of lines) {
        for (const wrapped of doc.splitTextToSize(l, colW - 8)) {
          doc.text(wrapped, x + 4, yy); yy += 4;
        }
      }
    }
    if (p?.contact_person || p?.contact_phone) {
      yy += 1;
      doc.setFontSize(8).setTextColor(...INK);
      doc.text([p?.contact_person, p?.contact_phone].filter(Boolean).join('  -  '), x + 4, yy);
      yy += 4;
    }
    return yy;
  };

  const leftEnd = party('DESPATCHED FROM', source_address, M);
  const rightEnd = party('DELIVER TO', dest_address, M + colW + 5);
  const boxH = Math.max(leftEnd, rightEnd) - boxTop + 3;

  doc.setDrawColor(...LINE);
  doc.roundedRect(M, boxTop, colW, boxH, 1.5, 1.5, 'S');
  doc.roundedRect(M + colW + 5, boxTop, colW, boxH, 1.5, 1.5, 'S');
  // Drawn rather than typed: the core PDF fonts have no arrow glyph.
  const ax = M + colW + 0.6, ay = boxTop + boxH / 2;
  doc.setDrawColor(...MUTED).setFillColor(...MUTED).setLineWidth(0.5);
  doc.line(ax, ay, ax + 2.4, ay);
  doc.triangle(ax + 2.2, ay - 1.4, ax + 2.2, ay + 1.4, ax + 4.4, ay, 'F');
  doc.setLineWidth(0.2);

  y = boxTop + boxH + 7;

  /* ------------------------------------------------------ transit details */
  const transit: [string, string][] = [
    ['Vehicle no.', h?.vehicle_number || '--'],
    ['Transporter', h?.transporter_name || '--'],
    ['Challan / LR', h?.dispatch_reference || '--'],
    ['Despatched', dmyTime(h?.dispatched_at)],
  ];
  doc.setDrawColor(...LINE);
  doc.roundedRect(M, y, W - M * 2, 15, 1.5, 1.5, 'S');
  const cw = (W - M * 2) / transit.length;
  transit.forEach(([k, v], i) => {
    const x = M + i * cw + 4;
    doc.setFont('helvetica', 'normal').setFontSize(6.8).setTextColor(...MUTED);
    doc.text(k.toUpperCase(), x, y + 5.5);
    doc.setFont('helvetica', 'bold').setFontSize(8.5).setTextColor(...INK);
    doc.text(doc.splitTextToSize(String(v), cw - 7)[0], x, y + 11);
    if (i > 0) {
      doc.setDrawColor(...LINE);
      doc.line(M + i * cw, y + 2, M + i * cw, y + 13);
    }
  });
  y += 22;

  /* ----------------------------------------------------------- the lines */
  // Columns earn their place by status: nobody signing out a load needs a
  // "received" column, and nobody checking a delivery wants it missing.
  const moved = ['dispatched', 'partially_received', 'received', 'closed'].includes(h?.status);
  const head = moved
    ? [['#', 'Product', 'Batch', 'Approved', 'Despatched', 'Received', 'Damaged', 'Short']]
    : [['#', 'Product', 'Batch', 'Requested', 'Approved']];

  const body = items.map((i: any, n: number) => {
    const q = (v: any) => formatBaseQty(Number(v) || 0, i.unit);
    const name = i.product_name + (i.variant_name ? ` - ${i.variant_name}` : '');
    return moved
      ? [String(n + 1), name, i.batch_number || '--', q(i.approved_qty), q(i.dispatched_qty),
         q(i.received_qty), q(i.damaged_qty), q(i.shortage_qty)]
      : [String(n + 1), name, i.batch_number || '--', q(i.requested_qty), q(i.approved_qty)];
  });

  autoTable(doc, {
    startY: y,
    head,
    body,
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 2.2, lineColor: LINE, textColor: [40, 40, 40] },
    headStyles: { fillColor: INK, textColor: 255, fontSize: 7.5, fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 8, halign: 'center' },
      1: { cellWidth: moved ? 46 : 70 },
      2: { cellWidth: moved ? 22 : 30 },
      ...(moved
        ? { 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' },
            6: { halign: 'right' }, 7: { halign: 'right' } }
        : { 3: { halign: 'right' }, 4: { halign: 'right' } }),
    },
    margin: { left: M, right: M },
  });

  y = (doc as any).lastAutoTable.finalY + 6;

  /* ------------------------------------------------ notes + any shortfall */
  const shortfall = items.reduce(
    (s: number, i: any) => s + (Number(i.shortage_qty) || 0) + (Number(i.damaged_qty) || 0), 0);
  if (moved && shortfall > 0) {
    doc.setFillColor(254, 242, 242);
    doc.setDrawColor(252, 165, 165);
    doc.roundedRect(M, y, W - M * 2, 9, 1.5, 1.5, 'FD');
    doc.setFont('helvetica', 'bold').setFontSize(8).setTextColor(153, 27, 27);
    doc.text('Discrepancy recorded on receipt - see the damaged and short columns above.', M + 4, y + 5.8);
    y += 13;
  }

  const notes = [h?.notes && `Remarks: ${h.notes}`,
                 h?.approval_notes && `On approval: ${h.approval_notes}`,
                 h?.receipt_notes && `On receipt: ${h.receipt_notes}`].filter(Boolean) as string[];
  if (notes.length) {
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(60, 60, 60);
    for (const n of notes) {
      for (const w of doc.splitTextToSize(n, W - M * 2)) { doc.text(w, M, y); y += 4; }
    }
    y += 3;
  }

  /* ------------------------------------------------------------ signatures */
  const pageH = doc.internal.pageSize.height;
  let sy = Math.max(y + 6, pageH - 42);
  if (sy > pageH - 30) { doc.addPage(); sy = 40; }

  const sigs: [string, string][] = [
    ['Raised by', h?.raised_by_name || ''],
    ['Approved by', h?.approved_by_name || ''],
    ['Despatched by', h?.dispatched_by_name || ''],
    ['Received by', h?.received_by_name || ''],
  ];
  const sw2 = (W - M * 2) / sigs.length;
  sigs.forEach(([label, who], i) => {
    const x = M + i * sw2;
    doc.setDrawColor(...MUTED);
    doc.line(x, sy, x + sw2 - 8, sy);
    doc.setFont('helvetica', 'normal').setFontSize(7).setTextColor(...MUTED);
    doc.text(label.toUpperCase(), x, sy + 4);
    if (who) {
      doc.setFont('helvetica', 'bold').setFontSize(8).setTextColor(...INK);
      doc.text(doc.splitTextToSize(who, sw2 - 10)[0], x, sy + 8.5);
    }
  });

  doc.setFont('helvetica', 'normal').setFontSize(6.5).setTextColor(...MUTED);
  doc.text(
    'Transfer of own stock between own warehouses. Not a sale - no value is charged on this document.',
    W / 2, pageH - 10, { align: 'center' });

  return doc.output('blob');
}

/** Hands the finished note to the browser as a download. */
export async function downloadIndentNote(data: IndentNoteData) {
  const blob = await generateIndentNotePDF(data);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${data.header?.transfer_number ?? 'indent'}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
