import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

/**
 * The prerequisite rules in force for the signed-in person.
 *
 * A gate is a rule of the shape "X must be true before you may do Y". They
 * used to be written into whichever screen enforced them -- Order Entry
 * decided on its own that attendance was required -- so changing the rule for
 * one team meant changing the code for everyone, and there was no one place
 * to answer "what is currently blocking my reps".
 *
 * The server resolves them per person: a gate can be softened or switched off
 * for one profile, one user, one distributor or one portal role, and this
 * returns only what survives that. The client never reasons about scope.
 */

/** 'allow_with_reason' is modelled but not yet built: see the migration
 *  process_gates_enforcement_modes_built_only. */
export type GateEnforcement = 'block' | 'warn';

export type GateRequirement = 'attendance_marked' | 'visit_check_in' | 'gps_fix';

export type GateAction =
  | 'order_create' | 'collection_create' | 'visit_start' | 'return_create';

export interface ProcessGate {
  gate_key: string;
  gate_name: string;
  description: string | null;
  requirement: GateRequirement;
  blocks_action: GateAction;
  enforcement: GateEnforcement;
  message: string;
  /** Which scope decided: 'default', 'user', 'role', 'company', … */
  source: string;
}

export const useProcessGates = () => {
  const { data, isLoading, error } = useQuery({
    queryKey: ['process-gates'],
    queryFn: async (): Promise<ProcessGate[]> => {
      const { data, error } = await supabase.rpc('resolve_process_gates' as any, {});
      if (error) throw error;
      return ((data as any[]) ?? []) as ProcessGate[];
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  return { gates: data ?? [], loading: isLoading, error };
};

/**
 * The gates standing in front of one action.
 *
 * Returns them rather than a yes/no, because the caller is the only thing
 * that knows whether each requirement is met -- Order Entry can see whether
 * attendance was marked; this hook cannot.
 *
 * While the rules are still loading, `loading` is true and the list is empty.
 * A caller must not read that as "nothing is blocking me": wait, or a gate
 * will be skipped on every slow connection.
 */
export const useGatesFor = (action: GateAction) => {
  const { gates, loading, error } = useProcessGates();
  return {
    gates: gates.filter((g) => g.blocks_action === action),
    loading,
    error,
  };
};

/** The strictest gate of a set wins: one 'block' outranks any number of warnings. */
export const strictest = (gates: ProcessGate[]): GateEnforcement | null => {
  if (gates.length === 0) return null;
  return gates.some((g) => g.enforcement === 'block') ? 'block' : 'warn';
};
