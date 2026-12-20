import { useId } from 'react';
import type { UtilityKind, UtilityProperties, UtilityRelation } from '../api/types.ts';
import { UTILITY_DISTANCES } from '../hooks/useUtilitiesNearStreet.ts';
import { UTILITY_RELATION_STYLE, UTILITY_STYLE } from '../map/layerStyle.ts';

type UtilitiesPanelProps = {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  distanceM: number;
  onDistanceChange: (distanceM: number) => void;
  /** The utilities in the latest response; null before the first one arrives. */
  utilities: UtilityProperties[] | null;
  loading: boolean;
  error: string | null;
};

/** The utilities toggle, distance choice, conflict count and legend. Presentational: the
 *  counts are derived from `utilities` on every render, never stored. */
export function UtilitiesPanel(props: UtilitiesPanelProps) {
  const { enabled, onEnabledChange, distanceM, onDistanceChange } = props;
  const toggleId = useId();

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={toggleId} className="flex items-center gap-2 text-xs text-slate-600">
        {/* Controlled checkbox (Angular: [(ngModel)] on a checkbox): `checked` comes from props. */}
        <input
          id={toggleId}
          type="checkbox"
          checked={enabled}
          onChange={(e) => onEnabledChange(e.target.checked)}
          className="accent-violet-600"
        />
        <span className="font-medium text-slate-900">Utilities</span>
        <span>from OpenStreetMap</span>
      </label>
      {enabled && (
        <>
          <DistanceChoice value={distanceM} onChange={onDistanceChange} />
          <UtilitySummary {...props} />
        </>
      )}
    </div>
  );
}

function DistanceChoice({ value, onChange }: { value: number; onChange: (m: number) => void }) {
  return (
    <div role="group" aria-label="Utilities within" className="flex items-center gap-1 text-xs">
      <span className="mr-1 text-slate-600">Within</span>
      {UTILITY_DISTANCES.map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={m === value}
          onClick={() => onChange(m)}
          className={`rounded px-1.5 py-0.5 tabular-nums ${
            m === value ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          {m} m
        </button>
      ))}
    </div>
  );
}

function UtilitySummary({ distanceM, utilities, loading, error }: UtilitiesPanelProps) {
  if (error) {
    return (
      <p role="alert" className="text-xs text-red-700">
        {error}
      </p>
    );
  }
  if (utilities === null) {
    return (
      <p role="status" className="text-xs text-slate-500">
        Loading utilities…
      </p>
    );
  }

  if (utilities.length === 0) {
    return (
      <p aria-live="polite" className={`text-xs text-slate-600 ${loading ? 'opacity-40' : ''}`}>
        No mapped utilities within {distanceM} m of this street. OpenStreetMap coverage of buried
        utilities is limited.
      </p>
    );
  }

  const runsAlong = utilities.filter((u) => u.relation === 'runs_along').length;
  const crosses = utilities.filter((u) => u.relation === 'crosses').length;
  const kinds = [...new Set(utilities.map((u) => u.kind))];
  const relations = (['runs_along', 'crosses'] as const).filter((r) => (r === 'runs_along' ? runsAlong : crosses) > 0);
  // "7 utilities within 10 m: 2 run along the street, 2 cross it"
  const conflicts = [
    runsAlong > 0 && `${runsAlong} ${runsAlong === 1 ? 'runs' : 'run'} along the street`,
    crosses > 0 && `${crosses} ${crosses === 1 ? 'crosses' : 'cross'} it`,
  ].filter(Boolean);

  return (
    <div className={`flex flex-col gap-1 ${loading ? 'opacity-40' : ''}`}>
      <p aria-live="polite" className="text-xs text-slate-900">
        <span className="font-semibold">
          {utilities.length} {utilities.length === 1 ? 'utility' : 'utilities'}
        </span>{' '}
        within {distanceM} m
        {conflicts.length > 0 ? (
          <>
            : <span className="font-semibold text-red-700">{conflicts.join(', ')}</span>
          </>
        ) : (
          ', none on or across the street'
        )}
        {loading && <span className="text-slate-500"> · Loading…</span>}
      </p>
      <Legend kinds={kinds} relations={relations} />
      <p className="text-[11px] text-slate-500">
        Only what OpenStreetMap maps: Boston's gas, water and sewer networks are mostly missing.
      </p>
    </div>
  );
}

/** One row per kind on the map, plus a halo row per conflict that is on the map. */
function Legend({ kinds, relations }: { kinds: UtilityKind[]; relations: UtilityRelation[] }) {
  return (
    <ul aria-label="Utilities legend" className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px] text-slate-600">
      {kinds.map((kind) => (
        <li key={kind} className="flex items-center gap-1.5">
          <Swatch kind={kind} />
          {UTILITY_STYLE[kind].label}
        </li>
      ))}
      {relations.map((relation) => (
        <li key={relation} className="flex items-center gap-1.5">
          <svg width="18" height="8" aria-hidden="true">
            <rect x="0" y="1" width="18" height="6" rx="3" fill={UTILITY_RELATION_STYLE[relation].haloColor!} opacity="0.5" />
          </svg>
          {UTILITY_RELATION_STYLE[relation].label}
        </li>
      ))}
    </ul>
  );
}

function Swatch({ kind }: { kind: UtilityKind }) {
  const { color, dashed } = UTILITY_STYLE[kind];
  return (
    <svg width="18" height="8" aria-hidden="true">
      {kind === 'substation' ? (
        <rect x="3" y="0.5" width="12" height="7" fill={color} fillOpacity="0.18" stroke={color} />
      ) : (
        <line
          x1="1"
          y1="4"
          x2="17"
          y2="4"
          stroke={color}
          strokeWidth={kind === 'minor_power_line' ? 1.5 : 2.5}
          strokeDasharray={dashed ? '4 2.5' : undefined}
        />
      )}
    </svg>
  );
}
