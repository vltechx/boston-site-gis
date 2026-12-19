import type { ReactNode } from 'react';
import type { NearbyParcelProperties, ParcelDetail } from '../api/types.ts';
import { formatArea, formatDistance } from '../format.ts';
import type { QueryState } from '../hooks/useApiQuery.ts';

type ParcelDetailsCardProps = {
  /** What the map already knows about the parcel: shown at once, with no request. */
  parcel: NearbyParcelProperties;
  /** The parcel's full record from /api/parcels/{id}: type and area. */
  detail: QueryState<ParcelDetail>;
  onClose: () => void;
};

// Boston's POLY_TYPE codes; unknown codes are shown as they are.
const POLY_TYPE_LABELS: Record<string, string> = {
  FEE: 'Fee (ownership parcel)',
  PRIV_ROW: 'Private right-of-way',
};

export function ParcelDetailsCard({ parcel, detail, onClose }: ParcelDetailsCardProps) {
  // Narrow the union once: `props` exists only when the request succeeded.
  const props = detail.status === 'success' ? detail.data.properties : null;
  const pending = detail.status === 'loading' ? '…' : '—';

  return (
    <section aria-label="Selected parcel" className="rounded-lg bg-white px-3 py-2 shadow-md">
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">Parcel {parcel.parcelId}</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close parcel details"
          className="rounded px-1.5 text-lg leading-none text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          ×
        </button>
      </div>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <Row label="Distance to street">{formatDistance(parcel.distanceM)}</Row>
        <Row label="LOC ID">{parcel.locId ?? '—'}</Row>
        <Row label="Type">{props?.polyType ? (POLY_TYPE_LABELS[props.polyType] ?? props.polyType) : pending}</Row>
        <Row label="Area">{props ? formatArea(props.areaM2) : pending}</Row>
      </dl>
      {detail.status === 'error' && (
        <p role="alert" className="mt-1 text-xs text-red-700">
          {detail.message}
        </p>
      )}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      {/* <>…</> is a Fragment: two siblings without a wrapper element, so each <dt>/<dd>
          pair stays a direct child of the grid (Angular: <ng-container>). */}
      <dt className="text-slate-500">{label}</dt>
      <dd className="break-all text-slate-900">{children}</dd>
    </>
  );
}
