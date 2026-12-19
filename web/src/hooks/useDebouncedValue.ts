import { useEffect, useState } from 'react';

/**
 * Returns `value` once it has stopped changing for `delayMs` (RxJS: debounceTime).
 *
 * Each change re-runs the effect; React first runs the previous effect's cleanup, which
 * cancels the pending timer. So only a value that stays put for delayMs is passed on.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
