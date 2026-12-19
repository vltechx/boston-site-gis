# Boston Site GIS

A portfolio project for practicing spatial data work end to end: **PostgreSQL + PostGIS** for
storage and spatial queries, **GeoJSON** as the interchange format, a **TypeScript REST API on
Bun**, and a **React + Tailwind + Mapbox GL** front end. It loads Boston's open street-centerline
and parcel data and answers questions like *"which parcels are within 50 m of this street?"*

## Roadmap

1. ✅ Repo and PostGIS database in Docker
2. ✅ Migration: PostGIS extension, streets and parcels tables, spatial and B-tree indexes
3. ⬜ Seed script: load Boston open data GeoJSON with `ST_GeomFromGeoJSON`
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
│   ├── migrations/          SQL migrations, applied in filename order
│   ├── src/
│   │   ├── db.ts            shared Postgres client (Bun.SQL)
│   │   └── scripts/
│   │       └── migrate.ts   migration runner
│   ├── tsconfig.json
│   └── package.json         scripts
└── README.md
```

## Prerequisites

- Docker Desktop (the `postgis/postgis` image is amd64-only; Docker Desktop emulates it on Apple Silicon)
- [Bun](https://bun.sh) 1.2 or later

## Setup

```sh
cd server
cp .env.example .env   # then replace both "change-me" values with the same password
bun run db:up          # starts PostGIS and waits until it is healthy
bun run db:psql        # opens psql in the boston_site_gis database
```

## Scripts (run in `server/`)

| Script            | What it does                                                         |
| ----------------- | -------------------------------------------------------------------- |
| `bun run db:up`   | Start the database container and wait for its health check to pass   |
| `bun run db:down` | Stop and remove the container (data stays in the `pgdata` volume)    |
| `bun run db:psql` | Open `psql` in the container; extra args pass through, e.g. `-c "select 1"` |
| `bun run migrate` | Apply pending `migrations/*.sql` files, each in its own transaction   |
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

## Ports

This project runs alongside [jobsite-twin](../jobsite-twin), so it avoids that project's ports:

| Service    | boston-site-gis | jobsite-twin |
| ---------- | --------------- | ------------ |
| PostgreSQL | 5433            | 5432         |
| REST API   | 4001            | 4000         |

The Compose file also sets `name: boston-site-gis`. Without it, Compose would name the project
after its folder (`server`), the same as jobsite-twin's, and the two would share a container
and data volume.
