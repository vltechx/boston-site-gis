// REST API: street search, street geometry, and parcels and utilities within a distance of a street.
//
// Every query goes through the sql`...` tagged template, so request values are sent as
// bound parameters and never spliced into SQL text. GeoJSON is built in Postgres
// (ST_AsGeoJSON + json_build_object) and returned as-is, so large feature collections are
// never parsed and re-serialized in JavaScript.
import { sql } from './db.ts';
import { type DailyCaps, NO_DAILY_CAPS } from './dailyCaps.ts';
import { clientIp, createGuard, type Guard } from './guard.ts';

/** Largest search radius, in meters. Around the longest street (Commonwealth Ave, 24 km),
 *  200 m already returns about 2,900 parcels. */
export const MAX_DISTANCE_M = 200;
export const DEFAULT_DISTANCE_M = 50;
/** Utilities near a street: a conflict check looks close in, so the radius is smaller. */
export const MAX_UTILITY_DISTANCE_M = 100;
export const DEFAULT_UTILITY_DISTANCE_M = 10;
/** A utility "runs along" the street when a continuous stretch of it longer than
 *  RUNS_ALONG_MIN_M meters lies within RUNS_ALONG_BAND_M meters of the street's centerline: a
 *  cable under the roadway, say. Continuous, so a line that crosses the street twice (two short
 *  stretches) still counts as crossing it. */
export const RUNS_ALONG_BAND_M = 5;
export const RUNS_ALONG_MIN_M = 30;
/** Massachusetts State Plane (NAD83, Mainland zone), in meters: lengths and buffers in Boston
 *  are accurate to well under a centimeter per kilometer there. */
const MA_STATE_PLANE_M = 26986;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 50;
/** Decimal places in GeoJSON coordinates: 6 is about 0.1 m in Boston. */
const COORD_DECIMALS = 6;
/** Responses smaller than this are sent uncompressed. */
const GZIP_MIN_BYTES = 1024;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---------- request parsing ----------

function parseInteger(raw: string | null, name: string, min: number, max: number): number {
  if (raw === null || !/^\d+$/.test(raw)) {
    throw new HttpError(400, `${name} must be a whole number`);
  }
  const value = Number(raw);
  if (value < min || value > max) {
    throw new HttpError(400, `${name} must be between ${min} and ${max}`);
  }
  return value;
}

function parseDistance(raw: string | null, defaultM = DEFAULT_DISTANCE_M, maxM = MAX_DISTANCE_M): number {
  if (raw === null) return defaultM;
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(value) || value <= 0 || value > maxM) {
    throw new HttpError(400, `distance must be a number of meters greater than 0 and at most ${maxM}`);
  }
  return value;
}

/** Escapes LIKE wildcards so user input matches literally ('%' or '_' in a search is not a pattern). */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, '\\$&');
}

// ---------- responses ----------

function respond(req: Request, body: string, status: number, contentType: string): Response {
  const headers: Record<string, string> = { 'Content-Type': contentType, Vary: 'Accept-Encoding' };
  const acceptsGzip = /\bgzip\b/.test(req.headers.get('Accept-Encoding') ?? '');
  if (acceptsGzip && body.length >= GZIP_MIN_BYTES) {
    headers['Content-Encoding'] = 'gzip';
    return new Response(Bun.gzipSync(body), { status, headers });
  }
  return new Response(body, { status, headers });
}

const json = (req: Request, data: unknown, status = 200) =>
  respond(req, JSON.stringify(data), status, 'application/json');

const geojson = (req: Request, body: string) => respond(req, body, 200, 'application/geo+json');

/** Runs a handler, turning HttpError into its status and anything else into a logged 500. */
async function handle(req: Request, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError) return json(req, { error: err.message }, err.status);
    console.error(`${req.method} ${new URL(req.url).pathname} failed:`, err);
    return json(req, { error: 'Internal server error' }, 500);
  }
}

// ---------- queries ----------

async function health(): Promise<{ status: 'ok'; postgis: string }> {
  const [row] = await sql`SELECT postgis_lib_version() AS postgis`;
  return { status: 'ok', postgis: row.postgis };
}

export type StreetSummary = {
  streetId: number;
  name: string;
  neighborhoods: string[];
  segmentCount: number;
  lengthM: number;
};

/** Streets whose name starts with q (case-insensitive), one row per street_id: several
 *  streets can share a name, and neighborhoods tell them apart. */
async function searchStreets(q: string, limit: number): Promise<StreetSummary[]> {
  const pattern = `${escapeLike(q)}%`;
  // lower(full_name) LIKE lower($1) can use street_segments_name_prefix_idx (text_pattern_ops).
  return sql`
    SELECT street_id                                  AS "streetId",
           min(full_name)                             AS name,
           coalesce(array_agg(DISTINCT neighborhood ORDER BY neighborhood)
                      FILTER (WHERE neighborhood IS NOT NULL), '{}') AS neighborhoods,
           count(*)::int                              AS "segmentCount",
           round(sum(ST_Length(geom::geography)))::int AS "lengthM"
    FROM street_segments
    WHERE lower(full_name) LIKE lower(${pattern}) AND street_id IS NOT NULL
    GROUP BY street_id
    ORDER BY name, street_id
    LIMIT ${limit}
  `;
}

/** The street's segments as a FeatureCollection with a bbox, or null if there is no such street.
 *  `street` (a GeoJSON foreign member) is the same summary street search gives, so a page opened
 *  from a link with only a streetId can show the street's name, neighborhoods and length. */
async function streetSegments(streetId: number): Promise<string | null> {
  const [row] = await sql`
    SELECT count(*)::int AS n,
           json_build_object(
             'type', 'FeatureCollection',
             'street', json_build_object(
               'streetId', ${streetId}::int,
               'name', min(full_name),
               'neighborhoods', coalesce(array_agg(DISTINCT neighborhood ORDER BY neighborhood)
                                           FILTER (WHERE neighborhood IS NOT NULL), '{}'),
               'segmentCount', count(*)::int,
               'lengthM', round(sum(ST_Length(geom::geography)))::int),
             'bbox', json_build_array(round(ST_XMin(ST_Extent(geom))::numeric, ${COORD_DECIMALS}),
                                      round(ST_YMin(ST_Extent(geom))::numeric, ${COORD_DECIMALS}),
                                      round(ST_XMax(ST_Extent(geom))::numeric, ${COORD_DECIMALS}),
                                      round(ST_YMax(ST_Extent(geom))::numeric, ${COORD_DECIMALS})),
             'features', coalesce(json_agg(json_build_object(
               'type', 'Feature',
               'id', segment_id,
               'geometry', ST_AsGeoJSON(geom, ${COORD_DECIMALS})::json,
               'properties', json_build_object(
                 'segmentId', segment_id, 'streetId', street_id,
                 'name', full_name, 'neighborhood', neighborhood)
             ) ORDER BY segment_id), '[]'::json)
           )::text AS body
    FROM street_segments
    WHERE street_id = ${streetId}::int
  `;
  return row.n === 0 ? null : row.body;
}

/** Parcels within distanceM meters of any segment of the street, nearest first, each with
 *  its distance to the street in meters. Null if there is no such street. */
async function parcelsNearStreet(streetId: number, distanceM: number): Promise<string | null> {
  // Probes parcels_geog_gist once per segment: each segment's box is small and fits the
  // street, unlike one box around the whole street (see "Query tuning" in the README).
  // GROUP BY keeps a parcel near several segments once, with its smallest distance.
  const [row] = await sql`
    WITH segs AS (
      SELECT geom FROM street_segments WHERE street_id = ${streetId}::int
    ), near AS (
      SELECT p.parcel_id, min(ST_Distance(p.geom::geography, s.geom::geography)) AS d
      FROM segs s
      JOIN parcels p ON ST_DWithin(p.geom::geography, s.geom::geography, ${distanceM}::float8)
      GROUP BY p.parcel_id
    )
    SELECT (SELECT count(*) FROM segs)::int AS "segmentCount",
           json_build_object(
             'type', 'FeatureCollection',
             'features', coalesce(json_agg(json_build_object(
               'type', 'Feature',
               'id', p.parcel_id,
               'geometry', ST_AsGeoJSON(p.geom, ${COORD_DECIMALS})::json,
               'properties', json_build_object(
                 'parcelId', p.parcel_id, 'locId', p.loc_id,
                 'distanceM', round(near.d::numeric, 1))
             ) ORDER BY near.d, p.parcel_id), '[]'::json)
           )::text AS body
    FROM near JOIN parcels p USING (parcel_id)
  `;
  return row.segmentCount === 0 ? null : row.body;
}

/**
 * OpenStreetMap utilities within distanceM meters of any segment of the street, nearest first,
 * as a FeatureCollection. Each has its distance to the street and its relation to it:
 *
 * - runs_along: a continuous stretch longer than RUNS_ALONG_MIN_M meters lies within
 *   RUNS_ALONG_BAND_M meters of the centerline, like a cable under the roadway;
 * - crosses: otherwise touches or crosses the centerline;
 * - nearby: neither.
 *
 * alongStreetM is the length of that longest stretch, so the reason for runs_along is visible.
 * A crossing at a shallow angle also spends a while in the band (10 m / sin(angle): about 37 m
 * at 16 degrees), so a very shallow crossing can count as running along; for a conflict check
 * that is fair, since that much of it lies under the roadway. Only lines get a length:
 * substation areas can cross or be nearby. Null if there is no such street.
 */
async function utilitiesNearStreet(streetId: number, distanceM: number): Promise<string | null> {
  const [row] = await sql`
    WITH segs AS (
      SELECT geom FROM street_segments WHERE street_id = ${streetId}::int
    ), near AS (
      -- Which utilities are near, as for parcels: one probe of utilities_geog_gist per segment,
      -- then one row per utility with its smallest distance and whether any segment touches it.
      SELECT u.osm_id,
             min(ST_Distance(u.geom::geography, s.geom::geography)) AS d,
             bool_or(ST_Intersects(u.geom, s.geom))                  AS touches
      FROM segs s
      JOIN utilities u ON ST_DWithin(u.geom::geography, s.geom::geography, ${distanceM}::float8)
      GROUP BY u.osm_id
    ), band AS (
      -- The whole street as one shape, in meters, widened into a band around its centerline.
      -- One band for the street (not one per segment), so a cable isn't counted twice where
      -- two segments meet.
      SELECT ST_Buffer(ST_Union(ST_Transform(geom, ${MA_STATE_PLANE_M}::int)), ${RUNS_ALONG_BAND_M}::float8) AS geom
      FROM segs
    ), measured AS (
      -- The longest continuous stretch of each nearby line inside the band. ST_Intersection
      -- cuts the line where it enters and leaves the band; ST_LineMerge rejoins pieces split at
      -- the line's own vertices; ST_Dump lists the stretches; the longest one counts. Only the
      -- few utilities found above are measured, and only lines: areas get 0.
      SELECT u.osm_id, u.kind, u.name, u.operator, u.substance, u.location, u.voltage, u.tags,
             u.geom, near.d, near.touches,
             CASE WHEN ST_Dimension(u.geom) = 1 THEN (
               SELECT coalesce(max(ST_Length(stretch.geom)), 0)
               FROM ST_Dump(ST_LineMerge(ST_CollectionExtract(
                      ST_Intersection(ST_Transform(u.geom, ${MA_STATE_PLANE_M}::int), band.geom), 2))) AS stretch
             ) ELSE 0 END AS along_m
      FROM near JOIN utilities u USING (osm_id) CROSS JOIN band
    )
    SELECT (SELECT count(*) FROM segs)::int AS "segmentCount",
           json_build_object(
             'type', 'FeatureCollection',
             'features', coalesce(json_agg(json_build_object(
               'type', 'Feature',
               'id', osm_id,
               'geometry', ST_AsGeoJSON(geom, ${COORD_DECIMALS})::json,
               'properties', json_build_object(
                 'osmId', osm_id, 'kind', kind, 'name', name, 'operator', operator,
                 'substance', substance, 'location', location, 'voltage', voltage,
                 'tags', tags,
                 'distanceM', round(d::numeric, 1),
                 'relation', CASE WHEN along_m > ${RUNS_ALONG_MIN_M}::float8 THEN 'runs_along'
                                  WHEN touches THEN 'crosses'
                                  ELSE 'nearby' END,
                 'alongStreetM', round(along_m::numeric))
             ) ORDER BY d, osm_id), '[]'::json)
           )::text AS body
    FROM measured
  `;
  return row.segmentCount === 0 ? null : row.body;
}

/** One parcel as a Feature, or null if it doesn't exist. */
async function parcel(parcelId: string): Promise<string | null> {
  const [row] = await sql`
    SELECT json_build_object(
             'type', 'Feature',
             'id', parcel_id,
             'geometry', ST_AsGeoJSON(geom, ${COORD_DECIMALS})::json,
             'properties', json_build_object(
               'parcelId', parcel_id, 'locId', loc_id, 'polyType', poly_type,
               'areaM2', round(ST_Area(geom::geography)::numeric))
           )::text AS body
    FROM parcels
    WHERE parcel_id = ${parcelId}
  `;
  return row?.body ?? null;
}

// ---------- server ----------

export type ServerOptions = {
  port: number;
  hostname?: string;
  /** Off switch, CORS, rate limit and cache headers; from environment variables by default
   *  (all off unless set, see guard.ts). */
  guard?: Guard;
  /** Daily caps per client and in total (dailyCaps.ts); none unless given. */
  caps?: DailyCaps;
  /** Answers MCP requests at /mcp when set (server.ts mounts the MCP server when MCP_HTTP=1). */
  mcp?: (req: Request) => Promise<Response>;
};

/** What the route handlers use of Bun's server: the client's socket address. */
type PeerInfo = { requestIP(req: Request): { address: string } | null };

export function createServer({ port, hostname = '127.0.0.1', guard = createGuard(), caps = NO_DAILY_CAPS, mcp }: ServerOptions) {
  /** Runs the guard and the daily caps before a route (either may answer instead) and adds the
   *  guard's headers (CORS, cache) after. */
  const guarded =
    <R extends Request>(fn: (req: R) => Promise<Response> | Response) =>
    async (req: R, peer: PeerInfo): Promise<Response> => {
      const socketIp = peer.requestIP(req)?.address;
      const blocked = guard.block(req, socketIp);
      if (blocked) return blocked;
      const capped = await caps.check(req, clientIp(req, socketIp));
      return guard.finish(req, capped ?? (await fn(req)));
    };


  return Bun.serve({
    port,
    hostname,
    routes: {
      '/api/health': {
        GET: guarded((req) => handle(req, async () => json(req, await health()))),
      },

      '/api/streets': {
        GET: guarded((req) =>
          handle(req, async () => {
            const params = new URL(req.url).searchParams;
            const q = (params.get('q') ?? '').trim();
            if (q.length < 2 || q.length > 100) {
              throw new HttpError(400, 'q must be 2 to 100 characters');
            }
            const limitRaw = params.get('limit');
            const limit = limitRaw === null ? DEFAULT_SEARCH_LIMIT : parseInteger(limitRaw, 'limit', 1, MAX_SEARCH_LIMIT);
            return json(req, await searchStreets(q, limit));
          }),
        ),
      },

      '/api/streets/:streetId': {
        GET: guarded((req) =>
          handle(req, async () => {
            const streetId = parseInteger(req.params.streetId, 'streetId', 1, 2_147_483_647);
            const body = await streetSegments(streetId);
            if (body === null) throw new HttpError(404, `No street with streetId ${streetId}`);
            return geojson(req, body);
          }),
        ),
      },

      '/api/streets/:streetId/parcels': {
        GET: guarded((req) =>
          handle(req, async () => {
            const streetId = parseInteger(req.params.streetId, 'streetId', 1, 2_147_483_647);
            const distanceM = parseDistance(new URL(req.url).searchParams.get('distance'));
            const body = await parcelsNearStreet(streetId, distanceM);
            if (body === null) throw new HttpError(404, `No street with streetId ${streetId}`);
            return geojson(req, body);
          }),
        ),
      },

      '/api/streets/:streetId/utilities': {
        GET: guarded((req) =>
          handle(req, async () => {
            const streetId = parseInteger(req.params.streetId, 'streetId', 1, 2_147_483_647);
            const distanceM = parseDistance(
              new URL(req.url).searchParams.get('distance'),
              DEFAULT_UTILITY_DISTANCE_M,
              MAX_UTILITY_DISTANCE_M,
            );
            const body = await utilitiesNearStreet(streetId, distanceM);
            if (body === null) throw new HttpError(404, `No street with streetId ${streetId}`);
            return geojson(req, body);
          }),
        ),
      },

      '/api/parcels/:parcelId': {
        GET: guarded((req) =>
          handle(req, async () => {
            const { parcelId } = req.params;
            if (!/^\d{10}$/.test(parcelId)) throw new HttpError(400, 'parcelId must be 10 digits');
            const body = await parcel(parcelId);
            if (body === null) throw new HttpError(404, `No parcel with parcelId ${parcelId}`);
            return geojson(req, body);
          }),
        ),
      },

      // The MCP server, when mounted; otherwise a 404 like any unknown path.
      '/mcp': guarded((req) =>
        mcp ? handle(req, () => mcp(req)) : json(req, { error: 'Not found' }, 404),
      ),
    },

    // Anything the routes above don't match: unknown paths, non-GET methods and CORS preflights
    // (the guard answers OPTIONS before the 404).
    fetch: guarded((req) => json(req, { error: 'Not found' }, 404)),
  });
}
