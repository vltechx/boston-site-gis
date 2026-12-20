// A small client for the Boston Site GIS REST API (server/). The MCP server answers every
// question through this API, so it needs no database access of its own.
//
// The response types mirror server/src/app.ts by hand: the packages share no code.

/** Where the API listens; override with BOSTON_SITE_GIS_API_URL. */
export const DEFAULT_API_URL = 'http://127.0.0.1:4001';

export type StreetSummary = {
  streetId: number;
  name: string;
  neighborhoods: string[];
  segmentCount: number;
  lengthM: number;
};

/** A Position is [longitude, latitude]; a MultiPolygon is polygons of rings of positions. */
type Position = [number, number];
type MultiPolygon = { type: 'MultiPolygon'; coordinates: Position[][][] };

export type NearbyParcel = {
  type: 'Feature';
  geometry: MultiPolygon;
  properties: { parcelId: string; locId: string | null; distanceM: number };
};

export type ParcelDetail = {
  type: 'Feature';
  geometry: MultiPolygon;
  properties: { parcelId: string; locId: string | null; polyType: string | null; areaM2: number };
};

export const UTILITY_KINDS = ['power_line', 'minor_power_line', 'power_cable', 'pipeline', 'substation'] as const;
export const UTILITY_RELATIONS = ['runs_along', 'crosses', 'nearby'] as const;

/** One OpenStreetMap utility near a street (geometry left out: the tools don't return it). */
export type NearbyUtility = {
  type: 'Feature';
  properties: {
    osmId: string; // "way/123", also the path on openstreetmap.org
    kind: (typeof UTILITY_KINDS)[number];
    name: string | null;
    operator: string | null;
    substance: string | null;
    location: string | null;
    voltage: string | null;
    tags: Record<string, string>;
    distanceM: number;
    relation: (typeof UTILITY_RELATIONS)[number];
    alongStreetM: number;
  };
};

/** What the MCP tools need from the API. An interface, so tests can pass a fake. */
export type GisApi = {
  searchStreets(query: string, limit: number): Promise<StreetSummary[]>;
  parcelsNearStreet(streetId: number, distanceM: number): Promise<NearbyParcel[]>;
  parcel(parcelId: string): Promise<ParcelDetail>;
  utilitiesNearStreet(streetId: number, distanceM: number): Promise<NearbyUtility[]>;
};

/** An API failure, with a message written for the assistant (and so for the user). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function createApi(baseUrl: string = DEFAULT_API_URL): GisApi {
  const base = baseUrl.replace(/\/+$/, '');

  async function get<T>(path: string): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' } });
    } catch {
      throw new ApiError(
        `Could not reach the Boston Site GIS API at ${base}. ` +
          'Start it with `bun run db:up && bun run dev` in server/.',
      );
    }
    if (!res.ok) {
      // The API answers errors with {"error": "..."}: 400 bad input, 404 unknown id.
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ApiError(body?.error ?? `The API returned HTTP ${res.status}`, res.status);
    }
    return (await res.json()) as T;
  }

  return {
    searchStreets: (query, limit) =>
      get<StreetSummary[]>(`/api/streets?${new URLSearchParams({ q: query, limit: String(limit) })}`),
    parcelsNearStreet: async (streetId, distanceM) => {
      const params = new URLSearchParams({ distance: String(distanceM) });
      const body = await get<{ features: NearbyParcel[] }>(`/api/streets/${streetId}/parcels?${params}`);
      return body.features;
    },
    parcel: (parcelId) => get<ParcelDetail>(`/api/parcels/${encodeURIComponent(parcelId)}`),
    utilitiesNearStreet: async (streetId, distanceM) => {
      const params = new URLSearchParams({ distance: String(distanceM) });
      const body = await get<{ features: NearbyUtility[] }>(`/api/streets/${streetId}/utilities?${params}`);
      return body.features;
    },
  };
}
