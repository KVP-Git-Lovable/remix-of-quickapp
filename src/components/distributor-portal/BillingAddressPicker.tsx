import { useEffect, useMemo } from 'react';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Building2, BookMarked, Pencil } from 'lucide-react';
import AddressFormFields, { type AddressValue } from '@/components/common/AddressFormFields';
import SavedAddressesManager from './SavedAddressesManager';
import { useSavedAddresses, addressMatchesType, type SavedAddress } from '@/hooks/useSavedAddresses';
import { formatAddress } from '@/lib/addressFormat';

/**
 * Who the invoice names on a primary order.
 *
 * The order used to print the distributor's name with no address at all and
 * no way to change it, which is wrong for a distributor that bills from a
 * second entity or a separate accounts office. This mirrors
 * ShippingAddressPicker deliberately -- same three sources, same "save this
 * for next time" behaviour -- so the two cards read as one idea.
 */
export type BillingSource = 'distributor' | 'saved' | 'custom';

export interface BillingSelection {
  source: BillingSource;
  savedAddressId: string | null;
  custom?: AddressValue;
  /** Tick to drop a one-off address into the address book as you submit. */
  saveCustom?: boolean;
  customLabel?: string;
}

interface Props {
  distributorId: string;
  /** The distributor record itself -- the default, and the fallback. */
  distributor: any;
  value: BillingSelection;
  onChange: (v: BillingSelection) => void;
  disabled?: boolean;
}

/**
 * The distributor's billing address, composed from its record.
 *
 * Onboarding stores the street line and the city/state/pincode in SEPARATE
 * columns, and its billing street line is optional -- the form says "leave
 * blank to use the address above". So `billing_address` is routinely null
 * while `billing_city`/`billing_state`/`billing_pincode` are filled. Reading
 * one column alone is why the order screen showed nothing; the parts have to
 * be assembled, with the general address as the street fallback.
 */
export const distributorBillingAddress = (d: any): string => {
  if (!d) return '';
  const street = (d.billing_address || d.address || '').trim();
  return formatAddress({
    address_line1: street,
    city: d.billing_city || d.city,
    state: d.billing_state || d.state,
    pincode: d.billing_pincode || d.pincode,
    country: d.billing_country,
  });
};

/**
 * Where goods go by default: the delivery address captured at onboarding,
 * falling back to billing when the form's "same as billing" was ticked.
 */
export const distributorDeliveryAddress = (d: any): string => {
  if (!d) return '';
  if (d.delivery_same_as_billing) return distributorBillingAddress(d);
  const street = (d.delivery_address || '').trim();
  if (!street && !d.delivery_city) return distributorBillingAddress(d);
  return formatAddress({
    address_line1: street || d.address,
    city: d.delivery_city || d.billing_city || d.city,
    state: d.delivery_state || d.billing_state || d.state,
    pincode: d.delivery_pincode || d.billing_pincode || d.pincode,
    country: d.delivery_country,
  });
};

export const BillingAddressPicker = ({
  distributorId, distributor, value, onChange, disabled,
}: Props) => {
  const { addresses: allAddresses, loading, reload } = useSavedAddresses(distributorId) as any;
  const addresses: SavedAddress[] = useMemo(
    () => (allAddresses || []).filter((a: SavedAddress) => addressMatchesType(a, 'billing')),
    [allAddresses]
  );

  const set = (patch: Partial<BillingSelection>) => onChange({ ...value, ...patch });

  // Picking "Saved" with nothing chosen should land on the default rather
  // than an empty select the user has to notice.
  useEffect(() => {
    if (value.source === 'saved' && !value.savedAddressId && addresses.length > 0) {
      const def = addresses.find((a) => a.is_default) || addresses[0];
      if (def) set({ savedAddressId: def.id });
    }
  }, [addresses, value.source]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedSaved = useMemo(
    () => addresses.find((a) => a.id === value.savedAddressId),
    [addresses, value.savedAddressId]
  );

  const ownAddress = distributorBillingAddress(distributor);
  const gstin = distributor?.gst_number || distributor?.gstin || '';
  const state = distributor?.billing_state || distributor?.state || '';

  const OPTIONS: { v: BillingSource; label: string; icon: any }[] = [
    { v: 'distributor', label: 'On file', icon: Building2 },
    { v: 'saved', label: 'Saved', icon: BookMarked },
    { v: 'custom', label: 'New custom', icon: Pencil },
  ];

  return (
    <div className="space-y-3">
      <p className="font-semibold">{distributor?.name || '—'}</p>
      <p className="text-xs text-muted-foreground">
        {gstin ? `GSTIN ${gstin}` : 'GSTIN —'}
        {state ? ` · ${state}` : ''}
      </p>

      <div>
        <Label className="text-xs text-muted-foreground">Billing Address</Label>
        <div className="grid grid-cols-3 gap-2 mt-1.5">
          {OPTIONS.map((o) => {
            const Icon = o.icon;
            const active = value.source === o.v;
            return (
              <button
                key={o.v}
                type="button"
                disabled={disabled}
                onClick={() => set({ source: o.v })}
                className={[
                  'flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs transition-colors',
                  active ? 'border-foreground bg-muted font-medium' : 'hover:bg-muted/50',
                  disabled ? 'opacity-60 cursor-not-allowed' : '',
                ].join(' ')}
              >
                <span
                  className={[
                    'w-3.5 h-3.5 rounded-full border grid place-items-center shrink-0',
                    active ? 'border-foreground' : '',
                  ].join(' ')}
                >
                  {active && <span className="w-2 h-2 rounded-full bg-foreground" />}
                </span>
                <Icon className="w-3.5 h-3.5" />
                <span className="truncate">{o.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {value.source === 'distributor' && (
        <div className="rounded-lg border bg-muted/30 p-3">
          {ownAddress ? (
            <p className="text-xs text-muted-foreground">{ownAddress}</p>
          ) : (
            <p className="text-xs text-amber-600">
              No billing address is saved on this distributor yet. Add one in
              Company Profile, or enter one here with “New custom”.
            </p>
          )}
        </div>
      )}

      {value.source === 'saved' && (
        <div className="space-y-2">
          <Select
            value={value.savedAddressId || ''}
            onValueChange={(v) => set({ savedAddressId: v })}
            disabled={disabled || addresses.length === 0}
          >
            <SelectTrigger>
              <SelectValue
                placeholder={
                  loading ? 'Loading…' : addresses.length ? 'Select billing address' : 'No saved billing addresses yet'
                }
              />
            </SelectTrigger>
            <SelectContent>
              {addresses.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.label}
                  {a.is_default ? ' (default)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {selectedSaved && (
            <p className="text-xs text-muted-foreground">
              {selectedSaved.formatted_address || formatAddress(selectedSaved)}
            </p>
          )}
          <SavedAddressesManager
            distributorId={distributorId}
            addressType="billing"
            onChanged={reload}
            trigger={
              <button type="button" className="text-xs underline text-muted-foreground">
                Manage billing addresses
              </button>
            }
          />
        </div>
      )}

      {value.source === 'custom' && (
        <div className="space-y-3">
          {/* gstin rides inside the value so the state picker can offer
              what the GSTIN implies, same as the onboarding form. */}
          <AddressFormFields
            value={{ ...(value.custom || {}), gstin }}
            onChange={(v) => set({ custom: v })}
          />
          <div className="flex items-center gap-2">
            <Checkbox
              id="bill-save"
              checked={!!value.saveCustom}
              onCheckedChange={(v) => set({ saveCustom: !!v })}
              disabled={disabled}
            />
            <Label htmlFor="bill-save" className="cursor-pointer text-sm">
              Save this to Company Profile for next time
            </Label>
          </div>
          {value.saveCustom && (
            <div>
              <Label className="text-xs">Label</Label>
              <Input
                value={value.customLabel || ''}
                onChange={(e) => set({ customLabel: e.target.value })}
                placeholder="e.g. Head Office, Accounts"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default BillingAddressPicker;
