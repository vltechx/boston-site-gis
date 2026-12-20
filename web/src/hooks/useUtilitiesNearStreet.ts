import type { NearbyUtilitiesGeoJson } from '../api/types.ts';
import { type QueryState, useApiQuery } from './useApiQuery.ts';

/** The distance choices for the utilities check, in meters. The API caps it at 100 m: a
 *  conflict check looks close in. */
export const UTILITY_DISTANCES = [5, 10, 25, 50, 100] as const;
export const UTILITY_DISTANCE_INITIAL = 10;

/** OpenStreetMap utilities within distanceM of a street, nearest first; idle when streetId is
 *  null (no street, or the utilities layer is switched off, so nothing is fetched). */
export function useUtilitiesNearStreet(streetId: number | null, distanceM: number): QueryState<NearbyUtilitiesGeoJson> {
  return useApiQuery<NearbyUtilitiesGeoJson>(
    streetId === null ? null : `/api/streets/${streetId}/utilities?distance=${distanceM}`,
  );
}
