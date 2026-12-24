import { SQL } from 'bun';
import { databaseUrlProblem, redactDatabaseError } from './dbUrl';

// Bun loads server/.env automatically when commands run from server/.
const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error('DATABASE_URL is not set. Copy server/.env.example to server/.env.');
}
// Fail with a plain reason, never the URL itself: it carries the password.
const problem = databaseUrlProblem(url);
if (problem) {
  throw new Error(`DATABASE_URL is malformed: ${problem}.`);
}

function connect(connectionString: string): SQL {
  try {
    return new SQL(connectionString, {
      // Hosted on Lambda, each instance handles one request at a time, so a small pool is enough and
      // keeps the total connection count low (instances x DB_POOL_MAX). Unset: Bun's default.
      ...(process.env.DB_POOL_MAX ? { max: Number(process.env.DB_POOL_MAX) } : {}),
      // DB_PREPARE=false turns off named prepared statements, for poolers in transaction mode.
      ...(process.env.DB_PREPARE === 'false' ? { prepare: false } : {}),
    });
  } catch (error) {
    // Bun's option errors can quote parts of the connection string; pass on a redacted message only.
    throw new Error(`DATABASE_URL could not be used: ${redactDatabaseError(String((error as Error).message), connectionString)}`);
  }
}

/**
 * Shared Postgres client (Bun's built-in driver, with a connection pool).
 *
 * Use it as a tagged template: interpolated values are sent as bound parameters,
 * never spliced into the SQL text, e.g. sql`SELECT * FROM parcels WHERE parcel_id = ${id}`.
 * Transactions: sql.begin(async (tx) => { ... }) commits on return and rolls back on throw.
 */
export const sql = connect(url);
