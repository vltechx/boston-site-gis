// Guards for running the API in public: an off switch, CORS for the deployed front end, a
// per-IP rate limit and a cache header. All settings come from environment variables, and every
// one is off by default, so local development (Vite proxy, tests) behaves exactly as before.
//
//   PUBLIC_ACCESS=false        answer every request with 503 (an instant off switch, no redeploy)
//   ALLOWED_ORIGINS=https://a,https://b
//                              browser origins that may call the API (CORS); empty = no CORS headers
//   RATE_LIMIT_PER_MIN=60      requests per client IP per minute; 0 or unset = no limit
//   CACHE_MAX_AGE_S=300        Cache-Control max-age for successful GETs; 0 or unset = no header

export type GuardConfig = {
  publicAccess: boolean;
  allowedOrigins: string[];
  rateLimitPerMin: number;
  cacheMaxAgeS: number;
};

function nonNegativeInt(raw: string | undefined, name: string): number {
  if (raw === undefined || raw.trim() === '') return 0;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number of 0 or more`);
  return value;
}

export function guardConfigFromEnv(env: Record<string, string | undefined> = process.env): GuardConfig {
  return {
    publicAccess: (env.PUBLIC_ACCESS ?? 'true').trim().toLowerCase() !== 'false',
    allowedOrigins: (env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean),
    rateLimitPerMin: nonNegativeInt(env.RATE_LIMIT_PER_MIN, 'RATE_LIMIT_PER_MIN'),
    cacheMaxAgeS: nonNegativeInt(env.CACHE_MAX_AGE_S, 'CACHE_MAX_AGE_S'),
  };
}

/**
 * Fixed one-minute windows per client IP, kept in memory. On Lambda each instance counts on its
 * own, so with reserved concurrency N the real ceiling is N times the limit: enough to stop one
 * client hammering the API, which is the point. Old windows are dropped as the map grows.
 */
export class RateLimiter {
  private windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly perMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Seconds to wait if the client is over the limit, or 0 if the request may go ahead. */
  check(key: string): number {
    if (this.perMinute <= 0) return 0;
    const t = this.now();
    const w = this.windows.get(key);
    if (!w || t - w.start >= 60_000) {
      if (this.windows.size > 10_000) this.sweep(t);
      this.windows.set(key, { start: t, count: 1 });
      return 0;
    }
    w.count += 1;
    if (w.count <= this.perMinute) return 0;
    return Math.max(1, Math.ceil((w.start + 60_000 - t) / 1000));
  }

  private sweep(t: number) {
    for (const [key, w] of this.windows) if (t - w.start >= 60_000) this.windows.delete(key);
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * The client's IP for rate limiting, or null for requests that shouldn't count. Behind a proxy
 * (a Lambda Function URL) it is the last X-Forwarded-For entry: the one the proxy added, which a
 * client can't forge. Requests from this machine with no X-Forwarded-For are the MCP server
 * calling the API on loopback; the MCP request that caused them was already counted.
 */
export function clientIp(req: Request, socketIp?: string): string | null {
  const forwarded = req.headers.get('X-Forwarded-For');
  if (forwarded) return forwarded.split(',').at(-1)?.trim() || 'unknown';
  if (socketIp && LOOPBACK.has(socketIp)) return null;
  return socketIp || 'unknown';
}

export type Guard = {
  config: GuardConfig;
  /** A response to send instead of running the route (off switch, rate limit, CORS preflight), or null. */
  block(req: Request, socketIp?: string): Response | null;
  /** Adds CORS and cache headers to a route's response. */
  finish(req: Request, res: Response): Response;
};

export function createGuard(config: GuardConfig = guardConfigFromEnv(), limiter = new RateLimiter(config.rateLimitPerMin)): Guard {
  function corsHeaders(req: Request): Record<string, string> {
    const origin = req.headers.get('Origin');
    if (!origin || !config.allowedOrigins.includes(origin)) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      // Content-Type for MCP's JSON POSTs; the MCP headers so a browser page can call /mcp too.
      'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    };
  }

  function withHeaders(res: Response, extra: Record<string, string>): Response {
    const headers = new Headers(res.headers);
    for (const [name, value] of Object.entries(extra)) {
      // Vary may already list Accept-Encoding: add to it rather than replace it.
      if (name === 'Vary' && headers.has('Vary')) headers.set('Vary', `${headers.get('Vary')}, ${value}`);
      else headers.set(name, value);
    }
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }

  const errorJson = (req: Request, status: number, error: string, extra: Record<string, string> = {}) =>
    withHeaders(Response.json({ error }, { status }), { ...corsHeaders(req), ...extra });

  return {
    config,

    block(req, socketIp) {
      if (!config.publicAccess) {
        return errorJson(req, 503, 'The Boston Site GIS API is temporarily unavailable. Please try again later.');
      }
      if (req.method === 'OPTIONS') {
        return withHeaders(new Response(null, { status: 204 }), corsHeaders(req));
      }
      const ip = clientIp(req, socketIp);
      const waitS = ip === null ? 0 : limiter.check(ip);
      if (waitS > 0) {
        return errorJson(req, 429, `Too many requests: please wait ${waitS} s and try again.`, {
          'Retry-After': String(waitS),
        });
      }
      return null;
    },

    finish(req, res) {
      const extra = corsHeaders(req);
      if (config.cacheMaxAgeS > 0 && req.method === 'GET' && res.status === 200) {
        extra['Cache-Control'] = `public, max-age=${config.cacheMaxAgeS}`;
      }
      return Object.keys(extra).length === 0 ? res : withHeaders(res, extra);
    },
  };
}
