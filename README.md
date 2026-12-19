# Boston Site GIS

A portfolio project for practicing spatial data work end to end: **PostgreSQL + PostGIS** for
storage and spatial queries, **GeoJSON** as the interchange format, a **TypeScript REST API on
Bun**, and a **React + Tailwind + Mapbox GL** front end. It loads Boston's open street-centerline
and parcel data and answers questions like *"which parcels are within 50 m of this street?"*

## Roadmap

1. ✅ Repo and PostGIS database in Docker
2. ✅ Migration: PostGIS extension, streets and parcels tables, spatial and B-tree indexes
3. ✅ Seed script: load Boston open data GeoJSON with `ST_GeomFromGeoJSON`
4. ⬜ Bun REST API returning GeoJSON, including parcels near a street (distances in meters, parameterized queries)
5. ⬜ React + TypeScript + Tailwind + Mapbox GL front end (Mapbox token kept out of Git)
6. ⬜ `EXPLAIN ANALYZE` and query tuning

## Layout

```
boston-site-gis/
├── server/                  API, database and data scripts
│   ├── docker-compose.yaml  PostGIS 17-3.5 container
│   ├── .env.example         template for server/.env (committed)
│   ├── .env                 real credentials (git-ignored)
│   ├── data/                downloaded GeoJSON (git-ignored; fetched by the seed)
│   ├── migrations/          SQL migrations, applied in filename order
│   ├── src/
│   │   ├── db.ts            shared Postgres client (Bun.SQL)
│   │   └── scripts/
│   │       ├── migrate.ts   migration runner
│   │       └── seed.ts      downloads and loads Boston open data
│   ├── tsconfig.json
│   └── package.json         scripts
└── README.md
```

## Prerequisites

- Docker Desktop (the `postgis/postgis` image is amd64-only; Docker Desktop emulates it on Apple Silicon)
- [Bun](https://bun.sh) 1.2 or later
- `unzip` (preinstalled on macOS and most Linux distributions; the parcels download is a zip)

## Setup

```sh
cd server
cp .env.example .env   # then replace both "change-me" values with the same password
bun run db:up          # starts PostGIS and waits until it is healthy
bun run migrate        # creates the tables and indexes
bun run seed           # downloads Boston open data (~50 MB) and loads it
bun run db:psql        # opens psql in the boston_site_gis database
```

## Scripts (run in `server/`)

| Script            | What it does                                                         |
| ----------------- | -------------------------------------------------------------------- |
| `bun run db:up`   | Start the database container and wait for its health check to pass   |
| `bun run db:down` | Stop and remove the container (data stays in the `pgdata` volume)    |
| `bun run db:psql` | Open `psql` in the container; extra args pass through, e.g. `-c "select 1"` |
| `bun run migrate` | Apply pending `migrations/*.sql` files, each in its own transaction   |
| `bun run seed`    | Download the GeoJSON into `data/` (cached) and replace both tables' contents |
| `bun run seed --refresh` | Same, but download the files again first                      |
| `bun run typecheck` | Type-check `src/` with `tsc` (Bun itself runs `.ts` without a build step) |

To wipe the database completely: `docker compose down -v` (deletes the volume).

Bun loads `server/.env` automatically, so scripts need no `--env-file` flag.

## Data model

Both tables store geometry in WGS84 longitude/latitude (**SRID 4326**), the coordinate system
GeoJSON uses, so data goes in with `ST_GeomFromGeoJSON` and comes out with `ST_AsGeoJSON` without
reprojecting. The column types (`geometry(MultiPolygon, 4326)` etc.) reject any other geometry type
or SRID.

| Table             | Rows (approx.) | Source (data.boston.gov)              | Key                           |
| ----------------- | -------------- | ------------------------------------- | ----------------------------- |
| `street_segments` | 19,400         | Boston Street Segments (SAM System)   | `segment_id`; `street_id` groups the segments of one street |
| `parcels`         | 98,500         | Parcels (2025)                        | `parcel_id` (the city's PID)  |

Indexes and the queries they serve:

| Index                                        | Type   | Serves                                              |
| -------------------------------------------- | ------ | --------------------------------------------------- |
| `street_segments_geom_gist`, `parcels_geom_gist` | GiST | Spatial filters (`ST_DWithin`, `ST_Intersects`, bounding-box `&&`) |
| `street_segments_geog_gist`, `parcels_geog_gist` | GiST on `(geom::geography)` | Distances in meters: `ST_DWithin(a.geom::geography, b.geom::geography, m)` |
| `street_segments_street_id_idx`              | B-tree | Fetching all segments of the picked street          |
| `street_segments_name_prefix_idx`            | B-tree (`text_pattern_ops`) | Street search: `lower(full_name) LIKE 'wash%'` |
| primary keys                                 | B-tree | Lookups by `segment_id` / `parcel_id`               |

`parcels.poly_type` is deliberately not indexed: 98,508 of 98,510 rows are `FEE`.
Distances in meters come from casting to `geography`. The plain `geom` GiST indexes cannot serve
those predicates, so migration 002 adds GiST indexes on the cast; see [Query tuning](#query-tuning).

## Loading the data

`bun run seed` downloads two GeoJSON files from data.boston.gov into `server/data/` and loads them
in a single transaction, so re-running it replaces the data and readers never see a half-loaded
state. TypeScript only reads the files and sends features in batches of 1,000, each batch as one
bound JSON parameter. SQL does the rest: `jsonb_array_elements` turns the batch into rows and
`ST_GeomFromGeoJSON` builds each geometry. Afterwards the script runs `ANALYZE` so the query
planner has accurate statistics.

Cleanup applied on the way in (counts from the 2025 files):

| Source quirk | Handling |
| ------------ | -------- |
| Unnamed ramps and connectors have `street_id = -1` (454 segments) | Stored as `NULL`, so they don't group into one fake "street" |
| Street names come in parts (`N`, `Washington`, `ST`) | Joined into `full_name` (`N Washington St`); only the type is title-cased, so names like McClellan keep their case |
| Parcel placeholder IDs: `MASSGIS` (296 right-of-way, rail and water polygons) and `ISLAND` (18) | Skipped: not parcels, and a street's own right-of-way would otherwise match "parcels near this street" |
| Some parcels are split across several features (5 IDs, 7 extra pieces) | Merged per `parcel_id` with `ST_Union` into one MultiPolygon |
| Invalid polygons (20) | Repaired with `ST_MakeValid`, keeping only the polygon parts |

Result: 19,441 street segments (5,069 named streets) and 98,508 parcels. One name can belong to
several streets: there are five separate `Washington St`s, so the app identifies streets by
`street_id`, not by name.

## Query tuning

Measured with `EXPLAIN (ANALYZE, BUFFERS)` on the seeded data. The database runs under Docker
Desktop's amd64 emulation on Apple Silicon, so absolute times are slower than on native hardware;
compare the before and after numbers, not the totals. Each "before" run drops the index inside a
transaction and rolls back afterwards. Plans below are trimmed (costs and buffer counts removed).

Both indexes are created in [`002_geography_indexes.sql`](server/migrations/002_geography_indexes.sql).

### Why the geometry indexes don't help

Distances in meters need `geography`, so queries compare `geom::geography`. The GiST indexes from
001 index `geom`, a different expression, so the planner can't use them for this predicate. An
expression index on exactly `(geom::geography)` can, as long as queries write the cast the same way.

### Parcels near a street: `parcels_geog_gist`

```sql
SELECT count(*)
FROM parcels p
JOIN street_segments s ON lower(s.full_name) = 'boylston st'
WHERE ST_DWithin(p.geom::geography, s.geom::geography, 25);
```

| Index                         | Execution time | What the plan does |
| ----------------------------- | -------------- | ------------------ |
| None on `geom::geography`     | **84,810 ms**  | Scans every parcel. For each of the 98,508 parcels it fetches Boylston's 75 segments again and computes the exact distance: about 7.4 million geography distance checks |
| `parcels_geog_gist`           | **81 ms**      | Fetches the 75 segments once. For each segment it searches the index for parcels whose bounding boxes fall within 25 m, then runs the exact check on about 15 candidates |

About 1,000 times faster. Before:

```
Finalize Aggregate (actual time=84667.449..84681.152 rows=1 loops=1)
  ->  Gather  Workers Launched: 2
        ->  Nested Loop (actual time=1155.721..84537.760 rows=221 loops=3)
              Join Filter: st_dwithin((p.geom)::geography, (s.geom)::geography, '25'::double precision, true)
              Rows Removed by Join Filter: 2462479
              ->  Parallel Seq Scan on parcels p (actual rows=32836 loops=3)
              ->  Bitmap Heap Scan on street_segments s (actual rows=75 loops=98508)
                    Recheck Cond: (lower(full_name) = 'boylston st'::text)
Execution Time: 84810.463 ms
```

After:

```
Aggregate (actual time=81.259..81.260 rows=1 loops=1)
  ->  Nested Loop (actual time=1.249..81.179 rows=664 loops=1)
        ->  Bitmap Heap Scan on street_segments s (actual rows=75 loops=1)
              Recheck Cond: (lower(full_name) = 'boylston st'::text)
        ->  Index Scan using parcels_geog_gist on parcels p (actual time=0.429..1.076 rows=9 loops=75)
              Index Cond: ((geom)::geography && _st_expand((s.geom)::geography, '25'::double precision))
              Filter: st_dwithin((geom)::geography, (s.geom)::geography, '25'::double precision, true)
              Rows Removed by Filter: 6
Execution Time: 81.336 ms
```

Two things this query gets wrong, for the API to fix (it's only the benchmark here):

- `count(*)` counts parcel-segment pairs (664), not parcels (321). A parcel near two segments
  counts twice. The API should use `EXISTS` or `DISTINCT`.
- `'boylston st'` matches two separate streets (two `street_id`s). The API selects by `street_id`.

**Merging the street first is slower.** A variant that merges the street's segments into one
shape with `ST_Union`, then runs one distance check per parcel, took 7,877 ms without the index
and **1,980 ms** with it. The index only compares bounding boxes. One box around a whole street
is large: 14,459 parcels passed it, and each then needed an exact distance check against the
merged shape. The per-segment boxes are small and fit the street closely, so the query above
keeps one check per segment.

### Street segments near a parcel: `street_segments_geog_gist`

```sql
SELECT count(*)
FROM street_segments s
JOIN parcels p ON p.parcel_id = '1601325000'
WHERE ST_DWithin(s.geom::geography, p.geom::geography, 50);
```

| Index                         | Execution time | What the plan does |
| ----------------------------- | -------------- | ------------------ |
| None on `geom::geography`     | **472 ms**     | Scans all 19,441 segments and checks the distance of each one; 19,433 are filtered out |
| `street_segments_geog_gist`   | **1.9 ms**     | Bitmap index scan: 10 segments pass the box check, 8 within 50 m |

Times are from a second, warm run. The first run took 770 ms, mostly JIT compilation and cold
caches. The parcels-near-a-street query doesn't use this index, because it selects its segments
by name.

## Ports

This project runs alongside [jobsite-twin](../jobsite-twin), so it avoids that project's ports:

| Service    | boston-site-gis | jobsite-twin |
| ---------- | --------------- | ------------ |
| PostgreSQL | 5433            | 5432         |
| REST API   | 4001            | 4000         |

The Compose file also sets `name: boston-site-gis`. Without it, Compose would name the project
after its folder (`server`), the same as jobsite-twin's, and the two would share a container
and data volume.
