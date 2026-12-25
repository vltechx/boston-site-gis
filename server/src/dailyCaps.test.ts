// Tests for the daily caps (dailyCaps.ts) and their DynamoDB store (dynamoCounterStore.ts). No
// database and no AWS: counts are kept in memory, and the DynamoDB client is a fake.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  bostonDay,
  createDailyCaps,
  type DailyCapsConfig,
  dailyCapsConfigFromEnv,
  MemoryCounterStore,
} from './dailyCaps.ts';
import { DynamoCounterStore } from './dynamoCounterStore.ts';
import { createGuard } from './guard.ts';

const NOON_BOSTON = Date.parse('2026-12-25T17:00:00Z'); // 12:00 EST
const caps = (overrides: Partial<DailyCapsConfig> = {}): DailyCapsConfig => ({
  apiPerIp: 0,
  mcpPerIp: 0,
  mcpTotal: 0,
  snapshotPerIp: 0,
  snapshotTotal: 0,
  ...overrides,
});

const apiGet = (path = '/api/streets?q=boylston') => new Request(`http://x${path}`);
let rpcId = 1;
const mcpPost = (method: string, params: Record<string, unknown> = {}) =>
  new Request('http://x/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
  });
const toolCall = (name: string) => mcpPost('tools/call', { name, arguments: { streetId: 1 } });
type ToolReply = { id: number; result: { isError: boolean; content: { text: string }[] } };

describe('settings', () => {
  test('read from the environment; unset means no cap', () => {
    expect(dailyCapsConfigFromEnv({})).toEqual(caps());
    expect(
      dailyCapsConfigFromEnv({
        DAILY_API_PER_IP: '5000',
        DAILY_MCP_PER_IP: '500',
        DAILY_MCP_TOTAL: '5000',
        DAILY_SNAPSHOT_PER_IP: '25',
        DAILY_SNAPSHOT_TOTAL: '300',
      }),
    ).toEqual({ apiPerIp: 5000, mcpPerIp: 500, mcpTotal: 5000, snapshotPerIp: 25, snapshotTotal: 300 });
  });

  test('a bad number is an error, not a silently missing cap', () => {
    expect(() => dailyCapsConfigFromEnv({ DAILY_MCP_TOTAL: 'lots' })).toThrow('DAILY_MCP_TOTAL');
  });
});

describe('bostonDay', () => {
  test('uses Boston time, winter and summer', () => {
    expect(bostonDay(Date.parse('2026-12-25T04:59:59Z'))).toEqual({ day: '2026-12-24', secondsToMidnight: 1 }); // 23:59:59 EST
    expect(bostonDay(Date.parse('2026-12-25T05:00:00Z'))).toEqual({ day: '2026-12-25', secondsToMidnight: 86_400 });
    expect(bostonDay(Date.parse('2026-07-01T04:00:00Z')).day).toBe('2026-07-01'); // midnight EDT
    expect(bostonDay(NOON_BOSTON).secondsToMidnight).toBe(12 * 3600);
  });
});

describe('website requests', () => {
  test('a client gets its daily number, then a 429 that says when it resets', async () => {
    const dc = createDailyCaps(caps({ apiPerIp: 2 }), new MemoryCounterStore(), { now: () => NOON_BOSTON });
    expect(await dc.check(apiGet(), '203.0.113.1')).toBeNull();
    expect(await dc.check(apiGet(), '203.0.113.1')).toBeNull();
    const refused = (await dc.check(apiGet(), '203.0.113.1'))!;
    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toBe(String(12 * 3600));
    expect(((await refused.json()) as { error: string }).error).toBe(
      "Today's limit of 2 requests from your address is reached. It resets at midnight Boston time, in 12 h 0 min.",
    );
    expect(await dc.check(apiGet(), '203.0.113.2')).toBeNull(); // another client has its own count
  });

  test("doesn't count the health check, other methods, or the MCP server's own loopback calls", async () => {
    const dc = createDailyCaps(caps({ apiPerIp: 1 }), new MemoryCounterStore(), { now: () => NOON_BOSTON });
    for (let i = 0; i < 3; i++) {
      expect(await dc.check(apiGet('/api/health'), '203.0.113.1')).toBeNull();
      expect(await dc.check(apiGet(), null)).toBeNull();
    }
    expect(await dc.check(apiGet(), '203.0.113.1')).toBeNull(); // the one counted request
    expect(await dc.check(apiGet(), '203.0.113.1')).not.toBeNull();
  });

  test('counts start again on the next Boston day', async () => {
    let now = NOON_BOSTON;
    const dc = createDailyCaps(caps({ apiPerIp: 1 }), new MemoryCounterStore(), { now: () => now });
    expect(await dc.check(apiGet(), '203.0.113.1')).toBeNull();
    expect(await dc.check(apiGet(), '203.0.113.1')).not.toBeNull();
    now += 12 * 3600 * 1000; // midnight
    expect(await dc.check(apiGet(), '203.0.113.1')).toBeNull();
  });

  test('stores IP addresses hashed, never as they are', async () => {
    const store = new MemoryCounterStore();
    const dc = createDailyCaps(caps({ apiPerIp: 5, mcpPerIp: 5 }), store, { now: () => NOON_BOSTON });
    await dc.check(apiGet(), '203.0.113.77');
    await dc.check(toolCall('search_streets'), '203.0.113.77');
    const keys = [...store.counts.keys()];
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).toMatch(/^2026-12-25#(api|mcp)#ip:[0-9a-f]{16}$/);
      expect(key).not.toContain('203.0.113.77');
    }
  });
});

describe('MCP tool calls', () => {
  test('only tool calls count, not initialize or tools/list', async () => {
    const dc = createDailyCaps(caps({ mcpPerIp: 1 }), new MemoryCounterStore(), { now: () => NOON_BOSTON });
    for (let i = 0; i < 3; i++) {
      expect(await dc.check(mcpPost('initialize'), '203.0.113.1')).toBeNull();
      expect(await dc.check(mcpPost('tools/list'), '203.0.113.1')).toBeNull();
    }
    expect(await dc.check(toolCall('search_streets'), '203.0.113.1')).toBeNull();
    expect(await dc.check(toolCall('search_streets'), '203.0.113.1')).not.toBeNull();
  });

  test('a full cap answers with a tool error the assistant can read, for the same request id', async () => {
    const dc = createDailyCaps(caps({ mcpPerIp: 1 }), new MemoryCounterStore(), { now: () => NOON_BOSTON });
    await dc.check(toolCall('search_streets'), '203.0.113.1');
    const req = toolCall('parcels_near_street');
    const id = rpcId - 1;
    const res = (await dc.check(req, '203.0.113.1'))!;
    expect(res.status).toBe(200);
    const reply = (await res.json()) as ToolReply;
    expect(reply.id).toBe(id);
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0]!.text).toBe(
      "Today's limit of 1 tool calls from this address is reached. It resets at midnight Boston time, in 12 h 0 min.",
    );
  });

  test('the total caps everyone together, across addresses', async () => {
    const dc = createDailyCaps(caps({ mcpPerIp: 10, mcpTotal: 3 }), new MemoryCounterStore(), { now: () => NOON_BOSTON });
    for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) expect(await dc.check(toolCall('get_parcel'), ip)).toBeNull();
    const reply = (await (await dc.check(toolCall('get_parcel'), '203.0.113.4'))!.json()) as ToolReply;
    expect(reply.result.content[0]!.text).toStartWith("Today's limit of 3 tool calls for everyone is reached.");
  });

  test('a request holding several messages with a tool call is refused', async () => {
    const dc = createDailyCaps(caps({ mcpPerIp: 10 }), new MemoryCounterStore(), { now: () => NOON_BOSTON });
    const batch = new Request('http://x/mcp', {
      method: 'POST',
      body: JSON.stringify([
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_parcel' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_parcel' } },
      ]),
    });
    expect((await dc.check(batch, '203.0.113.1'))!.status).toBe(400);
  });
});

describe('map pictures', () => {
  const config = caps({ mcpPerIp: 500, mcpTotal: 5000, snapshotPerIp: 2, snapshotTotal: 300 });

  test('have their own cap; when it is full the other tools still work', async () => {
    const store = new MemoryCounterStore();
    const dc = createDailyCaps(config, store, { now: () => NOON_BOSTON });
    expect(await dc.check(toolCall('map_snapshot'), '203.0.113.1')).toBeNull();
    expect(await dc.check(toolCall('map_snapshot'), '203.0.113.1')).toBeNull();
    const reply = (await (await dc.check(toolCall('map_snapshot'), '203.0.113.1'))!.json()) as ToolReply;
    expect(reply.result.content[0]!.text).toBe(
      "Today's limit of 2 map pictures from this address is reached. It resets at midnight Boston time, in 12 h 0 min. map_link and the other tools still work.",
    );
    expect(await dc.check(toolCall('map_link'), '203.0.113.1')).toBeNull();
  });

  test('count as tool calls too, and a refused one counts for nothing', async () => {
    const store = new MemoryCounterStore();
    const dc = createDailyCaps(config, store, { now: () => NOON_BOSTON });
    for (let i = 0; i < 3; i++) await dc.check(toolCall('map_snapshot'), '203.0.113.1'); // the third is refused
    expect(store.counts.get('2026-12-25#mcp#all')).toBe(2);
    expect(store.counts.get('2026-12-25#snapshot#all')).toBe(2);
  });

  test('the shared picture cap is the spending ceiling: 300 a day for everyone', async () => {
    const dc = createDailyCaps(caps({ snapshotTotal: 300 }), new MemoryCounterStore(), { now: () => NOON_BOSTON });
    for (let i = 0; i < 300; i++) expect(await dc.check(toolCall('map_snapshot'), `198.51.100.${i % 250}`)).toBeNull();
    const reply = (await (await dc.check(toolCall('map_snapshot'), '192.0.2.1'))!.json()) as ToolReply;
    expect(reply.result.content[0]!.text).toStartWith("Today's limit of 300 map pictures for everyone is reached.");
  });
});

describe('when the counter store fails', () => {
  const broken = {
    take: async () => {
      throw Object.assign(new Error('unreachable'), { name: 'ServiceUnavailable' });
    },
  };
  const logs: string[] = [];
  const dc = createDailyCaps(caps({ apiPerIp: 1, mcpPerIp: 1, snapshotTotal: 1 }), broken, { log: (m) => logs.push(m) });

  test('the website and the free tools keep working', async () => {
    expect(await dc.check(apiGet(), '203.0.113.1')).toBeNull();
    expect(await dc.check(toolCall('search_streets'), '203.0.113.1')).toBeNull();
  });

  test('map pictures, which cost money, are paused', async () => {
    const reply = (await (await dc.check(toolCall('map_snapshot'), '203.0.113.1'))!.json()) as ToolReply;
    expect(reply.result.content[0]!.text).toBe('Map pictures are paused for now. map_link and the other tools still work.');
  });

  test('the log names the failure, not the client', () => {
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).toBe('daily caps: counter store failed (ServiceUnavailable)');
    }
  });
});

describe('DynamoCounterStore', () => {
  type Sent = { constructor: { name: string }; input: Record<string, unknown> };
  /** A fake DynamoDB client: records what is sent and answers from a list of outcomes. */
  const fakeClient = (outcomes: (Error | 'ok')[]) => {
    const sent: Sent[] = [];
    return {
      sent,
      client: {
        send: async (command: unknown) => {
          sent.push(command as Sent);
          const outcome = outcomes.shift() ?? 'ok';
          if (outcome !== 'ok') throw outcome;
          return {};
        },
      } as never,
    };
  };
  const named = (name: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(name), { name }, extra);
  const one = [{ key: '2026-12-25#api#ip:abc', limit: 5000 }];
  const four = [
    { key: '2026-12-25#snapshot#all', limit: 300 },
    { key: '2026-12-25#snapshot#ip:abc', limit: 25 },
    { key: '2026-12-25#mcp#all', limit: 5000 },
    { key: '2026-12-25#mcp#ip:abc', limit: 500 },
  ];

  test('one count is a conditional update that never passes the limit', async () => {
    const { client, sent } = fakeClient(['ok']);
    expect(await new DynamoCounterStore('caps', client).take(one, 1_800_000_000)).toBe(-1);
    expect(sent[0]!.constructor.name).toBe('UpdateItemCommand');
    expect(sent[0]!.input).toEqual({
      TableName: 'caps',
      Key: { pk: { S: '2026-12-25#api#ip:abc' } },
      UpdateExpression: 'ADD n :one SET expiresAt = if_not_exists(expiresAt, :exp)',
      ConditionExpression: 'attribute_not_exists(n) OR n < :limit',
      ExpressionAttributeValues: { ':one': { N: '1' }, ':limit': { N: '5000' }, ':exp': { N: '1800000000' } },
    });
  });

  test('a full count is reported, not thrown', async () => {
    const { client } = fakeClient([named('ConditionalCheckFailedException')]);
    expect(await new DynamoCounterStore('caps', client).take(one, 0)).toBe(0);
  });

  test('several counts go in one transaction; the full one is found from the cancellation reasons', async () => {
    const { client, sent } = fakeClient([
      named('TransactionCanceledException', {
        CancellationReasons: [{ Code: 'None' }, { Code: 'ConditionalCheckFailed' }, { Code: 'None' }, { Code: 'None' }],
      }),
    ]);
    expect(await new DynamoCounterStore('caps', client).take(four, 0)).toBe(1);
    expect(sent[0]!.constructor.name).toBe('TransactWriteItemsCommand');
    expect((sent[0]!.input.TransactItems as unknown[]).length).toBe(4);
  });

  test('a clash with another request is tried again', async () => {
    const conflict = () => named('TransactionCanceledException', { CancellationReasons: [{ Code: 'TransactionConflict' }] });
    const { client, sent } = fakeClient([conflict(), conflict(), 'ok']);
    expect(await new DynamoCounterStore('caps', client).take(four, 0)).toBe(-1);
    expect(sent).toHaveLength(3);
  });

  test('other failures are thrown, for the caps to handle', async () => {
    const { client } = fakeClient([named('ProvisionedThroughputExceededException')]);
    await expect(new DynamoCounterStore('caps', client).take(four, 0)).rejects.toThrow('ProvisionedThroughputExceededException');
  });
});

describe('the caps on the server routes', () => {
  let server: { url: URL; stop(force?: boolean): Promise<void> };
  let base: string;
  const site = 'https://site.example';

  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgres://unused@127.0.0.1:1/unused'; // db.ts needs a URL; these paths never connect
    const { createServer } = await import('./app.ts');
    server = createServer({
      port: 0,
      guard: createGuard({ publicAccess: true, allowedOrigins: [site], rateLimitPerMin: 0, cacheMaxAgeS: 0 }),
      caps: createDailyCaps(caps({ apiPerIp: 1, mcpPerIp: 1 }), new MemoryCounterStore()),
      mcp: async () => Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ran' }] } }),
    });
    base = server.url.href.replace(/\/$/, '');
  });

  afterAll(async () => {
    await server.stop(true);
  });

  const headers = { Origin: site, 'X-Forwarded-For': '203.0.113.9' };

  test('a website request over the cap gets 429, with CORS headers so the site can show the message', async () => {
    // An unknown street: the cap is checked before the route, so the database is never needed.
    const first = await fetch(`${base}/api/parcels/12345`, { headers });
    expect(first.status).toBe(400); // counted, then answered by the route
    const second = await fetch(`${base}/api/parcels/12345`, { headers });
    expect(second.status).toBe(429);
    expect(second.headers.get('Access-Control-Allow-Origin')).toBe(site);
  });

  test('a tool call over the cap never reaches the MCP server', async () => {
    const call = () =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_parcel' } }),
      }).then((r) => r.json() as Promise<{ result: { isError?: boolean; content: { text: string }[] } }>);
    expect((await call()).result.content[0]!.text).toBe('ran');
    const refused = await call();
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0]!.text).toStartWith("Today's limit of 1 tool calls from this address");
  });
});
