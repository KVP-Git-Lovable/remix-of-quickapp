import { useEffect, useRef } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MapPin, Loader2 } from 'lucide-react';
import type { AddressParts } from '@/lib/addressFormat';
import { StateSelect } from '@/components/common/StateSelect';
import { usePincodeLookup } from '@/hooks/usePincodeLookup';

export type AddressValue = AddressParts & {
  contact_person?: string | null;
  contact_phone?: string | null;
  /** Optional, display only: lets the state picker offer what the GSTIN implies. */
  gstin?: string | null;
};

interface Props {
  value: AddressValue;
  onChange: (next: AddressValue) => void;
  showContact?: boolean;
  compact?: boolean;
}

export const AddressFormFields = ({ value, onChange, showContact = true, compact = false }: Props) => {
  const set = (patch: Partial<AddressValue>) => onChange({ ...value, ...patch });
  const inputCls = compact ? 'h-9' : '';

  const { place, loading: pinLoading } = usePincodeLookup(value.pincode);

  /* Fill State and Country from the pincode, but only once per pincode: if
     somebody corrects the state afterwards -- which is the right thing to do
     on the 52 pincodes that straddle a border -- re-running would overwrite
     them on the next keystroke anywhere else in the form. */
  const filledFor = useRef<string | null>(null);
  useEffect(() => {
    if (!place || filledFor.current === place.pincode) return;
    filledFor.current = place.pincode;

    const patch: Partial<AddressValue> = {};
    if (place.state) patch.state = place.state;
    // Country is only ever set when blank: a pincode cannot overrule somebody
    // who deliberately typed another country.
    if (!String(value.country || '').trim()) patch.country = place.country;
    /* City is filled from the taluka only, and only when blank. The district
       is NOT used: for 110025 it is "South East", an administrative division
       of Delhi, which is not a city anybody would write on an address. A
       wrong value in a required field is worse than an empty one. */
    if (!String(value.city || '').trim() && place.taluka) {
      patch.city = place.taluka;
    }
    if (Object.keys(patch).length) onChange({ ...value, ...patch });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place]);
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="sm:col-span-2">
        <Label className="text-xs">Address Line 1 <span className="text-destructive">*</span></Label>
        <Input className={inputCls} value={value.address_line1 || ''} onChange={(e) => set({ address_line1: e.target.value })} placeholder="House / building / street" />
      </div>
      <div className="sm:col-span-2">
        <Label className="text-xs">Address Line 2</Label>
        <Input className={inputCls} value={value.address_line2 || ''} onChange={(e) => set({ address_line2: e.target.value })} placeholder="Area / locality" />
      </div>
      <div>
        <Label className="text-xs">City <span className="text-destructive">*</span></Label>
        <Input className={inputCls} value={value.city || ''} onChange={(e) => set({ city: e.target.value })} />
      </div>
      <div>
        <Label className="text-xs">State</Label>
        <StateSelect value={value.state || ''} onChange={(state) => set({ state })} gstin={value.gstin} />
      </div>
      <div>
        <Label className="text-xs flex items-center gap-1.5">
          Pincode <span className="text-destructive">*</span>
          {pinLoading && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
        </Label>
        <Input
          className={inputCls}
          value={value.pincode || ''}
          onChange={(e) => set({ pincode: e.target.value.replace(/\D/g, '').slice(0, 6) })}
          inputMode="numeric"
          maxLength={6}
          placeholder="6 digits"
        />
        {place && (
          <p className="text-[11px] mt-1 flex items-start gap-1 text-muted-foreground">
            <MapPin className="h-3 w-3 mt-0.5 shrink-0" />
            <span>
              {[place.taluka, place.district].filter(Boolean).join(', ')}
              {place.district || place.taluka ? ' · ' : ''}
              <span className="font-medium text-foreground">{place.state}</span>
              {place.confidence === 'ambiguous' && place.otherStates.length > 0 && (
                <span className="block text-amber-600 dark:text-amber-500">
                  This pincode also covers {place.otherStates.join(', ')} — check the state.
                </span>
              )}
            </span>
          </p>
        )}
      </div>
      <div>
        <Label className="text-xs">Country</Label>
        <Input className={inputCls} value={value.country || 'India'} onChange={(e) => set({ country: e.target.value })} />
      </div>
      <div className="sm:col-span-2">
        <Label className="text-xs">Landmark</Label>
        <Input className={inputCls} value={value.landmark || ''} onChange={(e) => set({ landmark: e.target.value })} />
      </div>
      {showContact && (
        <>
          <div>
            <Label className="text-xs">Contact Person</Label>
            <Input className={inputCls} value={value.contact_person || ''} onChange={(e) => set({ contact_person: e.target.value })} />
          </div>
          <div>
            <Label className="text-xs">Contact Phone</Label>
            <Input className={inputCls} value={value.contact_phone || ''} onChange={(e) => set({ contact_phone: e.target.value })} inputMode="tel" />
          </div>
        </>
      )}
    </div>
  );
};

export default AddressFormFields;
