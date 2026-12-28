// The MCP server: six read-only tools over the REST API, so an AI assistant (Claude Code,
// Claude Desktop, any MCP client) can answer questions such as "which parcels are within
// 100 m of Boylston St?" or "which mapped utilities run under Beacon St?" in plain English.
//
// A typical question takes two or three calls: search_streets turns a name into a streetId,
// parcels_near_street counts and lists the parcels near it, get_parcel gives one parcel's
// details, and utilities_near_street checks the OpenStreetMap utilities along the street. Replies leave out geometry, which would cost the assistant a lot of context and
// tell it little; get_parcel gives a parcel's center and a map link instead.
//
// Two tools show a street instead of describing it: map_link returns a link to the live site
// zoomed to the street, and map_snapshot returns a PNG of it (Mapbox Static Images API).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ApiError, type GisApi, type ParcelDetail, type StreetSummary, UTILITY_KINDS, UTILITY_RELATIONS } from './api.ts';
import { ATTRIBUTION, COLORS, legendItems, renderSnapshot, SnapshotError, staticMapRequest } from './snapshot.ts';

export const MAX_DISTANCE_M = 200; // the API's cap: wider rings return too many parcels
const DISTANCE_THRESHOLDS_M = [5, 10, 25, 50, 100, 150, 200];
export const MAX_UTILITY_DISTANCE_M = 100; // the API's cap for the utilities check

/** Sent with every utilities answer, so "nothing mapped" is never read as "nothing there". */
export const UTILITY_COVERAGE_NOTE =
  'Only what OpenStreetMap maps. Boston\'s electrical transmission network (power lines, underground ' +
  'cables, substations) is mapped well; gas, water and sewer distribution networks are almost absent. ' +
  'No mapped utility near a street does not mean there is none.';
export const OSM_ATTRIBUTION = 'Utility data © OpenStreetMap contributors, available under the ODbL';

/** The live site map_link points to; override with BOSTON_SITE_GIS_SITE_URL. */
export const DEFAULT_SITE_URL = 'https://bostongis.vipin.lambat.org';
/** The site's parcel-distance slider: a link's radius is rounded to it. */
export const LINK_RADIUS = { min: 10, max: 200, step: 10 } as const;
export const DEFAULT_SNAPSHOT_RADIUS_M = 25;

/** Settings beyond the API. `fetch` is only for tests, which pass a fake Mapbox. */
export type McpOptions = {
  siteUrl?: string;
  /** A Mapbox access token for the Static Images API. Without one, map_snapshot says it isn't set up. */
  mapboxToken?: string;
  fetch?: typeof fetch;
};

/** Options from BOSTON_SITE_GIS_SITE_URL and MAPBOX_STATIC_TOKEN. */
export function mcpOptionsFromEnv(env: Record<string, string | undefined> = process.env): McpOptions {
  return {
    siteUrl: env.BOSTON_SITE_GIS_SITE_URL?.trim() || undefined,
    mapboxToken: env.MAPBOX_STATIC_TOKEN?.trim() || undefined,
  };
}

/** A link that opens the site zoomed to the street, with the parcel slider at the radius (rounded to its steps). */
export function mapLink(siteUrl: string, streetId: number, radiusM?: number): { url: string; radiusM: number | null } {
  const url = new URL(siteUrl);
  url.searchParams.set('street', String(streetId));
  let radius: number | null = null;
  if (radiusM !== undefined) {
    const stepped = Math.round(radiusM / LINK_RADIUS.step) * LINK_RADIUS.step;
    radius = Math.min(LINK_RADIUS.max, Math.max(LINK_RADIUS.min, stepped));
    url.searchParams.set('radius', String(radius));
  }
  return { url: url.href, radiusM: radius };
}

const INSTRUCTIONS = `Boston streets and land parcels, from the City of Boston's open data (data.boston.gov).
This is a learning prototype: the data is incomplete and must not be used to plan digging, so point anyone planning excavation to Dig Safe (811).
Typical flow: search_streets to turn a street name into a streetId, then parcels_near_street, then get_parcel for one parcel's details.
Several streets share a name in different neighborhoods (there are five Washington Sts): when a name matches more than one street, pick by neighborhood or ask the user which one.
Distances are in meters, measured from the street's centerline, so on a wide avenue even the lots facing it are 10-15 m away.
Streets and parcels are the City of Boston's data: credit the City of Boston when you report them.
Utilities come from OpenStreetMap, which maps power lines, cables and substations well but buried pipes (gas, water, sewer) hardly at all: say so when an answer depends on it, and credit OpenStreetMap contributors when you report utility data.
To show a street rather than describe it: map_snapshot returns a picture of the street with its parcels and utilities, and map_link a link to the live map, zoomed to the street, for the user to explore.`;

const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;

export function createServer(api: GisApi, options: McpOptions = {}): McpServer {
  const server = new McpServer({ name: 'boston-site-gis', title: 'Boston Site GIS', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  const siteUrl = options.siteUrl ?? DEFAULT_SITE_URL;

  server.registerTool(
    'search_streets',
    {
      title: 'Search Boston streets',
      description:
        'Find Boston streets whose name starts with the given text (case-insensitive). Returns each ' +
        "street's streetId, name, neighborhoods, length in meters and number of segments. The same " +
        'name can be several separate streets in different neighborhoods; they have different streetIds. ' +
        'Write the name the way it appears on a map, with the type abbreviated ("Boylston St", "Commonwealth Ave").',
      inputSchema: {
        name: z.string().trim().min(2).max(100).describe('Start of the street name, e.g. "boylston" or "Commonwealth Ave"'),
        limit: z.number().int().min(1).max(50).default(10).describe('Most streets to return'),
      },
      outputSchema: {
        streets: z.array(
          z.object({
            streetId: z.number().int(),
            name: z.string(),
            neighborhoods: z.array(z.string()),
            lengthM: z.number(),
            segmentCount: z.number().int(),
          }),
        ),
      },
      annotations: { ...READ_ONLY, title: 'Search Boston streets' },
    },
    async ({ name, limit }) =>
      run(async () => {
        const streets = await api.searchStreets(name, limit);
        return {
          streets: streets.map(({ streetId, name, neighborhoods, lengthM, segmentCount }) => ({
            streetId,
            name,
            neighborhoods,
            lengthM,
            segmentCount,
          })),
        };
      }),
  );

  server.registerTool(
    'parcels_near_street',
    {
      title: 'Parcels near a street',
      description:
        `Count and list the land parcels within a distance (1-${MAX_DISTANCE_M} m) of a street, given its ` +
        'streetId from search_streets. Distance is measured from the street centerline to the nearest point ' +
        'of each parcel, along whichever segment of the street is closest. Returns the total, cumulative ' +
        'counts at standard distances (so one call answers "how many within 25 m" too), and the nearest ' +
        'parcels first, up to listLimit.',
      inputSchema: {
        streetId: z.number().int().positive().describe('From search_streets'),
        distanceM: z.number().gt(0).max(MAX_DISTANCE_M).describe('Search distance in meters'),
        listLimit: z.number().int().min(0).max(100).default(20).describe('Most parcels to list, nearest first'),
      },
      outputSchema: {
        streetId: z.number().int(),
        distanceM: z.number(),
        parcelCount: z.number().int(),
        touchingStreet: z.number().int().describe('Parcels at 0 m: the street line crosses or touches them'),
        countWithin: z.array(z.object({ distanceM: z.number(), parcels: z.number().int() })),
        nearest: z.array(z.object({ parcelId: z.string(), locId: z.string().nullable(), distanceM: z.number() })),
        listTruncated: z.boolean(),
      },
      annotations: { ...READ_ONLY, title: 'Parcels near a street' },
    },
    async ({ streetId, distanceM, listLimit }) =>
      run(async () => {
        const parcels = await api.parcelsNearStreet(streetId, distanceM);
        const distances = parcels.map((p) => p.properties.distanceM);
        const thresholds = [...DISTANCE_THRESHOLDS_M.filter((t) => t < distanceM), distanceM];
        return {
          streetId,
          distanceM,
          parcelCount: parcels.length,
          touchingStreet: distances.filter((d) => d === 0).length,
          countWithin: thresholds.map((t) => ({ distanceM: t, parcels: distances.filter((d) => d <= t).length })),
          // The API sorts nearest first.
          nearest: parcels.slice(0, listLimit).map(({ properties: { parcelId, locId, distanceM } }) => ({
            parcelId,
            locId,
            distanceM,
          })),
          listTruncated: parcels.length > listLimit,
        };
      }),
  );

  server.registerTool(
    'get_parcel',
    {
      title: 'Parcel details',
      description:
        "One parcel's details by its 10-digit parcel ID (PID): MassGIS LOC ID, polygon type " +
        '(FEE is an ordinary ownership parcel), area in square meters, center point and an ' +
        'OpenStreetMap link to see it on a map.',
      inputSchema: {
        parcelId: z.string().regex(/^\d{10}$/, 'a parcel ID is 10 digits').describe('e.g. "0401096000"'),
      },
      outputSchema: {
        parcelId: z.string(),
        locId: z.string().nullable(),
        polyType: z.string().nullable(),
        areaM2: z.number(),
        center: z.object({ lng: z.number(), lat: z.number() }),
        mapUrl: z.string(),
      },
      annotations: { ...READ_ONLY, title: 'Parcel details' },
    },
    async ({ parcelId }) =>
      run(async () => {
        const parcel = await api.parcel(parcelId);
        const center = bboxCenter(parcel.geometry);
        return {
          ...parcel.properties,
          center,
          mapUrl: `https://www.openstreetmap.org/?mlat=${center.lat}&mlon=${center.lng}#map=19/${center.lat}/${center.lng}`,
        };
      }),
  );

  const utilitySchema = z.object({
    osmId: z.string().describe('e.g. "way/671168972"; see osmUrl'),
    osmUrl: z.string(),
    kind: z.enum(UTILITY_KINDS),
    name: z.string().nullable(),
    operator: z.string().nullable(),
    voltage: z.string().nullable().describe('Volts as tagged in OSM; several circuits are separated by ";"'),
    voltageKv: z
      .array(z.number())
      .nullable()
      .describe('The same voltage in kilovolts, one number per circuit, e.g. [345, 115]; null when not tagged'),
    location: z.string().nullable().describe('underground, underwater, overhead, ... when tagged'),
    substance: z.string().nullable().describe('Pipelines: gas, water, sewage, ... when tagged'),
    relation: z.enum(UTILITY_RELATIONS),
    alongStreetM: z.number().describe('Longest continuous stretch within 5 m of the centerline'),
    distanceM: z.number(),
  });

  server.registerTool(
    'utilities_near_street',
    {
      title: 'Utilities near a street',
      description:
        `Check which OpenStreetMap utilities lie within a distance (1-${MAX_UTILITY_DISTANCE_M} m) of a street, ` +
        'given its streetId from search_streets: power lines (overhead by OSM definition), minor power lines, ' +
        'power cables (underground or underwater), pipelines and substations. Each has a relation to the street: ' +
        '"runs_along" (a continuous stretch of more than 30 m lies within 5 m of the centerline, like a cable ' +
        'under the roadway), "crosses" (otherwise touches or crosses the centerline) or "nearby". Returns counts ' +
        'by relation and by kind, the nearest utilities first up to listLimit, a coverage note and the ' +
        'attribution. Coverage is uneven: buried pipes are mostly unmapped, so report an empty or pipeline-free ' +
        'result as "none mapped", never as "none there".',
      inputSchema: {
        streetId: z.number().int().positive().describe('From search_streets'),
        distanceM: z.number().gt(0).max(MAX_UTILITY_DISTANCE_M).default(10).describe('Search distance in meters'),
        listLimit: z.number().int().min(0).max(100).default(20).describe('Most utilities to list, nearest first'),
      },
      outputSchema: {
        streetId: z.number().int(),
        distanceM: z.number(),
        utilityCount: z.number().int(),
        byRelation: z.object(Object.fromEntries(UTILITY_RELATIONS.map((r) => [r, z.number().int()])) as Record<
          (typeof UTILITY_RELATIONS)[number],
          z.ZodNumber
        >),
        byKind: z.object(Object.fromEntries(UTILITY_KINDS.map((k) => [k, z.number().int()])) as Record<
          (typeof UTILITY_KINDS)[number],
          z.ZodNumber
        >),
        nearest: z.array(utilitySchema),
        listTruncated: z.boolean(),
        coverageNote: z.string(),
        attribution: z.string(),
      },
      annotations: { ...READ_ONLY, title: 'Utilities near a street' },
    },
    async ({ streetId, distanceM, listLimit }) =>
      run(async () => {
        const utilities = (await api.utilitiesNearStreet(streetId, distanceM)).map((u) => u.properties);
        const count = <T extends string>(keys: readonly T[], of: (u: (typeof utilities)[number]) => string) =>
          Object.fromEntries(keys.map((k) => [k, utilities.filter((u) => of(u) === k).length])) as Record<T, number>;
        return {
          streetId,
          distanceM,
          utilityCount: utilities.length,
          byRelation: count(UTILITY_RELATIONS, (u) => u.relation),
          byKind: count(UTILITY_KINDS, (u) => u.kind), // zeros included: "0 pipelines mapped" is an answer
          // The API sorts nearest first. Tags beyond the useful columns are left out to keep it short.
          nearest: utilities.slice(0, listLimit).map((u) => ({
            osmId: u.osmId,
            osmUrl: `https://www.openstreetmap.org/${u.osmId}`,
            kind: u.kind,
            name: u.name,
            operator: u.operator,
            voltage: u.voltage,
            voltageKv: toKv(u.voltage),
            location: u.location,
            substance: u.substance,
            relation: u.relation,
            alongStreetM: u.alongStreetM,
            distanceM: u.distanceM,
          })),
          listTruncated: utilities.length > listLimit,
          coverageNote: UTILITY_COVERAGE_NOTE,
          attribution: OSM_ATTRIBUTION,
        };
      }),
  );

  server.registerTool(
    'map_link',
    {
      title: 'Link to the live map',
      description:
        'A link to the live Boston Site GIS map that opens zoomed to a street, given its streetId from ' +
        'search_streets, with the street selected and the parcels near it shaded. radiusM sets the parcel ' +
        `distance (${LINK_RADIUS.min}-${LINK_RADIUS.max} m in ${LINK_RADIUS.step} m steps; other values are ` +
        'rounded to the nearest step); without it the site uses its default. Give the link to the user to explore.',
      inputSchema: {
        streetId: z.number().int().positive().describe('From search_streets'),
        radiusM: z.number().gt(0).max(LINK_RADIUS.max).optional().describe('Parcel distance in meters'),
      },
      outputSchema: {
        url: z.string(),
        streetId: z.number().int(),
        streetName: z.string(),
        neighborhoods: z.array(z.string()),
        radiusM: z.number().nullable().describe('The distance in the link, after rounding; null when not given'),
      },
      annotations: { ...READ_ONLY, title: 'Link to the live map' },
    },
    async ({ streetId, radiusM }) =>
      run(async () => {
        // Asking the API first checks the street exists and gives its name for the reply.
        const { street } = await api.street(streetId);
        const link = mapLink(siteUrl, streetId, radiusM);
        return { url: link.url, streetId, streetName: street.name, neighborhoods: street.neighborhoods, radiusM: link.radiusM };
      }),
  );

  server.registerTool(
    'map_snapshot',
    {
      title: 'Map picture of a street',
      description:
        'A PNG map of a street, given its streetId from search_streets: the street in blue, the land parcels ' +
        `within radiusM (1-${MAX_UTILITY_DISTANCE_M} m) in orange and the OpenStreetMap utilities within ` +
        'radiusM coloured by how they relate to the street (yellow runs along, red crosses, violet nearby), ' +
        'with a legend. Also returns the counts, how many parcels the picture shows (on a long street the ' +
        'smallest can be left out to fit the image request) and a map_link URL to explore it live.',
      inputSchema: {
        streetId: z.number().int().positive().describe('From search_streets'),
        radiusM: z
          .number()
          .gt(0)
          .max(MAX_UTILITY_DISTANCE_M)
          .default(DEFAULT_SNAPSHOT_RADIUS_M)
          .describe('Distance in meters for parcels and utilities'),
      },
      outputSchema: {
        streetId: z.number().int(),
        streetName: z.string(),
        neighborhoods: z.array(z.string()),
        radiusM: z.number(),
        parcelCount: z.number().int(),
        parcelsDrawn: z.number().int().describe('Parcels in the picture; fewer than parcelCount when some were left out'),
        utilityCount: z.number().int(),
        utilitiesByRelation: z.object(Object.fromEntries(UTILITY_RELATIONS.map((r) => [r, z.number().int()])) as Record<
          (typeof UTILITY_RELATIONS)[number],
          z.ZodNumber
        >),
        legend: z.array(z.object({ label: z.string(), color: z.string() })),
        imageWidth: z.number().int(),
        imageHeight: z.number().int(),
        simplifiedToM: z.number().describe('Shapes were simplified to within this many meters to fit the request'),
        mapUrl: z.string().describe('map_link for the same street, to explore it live'),
        note: z.string().nullable(),
        coverageNote: z.string(),
        attribution: z.string(),
      },
      // Read-only, but it calls Mapbox, outside this server's own data.
      annotations: { ...READ_ONLY, openWorldHint: true, title: 'Map picture of a street' },
    },
    async ({ streetId, radiusM }) => {
      const token = options.mapboxToken;
      if (!token) {
        return toolError('map_snapshot is not set up on this server: MAPBOX_STATIC_TOKEN is not set. map_link still works.');
      }
      try {
        const [detail, parcels, utilities] = await Promise.all([
          api.street(streetId),
          api.parcelsNearStreet(streetId, radiusM),
          api.utilitiesNearStreet(streetId, radiusM),
        ]);
        const street: StreetSummary = detail.street;
        const request = staticMapRequest(detail, parcels, utilities, radiusM, encodeURIComponent(token).length);
        const where = street.neighborhoods.length > 0 ? ` (${street.neighborhoods.join(', ')})` : '';
        const image = await renderSnapshot(
          request,
          { title: `${street.name}${where}: parcels and utilities within ${radiusM} m`, radiusM },
          token,
          options.fetch,
        );
        const left = parcels.length - request.parcelsDrawn;
        const colors = [COLORS.street, COLORS.parcels, COLORS.runs_along, COLORS.crosses, COLORS.nearby];
        const result = {
          streetId,
          streetName: street.name,
          neighborhoods: street.neighborhoods,
          radiusM,
          parcelCount: parcels.length,
          parcelsDrawn: request.parcelsDrawn,
          utilityCount: utilities.length,
          utilitiesByRelation: Object.fromEntries(
            UTILITY_RELATIONS.map((r) => [r, utilities.filter((u) => u.properties.relation === r).length]),
          ) as Record<(typeof UTILITY_RELATIONS)[number], number>,
          legend: legendItems(radiusM).map((item, i) => ({ label: item.label, color: colors[i]! })),
          imageWidth: image.width,
          imageHeight: image.height,
          simplifiedToM: request.toleranceM,
          mapUrl: mapLink(siteUrl, streetId, radiusM).url,
          note:
            left > 0
              ? `The ${left} smallest of ${parcels.length} parcels are left out of the picture to fit the map request; mapUrl shows them all.`
              : null,
          coverageNote: UTILITY_COVERAGE_NOTE,
          attribution: ATTRIBUTION,
        };
        return {
          structuredContent: result,
          content: [
            { type: 'image', data: image.png.toString('base64'), mimeType: 'image/png' },
            { type: 'text', text: JSON.stringify(result) },
          ],
        };
      } catch (err) {
        if (err instanceof ApiError || err instanceof SnapshotError) return toolError(err.message);
        throw err;
      }
    },
  );

  return server;
}

/** A tool error with a message for the assistant. */
function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/**
 * Runs a tool body and wraps its result the way MCP clients expect: the object as
 * structuredContent (checked against the tool's outputSchema), plus the same JSON as text
 * for clients that only read text. An API error becomes a tool error with the API's
 * message, which the assistant can act on ("No street with streetId 99999").
 */
async function run(body: () => Promise<Record<string, unknown>>): Promise<CallToolResult> {
  try {
    const result = await body();
    return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
  } catch (err) {
    if (!(err instanceof ApiError)) throw err; // the SDK reports anything else as a tool error too
    return toolError(err.message);
  }
}

/** OSM voltage tags in volts, "345000;115000", as kilovolts per circuit: [345, 115]. Parts that
 *  aren't plain numbers are left out here (the raw tag keeps them); null when untagged. */
export function toKv(voltage: string | null): number[] | null {
  if (voltage === null) return null;
  return voltage
    .split(';')
    .map((part) => part.trim())
    .filter((part) => /^\d+(\.\d+)?$/.test(part))
    .map((volts) => Number(volts) / 1000);
}

/** The middle of the parcel's bounding box, to 6 decimals (about 0.1 m). */
function bboxCenter(geometry: ParcelDetail['geometry']): { lng: number; lat: number } {
  let [minLng, minLat, maxLng, maxLat] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const polygon of geometry.coordinates)
    for (const ring of polygon)
      for (const [lng, lat] of ring) {
        minLng = Math.min(minLng, lng);
        maxLng = Math.max(maxLng, lng);
        minLat = Math.min(minLat, lat);
        maxLat = Math.max(maxLat, lat);
      }
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  return { lng: round((minLng + maxLng) / 2), lat: round((minLat + maxLat) / 2) };
}
