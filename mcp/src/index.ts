// Starts the MCP server on stdio, the way Claude Code and Claude Desktop run local servers:
// they start this process and talk JSON-RPC over its stdin and stdout. So nothing else may
// write to stdout; messages for people go to stderr.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createApi, DEFAULT_API_URL } from './api.ts';
import { createServer, mcpOptionsFromEnv } from './server.ts';

const apiUrl = process.env.BOSTON_SITE_GIS_API_URL ?? DEFAULT_API_URL;
const options = mcpOptionsFromEnv();
const server = createServer(createApi(apiUrl), options);
await server.connect(new StdioServerTransport());
// Says whether a Mapbox token is set, never what it is.
const snapshots = options.mapboxToken ? 'on' : 'off (MAPBOX_STATIC_TOKEN not set)';
console.error(`boston-site-gis MCP server running on stdio (API: ${apiUrl}; map_snapshot: ${snapshots})`);
