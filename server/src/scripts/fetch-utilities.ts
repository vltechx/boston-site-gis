// Fetches Boston's mapped utilities from OpenStreetMap through the Overpass API, saves the raw
// result and a GeoJSON version in server/data/ (git-ignored), and reports what came back.
//
//   bun run fetch:utilities            uses the saved result if there is one
//   bun run fetch:utilities --refresh  asks Overpass again
//
// Overpass is a free, shared service, so this makes ONE request, waits at most a few minutes,
// and never retries on its own. Set OVERPASS_URL to use another Overpass instance.
//
// Data © OpenStreetMap contributors, under the Open Database License (ODbL).
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { OVERPASS_QUERY, toUtilityFeatures, UTILITY_KINDS, type UtilityFeature } from '../osm/utilities.ts';

const DATA_DIR = join(import.meta.dir, '../../data');
export const RAW_FILE = join(DATA_DIR, 'osm_utilities_overpass.json');
export const GEOJSON_FILE = join(DATA_DIR, 'osm_utilities.geojson');

const OVERPASS_URL = process.env.OVERPASS_URL ?? 'https://overpass-api.de/api/interpreter';
const REQUEST_TIMEOUT_MS = 200_000; // a little over the query's own [timeout:180]

/** Asks Overpass once. Throws an error that says what happened and what to do. */
async function queryOverpass(): Promise<unknown> {
  console.log(`Querying ${OVERPASS_URL} (one request, up to ${REQUEST_TIMEOUT_MS / 1000} s)…`);
  let res: Response;
  try {
    res = await fetch(OVERPASS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'osm-utilities-fetch/1.0 (one-off open-data download)',
      },
      body: `data=${encodeURIComponent(OVERPASS_QUERY)}`,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof DOMException && err.name === 'TimeoutError';
    throw new Error(
      timedOut
        ? `Overpass did not answer within ${REQUEST_TIMEOUT_MS / 1000} s. Try again later.`
        : `Could not reach Overpass at ${OVERPASS_URL}: ${(err as Error).message}`,
    );
  }

  if (res.status === 429) throw new Error('Overpass is rate-limiting this address (HTTP 429). Wait a few minutes, then retry.');
  if (res.status === 504) throw new Error('Overpass is overloaded (HTTP 504). Try again later, or set OVERPASS_URL to another instance.');
  if (!res.ok) throw new Error(`Overpass answered HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);

  const body = (await res.json()) as { elements?: unknown[]; remark?: string };
  // A query that runs out of time or memory still returns 200, with the reason in "remark".
  if (body.remark && /error/i.test(body.remark)) throw new Error(`Overpass could not finish the query: ${body.remark}`);
  if (!body.elements?.length) {
    throw new Error("Overpass returned no elements: the Boston boundary (Wikidata Q100) wasn't found, or nothing matched.");
  }
  return body;
}

/** Saves through a .part file, so an interrupted write never looks like a finished one. */
async function save(path: string, data: unknown): Promise<void> {
  await Bun.write(`${path}.part`, JSON.stringify(data));
  await rename(`${path}.part`, path);
}

/** Loads the raw Overpass result, querying Overpass only if it isn't saved yet (or on refresh),
 *  and writes the GeoJSON next to it. Returns the features. */
export async function fetchUtilities(refresh: boolean): Promise<UtilityFeature[]> {
  await mkdir(DATA_DIR, { recursive: true });
  let raw: unknown;
  if (!refresh && (await Bun.file(RAW_FILE).exists())) {
    console.log(`Using saved ${RAW_FILE}`);
    raw = await Bun.file(RAW_FILE).json();
  } else {
    raw = await queryOverpass();
    await save(RAW_FILE, raw);
    console.log(`  saved ${RAW_FILE}`);
  }

  const { features, skipped } = toUtilityFeatures(raw);
  await save(GEOJSON_FILE, { type: 'FeatureCollection', features });
  console.log(`  wrote ${features.length} features to ${GEOJSON_FILE}`);
  for (const [reason, n] of Object.entries(skipped)) console.log(`  skipped ${n}: ${reason}`);
  return features;
}

/** Counts per kind, and how often the tags we keep are filled in. */
function report(features: UtilityFeature[]): void {
  const pct = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : '-');
  console.log('\nWhat OpenStreetMap has for Boston:');
  console.log('kind              count  geometry           name  operator  location  voltage  substance');
  for (const kind of UTILITY_KINDS) {
    const of = features.filter((f) => f.properties.kind === kind);
    const has = (key: 'name' | 'operator' | 'location' | 'voltage' | 'substance') =>
      pct(of.filter((f) => f.properties[key] !== null).length, of.length).padStart(4);
    const geometries = Object.entries(
      of.reduce<Record<string, number>>((acc, f) => ({ ...acc, [f.geometry.type]: (acc[f.geometry.type] ?? 0) + 1 }), {}),
    )
      .map(([type, n]) => `${n} ${type}`)
      .join(', ');
    console.log(
      `${kind.padEnd(17)} ${String(of.length).padStart(5)}  ${geometries.padEnd(18)} ${has('name')}  ${has('operator').padStart(8)}  ${has('location').padStart(8)}  ${has('voltage').padStart(7)}  ${has('substance').padStart(9)}`,
    );
  }
  const pipelines = features.filter((f) => f.properties.kind === 'pipeline');
  if (pipelines.length) {
    const bySubstance = pipelines.reduce<Record<string, number>>((acc, f) => {
      const s = f.properties.substance ?? '(not tagged)';
      return { ...acc, [s]: (acc[s] ?? 0) + 1 };
    }, {});
    console.log(`\nPipelines by substance: ${Object.entries(bySubstance).map(([s, n]) => `${s} ${n}`).join(', ')}`);
  }
}

if (import.meta.main) {
  try {
    report(await fetchUtilities(process.argv.includes('--refresh')));
  } catch (err) {
    console.error(`\n${(err as Error).message}`);
    process.exit(1);
  }
}
