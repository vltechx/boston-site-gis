import type { ReactNode } from 'react';
import type { UtilityProperties } from '../api/types.ts';
import { formatVoltage } from '../format.ts';
import { UTILITY_RELATION_STYLE, UTILITY_STYLE } from '../map/layerStyle.ts';

type UtilityDetailsCardProps = {
  utility: UtilityProperties;
  onClose: () => void;
};

/** A clicked utility: its kind, the tags that matter, every OSM tag, and a link to the source. */
export function UtilityDetailsCard({ utility, onClose }: UtilityDetailsCardProps) {
  const { osmId, kind, name, operator, voltage, location, substance, tags, distanceM, relation, alongStreetM } = utility;
  const kindLabel = UTILITY_STYLE[kind].label;
  const tagEntries = Object.entries(tags).sort(([a], [b]) => a.localeCompare(b));

  return (
    <section aria-label="Selected utility" className="rounded-lg bg-white px-3 py-2 shadow-md">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold break-words text-slate-900">{name ?? kindLabel}</h2>
          {name && <p className="text-xs text-slate-500">{kindLabel}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close utility details"
          className="rounded px-1.5 text-lg leading-none text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          ×
        </button>
      </div>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <Row label="Street">
          <span className={relation === 'nearby' ? '' : 'font-semibold text-red-700'}>
            {UTILITY_RELATION_STYLE[relation].label}
          </span>
          {relation === 'runs_along' && (
            <span className="text-slate-500"> ({Math.round(alongStreetM)} m within 5 m of the centerline)</span>
          )}
        </Row>
        <Row label="Distance">{distanceM.toFixed(1)} m from the centerline</Row>
        {/* Only what OSM tags: an untagged value is left out, not guessed. */}
        {operator && <Row label="Operator">{operator}</Row>}
        {voltage && <Row label="Voltage">{formatVoltage(voltage)}</Row>}
        {location && <Row label="Location">{location}</Row>}
        {substance && <Row label="Substance">{substance}</Row>}
      </dl>
      <details className="mt-1 text-xs">
        <summary className="cursor-pointer text-slate-600">All OpenStreetMap tags ({tagEntries.length})</summary>
        <dl className="mt-1 grid max-h-40 grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 overflow-y-auto font-mono text-[11px]">
          {tagEntries.map(([key, value]) => (
            <Row key={key} label={key}>
              {value}
            </Row>
          ))}
        </dl>
      </details>
      <a
        href={`https://www.openstreetmap.org/${osmId}`}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-1 inline-block text-xs text-sky-700 hover:underline"
      >
        {osmId} on OpenStreetMap ↗
      </a>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-slate-500">{label}</dt>
      <dd className="break-words text-slate-900">{children}</dd>
    </>
  );
}
