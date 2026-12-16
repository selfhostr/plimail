// Flag changes an idling session heard, gathered over the debounce window of `flags_changed`, so the
// engine can apply them rather than resync the folder (SPEC 42, flag phase).

import type { FlagsEvent, ImapFlow } from 'imapflow';

/** More changes than this in one window are not kept: the engine resyncs the folder instead. */
export const FLAGS_PUSH_MAX = 500;

export type FlagsPush = {
  path: string;
  /** UIDVALIDITY of the session when it heard the first change; null when it did not say. */
  uidValidity: number | null;
  changes: Array<{ seq: number; uid?: number; flags: string[] }>;
  /** Changes were dropped (too many, or from another mailbox): the payload is not the whole story. */
  overflow: boolean;
};

export function collectFlagsPush(prev: FlagsPush | null, client: ImapFlow, ev: FlagsEvent): FlagsPush {
  const mb = client.mailbox;
  const validity = mb !== false && mb.path === ev?.path ? Number(mb.uidValidity) : Number.NaN;
  const push: FlagsPush = prev ?? {
    path: typeof ev?.path === 'string' ? ev.path : '',
    uidValidity: Number.isSafeInteger(validity) && validity > 0 ? validity : null,
    changes: [],
    overflow: false,
  };
  const valid = ev && typeof ev.path === 'string' && ev.path === push.path && ev.flags instanceof Set;
  if (!valid || push.changes.length >= FLAGS_PUSH_MAX) {
    push.overflow = true;
    return push;
  }
  push.changes.push({
    seq: ev.seq,
    ...(typeof ev.uid === 'number' ? { uid: ev.uid } : {}),
    flags: [...ev.flags],
  });
  return push;
}
