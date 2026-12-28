// Tests the MCP server through a real MCP client, the way an assistant would call it.
// - With a fake API (always runs): tool list, input checks, counting, errors.
// - Against the real API (runs when it is up): the same questions on Boston's data, in
//   process and over stdio, the transport Claude Code and Claude Desktop use.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { PNG } from 'pngjs';
import { ApiError, createApi, DEFAULT_API_URL, type GisApi, type NearbyParcel, type NearbyUtility } from './api.ts';
import { IMAGE_WIDTH, MAP_HEIGHT, MAPBOX_MAX_URL_LENGTH } from './snapshot.ts';
import {
  createServer,
  DEFAULT_SITE_URL,
  type McpOptions,
  mcpOptionsFromEnv,
  OSM_ATTRIBUTION,
  toKv,
  UTILITY_COVERAGE_NOTE,
} from './server.ts';
import { FAKE_TOKEN, fakeMapbox, fakeStreet, overlayOf } from './testing.ts';

const square = (lng: number, lat: number) => ({
  type: 'MultiPolygon' as const,
  coordinates: [[[[lng, lat], [lng + 0.001, lat], [lng + 0.001, lat + 0.001], [lng, lat + 0.001], [lng, lat]]]] as [
    number,
    number,
  ][][][],
});
const nearby = (parcelId: string, distanceM: number): NearbyParcel => ({
  type: 'Feature',
  geometry: square(-71.08, 42.35),
  properties: { parcelId, locId: `L_${parcelId}`, distanceM },
});

const utility = (
  osmId: string,
  kind: NearbyUtility['properties']['kind'],
  relation: NearbyUtility['properties']['relation'],
  distanceM: number,
  alongStreetM: number,
): NearbyUtility => ({
  type: 'Feature',
  geometry: { type: 'LineString', coordinates: [[-71.081, 42.35], [-71.079, 42.35]] },
  properties: {
    osmId, kind, relation, distanceM, alongStreetM,
    name: null, operator: 'Eversource', substance: null, location: null, voltage: '115000', tags: { power: 'cable' },
  },
});

/** Answers like the API for streetId 1 and parcel 0000000001; anything else is a 404. */
const fakeApi: GisApi = {
  async searchStreets(query) {
    return [
      { streetId: 1, name: 'Boylston St', neighborhoods: ['Boston'], segmentCount: 58, lengthM: 4434 },
      { streetId: 2, name: 'Boylston St', neighborhoods: ['Jamaica Plain'], segmentCount: 17, lengthM: 1205 },
    ].filter((s) => s.name.toLowerCase().startsWith(query.toLowerCase()));
  },
  async street(streetId) {
    if (streetId !== 1) throw new ApiError(`No street with streetId ${streetId}`, 404);
    return fakeStreet(1);
  },
  async parcelsNearStreet(streetId) {
    if (streetId !== 1) throw new ApiError(`No street with streetId ${streetId}`, 404);
    return [nearby('0000000001', 0), nearby('0000000002', 0), nearby('0000000003', 8.5), nearby('0000000004', 40)];
  },
  async utilitiesNearStreet(streetId) {
    if (streetId !== 1) throw new ApiError(`No street with streetId ${streetId}`, 404);
    return [
      utility('way/1', 'power_cable', 'runs_along', 0, 240),
      utility('way/2', 'pipeline', 'crosses', 0, 11),
      utility('way/3', 'power_cable', 'nearby', 2.1, 3),
      utility('relation/4', 'substation', 'nearby', 6.7, 0),
    ];
  },
  async parcel(parcelId) {
    if (parcelId !== '0000000001') throw new ApiError(`No parcel with parcelId ${parcelId}`, 404);
    return {
      type: 'Feature',
      geometry: square(-71.08, 42.35),
      properties: { parcelId, locId: 'L_1', polyType: 'FEE', areaM2: 9150 },
    };
  },
};

async function connect(api: GisApi, options?: McpOptions): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(api, options).connect(serverSide);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
  return client;
}

type ToolResult = Awaited<ReturnType<Client['callTool']>>;
const text = (result: ToolResult) => (result.content as { type: string; text: string }[])[0]?.text ?? '';

describe('with a fake API', () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(fakeApi);
  });
  afterAll(() => client.close());

  test('lists six read-only tools with input and output schemas', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'get_parcel',
      'map_link',
      'map_snapshot',
      'parcels_near_street',
      'search_streets',
      'utilities_near_street',
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.outputSchema?.type).toBe('object');
    }
  });

  test('gives the assistant instructions about same-name streets and distances', () => {
    const instructions = client.getInstructions() ?? '';
    expect(instructions).toContain('search_streets');
    expect(instructions).toContain('centerline');
    expect(instructions).toContain('OpenStreetMap');
  });

  test('utilities_near_street counts by relation and kind, zeros included, and lists nearest first', async () => {
    const result = await client.callTool({
      name: 'utilities_near_street',
      arguments: { streetId: 1, distanceM: 10, listLimit: 3 },
    });
    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as Record<string, unknown> & { nearest: Record<string, unknown>[] };
    expect(out).toMatchObject({
      streetId: 1,
      distanceM: 10,
      utilityCount: 4,
      byRelation: { runs_along: 1, crosses: 1, nearby: 2 },
      byKind: { power_line: 0, minor_power_line: 0, power_cable: 2, pipeline: 1, substation: 1 },
      listTruncated: true,
      coverageNote: UTILITY_COVERAGE_NOTE,
      attribution: OSM_ATTRIBUTION,
    });
    expect(out.nearest.map((u) => [u.osmId, u.relation])).toEqual([
      ['way/1', 'runs_along'],
      ['way/2', 'crosses'],
      ['way/3', 'nearby'],
    ]);
    expect(out.nearest[0]).toMatchObject({
      osmUrl: 'https://www.openstreetmap.org/way/1',
      alongStreetM: 240,
      voltage: '115000',
      voltageKv: [115],
    });
    expect(out.nearest[0]).not.toHaveProperty('tags'); // kept short: the useful columns only
  });

  test.each([
    ['345000;115000', [345, 115]],
    ['115000', [115]],
    ['13800', [13.8]],
    ['medium;115000', [115]], // not a number: only in the raw tag
    [null, null],
  ])('voltage %p is %p kV', (voltage, kv) => {
    expect(toKv(voltage)).toEqual(kv);
  });

  test('utilities_near_street defaults to 10 m', async () => {
    const result = await client.callTool({ name: 'utilities_near_street', arguments: { streetId: 1 } });
    expect((result.structuredContent as { distanceM: number }).distanceM).toBe(10);
  });

  test('search_streets returns every street with the name, with its neighborhoods', async () => {
    const result = await client.callTool({ name: 'search_streets', arguments: { name: 'boylston' } });
    expect(result.isError).toBeFalsy();
    const { streets } = result.structuredContent as { streets: { streetId: number; neighborhoods: string[] }[] };
    expect(streets.map((s) => [s.streetId, s.neighborhoods[0]])).toEqual([
      [1, 'Boston'],
      [2, 'Jamaica Plain'],
    ]);
    expect(JSON.parse(text(result))).toEqual(result.structuredContent as object); // same data as text
  });

  test('parcels_near_street counts, counts within standard distances, and lists nearest first', async () => {
    const result = await client.callTool({
      name: 'parcels_near_street',
      arguments: { streetId: 1, distanceM: 50, listLimit: 3 },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      streetId: 1,
      distanceM: 50,
      parcelCount: 4,
      touchingStreet: 2,
      countWithin: [
        { distanceM: 5, parcels: 2 },
        { distanceM: 10, parcels: 3 },
        { distanceM: 25, parcels: 3 },
        { distanceM: 50, parcels: 4 },
      ],
      nearest: [
        { parcelId: '0000000001', locId: 'L_0000000001', distanceM: 0 },
        { parcelId: '0000000002', locId: 'L_0000000002', distanceM: 0 },
        { parcelId: '0000000003', locId: 'L_0000000003', distanceM: 8.5 },
      ],
      listTruncated: true,
    });
  });

  test('get_parcel adds a center point and a map link', async () => {
    const result = await client.callTool({ name: 'get_parcel', arguments: { parcelId: '0000000001' } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      parcelId: '0000000001',
      polyType: 'FEE',
      areaM2: 9150,
      center: { lng: -71.0795, lat: 42.3505 },
      mapUrl: 'https://www.openstreetmap.org/?mlat=42.3505&mlon=-71.0795#map=19/42.3505/-71.0795',
    });
  });

  test('an API error becomes a tool error with the API message', async () => {
    const result = await client.callTool({ name: 'parcels_near_street', arguments: { streetId: 99, distanceM: 50 } });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe('No street with streetId 99');
  });

  test.each([
    ['a distance over 200 m', 'parcels_near_street', { streetId: 1, distanceM: 500 }],
    ['a utilities distance over 100 m', 'utilities_near_street', { streetId: 1, distanceM: 150 }],
    ['a distance of 0', 'parcels_near_street', { streetId: 1, distanceM: 0 }],
    ['a one-letter name', 'search_streets', { name: 'b' }],
    ['a malformed parcel ID', 'get_parcel', { parcelId: '12345' }],
    ['a link radius over 200 m', 'map_link', { streetId: 1, radiusM: 250 }],
    ['a snapshot radius over 100 m', 'map_snapshot', { streetId: 1, radiusM: 150 }],
  ])('rejects %s before calling the API', async (_, name, args) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBe(true);
  });

  test('map_link opens the live site at the street, with the radius rounded to the slider', async () => {
    const result = await client.callTool({ name: 'map_link', arguments: { streetId: 1, radiusM: 25 } });
    expect(result.structuredContent).toEqual({
      url: `${DEFAULT_SITE_URL}/?street=1&radius=30`,
      streetId: 1,
      streetName: 'Boylston St',
      neighborhoods: ['Boston'],
      radiusM: 30,
    });
    const tiny = await client.callTool({ name: 'map_link', arguments: { streetId: 1, radiusM: 2 } });
    expect((tiny.structuredContent as { radiusM: number }).radiusM).toBe(10); // the slider's minimum
  });

  test('map_link without a radius leaves it to the site', async () => {
    const result = await client.callTool({ name: 'map_link', arguments: { streetId: 1 } });
    expect(result.structuredContent).toMatchObject({ url: `${DEFAULT_SITE_URL}/?street=1`, radiusM: null });
  });

  test('map_link for an unknown street is a tool error', async () => {
    const result = await client.callTool({ name: 'map_link', arguments: { streetId: 99 } });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe('No street with streetId 99');
  });

  test('map_snapshot without a token says it is not set up', async () => {
    const result = await client.callTool({ name: 'map_snapshot', arguments: { streetId: 1 } });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('MAPBOX_STATIC_TOKEN');
  });
});

describe('settings from the environment', () => {
  test('reads the site URL and the token, ignoring blanks', () => {
    expect(mcpOptionsFromEnv({})).toEqual({ siteUrl: undefined, mapboxToken: undefined });
    expect(mcpOptionsFromEnv({ BOSTON_SITE_GIS_SITE_URL: ' https://maps.example ', MAPBOX_STATIC_TOKEN: ' ' })).toEqual({
      siteUrl: 'https://maps.example',
      mapboxToken: undefined,
    });
  });

  test('map_link uses the configured site URL', async () => {
    const custom = await connect(fakeApi, { siteUrl: 'http://localhost:5173' });
    const result = await custom.callTool({ name: 'map_link', arguments: { streetId: 1, radiusM: 50 } });
    expect((result.structuredContent as { url: string }).url).toBe('http://localhost:5173/?street=1&radius=50');
    await custom.close();
  });
});

describe('map_snapshot with a fake Mapbox', () => {
  test('returns the PNG as image content, with counts, legend and a link, and never the token', async () => {
    const mapbox = fakeMapbox();
    const snap = await connect(fakeApi, { mapboxToken: FAKE_TOKEN, fetch: mapbox.fetch });
    const result = await snap.callTool({ name: 'map_snapshot', arguments: { streetId: 1, radiusM: 50 } });
    await snap.close();

    expect(result.isError).toBeFalsy();
    const [image, summary] = result.content as [{ type: string; data: string; mimeType: string }, { type: string; text: string }];
    expect(image.type).toBe('image');
    expect(image.mimeType).toBe('image/png');
    const png = PNG.sync.read(Buffer.from(image.data, 'base64'));
    expect(png.width).toBe(IMAGE_WIDTH);
    expect(png.height).toBeGreaterThan(MAP_HEIGHT); // the map plus the legend strip

    expect(result.structuredContent).toMatchObject({
      streetId: 1,
      streetName: 'Boylston St',
      radiusM: 50,
      parcelCount: 4,
      parcelsDrawn: 4,
      utilityCount: 4,
      utilitiesByRelation: { runs_along: 1, crosses: 1, nearby: 2 },
      imageWidth: png.width,
      imageHeight: png.height,
      mapUrl: `${DEFAULT_SITE_URL}/?street=1&radius=50`,
      note: null,
      attribution: '© City of Boston © OpenStreetMap © Mapbox',
    });
    expect(JSON.parse(summary.text)).toEqual(result.structuredContent);

    // One request to Mapbox, under its URL limit, with the token only there.
    expect(mapbox.urls).toHaveLength(1);
    const url = mapbox.urls[0]!;
    expect(url.length).toBeLessThanOrEqual(MAPBOX_MAX_URL_LENGTH);
    expect(url).toContain(`access_token=${FAKE_TOKEN}`);
    expect(overlayOf(url).features.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(result)).not.toContain(FAKE_TOKEN);
  });

  test('a Mapbox refusal is a tool error without the token', async () => {
    const mapbox = fakeMapbox({ status: 401, message: `Invalid Token ${FAKE_TOKEN}` });
    const snap = await connect(fakeApi, { mapboxToken: FAKE_TOKEN, fetch: mapbox.fetch });
    const result = await snap.callTool({ name: 'map_snapshot', arguments: { streetId: 1 } });
    await snap.close();
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('HTTP 401');
    expect(JSON.stringify(result)).not.toContain(FAKE_TOKEN);
  });

  test('an unknown street is a tool error, and Mapbox is never asked', async () => {
    const mapbox = fakeMapbox();
    const snap = await connect(fakeApi, { mapboxToken: FAKE_TOKEN, fetch: mapbox.fetch });
    const result = await snap.callTool({ name: 'map_snapshot', arguments: { streetId: 99 } });
    await snap.close();
    expect(result.isError).toBe(true);
    expect(text(result)).toBe('No street with streetId 99');
    expect(mapbox.urls).toHaveLength(0);
  });
});

// ---------- against the real API ----------

const apiUrl = process.env.BOSTON_SITE_GIS_API_URL ?? DEFAULT_API_URL;
const apiUp = await fetch(`${apiUrl}/api/health`).then(
  (res) => res.ok,
  () => false,
);
if (!apiUp) console.warn(`Skipping the real-API tests: no API at ${apiUrl} (start it with bun run dev in server/).`);

describe.skipIf(!apiUp)('against the real API', () => {
  test('answers "which parcels are within 50 m of Boylston St in Back Bay?"', async () => {
    const client = await connect(createApi(apiUrl));
    const search = await client.callTool({ name: 'search_streets', arguments: { name: 'Boylston St' } });
    const { streets } = search.structuredContent as { streets: { streetId: number; neighborhoods: string[] }[] };
    const backBay = streets.find((s) => s.neighborhoods.includes('Boston'));
    expect(backBay).toBeDefined();

    const near = await client.callTool({
      name: 'parcels_near_street',
      arguments: { streetId: backBay!.streetId, distanceM: 50, listLimit: 5 },
    });
    const summary = near.structuredContent as { parcelCount: number; nearest: { parcelId: string }[] };
    expect(summary.parcelCount).toBeGreaterThan(100);
    expect(summary.nearest).toHaveLength(5);

    const parcel = await client.callTool({ name: 'get_parcel', arguments: { parcelId: summary.nearest[0]!.parcelId } });
    expect((parcel.structuredContent as { areaM2: number }).areaM2).toBeGreaterThan(0);
    await client.close();
  });

  test('answers "which mapped utilities run along or cross Beacon St in Brighton?"', async () => {
    const client = await connect(createApi(apiUrl));
    const search = await client.callTool({ name: 'search_streets', arguments: { name: 'Beacon St' } });
    const { streets } = search.structuredContent as { streets: { streetId: number; neighborhoods: string[] }[] };
    const beacon = streets.find((s) => s.neighborhoods.includes('Brighton'))!;

    const result = await client.callTool({ name: 'utilities_near_street', arguments: { streetId: beacon.streetId, distanceM: 10 } });
    const out = result.structuredContent as {
      utilityCount: number;
      byRelation: Record<string, number>;
      byKind: Record<string, number>;
      nearest: { osmId: string; relation: string; alongStreetM: number; voltage: string | null; voltageKv: number[] | null }[];
    };
    // From the OpenStreetMap data the seed loaded; see the API tests for the same street.
    expect(out.byRelation).toEqual({ runs_along: 1, crosses: 3, nearby: 0 });
    expect(out.byKind.pipeline).toBe(1);
    expect(out.nearest.find((u) => u.osmId === 'way/671168972')).toMatchObject({ relation: 'runs_along', alongStreetM: 37 });
    // A 345 kV cable: kilovolts from OSM's volts.
    expect(out.nearest.find((u) => u.osmId === 'way/382250170')).toMatchObject({ voltage: '345000', voltageKv: [345] });
    await client.close();
  });

  test('a street with no mapped utilities says so, with the coverage note', async () => {
    const client = await connect(createApi(apiUrl));
    const search = await client.callTool({ name: 'search_streets', arguments: { name: 'Tremont St' } });
    const { streets } = search.structuredContent as { streets: { streetId: number; neighborhoods: string[] }[] };
    const tremont = streets.find((s) => s.neighborhoods.includes('Brighton'))!;
    const result = await client.callTool({ name: 'utilities_near_street', arguments: { streetId: tremont.streetId, distanceM: 100 } });
    expect(result.structuredContent).toMatchObject({ utilityCount: 0, nearest: [], coverageNote: UTILITY_COVERAGE_NOTE });
    await client.close();
  });

  test('map_link names the street it links to', async () => {
    const client = await connect(createApi(apiUrl));
    const search = await client.callTool({ name: 'search_streets', arguments: { name: 'Boylston St' } });
    const { streets } = search.structuredContent as { streets: { streetId: number; neighborhoods: string[] }[] };
    const boylston = streets.find((s) => s.neighborhoods.includes('Boston'))!;
    const result = await client.callTool({ name: 'map_link', arguments: { streetId: boylston.streetId, radiusM: 50 } });
    expect(result.structuredContent).toMatchObject({
      url: `${DEFAULT_SITE_URL}/?street=${boylston.streetId}&radius=50`,
      streetName: 'Boylston St',
      neighborhoods: ['Boston'],
    });
    await client.close();
  });

  // Real geometry, fake Mapbox: Boylston St is 4.4 km with hundreds of parcels within 100 m, and
  // Commonwealth Ave is longer still, so these check the overlay really fits the URL limit.
  test.each([
    ['Boylston St', 'Boston'],
    ['Commonwealth Ave', 'Boston'],
  ])('map_snapshot of %s fits the Static Images URL limit at 100 m', async (name, neighborhood) => {
    const mapbox = fakeMapbox();
    const client = await connect(createApi(apiUrl), { mapboxToken: FAKE_TOKEN, fetch: mapbox.fetch });
    const search = await client.callTool({ name: 'search_streets', arguments: { name } });
    const { streets } = search.structuredContent as { streets: { streetId: number; neighborhoods: string[] }[] };
    const street = streets.find((s) => s.neighborhoods.includes(neighborhood))!;
    const result = await client.callTool({ name: 'map_snapshot', arguments: { streetId: street.streetId, radiusM: 100 } });
    await client.close();

    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as { parcelCount: number; parcelsDrawn: number; note: string | null };
    expect(out.parcelCount).toBeGreaterThan(100);
    expect(out.parcelsDrawn).toBeGreaterThan(0);
    expect(out.parcelsDrawn).toBeLessThanOrEqual(out.parcelCount);
    expect(out.note === null).toBe(out.parcelsDrawn === out.parcelCount);
    expect(mapbox.urls[0]!.length).toBeLessThanOrEqual(MAPBOX_MAX_URL_LENGTH);
  });

  test('works over stdio, started the way Claude Code starts it', async () => {
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath, // this Bun
        args: ['src/index.ts'],
        cwd: `${import.meta.dir}/..`,
        env: { ...(process.env as Record<string, string>), BOSTON_SITE_GIS_API_URL: apiUrl },
        stderr: 'ignore',
      }),
    );
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(6);
    const result = await client.callTool({ name: 'search_streets', arguments: { name: 'commonwealth', limit: 5 } });
    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { streets: unknown[] }).streets.length).toBeGreaterThan(0);
    await client.close();
  });
});
