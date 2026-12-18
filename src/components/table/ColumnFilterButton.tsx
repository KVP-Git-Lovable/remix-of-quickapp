import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Filter, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { type ColumnFilter, type TableColumn, filterIsActive } from '@/lib/tableKit';
import { ColumnFilterControl } from './ColumnFilterControl';

/**
 * A filter on the column's own heading.
 *
 * One "Filter" button for the whole table hid which columns were narrowed
 * behind a count; put on the heading, the funnel fills in on the column it
 * is acting on, so a filtered table says so where you are looking.
 */
export function ColumnFilterButton<T>({
  column, rows, filter, onChange,
}: {
  column: TableColumn<T>;
  rows: T[];
  filter?: ColumnFilter;
  onChange: (patch: ColumnFilter | null) => void;
}) {
  const active = filterIsActive(filter);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Filter by ${column.header}${active ? ' (filtered)' : ''}`}
          title={`Filter by ${column.header}`}
          className={cn('h-6 w-6 shrink-0',
            active
              ? 'text-primary opacity-100'
              : 'opacity-0 group-hover/head:opacity-60 focus-visible:opacity-100')}
          onClick={(e) => e.stopPropagation()}
        >
          <Filter className={cn('h-3 w-3', active && 'fill-current')} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-3 space-y-2"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold">{column.header}</span>
          {active && (
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs gap-1"
              onClick={() => onChange(null)}>
              <X className="h-3 w-3" /> Clear
            </Button>
          )}
        </div>
        <ColumnFilterControl column={column} rows={rows} filter={filter} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}

export default ColumnFilterButton;
