import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import {
  configFromRow,
  configToRow,
  DEFAULT_RETAILER_FORM_CONFIG,
  type RetailerFormConfig,
} from '@/lib/retailerFormConfig';

const KEY = ['retailer-form-config'];
const CACHE = 'retailer_form_config_v1';

/* Kept on the phone so a rep with no network still gets the company's own
   lists and mandatory fields. */
const readCache = (): RetailerFormConfig | undefined => {
  try {
    const raw = localStorage.getItem(CACHE);
    return raw ? configFromRow(JSON.parse(raw)) : undefined;
  } catch {
    return undefined;
  }
};

const writeCache = (row: unknown) => {
  try {
    localStorage.setItem(CACHE, JSON.stringify(row));
  } catch {
    /* storage full or blocked: the next read just goes to the server */
  }
};

async function fetchConfig(): Promise<RetailerFormConfig> {
  const { data, error } = await (supabase as any)
    .from('retailer_form_config')
    .select('retail_types, categories, contact_titles, allow_custom_type, required_fields')
    .maybeSingle();
  if (error) throw error;
  if (data) writeCache(data);
  return configFromRow(data);
}

/** For code outside a component. Never fails: last known lists, then defaults. */
export const getRetailerFormConfig = (): Promise<RetailerFormConfig> =>
  fetchConfig().catch(() => readCache() ?? DEFAULT_RETAILER_FORM_CONFIG);

export function useRetailerFormConfig() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: KEY,
    staleTime: 60_000,
    refetchOnMount: 'always',
    queryFn: fetchConfig,
  });

  const save = async (next: RetailerFormConfig) => {
    const { data: auth } = await supabase.auth.getUser();
    const row = configToRow(next);
    // Row security hides a refused update as "0 rows", so ask for the row back.
    const { data, error } = await (supabase as any)
      .from('retailer_form_config')
      .update({ ...row, updated_by: auth?.user?.id ?? null })
      .eq('id', true)
      .select('id');
    if (error) throw error;
    if (!data?.length) throw new Error("You don't have permission to change these settings.");
    writeCache(row);
    queryClient.setQueryData(KEY, configFromRow(row));
  };

  return {
    config: query.data ?? readCache() ?? DEFAULT_RETAILER_FORM_CONFIG,
    loaded: query.isSuccess,
    failed: query.isError,
    save,
  };
}
