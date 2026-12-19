// Starts the REST API. Port from PORT in server/.env (4001; 4000 is used by jobsite-twin).
import { createServer } from './app.ts';
import { sql } from './db.ts';

const port = Number(process.env.PORT ?? 4001);
const server = createServer({ port });
console.log(`API listening on ${server.url}`);

// Ctrl-C / docker stop: finish in-flight requests, then close the database pool.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await server.stop();
    await sql.close();
    process.exit(0);
  });
}
