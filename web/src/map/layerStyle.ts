// Ids and colors shared between the layer components and the panels that explain them.
// A plain module, not a component file: Vite's Fast Refresh keeps component state across
// edits only in files that export nothing but components.
import type { NearbyParcelsGeoJson } from '../api/types.ts';

/** Layer ids. Parcels are inserted below the street's casing so the street stays on top. */
export const LAYER_IDS = {
  streetCasing: 'selected-street-casing',
  streetLine: 'selected-street-line',
  parcelFill: 'nearby-parcels-fill',
  parcelOutline: 'nearby-parcels-outline',
  parcelSelected: 'nearby-parcels-selected',
} as const;

/** Parcel fill ramp: nearest to the street -> farthest (Tailwind orange-600 -> amber-200). */
export const PARCEL_NEAR_COLOR = '#ea580c';
export const PARCEL_FAR_COLOR = '#fde68a';

/** The far end of the color ramp: the farthest parcel in the response, so the ramp always
 *  matches the parcels on screen (even while a new distance is loading). At least 1 m,
 *  because a Mapbox interpolate expression needs ascending stops (0 m, then more). */
export function parcelRampMaxM(data: NearbyParcelsGeoJson): number {
  return data.features.reduce((max, f) => Math.max(max, f.properties.distanceM), 1);
}
