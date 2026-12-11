import { useInsertionEffect, useRef, useState } from 'react';

/**
 * A function that keeps one identity and calls the latest `fn` given. For an event handler handed to a child that
 * is memoized: the child does not re-render each time the caller's closure changes (the reading pane, while the
 * list's cursor moves). Never call it while rendering.
 */
export function useLatestFn<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useInsertionEffect(() => {
    latest.current = fn;
  });
  const [stable] = useState(
    () =>
      (...args: A) =>
        latest.current(...args),
  );
  return stable;
}
