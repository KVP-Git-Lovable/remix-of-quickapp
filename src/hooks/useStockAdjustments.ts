/**
 * Stock adjustments for the DMS portal.
 *
 * Quantities crossing this boundary are in BASE UNITS -- grams for weight
 * goods, pieces for the rest -- because that is what
 * distributor_inventory.quantity holds. Converting for display is the
 * screen's job: handing the RPCs a display KG would turn 0.5 KG into 0.
 *
 * Stock only ever moves at posting, inside post_stock_adjustment. Everything
 * this hook does before that is paperwork.
 *
 * All writes go through SECURITY DEFINER RPCs, which re-check membership
 * server-side -- the portal's distributor id comes from localStorage and
 * cannot be trusted.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

export type AdjustmentStatus =
  | 'draft' | 'submitted' | 'approved' | 'rejected'
  | 'posted' | 'cancelled' | 'reversed';

export const ADJ_STATUS_LABELS: Record<AdjustmentStatus, string> = {
  draft: 'Draft',
  submitted: 'Awaiting approval',
  approved: 'Approved',
  rejected: 'Rejected',
  posted: 'Posted',
  cancelled: 'Cancelled',
  reversed: 'Reversed',
};

export const ADJ_STATUS_CLASS: Record<AdjustmentStatus, string> = {
  draft: 'bg-muted text-muted-foreground',
  submitted: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  approved: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  posted: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  cancelled: 'bg-muted text-muted-foreground line-through',
  reversed: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
};

export interface AdjustmentReason {
  id: string;
  code: string;
  label: string;
  direction: 'increase' | 'decrease' | 'both';
  stock_bucket: 'none' | 'damaged' | 'expired';
  requires_evidence: boolean;
  requires_remarks: boolean;
  sort_order: number;
}

export interface AdjustmentRegisterRow {
  adjustment_id: string;
  adjustment_number: string;
  status: AdjustmentStatus;
  direction: 'increase' | 'decrease' | 'mixed';
  adjustment_date: string;
  warehouse_id: string;
  warehouse_name: string | null;
  reason_code: string;
  reason_label: string;
  stock_bucket: string;
  reference_number: string | null;
  remarks: string | null;
  total_lines: number;
  increase_qty_base: number;
  decrease_qty_base: number;
  net_qty_base: number;
  increase_value: number;
  decrease_value: number;
  value_incomplete: boolean;
  required_level: 'manager' | 'owner';
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  submitted_at: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  posted_at: string | null;
  reversal_of: string | null;
  reversed_at: string | null;
  attachments: number;
  age_days: number;
}

export interface AdjustmentSummary {
  total_adjustments: number;
  pending_approval: number;
  drafts: number;
  rejected: number;
  increase_qty_base: number;
  decrease_qty_base: number;
  increase_value: number;
  decrease_value: number;
  value_incomplete: boolean;
  reversed: number;
  by_reason: Array<{
    code: string; label: string; documents: number;
    increase_qty_base: number; decrease_qty_base: number; decrease_value: number;
  }>;
}

export interface AdjustmentDetail {
  header: any;
  items: any[];
  history: any[];
  attachments: any[];
  /** The ledger rows this document actually wrote, so the effect is visible. */
  ledger: any[];
}

/** A stock row in the chosen warehouse, for the line editor. */
export interface AdjustmentSourceRow {
  product_id: string;
  variant_id: string | null;
  product_name: string;
  variant_name: string | null;
  sku: string | null;
  unit: string;
  batch_number: string | null;
  expiry_date: string | null;
  on_hand: number;
  reserved: number;
  available: number;
  damaged: number;
  expired: number;
  unit_cost: number | null;
}

export interface AdjustmentFilters {
  from?: string | null;
  to?: string | null;
  warehouseId?: string | null;
  reasonCode?: string | null;
  status?: AdjustmentStatus | null;
  direction?: string | null;
}

export function useStockAdjustments(
  distributorId: string | null,
  filters: AdjustmentFilters = {},
) {
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<AdjustmentRegisterRow[]>([]);
  const [summary, setSummary] = useState<AdjustmentSummary | null>(null);
  const [reasons, setReasons] = useState<AdjustmentReason[]>([]);

  const { from, to, warehouseId, reasonCode, status, direction } = filters;

  const refresh = useCallback(async () => {
    if (!distributorId) { setLoading(false); return; }
    setLoading(true);
    try {
      const [reg, sum, rsn] = await Promise.all([
        supabase.rpc('stock_adjustment_register', {
          p_distributor_id: distributorId,
          p_from: from ?? null,
          p_to: to ?? null,
          p_warehouse_id: warehouseId ?? null,
          p_reason_code: reasonCode ?? null,
          p_status: status ?? null,
          p_direction: direction ?? null,
        } as any),
        supabase.rpc('stock_adjustment_summary', {
          p_distributor_id: distributorId,
          p_from: from ?? null,
          p_to: to ?? null,
          p_warehouse_id: warehouseId ?? null,
        } as any),
        supabase.from('stock_adjustment_reasons')
          .select('*').eq('is_active', true).order('sort_order'),
      ]);
      setRows(((reg.data as any[]) ?? []) as AdjustmentRegisterRow[]);
      setSummary((sum.data as any) ?? null);
      setReasons(((rsn.data as any[]) ?? []) as AdjustmentReason[]);
    } finally {
      setLoading(false);
    }
  }, [distributorId, from, to, warehouseId, reasonCode, status, direction]);

  useEffect(() => { void refresh(); }, [refresh]);

  /** The queues each tab shows, split once rather than filtered per render. */
  const queues = useMemo(() => ({
    drafts: rows.filter(r => r.status === 'draft'),
    awaiting: rows.filter(r => r.status === 'submitted'),
    // 'approved' only appears when auto-post is off, so it is a real queue.
    toPost: rows.filter(r => r.status === 'approved'),
    history: rows.filter(r =>
      ['posted', 'rejected', 'cancelled', 'reversed'].includes(r.status)),
  }), [rows]);

  return { loading, rows, summary, reasons, queues, refresh };
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

export async function loadAdjustmentSourceStock(
  distributorId: string, warehouseId: string,
): Promise<AdjustmentSourceRow[]> {
  const { data, error } = await supabase.rpc('stock_adjustment_source_stock', {
    p_distributor_id: distributorId,
    p_warehouse_id: warehouseId,
  } as any);
  if (error) throw error;
  return ((data as any[]) ?? []) as AdjustmentSourceRow[];
}

export async function loadAdjustmentDetail(id: string): Promise<AdjustmentDetail> {
  const { data, error } = await supabase.rpc('stock_adjustment_detail', {
    p_adjustment_id: id,
  } as any);
  if (error) throw error;
  return data as unknown as AdjustmentDetail;
}

/* ------------------------------------------------------------------ */
/* Writes                                                              */
/* ------------------------------------------------------------------ */

export interface NewAdjustmentLine {
  product_id: string;
  variant_id?: string | null;
  product_name: string;
  variant_name?: string | null;
  sku?: string | null;
  unit: string;
  batch_number?: string | null;
  expiry_date?: string | null;
  /** Base units. What the system believed when the line was entered. */
  system_qty: number;
  /** Base units. Only for a physical count; null otherwise. */
  physical_qty?: number | null;
  /** Base units, SIGNED: positive adds stock, negative removes it. */
  adjustment_qty: number;
  unit_cost?: number | null;
  notes?: string | null;
}

/**
 * Always creates a DRAFT.
 *
 * Submitting is a separate call on purpose: the evidence check runs at
 * submit, and because the whole RPC is one transaction, a create-and-submit
 * that failed that check would roll the document away and lose every line the
 * user had typed.
 */
export async function createAdjustmentDraft(args: {
  distributorId: string;
  warehouseId: string;
  reasonCode: string;
  items: NewAdjustmentLine[];
  remarks?: string | null;
  referenceNumber?: string | null;
  adjustmentDate?: string | null;
}): Promise<{ adjustment_id: string; adjustment_number: string; required_level: string }> {
  const { data, error } = await supabase.rpc('create_stock_adjustment', {
    p_distributor_id: args.distributorId,
    p_warehouse_id: args.warehouseId,
    p_reason_code: args.reasonCode,
    p_items: args.items as any,
    p_remarks: args.remarks ?? null,
    p_reference_number: args.referenceNumber ?? null,
    p_adjustment_date: args.adjustmentDate ?? null,
    p_submit: false,
  } as any);
  if (error) throw error;
  return data as any;
}

export async function submitAdjustment(id: string, notes?: string | null) {
  const { data, error } = await supabase.rpc('submit_stock_adjustment', {
    p_adjustment_id: id, p_notes: notes ?? null,
  } as any);
  if (error) throw error;
  return data as any;
}

export async function approveAdjustment(id: string, notes?: string | null) {
  const { data, error } = await supabase.rpc('approve_stock_adjustment', {
    p_adjustment_id: id, p_notes: notes ?? null,
  } as any);
  if (error) throw error;
  return data as any;
}

export async function rejectAdjustment(id: string, reason: string) {
  const { data, error } = await supabase.rpc('reject_stock_adjustment', {
    p_adjustment_id: id, p_reason: reason,
  } as any);
  if (error) throw error;
  return data as any;
}

export async function cancelAdjustment(id: string, reason?: string | null) {
  const { data, error } = await supabase.rpc('cancel_stock_adjustment', {
    p_adjustment_id: id, p_reason: reason ?? null,
  } as any);
  if (error) throw error;
  return data as any;
}

export async function postAdjustment(id: string) {
  const { data, error } = await supabase.rpc('post_stock_adjustment', {
    p_adjustment_id: id,
  } as any);
  if (error) throw error;
  return data as any;
}

export async function reverseAdjustment(id: string, reason: string) {
  const { data, error } = await supabase.rpc('reverse_stock_adjustment', {
    p_adjustment_id: id, p_reason: reason,
  } as any);
  if (error) throw error;
  return data as any;
}

const EVIDENCE_BUCKET = 'stock-adjustment-evidence';

/**
 * Upload a photograph, then record it against the document.
 *
 * The path must start with the uploader's own auth id: that is what the
 * bucket's insert policy checks, and the same convention the rest of this
 * project's private buckets use. We store the PATH, never a public URL --
 * the bucket is private, so links are signed on demand.
 */
export async function uploadAdjustmentEvidence(adjustmentId: string, file: File) {
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth?.user?.id;
  if (!uid) throw new Error('You need to be signed in to attach a file');

  const safe = file.name.replace(/[^\w.\-]+/g, '_').slice(-80);
  const path = `${uid}/${adjustmentId}/${Date.now()}_${safe}`;

  const { error: upErr } = await supabase.storage
    .from(EVIDENCE_BUCKET).upload(path, file, { upsert: false });
  if (upErr) throw upErr;

  const { data, error } = await supabase.rpc('attach_stock_adjustment_evidence', {
    p_adjustment_id: adjustmentId,
    p_storage_path: path,
    p_file_name: file.name,
    p_mime_type: file.type || null,
    p_size_bytes: file.size,
    p_kind: 'evidence',
  } as any);
  if (error) throw error;
  return data as any;
}

export async function removeAdjustmentEvidence(attachmentId: string) {
  const { data, error } = await supabase.rpc('remove_stock_adjustment_evidence', {
    p_attachment_id: attachmentId,
  } as any);
  if (error) throw error;
  return data as any;
}

/** A short-lived link to a private evidence file. */
export async function signEvidenceUrl(storagePath: string): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from(EVIDENCE_BUCKET).createSignedUrl(storagePath, 300);
  if (error) return null;
  return data?.signedUrl ?? null;
}
