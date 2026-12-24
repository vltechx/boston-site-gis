/**
 * Checks DATABASE_URL before it goes to the hosted API: its shape, then a test query as that role.
 * Prints the user, host and parcel count, never the password. Used by deploy/set-database-url.sh.
 *   DATABASE_URL=... bun run src/scripts/check-database-url.ts
 */
import { SQL } from 'bun';
import { databaseUrlProblem, redactDatabaseError } from '../dbUrl';

const raw = process.env.DATABASE_URL?.trim() ?? '';
const problem = raw ? databaseUrlProblem(raw) : 'it is empty';
if (problem) {
  console.error(`Connection string rejected: ${problem}.`);
  process.exit(1);
}

const { username, hostname } = new URL(raw);
if (username !== 'app_readonly') {
  console.error(`Connection string rejected: the user is "${username}"; the public API must use the read-only role app_readonly.`);
  process.exit(1);
}
if (!hostname.includes('-pooler.')) {
  console.warn(`Warning: ${hostname} is not Neon's pooled host (it has -pooler in its name); Lambda should use the pooled one.`);
}

const db = new SQL(raw, { max: 1, prepare: false, connectionTimeout: 15 });
try {
  const [row] = await db`SELECT current_user AS role,
      has_table_privilege('parcels', 'INSERT') AS can_write,
      (SELECT count(*) FROM parcels)::int AS parcels`;
  if (row.can_write) {
    console.error(`Connection string rejected: ${row.role} can write to parcels; the API needs a read-only role.`);
    process.exit(1);
  }
  console.log(`OK: connected to ${hostname} as ${row.role} (read-only), ${row.parcels.toLocaleString('en-US')} parcels.`);
} catch (error) {
  console.error(`Could not connect: ${redactDatabaseError(String((error as Error).message), raw)}`);
  process.exit(1);
} finally {
  await db.close();
}
