import { SQL } from 'bun';

// Bun loads server/.env automatically when commands run from server/.
const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error('DATABASE_URL is not set. Copy server/.env.example to server/.env.');
}

/**
 * Shared Postgres client (Bun's built-in driver, with a connection pool).
 *
 * Use it as a tagged template: interpolated values are sent as bound parameters,
 * never spliced into the SQL text, e.g. sql`SELECT * FROM parcels WHERE parcel_id = ${id}`.
 * Transactions: sql.begin(async (tx) => { ... }) commits on return and rolls back on throw.
 */
export const sql = new SQL(url);
