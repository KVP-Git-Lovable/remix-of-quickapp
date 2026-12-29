import { supabase } from '@/integrations/supabase/client';

/**
 * Where the PDF of a bill is kept in the "invoices" folder. Two organizations
 * can have a bill with the same number, so each keeps its files apart.
 */
export async function invoiceFilePath(fileName: string): Promise<string> {
  const { data } = await supabase.from('companies').select('id').limit(1).maybeSingle();
  return data?.id ? `public/${data.id}/${fileName}` : `public/${fileName}`;
}
