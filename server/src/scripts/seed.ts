// Downloads Boston open data GeoJSON from data.boston.gov into server/data/ (git-ignored)
// and loads it into street_segments and parcels with ST_GeomFromGeoJSON. Also loads the
// utilities from OpenStreetMap (see fetch-utilities.ts) into utilities.
//
// Re-runnable: each run replaces all three tables' contents in one transaction.
// Downloads are cached; pass --refresh to fetch them again (Overpass included).
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { SQL } from 'bun';
import { sql } from '../db.ts';
import type { UtilityFeature } from '../osm/utilities.ts';
import { fetchUtilities } from './fetch-utilities.ts';

const DATA_DIR = join(import.meta.dir, '../../data');
const BATCH_SIZE = 1000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000; // fail loudly instead of hanging on a stalled download

// Boston Street Segments (SAM System):
// https://data.boston.gov/dataset/boston-street-segments-sam-system
const STREETS_URL =
  'https://data.boston.gov/dataset/b9b8b634-f28a-410f-9727-b53d0d006308/resource/e850cfd2-2c6e-4af6-9ac4-e03019412d1e/download/boston_street_segments_sam_system.geojson';
const STREETS_FILE = join(DATA_DIR, 'boston_street_segments_sam_system.geojson');

// Parcels (2025), published as a zip that holds one .geojson:
// https://data.boston.gov/dataset/parcels-2025
const PARCELS_URL =
  'https://data.boston.gov/dataset/d0fe512c-80bd-4ed7-8582-c6ec38aedfa0/resource/905e3f0a-1b17-4105-a4dd-c6c3f04690cd/download/parcels_2025_geojson.zip';
const PARCELS_ZIP = join(DATA_DIR, 'parcels_2025_geojson.zip');
const PARCELS_FILE = join(DATA_DIR, 'Parcels_2025.geojson');

type Feature = { type: 'Feature'; geometry: unknown; properties: Record<string, unknown> | null };
type Stats = Record<string, number>;

/** Downloads url to path unless it is already cached. Writes to .part first, so an
 *  interrupted download never leaves a truncated file that looks cached. */
async function download(url: string, path: string, refresh: boolean): Promise<void> {
  if (!refresh && (await Bun.file(path).exists())) {
    console.log(`Using cached ${path}`);
    return;
  }
  console.log(`Downloading ${url}`);
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GET ${url} failed: ${res.status} ${res.statusText}`);
  // Buffer the body (tens of MB) rather than Bun.write(path, res): streaming a fetch
  // Response straight to a file hangs on Bun 1.2.14.
  const body = await res.arrayBuffer();
  await Bun.write(`${path}.part`, body);
  await rename(`${path}.part`, path);
  console.log(`  saved ${(body.byteLength / 1e6).toFixed(1)} MB`);
}

async function unzip(zipPath: string, intoDir: string): Promise<void> {
  const proc = Bun.spawn(['unzip', '-o', '-q', zipPath, '-d', intoDir], { stderr: 'inherit' });
  if ((await proc.exited) !== 0) throw new Error(`unzip ${zipPath} failed`);
}

async function readFeatures(path: string): Promise<Feature[]> {
  const fc = (await Bun.file(path).json()) as { type?: string; features?: Feature[] };
  if (fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) {
    throw new Error(`${path} is not a GeoJSON FeatureCollection`);
  }
  return fc.features;
}

/**
 * Turns features into compact JSON rows ({ g: geometry, ...picked properties }) in
 * batches, skipping features without a geometry. Each batch is sent as ONE bound
 * parameter; SQL unpacks it with jsonb_array_elements and builds geometries with
 * ST_GeomFromGeoJSON, so no data is ever spliced into the SQL text.
 *
 * The SQL casts the parameter as ${batch}::text::jsonb, not ${batch}::jsonb: with a
 * jsonb parameter, Bun JSON-encodes the value itself, so this already-encoded string
 * would arrive as a JSON *string* ("cannot extract elements from a scalar").
 */
function* batches(features: Feature[], keys: string[]): Generator<string> {
  let rows: Record<string, unknown>[] = [];
  for (const f of features) {
    if (!f.geometry) continue;
    const row: Record<string, unknown> = { g: f.geometry };
    for (const k of keys) row[k] = f.properties?.[k] ?? null;
    rows.push(row);
    if (rows.length === BATCH_SIZE) {
      yield JSON.stringify(rows);
      rows = [];
    }
  }
  if (rows.length > 0) yield JSON.stringify(rows);
}

async function loadStreets(tx: SQL, features: Feature[]): Promise<void> {
  const keys = ['segment_id', 'street_id', 'pre_dir', 'st_name', 'st_type', 'suf_dir', 'nbhd_l'];
  for (const batch of batches(features, keys)) {
    await tx`
      INSERT INTO street_segments (segment_id, street_id, full_name, neighborhood, geom)
      SELECT
        (f->>'segment_id')::int,
        NULLIF((f->>'street_id')::int, -1),             -- -1 marks unnamed ramps/connectors
        CASE WHEN NULLIF(btrim(f->>'st_name'), '') IS NOT NULL THEN
          concat_ws(' ',                                -- 'N' 'Washington' 'ST' -> 'N Washington St'
            NULLIF(f->>'pre_dir', ''),
            btrim(f->>'st_name'),                       -- names keep their case (McClellan)
            initcap(NULLIF(f->>'st_type', '')),
            NULLIF(f->>'suf_dir', ''))
        END,
        initcap(f->>'nbhd_l'),                          -- 'SOUTH BOSTON' -> 'South Boston'
        ST_Multi(ST_Force2D(ST_GeomFromGeoJSON(f->'g')))
      FROM jsonb_array_elements(${batch}::text::jsonb) AS f
    `;
  }
}

/** Loads parcels through a staging table so they can be repaired, filtered and merged. */
async function loadParcels(tx: SQL, features: Feature[]): Promise<Record<string, number>> {
  await tx`
    CREATE TEMP TABLE parcels_stage (
      parcel_id text, loc_id text, poly_type text, geom geometry
    ) ON COMMIT DROP
  `;
  for (const batch of batches(features, ['MAP_PAR_ID', 'LOC_ID', 'POLY_TYPE'])) {
    await tx`
      INSERT INTO parcels_stage (parcel_id, loc_id, poly_type, geom)
      SELECT f->>'MAP_PAR_ID', f->>'LOC_ID', f->>'POLY_TYPE',
             ST_Force2D(ST_GeomFromGeoJSON(f->'g'))
      FROM jsonb_array_elements(${batch}::text::jsonb) AS f
    `;
  }

  // Repair invalid polygons (e.g. self-intersections). ST_MakeValid can return a
  // collection that includes stray lines; ST_CollectionExtract(..., 3) keeps the polygons.
  const repaired = await tx`
    UPDATE parcels_stage SET geom = ST_CollectionExtract(ST_MakeValid(geom), 3)
    WHERE NOT ST_IsValid(geom)
  `;

  // Real parcel IDs (PIDs) are 10 digits. The source also uses placeholder IDs:
  // 'MASSGIS' for public right-of-way, rail and water polygons, and 'ISLAND' for
  // harbor islands. They are not parcels (and a street's own right-of-way would
  // otherwise match "parcels near this street"), so they are skipped.
  const skipped = await tx`
    DELETE FROM parcels_stage WHERE parcel_id IS NULL OR parcel_id !~ '^[0-9]{10}$'
  `;
  const empty = await tx`DELETE FROM parcels_stage WHERE ST_IsEmpty(geom)`;

  // A few PIDs appear as several features (one per piece of the parcel); merge each
  // into a single MultiPolygon so parcel_id can be the primary key.
  const inserted = await tx`
    INSERT INTO parcels (parcel_id, loc_id, poly_type, geom)
    SELECT parcel_id, min(loc_id), min(poly_type), ST_Multi(ST_Union(geom))
    FROM parcels_stage
    GROUP BY parcel_id
  `;
  const [{ pieces }] = await tx`SELECT count(*)::int AS pieces FROM parcels_stage`;

  return {
    repaired: repaired.count,
    skippedPlaceholderIds: skipped.count,
    skippedEmpty: empty.count,
    mergedPieces: pieces - inserted.count,
    inserted: inserted.count,
  };
}

/** Loads utilities through a staging table, like parcels, to repair and filter them. */
async function loadUtilities(tx: SQL, features: UtilityFeature[]): Promise<Stats> {
  await tx`
    CREATE TEMP TABLE utilities_stage (
      osm_id text, kind text, name text, operator text, substance text,
      location text, voltage text, tags jsonb, geom geometry
    ) ON COMMIT DROP
  `;
  const keys = ['osmId', 'kind', 'name', 'operator', 'substance', 'location', 'voltage', 'tags'];
  for (const batch of batches(features as unknown as Feature[], keys)) {
    await tx`
      INSERT INTO utilities_stage (osm_id, kind, name, operator, substance, location, voltage, tags, geom)
      SELECT f->>'osmId', f->>'kind', f->>'name', f->>'operator', f->>'substance',
             f->>'location', f->>'voltage', coalesce(f->'tags', '{}'::jsonb),
             ST_Force2D(ST_GeomFromGeoJSON(f->'g'))
      FROM jsonb_array_elements(${batch}::text::jsonb) AS f
    `;
  }

  // Substation outlines can be invalid polygons, like parcels; ST_MakeValid fixes them, and
  // ST_CollectionExtract(..., 3) keeps the polygon parts. Lines can't be repaired that way: a
  // line that isn't valid (fewer than two distinct points) is dropped below instead.
  const repaired = await tx`
    UPDATE utilities_stage SET geom = ST_CollectionExtract(ST_MakeValid(geom), 3)
    WHERE NOT ST_IsValid(geom) AND ST_Dimension(geom) = 2
  `;
  const invalid = await tx`DELETE FROM utilities_stage WHERE NOT ST_IsValid(geom)`;
  const empty = await tx`DELETE FROM utilities_stage WHERE ST_IsEmpty(geom)`;

  // One row per OSM object. osmtogeojson already returns each object once, so this should
  // insert everything; if it ever doesn't, the difference shows up as "duplicates".
  const inserted = await tx`
    INSERT INTO utilities (osm_id, kind, name, operator, substance, location, voltage, tags, geom)
    SELECT DISTINCT ON (osm_id) osm_id, kind, name, operator, substance, location, voltage, tags, geom
    FROM utilities_stage
    ORDER BY osm_id
  `;
  const [{ staged }] = await tx`SELECT count(*)::int AS staged FROM utilities_stage`;

  return {
    repaired: repaired.count,
    skippedInvalid: invalid.count,
    skippedEmpty: empty.count,
    duplicates: staged - inserted.count,
    inserted: inserted.count,
  };
}

async function main(): Promise<void> {
  const refresh = process.argv.includes('--refresh');

  await mkdir(DATA_DIR, { recursive: true });
  await download(STREETS_URL, STREETS_FILE, refresh);
  await download(PARCELS_URL, PARCELS_ZIP, refresh);
  if (refresh || !(await Bun.file(PARCELS_FILE).exists())) await unzip(PARCELS_ZIP, DATA_DIR);

  const utilities = await fetchUtilities(refresh);

  const streets = await readFeatures(STREETS_FILE);
  const parcels = await readFeatures(PARCELS_FILE);
  console.log(
    `Read ${streets.length} street segments, ${parcels.length} parcel features and ${utilities.length} utilities.`,
  );

  const started = performance.now();
  const [parcelStats, utilityStats] = await sql.begin(async (tx) => {
    await tx`TRUNCATE street_segments, parcels, utilities`;
    await loadStreets(tx, streets);
    return [await loadParcels(tx, parcels), await loadUtilities(tx, utilities)];
  });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);

  // Refresh planner statistics so EXPLAIN reflects the real row counts.
  await sql`ANALYZE street_segments`;
  await sql`ANALYZE parcels`;
  await sql`ANALYZE utilities`;

  const [counts] = await sql`
    SELECT (SELECT count(*) FROM street_segments)::int AS street_segments,
           (SELECT count(*) FROM parcels)::int         AS parcels,
           (SELECT count(*) FROM utilities)::int       AS utilities
  `;
  console.log(`Loaded in ${seconds}s:`, counts);
  console.log('Parcel cleanup:', parcelStats);
  console.log('Utility cleanup:', utilityStats);
  const byKind = await sql`
    SELECT kind, count(*)::int AS n,
           string_agg(DISTINCT GeometryType(geom), ', ') AS geometry
    FROM utilities GROUP BY kind ORDER BY n DESC
  `;
  console.log('Utilities by kind:');
  for (const { kind, n, geometry } of byKind) console.log(`  ${kind.padEnd(17)} ${String(n).padStart(4)}  ${geometry}`);
}

try {
  await main();
} catch (err) {
  console.error('Seed failed:', err);
  process.exitCode = 1;
} finally {
  await sql.close();
}
