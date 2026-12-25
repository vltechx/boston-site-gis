// Tests the MCP server over Streamable HTTP (http.ts), the way a remote client such as Claude
// calls it: plain JSON-RPC POSTs, each one independent (stateless). Uses a fake API, so it always runs.
import { describe, expect, test } from 'bun:test';
import type { GisApi } from './api.ts';
import { createMcpHttpHandler } from './http.ts';

const fakeApi: GisApi = {
  searchStreets: async () => [
    { streetId: 504, name: 'Boylston St', neighborhoods: ['Boston'], segmentCount: 58, lengthM: 4434 },
  ],
  street: async () => {
    throw new Error('not used');
  },
  parcelsNearStreet: async () => [],
  parcel: async () => {
    throw new Error('not used');
  },
  utilitiesNearStreet: async () => [],
};

const handler = createMcpHttpHandler(fakeApi);

let nextId = 1;
const rpc = (method: string, params: Record<string, unknown> = {}) =>
  handler(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    }),
  );

type RpcReply = { result?: Record<string, unknown>; error?: { message: string } };

describe('MCP over Streamable HTTP (stateless)', () => {
  test('initialize answers with the server info', async () => {
    const res = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Mcp-Session-Id')).toBeNull(); // stateless: no sessions
    const body = (await res.json()) as RpcReply;
    // title is the readable name: Claude fills it in as the connector's name.
    expect(body.result?.serverInfo).toMatchObject({ name: 'boston-site-gis', title: 'Boston Site GIS' });
  });

  test('tools/list works on its own request, with no session', async () => {
    const body = (await (await rpc('tools/list')).json()) as RpcReply;
    const names = (body.result?.tools as { name: string }[]).map((t) => t.name).sort();
    expect(names).toEqual([
      'get_parcel',
      'map_link',
      'map_snapshot',
      'parcels_near_street',
      'search_streets',
      'utilities_near_street',
    ]);
  });

  test('tools/call runs a tool through the API', async () => {
    const body = (await (await rpc('tools/call', { name: 'search_streets', arguments: { name: 'boylston' } })).json()) as RpcReply;
    const content = body.result?.structuredContent as { streets: { streetId: number }[] };
    expect(content.streets[0]?.streetId).toBe(504);
  });

  test('GET is refused: there are no sessions to stream', async () => {
    const res = await handler(new Request('http://localhost/mcp'));
    expect(res.status).toBe(405);
  });
});
