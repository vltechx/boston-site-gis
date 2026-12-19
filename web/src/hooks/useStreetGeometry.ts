import type { StreetGeoJson } from '../api/types.ts';
import { type QueryState, useApiQuery } from './useApiQuery.ts';

/** The segments of one street as GeoJSON; idle when streetId is null.
 *  (Angular: a typed service method, StreetService.getGeometry(id), over HttpClient.) */
export function useStreetGeometry(streetId: number | null): QueryState<StreetGeoJson> {
  return useApiQuery<StreetGeoJson>(streetId === null ? null : `/api/streets/${streetId}`);
}
