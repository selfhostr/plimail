// The INBOX staleness probe (SPEC.md rule 37). Some servers freeze a session's view of the mailbox
// (purelymail shows every existing session the same old view), so IDLE and polling on the live
// connection can miss mail forever while everything looks healthy. The probe asks an independent
// login what is in INBOX and compares it with MailFlow's own rows. Membership is account + folder + uid,
// never Message-ID. The engine wires the timer, the fresh login and what to do about a miss.

import type { Database } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { sql } from 'kysely';
import { TimeoutError } from './errors.ts';

export const STALENESS_CHECK_MS = 180_000;
/** The probe as a whole, fresh login included. */
export const STALENESS_PROBE_TIMEOUT_MS = 25_000;
/** A sync running longer than this is hung, not healthy, and does not shield a stale connection. */
export const SYNC_HUNG_MS = 30_000;
/** Only the newest candidates are looked at. */
export const STALENESS_MAX_CANDIDATES = 200;
/** A hung sync is given a moment to unwind before the tick that replaces it. */
export const STALENESS_RETICK_AFTER_HUNG_MS = 3_000;

/** What the probe reads from the cached INBOX rows. */
export interface InboxReader {
  /** The highest cached INBOX uid of the account, 0 when there are none. */
  maxUid(accountId: string): Promise<number>;
  /** Which of `uids` have a cached INBOX row. */
  cachedUids(accountId: string, uids: number[]): Promise<Set<number>>;
}

export function createInboxReader(db: Database): InboxReader {
  return {
    async maxUid(accountId) {
      const row = await db
        .selectFrom('messages')
        .select(sql<string | null>`max(uid)`.as('max'))
        .where('account_id', '=', accountId)
        .where('folder', '=', 'INBOX')
        .executeTakeFirst();
      return Number(row?.max ?? 0);
    },
    async cachedUids(accountId, uids) {
      if (uids.length === 0) return new Set();
      const rows = await db
        .selectFrom('messages')
        .select('uid')
        .where('account_id', '=', accountId)
        .where('folder', '=', 'INBOX')
        .where('uid', 'in', uids.map(String))
        .execute();
      return new Set(rows.map((r) => Number(r.uid)));
    },
  };
}

export type StalenessProbe =
  /** Nothing cached to compare against yet. */
  { skipped: true } | { skipped: false; maxUid: number; checked: number; missed: number };

/**
 * `withClient` must hand out an independent fresh login (or the one pooled session, for providers that
 * refuse extra logins). Throws on any failure, which the caller records as `staleness_error`.
 */
export async function probeInboxStaleness(
  deps: {
    reader: InboxReader;
    withClient: <T>(accountId: string, fn: (client: ImapFlow) => Promise<T>) => Promise<T>;
    timeoutMs?: number;
  },
  accountId: string,
): Promise<StalenessProbe> {
  const maxUid = await deps.reader.maxUid(accountId);
  if (maxUid <= 0) return { skipped: true };

  const run = deps.withClient(accountId, async (client) => {
    const lock = await client.getMailboxLock('INBOX');
    try {
      // `n:*` always includes the last message, even when it is older than n.
      const found = (await client.search({ uid: `${maxUid + 1}:*` }, { uid: true })) || [];
      const candidates = found.filter((u) => u > maxUid).slice(-STALENESS_MAX_CANDIDATES);
      if (candidates.length === 0) return { skipped: false as const, maxUid, checked: 0, missed: 0 };
      // A SEARCH hit that FETCHes nothing is a phantom (expunged meanwhile), not missed mail.
      const real: number[] = [];
      for await (const msg of client.fetch(
        candidates.join(','),
        { uid: true, envelope: true },
        { uid: true },
      )) {
        real.push(msg.uid);
      }
      const cached = await deps.reader.cachedUids(accountId, real);
      return {
        skipped: false as const,
        maxUid,
        checked: real.length,
        missed: real.filter((u) => !cached.has(u)).length,
      };
    } finally {
      lock.release();
    }
  });

  const timeoutMs = deps.timeoutMs ?? STALENESS_PROBE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError('Staleness probe timed out')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    run.catch(() => {}); // a probe that lost the race must not become an unhandled rejection
  }
}

export type StalenessAction =
  | { act: false }
  /** Recycle the persistent client, evict the pool, record `staleness_missed_mail`, then tick. */
  | { act: true; tickAfterMs: number };

/**
 * What a miss calls for. A healthy sync in flight (under SYNC_HUNG_MS) is left alone; a hung one is
 * replaced, with a short wait so it can unwind. `sameConnection` is false when the connection the probe
 * observed is no longer the account's current one.
 */
export function stalenessAction(input: {
  missed: number;
  sameConnection: boolean;
  syncRunningMs: number | null;
}): StalenessAction {
  if (input.missed <= 0 || !input.sameConnection) return { act: false };
  if (input.syncRunningMs === null) return { act: true, tickAfterMs: 0 };
  if (input.syncRunningMs < SYNC_HUNG_MS) return { act: false };
  return { act: true, tickAfterMs: STALENESS_RETICK_AFTER_HUNG_MS };
}
