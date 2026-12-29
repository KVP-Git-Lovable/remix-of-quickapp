import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { formatAddress } from '@/lib/addressFormat';

/** Which picker an entry is offered in. 'both' appears in each. */
export type AddressType = 'shipping' | 'billing' | 'both';

export interface SavedAddress {
  id: string;
  distributor_id: string;
  label: string;
  address_type: AddressType;
  address_line1: string;
  address_line2: string | null;
  city: string;
  state: string | null;
  pincode: string;
  country: string;
  landmark: string | null;
  contact_person: string | null;
  contact_phone: string | null;
  latitude: number | null;
  longitude: number | null;
  formatted_address: string | null;
  is_default: boolean;
}

export type SavedAddressInput = Omit<SavedAddress, 'id' | 'distributor_id' | 'formatted_address' | 'address_type'> & {
  formatted_address?: string | null;
  address_type?: AddressType;
};

/** An entry typed 'both' belongs in either list. */
export const addressMatchesType = (a: SavedAddress, want: AddressType) =>
  a.address_type === want || a.address_type === 'both' || want === 'both';

export const useSavedAddresses = (distributorId: string | null) => {
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!distributorId) { setLoading(false); return; }
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('distributor_saved_addresses' as any)
        .select('*')
        .eq('distributor_id', distributorId)
        .order('is_default', { ascending: false })
        .order('label', { ascending: true });
      if (error) throw error;
      setAddresses((data || []) as unknown as SavedAddress[]);
    } catch (err) {
      console.error('Error loading saved addresses:', err);
    } finally {
      setLoading(false);
    }
  }, [distributorId]);

  useEffect(() => { load(); }, [load]);

  const create = async (input: SavedAddressInput): Promise<SavedAddress> => {
    if (!distributorId) throw new Error('No distributor ID');
    if (input.is_default) {
      // One default per type: clearing across types would silently unset a
      // shipping default when a billing one is added.
      await supabase
        .from('distributor_saved_addresses' as any)
        .update({ is_default: false })
        .eq('distributor_id', distributorId)
        .eq('address_type', input.address_type || 'shipping')
        .eq('is_default', true);
    }
    const payload = {
      ...input,
      distributor_id: distributorId,
      formatted_address: input.formatted_address || formatAddress(input),
    };
    const { data, error } = await supabase
      .from('distributor_saved_addresses' as any)
      .insert(payload)
      .select()
      .single();
    if (error) throw error;
    await load();
    return data as unknown as SavedAddress;
  };

  const update = async (id: string, input: SavedAddressInput) => {
    if (!distributorId) throw new Error('No distributor ID');
    if (input.is_default) {
      // Same as create: the default is per type, and never this row itself.
      await supabase
        .from('distributor_saved_addresses' as any)
        .update({ is_default: false })
        .eq('distributor_id', distributorId)
        .eq('address_type', input.address_type || 'shipping')
        .eq('is_default', true)
        .neq('id', id);
    }
    const payload = {
      ...input,
      formatted_address: input.formatted_address || formatAddress(input),
    };
    const { error } = await supabase
      .from('distributor_saved_addresses' as any)
      .update(payload)
      .eq('id', id);
    if (error) throw error;
    await load();
  };

  const remove = async (id: string) => {
    const { error } = await supabase
      .from('distributor_saved_addresses' as any)
      .delete()
      .eq('id', id);
    if (error) throw error;
    await load();
  };

  return { addresses, loading, reload: load, create, update, remove };
};
