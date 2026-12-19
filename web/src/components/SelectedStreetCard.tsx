import type { ReactNode } from 'react';
import type { StreetSummary } from '../api/types.ts';
import { formatLength } from '../format.ts';

type SelectedStreetCardProps = {
  street: StreetSummary;
  loading: boolean; // the street's geometry is being fetched
  error: string | null; // why the geometry could not be fetched
  onClear: () => void; // Angular: @Output() clear = new EventEmitter<void>()
  children?: ReactNode; // shown below a divider (Angular: <ng-content>)
};

/** Presentational: renders its props, keeps no state of its own. */
export function SelectedStreetCard({ street, loading, error, onClear, children }: SelectedStreetCardProps) {
  return (
    <section aria-label="Selected street" className="rounded-lg bg-white px-3 py-2 shadow-md">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">{street.name}</h2>
          <p className="text-xs text-slate-500">
            {street.neighborhoods.join(', ') || 'No neighborhood'} · {formatLength(street.lengthM)} ·{' '}
            {street.segmentCount} {street.segmentCount === 1 ? 'segment' : 'segments'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClear}
          aria-label={`Clear ${street.name}`}
          className="rounded px-1.5 text-lg leading-none text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          ×
        </button>
      </div>
      {loading && (
        <p role="status" className="mt-1 text-xs text-slate-500">
          Loading street…
        </p>
      )}
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-700">
          {error}
        </p>
      )}
      {children && <div className="mt-2 border-t border-slate-100 pt-2">{children}</div>}
    </section>
  );
}
