// Thin wrapper over fetch for the Bun API (Angular: what HttpClient does for you).
// Requests go to /api/..., which the Vite dev server proxies to the API on 127.0.0.1:4001.
import type { StreetSummary } from './types.ts';

/** Most streets one search returns (the API allows up to 50). */
export const STREET_SEARCH_LIMIT = 20;

/** An API failure with a message fit to show the user. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** True for the rejection fetch produces when its AbortSignal fires: an expected
 *  cancellation (the user kept typing), not an error to show. */
export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/** GETs a JSON response. `signal` cancels the request (Angular: unsubscribing). */
export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { signal, headers: { Accept: 'application/json' } });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiError('Could not reach the API. Is it running (bun run dev in server/)?');
  }

  if (!res.ok) {
    // The API sends {"error": "..."}; the Vite proxy sends no JSON when the API is down.
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    if (body?.error) throw new ApiError(body.error, res.status);
    throw new ApiError(
      res.status >= 500
        ? `The API is not responding (HTTP ${res.status}). Is it running (bun run dev in server/)?`
        : `Request failed (HTTP ${res.status})`,
      res.status,
    );
  }
  return (await res.json()) as T;
}

/** Streets whose name starts with q, one entry per streetId. */
export function searchStreets(q: string, signal?: AbortSignal): Promise<StreetSummary[]> {
  const params = new URLSearchParams({ q, limit: String(STREET_SEARCH_LIMIT) });
  return getJson<StreetSummary[]>(`/api/streets?${params}`, signal);
}
