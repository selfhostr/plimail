// Flag changes waiting in the offline queue stay on screen: a list, thread or message fetched before they
// reach the server still shows them as the user left them, not as the server last knew them.
import type { QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { flagQueue } from '../../offline/offline.ts';
import type { QueuedFlag } from '../../offline/queue.ts';
import { patchFlags } from './cache.ts';

const MAIL_KEYS = new Set(['mail.listMessages', 'mail.getThread', 'mail.getMessage']);

type FlagRow = { id: string; is_read?: boolean; is_starred?: boolean };

/** The rows of a cached answer that carry flags: list pages, a thread's messages, one message. */
function rowsOf(data: unknown): FlagRow[] {
  const d = data as { pages?: { messages?: FlagRow[] }[]; messages?: FlagRow[]; id?: string } | undefined;
  if (!d) return [];
  if (Array.isArray(d.pages)) return d.pages.flatMap((p) => p.messages ?? []);
  if (Array.isArray(d.messages)) return d.messages;
  return typeof d.id === 'string' ? [d as FlagRow] : [];
}

function field(item: QueuedFlag): 'is_read' | 'is_starred' {
  return item.flag === 'read' ? 'is_read' : 'is_starred';
}

/** Re-applies the pending changes an answer does not show. Stops once every copy agrees. */
export function overlay(qc: QueryClient, data: unknown, pending: readonly QueuedFlag[]) {
  if (pending.length === 0) return;
  const rows = new Map(rowsOf(data).map((r) => [r.id, r]));
  for (const item of pending) {
    const row = rows.get(item.messageId);
    if (!row || row[field(item)] === item.value) continue;
    patchFlags(qc, item.messageId, { [field(item)]: item.value });
  }
}

export function usePendingOverlay() {
  const qc = useQueryClient();
  useEffect(() => {
    const pending = () =>
      flagQueue()
        .list()
        .filter((i) => i.state === 'pending');
    const isMail = (key: unknown) => typeof key === 'string' && MAIL_KEYS.has(key);
    const offCache = qc.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (isMail(event.query.queryKey[0])) overlay(qc, event.query.state.data, pending());
    });
    // A change queued after an answer arrived (its request failed after the refetch began) applies too.
    const offQueue = flagQueue().subscribe(() => {
      for (const q of qc.getQueryCache().getAll()) {
        if (isMail(q.queryKey[0])) overlay(qc, q.state.data, pending());
      }
    });
    return () => {
      offCache();
      offQueue();
    };
  }, [qc]);
}
