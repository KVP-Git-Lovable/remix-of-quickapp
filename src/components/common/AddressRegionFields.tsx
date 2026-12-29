import { useState } from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { COUNTRIES, INDIAN_STATES, isIndia, type AddressRegion } from '@/lib/addressLookup';

interface PickerProps {
  id: string;
  value: string;
  options: string[];
  placeholder: string;
  searchPlaceholder: string;
  onChange: (value: string) => void;
}

/**
 * Searchable list that also accepts a value that is not in the list, so a
 * state or country saved earlier in another spelling is shown as it is and
 * the user is never forced to pick from the list.
 */
const Picker = ({ id, value, options, placeholder, searchPlaceholder, onChange }: PickerProps) => {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const custom = typed.trim();
  const isListed = options.some((o) => o.toLowerCase() === custom.toLowerCase());
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    setTyped('');
  };
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setTyped(''); }}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          data-testid={id}
          className="h-9 w-full justify-between bg-background px-3 text-sm font-normal"
        >
          <span className={cn('truncate', !value && 'text-muted-foreground')}>{value || placeholder}</span>
          <ChevronsUpDown className="ml-1 h-3.5 w-3.5 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-[12rem] p-0">
        <Command>
          <CommandInput placeholder={searchPlaceholder} value={typed} onValueChange={setTyped} />
          <CommandList className="max-h-56">
            <CommandEmpty>Nothing found.</CommandEmpty>
            <CommandGroup>
              {custom && !isListed && (
                <CommandItem value={`use ${custom}`} onSelect={() => pick(custom)}>
                  Use “{custom}”
                </CommandItem>
              )}
              {value && (
                <CommandItem value="clear selection" onSelect={() => pick('')} className="text-muted-foreground">
                  Clear
                </CommandItem>
              )}
              {options.map((o) => (
                <CommandItem key={o} value={o} onSelect={() => pick(o)}>
                  <Check className={cn('mr-2 h-4 w-4', value === o ? 'opacity-100' : 'opacity-0')} />
                  {o}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};

interface Props {
  value: AddressRegion;
  onChange: (patch: Partial<AddressRegion>) => void;
  /** Prefix for the field ids, so two address blocks can sit on one page. */
  idPrefix?: string;
  className?: string;
}

/**
 * PIN code, state and country of an address. The address search fills them;
 * each one can be changed by hand afterwards.
 */
export const AddressRegionFields = ({ value, onChange, idPrefix = 'address', className }: Props) => {
  // The state list is India's; for another country the state is typed.
  const indianStates = !value.country || isIndia(value.country);
  return (
    <div className={cn('grid grid-cols-2 gap-2 sm:grid-cols-3', className)}>
      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-pincode`} className="text-xs">PIN Code</Label>
        <Input
          id={`${idPrefix}-pincode`}
          data-testid={`${idPrefix}-pincode`}
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={10}
          placeholder="PIN code"
          value={value.pincode}
          onChange={(e) => onChange({ pincode: e.target.value })}
          className="h-9 bg-background text-sm"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-state`} className="text-xs">State</Label>
        {indianStates ? (
          <Picker
            id={`${idPrefix}-state`}
            value={value.state}
            options={INDIAN_STATES}
            placeholder="Select state"
            searchPlaceholder="Search state..."
            onChange={(state) => onChange({ state })}
          />
        ) : (
          <Input
            id={`${idPrefix}-state`}
            data-testid={`${idPrefix}-state`}
            placeholder="State / province"
            value={value.state}
            onChange={(e) => onChange({ state: e.target.value })}
            className="h-9 bg-background text-sm"
          />
        )}
      </div>
      <div className="col-span-2 space-y-1 sm:col-span-1">
        <Label htmlFor={`${idPrefix}-country`} className="text-xs">Country</Label>
        <Picker
          id={`${idPrefix}-country`}
          value={value.country}
          options={COUNTRIES}
          placeholder="Select country"
          searchPlaceholder="Search country..."
          onChange={(country) => onChange({ country })}
        />
      </div>
    </div>
  );
};

export default AddressRegionFields;
