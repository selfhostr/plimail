// "Synchroniser maintenant", the same icon at the top right of the list header of Mail, Calendar, Contacts and
// Tasks. The button can be pressed as often as the user likes and always spins for a moment: what really runs
// (one run per account, a cooldown, never an extra IMAP connection) is decided by the server, which answers 202
// either way. Tasks have no server copy: the button refetches them. Every screen puts it at the same spot: 34 px
// square, its top 18 px under the header's top and its right edge 16 px inside the list pane (each screen's own
// stylesheet arranges that for the pane it sits in).
import { route } from '@plimail/client';
import { useIsFetching, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Button } from 'react-aria-components';
import { api } from '../app/api.ts';
import s from './SyncButton.module.css';
import { syncStrings } from './strings.ts';

export type SyncKind = 'mail' | 'calendar' | 'contacts' | 'tasks';

/** The query-key prefix of each screen: what is refetched once the server had its say. */
const KEY_PREFIX: Record<SyncKind, string> = {
  mail: 'mail.',
  calendar: 'calendar.',
  contacts: 'addressBooks.',
  tasks: 'tasks.',
};

/** The icon turns at least this long, so a press always shows. */
const MIN_SPIN_MS = 1000;
/** A DAV sync runs after the 202: the lists are read again once it likely ended. */
const LATE_REFETCH_MS = 5000;

function Refresh() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={s.icon}
    >
      <path d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9" />
      <path d="M18.5 3.5v4h-4M5.5 20.5v-4h4" />
    </svg>
  );
}

export function SyncButton({ kind, className }: { kind: SyncKind; className?: string }) {
  const qc = useQueryClient();
  const [minSpin, setMinSpin] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(
    () => () => {
      for (const id of timers.current) clearTimeout(id);
    },
    [],
  );

  const refetch = () =>
    qc.invalidateQueries({
      predicate: (q) => typeof q.queryKey[0] === 'string' && q.queryKey[0].startsWith(KEY_PREFIX[kind]),
    });

  const run = useMutation({
    mutationFn: async () => {
      if (kind !== 'tasks') await api.call(route('sync.now'), { body: { kind } });
    },
    // never an error for the user: the server is free to do nothing
    onSettled: () => {
      void refetch();
      if (kind === 'calendar' || kind === 'contacts')
        timers.current.push(setTimeout(() => void refetch(), LATE_REFETCH_MS));
    },
  });

  const fetching =
    useIsFetching({
      predicate: (q) =>
        kind === 'tasks' && typeof q.queryKey[0] === 'string' && q.queryKey[0].startsWith(KEY_PREFIX.tasks),
    }) > 0;
  const spinning = minSpin || run.isPending || fetching;

  return (
    <Button
      className={className ? `${s.button} ${className}` : s.button}
      aria-label={syncStrings.label}
      data-syncing={spinning || undefined}
      data-sync-button={kind}
      onPress={() => {
        setMinSpin(true);
        timers.current.push(setTimeout(() => setMinSpin(false), MIN_SPIN_MS));
        run.mutate();
      }}
    >
      <Refresh />
    </Button>
  );
}
