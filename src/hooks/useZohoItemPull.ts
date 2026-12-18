import { useCallback, useState } from 'react';
import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';

export type ZohoPullAction =
  | 'update'
  | 'link'
  | 'no_change'
  | 'unmatched'
  | 'ambiguous'
  | 'conflict'
  | 'inactive_in_zoho';

export interface ZohoPullRow {
  zoho_item_id: string;
  zoho_name: string;
  zoho_sku: string | null;
  zoho_rate: number | null;
  zoho_unit: string | null;
  zoho_status: string | null;
  product_id: string | null;
  product_name: string | null;
  match: 'linked' | 'sku' | 'name' | null;
  current_rate: number | null;
  new_rate: number | null;
  will_link: boolean;
  action: ZohoPullAction;
  note: string | null;
}

export interface ZohoPullPreview {
  organization: { id: string; name: string };
  summary: Record<ZohoPullAction, number> & { total: number };
  rows: ZohoPullRow[];
}

async function call(mode: 'preview' | 'apply') {
  const { data, error } = await supabase.functions.invoke('zoho-pull-items', { body: { mode } });
  if (error) {
    let details = error.message;
    if (error instanceof FunctionsHttpError) {
      try {
        const parsed = await error.context.json();
        details = parsed?.error ?? details;
      } catch {
        /* keep message */
      }
    }
    throw new Error(details);
  }
  return data;
}

export function useZohoItemPull() {
  const [preview, setPreview] = useState<ZohoPullPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);

  const loadPreview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await call('preview');
      setPreview(data as ZohoPullPreview);
      return data as ZohoPullPreview;
    } finally {
      setLoading(false);
    }
  }, []);

  const apply = useCallback(async () => {
    setApplying(true);
    try {
      const result = (await call('apply')) as { applied: number; failed: number };
      await loadPreview();
      return result;
    } finally {
      setApplying(false);
    }
  }, [loadPreview]);

  return { preview, loading, applying, loadPreview, apply };
}
