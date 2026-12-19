// Applies server/migrations/*.sql in filename order. Each file runs once, in its own
// transaction, and is recorded in schema_migrations. Postgres DDL is transactional, so a
// failing file rolls back completely and can be fixed and re-run.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from '../db.ts';

const MIGRATIONS_DIR = join(import.meta.dir, '../../migrations');

async function main(): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  const rows: { name: string }[] = await sql`SELECT name FROM schema_migrations`;
  const applied = new Set(rows.map((r) => r.name));

  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  const pending = files.filter((f) => !applied.has(f));
  if (pending.length === 0) {
    console.log('Database is up to date.');
    return;
  }

  for (const file of pending) {
    const text = await Bun.file(join(MIGRATIONS_DIR, file)).text();
    await sql.begin(async (tx) => {
      // unsafe() sends raw, multi-statement SQL. Fine for our own migration files;
      // never use it with user input (use the sql`...` tagged template instead).
      await tx.unsafe(text);
      await tx`INSERT INTO schema_migrations (name) VALUES (${file})`;
    });
    console.log(`Applied ${file}`);
  }
}

try {
  await main();
} catch (err) {
  console.error('Migration failed:', err);
  process.exitCode = 1;
} finally {
  await sql.close();
}
