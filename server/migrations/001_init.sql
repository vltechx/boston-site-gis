-- 001_init.sql: PostGIS plus tables for Boston street centerlines and parcels.
--
-- Geometry is stored in WGS84 longitude/latitude (SRID 4326), the coordinate system
-- GeoJSON uses, so features load with ST_GeomFromGeoJSON and come back out with
-- ST_AsGeoJSON unchanged. (The city publishes in MA State Plane feet, SRID 2249; its
-- GeoJSON downloads are already reprojected to 4326.)

-- Already enabled in the postgis/postgis image; kept so this also works on a plain server.
CREATE EXTENSION IF NOT EXISTS postgis;

-- Street centerlines, one row per segment (the stretch between two intersections).
-- Source: "Boston Street Segments (SAM System)" on data.boston.gov.
CREATE TABLE street_segments (
  segment_id   integer PRIMARY KEY,   -- SAM segment_id
  street_id    integer,               -- SAM street_id: groups the segments of one named street.
                                      -- NULL for unnamed ramps and connectors (the source uses -1).
                                      -- One name can map to several streets, e.g. "Washington St"
                                      -- in Brighton and in Dorchester are different street_ids.
  full_name    text,                  -- display name, e.g. 'N Washington St'; NULL if unnamed
  neighborhood text,                  -- neighborhood on the segment's left side (nbhd_l)
  -- Multi* so single and multi-part shapes share one type. PostGIS promotes a plain
  -- LineString to MultiLineString on insert; the seed still calls ST_Multi to be explicit.
  -- The typmod rejects any other geometry type and any SRID other than 4326.
  geom         geometry(MultiLineString, 4326) NOT NULL
);

-- Spatial index: lets ST_DWithin / ST_Intersects skip rows whose bounding boxes are far away.
CREATE INDEX street_segments_geom_gist ON street_segments USING gist (geom);

-- "Parcels near street X" starts by fetching all segments of one street_id.
CREATE INDEX street_segments_street_id_idx ON street_segments (street_id);

-- Street-picker prefix search: lower(full_name) LIKE 'wash%'. text_pattern_ops lets a
-- B-tree serve LIKE 'prefix%' even though the database collation is not "C".
CREATE INDEX street_segments_name_prefix_idx
  ON street_segments (lower(full_name) text_pattern_ops);

-- Land parcels, one row per parcel polygon.
-- Source: "Parcels (2025)" on data.boston.gov.
CREATE TABLE parcels (
  parcel_id  text PRIMARY KEY,        -- map_par_id: the parcel ID (PID); joins to the city's
                                      -- Property Assessment data for address, owner and value
  loc_id     text,                    -- MassGIS statewide parcel location ID
  poly_type  text,                    -- 'FEE' for nearly all rows (not indexed: too few distinct values)
  geom       geometry(MultiPolygon, 4326) NOT NULL
);

CREATE INDEX parcels_geom_gist ON parcels USING gist (geom);

-- Not here on purpose: an index for the geography casts (geom::geography) used to measure
-- distance in meters. Step 6 shows with EXPLAIN why such queries cannot use the GiST index
-- above, then adds the index that fixes that.
