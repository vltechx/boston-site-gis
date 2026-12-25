// Daily caps: how many requests one client, and everyone together, may make per day. The
// per-minute rate limit (guard.ts) stops bursts; these put a ceiling on a whole day, so an open
// endpoint can't run up a bill or use up a free allowance. Days are Boston days: counts reset at
// midnight America/New_York.
//
//   DAILY_CAPS_TABLE=name      DynamoDB table holding the counts; unset = no daily caps (local runs)
//   DAILY_API_PER_IP=5000      website API requests per client IP per day
//   DAILY_MCP_PER_IP=500       MCP tool calls per client IP per day (map pictures included)
//   DAILY_MCP_TOTAL=5000       MCP tool calls per day, everyone together
//   DAILY_SNAPSHOT_PER_IP=25   map_snapshot pictures per client IP per day
//   DAILY_SNAPSHOT_TOTAL=300   map_snapshot pictures per day, everyone together (each is a paid
//                              Mapbox request, so this one is the spending ceiling)
// A cap of 0 or unset is no cap.
//
// Requests through a Claude connector come from Anthropic's servers, so for them "per IP" is per
// Claude server, not per person: the totals are what bound use. Only accepted requests are
// counted. IP addresses are stored hashed with the day, never as they are.
import { createHash } from 'node:crypto';

export type DailyCapsConfig = {
  apiPerIp: number;
  mcpPerIp: number;
  mcpTotal: number;
  snapshotPerIp: number;
  snapshotTotal: number;
};

function cap(raw: string | undefined, name: string): number {
  if (raw === undefined || raw.trim() === '') return 0;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number of 0 or more`);
  return value;
}

export function dailyCapsConfigFromEnv(env: Record<string, string | undefined> = process.env): DailyCapsConfig {
  return {
    apiPerIp: cap(env.DAILY_API_PER_IP, 'DAILY_API_PER_IP'),
    mcpPerIp: cap(env.DAILY_MCP_PER_IP, 'DAILY_MCP_PER_IP'),
    mcpTotal: cap(env.DAILY_MCP_TOTAL, 'DAILY_MCP_TOTAL'),
    snapshotPerIp: cap(env.DAILY_SNAPSHOT_PER_IP, 'DAILY_SNAPSHOT_PER_IP'),
    snapshotTotal: cap(env.DAILY_SNAPSHOT_TOTAL, 'DAILY_SNAPSHOT_TOTAL'),
  };
}

// ---------- counters ----------

/** One daily count and its cap. `key` names the day, what is counted and for whom. */
export type Counter = { key: string; limit: number };

/** Where the counts live: DynamoDB when hosted (dynamoCounterStore.ts), memory in tests. */
export interface CounterStore {
  /**
   * Adds one to every counter if all are below their limits, and changes none otherwise.
   * Returns the index of the first counter that is full, or -1 when all were counted.
   * `expiresAt` (Unix seconds) is when the counts may be deleted.
   */
  take(counters: Counter[], expiresAt: number): Promise<number>;
}

/** Counts in memory: for tests and for a single process. */
export class MemoryCounterStore implements CounterStore {
  readonly counts = new Map<string, number>();

  async take(counters: Counter[], _expiresAt: number): Promise<number> {
    const full = counters.findIndex((c) => (this.counts.get(c.key) ?? 0) >= c.limit);
    if (full !== -1) return full;
    for (const c of counters) this.counts.set(c.key, (this.counts.get(c.key) ?? 0) + 1);
    return -1;
  }
}

// ---------- Boston days ----------

const BOSTON_TIME = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** The Boston date ("2026-12-25") and the seconds until its midnight. */
export function bostonDay(nowMs: number): { day: string; secondsToMidnight: number } {
  const p = Object.fromEntries(BOSTON_TIME.formatToParts(new Date(nowMs)).map((part) => [part.type, part.value]));
  const elapsed = Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second);
  return { day: `${p.year}-${p.month}-${p.day}`, secondsToMidnight: 86_400 - elapsed };
}

/** "5 h 12 min", "40 min", "under a minute". */
function untilReset(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h} h ${m} min`;
  return m > 0 ? `${m} min` : 'under a minute';
}

// ---------- the caps ----------

type Scope = 'api' | 'mcp' | 'snapshot';
type Rule = { scope: Scope; who: 'ip' | 'all'; limit: number };

export type DailyCaps = {
  /** A response to send instead of handling the request (a cap is reached), or null. `ip` is
   *  the client IP from clientIp(); null (the MCP server's own loopback calls) is never counted. */
  check(req: Request, ip: string | null): Promise<Response | null>;
};

/** No daily caps: local development and tests that don't ask for them. */
export const NO_DAILY_CAPS: DailyCaps = { check: async () => null };

export function createDailyCaps(
  config: DailyCapsConfig,
  store: CounterStore,
  { now = Date.now, log = (msg: string) => console.error(msg) }: { now?: () => number; log?: (msg: string) => void } = {},
): DailyCaps {
  /** Counts one request against the rules. Returns the rule that is full, null when counted. */
  async function take(rules: Rule[], ip: string): Promise<{ rule: Rule; secondsToMidnight: number } | null> {
    const active = rules.filter((r) => r.limit > 0);
    const { day, secondsToMidnight } = bostonDay(now());
    if (active.length === 0) return null;
    // The day is part of the hash, so one day's keys can't be matched with another's.
    const who = (r: Rule) => (r.who === 'all' ? 'all' : `ip:${createHash('sha256').update(`${day}|${ip}`).digest('hex').slice(0, 16)}`);
    const counters = active.map((r) => ({ key: `${day}#${r.scope}#${who(r)}`, limit: r.limit }));
    const expiresAt = Math.floor(now() / 1000) + 2 * 86_400; // kept a little past the day, then deleted
    const full = await store.take(counters, expiresAt);
    return full === -1 ? null : { rule: active[full]!, secondsToMidnight };
  }

  const resets = (s: number) => `It resets at midnight Boston time, in ${untilReset(s)}.`;
  const n = (x: number) => x.toLocaleString('en-US');

  function mcpMessage(rule: Rule, secondsToMidnight: number): string {
    const what = rule.scope === 'snapshot' ? 'map pictures' : 'tool calls';
    const whose = rule.who === 'all' ? `Today's limit of ${n(rule.limit)} ${what} for everyone` : `Today's limit of ${n(rule.limit)} ${what} from this address`;
    const still = rule.scope === 'snapshot' ? ' map_link and the other tools still work.' : '';
    return `${whose} is reached. ${resets(secondsToMidnight)}${still}`;
  }

  /** A tool error the MCP client shows the assistant, instead of an HTTP error it can't read. */
  const toolError = (id: unknown, text: string) =>
    Response.json({ jsonrpc: '2.0', id: id ?? null, result: { isError: true, content: [{ type: 'text', text }] } });

  async function checkMcp(req: Request, ip: string): Promise<Response | null> {
    if (req.method !== 'POST') return null;
    const body = await req
      .clone()
      .json()
      .catch(() => null); // not JSON: the MCP server answers that itself
    const messages: unknown[] = Array.isArray(body) ? body : [body];
    const calls = messages.filter(
      (m): m is { id?: unknown; params?: { name?: unknown } } =>
        typeof m === 'object' && m !== null && (m as { method?: unknown }).method === 'tools/call',
    );
    if (calls.length === 0) return null; // initialize, tools/list, ...: only tool calls count
    if (messages.length > 1) {
      return Response.json(
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Send one tool call per request.' } },
        { status: 400 },
      );
    }
    const call = calls[0]!;
    const snapshot = call.params?.name === 'map_snapshot';
    const rules: Rule[] = [
      ...(snapshot
        ? [
            { scope: 'snapshot', who: 'all', limit: config.snapshotTotal } as const,
            { scope: 'snapshot', who: 'ip', limit: config.snapshotPerIp } as const,
          ]
        : []),
      { scope: 'mcp', who: 'all', limit: config.mcpTotal },
      { scope: 'mcp', who: 'ip', limit: config.mcpPerIp },
    ];
    try {
      const full = await take(rules, ip);
      return full ? toolError(call.id, mcpMessage(full.rule, full.secondsToMidnight)) : null;
    } catch (err) {
      log(`daily caps: counter store failed (${(err as Error).name})`);
      // Pictures cost money, so without a working count they stop; the other tools go on.
      return snapshot ? toolError(call.id, 'Map pictures are paused for now. map_link and the other tools still work.') : null;
    }
  }

  async function checkApi(req: Request, ip: string): Promise<Response | null> {
    const { pathname } = new URL(req.url);
    if (req.method !== 'GET' || !pathname.startsWith('/api/') || pathname === '/api/health') return null;
    try {
      const full = await take([{ scope: 'api', who: 'ip', limit: config.apiPerIp }], ip);
      if (!full) return null;
      return Response.json(
        { error: `Today's limit of ${n(full.rule.limit)} requests from your address is reached. ${resets(full.secondsToMidnight)}` },
        { status: 429, headers: { 'Retry-After': String(full.secondsToMidnight) } },
      );
    } catch (err) {
      log(`daily caps: counter store failed (${(err as Error).name})`);
      return null; // the website keeps working; the per-minute limit still applies
    }
  }

  return {
    async check(req, ip) {
      if (ip === null) return null;
      return new URL(req.url).pathname === '/mcp' ? checkMcp(req, ip) : checkApi(req, ip);
    },
  };
}
