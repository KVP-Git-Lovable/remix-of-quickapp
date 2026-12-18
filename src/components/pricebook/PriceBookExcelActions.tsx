import { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { fetchAllPaginated } from '@/utils/fetchAllPaginated';
import { downloadExcel } from '@/utils/fileDownloader';

const COLUMNS = [
  'product_sku',
  'product_name',
  'variant_sku',
  'variant_name',
  'uom_code',
  'min_quantity',
  'list_price',
  'discount_percent',
  'final_price',
] as const;

/**
 * The fill-in template. Wider than the export above because a book you have
 * not filled in yet exports nothing useful -- this one lists the whole
 * catalogue with blank price cells.
 *
 * Columns up to `pts` are read back on import. Everything prefixed `ref_` is
 * there to price against and is ignored on the way back in.
 */
const TEMPLATE_COLUMNS = [
  'product_sku',
  'product_name',
  'variant_sku',
  'variant_name',
  'uom_code',
  'min_quantity',
  'list_price',
  'discount_percent',
  'final_price',
  'mrp',
  'ptr',
  'pts',
  'ref_gst_percent',
  'ref_current_rate',
  'ref_net_weight_g',
] as const;

/** Worked out in the sheet so the margin moves as soon as a price is typed. */
const TEMPLATE_FORMULAS = [
  'ref_landed_incl_gst',
  'ref_margin_rs',
  'ref_margin_pct',
] as const;

interface ImportError {
  row?: number;
  sku?: string;
  reason?: string;
}

interface ImportResult {
  ok?: boolean;
  rows?: number;
  inserted?: number;
  updated?: number;
  failed?: number;
  /** Template rows nobody typed a price against -- expected, not a problem. */
  skipped_blank?: number;
  /** MRPs dropped because they sit below the price (a per-pack MRP against a per-KG price). */
  mrp_ignored?: number;
  errors?: ImportError[];
}

interface Props {
  priceBookId: string;
  bookName: string;
  currency: string;
  onImported: () => void;
}

const num = (v: any): number | null => {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

const str = (v: any): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};

export const PriceBookExcelActions = ({ priceBookId, bookName, currency, onImported }: Props) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  const handleExport = async () => {
    setBusy(true);
    const tid = toast.loading('Preparing export...');
    try {
      const data = await fetchAllPaginated<any>((from, to) =>
        supabase.rpc('export_price_book_entries', { p_price_book_id: priceBookId }).range(from, to));

      const rows = ((data as any[]) || []).map((r) => {
        const out: Record<string, any> = {};
        COLUMNS.forEach((c) => { out[c] = (r as any)[c] ?? ''; });
        return out;
      });

      const note = `Enter prices in ${currency}. These are local prices, not converted from the base currency.`;
      const ws = XLSX.utils.aoa_to_sheet([[note], []]);
      XLSX.utils.sheet_add_json(ws, rows, {
        header: COLUMNS as unknown as string[],
        origin: 'A3',
      });
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Price Book');

      await downloadExcel(wb, `${bookName} - ${currency} price book.xlsx`, XLSX);
      toast.success(`Exported ${rows.length} rows`, { id: tid });
    } catch (e: any) {
      console.error('Price book export failed:', e);
      toast.error(`Export failed: ${e?.message ?? 'unknown error'}`, { id: tid });
    } finally {
      setBusy(false);
    }
  };

  /**
   * Download the whole catalogue as a fill-in sheet. The plain export only
   * returns rows the book already holds, so on a new book it hands back an
   * empty file -- useless as a starting point. This lists every product and
   * variant with blank price cells, and prefills anything already priced, so
   * the same file works for "set it up" and "change what is there".
   */
  const handleTemplate = async () => {
    setBusy(true);
    const tid = toast.loading('Building template...');
    try {
      const data = await fetchAllPaginated<any>((from, to) =>
        supabase.rpc('export_price_book_template', { p_price_book_id: priceBookId }).range(from, to));

      const src = (data as any[]) || [];
      const rows = src.map((r) => {
        const out: Record<string, any> = {};
        TEMPLATE_COLUMNS.forEach((c) => {
          const v = (r as any)[c];
          out[c] = v === null || v === undefined ? '' : v;
        });
        return out;
      });

      const note =
        `${bookName} — enter prices in ${currency}. ` +
        `final_price is what the buyer pays BEFORE tax; ptr is what they resell at. ` +
        `Leave a row blank to skip it. ref_* columns are ignored on upload.`;
      const header: string[] = [...TEMPLATE_COLUMNS, ...TEMPLATE_FORMULAS];
      const ws = XLSX.utils.aoa_to_sheet([[note], []]);
      XLSX.utils.sheet_add_json(ws, rows, { header, origin: 'A3' });

      // Margin is worked out in the sheet, not frozen at download time, so it
      // follows whatever price is typed in.
      const col = (name: string) => XLSX.utils.encode_col(header.indexOf(name));
      const [cFinal, cPtr, cGst] = [col('final_price'), col('ptr'), col('ref_gst_percent')];
      const [cLanded, cMrs, cMpct] = [col('ref_landed_incl_gst'), col('ref_margin_rs'), col('ref_margin_pct')];
      rows.forEach((_, i) => {
        const r = 4 + i; // row 1 note, row 2 blank, row 3 header
        ws[`${cLanded}${r}`] = { t: 'n', f: `IF(${cFinal}${r}="","",${cFinal}${r}*(1+${cGst}${r}/100))`, z: '0.00' };
        ws[`${cMrs}${r}`]    = { t: 'n', f: `IF(OR(${cPtr}${r}="",${cFinal}${r}=""),"",${cPtr}${r}-${cFinal}${r})`, z: '0.00' };
        ws[`${cMpct}${r}`]   = { t: 'n', f: `IF(OR(${cPtr}${r}="",${cFinal}${r}="",${cFinal}${r}=0),"",(${cPtr}${r}-${cFinal}${r})/${cFinal}${r})`, z: '0.0%' };
      });
      ws['!ref'] = XLSX.utils.encode_range({
        s: { c: 0, r: 0 },
        e: { c: header.length - 1, r: 2 + rows.length },
      });
      ws['!freeze'] = { xSplit: 0, ySplit: 3 };

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Price Book');

      await downloadExcel(wb, `${bookName} - template.xlsx`, XLSX);
      toast.success(`Template ready — ${rows.length} products`, { id: tid });
    } catch (e: any) {
      console.error('Price book template failed:', e);
      toast.error(`Could not build the template: ${e?.message ?? 'unknown error'}`, { id: tid });
    } finally {
      setBusy(false);
    }
  };

  const handleFile = async (file: File) => {
    setBusy(true);
    const tid = toast.loading('Importing price book...');
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const matrix: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: false, defval: '' });

      // Find the header row (the export writes a note line above it).
      const headerIdx = matrix.findIndex((r) =>
        r.some((c) => String(c).trim().toLowerCase() === 'product_sku'),
      );
      if (headerIdx < 0) throw new Error('Could not find a "product_sku" header row in the sheet');

      const headers = matrix[headerIdx].map((h) => String(h).trim().toLowerCase());
      const rows = matrix.slice(headerIdx + 1).map((r) => {
        const o: Record<string, any> = {};
        headers.forEach((h, i) => { o[h] = r[i]; });
        return {
          product_sku: str(o.product_sku),
          variant_sku: str(o.variant_sku),
          uom_code: str(o.uom_code),
          min_quantity: num(o.min_quantity),
          list_price: num(o.list_price),
          discount_percent: num(o.discount_percent),
          final_price: num(o.final_price),
          // Carried by the template so a book can show a margin: what the
          // buyer resells at (ptr) and the stockist tier (pts).
          mrp: num(o.mrp),
          ptr: num(o.ptr),
          pts: num(o.pts),
        };
      }).filter((r) => r.product_sku);

      if (rows.length === 0) throw new Error('No data rows found');

      const { data, error } = await supabase.rpc('import_price_book_entries', {
        p_price_book_id: priceBookId,
        p_rows: rows as any,
      });
      if (error) throw error;

      const res = (data || {}) as ImportResult;
      setResult(res);

      const failed = res.failed ?? 0;
      const summary = `${res.inserted ?? 0} inserted, ${res.updated ?? 0} updated, ${failed} failed`;
      if (failed > 0) toast.error(`Import completed with errors — ${summary}`, { id: tid });
      else toast.success(`Import complete — ${summary}`, { id: tid });

      onImported();
    } catch (e: any) {
      console.error('Price book import failed:', e);
      toast.error(`Import failed: ${e?.message ?? 'unknown error'}`, { id: tid });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const failedCount = result?.failed ?? 0;

  return (
    <>
      <Button variant="outline" onClick={handleTemplate} disabled={busy}>
        <FileSpreadsheet className="h-4 w-4 mr-2" />
        Download template
      </Button>
      <Button variant="outline" onClick={handleExport} disabled={busy}>
        <Download className="h-4 w-4 mr-2" />
        Export to Excel
      </Button>
      <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={busy}>
        <Upload className="h-4 w-4 mr-2" />
        Import from Excel
      </Button>
      <input
        ref={fileRef}
        type="file"
        accept=".xlsx,.xls"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleFile(f);
        }}
      />

      <Dialog open={!!result} onOpenChange={(o) => !o && setResult(null)}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {failedCount > 0 ? 'Import completed with errors' : 'Import complete'}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm">
            {result?.inserted ?? 0} inserted, {result?.updated ?? 0} updated, {failedCount} failed
            {typeof result?.rows === 'number' && ` (of ${result.rows} rows read)`}
          </p>
          {/* A template carries every product, so most rows come back blank on
              purpose. Saying so stops that reading as something gone wrong. */}
          {!!result?.skipped_blank && (
            <p className="text-sm text-muted-foreground">
              {result.skipped_blank} row{result.skipped_blank === 1 ? '' : 's'} had no price and
              {' '}were left alone.
            </p>
          )}
          {!!result?.mrp_ignored && (
            <p className="text-sm text-amber-700 dark:text-amber-300">
              {result.mrp_ignored} MRP value{result.mrp_ignored === 1 ? ' was' : 's were'} not
              {' '}stored because {result.mrp_ignored === 1 ? 'it sits' : 'they sit'} below the price —
              {' '}a per-pack MRP cannot sit beside a per-KG price. The prices themselves went in.
            </p>
          )}
          {failedCount > 0 && (
            <div className="rounded-md border divide-y text-sm">
              {(result?.errors || []).map((err, i) => (
                <div key={i} className="p-2">
                  <span className="font-medium">Row {err.row ?? '?'}</span>
                  {err.sku && <span className="text-muted-foreground"> · {err.sku}</span>}
                  <div className="text-destructive">{err.reason || 'Unknown error'}</div>
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
};

export default PriceBookExcelActions;
