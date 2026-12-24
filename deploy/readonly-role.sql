-- A read-only role for the hosted API: it can read every table but change nothing, and any query
-- running longer than 3 seconds is cancelled. Run once on Neon as the owner role, after the
-- migrations and the data load, choosing a strong password:
--
--   psql "$NEON_OWNER_URL" -v password='a-long-random-password' -f deploy/readonly-role.sql
--
-- The password is passed on the command line so it never lands in this file or in Git.

CREATE ROLE app_readonly LOGIN PASSWORD :'password';

GRANT CONNECT ON DATABASE neondb TO app_readonly;
GRANT USAGE ON SCHEMA public TO app_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO app_readonly;
-- Tables added by later migrations become readable too.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO app_readonly;

ALTER ROLE app_readonly SET statement_timeout = '3s';
