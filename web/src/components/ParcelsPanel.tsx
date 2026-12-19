import { useId } from 'react';
import { formatLength } from '../format.ts';
import { PARCEL_DISTANCE } from '../hooks/useParcelsNearStreet.ts';
import { PARCEL_FAR_COLOR, PARCEL_NEAR_COLOR } from '../map/layerStyle.ts';

type ParcelsPanelProps = {
  /** The slider's value in meters: updates on every move, before the debounced request. */
  distanceM: number;
  onDistanceChange: (distanceM: number) => void;
  /** Parcels in the latest response; null before the first one arrives. */
  count: number | null;
  /** A request is pending or running; the count shown belongs to the previous distance. */
  loading: boolean;
  error: string | null;
  /** The legend's far end (the color ramp's maximum); null when there's nothing to explain. */
  rampMaxM: number | null;
};

/** Distance slider, parcel count and color legend. Presentational: no state of its own. */
export function ParcelsPanel({ distanceM, onDistanceChange, count, loading, error, rampMaxM }: ParcelsPanelProps) {
  const sliderId = useId();

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={sliderId} className="flex items-baseline justify-between text-xs text-slate-600">
        <span>Parcels within</span>
        <span className="font-semibold text-slate-900 tabular-nums">{distanceM} m</span>
      </label>
      {/* Controlled input (Angular: [(ngModel)]="distance"): React renders `value` from props,
          and onChange asks the parent to change it. e.target.value is always a string. */}
      <input
        id={sliderId}
        type="range"
        min={PARCEL_DISTANCE.min}
        max={PARCEL_DISTANCE.max}
        step={PARCEL_DISTANCE.step}
        value={distanceM}
        onChange={(e) => onDistanceChange(Number(e.target.value))}
        aria-valuetext={`${distanceM} meters`}
        className="w-full accent-orange-600"
      />
      <ParcelCount count={count} loading={loading} error={error} />
      {rampMaxM !== null && <Legend maxM={rampMaxM} />}
    </div>
  );
}

function ParcelCount({ count, loading, error }: Pick<ParcelsPanelProps, 'count' | 'loading' | 'error'>) {
  if (error) {
    return (
      <p role="alert" className="text-xs text-red-700">
        {error}
      </p>
    );
  }
  // aria-live: screen readers announce the new count when it changes.
  return (
    <p aria-live="polite" className="flex items-baseline gap-2 text-xs">
      {count !== null && (
        <span className={`font-semibold text-slate-900 ${loading ? 'opacity-40' : ''}`}>
          {count.toLocaleString('en-US')} {count === 1 ? 'parcel' : 'parcels'}
        </span>
      )}
      {loading && <span className="text-slate-500">Loading parcels…</span>}
    </p>
  );
}

function Legend({ maxM }: { maxM: number }) {
  return (
    <div aria-label="Color legend: nearer parcels are darker" className="text-[11px] text-slate-500">
      <div
        className="h-2 rounded-sm"
        style={{ background: `linear-gradient(to right, ${PARCEL_NEAR_COLOR}, ${PARCEL_FAR_COLOR})` }}
      />
      <div className="mt-0.5 flex justify-between">
        <span>0 m · nearest</span>
        <span>farthest · {formatLength(maxM)}</span>
      </div>
    </div>
  );
}
