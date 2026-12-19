import { useEffect, useState } from 'react';
import { ApiError, isAbortError, searchStreets } from '../api/client.ts';
import type { StreetSummary } from '../api/types.ts';
import { useDebouncedValue } from './useDebouncedValue.ts';

const DEBOUNCE_MS = 250;
export const MIN_QUERY_LENGTH = 2; // the API rejects shorter queries

export type StreetSearchState =
  | { status: 'idle' } // query too short to search
  | { status: 'loading'; streets: StreetSummary[] } // previous results stay visible meanwhile
  | { status: 'success'; streets: StreetSummary[] }
  | { status: 'error'; message: string };

const IDLE: StreetSearchState = { status: 'idle' };

/**
 * Searches streets as the user types (RxJS: debounceTime + switchMap).
 * Each component that calls this gets its own independent search state.
 */
export function useStreetSearch(query: string): StreetSearchState {
  const trimmed = query.trim();
  const debouncedQuery = useDebouncedValue(trimmed, DEBOUNCE_MS);
  const [state, setState] = useState<StreetSearchState>(IDLE);

  useEffect(() => {
    if (debouncedQuery.length < MIN_QUERY_LENGTH) {
      setState(IDLE);
      return;
    }

    const controller = new AbortController();
    setState((prev) => ({ status: 'loading', streets: 'streets' in prev ? prev.streets : [] }));

    searchStreets(debouncedQuery, controller.signal)
      .then((streets) => {
        if (!controller.signal.aborted) setState({ status: 'success', streets });
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return; // superseded: not an error
        setState({
          status: 'error',
          message: err instanceof ApiError ? err.message : 'Street search failed.',
        });
      });

    // Runs when debouncedQuery changes (and on unmount): cancels the request in flight, so
    // an older, slower response can never replace newer results (RxJS: switchMap).
    return () => controller.abort();
  }, [debouncedQuery]);

  // Derived during render, not stored: clearing the box hides results immediately,
  // without waiting for the debounce.
  return trimmed.length < MIN_QUERY_LENGTH ? IDLE : state;
}
