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
| `street_segments_street_id_idx`              | B-tree | Fetching all segments of the picked street          |
| `street_segments_name_prefix_idx`            | B-tree (`text_pattern_ops`) | Street search: `lower(full_name) LIKE 'wash%'` |
| primary keys                                 | B-tree | Lookups by `segment_id` / `parcel_id`               |

`parcels.poly_type` is deliberately not indexed: 98,508 of 98,510 rows are `FEE`.
Distances in meters come from casting to `geography`, which the GiST indexes above cannot serve;
Step 6 measures that with `EXPLAIN ANALYZE` and adds the index that fixes it.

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

## Ports

This project runs alongside [jobsite-twin](../jobsite-twin), so it avoids that project's ports:

| Service    | boston-site-gis | jobsite-twin |
| ---------- | --------------- | ------------ |
| PostgreSQL | 5433            | 5432         |
| REST API   | 4001            | 4000         |

The Compose file also sets `name: boston-site-gis`. Without it, Compose would name the project
after its folder (`server`), the same as jobsite-twin's, and the two would share a container
and data volume.
