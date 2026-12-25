// The MCP server over Streamable HTTP, for hosting it (index.ts is the stdio version for
// Claude Code on your own machine). Stateless: every POST gets a fresh server and transport,
// answers with plain JSON, and keeps nothing between requests, so it runs fine on AWS Lambda,
// where the next request may land on another instance.
//
// The API serves it at POST /mcp (server/src/server.ts mounts it when MCP_HTTP=1).
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { GisApi } from './api.ts';
import { createServer, type McpOptions } from './server.ts';

/** Returns a fetch-style handler for MCP requests, answering every tool call through `api`. */
export function createMcpHttpHandler(api: GisApi, options: McpOptions = {}): (req: Request) => Promise<Response> {
  return async (req) => {
    // Stateless mode has no sessions to stream to or close, so only POST is meaningful.
    if (req.method !== 'POST') {
      return Response.json(
        { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: send MCP requests as POST' }, id: null },
        { status: 405, headers: { Allow: 'POST' } },
      );
    }
    const server = createServer(api, options);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless: no session ids
      enableJsonResponse: true, // one JSON reply per request instead of an SSE stream
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(req);
    } finally {
      // The reply is complete (JSON mode), so this request's server can go.
      void server.close();
    }
  };
}
