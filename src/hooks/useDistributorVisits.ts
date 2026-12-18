import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

/**
 * Distributor visits.
 *
 * They live in `visits` with visit_type='distributor', retailer_id null and
 * distributor_id set, so check-in/out, photos, My Visits and Today's Summary
 * all work on them without a parallel table. RLS has its own branch for them:
 * the retailer branch resolved beat access THROUGH retailers, which a visit
 * with no retailer could never satisfy.
 *
 * Scope is the user's `user_distributors` assignment. That table is empty on a
 * fresh install, so "no distributors assigned to you" is the expected first
 * state, not a fault.
 */

export interface DistributorVisit {
  id: string;
  user_id: string;
  distributor_id: string;
  distributor_name: string;
  planned_date: string;
  status: string;
  check_in_time: string | null;
  check_out_time: string | null;
  check_in_address: string | null;
  no_order_reason: string | null;
  created_at: string;
  /** Only populated by useVisitsForDistributor. */
  visited_by?: string | null;
}

export interface AssignedDistributor {
  id: string;
  name: string;
  is_primary: boolean;
}

const VISIT_COLUMNS =
  'id, user_id, distributor_id, planned_date, status, check_in_time, check_out_time, check_in_address, no_order_reason, created_at, distributors(id, name)';

const shape = (row: any): DistributorVisit => ({
  id: row.id,
  user_id: row.user_id,
  distributor_id: row.distributor_id,
  distributor_name: row.distributors?.name ?? 'Distributor',
  planned_date: row.planned_date,
  status: row.status,
  check_in_time: row.check_in_time ?? null,
  check_out_time: row.check_out_time ?? null,
  check_in_address: row.check_in_address ?? null,
  no_order_reason: row.no_order_reason ?? null,
  created_at: row.created_at,
});

/** The distributors this user may visit and order for. */
export function useAssignedDistributors() {
  const [items, setItems] = useState<AssignedDistributor[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data: auth } = await supabase.auth.getUser();
      const uid = auth?.user?.id;
      if (!uid) { setItems([]); return; }

      const { data, error } = await (supabase as any)
        .from('user_distributors')
        .select('distributor_id, is_primary, distributors(id, name, status)')
        .eq('user_id', uid)
        .or('is_active.is.null,is_active.eq.true');
      if (error) throw error;

      setItems(
        (data ?? [])
          .filter((r: any) => r.distributors)
          .map((r: any) => ({
            id: r.distributor_id,
            name: r.distributors.name,
            is_primary: !!r.is_primary,
          }))
          .sort((a: AssignedDistributor, b: AssignedDistributor) => a.name.localeCompare(b.name)),
      );
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  return { distributors: items, loading, refresh: load };
}

/** One user's distributor visits on one date. */
export function useDistributorVisits(userId: string | undefined, date: string | undefined) {
  const [items, setItems] = useState<DistributorVisit[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!userId || !date) { setItems([]); return; }
    setLoading(true);
    try {
      const { data, error } = await (supabase as any)
        .from('visits')
        .select(VISIT_COLUMNS)
        .eq('user_id', userId)
        .eq('visit_type', 'distributor')
        .eq('planned_date', date)
        .order('created_at');
      if (error) throw error;
      setItems((data ?? []).map(shape));
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [userId, date]);

  useEffect(() => { load(); }, [load]);

  return { items, loading, refresh: load };
}

/** Every visit to one distributor, newest first — the Distributor Master tab. */
export function useVisitsForDistributor(distributorId: string | undefined) {
  const [items, setItems] = useState<DistributorVisit[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!distributorId) { setItems([]); setLoading(false); return; }
    setLoading(true);
    try {
      const { data, error } = await (supabase as any)
        .from('visits')
        .select(`${VISIT_COLUMNS}, profiles:user_id(full_name)`)
        .eq('visit_type', 'distributor')
        .eq('distributor_id', distributorId)
        .order('planned_date', { ascending: false })
        .limit(200);
      if (error) throw error;
      setItems(
        (data ?? []).map((r: any) => ({
          ...shape(r),
          visited_by: r.profiles?.full_name ?? null,
        })) as DistributorVisit[],
      );
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [distributorId]);

  useEffect(() => { load(); }, [load]);

  return { items, loading, refresh: load };
}

/**
 * Schedules a visit. The insert is what RLS checks, so a refusal here means
 * either the permission or the distributor assignment is missing — the message
 * says which rather than returning a bare row-level-security error.
 */
export async function scheduleDistributorVisit(distributorId: string, plannedDate: string) {
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth?.user?.id;
  if (!uid) throw new Error('You must be signed in to schedule a visit.');

  const { data: existing } = await (supabase as any)
    .from('visits')
    .select('id')
    .eq('user_id', uid)
    .eq('visit_type', 'distributor')
    .eq('distributor_id', distributorId)
    .eq('planned_date', plannedDate)
    .maybeSingle();
  if (existing?.id) {
    throw new Error('You already have a visit to this distributor on that date.');
  }

  const { data, error } = await (supabase as any)
    .from('visits')
    .insert({
      user_id: uid,
      distributor_id: distributorId,
      retailer_id: null,
      visit_type: 'distributor',
      planned_date: plannedDate,
      status: 'planned',
    })
    .select('id')
    .single();

  if (error) {
    const msg = String(error.message ?? '');
    if (/row-level security|violates row-level/i.test(msg)) {
      throw new Error(
        'This visit was not allowed. Either this distributor is not assigned to you, or your profile does not have permission to schedule distributor visits.',
      );
    }
    throw error;
  }
  return data.id as string;
}

export async function checkInDistributorVisit(visitId: string, address?: string | null) {
  const { error } = await (supabase as any)
    .from('visits')
    .update({
      check_in_time: new Date().toISOString(),
      check_in_address: address ?? null,
      status: 'in_progress',
    })
    .eq('id', visitId);
  if (error) throw error;
}

export async function checkOutDistributorVisit(
  visitId: string,
  outcome: 'productive' | 'unproductive',
  reason?: string | null,
) {
  const { error } = await (supabase as any)
    .from('visits')
    .update({
      check_out_time: new Date().toISOString(),
      status: outcome,
      no_order_reason: outcome === 'unproductive' ? (reason ?? null) : null,
    })
    .eq('id', visitId);
  if (error) throw error;
}

/** True while the coordinator is standing in front of the distributor. */
export const visitIsOpen = (v: DistributorVisit) =>
  !!v.check_in_time && !v.check_out_time;
