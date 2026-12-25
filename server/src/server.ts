// Starts the REST API. Port from PORT in server/.env (4001; 4000 is used by jobsite-twin).
//
// Hosted (see DEPLOY.md), the same process also serves the MCP server at POST /mcp when
// MCP_HTTP=1, and HOST=0.0.0.0 makes it listen on every interface. The guards in guard.ts (off
// switch, CORS, rate limit, cache header) and the daily caps in dailyCaps.ts read their settings
// from the environment too.
import { createServer, type ServerOptions } from './app.ts';
import { createDailyCaps, dailyCapsConfigFromEnv, NO_DAILY_CAPS } from './dailyCaps.ts';
import { sql } from './db.ts';

const port = Number(process.env.PORT ?? 4001);
const hostname = process.env.HOST ?? '127.0.0.1';

/** The MCP server over HTTP, answering through this API on loopback. Loaded only when asked for,
 *  so local runs don't need mcp/'s dependencies installed. */
async function mcpHandler(): Promise<ServerOptions['mcp']> {
  if (process.env.MCP_HTTP !== '1') return undefined;
  const { createApi } = await import('../../mcp/src/api.ts');
  const { createMcpHttpHandler } = await import('../../mcp/src/http.ts');
  const { mcpOptionsFromEnv } = await import('../../mcp/src/server.ts');
  // BOSTON_SITE_GIS_SITE_URL and MAPBOX_STATIC_TOKEN (map_link, map_snapshot) come from the environment.
  return createMcpHttpHandler(createApi(`http://127.0.0.1:${port}`), mcpOptionsFromEnv());
}

/** Daily caps when DAILY_CAPS_TABLE names a DynamoDB table (hosted); none locally. The AWS SDK
 *  is loaded only then. */
async function dailyCaps(): Promise<ServerOptions['caps']> {
  const table = process.env.DAILY_CAPS_TABLE?.trim();
  if (!table) return NO_DAILY_CAPS;
  const { DynamoCounterStore } = await import('./dynamoCounterStore.ts');
  return createDailyCaps(dailyCapsConfigFromEnv(), new DynamoCounterStore(table));
}

const server = createServer({ port, hostname, caps: await dailyCaps(), mcp: await mcpHandler() });
console.log(`API listening on ${server.url}${process.env.MCP_HTTP === '1' ? ' (MCP at /mcp)' : ''}`);

// Ctrl-C / docker stop: finish in-flight requests, then close the database pool.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await server.stop();
    await sql.close();
    process.exit(0);
  });
}
