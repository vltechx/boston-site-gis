import type { NearbyParcelsGeoJson } from '../api/types.ts';
import { type QueryState, useApiQuery } from './useApiQuery.ts';

/** The distance slider's range in meters. The API caps distance at 200 m. */
export const PARCEL_DISTANCE = { min: 10, max: 200, step: 10, initial: 50 } as const;

/** Parcels within distanceM meters of a street, nearest first; idle when streetId is null.
 *  (Angular: ParcelService.nearStreet(id, distance) returning an Observable.)
 *
 *  Pass a debounced distance: every new value is a new URL, and so a new request. */
export function useParcelsNearStreet(streetId: number | null, distanceM: number): QueryState<NearbyParcelsGeoJson> {
  return useApiQuery<NearbyParcelsGeoJson>(
    streetId === null ? null : `/api/streets/${streetId}/parcels?distance=${distanceM}`,
  );
}
