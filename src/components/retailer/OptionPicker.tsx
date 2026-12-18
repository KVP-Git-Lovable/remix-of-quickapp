import { useState } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { matchOption, optionsWith } from '@/lib/retailerFormConfig';

const CUSTOM = '__custom__';
const NONE = '__none__';

/** Drop-down over a configured list, optionally letting the rep type their own. */
export function OptionPicker({
  value,
  options,
  onChange,
  placeholder,
  allowCustom = false,
  allowNone = false,
  triggerClassName,
  testId,
}: {
  value?: string | null;
  options: string[];
  onChange: (value: string) => void;
  placeholder?: string;
  allowCustom?: boolean;
  allowNone?: boolean;
  triggerClassName?: string;
  testId?: string;
}) {
  const [typing, setTyping] = useState(false);
  const current = (value || '').trim();
  const custom = allowCustom && typing;

  return (
    <>
      <Select
        value={custom ? CUSTOM : matchOption(options, current) ?? current}
        onValueChange={(v) => {
          // A Select whose value is cleared from outside can report ''.
          if (!v) return;
          setTyping(v === CUSTOM);
          onChange(v === CUSTOM || v === NONE ? '' : v);
        }}
      >
        <SelectTrigger className={triggerClassName} data-testid={testId}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent className="bg-background border z-50">
          {allowNone && <SelectItem value={NONE}>None</SelectItem>}
          {(custom ? options : optionsWith(options, current)).map((o) => (
            <SelectItem key={o} value={o}>{o}</SelectItem>
          ))}
          {allowCustom && <SelectItem value={CUSTOM}>Type your own…</SelectItem>}
        </SelectContent>
      </Select>
      {custom && (
        <Input
          autoFocus
          className="bg-background mt-2"
          placeholder="Type the retailer type"
          value={value || ''}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </>
  );
}
