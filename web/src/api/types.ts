// Response shapes of the Bun API (server/src/app.ts). Kept in sync by hand: the server and
// web packages don't share code.
import type { BBox, Feature, FeatureCollection, MultiLineString, MultiPolygon } from 'geojson';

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

/** GET /api/streets/{streetId}: the street's segments, with the bbox of all of them. */
export type StreetGeoJson = FeatureCollection<MultiLineString, StreetSegmentProperties> & { bbox: BBox };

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
