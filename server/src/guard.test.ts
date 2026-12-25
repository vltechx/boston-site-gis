// Unit tests for the public-hosting guards, plus the server's routing around them. None of these
// touch the database, so they run without Docker.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { clientIp, createGuard, guardConfigFromEnv, RateLimiter, type GuardConfig } from './guard.ts';

const config = (overrides: Partial<GuardConfig> = {}): GuardConfig => ({
  publicAccess: true,
  allowedOrigins: [],
  rateLimitPerMin: 0,
  cacheMaxAgeS: 0,
  ...overrides,
});

describe('guardConfigFromEnv', () => {
  test('everything is off by default, so local runs behave as before', () => {
    expect(guardConfigFromEnv({})).toEqual({ publicAccess: true, allowedOrigins: [], rateLimitPerMin: 0, cacheMaxAgeS: 0 });
  });

  test('reads the hosted settings', () => {
    expect(
      guardConfigFromEnv({
        PUBLIC_ACCESS: 'FALSE',
        ALLOWED_ORIGINS: 'https://a.vercel.app/, https://b.example ',
        RATE_LIMIT_PER_MIN: '60',
        CACHE_MAX_AGE_S: '300',
      }),
    ).toEqual({
      publicAccess: false,
      allowedOrigins: ['https://a.vercel.app', 'https://b.example'],
      rateLimitPerMin: 60,
      cacheMaxAgeS: 300,
    });
  });

  test('rejects a bad number instead of silently turning a limit off', () => {
    expect(() => guardConfigFromEnv({ RATE_LIMIT_PER_MIN: 'sixty' })).toThrow('RATE_LIMIT_PER_MIN');
  });
});

describe('RateLimiter', () => {
  test('allows the limit per minute, then asks the client to wait until the window ends', () => {
    let now = 0;
    const limiter = new RateLimiter(3, () => now);
    expect([limiter.check('a'), limiter.check('a'), limiter.check('a')]).toEqual([0, 0, 0]);
    now = 15_000;
    expect(limiter.check('a')).toBe(45);
    expect(limiter.check('b')).toBe(0); // other clients are counted separately
    now = 60_000;
    expect(limiter.check('a')).toBe(0); // a new window
  });

  test('a limit of 0 never blocks', () => {
    const limiter = new RateLimiter(0);
    for (let i = 0; i < 1000; i++) expect(limiter.check('a')).toBe(0);
  });
});

describe('clientIp', () => {
  const req = (xff?: string) => new Request('http://x/', xff ? { headers: { 'X-Forwarded-For': xff } } : {});

  test('uses the last X-Forwarded-For entry, the one the proxy added', () => {
    expect(clientIp(req('6.6.6.6, 203.0.113.9'), '127.0.0.1')).toBe('203.0.113.9');
  });

  test("doesn't count the MCP server's own loopback calls", () => {
    expect(clientIp(req(), '127.0.0.1')).toBeNull();
    expect(clientIp(req(), '::1')).toBeNull();
  });

  test('falls back to the socket address', () => {
    expect(clientIp(req(), '198.51.100.4')).toBe('198.51.100.4');
  });
});

describe('createGuard', () => {
  const site = 'https://boston-site-gis.vercel.app';

  test('the off switch answers 503 for everything', async () => {
    const res = createGuard(config({ publicAccess: false })).block(new Request('http://x/api/streets'));
    expect(res?.status).toBe(503);
    expect(((await res?.json()) as { error: string }).error).toContain('temporarily unavailable');
  });

  test('CORS headers only for allowed origins', () => {
    const guard = createGuard(config({ allowedOrigins: [site] }));
    const ok = guard.finish(new Request('http://x/', { headers: { Origin: site } }), new Response('{}'));
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(site);
    const other = guard.finish(new Request('http://x/', { headers: { Origin: 'https://evil.example' } }), new Response('{}'));
    expect(other.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  test('answers CORS preflights', () => {
    const res = createGuard(config({ allowedOrigins: [site] })).block(
      new Request('http://x/mcp', { method: 'OPTIONS', headers: { Origin: site } }),
    );
    expect(res?.status).toBe(204);
    expect(res?.headers.get('Access-Control-Allow-Methods')).toContain('POST');
  });

  test('rate-limited requests get 429 with Retry-After', () => {
    const guard = createGuard(config({ rateLimitPerMin: 1 }), new RateLimiter(1, () => 0));
    const req = () => new Request('http://x/api/streets', { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    expect(guard.block(req())).toBeNull();
    const res = guard.block(req());
    expect(res?.status).toBe(429);
    expect(res?.headers.get('Retry-After')).toBe('60');
  });

  test('cache header on successful GETs only', () => {
    const guard = createGuard(config({ cacheMaxAgeS: 300 }));
    const get = new Request('http://x/api/streets?q=bo');
    expect(guard.finish(get, new Response('{}')).headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(guard.finish(get, new Response('{}', { status: 400 })).headers.get('Cache-Control')).toBeNull();
    const post = new Request('http://x/mcp', { method: 'POST' });
    expect(guard.finish(post, new Response('{}')).headers.get('Cache-Control')).toBeNull();
  });

  test('keeps the Vary header the route set', () => {
    const guard = createGuard(config({ allowedOrigins: [site] }));
    const res = guard.finish(
      new Request('http://x/', { headers: { Origin: site } }),
      new Response('{}', { headers: { Vary: 'Accept-Encoding' } }),
    );
    expect(res.headers.get('Vary')).toBe('Accept-Encoding, Origin');
  });
});

// The server with the guard in front, on paths that never reach the database.
describe('server routing with the guard', () => {
  let server: { url: URL; stop(force?: boolean): Promise<void> };
  let base: string;

  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgres://unused@127.0.0.1:1/unused'; // db.ts needs a URL; these paths never connect
    const { createServer } = await import('./app.ts');
    server = createServer({
      port: 0,
      guard: createGuard(config({ allowedOrigins: ['https://site.example'] })),
      mcp: async (req) => Response.json({ echoed: req.method }),
    });
    base = server.url.href.replace(/\/$/, '');
  });

  afterAll(async () => {
    await server.stop(true);
  });

  test('unknown paths are 404 with CORS headers for the site', async () => {
    const res = await fetch(`${base}/nope`, { headers: { Origin: 'https://site.example' } });
    expect(res.status).toBe(404);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://site.example');
  });

  test('preflight to /mcp is answered', async () => {
    const res = await fetch(`${base}/mcp`, { method: 'OPTIONS', headers: { Origin: 'https://site.example' } });
    expect(res.status).toBe(204);
  });

  test('POST /mcp reaches the mounted MCP handler', async () => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
    expect(await res.json()).toEqual({ echoed: 'POST' });
  });
});

describe('the rate limit covers map_snapshot', () => {
  let server: { url: URL; stop(force?: boolean): Promise<void> };
  let base: string;
  const mapboxCalls: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgres://unused@127.0.0.1:1/unused'; // db.ts needs a URL; these paths never connect
    const { createServer } = await import('./app.ts');
    const { createMcpHttpHandler } = await import('../../mcp/src/http.ts');
    const { FAKE_TOKEN, fakeMapbox, fakeStreet, fakeUtilities } = await import('../../mcp/src/testing.ts');
    const mapbox = fakeMapbox();
    const api = {
      searchStreets: async () => [],
      street: async () => fakeStreet(1),
      parcelsNearStreet: async () => [],
      parcel: async () => {
        throw new Error('not used');
      },
      utilitiesNearStreet: async () => fakeUtilities(),
    };
    server = createServer({
      port: 0,
      guard: createGuard(config({ rateLimitPerMin: 1 })),
      mcp: createMcpHttpHandler(api, {
        mapboxToken: FAKE_TOKEN,
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
          mapboxCalls.push(String(url));
          return mapbox.fetch(url, init);
        }) as typeof fetch,
      }),
    });
    base = server.url.href.replace(/\/$/, '');
  });

  afterAll(async () => {
    await server.stop(true);
  });

  const snapshot = () =>
    fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'X-Forwarded-For': '203.0.113.7', // one client, as the Function URL reports it
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'map_snapshot', arguments: { streetId: 1, radiusM: 25 } },
      }),
    });

  test('a second picture within the minute is refused with 429, before Mapbox is asked again', async () => {
    const first = await snapshot();
    expect(first.status).toBe(200);
    const reply = (await first.json()) as { result: { isError?: boolean; content: { type: string }[] } };
    expect(reply.result.isError).toBeFalsy();
    expect(reply.result.content[0]!.type).toBe('image');

    const second = await snapshot();
    expect(second.status).toBe(429);
    expect(second.headers.get('Retry-After')).not.toBeNull();
    expect(mapboxCalls).toHaveLength(1);
  });
});
