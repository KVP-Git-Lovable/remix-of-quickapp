/**
 * Inter-warehouse stock transfers (indents) for the DMS portal.
 *
 * Every quantity crossing this boundary is in BASE UNITS -- grams for the
 * kg-priced goods, pieces for the rest -- because that is what
 * distributor_inventory.quantity and distributor_inventory_transactions.balance_qty
 * hold. Converting to KG for display is the screen's job, never the engine's:
 * handing the RPCs display KG would turn 0.5 KG into 0.
 *
 * All writes go through SECURITY DEFINER RPCs. The portal reads its distributor
 * id from localStorage, so the RPCs re-check membership server-side on every
 * call rather than trusting it.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

export type TransferStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'dispatched'
  | 'partially_received'
  | 'received'
  | 'closed'
  | 'cancelled';

export const TRANSFER_STATUS_LABELS: Record<TransferStatus, string> = {
  draft: 'Draft',
  pending_approval: 'Awaiting approval',
  approved: 'Approved',
  rejected: 'Rejected',
  dispatched: 'In transit',
  partially_received: 'Partly received',
  received: 'Received',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

/** Tailwind classes per status, so every screen colours them the same way. */
export const TRANSFER_STATUS_CLASS: Record<TransferStatus, string> = {
  draft: 'bg-muted text-muted-foreground',
  pending_approval: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  approved: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  dispatched: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300',
  partially_received: 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300',
  received: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  closed: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  cancelled: 'bg-muted text-muted-foreground line-through',
};

export interface TransferRegisterRow {
  transfer_id: string;
  transfer_number: string;
  status: TransferStatus;
  is_direct: boolean;
  priority: string;
  source_warehouse: string;
  dest_warehouse: string;
  source_warehouse_id: string;
  dest_warehouse_id: string;
  raised_at: string;
  required_by: string | null;
  dispatched_at: string | null;
  received_at: string | null;
  raised_by_name: string | null;
  approved_by_name: string | null;
  dispatched_by_name: string | null;
  received_by_name: string | null;
  dispatch_reference: string | null;
  vehicle_number: string | null;
  transporter_name: string | null;
  lines: number;
  requested_kg: number;
  dispatched_kg: number;
  received_kg: number;
  damaged_kg: number;
  shortage_kg: number;
  in_transit_kg: number;
  dispatched_units: number;
  received_units: number;
  shortage_units: number;
  in_transit_units: number;
  has_discrepancy: boolean;
  transit_days: number | null;
}

export interface TransferSummary {
  transfers: number;
  transferred_kg: number;
  in_transit_kg: number;
  received_kg: number;
  shortage_kg: number;
  damaged_kg: number;
  open_transfers: number;
  discrepancies: number;
}

export interface AgeingRow {
  bucket: string;
  transfers: number;
  in_transit_kg: number;
  in_transit_units: number;
  oldest_days: number;
}

export interface TransferFilters {
  from: string | null;
  to: string | null;
  sourceWarehouseId: string | 'all';
  destWarehouseId: string | 'all';
  status: TransferStatus | 'all';
  productId: string | 'all';
  batch: string;
  number: string;
}

export const DEFAULT_TRANSFER_FILTERS: TransferFilters = {
  from: null,
  to: null,
  sourceWarehouseId: 'all',
  destWarehouseId: 'all',
  status: 'all',
  productId: 'all',
  batch: '',
  number: '',
};

const nullIfAll = (v: string) => (v === 'all' || v === '' ? null : v);

export function useStockTransfers(distributorId: string | null) {
  const [filters, setFilters] = useState<TransferFilters>(DEFAULT_TRANSFER_FILTERS);
  const [rows, setRows] = useState<TransferRegisterRow[]>([]);
  const [summary, setSummary] = useState<TransferSummary | null>(null);
  const [ageing, setAgeing] = useState<AgeingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const updateFilters = useCallback((patch: Partial<TransferFilters>) => {
    setFilters(f => ({ ...f, ...patch }));
  }, []);

  const load = useCallback(async () => {
    if (!distributorId) {
      setRows([]);
      setSummary(null);
      setAgeing([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [regRes, sumRes, ageRes] = await Promise.all([
        supabase.rpc('stock_transfer_register', {
          p_distributor_id: distributorId,
          p_from: filters.from,
          p_to: filters.to,
          p_source_wh: nullIfAll(filters.sourceWarehouseId),
          p_dest_wh: nullIfAll(filters.destWarehouseId),
          p_status: nullIfAll(filters.status),
          p_product_id: nullIfAll(filters.productId),
          p_batch: filters.batch.trim() || null,
          p_number: filters.number.trim() || null,
        } as any),
        supabase.rpc('stock_transfer_register_summary', {
          p_distributor_id: distributorId,
          p_from: filters.from,
          p_to: filters.to,
        } as any),
        supabase.rpc('stock_in_transit_ageing', { p_distributor_id: distributorId } as any),
      ]);

      if (regRes.error) throw regRes.error;
      // A failed summary used to leave the headline figures at zero, which
      // reads as "nothing has moved" rather than "we could not load it".
      if (sumRes.error) throw sumRes.error;
      if (ageRes.error) throw ageRes.error;

      setRows((regRes.data as TransferRegisterRow[]) || []);
      setSummary(((sumRes.data as TransferSummary[]) || [])[0] ?? null);
      setAgeing((ageRes.data as AgeingRow[]) || []);
    } catch (e: any) {
      setError(e?.message || 'Could not load stock transfers');
      setRows([]);
      setSummary(null);
      setAgeing([]);
    } finally {
      setLoading(false);
    }
  }, [distributorId, filters]);

  useEffect(() => { void load(); }, [load]);

  const pending = useMemo(() => rows.filter(r => r.status === 'pending_approval'), [rows]);
  const approved = useMemo(() => rows.filter(r => r.status === 'approved'), [rows]);
  const inTransit = useMemo(
    () => rows.filter(r => r.status === 'dispatched' || r.status === 'partially_received'),
    [rows],
  );

  return {
    rows, summary, ageing, loading, error,
    filters, updateFilters, resetFilters: () => setFilters(DEFAULT_TRANSFER_FILTERS),
    reload: load,
    pending, approved, inTransit,
  };
}

/* ------------------------------------------------------------------ */
/* Write operations                                                    */
/* ------------------------------------------------------------------ */

export interface IndentLineInput {
  product_id: string;
  variant_id?: string | null;
  product_name: string;
  variant_name?: string | null;
  sku?: string | null;
  /** The product's BASE unit, as stored on distributor_inventory.unit. */
  unit: string;
  /** BASE UNITS. Already converted by the caller. */
  requested_qty: number;
  batch_number?: string | null;
  expiry_date?: string | null;
  notes?: string | null;
}

const unwrap = (data: any) => (typeof data === 'string' ? JSON.parse(data) : data);

export async function createIndent(args: {
  distributorId: string;
  sourceWarehouseId: string;
  destWarehouseId: string;
  items: IndentLineInput[];
  requiredBy?: string | null;
  priority?: string;
  notes?: string | null;
  direct?: boolean;
}) {
  const { data, error } = await supabase.rpc('create_stock_transfer', {
    p_distributor_id: args.distributorId,
    p_source_warehouse_id: args.sourceWarehouseId,
    p_dest_warehouse_id: args.destWarehouseId,
    p_items: args.items as any,
    p_required_by: args.requiredBy ?? null,
    p_priority: args.priority ?? 'normal',
    p_notes: args.notes ?? null,
    p_direct: args.direct ?? false,
  } as any);
  if (error) throw error;
  return unwrap(data);
}

export async function approveTransfer(
  transferId: string,
  approvedItems?: { item_id: string; approved_qty: number }[],
  notes?: string | null,
) {
  const { data, error } = await supabase.rpc('approve_stock_transfer', {
    p_transfer_id: transferId,
    p_approved_items: (approvedItems ?? null) as any,
    p_notes: notes ?? null,
  } as any);
  if (error) throw error;
  return unwrap(data);
}

export async function rejectTransfer(transferId: string, reason: string) {
  const { data, error } = await supabase.rpc('reject_stock_transfer', {
    p_transfer_id: transferId, p_reason: reason,
  } as any);
  if (error) throw error;
  return unwrap(data);
}

export async function cancelTransfer(transferId: string, reason: string) {
  const { data, error } = await supabase.rpc('cancel_stock_transfer', {
    p_transfer_id: transferId, p_reason: reason,
  } as any);
  if (error) throw error;
  return unwrap(data);
}

export async function dispatchTransfer(args: {
  transferId: string;
  items?: { item_id: string; dispatched_qty: number; batch_number?: string | null; expiry_date?: string | null }[];
  dispatchReference?: string | null;
  vehicleNumber?: string | null;
  transporterName?: string | null;
  notes?: string | null;
}) {
  const { data, error } = await supabase.rpc('dispatch_stock_transfer', {
    p_transfer_id: args.transferId,
    p_items: (args.items ?? null) as any,
    p_dispatch_reference: args.dispatchReference ?? null,
    p_vehicle_number: args.vehicleNumber ?? null,
    p_transporter_name: args.transporterName ?? null,
    p_notes: args.notes ?? null,
  } as any);
  if (error) throw error;
  return unwrap(data);
}

export async function receiveTransfer(args: {
  transferId: string;
  items: {
    item_id: string;
    received_qty: number;
    damaged_qty?: number;
    shortage_qty?: number;
    batch_number?: string | null;
    expiry_date?: string | null;
    notes?: string | null;
  }[];
  notes?: string | null;
  /** Stable per receipt attempt, so a double-submit cannot double-count. */
  idempotencyKey: string;
}) {
  const { data, error } = await supabase.rpc('receive_stock_transfer', {
    p_transfer_id: args.transferId,
    p_items: args.items as any,
    p_notes: args.notes ?? null,
    p_idempotency_key: args.idempotencyKey,
  } as any);
  if (error) throw error;
  return unwrap(data);
}

export async function closeTransfer(transferId: string, reason?: string | null) {
  const { data, error } = await supabase.rpc('close_stock_transfer', {
    p_transfer_id: transferId, p_reason: reason ?? null,
  } as any);
  if (error) throw error;
  return unwrap(data);
}

export interface TransferDetail {
  header: any;
  items: any[];
  receipts: any[];
  history: any[];
  /** Postal address + contact of each warehouse, for the printed note. */
  source_address?: any;
  dest_address?: any;
  /** The distributor who owns both warehouses: the note's letterhead. */
  company?: any;
}

export async function loadTransferDetail(transferId: string): Promise<TransferDetail> {
  const { data, error } = await supabase.rpc('stock_transfer_detail', {
    p_transfer_id: transferId,
  } as any);
  if (error) throw error;
  return unwrap(data) as TransferDetail;
}

/* ------------------------------------------------------------------ */
/* Display helpers                                                     */
/* ------------------------------------------------------------------ */

/** Mirrors the DB's _st_is_weight, so the two never disagree on a unit. */
export const isWeightUnit = (unit?: string | null) =>
  ['g', 'gram', 'grams', 'gm', 'gms'].includes((unit || '').toLowerCase().trim());

/** Base units -> what a storekeeper reads. 28000 g becomes "28 KG". */
export function formatBaseQty(qty: number, unit?: string | null): string {
  if (isWeightUnit(unit)) {
    const kg = qty / 1000;
    return `${Number.isInteger(kg) ? kg : Number(kg.toFixed(3))} KG`;
  }
  return `${qty}${unit ? ` ${unit}` : ''}`;
}

/** What the user typed -> base units. The inverse of formatBaseQty. */
export const toBaseQty = (entered: number, unit?: string | null) =>
  Math.round(isWeightUnit(unit) ? entered * 1000 : entered);

/** Base units -> the number to put in an editable field. */
export const fromBaseQty = (base: number, unit?: string | null) =>
  isWeightUnit(unit) ? base / 1000 : base;
