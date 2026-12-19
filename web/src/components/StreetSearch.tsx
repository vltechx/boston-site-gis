// Street search box with a results list. Owns what the user types; reports the picked
// street to the parent through onSelect (Angular: an @Output() EventEmitter).
import { type ReactNode, useId, useState } from 'react';
import { STREET_SEARCH_LIMIT } from '../api/client.ts';
import type { StreetSummary } from '../api/types.ts';
import { formatLength } from '../format.ts';
import { MIN_QUERY_LENGTH, type StreetSearchState, useStreetSearch } from '../hooks/useStreetSearch.ts';

type StreetSearchProps = {
  selectedStreetId: number | null;
  onSelect: (street: StreetSummary) => void;
};

export function StreetSearch({ selectedStreetId, onSelect }: StreetSearchProps) {
  // Local state: only this component cares about the text and whether the list is open.
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const search = useStreetSearch(query);
  const inputId = useId(); // unique id linking <label> and <input>, stable across renders

  function handleSelect(street: StreetSummary) {
    onSelect(street); // tell the parent (Angular: this.select.emit(street))
    setQuery(street.name);
    setOpen(false);
  }

  return (
    <div className="rounded-lg bg-white shadow-md">
      <label htmlFor={inputId} className="sr-only">
        Search for a street
      </label>
      <input
        id={inputId}
        type="search"
        // Controlled input: React state is the source of truth (Angular: [(ngModel)]="query").
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
        placeholder="Search for a street, e.g. Boylston"
        autoComplete="off"
        className="w-full rounded-lg px-3 py-2 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:ring-2 focus:ring-sky-500"
      />
      {open && query.trim() !== '' && (
        <SearchResults
          query={query.trim()}
          search={search}
          selectedStreetId={selectedStreetId}
          onSelect={handleSelect}
        />
      )}
    </div>
  );
}

type SearchResultsProps = {
  query: string;
  search: StreetSearchState;
  selectedStreetId: number | null;
  onSelect: (street: StreetSummary) => void;
};

/** One branch per search state, so every state shows something deliberate. */
function SearchResults({ query, search, selectedStreetId, onSelect }: SearchResultsProps) {
  switch (search.status) {
    case 'idle':
      return <Message>Type at least {MIN_QUERY_LENGTH} letters.</Message>;
    case 'error':
      return <Message tone="error">{search.message}</Message>;
    case 'loading':
      if (search.streets.length === 0) return <Message>Searching…</Message>;
      // Keep the previous results, dimmed, while the new request runs.
      return <StreetList streets={search.streets} busy selectedStreetId={selectedStreetId} onSelect={onSelect} />;
    case 'success':
      if (search.streets.length === 0) return <Message>No streets start with “{query}”.</Message>;
      return <StreetList streets={search.streets} busy={false} selectedStreetId={selectedStreetId} onSelect={onSelect} />;
  }
}

type StreetListProps = {
  streets: StreetSummary[];
  busy: boolean;
  selectedStreetId: number | null;
  onSelect: (street: StreetSummary) => void;
};

function StreetList({ streets, busy, selectedStreetId, onSelect }: StreetListProps) {
  return (
    <div className={`border-t border-slate-100 ${busy ? 'opacity-60' : ''}`} aria-busy={busy}>
      <ul className="max-h-80 overflow-y-auto py-1">
        {/* Angular: @for (street of streets; track street.streetId) */}
        {streets.map((street) => (
          <li key={street.streetId}>
            <button
              type="button"
              onClick={() => onSelect(street)}
              aria-current={street.streetId === selectedStreetId || undefined}
              className="flex w-full flex-col items-start px-3 py-1.5 text-left hover:bg-slate-100 focus:bg-slate-100 focus:outline-none aria-[current]:bg-sky-50"
            >
              <span className="text-sm font-medium text-slate-900">{street.name}</span>
              <span className="text-xs text-slate-500">
                {street.neighborhoods.join(', ') || 'No neighborhood'} · {formatLength(street.lengthM)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {streets.length === STREET_SEARCH_LIMIT && (
        <p className="border-t border-slate-100 px-3 py-1.5 text-xs text-slate-500">
          Showing the first {STREET_SEARCH_LIMIT}. Keep typing to narrow the list.
        </p>
      )}
    </div>
  );
}

function Message({ tone = 'info', children }: { tone?: 'info' | 'error'; children: ReactNode }) {
  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={`border-t border-slate-100 px-3 py-2 text-sm ${tone === 'error' ? 'text-red-700' : 'text-slate-500'}`}
    >
      {children}
    </p>
  );
}
