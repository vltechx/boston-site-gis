// Response shapes of the Bun API (server/src/app.ts). Kept in sync by hand: the server and
// web packages don't share code.
import type { BBox, Feature, FeatureCollection, Geometry, MultiLineString, MultiPolygon } from 'geojson';

/** One street from GET /api/streets. Several streets can share a name ("Washington St"
 *  exists five times); streetId identifies one, neighborhoods tell them apart. */
export type StreetSummary = {
  streetId: number;
  name: string;
  neighborhoods: string[];
  segmentCount: number;
  lengthM: number;
};

/** Properties of each segment in GET /api/streets/{streetId}. */
export type StreetSegmentProperties = {
  segmentId: number;
  streetId: number;
  name: string | null;
  neighborhood: string | null;
};

/** GET /api/streets/{streetId}: the street's segments, with the bbox of all of them and the same
 *  summary the search gives (a page opened from a link knows only the streetId). */
export type StreetGeoJson = FeatureCollection<MultiLineString, StreetSegmentProperties> & {
  bbox: BBox;
  street: StreetSummary;
};

/** Properties of each parcel in GET /api/streets/{streetId}/parcels. loc_id is nullable in
 *  the schema (migrations/001), though the seeded data has none missing. */
export type NearbyParcelProperties = {
  parcelId: string; // 10 digits; a string because leading zeros matter ("0504175000")
  locId: string | null;
  distanceM: number; // shortest distance to any segment of the street, 0.1 m precision
};

/** GET /api/streets/{streetId}/parcels?distance=: parcels within the distance, nearest first. */
export type NearbyParcelsGeoJson = FeatureCollection<MultiPolygon, NearbyParcelProperties>;

/** GET /api/parcels/{parcelId}: one parcel with the fields the nearby list leaves out. */
export type ParcelDetail = Feature<
  MultiPolygon,
  { parcelId: string; locId: string | null; polyType: string | null; areaM2: number }
>;

/** Kinds of OpenStreetMap utility the API returns. power_line is overhead by OSM's definition;
 *  buried or submarine power is mapped as power_cable. */
export type UtilityKind = 'power_line' | 'minor_power_line' | 'power_cable' | 'pipeline' | 'substation';

/** How a utility relates to the street (see utilitiesNearStreet in server/src/app.ts):
 *  - runs_along: a continuous stretch of more than 30 m lies within 5 m of the centerline;
 *  - crosses: otherwise touches or crosses the centerline;
 *  - nearby: neither. */
export type UtilityRelation = 'runs_along' | 'crosses' | 'nearby';

/** Properties of each utility in GET /api/streets/{streetId}/utilities?distance=. Tag-based
 *  fields are null when OpenStreetMap doesn't say; nothing is filled in by guesswork. */
export type UtilityProperties = {
  osmId: string; // "way/123": also the path on openstreetmap.org
  kind: UtilityKind;
  name: string | null;
  operator: string | null;
  substance: string | null;
  location: string | null;
  voltage: string | null; // volts as tagged; may list several ("345000;115000")
  tags: Record<string, string>;
  distanceM: number; // to the street's centerline, 0.1 m precision
  relation: UtilityRelation;
  alongStreetM: number; // longest continuous stretch within 5 m of the centerline (0 for areas)
};

/** GET /api/streets/{streetId}/utilities?distance=: utilities near the street, nearest first. */
export type NearbyUtilitiesGeoJson = FeatureCollection<Geometry, UtilityProperties>;
