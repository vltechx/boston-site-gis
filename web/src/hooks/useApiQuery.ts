import { useEffect, useState } from 'react';
import { ApiError, getJson, isAbortError } from '../api/client.ts';

export type QueryState<T> =
  | { status: 'idle' } // nothing to fetch (path is null)
  | { status: 'loading'; data: T | null } // data: the previous result, if any, kept on screen
  | { status: 'success'; data: T }
  | { status: 'error'; message: string };

/** The last finished request, tagged with the path it was for. */
type Result<T> = { path: string; ok: true; data: T } | { path: string; ok: false; message: string };

/**
 * GETs `path` and re-fetches whenever it changes; null means "nothing to fetch".
 * (Angular: a service method returning Observable<T>, subscribed with switchMap.)
 *
 * The only dependency is the path string. Strings compare by value, so the effect re-runs
 * only when the URL really changes. A fetcher function or options object would be a new
 * object on every render and re-run the effect every time.
 */
export function useApiQuery<T>(path: string | null): QueryState<T> {
  const [result, setResult] = useState<Result<T> | null>(null);

  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    getJson<T>(path, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResult({ path, ok: true, data });
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return; // superseded by a newer path
        const message = err instanceof ApiError ? err.message : 'The request failed.';
        setResult({ path, ok: false, message });
      });
    return () => controller.abort(); // path changed or component unmounted: cancel
  }, [path]);

  // Derived during render: a result for another path means the current request is
  // still running. No "loading" state has to be set, so none can get out of sync.
  if (path === null) return { status: 'idle' };
  if (result?.path !== path) return { status: 'loading', data: result?.ok ? result.data : null };
  return result.ok ? { status: 'success', data: result.data } : { status: 'error', message: result.message };
}

/** The data to draw for a query: the current result, or the previous one while loading. */
export function dataOf<T>(query: QueryState<T>): T | null {
  return query.status === 'success' || query.status === 'loading' ? query.data : null;
}
