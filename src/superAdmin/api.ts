/** What the super admin pages ask the backend. The database checks every one of these itself. */
import { supabase } from '@/integrations/supabase/client';

export interface Me {
  is_super_admin: boolean;
  phone_code_done: boolean;
  can_create_organizations: boolean;
  opened_organization: { id: string; name: string } | null;
}

export interface Organization {
  id: string;
  name: string;
  logo_url: string | null;
  active_people: number;
  first_admin_id: string | null;
  first_admin_email: string | null;
  waiting_for_first_admin: boolean;
}

export interface NewAdmin {
  email: string;
  temporary_password: string;
}

async function call<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/** Only super admins may ask the database this; for anyone else the answer is a refusal. */
export async function getMe(): Promise<Me> {
  const { data, error } = await supabase.rpc('super_admin_me');
  if (!error) return data as Me;
  if (error.code !== '42501') throw new Error(error.message);
  const level = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (level.error) throw level.error;
  return {
    is_super_admin: false,
    phone_code_done: level.data.currentLevel === 'aal2',
    can_create_organizations: false,
    opened_organization: null,
  };
}

export const listOrganizations = () => call<Organization[]>('super_admin_list_organizations');
export const setOpenedOrganization = (id: string | null) =>
  call<Me>('super_admin_open_organization', { p_company_id: id });

/** Someone with a role works inside an organization: an admin or staff login, which has no place here. */
export async function worksInAnOrganization(userId: string): Promise<boolean> {
  const { data, error } = await supabase.from('user_profiles').select('user_id').eq('user_id', userId).limit(1);
  if (error) throw new Error(error.message);
  return data.length > 0;
}

/** Creates the organization with its admin, or, with `first_admin_id`, finishes an admin login that is still missing. */
export async function createOrganization(
  request: { name: string; admin_name: string; admin_email: string } | { first_admin_id: string },
): Promise<NewAdmin> {
  const { data, error } = await supabase.functions.invoke('super-admin-create-organization', { body: request });
  if (error) {
    // The function says what went wrong in its answer.
    const answer = await (error as { context?: Response }).context?.json?.().catch(() => null);
    throw new Error(answer?.error ?? 'Could not reach the server. Please try again.');
  }
  return data as NewAdmin;
}
