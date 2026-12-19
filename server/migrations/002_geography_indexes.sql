-- 002_geography_indexes.sql: GiST indexes on the geography casts used for distances in meters.
--
-- Queries measure distance with ST_DWithin(a.geom::geography, b.geom::geography, meters).
-- The geometry GiST indexes from 001 cannot serve that: the indexed expression is geom, the
-- query's is geom::geography. An expression index on exactly (geom::geography) can, as long as
-- queries write the cast the same way. See "Query tuning" in the README for the EXPLAIN results.
--
-- IF NOT EXISTS: parcels_geog_gist was first created by hand on the dev database while tuning.
-- (It matches on name only, so a same-named index with a different definition would be kept.)

CREATE INDEX IF NOT EXISTS parcels_geog_gist
  ON parcels USING gist ((geom::geography));

CREATE INDEX IF NOT EXISTS street_segments_geog_gist
  ON street_segments USING gist ((geom::geography));

-- Expression indexes get their own planner statistics, gathered only by ANALYZE.
ANALYZE parcels;
ANALYZE street_segments;
