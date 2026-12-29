import { useEffect, useRef, useState } from 'react';
import { Loader2, MapPin, Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  completeSuggestion, searchAddresses, type AddressSuggestion,
} from '@/lib/addressLookup';

interface Props {
  /** Called with the chosen address, its PIN code, state and country already completed. */
  onSelect: (suggestion: AddressSuggestion) => void;
  className?: string;
  placeholder?: string;
}

/**
 * Search box that suggests addresses while typing. Choosing one hands the
 * address with its PIN code, state and country to the form, which fills its
 * own fields; the fields stay ordinary, editable inputs.
 */
export const AddressSearch = ({ onSelect, className, placeholder = 'Search address, area or landmark' }: Props) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AddressSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [message, setMessage] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);

  // Search a moment after the user stops typing; a newer search cancels the older one.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 3) {
      setResults([]);
      setMessage('');
      setSearching(false);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setResults([]);
        setMessage('Address search needs internet. You can type the address below.');
        return;
      }
      setSearching(true);
      setMessage('');
      try {
        const found = await searchAddresses(q, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setResults(found);
        setMessage(found.length ? '' : 'No matching address. You can type the address below.');
      } catch {
        if (ctrl.signal.aborted) return;
        setResults([]);
        setMessage('Address search is not reachable right now. You can type the address below.');
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query]);

  // Close the list when the user taps outside it.
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | TouchEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('touchstart', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('touchstart', close);
    };
  }, [open]);

  const choose = async (s: AddressSuggestion) => {
    setChoosing(true);
    try {
      onSelect(await completeSuggestion(s));
    } finally {
      setChoosing(false);
      setOpen(false);
      setQuery('');
      setResults([]);
    }
  };

  const showList = open && query.trim().length >= 3 && (results.length > 0 || !!message || searching);

  return (
    <div ref={boxRef} className={cn('relative', className)}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          autoComplete="off"
          data-testid="address-search-input"
          aria-label="Search address"
          placeholder={placeholder}
          value={query}
          disabled={choosing}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
            // Enter must not submit the form the search sits in.
            if (e.key === 'Enter') e.preventDefault();
          }}
          className="h-9 bg-background pl-8 pr-8 text-sm [&::-webkit-search-cancel-button]:hidden"
        />
        {(searching || choosing) ? (
          <Loader2 className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
        ) : query ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => { setQuery(''); setOpen(false); }}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground hover:bg-muted"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      {showList && (
        <div
          role="listbox"
          data-testid="address-search-results"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
        >
          {results.map((s) => (
            <button
              key={s.id}
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => choose(s)}
              className="flex w-full items-start gap-2 border-b border-border px-3 py-2 text-left last:border-b-0 hover:bg-accent focus:bg-accent focus:outline-none"
            >
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{s.label}</span>
                {s.secondary && (
                  <span className="block text-xs text-muted-foreground">{s.secondary}</span>
                )}
              </span>
            </button>
          ))}
          {!results.length && (
            <p className="px-3 py-2 text-xs text-muted-foreground">
              {searching ? 'Searching…' : message}
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default AddressSearch;
