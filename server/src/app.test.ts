// Integration tests: start the API on a free port and call it over HTTP.
// Needs the database running, migrated and seeded (bun run db:up && bun run migrate && bun run seed).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  createServer,
  DEFAULT_UTILITY_DISTANCE_M,
  MAX_DISTANCE_M,
  MAX_UTILITY_DISTANCE_M,
  RUNS_ALONG_MIN_M,
  type StreetSummary,
} from './app.ts';
import { sql } from './db.ts';

let server: ReturnType<typeof createServer>;
let base: string;

beforeAll(() => {
  server = createServer({ port: 0 });
  base = server.url.href.replace(/\/$/, '');
});

afterAll(async () => {
  await server.stop(true);
  await sql.close();
});

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
/** Parses a response body as T (the API's shapes; the tests check the values). */
const body = <T>(res: Response) => res.json() as Promise<T>;

type Feature = { type: 'Feature'; id: string | number; geometry: { type: string }; properties: Record<string, unknown> };
type FeatureCollection = { type: 'FeatureCollection'; bbox?: number[]; features: Feature[] };

/** Boylston St in Back Bay/downtown (the name also exists in Jamaica Plain). */
async function boylstonStId(): Promise<number> {
  const streets = await body<StreetSummary[]>(await get('/api/streets?q=boylston%20st'));
  const street = streets.find((s) => s.name === 'Boylston St' && s.neighborhoods.includes('Boston'));
  if (!street) throw new Error('Boylston St (Boston) not found: is the database seeded?');
  return street.streetId;
}

/** The street with this name whose neighborhoods include `neighborhood`. */
async function streetId(name: string, neighborhood: string): Promise<number> {
  const streets = await body<StreetSummary[]>(await get(`/api/streets?q=${encodeURIComponent(name)}`));
  const street = streets.find((s) => s.name === name && s.neighborhoods.includes(neighborhood));
  if (!street) throw new Error(`${name} (${neighborhood}) not found: is the database seeded?`);
  return street.streetId;
}

describe('GET /api/health', () => {
  test('reports the PostGIS version', async () => {
    const res = await get('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', postgis: expect.stringMatching(/^3\./) });
  });
});

describe('GET /api/streets', () => {
  test('prefix search is case-insensitive and returns one row per street_id', async () => {
    const streets = await body<StreetSummary[]>(await get('/api/streets?q=BOYLSTON%20st'));
    expect(streets.length).toBe(2); // Back Bay/downtown and Jamaica Plain
    expect(new Set(streets.map((s) => s.streetId)).size).toBe(2);
    for (const s of streets) {
      expect(s.name).toBe('Boylston St');
      expect(s.segmentCount).toBeGreaterThan(0);
      expect(s.lengthM).toBeGreaterThan(0);
    }
  });

  test('treats LIKE wildcards in q literally', async () => {
    const res = await get('/api/streets?q=%25%25'); // q=%%
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  test('respects limit', async () => {
    const streets = await body<StreetSummary[]>(await get('/api/streets?q=wa&limit=3'));
    expect(streets.length).toBe(3);
  });

  test.each(['', '?q=a', '?q=wa&limit=0', '?q=wa&limit=51', '?q=wa&limit=x'])('rejects %p with 400', async (query) => {
    const res = await get(`/api/streets${query}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty('error');
  });
});

describe('GET /api/streets/:streetId', () => {
  test('returns the segments as a FeatureCollection with a bbox', async () => {
    const res = await get(`/api/streets/${await boylstonStId()}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/geo+json');
    const fc = await body<FeatureCollection>(res);
    expect(fc.type).toBe('FeatureCollection');
    expect(fc.features.length).toBeGreaterThan(0);
    expect(fc.features[0]!.geometry.type).toBe('MultiLineString');
    const [minX, minY, maxX, maxY] = fc.bbox!;
    // Boston is around 71°W, 42°N: catches swapped or projected coordinates.
    expect(minX!).toBeLessThan(maxX!);
    expect(minY!).toBeLessThan(maxY!);
    expect(minX!).toBeWithin(-71.3, -70.9);
    expect(minY!).toBeWithin(42.2, 42.45);
  });

  test('carries the same street summary as the search, for pages opened from a link', async () => {
    const id = await boylstonStId();
    const [fromSearch] = (await body<StreetSummary[]>(await get('/api/streets?q=boylston%20st&limit=50'))).filter(
      (s) => s.streetId === id,
    );
    const fc = await body<FeatureCollection & { street: StreetSummary }>(await get(`/api/streets/${id}`));
    expect(fromSearch).toBeDefined();
    expect(fc.street).toEqual(fromSearch!);
    expect(fc.street.segmentCount).toBe(fc.features.length);
  });

  test('404 for an unknown street, 400 for a malformed id', async () => {
    expect((await get('/api/streets/999999')).status).toBe(404);
    expect((await get('/api/streets/12abc')).status).toBe(400);
  });
});

describe('GET /api/streets/:streetId/parcels', () => {
  test('returns each parcel once, nearest first, all within the distance', async () => {
    const res = await get(`/api/streets/${await boylstonStId()}/parcels?distance=25`);
    expect(res.status).toBe(200);
    const fc = await body<FeatureCollection>(res);
    const distances = fc.features.map((f) => f.properties.distanceM as number);
    expect(fc.features.length).toBeGreaterThan(100);
    expect(new Set(fc.features.map((f) => f.id)).size).toBe(fc.features.length);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    expect(Math.max(...distances)).toBeLessThanOrEqual(25);
    expect(fc.features[0]!.geometry.type).toBe('MultiPolygon');
  });

  test('a larger distance returns a superset', async () => {
    const id = await boylstonStId();
    const near = await body<FeatureCollection>(await get(`/api/streets/${id}/parcels?distance=10`));
    const far = await body<FeatureCollection>(await get(`/api/streets/${id}/parcels?distance=40`));
    const farIds = new Set(far.features.map((f) => f.id));
    expect(far.features.length).toBeGreaterThan(near.features.length);
    expect(near.features.every((f) => farIds.has(f.id))).toBe(true);
  });

  test('gzips when the client accepts it', async () => {
    // fetch() decompresses transparently; Content-Encoding shows what was sent.
    const res = await get(`/api/streets/${await boylstonStId()}/parcels`, { 'Accept-Encoding': 'gzip' });
    expect(res.headers.get('Content-Encoding')).toBe('gzip');
    expect((await body<FeatureCollection>(res)).type).toBe('FeatureCollection');
  });

  test.each(['0', '-5', String(MAX_DISTANCE_M + 1), 'abc', ''])('rejects distance=%p with 400', async (d) => {
    const res = await get(`/api/streets/${await boylstonStId()}/parcels?distance=${d}`);
    expect(res.status).toBe(400);
  });

  test('404 for an unknown street', async () => {
    expect((await get('/api/streets/999999/parcels')).status).toBe(404);
  });
});

// Expectations below come from the OpenStreetMap data loaded by the seed. If a refreshed
// download changes them, check the data before changing a test.
describe('GET /api/streets/:streetId/utilities', () => {
  const UTILITY_KINDS = ['power_line', 'minor_power_line', 'power_cable', 'pipeline', 'substation'];

  test('returns utilities nearest first, within the distance, with the OSM tags', async () => {
    const res = await get(`/api/streets/${await boylstonStId()}/utilities?distance=50`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/geo+json');
    const fc = await body<FeatureCollection>(res);
    const distances = fc.features.map((f) => f.properties.distanceM as number);
    expect(fc.features.length).toBeGreaterThan(0);
    expect(new Set(fc.features.map((f) => f.id)).size).toBe(fc.features.length);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    expect(Math.max(...distances)).toBeLessThanOrEqual(50);
    for (const { id, properties: p } of fc.features) {
      expect(UTILITY_KINDS).toContain(p.kind as string);
      expect(p.osmId).toBe(id);
      expect(p.osmId).toMatch(/^(node|way|relation)\/\d+$/);
      expect(['runs_along', 'crosses', 'nearby']).toContain(p.relation as string);
      expect(p.alongStreetM).toBeGreaterThanOrEqual(0);
      expect(typeof p.tags).toBe('object');
    }
  });

  test(`defaults to ${DEFAULT_UTILITY_DISTANCE_M} m`, async () => {
    const id = await boylstonStId();
    const byDefault = await body<FeatureCollection>(await get(`/api/streets/${id}/utilities`));
    const explicit = await body<FeatureCollection>(
      await get(`/api/streets/${id}/utilities?distance=${DEFAULT_UTILITY_DISTANCE_M}`),
    );
    expect(byDefault.features.map((f) => f.id)).toEqual(explicit.features.map((f) => f.id));
  });

  /** Each utility near the street, as "osmId relation alongStreetM". */
  async function relations(id: number, distanceM = 10): Promise<Map<string, Feature['properties']>> {
    const fc = await body<FeatureCollection>(await get(`/api/streets/${id}/utilities?distance=${distanceM}`));
    return new Map(fc.features.map((f) => [f.id as string, f.properties]));
  }

  test('the three relations follow their definitions on several streets', async () => {
    const streets = [await boylstonStId(), await streetId('Beacon St', 'Brighton'), await streetId('Commonwealth Ave', 'Brighton')];
    for (const id of streets) {
      for (const p of (await relations(id, 50)).values()) {
        const along = p.alongStreetM as number;
        if (p.relation === 'runs_along') expect(along).toBeGreaterThan(RUNS_ALONG_MIN_M);
        else expect(along).toBeLessThanOrEqual(RUNS_ALONG_MIN_M);
        if (p.relation === 'crosses') expect(p.distanceM).toBe(0); // touches the centerline
        if (p.relation === 'nearby') expect(p.distanceM).toBeGreaterThan(0);
        if (p.kind === 'substation') expect(along).toBe(0); // areas never run along
      }
    }
  });

  test('cables under Boylston St run along it; ones just off it are only nearby', async () => {
    const near = await relations(await boylstonStId());
    // The Carver Street - Scotia - Brighton 115 kV cable follows Boylston St for about 1.6 km.
    expect(near.get('way/382228670')).toMatchObject({ relation: 'runs_along', distanceM: 0 });
    expect(near.get('way/382228670')!.alongStreetM).toBeGreaterThan(1000);
    // 0.5 m from the centerline, but only a few meters of it are within the 5 m band.
    expect(near.get('way/382250170')).toMatchObject({ relation: 'nearby', distanceM: 0.5 });
  });

  test('two short crossings are still crossings, not "runs along"', async () => {
    // This cable crosses Beacon St twice: two 16 m stretches in the band, 32 m in total. The
    // rule looks at the longest continuous stretch, so it stays a crossing.
    const near = await relations(await streetId('Beacon St', 'Brighton'));
    expect(near.get('way/1340201128')).toMatchObject({ relation: 'crosses', alongStreetM: 16 });
    // The Sudbury Aqueduct crosses at a shallow angle: 37 m of it lie under the roadway.
    expect(near.get('way/671168972')).toMatchObject({ kind: 'pipeline', relation: 'runs_along', alongStreetM: 37 });
  });

  test('a substation area near the street is nearby, with no length along it', async () => {
    const near = await relations(await streetId('Commonwealth Ave', 'Brighton'));
    expect(near.get('relation/20665057')).toMatchObject({ kind: 'substation', relation: 'nearby', alongStreetM: 0 });
  });

  test('a street with nothing mapped nearby returns an empty collection, not an error', async () => {
    // Tremont St in Brighton: no mapped utility within 100 m.
    const res = await get(`/api/streets/${await streetId('Tremont St', 'Brighton')}/utilities?distance=100`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 'FeatureCollection', features: [] });
  });

  test.each(['0', '-5', String(MAX_UTILITY_DISTANCE_M + 1), 'abc', ''])('rejects distance=%p with 400', async (d) => {
    const res = await get(`/api/streets/${await boylstonStId()}/utilities?distance=${d}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: `distance must be a number of meters greater than 0 and at most ${MAX_UTILITY_DISTANCE_M}`,
    });
  });

  test('404 for an unknown street, 400 for a malformed id', async () => {
    expect((await get('/api/streets/999999/utilities')).status).toBe(404);
    expect((await get('/api/streets/abc/utilities')).status).toBe(400);
  });
});

describe('GET /api/parcels/:parcelId', () => {
  test('returns one parcel as a Feature', async () => {
    const [{ parcel_id }] = await sql`SELECT parcel_id FROM parcels ORDER BY parcel_id LIMIT 1`;
    const res = await get(`/api/parcels/${parcel_id}`);
    expect(res.status).toBe(200);
    const f = await body<Feature>(res);
    expect(f).toMatchObject({ type: 'Feature', id: parcel_id, properties: { parcelId: parcel_id } });
    expect(f.properties.areaM2 as number).toBeGreaterThan(0);
  });

  test('404 for an unknown parcel, 400 for a malformed id', async () => {
    expect((await get('/api/parcels/0000000000')).status).toBe(404);
    expect((await get('/api/parcels/abc')).status).toBe(400);
  });
});

test('unknown paths and other methods get a JSON 404', async () => {
  const res = await get('/api/nope');
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'Not found' });
  expect((await fetch(`${base}/api/streets?q=bo`, { method: 'POST' })).status).toBe(404);
});
