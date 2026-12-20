-- 003_utilities.sql: utility lines and areas from OpenStreetMap (power lines and cables,
-- pipelines, substations), for checking which utilities run near or across a street.
--
-- Source: OpenStreetMap through the Overpass API (bun run fetch:utilities), data
-- © OpenStreetMap contributors under the Open Database License (ODbL).
--
-- OSM's coverage is uneven: Boston's electrical transmission network is mapped well, but
-- buried distribution networks (gas, water mains, sewers) are almost absent. An empty
-- result near a street means "nothing mapped", not "nothing there".

CREATE TABLE utilities (
  osm_id    text PRIMARY KEY,       -- OSM type and ID, e.g. 'way/671168972', as in
                                    -- openstreetmap.org/way/671168972. The type is part of the
                                    -- key because node 5 and way 5 are different objects.
  kind      text NOT NULL CHECK (kind IN
              ('power_line', 'minor_power_line', 'power_cable', 'pipeline', 'substation')),
                                    -- power_line is overhead by OSM's definition; buried or
                                    -- submarine power is mapped as power_cable
  name      text,
  operator  text,                   -- e.g. 'Eversource', 'MWRA'
  substance text,                   -- pipelines: gas, water, sewage, … when tagged
  location  text,                   -- underground, underwater, overhead, … when tagged
  voltage   text,                   -- volts as tagged; text because it can list several
                                    -- circuits, e.g. '345000;115000'
  tags      jsonb NOT NULL DEFAULT '{}'::jsonb,
                                    -- every OSM tag, for whatever the columns leave out
  -- Lines (LineString, MultiLineString), substation areas (Polygon, MultiPolygon) and
  -- substation points share one column, so the type is open; the SRID is still enforced.
  geom      geometry(Geometry, 4326) NOT NULL
);

-- Bounding-box filters (&&, ST_Intersects) on the geometry.
CREATE INDEX utilities_geom_gist ON utilities USING gist (geom);

-- Distances in meters, ST_DWithin(u.geom::geography, …): the same expression index as
-- migration 002 adds for parcels and street segments, for the same reason.
CREATE INDEX utilities_geog_gist ON utilities USING gist ((geom::geography));
