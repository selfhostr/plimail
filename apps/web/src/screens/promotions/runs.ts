// Filing the recent mail and putting the filed mail back go 200 a request (specs/api/promotions.md). The loop lives
// here, not in the dialog that started it: closed, the dialog opens again on the same progress.
import { route } from '@plimail/client';
import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api } from '../../app/api.ts';
import { refreshMail, refusalText } from './correct.ts';

export type Run = {
  done: number;
  total: number;
  /** What could not be moved, once it is over. */
  left: number;
  busy: boolean;
  error?: string;
};

export type RunKind = 'file' | 'back';

let runs: ReadonlyMap<string, Run> = new Map();
const listeners = new Set<() => void>();

function set(key: string, run: Run) {
  runs = new Map(runs).set(key, run);
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function useRuns() {
  return useSyncExternalStore(subscribe, () => runs);
}

export const runKey = (kind: RunKind, accountId: string) => `${kind}:${accountId}`;

/** For tests. */
export function resetRuns() {
  runs = new Map();
}

export async function run(qc: QueryClient, kind: RunKind, accountId: string, total: number) {
  const key = runKey(kind, accountId);
  if (runs.get(key)?.busy) return;
  let done = 0;
  let left = 0;
  set(key, { done, total, left, busy: true });
  try {
    for (;;) {
      const params = { accountId };
      let step: number;
      let remaining: number;
      if (kind === 'file') {
        const res = await api.call(route('promotions.fileRecent'), { params });
        // Looked at closely and left in the inbox counts as dealt with.
        done += res.moved;
        step = res.moved + res.kept;
        remaining = res.remaining;
      } else {
        const res = await api.call(route('promotions.putBack'), { params });
        done += res.moved;
        step = res.moved;
        remaining = res.remaining;
      }
      left = remaining;
      set(key, { done, total: Math.max(total, done), left: 0, busy: true });
      if (remaining === 0 || step === 0) break;
    }
    set(key, { done, total: Math.max(total, done), left, busy: false });
  } catch (err) {
    set(key, { done, total, left: 0, busy: false, error: refusalText(err) });
  }
  await refreshMail(qc);
}
