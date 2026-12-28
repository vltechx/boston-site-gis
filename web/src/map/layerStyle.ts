// Ids and colors shared between the layer components and the panels that explain them.
// A plain module, not a component file: Vite's Fast Refresh keeps component state across
// edits only in files that export nothing but components.
import type { NearbyParcelsGeoJson, UtilityKind, UtilityRelation } from '../api/types.ts';

/** Layer ids. Bottom to top: parcels, the street, utilities, then the basemap's labels.
 *  Utilities sit above the street so a cable under the pavement isn't hidden by its line. */
export const LAYER_IDS = {
  streetCasing: 'selected-street-casing',
  streetLine: 'selected-street-line',
  parcelFill: 'nearby-parcels-fill',
  parcelOutline: 'nearby-parcels-outline',
  parcelSelected: 'nearby-parcels-selected',
  utilityAreaFill: 'nearby-utilities-area-fill', // lowest utility layer: others go below it
  utilityAreaOutline: 'nearby-utilities-area-outline',
  utilityRunsAlong: 'nearby-utilities-runs-along', // yellow halo under lines that run along the street
  utilityCrossing: 'nearby-utilities-crossing', // red halo under utilities that cross the street
  utilitySolidLines: 'nearby-utilities-solid-lines',
  utilityDashedLines: 'nearby-utilities-dashed-lines',
  utilityPoints: 'nearby-utilities-points',
  utilitySelected: 'nearby-utilities-selected',
} as const;

/** Layers a click can pick a utility from, in priority order (see MapClicks). */
export const UTILITY_CLICK_LAYERS = [
  LAYER_IDS.utilityPoints,
  LAYER_IDS.utilitySolidLines,
  LAYER_IDS.utilityDashedLines,
  LAYER_IDS.utilityAreaFill,
];

/** How each kind of utility is drawn and named. Dashed means buried or hidden from view:
 *  cables and pipelines. Colors avoid the street's blue and the parcels' oranges. */
export const UTILITY_STYLE: Record<UtilityKind, { label: string; color: string; dashed: boolean }> = {
  power_line: { label: 'Power line (overhead)', color: '#7c3aed', dashed: false }, // violet-600
  minor_power_line: { label: 'Minor power line', color: '#a78bfa', dashed: false }, // violet-400
  power_cable: { label: 'Power cable', color: '#db2777', dashed: true }, // pink-600
  pipeline: { label: 'Pipeline', color: '#0d9488', dashed: true }, // teal-600
  substation: { label: 'Substation', color: '#7c3aed', dashed: false },
};

/** Halos under the utilities that conflict with the street, and how each relation reads. */
export const UTILITY_RELATION_STYLE: Record<UtilityRelation, { label: string; haloColor: string | null }> = {
  runs_along: { label: 'Runs along the street', haloColor: '#eab308' }, // yellow-500
  crosses: { label: 'Crosses the street', haloColor: '#dc2626' }, // red-600
  nearby: { label: 'Near the street', haloColor: null },
};

/** Credit for the street and parcel layers' data (City of Boston open data, PDDL), shown in the
 *  map's attribution control. The street and parcel sources share one string, so it shows once. */
export const BOSTON_DATA_ATTRIBUTION =
  'Streets and parcels: <a href="https://data.boston.gov" target="_blank" rel="noopener">City of Boston</a>';

/** Credit for the utilities layer's data, shown in the map's attribution control. */
export const OSM_UTILITIES_ATTRIBUTION =
  'Utilities © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> (ODbL)';

/** Parcel fill ramp: nearest to the street -> farthest (Tailwind orange-600 -> amber-200). */
export const PARCEL_NEAR_COLOR = '#ea580c';
export const PARCEL_FAR_COLOR = '#fde68a';

/** The far end of the color ramp: the farthest parcel in the response, so the ramp always
 *  matches the parcels on screen (even while a new distance is loading). At least 1 m,
 *  because a Mapbox interpolate expression needs ascending stops (0 m, then more). */
export function parcelRampMaxM(data: NearbyParcelsGeoJson): number {
  return data.features.reduce((max, f) => Math.max(max, f.properties.distanceM), 1);
}
