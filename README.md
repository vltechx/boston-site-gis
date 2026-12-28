# Boston Site GIS

Boston's streets, parcels and utilities, for people and for AI.

A portfolio project for practicing spatial data work end to end: **PostgreSQL + PostGIS** for
storage and spatial queries, **GeoJSON** as the interchange format, a **TypeScript REST API on
Bun**, a **React + Tailwind + Mapbox GL** front end, and an **MCP server** so an AI assistant can
ask the same questions in plain English. It loads Boston's open street-centerline and parcel data,
plus power lines, cables, pipelines and substations from OpenStreetMap, and answers questions like
*"which parcels are within 50 m of this street?"* and *"which mapped utilities run under or cross
it?"*

> **Prototype.** A personal learning project, not a product: no support, no uptime promise, and
> the data is incomplete. OpenStreetMap maps few buried pipes, so an empty result means "nothing
> mapped", not "nothing there". Never use it to plan digging: call Dig Safe (811). See
> [Data sources and licenses](#data-sources-and-licenses).

**Live demo: [bostongis.vipin.lambat.org](https://bostongis.vipin.lambat.org)**. The first request
after a quiet spell takes a few seconds while the database and API wake up.

![Boston Site GIS: Boylston St around Massachusetts Ave, drawn as a blue line, with the 28 parcels within 10 m of it shaded orange and the OpenStreetMap utilities within 100 m on top. A dashed pink 115 kV underground power cable runs along the street with a yellow "runs along" halo and is selected (outlined in dark); the MBTA's small substation and the larger Scotia Street substation are violet areas nearby. The side panel shows parcels at 10 m, Utilities on at 100 m with "9 utilities within 100 m: 4 run along the street" and a legend; the cable's card shows "Runs along the street (1578 m within 5 m of the centerline)", Eversource, 115 kV, underground. The map corner credits "Utilities © OpenStreetMap contributors (ODbL)"](docs/images/hero.png)

## See it

Ask Claude about a street, through the MCP server, and it answers with a map picture and a link
to the live site. There, search for a street and pick it: the map flies to it and shades the
parcels within the chosen distance. Switch on Utilities to check what OpenStreetMap maps near the
street: power lines, underground cables, pipelines and substations, with the ones that run along
or cross the street highlighted. Click a parcel or a utility for its details:

![Demo: in Claude, with the hosted server added as a custom connector, the prompt "Show me a map of Boylston St in Boston with the parcels and utilities within 10 m, and give me a link to explore it live". Claude uses Boston Site GIS and replies with a map picture of Boylston St: the street in blue, the 28 parcels within 10 m in orange, cables that run along the street in yellow and nearby lines in violet, with a legend and the OpenStreetMap and Mapbox credit. The picture opens large in a side panel and full screen, then the link opens the live site zoomed to Boylston St with the parcel slider at 10 m. Utilities are switched on and stepped from 10 to 50 m (8 utilities, 4 run along the street). The map zooms in around Massachusetts Ave: clicking the Carver Street - Scotia - Brighton 115 kV cable opens its card (runs along the street for 1,578 m, Eversource, underground), then clicking the MBTA substation opens its card. Dragging the parcel slider to 50 m raises the count to 229. Typing "beacon st" and picking Beacon St (Boston, Brighton) flies the map there, with 716 parcels and 4 utilities within 50 m: 1 runs along the street and 3 cross it, in red](docs/images/demo.gif)

The demo joins a screen recording of Claude with a recording of the live site made by a script. The
still image above is made by a Playwright script, [web/e2e/screenshots.docs.ts](web/e2e/screenshots.docs.ts):
with the database (seeded, utilities included), API and Vite running, `cd web && bun run screenshots`
(needs Google Chrome). It waits for the map's tiles, parcels and utilities to finish drawing before
the capture.

## Tech stack

- **Languages:** TypeScript (strict), SQL
- **Database:** PostgreSQL 17 + PostGIS 3.5 in Docker Compose; plain-SQL migrations with a small runner; GiST and geography expression indexes
- **Backend:** Bun, a `Bun.serve` REST API, `Bun.SQL` with parameterized queries, GeoJSON built in PostGIS
- **Frontend:** React 19 + Vite, Tailwind CSS v4, Mapbox GL JS
- **Data:** Boston open data (streets and parcels from data.boston.gov); utilities from OpenStreetMap through the Overpass API, converted with osmtogeojson
- **AI integration:** MCP server on the official TypeScript MCP SDK, over stdio locally and stateless Streamable HTTP when hosted, with zod-typed, read-only tools
- **Hosting (see [DEPLOY.md](DEPLOY.md)):** Vercel (front end), AWS Lambda container image with the Lambda Web Adapter and a public Function URL (API + MCP, AWS SAM), Neon (Postgres + PostGIS); guarded by a rate limit, daily caps (DynamoDB), CORS, an off switch, a read-only database role and a concurrency cap
- **Testing tools:** `bun test` (API integration tests, MCP server tests), `tsc`, Playwright (demo images)

## Roadmap

1. ✅ Repo and PostGIS database in Docker
2. ✅ Migration: PostGIS extension, streets and parcels tables, spatial and B-tree indexes
3. ✅ Seed script: load Boston open data GeoJSON with `ST_GeomFromGeoJSON`
4. ✅ Bun REST API returning GeoJSON, including parcels near a street (distances in meters, parameterized queries)
5. ✅ React + TypeScript + Tailwind + Mapbox GL front end (Mapbox token kept out of Git)
6. ✅ `EXPLAIN ANALYZE` and query tuning
7. ✅ MCP server, so an AI assistant can ask map questions in plain English, such as *"which
   parcels are within 100 m of Boylston St?"*, answered through the API
8. ✅ Utilities layer from OpenStreetMap (power lines, cables, pipelines, substations), with a
   conflict check that flags utilities running along or crossing a street
9. ✅ Public deployment: Vercel, AWS Lambda and Neon, open to everyone and kept cheap by guards
   ([DEPLOY.md](DEPLOY.md))

## Layout

```
boston-site-gis/
├── server/                  API, database and data scripts
│   ├── docker-compose.yaml  PostGIS 17-3.5 container
│   ├── .env.example         template for server/.env (committed)
│   ├── .env                 real credentials (git-ignored)
│   ├── data/                downloaded GeoJSON and OpenStreetMap data (git-ignored; fetched by the seed)
│   ├── migrations/          SQL migrations, applied in filename order
│   ├── src/
│   │   ├── db.ts            shared Postgres client (Bun.SQL)
│   │   ├── app.ts           REST API: routes, validation and queries
│   │   ├── app.test.ts      API integration tests (bun test)
│   │   ├── guard.ts         public-hosting guards: off switch, CORS, rate limit, cache header
│   │   ├── guard.test.ts    guard and routing tests (no database needed)
│   │   ├── dailyCaps.ts     daily caps per client and in total, reset at midnight Boston time
│   │   ├── dynamoCounterStore.ts  the daily counts in DynamoDB (hosted)
│   │   ├── dailyCaps.test.ts      daily caps tests (in-memory counts, fake DynamoDB)
│   │   ├── server.ts        starts the API
│   │   ├── osm/utilities.ts the Overpass query and the OSM-to-utility conversion
│   │   └── scripts/
│   │       ├── migrate.ts   migration runner
│   │       ├── fetch-utilities.ts  fetches Boston's utilities from OpenStreetMap
│   │       └── seed.ts      downloads and loads Boston open data and the utilities
│   ├── tsconfig.json
│   └── package.json         scripts
├── web/                     React front end (Vite)
│   ├── .env.example         template for web/.env.local (committed)
│   ├── .env.local           Mapbox token (git-ignored)
│   ├── vite.config.ts       React and Tailwind plugins, /api proxy, chunk-size limit
│   ├── vercel.json          Vercel build settings (Bun, Vite, dist)
│   ├── playwright.config.ts Playwright, only for the README images
│   ├── e2e/                 screenshots.docs.ts (makes docs/images/hero.png) and its preflight checks
│   ├── index.html
│   ├── src/
│   │   ├── main.tsx         mounts <App /> in StrictMode
│   │   ├── App.tsx          page layout and app state (selected street, distances, utilities, selection)
│   │   ├── mapLink.ts       reads ?street=<id>&radius=<m> links into the map
│   │   ├── api/             fetch wrapper and the API's response types
│   │   ├── hooks/           data hooks: debounce, street search, generic GET query, …
│   │   ├── components/      panels: search box, street card, distance slider, utilities, details cards
│   │   ├── map/             MapContext, the Mapbox layer components (street, parcels, utilities), map clicks
│   │   └── format.ts        length, area and distance formatting
│   ├── tsconfig.json
│   └── package.json         scripts
├── mcp/                     MCP server for AI assistants (stdio locally, HTTP when hosted)
│   ├── src/
│   │   ├── index.ts         starts the server on stdio
│   │   ├── http.ts          the same server over stateless Streamable HTTP (mounted at /mcp when hosted)
│   │   ├── server.ts        the six tools, their schemas and descriptions
│   │   ├── api.ts           client for the REST API
│   │   ├── snapshot.ts      map_snapshot's Static Images request: frame, clipping, simplification, URL budget
│   │   ├── legend.ts        the legend strip under the picture (a 5x7 pixel font, pngjs)
│   │   ├── scripts/check-mapbox-token.ts  checks a token with one small Static Images request
│   │   ├── testing.ts       test fakes: a street with parcels and utilities, a fake Mapbox
│   │   ├── server.test.ts   tests through an MCP client (fake API, real API, stdio)
│   │   ├── snapshot.test.ts tests of the map picture (fake Mapbox, no token)
│   │   └── http.test.ts     tests of the HTTP transport (fake API)
│   ├── tsconfig.json
│   └── package.json         scripts
├── deploy/                  hosting: Lambda Dockerfile, AWS SAM template, read-only database role,
│                            scripts that set the database URL and the Mapbox token on the stack
├── DEPLOY.md                step-by-step deployment to Neon, AWS Lambda and Vercel
├── .mcp.json                registers the MCP server with Claude Code for this repo
├── docs/images/             README screenshot and demo GIF
├── LICENSE                  MIT
└── README.md
```

## Prerequisites

- Docker Desktop (the `postgis/postgis` image is amd64-only; Docker Desktop emulates it on Apple Silicon)
- [Bun](https://bun.sh) 1.2 or later
- `unzip` (preinstalled on macOS and most Linux distributions; the parcels download is a zip)
- A free [Mapbox](https://account.mapbox.com/) account, for a public access token (`pk.…`)
- Only to regenerate the README's still image: Google Chrome

## Setup

```sh
cd server
cp .env.example .env   # then replace both "change-me" values with the same password
bun run db:up          # starts PostGIS and waits until it is healthy
bun run migrate        # creates the tables and indexes
bun run seed           # downloads Boston open data (~50 MB) and OpenStreetMap utilities, and loads them
bun run dev            # starts the API on http://127.0.0.1:4001
bun run db:psql        # opens psql in the boston_site_gis database
```

Then, in a second terminal, the web app:

```sh
cd web
cp .env.example .env.local   # then set VITE_MAPBOX_TOKEN to your public token
bun install
bun run dev                  # opens on http://localhost:5173; /api goes to the API
```

And for the AI assistant, the MCP server (see [MCP server](#mcp-server) for connecting it):

```sh
cd mcp
bun install
bun test                     # checks the tools, against the API too when it is running
```

## Scripts

In `server/`:

| Script            | What it does                                                         |
| ----------------- | -------------------------------------------------------------------- |
| `bun run db:up`   | Start the database container and wait for its health check to pass   |
| `bun run db:down` | Stop and remove the container (data stays in the `pgdata` volume)    |
| `bun run db:psql` | Open `psql` in the container; extra args pass through, e.g. `-c "select 1"` |
| `bun run migrate` | Apply pending `migrations/*.sql` files, each in its own transaction   |
| `bun run seed`    | Download the GeoJSON and OpenStreetMap data into `data/` (cached) and replace all three tables' contents |
| `bun run seed --refresh` | Same, but download everything again first (one Overpass request included) |
| `bun run fetch:utilities` | Fetch Boston's utilities from OpenStreetMap only (cached; `--refresh` asks Overpass again) and print the coverage |
| `bun run dev`     | Start the API and restart it when files change                       |
| `bun run start`   | Start the API without watching files                                 |
| `bun test`        | Run the API integration tests (needs the database running and seeded) |
| `bun run typecheck` | Type-check `src/` with `tsc` (Bun itself runs `.ts` without a build step) |

In `web/`:

| Script              | What it does                                                        |
| ------------------- | ------------------------------------------------------------------- |
| `bun run dev`       | Start the Vite dev server on port 5173 with hot reload               |
| `bun run build`     | Type-check, then build the static site into `web/dist/`              |
| `bun run preview`   | Serve the built `dist/` locally                                      |
| `bun run typecheck` | Type-check `src/` and `e2e/` with `tsc` (Vite strips types without checking them) |
| `bun run screenshots` | Remake `docs/images/hero.png` (needs the database, API and Vite running) |

In `mcp/`:

| Script              | What it does                                                        |
| ------------------- | ------------------------------------------------------------------- |
| `bun run start`     | Start the MCP server on stdio (an MCP client normally starts it)    |
| `bun test`          | Test the tools through an MCP client; the real-API tests run when the API is up |
| `bun run typecheck` | Type-check `src/` with `tsc`                                         |

To wipe the database completely: `docker compose down -v` (deletes the volume).

Bun loads `server/.env` automatically, so scripts need no `--env-file` flag.

## Data model

All tables store geometry in WGS84 longitude/latitude (**SRID 4326**), the coordinate system
GeoJSON uses, so data goes in with `ST_GeomFromGeoJSON` and comes out with `ST_AsGeoJSON` without
reprojecting. The column types (`geometry(MultiPolygon, 4326)` etc.) reject any other geometry type
or SRID.

| Table             | Rows (approx.) | Source (data.boston.gov)              | Key                           |
| ----------------- | -------------- | ------------------------------------- | ----------------------------- |
| `street_segments` | 19,400         | Boston Street Segments (SAM System)   | `segment_id`; `street_id` groups the segments of one street |
| `parcels`         | 98,500         | Parcels (2025)                        | `parcel_id` (the city's PID)  |
| `utilities`       | 257            | OpenStreetMap (not data.boston.gov), see [Utilities from OpenStreetMap](#utilities-from-openstreetmap) | `osm_id`, e.g. `way/671168972` |

Indexes and the queries they serve:

| Index                                        | Type   | Serves                                              |
| -------------------------------------------- | ------ | --------------------------------------------------- |
| `street_segments_geom_gist`, `parcels_geom_gist` | GiST | Spatial filters (`ST_DWithin`, `ST_Intersects`, bounding-box `&&`) |
| `street_segments_geog_gist`, `parcels_geog_gist`, `utilities_geog_gist` | GiST on `(geom::geography)` | Distances in meters: `ST_DWithin(a.geom::geography, b.geom::geography, m)` |
| `utilities_geom_gist`                        | GiST   | Spatial filters on utilities                         |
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

## Utilities from OpenStreetMap

The `utilities` table holds Boston's power lines, minor power lines, power cables, pipelines and
substations as mapped in [OpenStreetMap](https://www.openstreetmap.org) (OSM). The data is
© OpenStreetMap contributors, available under the
[Open Database License (ODbL)](https://www.openstreetmap.org/copyright). The map credits it
whenever the utilities layer is on.

**Fetching.** `bun run fetch:utilities` (also run by the seed) sends one query to the
[Overpass API](https://overpass-api.de) for utilities inside the City of Boston's boundary,
found by its Wikidata ID (Q100), not its name, since many places are called Boston. It saves the
raw result in `server/data/` and reuses it unless you pass `--refresh`. Overpass is a free,
shared service, so the script never retries on its own and reports timeouts, rate limits (HTTP
429) and overloads (HTTP 504) with what to do. [osmtogeojson](https://github.com/tyrasd/osmtogeojson)
turns the result into GeoJSON. Tags OSM leaves out stay empty: nothing is inferred.

**Coverage.** What OSM has for Boston (December 2026 download):

| Kind | Count | Length | Notes |
| ---- | ----- | ------ | ----- |
| Power lines (overhead by OSM's definition) | 123 | 27.3 km | operator and voltage on all; Eversource except one (MassDOT) |
| Minor power lines | 4 | 0.6 km | |
| Power cables | 82 | 132.5 km | 79 underground, 3 underwater; Eversource transmission cables |
| Pipelines | **2** | 6.0 km | the MWRA's Sudbury Aqueduct (water), and one 30 m pipe with no substance tag |
| Substations | 46 | – | all mapped as areas |

The electrical transmission network is mapped well. **Gas, water and sewer distribution networks
are almost absent**: two pipelines for a whole city. So an empty result means "nothing mapped",
not "nothing there", and the app, the API tests and the MCP tool all say so. 436 of Boston's
5,069 named streets have a mapped utility within 10 m; 261 are touched or crossed by one. Lines
that cross the city boundary are kept whole, so some data reaches beyond Boston.

**How a utility relates to a street.** `/api/streets/{streetId}/utilities` classifies each
utility it finds:

- **`runs_along`**: a continuous stretch of more than 30 m lies within 5 m of the street's
  centerline, like a cable under the roadway;
- **`crosses`**: otherwise touches or crosses the centerline;
- **`nearby`**: neither.

The street's segments are merged into one line in Massachusetts State Plane (EPSG:26986, meters)
and widened into a 5 m band on each side (`ST_Buffer`). For each nearby line, `ST_Intersection`
with the band, `ST_LineMerge` and `ST_Dump` give its separate stretches inside the band, and the
longest one counts (`alongStreetM`). The longest stretch, not the total: a cable crossing Beacon
St twice has two 16 m stretches, and is a crossing, not a run along the street. A crossing at a
shallow angle also spends a while in the band (10 m ÷ sin(angle)): the Sudbury Aqueduct crosses
Beacon St at about 16°, so 37 m of it lies under the roadway and it counts as running along.
Substations are areas, so they can only cross or be nearby.

## API

`bun run dev` starts the API on <http://127.0.0.1:4001> and restarts it when files change.
Like the database, it listens on localhost only. All endpoints are `GET`.

| Endpoint | Returns |
| -------- | ------- |
| `/api/health` | `{"status":"ok","postgis":"3.5.2"}` |
| `/api/streets?q=boylston&limit=20` | Streets whose name starts with `q` (2–100 characters, case-insensitive), one per `street_id`: `[{ streetId, name, neighborhoods, segmentCount, lengthM }]`. `limit` is 1–50, default 20 |
| `/api/streets/{streetId}` | The street's segments: a GeoJSON FeatureCollection of MultiLineStrings, with a `bbox` for fitting the map to the street |
| `/api/streets/{streetId}/parcels?distance=50` | Parcels within `distance` meters (default 50, at most 200) of any segment of the street, nearest first: a FeatureCollection of MultiPolygons with properties `parcelId`, `locId` and `distanceM` |
| `/api/parcels/{parcelId}` | One parcel (10-digit PID) as a Feature, with `areaM2` |
| `/api/streets/{streetId}/utilities?distance=10` | OpenStreetMap utilities within `distance` meters (default 10, at most 100) of the street, nearest first: a FeatureCollection with properties `osmId`, `kind`, `name`, `operator`, `substance`, `location`, `voltage`, all OSM `tags`, `distanceM`, `relation` (`runs_along`, `crosses` or `nearby`) and `alongStreetM`. An empty collection when nothing is mapped nearby |

Errors are JSON `{"error": "..."}`: 400 for invalid input, 404 for an unknown street, parcel or
path, and 500 for anything else (details are logged on the server, not sent to the client).

```sh
curl 'http://127.0.0.1:4001/api/streets?q=boylston%20st'
# [{"streetId":504,"name":"Boylston St","neighborhoods":["Boston"],"segmentCount":58,"lengthM":4434},
#  {"streetId":505,"name":"Boylston St","neighborhoods":["Jamaica Plain"],"segmentCount":17,"lengthM":1205}]

curl 'http://127.0.0.1:4001/api/streets/504/parcels?distance=25'
# {"type":"FeatureCollection","features":[{"type":"Feature","id":"0504175000","geometry":{...},
#   "properties":{"parcelId":"0504175000","locId":"F_765225_2949395","distanceM":0.0}}, ...]}
#   (168 parcels)
```

How it works:

- **Parameterized queries.** Every query uses Bun.SQL's tagged template, so request values are
  sent as bound parameters, never as SQL text. The street search also escapes `%` and `_`, so a
  search for `%` matches a literal `%` instead of every street.
- **Distances in meters** use `geography`, measured on the WGS84 spheroid: `ST_DWithin` selects
  the parcels and `ST_Distance` gives `distanceM`. A parcel near several segments appears once,
  with its distance to the nearest one. The query checks `parcels_geog_gist` once per segment;
  see [Query tuning](#query-tuning) for why.
- **GeoJSON is built in Postgres** with `ST_AsGeoJSON` and `json_build_object`, and sent on as
  text without being parsed in JavaScript. Coordinates are rounded to 6 decimal places (about
  0.1 m).
- **Responses are gzipped** when the client accepts it. The largest possible response, parcels
  within 200 m of Commonwealth Ave (24 km long, 2,874 parcels), is 1.3 MB, or 180 KB gzipped.
  That size is why the distance is capped at 200 m.
- **No CORS headers.** The web app reaches the API through the Vite dev server's proxy, so the
  browser sees a single origin.

## Web app

A full-screen Mapbox GL map of Boston with a floating panel:

1. **Search** for a street by the start of its name. Typing is debounced (250 ms) and a stale
   request is cancelled when a newer one starts, so fast typing sends one request. Each match
   shows its neighborhoods, which tell apart streets with the same name.
2. **Pick** a street: its segments are drawn and the map fits to its bounding box.
3. **Slide** the distance (10–200 m): parcels within it are drawn, darker the nearer they are,
   with a count and a legend. The request waits until the slider has rested for 300 ms.
4. **Click** a parcel for its details: distance and LOC ID from the map data at once, type and
   area from `/api/parcels/{parcelId}`.
5. **Open a link** such as `/?street=504&radius=50` (the MCP tool `map_link` makes them): the page
   opens with that street selected and the map fitted to it, the parcel slider at the radius
   (rounded to its 10 m steps), and the street's name and length from `/api/streets/{streetId}`.
   Picking another street removes the link from the address bar, so a reload doesn't go back to it.
6. **Switch on Utilities** to check what OpenStreetMap maps near the street (within 5–100 m):
   lines styled by kind (dashed for buried cables and pipelines), substations as areas, a yellow
   halo under utilities that run along the street and a red one under those that cross it, and a
   count such as *"4 utilities within 10 m: 1 runs along the street, 3 cross it"*. Click a
   utility for its kind, relation, operator, voltage, every OSM tag and a link to it on
   openstreetmap.org. Where nothing is mapped, the panel says *"No mapped utilities within 10 m
   of this street. OpenStreetMap coverage of buried utilities is limited."* Nothing is fetched
   while the layer is off.

Every request shows a loading state that keeps the previous result on screen, and an error
message if it fails (for example when the API isn't running).

How it's built:

- **Vite + React 19 + TypeScript**, styled with **Tailwind CSS 4** (the `@tailwindcss/vite`
  plugin; no config file). Bun is the package manager.
- **The Mapbox token** is read from `web/.env.local` as `VITE_MAPBOX_TOKEN` and never
  committed. It is a public token: it ships to the browser by design, so restrict it to your
  URLs in the Mapbox account. Without it the app shows how to set it instead of a map.
- **The API is reached through Vite's proxy**: requests to `/api/...` go to
  `http://127.0.0.1:4001`, which is why the API needs no CORS headers.
- **Data fetching** goes through one small hook, `useApiQuery(path)`. It re-fetches when the URL
  changes, cancels the previous request with an `AbortController`, and returns a typed
  idle/loading/success/error state. The street and parcel hooks are thin wrappers over it.
- **One owner for map clicks.** Parcels and utilities overlap, so a single `MapClicks` component
  decides what a click picked: utilities first (with a few pixels of tolerance, as lines are
  thin), then parcels. The app keeps one selection, and derives the selected item from the
  current data, so it disappears by itself when it goes out of range.
- **Map layers are React components that render nothing.** `MapView` shares the map through
  `MapContext`. `StreetLayer` and `ParcelLayer` add their Mapbox sources and layers when they
  mount, update them when their props change, and remove them when they unmount. Overlays sit
  under the basemap's labels, and parcels under the street.
- **The map is lazy-loaded.** Mapbox GL is most of the app's code, so `MapView` is loaded with
  `React.lazy` inside `<Suspense>`. The main bundle (React, the panel and the search) is about
  235 kB, or 74 kB gzipped, and renders while the map chunk downloads. The map chunk is about
  1.9 MB, or 536 kB gzipped. Mapbox GL ships as one pre-built file, so no code-splitting can
  make it smaller. Vite's chunk-size warning limit is therefore raised to 2,000 kB, just
  above it. An error boundary shows a message if the chunk fails to download, instead of
  leaving a blank page.

## MCP server

[mcp/](mcp/) is a [Model Context Protocol](https://modelcontextprotocol.io) server, so an AI
assistant such as Claude Code or Claude Desktop can answer map questions in plain English. It
calls the REST API, so the database and API must be running; it needs no database access of its
own.

| Tool | Input | Returns |
| ---- | ----- | ------- |
| `search_streets` | `name` (start of a street name), `limit` | Matching streets: `streetId`, neighborhoods, length, segment count |
| `parcels_near_street` | `streetId`, `distanceM` (up to 200), `listLimit` | Parcel count, counts within 5, 10, 25, 50 … m, and the nearest parcels |
| `get_parcel` | `parcelId` (10 digits) | LOC ID, type, area in m², center point and an OpenStreetMap link |
| `utilities_near_street` | `streetId`, `distanceM` (up to 100, default 10), `listLimit` | Counts by relation (`runs_along`, `crosses`, `nearby`) and by kind (zeros included), the nearest utilities with their relation, voltage (as tagged and in kV) and an OpenStreetMap link, a coverage note and the OSM attribution |
| `map_link` | `streetId`, `radiusM` (optional, up to 200) | A link to the live site that opens zoomed to the street, with the parcel slider at the radius (rounded to 10 m steps), and the street's name |
| `map_snapshot` | `streetId`, `radiusM` (up to 100, default 25) | A PNG (MCP image content): the street, the parcels and utilities within the radius, coloured by relation, with a legend and "© City of Boston © OpenStreetMap © Mapbox"; plus the counts, how many parcels the picture shows and a `map_link` URL |

For a long street, the map picture can't show every parcel. Its request goes to Mapbox inside a URL of at most 8,192
characters, and each parcel takes at least four corners of about 25 characters. On Boylston St at
25 m, 33 of the 168 parcels fit; `map_snapshot` keeps the largest and its reply says how many are
left out, with the link to see them all. Short streets and small radii show every parcel.

A question usually takes two or three calls. Asked *"How many land parcels are within 30 m of
Boylston St in Back Bay, and what is the area of the nearest one?"*, Claude Code called
`search_streets` ("Boylston St": one in Boston, one in Jamaica Plain), picked the Boston one,
called `parcels_near_street` (179 parcels within 30 m) and then `get_parcel` on the nearest ones.
It also pointed out that the city's data labels the whole 4.4 km street "Boston", so the count
can't be narrowed to Back Bay alone.

Asked *"If we dig on Boylston St in Boston, which utilities should we worry about?"*, Claude Code
called `search_streets` ("Boylston St": one in Boston, one in Jamaica Plain), then
`utilities_near_street` for both streets within 15 m. Shortened, it answered:

> **Boylston St (Boston, 4.4 km):** 7 Eversource underground transmission cable runs. Four run
> under the roadway itself; the longest, the Carver St – Scotia – Brighton 115 kV cable, follows
> the street for about 1,580 m. A Mystic – Carver St – Kingston St section carries 345 kV and
> 115 kV near the downtown end. The other three lie 0.5–2.1 m off the centerline, with only a few
> meters near it. **Boylston St (Jamaica Plain):** nothing mapped within 15 m, which means
> "nothing mapped", not "nothing there". OpenStreetMap barely covers gas, water, sewer, telecom
> or steam, so a street like this will have more than is shown. Call Dig Safe (811) before
> digging and get a City of Boston street opening permit.

What came from where:

- **From our data, through the tool:** the two streets, the 7 cables with their names, operator
  and voltages, which run along the street and for how far, the distances from the centerline,
  the empty Jamaica Plain result, and the caveat that gas, water and sewer lines are mostly
  unmapped (every utilities answer carries it).
- **From the model's general knowledge or its own inference:** where along the street the 345 kV
  section lies (guessed from the cable's name), telecom and steam, the advice to coordinate with
  the operator, Dig Safe (811) and the street opening permit, and remarks such as cables possibly
  sharing a duct bank. None of that comes from this project's data.

How it's built:

- **Read-only tools with input and output schemas** (zod). Bad input, such as a distance over
  200 m or a malformed parcel ID, is rejected before the API is called. Every result comes back
  both as structured content and as the same JSON in text.
- **Descriptions written for the assistant.** The tool descriptions and server instructions
  explain what it would otherwise get wrong: several streets share a name (there are five
  Washington Sts), and distances are measured from the street's centerline, so even lots facing a
  wide avenue are 10–15 m away.
- **No geometry in replies.** Parcel polygons would use up the assistant's context and tell it
  little; `get_parcel` gives a center point and a map link instead. To show a street, `map_snapshot`
  returns a picture and `map_link` a link.
- **The map picture fits Mapbox's URL limit.** `map_snapshot` sends the street, parcels and
  utilities as a GeoJSON overlay to the Mapbox Static Images API, in a URL of at most 8,192
  characters. It frames the street plus the radius, cuts everything to that frame (a transmission
  line can run for kilometres past it), joins the street's segments into continuous lines,
  simplifies shapes by an amount tied to the image's metres per pixel (from under a pixel up), and
  rounds coordinates to what a pixel shows. If the parcels still don't fit, the smallest are left
  out and counted. The legend is drawn in a strip under the map with a 5x7 pixel font, so nothing
  covers the map and the Lambda image needs no fonts or native libraries.
- **The Mapbox token stays on the server.** It is read from `MAPBOX_STATIC_TOKEN`, sent only in the
  request to Mapbox, and removed from any error message before it can reach a reply or a log. The
  tests use a fake Mapbox and no real token.
- **API errors become tool errors** with the API's own message ("No street with streetId 99"), so
  the assistant can correct itself. If the API isn't running, the error says how to start it.
- **stdio transport.** The client starts the server as a child process and talks JSON-RPC over
  stdin and stdout, so the server logs only to stderr.

### Use the hosted server

The server is deployed with the API, so you can try it without running anything:

```
https://ruefswwlmng6jgtegnhyhnfefi0ejhzi.lambda-url.us-east-2.on.aws/mcp
```

- **Claude (web or desktop):** Settings → Connectors → Add custom connector, and paste the URL.
  It needs no sign-in; the name "Boston Site GIS" comes from the server.
- **Claude Code:** `claude mcp add --transport http boston-site-gis <the URL>`
- **Other AI assistants:** any app that can connect to a remote MCP server over HTTP can use the
  same URL.

It's a shared demo with daily caps per client and in total (map pictures have the lowest), so a
busy day can end with a tool saying the cap is reached; it resets at midnight Boston time.

### Use it from Claude Code

The repo's [.mcp.json](.mcp.json) registers the server for this project: start Claude Code in the
repo root, approve the `boston-site-gis` server when asked, and ask away. Run `bun install` in
`mcp/` first. To add it from anywhere instead:

```sh
claude mcp add boston-site-gis -- bun /path/to/boston-site-gis/mcp/src/index.ts
```

For `map_snapshot`, export `MAPBOX_STATIC_TOKEN` (a Mapbox token without URL restrictions) in the
shell you start Claude Code from; `.mcp.json` passes it on. Without it, the other five tools work
and `map_snapshot` says it isn't set up.

### Use it from Claude Desktop

Add it to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) and restart
Claude Desktop. Use full paths: apps started from the Dock don't see your shell's `PATH`.

```json
{
  "mcpServers": {
    "boston-site-gis": {
      "command": "/Users/you/.bun/bin/bun",
      "args": ["/path/to/boston-site-gis/mcp/src/index.ts"],
      "env": { "MAPBOX_STATIC_TOKEN": "pk.your-token" }
    }
  }
}
```

The API address defaults to `http://127.0.0.1:4001`; set `BOSTON_SITE_GIS_API_URL` in the
server's `env` to change it. `map_link` points to the live site,
`https://bostongis.vipin.lambat.org`; set `BOSTON_SITE_GIS_SITE_URL` to link elsewhere (for example
`http://localhost:5173`). Hosted, the token comes from the stack (see [DEPLOY.md](DEPLOY.md)).

## Query tuning

Measured with `EXPLAIN (ANALYZE, BUFFERS)` on the seeded data. The database runs under Docker
Desktop's amd64 emulation on Apple Silicon, so absolute times are slower than on native hardware;
compare the before and after numbers, not the totals. Each "before" run drops the index inside a
transaction and rolls back afterwards. Plans below are trimmed (costs and buffer counts removed).

The parcel and street segment indexes are created in [`002_geography_indexes.sql`](server/migrations/002_geography_indexes.sql).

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

This benchmark query has two problems that the API's version avoids:

- `count(*)` counts parcel-segment pairs (664), not parcels (321). A parcel near two segments
  counts twice. The API groups by parcel and keeps the nearest distance.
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

### Utilities near a street: `utilities_geog_gist`

Measured on the query behind `/api/streets/{streetId}/utilities` (in
[server/src/app.ts](server/src/app.ts)), with literal values in place of its parameters. The
index is created in [`003_utilities.sql`](server/migrations/003_utilities.sql).

| Street and distance | With `utilities_geog_gist` | Without |
| ------------------- | -------------------------- | ------- |
| Boylston St (58 segments), 10 m | **13.4 ms** | 311 ms |
| Boylston St, 100 m | **14.7 ms** | 309 ms |
| Commonwealth Ave (209 segments, 24 km), 10 m | **53.9 ms** | 1,497 ms |
| Commonwealth Ave, 100 m | **59.1 ms** | 1,498 ms |

The table holds only 257 rows, yet the index makes the search about 25 times faster. Without
it, every segment of the street is checked against every utility: 58 × 257 = 14,906 exact
geography distance checks for Boylston St, of which 37 match. Each check is expensive because
utilities are long lines with many vertices (the power cables alone add up to 132 km). With the
index, each segment's box finds about one candidate, and the exact check rejects none of them.
The distance barely changes the time, because so few utilities are near any street.

Most of the remaining time goes to classifying what was found as `runs_along`, `crosses` or
`nearby` (`utilitiesNearStreet` in [server/src/app.ts](server/src/app.ts)): merging the street's segments
into one line and widening it into a 5 m band takes 9.3 of Boylston St's 13.4 ms. Measuring
the 7 utilities against that band takes about 1.4 ms.

With the index (Boylston St, 10 m; the search part of the plan):

```
Nested Loop (actual time=0.038..1.798 rows=37 loops=1)
  ->  CTE Scan on segs s (actual rows=58 loops=1)
  ->  Index Scan using utilities_geog_gist on utilities u_1 (actual time=0.026..0.029 rows=1 loops=58)
        Index Cond: ((geom)::geography && _st_expand((s.geom)::geography, '10'::double precision))
        Filter: st_dwithin((geom)::geography, (s.geom)::geography, '10'::double precision, true)
Execution Time: 13.396 ms
```

Without it:

```
Nested Loop (actual time=45.992..296.739 rows=37 loops=1)
  Join Filter: st_dwithin((u_1.geom)::geography, (s.geom)::geography, '10'::double precision, true)
  Rows Removed by Join Filter: 14869
  ->  Index Scan using utilities_pkey on utilities u_1 (actual rows=257 loops=1)
  ->  CTE Scan on segs s (actual rows=58 loops=257)
Execution Time: 310.591 ms
```

## Data sources and licenses

- **Streets and parcels:** City of Boston, from [Analyze Boston](https://data.boston.gov)
  (Boston Street Segments (SAM System) and Parcels 2025), under the
  [Open Data Commons Public Domain Dedication and License (PDDL)](https://opendatacommons.org/licenses/pddl/).
  The data isn't stored in this repository: `bun run seed` downloads it from data.boston.gov.
  The map credits "City of Boston" while a street or its parcels are shown, and every
  `map_snapshot` picture does too.
- **Utilities:** © OpenStreetMap contributors, under the
  [Open Database License (ODbL)](https://www.openstreetmap.org/copyright). The `utilities` table,
  and the utility data the live API and MCP server return, are derived from OpenStreetMap and stay
  under the ODbL. `bun run fetch:utilities` recreates the table from the Overpass API. The map
  shows this credit while the utilities layer is on; the MCP tool includes it in every utilities
  answer.
- **Basemap:** © Mapbox © OpenStreetMap, shown in the map's attribution, and in the legend of every
  `map_snapshot` picture next to the Mapbox logo (the legend reads "© City of Boston © OpenStreetMap © Mapbox").
- **Mapbox GL JS:** the map library (v3) is not open source. It is used under the
  [Mapbox Terms of Service](https://www.mapbox.com/legal/tos) and needs your own Mapbox access token.

The [MIT license](LICENSE) covers this project's code, not the data or Mapbox GL JS.

**Disclaimer.** This is a prototype for learning, provided as is, without warranty. Locations,
distances and the "runs along" and "crosses" checks are approximate, and the utility data is
incomplete. It is not a utility locate, survey or engineering record and must not be used for
excavation, design or safety decisions. Always call Dig Safe (811) before digging.

## Ports

This project runs alongside [jobsite-twin](https://github.com/vltechx/jobsite-twin), so it avoids that project's ports:

| Service    | boston-site-gis | jobsite-twin |
| ---------- | --------------- | ------------ |
| PostgreSQL | 5433            | 5432         |
| REST API   | 4001            | 4000         |
| Web dev server | 5173 (Vite) | 4200 (Angular) |

The Compose file also sets `name: boston-site-gis`. Without it, Compose would name the project
after its folder (`server`), the same as jobsite-twin's, and the two would share a container
and data volume.
