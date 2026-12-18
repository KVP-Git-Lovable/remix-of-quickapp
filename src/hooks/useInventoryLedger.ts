/**
 * The inventory ledger, read from the server.
 *
 * The previous version pulled 2,000 rows and did the filtering, the totals and
 * the export in the browser. That is right only while a distributor has fewer
 * than 2,000 movements; past that the list loses its tail and the totals above
 * it are computed over the truncated set, so they under-report without saying
 * so. Totals now come from an aggregate over the whole filtered range, the
 * list is paged by keyset, and the export re-reads that same range rather than
 * whatever happened to be on screen.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

export const PAGE_SIZE = 50;

export type LedgerRow = {
  id: string; seq: number; created_at: string;
  product_id: string | null; variant_id: string | null; product_name: string | null;
  warehouse_id: string | null; warehouse_name: string | null;
  transaction_type: string | null; type_label: string; effect: 'in' | 'out' | 'internal';
  family: string; type_known: boolean;
  movement: number | null; running_balance: number | null;
  base_unit: string; unit_category: string; display_unit: string;
  per_display: number; decimals: number;
  reference_type: string | null; reference_number: string | null;
  batch_number: string | null; expiry_date: string | null;
  unit_cost: number | null; notes: string | null;
  created_by: string | null; created_by_name: string | null;
};

export type LedgerSummaryRow = {
  unit_category: string; display_unit: string; decimals: number;
  stock_in: number; stock_out: number; internal: number; net: number;
  entries: number; products: number; unclassified: number; missing_qty: number;
};

export type LedgerFilters = {
  from: string | null;          // yyyy-MM-dd
  to: string | null;
  warehouseId: string | null;
  productId: string | null;
  effect: 'in' | 'out' | 'internal' | null;
  family: string | null;
  batch: string | null;
  search: string;
};

export const EMPTY_FILTERS: LedgerFilters = {
  from: null, to: null, warehouseId: null, productId: null,
  effect: null, family: null, batch: null, search: '',
};

export const EFFECT_LABEL: Record<string, string> = {
  in: 'Came in', out: 'Went out', internal: 'Changed state',
};

/** Only movements marked `in` or `out` are stock entering or leaving. */
export const EFFECT_TONE: Record<string, string> = {
  in: 'text-emerald-600', out: 'text-blue-600', internal: 'text-muted-foreground',
};

const args = (distributorId: string, f: LedgerFilters) => ({
  p_distributor_id: distributorId,
  p_from: f.from, p_to: f.to,
  p_warehouse_id: f.warehouseId, p_product_id: f.productId,
  p_effect: f.effect, p_family: f.family,
  p_batch: f.batch,
  p_search: f.search.trim() === '' ? null : f.search.trim(),
});

/** A quantity in base units, shown in the family's own unit. */
export const toDisplay = (qty: number | null | undefined, per: number, dp: number) => {
  const v = Number(qty ?? 0) / (Number(per) || 1);
  return v.toLocaleString('en-IN', { maximumFractionDigits: dp });
};

export function useInventoryLedger(distributorId: string | null) {
  const [filters, setFilters] = useState<LedgerFilters>(EMPTY_FILTERS);
  const [rows, setRows] = useState<LedgerRow[]>([]);
  const [summary, setSummary] = useState<LedgerSummaryRow[]>([]);
  const [options, setOptions] = useState<any>({ warehouses: [], products: [], families: [], batches: [] });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* Every fetch carries the generation it was started in. A reply from a
     filter the user has already moved past is dropped rather than painted. */
  const gen = useRef(0);

  const load = useCallback(async () => {
    if (!distributorId) return;
    const mine = ++gen.current;
    setLoading(true);
    setError(null);
    const a = args(distributorId, filters);
    const [page, sum, opt] = await Promise.all([
      supabase.rpc('distributor_ledger_page', { ...a, p_limit: PAGE_SIZE, p_before_seq: null }),
      supabase.rpc('distributor_ledger_summary', a),
      supabase.rpc('distributor_ledger_filter_options', {
        p_distributor_id: distributorId, p_from: filters.from, p_to: filters.to }),
    ]);
    if (mine !== gen.current) return;
    const err = page.error || sum.error || opt.error;
    if (err) setError(err.message);
    const got = (page.data as LedgerRow[]) || [];
    setRows(got);
    setHasMore(got.length === PAGE_SIZE);
    setSummary((sum.data as LedgerSummaryRow[]) || []);
    if (opt.data) setOptions(opt.data);
    setLoading(false);
  }, [distributorId, filters]);

  useEffect(() => { load(); }, [load]);

  const loadMore = useCallback(async () => {
    if (!distributorId || rows.length === 0 || loadingMore) return;
    const mine = gen.current;
    setLoadingMore(true);
    const { data, error: e } = await supabase.rpc('distributor_ledger_page', {
      ...args(distributorId, filters),
      p_limit: PAGE_SIZE,
      p_before_seq: rows[rows.length - 1].seq,
    });
    if (mine !== gen.current) return;
    if (e) setError(e.message);
    const got = (data as LedgerRow[]) || [];
    setRows((prev) => [...prev, ...got]);
    setHasMore(got.length === PAGE_SIZE);
    setLoadingMore(false);
  }, [distributorId, filters, rows, loadingMore]);

  /**
   * Export the whole filtered range, not the rows on screen.
   *
   * Read in pages so a large range does not have to fit in one response; the
   * cap is a guard against a runaway export, and the caller is told when it
   * bites rather than being handed a quietly short file.
   */
  const fetchAllForExport = useCallback(async (max = 20000): Promise<{ rows: LedgerRow[]; truncated: boolean }> => {
    if (!distributorId) return { rows: [], truncated: false };
    const out: LedgerRow[] = [];
    let before: number | null = null;
    for (;;) {
      const { data, error: e } = await supabase.rpc('distributor_ledger_page', {
        ...args(distributorId, filters), p_limit: 500, p_before_seq: before,
      });
      if (e) throw new Error(e.message);
      const batch = (data as LedgerRow[]) || [];
      out.push(...batch);
      if (batch.length < 500) return { rows: out, truncated: false };
      if (out.length >= max) return { rows: out, truncated: true };
      before = batch[batch.length - 1].seq;
    }
  }, [distributorId, filters]);

  const totals = useMemo(() => ({
    entries: summary.reduce((s, r) => s + Number(r.entries || 0), 0),
    products: summary.reduce((s, r) => s + Number(r.products || 0), 0),
    unclassified: summary.reduce((s, r) => s + Number(r.unclassified || 0), 0),
    missing: summary.reduce((s, r) => s + Number(r.missing_qty || 0), 0),
  }), [summary]);

  const activeFilterCount = useMemo(() => {
    const f = filters;
    return [f.from, f.to, f.warehouseId, f.productId, f.effect, f.family, f.batch,
            f.search.trim() === '' ? null : f.search].filter(Boolean).length;
  }, [filters]);

  return {
    filters, setFilters, rows, summary, options, totals,
    loading, loadingMore, hasMore, error, loadMore, reload: load,
    fetchAllForExport, activeFilterCount,
  };
}
