import type { ParcelDetail } from '../api/types.ts';
import { type QueryState, useApiQuery } from './useApiQuery.ts';

/** One parcel's full record (type, area); idle when parcelId is null. */
export function useParcel(parcelId: string | null): QueryState<ParcelDetail> {
  // encodeURIComponent: parcelId comes from map data, so don't trust it to be URL-safe.
  return useApiQuery<ParcelDetail>(parcelId === null ? null : `/api/parcels/${encodeURIComponent(parcelId)}`);
}
