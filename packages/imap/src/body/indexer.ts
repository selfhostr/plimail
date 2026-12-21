// Background body indexer: fills the bodies the sync never fetched (it fetches headers only, and a body
// otherwise comes only on read or hover prefetch), newest first, so search (plimail_search_text over
// body_text, under its GIN index) finds the words of the body.
//
// - One queue per account, one body at a time, `paceMs` apart, through the same BodyService path as a hover
//   prefetch (`fetchBody(ref, { background: true })`: BODY.PEEK of the text parts, sanitize, store), so the
//   stored row and its search text are exactly what a normal open would write. It takes the background
//   connection path (a pooled lease that leaves the last idle session to the user, the host's background
//   slot), never counts as user activity.
// - Waits while the engine backs the account off (`cooldownUntil` in the future: what `prefetchVerdict`
//   answers `later` to), while the user was active in the last `quietMs`, and while a sync of the account
//   runs.
// - Before fetching, reads the BODYSTRUCTURE of the batch (one FETCH per folder) and leaves out a message
//   whose text parts and inline images add up to more than `maxBytes`. Attachments are never downloaded:
//   the body path reads the text parts and the inline images the HTML references only.
// - A poll-only account (rule 20) has no connection of its own between its polls, and a pooled lease would be
//   one login per body: it gets no queue. Its bodies are filled during each poll instead, on the poll's own
//   connection, once the poll's sync work is done, at most `pollBodies` bodies or `pollMs` per poll (`runOn`).
// - Resumes after a restart from the data: a row without a stored body is still to do. Rows it chose to
//   leave out (too big, gone, empty, failing) go to `body_index_skips` (migration 0081), so it never loops.

import type { Database, Logger } from '@plimail/core';
import { pgpKindOfStructure } from '@plimail/mime';
import { sql } from 'kysely';
import type { WithClient } from '../status/index.ts';
import { MAX_INLINE_IMAGE_BYTES } from './download.ts';
import { isProviderRefusal, NOT_DRAFT_TRASH_JUNK } from './prefetch.ts';
import type { BodyRef, BodyService } from './service.ts';
import { analyzeStructure, type StructNode } from './structure.ts';

/** One body every this many milliseconds per account (PLIMAIL_BODY_INDEX_PACE_MS). */
export const BODY_INDEX_PACE_MS = 2000;
/** Text parts plus inline images above this are left out (PLIMAIL_BODY_INDEX_MAX_BYTES). */
export const BODY_INDEX_MAX_BYTES = 2 * 1024 * 1024;
export const BODY_INDEX_BATCH = 50;
/** No fetch until the user has been idle this long. */
export const BODY_INDEX_QUIET_MS = 8000;
/** How often a paused queue looks again whether the sync is over. */
export const BODY_INDEX_POLL_MS = 1000;
/** After the queue ran dry: look again this often for rows a sync added without a body. */
export const BODY_INDEX_SWEEP_MS = 15 * 60_000;
/** After a provider refusal or repeated errors: wait this long (or the engine's cooldown, if longer). */
export const BODY_INDEX_PAUSE_MS = 5 * 60_000;
/** One info line per account this often while it runs. */
export const BODY_INDEX_LOG_MS = 10 * 60_000;
/** A poll-only account: at most this many bodies per poll (PLIMAIL_BODY_INDEX_POLL_BODIES). */
export const BODY_INDEX_PER_POLL_BODIES = 10;
/** A poll-only account: at most this long per poll (PLIMAIL_BODY_INDEX_POLL_MS). */
export const BODY_INDEX_PER_POLL_MS = 15_000;
/** A message that failed this many times (in this process) is left out for good. */
export const BODY_INDEX_MAX_ATTEMPTS = 3;
export const BODY_INDEX_MAX_CONSECUTIVE_ERRORS = 3;
/** A body that outlived BODY_INDEX_MAX_ATTEMPTS poll passes is left to the other bodies for this long. */
export const BODY_INDEX_SET_ASIDE_MS = 24 * 60 * 60_000;

export type BodyIndexState = 'running' | 'paused' | 'backoff' | 'done' | 'off';

export type BodyIndexProgress = {
  state: BodyIndexState;
  filled: number;
  total: number;
  skipped: number;
};

export type BodyIndexCounts = Omit<BodyIndexProgress, 'state'>;

export type BodyIndexSkipReason = 'too_big' | 'gone' | 'empty' | 'failed';

export type BodyIndexTuning = {
  paceMs?: number;
  maxBytes?: number;
  pollBodies?: number;
  pollMs?: number;
};

export type BodyIndexerDeps = {
  db: Database;
  bodies: {
    fetchBody: (
      ref: BodyRef,
      opts: { background?: boolean; using?: WithClient },
    ) => ReturnType<BodyService['fetchBody']>;
    lastUserActivity: BodyService['lastUserActivity'];
  };
  /** The background connection path of the account (for the BODYSTRUCTURE reads). */
  withClient: WithClient;
  log: Pick<Logger, 'info' | 'warn' | 'debug'>;
  /** The engine's backoff for the account: no fetch while this is in the future. */
  cooldownUntil: (accountId: string) => string | null | undefined;
  /** A sync (tick, on-demand, reindex) of the account runs: the queue waits for it. */
  syncBusy: (accountId: string) => boolean;
  tuning?: BodyIndexTuning;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  isRefusal?: (err: unknown) => boolean;
  // Test seams; default to the SQL and IMAP below.
  list?: (accountId: string, limit: number, tried: ReadonlySet<string>) => Promise<BodyRef[]>;
  measure?: (
    accountId: string,
    folder: string,
    uids: number[],
    using?: WithClient,
  ) => Promise<Map<number, number>>;
  counts?: (accountId: string) => Promise<BodyIndexCounts>;
  skip?: (ref: BodyRef, reason: BodyIndexSkipReason) => Promise<void>;
  quietMs?: number;
  sweepMs?: number;
  pauseMs?: number;
  logMs?: number;
};

const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    t.unref?.();
    signal?.addEventListener('abort', done);
  });

const NO_BODY = sql<boolean>`messages.body_html IS NULL AND messages.body_text IS NULL`;

/** The account's messages still without a body, newest first, not left out before and not `tried` in this run. */
export async function bodyIndexCandidates(
  db: Database,
  accountId: string,
  limit: number,
  tried: ReadonlySet<string>,
): Promise<BodyRef[]> {
  let q = db
    .selectFrom('messages')
    .select(['id', 'account_id', 'folder', 'uid'])
    .where('account_id', '=', accountId)
    .where('is_deleted', '=', false)
    .where(NO_BODY)
    .where(NOT_DRAFT_TRASH_JUNK)
    // NOT IN over the account's own skips: the planner hashes that short list once. NOT EXISTS was probed once per
    // message of the account (message_id is the primary key, so no NULL can change the answer).
    .where(
      sql<boolean>`messages.id NOT IN (SELECT s.message_id FROM body_index_skips s WHERE s.account_id = ${accountId})`,
    );
  if (tried.size > 0) q = q.where('id', 'not in', [...tried]);
  const rows = await q
    .orderBy('date', (ob) => ob.desc().nullsLast())
    .orderBy('id', 'desc')
    .limit(limit)
    .execute();
  return rows.map((r) => ({ id: r.id, accountId: r.account_id, folder: r.folder, uid: Number(r.uid) }));
}

/** `total`: the messages the indexer may fill; `filled`: those with a stored body; `skipped`: left out for good. */
export async function bodyIndexCounts(db: Database, accountId: string): Promise<BodyIndexCounts> {
  const row = await db
    .selectFrom('messages')
    .select([
      sql<string>`count(*)`.as('total'),
      sql<string>`count(*) FILTER (WHERE NOT (${NO_BODY}))`.as('filled'),
      sql<string>`count(*) FILTER (WHERE ${NO_BODY} AND EXISTS (
        SELECT 1 FROM body_index_skips s WHERE s.message_id = messages.id))`.as('skipped'),
    ])
    .where('account_id', '=', accountId)
    .where('is_deleted', '=', false)
    .where(NOT_DRAFT_TRASH_JUNK)
    .executeTakeFirst();
  return {
    total: Number(row?.total ?? 0),
    filled: Number(row?.filled ?? 0),
    skipped: Number(row?.skipped ?? 0),
  };
}

export async function skipBodyIndex(db: Database, ref: BodyRef, reason: BodyIndexSkipReason): Promise<void> {
  await sql`INSERT INTO body_index_skips (message_id, account_id, reason)
    VALUES (${ref.id}, ${ref.accountId}, ${reason}) ON CONFLICT (message_id) DO NOTHING`.execute(db);
}

/**
 * The bytes a body fetch of this message would read: its text parts and the inline images small enough to be
 * embedded. Attachments are not counted: never read. (A calendar part read in place of a missing text is not
 * in the BODYSTRUCTURE analysis with a size; the body path caps it.)
 */
export function indexBytes(structure: StructNode): number {
  if (pgpKindOfStructure(structure) === 'encrypted') return 0;
  const a = analyzeStructure(structure);
  let bytes = 0;
  for (const p of a.bodyParts) bytes += p.size || 0;
  for (const c of a.inline) if (c.entry.size <= MAX_INLINE_IMAGE_BYTES) bytes += c.entry.size || 0;
  return bytes;
}

/** The BODYSTRUCTURE of `uids` in one FETCH: UID to `indexBytes`. A UID the server does not answer is gone. */
export function measureOver(withClient: WithClient) {
  return (accountId: string, folder: string, uids: number[]): Promise<Map<number, number>> =>
    withClient(accountId, async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        const out = new Map<number, number>();
        const found = await client.fetchAll(
          uids.join(','),
          { uid: true, bodyStructure: true },
          { uid: true },
        );
        for (const m of found) {
          if (m.bodyStructure) out.set(m.uid, indexBytes(m.bodyStructure as unknown as StructNode));
        }
        return out;
      } finally {
        lock.release();
      }
    });
}

type Run = {
  abort: AbortController;
  done: Promise<void>;
  state: BodyIndexState;
  counts: BodyIndexCounts;
  fetched: number;
};

/** A poll-only account: what its passes during the polls did. */
type PollRun = {
  state: BodyIndexState;
  counts: BodyIndexCounts;
  fetched: number;
  /** The pass running now, if any. */
  pass: AbortController | null;
  lastLog: number;
};

/**
 * What one poll's pass may spend. `alive`: whether the poll's connection still works; a failure once it does
 * not is the connection's, not the message's, and ends the pass without counting against the message.
 */
export type PollBudget = { maxBodies?: number; maxMs?: number; alive?: () => boolean };

/** The per-account queues. `start` is idempotent; `progress` reads what the queue last counted. */
export class BodyIndexer {
  private readonly deps: BodyIndexerDeps;
  private readonly runs = new Map<string, Run>();
  private readonly polls = new Map<string, PollRun>();
  /** Failures per message id, across the sweeps of this process. */
  private readonly attempts = new Map<string, number>();
  /** Poll passes a body outlived, per message id, and until when it is set aside for that. */
  private readonly overruns = new Map<string, number>();
  private readonly setAside = new Map<string, number>();
  /** Queues stopped without waiting (`queueOnly`) whose last fetch still runs: a full stop waits for them. */
  private readonly leaving = new Map<string, Set<Promise<void>>>();
  readonly paceMs: number;
  readonly maxBytes: number;
  readonly pollBodies: number;
  readonly pollMs: number;

  constructor(deps: BodyIndexerDeps) {
    this.deps = deps;
    this.paceMs = Math.max(0, deps.tuning?.paceMs ?? BODY_INDEX_PACE_MS);
    this.maxBytes = Math.max(0, deps.tuning?.maxBytes ?? BODY_INDEX_MAX_BYTES);
    this.pollBodies = Math.max(0, deps.tuning?.pollBodies ?? BODY_INDEX_PER_POLL_BODIES);
    this.pollMs = Math.max(0, deps.tuning?.pollMs ?? BODY_INDEX_PER_POLL_MS);
  }

  /** The account has a queue of its own (a persistent account). */
  queued(accountId: string): boolean {
    return this.runs.has(accountId);
  }

  start(accountId: string): void {
    if (this.runs.has(accountId)) return;
    const run: Run = {
      abort: new AbortController(),
      done: Promise.resolve(),
      state: 'running',
      counts: { filled: 0, total: 0, skipped: 0 },
      fetched: 0,
    };
    this.runs.set(accountId, run);
    run.done = this.loop(accountId, run)
      .catch((err) => this.deps.log.warn({ err, accountId }, 'body index stopped on an error'))
      .finally(() => {
        if (this.runs.get(accountId) === run) this.runs.delete(accountId);
      });
  }

  /**
   * Ends the account's queue and its poll passes; `queueOnly` keeps what the polls did (it goes poll-only).
   * `queueOnly` does not wait for the queue's fetch under way: the first poll would spend its budget on it.
   * The queue is aborted and forgotten at once (the poll passes may run), and the fetch ends on its pooled
   * session, which the switch to poll-only closes once released; the aborted loop stops right after it. A
   * full stop still waits for such a fetch: nothing of the account runs once it resolves.
   */
  async stop(accountId: string, queueOnly = false): Promise<void> {
    if (!queueOnly) {
      this.polls.get(accountId)?.pass?.abort();
      this.polls.delete(accountId);
    }
    const run = this.runs.get(accountId);
    run?.abort.abort();
    if (!queueOnly) {
      await Promise.all([run?.done, ...(this.leaving.get(accountId) ?? [])]);
      return;
    }
    if (!run) return;
    this.runs.delete(accountId);
    const left = this.leaving.get(accountId) ?? new Set();
    this.leaving.set(accountId, left.add(run.done));
    void run.done.finally(() => {
      left.delete(run.done);
      if (left.size === 0 && this.leaving.get(accountId) === left) this.leaving.delete(accountId);
    });
  }

  async stopAll(): Promise<void> {
    const ids = new Set([...this.runs.keys(), ...this.polls.keys(), ...this.leaving.keys()]);
    await Promise.all([...ids].map((id) => this.stop(id)));
  }

  /** Undefined when the account has neither a queue nor a poll pass yet (not started, stopped). */
  progress(accountId: string): BodyIndexProgress | undefined {
    const run = this.runs.get(accountId) ?? this.polls.get(accountId);
    return run ? { state: run.state, ...run.counts } : undefined;
  }

  /**
   * One pass for a poll-only account, during its poll, on the poll's own connection `using`, once the poll's
   * sync work is done: newest first, at most `maxBodies` bodies stored and `maxMs` spent (a fetch still
   * running then is left to the poll's connection, which closes after the poll). Same caps, skips and resume
   * as the queue; no pace and no quiet gate: the connection is the poll's, nobody else uses it. Ends at the
   * first refusal or connection failure. Nothing when the account has a queue. Returns the bodies stored.
   */
  async runOn(accountId: string, using: WithClient, budget: PollBudget = {}): Promise<number> {
    if (this.runs.has(accountId)) return 0;
    const { deps } = this;
    const now = deps.now ?? Date.now;
    const maxBodies = budget.maxBodies ?? this.pollBodies;
    const deadline = now() + (budget.maxMs ?? this.pollMs);
    if (maxBodies <= 0 || deadline <= now()) return 0;
    let poll = this.polls.get(accountId);
    if (poll?.pass) return 0;
    if (!poll) {
      poll = {
        state: 'running',
        counts: { filled: 0, total: 0, skipped: 0 },
        fetched: 0,
        pass: null,
        lastLog: 0,
      };
      this.polls.set(accountId, poll);
    }
    const pass = new AbortController();
    poll.pass = pass;
    const own = poll;
    const live = () => !pass.signal.aborted && this.polls.get(accountId) === own;
    const refusal = deps.isRefusal ?? isProviderRefusal;
    const list = deps.list ?? ((a, n, t) => bodyIndexCandidates(deps.db, a, n, t));
    const measure = deps.measure ?? ((a, f, u, w) => measureOver(w ?? deps.withClient)(a, f, u));
    const skip = deps.skip ?? ((ref, reason) => skipBodyIndex(deps.db, ref, reason));
    const counts = async () => {
      try {
        own.counts = await (deps.counts ?? ((id) => bodyIndexCounts(deps.db, id)))(accountId);
      } catch (err) {
        deps.log.debug({ err, accountId }, 'body index: counts not read');
      }
    };
    const leaveOut = async (ref: BodyRef, reason: BodyIndexSkipReason) => {
      this.attempts.delete(ref.id);
      await skip(ref, reason).catch((err) =>
        deps.log.warn({ err, accountId, reason }, 'body index: skip not recorded'),
      );
    };
    /** Counts the failure against the messages; true when the pass should end. */
    const failed = async (err: unknown, refs: BodyRef[]): Promise<boolean> => {
      if (refusal(err)) {
        deps.log.warn(
          { accountId, err },
          'body index on the poll: the provider is refusing, until the next poll',
        );
        return true;
      }
      for (const ref of refs) {
        const n = (this.attempts.get(ref.id) ?? 0) + 1;
        this.attempts.set(ref.id, n);
        if (n >= BODY_INDEX_MAX_ATTEMPTS) await leaveOut(ref, 'failed');
      }
      return ++errors >= BODY_INDEX_MAX_CONSECUTIVE_ERRORS;
    };
    /** `p`, or null once the pass's time is up. */
    const inTime = async <T>(p: Promise<T>): Promise<{ value: T } | null> => {
      const left = deadline - now();
      if (left <= 0) {
        p.catch(() => {});
        return null;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          p.then((value) => ({ value })),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), left);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        p.catch(() => {});
      }
    };

    let stored = 0;
    let errors = 0;
    let fetches = 0;
    const tried = new Set<string>();
    for (const [id, until] of this.setAside) {
      if (until > now()) tried.add(id);
      else this.setAside.delete(id);
    }
    const aside = tried.size > 0;
    try {
      if (own.lastLog === 0) {
        await counts();
        deps.log.info({ accountId, ...own.counts }, 'body index started on the polls of the account');
        own.lastLog = now();
      }
      bodies: while (live() && stored < maxBodies && now() < deadline) {
        const batch = await list(accountId, Math.min(BODY_INDEX_BATCH, maxBodies - stored), tried);
        if (batch.length === 0) {
          own.state = 'done';
          break;
        }
        own.state = 'running';
        const byFolder = new Map<string, BodyRef[]>();
        for (const ref of batch) {
          tried.add(ref.id);
          const refs = byFolder.get(ref.folder);
          if (refs) refs.push(ref);
          else byFolder.set(ref.folder, [ref]);
        }
        for (const [folder, refs] of byFolder) {
          if (!live()) break bodies;
          let sizes: Map<number, number>;
          try {
            const got = await inTime(
              measure(
                accountId,
                folder,
                refs.map((r) => Number(r.uid)),
                using,
              ),
            );
            if (!got) break bodies;
            sizes = got.value;
            errors = 0;
          } catch (err) {
            deps.log.debug({ err, accountId, folder }, 'body index: structures not read');
            if (budget.alive?.() === false) break bodies;
            if (await failed(err, refs)) break bodies;
            continue;
          }
          for (const ref of refs) {
            if (!live() || stored >= maxBodies) break bodies;
            const bytes = sizes.get(Number(ref.uid));
            if (bytes === undefined) {
              await leaveOut(ref, 'gone');
              continue;
            }
            if (bytes > this.maxBytes) {
              await leaveOut(ref, 'too_big');
              continue;
            }
            try {
              // the first fetch of the pass, with at least half a full budget left to it
              const alone = fetches++ === 0 && deadline - now() >= this.pollMs / 2;
              const got = await inTime(deps.bodies.fetchBody(ref, { background: true, using }));
              if (!got) {
                // A body that outlives its pass would come first again at every poll and hold the account's
                // index there for good: after BODY_INDEX_MAX_ATTEMPTS of them the others go first. Set aside
                // in memory, never recorded as left out: a slow server outlives a pass just as well.
                if (alone) this.overran(accountId, ref, now());
                break bodies;
              }
              const body = got.value;
              errors = 0;
              this.attempts.delete(ref.id);
              this.overruns.delete(ref.id);
              if (body.html === null && body.text === null && body.attachments.length === 0) {
                await leaveOut(ref, 'empty');
              } else {
                stored++;
                own.fetched++;
                own.counts = { ...own.counts, filled: own.counts.filled + 1 };
              }
            } catch (err) {
              deps.log.debug(
                { err, accountId, folder: ref.folder, uid: ref.uid },
                'body index: fetch failed',
              );
              if (budget.alive?.() === false) break bodies;
              if (await failed(err, [ref])) break bodies;
            }
          }
        }
      }
      if (stored > 0 || own.state === 'done') await counts();
      // a body set aside is still to do
      const { filled, skipped, total } = own.counts;
      if (aside && own.state === 'done' && filled + skipped < total) own.state = 'running';
      if (now() - own.lastLog >= (deps.logMs ?? BODY_INDEX_LOG_MS)) {
        deps.log.info(
          { accountId, state: own.state, ...own.counts, fetched: own.fetched },
          'body index progress',
        );
        own.lastLog = now();
      }
      return stored;
    } finally {
      if (own.pass === pass) own.pass = null;
    }
  }

  /** The body had a pass to itself and was not fetched at its end. */
  private overran(accountId: string, ref: BodyRef, now: number): void {
    const n = (this.overruns.get(ref.id) ?? 0) + 1;
    if (n < BODY_INDEX_MAX_ATTEMPTS) {
      this.overruns.set(ref.id, n);
      return;
    }
    this.overruns.delete(ref.id);
    this.setAside.set(ref.id, now + BODY_INDEX_SET_ASIDE_MS);
    this.deps.log.warn(
      { accountId, folder: ref.folder, uid: ref.uid, passes: n },
      'body index: a body outlives every poll pass, set aside for a day',
    );
  }

  private async refresh(accountId: string, run: Run): Promise<void> {
    try {
      run.counts = await (this.deps.counts ?? ((id) => bodyIndexCounts(this.deps.db, id)))(accountId);
    } catch (err) {
      this.deps.log.debug({ err, accountId }, 'body index: counts not read');
    }
  }

  /**
   * Resolves true once a fetch may go: no backoff, the user quiet, no sync of the account running. False
   * when aborted meanwhile. Sets the state the health check shows.
   */
  private async gate(accountId: string, run: Run): Promise<boolean> {
    const now = this.deps.now ?? Date.now;
    const sleep = this.deps.sleep ?? abortableSleep;
    const quietMs = this.deps.quietMs ?? BODY_INDEX_QUIET_MS;
    for (;;) {
      if (run.abort.signal.aborted) return false;
      const until = this.deps.cooldownUntil(accountId);
      const cool = until ? Date.parse(until) - now() : 0;
      if (cool > 0) {
        run.state = 'backoff';
        await sleep(cool, run.abort.signal);
        continue;
      }
      const quiet = quietMs - (now() - this.deps.bodies.lastUserActivity());
      const busy = this.deps.syncBusy(accountId);
      if (quiet > 0 || busy) {
        run.state = 'paused';
        await sleep(busy ? Math.max(quiet, BODY_INDEX_POLL_MS) : quiet, run.abort.signal);
        continue;
      }
      run.state = 'running';
      return true;
    }
  }

  private logProgress(accountId: string, run: Run, message: string): void {
    this.deps.log.info({ accountId, state: run.state, ...run.counts, fetched: run.fetched }, message);
  }

  private async loop(accountId: string, run: Run): Promise<void> {
    const { deps } = this;
    const now = deps.now ?? Date.now;
    const sleep = deps.sleep ?? abortableSleep;
    const refusal = deps.isRefusal ?? isProviderRefusal;
    const list = deps.list ?? ((a, n, t) => bodyIndexCandidates(deps.db, a, n, t));
    const measure = deps.measure ?? measureOver(deps.withClient);
    const skip = deps.skip ?? ((ref, reason) => skipBodyIndex(deps.db, ref, reason));
    const signal = run.abort.signal;
    const pause = async (ms: number) => {
      const until = deps.cooldownUntil(accountId);
      const cool = until ? Date.parse(until) - now() : 0;
      run.state = 'backoff';
      await sleep(Math.max(ms, cool), signal);
    };
    const leaveOut = async (ref: BodyRef, reason: BodyIndexSkipReason) => {
      this.attempts.delete(ref.id);
      await skip(ref, reason).catch((err) =>
        deps.log.warn({ err, accountId, reason }, 'body index: skip not recorded'),
      );
      deps.log.debug({ accountId, folder: ref.folder, uid: ref.uid, reason }, 'body index: message left out');
    };
    /** A failed fetch or measure: true when the queue should pause (refusal or too many in a row). */
    let errors = 0;
    const failed = async (err: unknown, refs: BodyRef[]): Promise<boolean> => {
      if (refusal(err)) {
        deps.log.warn({ accountId, err }, 'body index paused: the provider is refusing connections');
        await pause(deps.pauseMs ?? BODY_INDEX_PAUSE_MS);
        return true;
      }
      for (const ref of refs) {
        const n = (this.attempts.get(ref.id) ?? 0) + 1;
        this.attempts.set(ref.id, n);
        if (n >= BODY_INDEX_MAX_ATTEMPTS) await leaveOut(ref, 'failed');
      }
      if (++errors >= BODY_INDEX_MAX_CONSECUTIVE_ERRORS) {
        deps.log.warn({ accountId, err }, 'body index paused after repeated errors');
        errors = 0;
        await pause(deps.pauseMs ?? BODY_INDEX_PAUSE_MS);
        return true;
      }
      return false;
    };

    await this.refresh(accountId, run);
    this.logProgress(accountId, run, 'body index started');
    let lastLog = now();
    // Ids tried in this sweep (fetched, failed, or answered empty without a skip): never twice in a sweep.
    let tried = new Set<string>();
    for (;;) {
      if (signal.aborted) return;
      if (now() - lastLog >= (deps.logMs ?? BODY_INDEX_LOG_MS)) {
        await this.refresh(accountId, run);
        this.logProgress(accountId, run, 'body index progress');
        lastLog = now();
      }
      const batch = await list(accountId, BODY_INDEX_BATCH, tried);
      if (batch.length === 0) {
        await this.refresh(accountId, run);
        if (run.state !== 'done') {
          run.state = 'done';
          this.logProgress(accountId, run, 'body index done');
        }
        await sleep(deps.sweepMs ?? BODY_INDEX_SWEEP_MS, signal);
        tried = new Set();
        continue;
      }
      // The sizes first, one FETCH per folder, under the same gate as a body fetch.
      const sizes = new Map<string, number | undefined>();
      const byFolder = new Map<string, BodyRef[]>();
      for (const ref of batch) {
        const list = byFolder.get(ref.folder);
        if (list) list.push(ref);
        else byFolder.set(ref.folder, [ref]);
      }
      let paused = false;
      for (const [folder, refs] of byFolder) {
        if (!(await this.gate(accountId, run))) return;
        try {
          const got = await measure(
            accountId,
            folder,
            refs.map((r) => Number(r.uid)),
          );
          for (const r of refs) sizes.set(r.id, got.get(Number(r.uid)));
          errors = 0;
        } catch (err) {
          deps.log.debug({ err, accountId, folder }, 'body index: structures not read');
          // a refused folder is tried again after the pause; another failure moves on to the next folder
          if (!refusal(err)) for (const r of refs) tried.add(r.id);
          if (await failed(err, refs)) {
            paused = true;
            break;
          }
        }
      }
      if (paused) continue;
      for (const ref of batch) {
        if (!sizes.has(ref.id)) continue; // its folder failed above
        tried.add(ref.id);
        const bytes = sizes.get(ref.id);
        if (bytes === undefined) {
          await leaveOut(ref, 'gone');
          continue;
        }
        if (bytes > this.maxBytes) {
          await leaveOut(ref, 'too_big');
          continue;
        }
        if (!(await this.gate(accountId, run))) return;
        try {
          const body = await deps.bodies.fetchBody(ref, { background: true });
          errors = 0;
          this.attempts.delete(ref.id);
          if (body.html === null && body.text === null && body.attachments.length === 0) {
            await leaveOut(ref, 'empty');
          } else {
            run.fetched++;
            run.counts = { ...run.counts, filled: run.counts.filled + 1 };
          }
        } catch (err) {
          deps.log.debug({ err, accountId, folder: ref.folder, uid: ref.uid }, 'body index: fetch failed');
          if (refusal(err)) tried.delete(ref.id); // the provider's answer, not the message's: again after the pause
          if (await failed(err, [ref])) break;
        }
        await sleep(this.paceMs, signal);
        if (signal.aborted) return;
      }
      await this.refresh(accountId, run);
    }
  }
}
