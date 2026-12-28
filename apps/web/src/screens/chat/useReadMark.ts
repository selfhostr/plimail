// The read mark of the conversation on screen, sent once per message, and sent again when it did not arrive: a computer
// that wakes up has its page looked at before it has a network.
import { ApiError } from '@plimail/client';
import { useEffect, useReducer, useRef } from 'react';
import { usePushUp } from '../../app/push.ts';
import { useMarkRead } from './api.ts';

const FIRST_WAIT_MS = 5_000;
const LONGEST_WAIT_MS = 60_000;

/** How long to wait after this many failures in a row: longer each time, a server that is down is left alone. */
export const retryWait = (failures: number): number =>
  Math.min(FIRST_WAIT_MS * 2 ** (failures - 1), LONGEST_WAIT_MS);

/** The conversation is gone or the mark refused: asking again gives the same answer. */
const isFinal = (err: unknown): boolean => err instanceof ApiError && [400, 403, 404].includes(err.status);

/** Marks `id` read up to `seq`; undefined while there is nothing to mark, or nobody to see it. */
export function useReadMark(id: string, seq: string | undefined) {
  // Not the whole result: it changes with each state of the request, and a failure would send the next one at once.
  const { mutate } = useMarkRead();
  const pushUp = usePushUp();
  const marked = useRef<string | null>(null);
  const failures = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [tries, tryAgain] = useReducer((n: number) => n + 1, 0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tries` is what sends a failed mark again.
  useEffect(() => {
    if (!seq || marked.current === seq) return;
    clearTimeout(timer.current);
    marked.current = seq;
    mutate(
      { id, seq },
      {
        onSuccess: () => {
          failures.current = 0;
        },
        onError: (err) => {
          // A newer message was marked meanwhile: that request answers for both.
          if (marked.current !== seq) return;
          marked.current = null;
          if (isFinal(err)) return;
          failures.current += 1;
          timer.current = setTimeout(tryAgain, retryWait(failures.current));
        },
      },
    );
  }, [id, seq, mutate, tries]);

  // The server is back: no need to wait for the timer.
  useEffect(() => {
    if (pushUp) tryAgain();
  }, [pushUp]);

  useEffect(() => () => clearTimeout(timer.current), []);
}
