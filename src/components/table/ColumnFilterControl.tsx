import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import type { ColumnFilter, TableColumn } from '@/lib/tableKit';

/**
 * The filter control for one column, chosen by the column's declared type.
 *
 * Lives on its own so the per-column buttons in a table head and the single
 * "Filter" popover render exactly the same thing. They used to be two copies,
 * which is how a column ends up filtering differently depending on which way
 * you reached it.
 */
export function ColumnFilterControl<T>({
  column, rows, filter, onChange,
}: {
  column: TableColumn<T>;
  /** The rows in view — the options offered are ones that will actually match. */
  rows: T[];
  filter?: ColumnFilter;
  onChange: (patch: ColumnFilter | null) => void;
}) {
  const type = column.type ?? 'text';

  if (type === 'number') {
    return (
      <div className="flex items-center gap-2">
        <Input type="number" placeholder="Min" className="h-8"
          value={filter?.min ?? ''}
          onChange={(e) => onChange({ ...filter,
            min: e.target.value === '' ? null : Number(e.target.value) })} />
        <span className="text-xs text-muted-foreground">to</span>
        <Input type="number" placeholder="Max" className="h-8"
          value={filter?.max ?? ''}
          onChange={(e) => onChange({ ...filter,
            max: e.target.value === '' ? null : Number(e.target.value) })} />
      </div>
    );
  }

  if (type === 'date') {
    return (
      <div className="flex items-center gap-2">
        <Input type="date" className="h-8 min-w-0" value={filter?.from ?? ''}
          onChange={(e) => onChange({ ...filter, from: e.target.value || null })} />
        <span className="text-xs text-muted-foreground">to</span>
        <Input type="date" className="h-8 min-w-0" value={filter?.to ?? ''}
          onChange={(e) => onChange({ ...filter, to: e.target.value || null })} />
      </div>
    );
  }

  if (type === 'boolean') {
    return (
      <div className="flex items-center gap-2">
        {([['Any', null], ['Yes', true], ['No', false]] as const).map(([label, v]) => (
          <Button key={String(label)} size="sm" className="h-7 px-2 text-xs"
            variant={(filter?.is ?? null) === v ? 'default' : 'outline'}
            onClick={() => onChange(v === null ? null : { ...filter, is: v as boolean })}>
            {label}
          </Button>
        ))}
      </div>
    );
  }

  return <ValuePicker column={column} rows={rows} filter={filter} onChange={onChange} />;
}

/**
 * The distinct values in a column, ticked on or off.
 *
 * A column of mostly-unique text — a name, a code — is unusable as a tick
 * list, so past thirty values it becomes a contains box instead.
 */
function ValuePicker<T>({
  column, rows, filter, onChange,
}: {
  column: TableColumn<T>;
  rows: T[];
  filter?: ColumnFilter;
  onChange: (patch: ColumnFilter | null) => void;
}) {
  const [q, setQ] = useState('');
  const chosen = new Set(filter?.values ?? []);

  const options = Array.from(new Set(
    rows.map((r) => (column.format ? column.format(r) : String(column.value(r) ?? '')).trim())
        .filter(Boolean),
  )).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  if (options.length > 30) {
    return (
      <Input className="h-8" placeholder="Contains…" value={filter?.contains ?? ''}
        onChange={(e) => onChange({ ...filter, contains: e.target.value || undefined })} />
    );
  }

  const shown = q ? options.filter((o) => o.toLowerCase().includes(q.toLowerCase())) : options;

  return (
    <div className="space-y-1.5">
      {options.length > 8 && (
        <Input className="h-7 text-xs" placeholder="Find a value…"
          value={q} onChange={(e) => setQ(e.target.value)} />
      )}
      <div className="max-h-48 overflow-y-auto rounded border divide-y">
        {shown.length === 0 && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">No values</p>
        )}
        {shown.map((o) => (
          <label key={o}
            className="flex items-center gap-2 px-2 py-1.5 cursor-pointer hover:bg-muted/50">
            <Checkbox
              checked={chosen.has(o)}
              onCheckedChange={(v) => {
                const next = new Set(chosen);
                if (v === true) next.add(o); else next.delete(o);
                onChange(next.size ? { ...filter, values: Array.from(next) }
                                   : { ...filter, values: [] });
              }}
            />
            <span className="text-xs truncate">{o}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

export default ColumnFilterControl;
