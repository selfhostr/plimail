// The flag changes this client made and wrote to its cache, kept for a few seconds. The server answers a
// change with a `message_flags` event to every client, this one included: when the event only says what the
// cache already shows, the threaded lists need no refetch (a whole list, every page loaded).
import type { WsServerEvent } from '@plimail/contract';
import type { Flags } from './cache.ts';

/** Longer than a flag write takes on a slow network, short enough that another client's change is never taken for ours. */
export const OWN_FLAG_MS = 15_000;

const OWN_KEYS = new Set(['id', 'is_read', 'is_starred']);

type Own = { is_read?: boolean; is_starred?: boolean; at: number };
const own = new Map<string, Own>();

/** Called when a change is written to the cache and sent. */
export function noteOwnFlags(ids: string[], flags: Flags, now = Date.now()) {
  for (const id of ids) {
    const before = own.get(id);
    own.set(id, { ...(before && now - before.at < OWN_FLAG_MS ? before : {}), ...flags, at: now });
  }
}

/** True when every change of the event is one this client just made, to the same value. */
export function isOwnFlagEcho(event: WsServerEvent, now = Date.now()): boolean {
  if (event.type !== 'message_flags' || event.changes.length === 0) return false;
  return event.changes.every((c) => {
    const mine = own.get(c.id);
    if (!mine || now - mine.at > OWN_FLAG_MS) return false;
    // Only a read or a star is noted here: a reply mark or labels are news, even for a mail just read.
    if (Object.entries(c).some(([key, v]) => v !== undefined && !OWN_KEYS.has(key))) return false;
    for (const key of ['is_read', 'is_starred'] as const) {
      if (c[key] !== undefined && c[key] !== mine[key]) return false;
    }
    return true;
  });
}

export function forgetOwnFlags() {
  own.clear();
}
