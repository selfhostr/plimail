// The JMAP mail engine (the JMAP plan, lots 5 and 6): read-only sync and reading, behind MailEngine.
//
// Sync, one cycle at a time per account, every `pollMs` (push comes with lot 7):
// 1. Mailbox/get of every mailbox: folders, roles, renames (rows follow) and the server's counts, written in
//    one transaction with the mailbox state.
// 2. Email/changes from the stored state, page by page: each page's rows and its new state in one transaction
//    (INV-08). No state, or `cannotCalculateChanges`: a full resync.
// 3. Full resync and the membership check every `fullCheckMs` (INV-07): Email/query of each mailbox. A row
//    is only removed on the server's word for that Email (Email/get answers notFound, or names other
//    mailboxes), and only in a mailbox whose listing was complete: a short or partial list removes nothing
//    (INV-05). An incomplete listing keeps the old state, so the next cycle tries again, and is a problem in
//    the health report. When it does not fit in the memory of the user, the next resync waits `fullCheckMs`.
// 4. The server decides neither how long a cycle lasts nor what it holds: a page that brings nothing new ends a
//    listing, a cycle has a wall clock, `stop()` ends it at once, and what it keeps in memory (ids listed,
//    Emails not written yet) counts in the memory its user may hold of the process (`mailServerMemory`).
//
// UIDs are synthetic (jmap_emails), the account's epoch is every folder's UIDVALIDITY: a lost map raises it.
// A cycle that fails leaves the account `failed` in its health, with the reason, until one succeeds: never a
// silent "OK". Every write to the server is refused (JmapReadOnlyError) before anything is sent.
import type {
  AccountHealth,
  AccountState,
  DraftQuery,
  EngineEventOf,
  EngineEventType,
  FetchBodyOptions,
  FetchedPart,
  Flag,
  HeadersWithFlags,
  InboxRulesOptions,
  InboxRulesOutcome,
  MailEngine,
  MarkAllReadOptions,
  MarkAllReadResult,
  MessageCategory,
  MessageRef,
  MoveGuard,
  MoveResult,
  RemoveDraftOutcome,
  RemoveResult,
  StoredBody,
} from '@plimail/contract';
import {
  BudgetExceededError,
  type BudgetLease,
  type Database,
  decrypt,
  type EventBus,
  type Logger,
  mailServerMemory,
  type SharedBudget,
} from '@plimail/core';
import {
  CategorySettingsCache,
  collectAutoContacts,
  EngineEmitter,
  MessageMismatchError,
  type MessageRow,
  NotFoundError,
  recategorize,
  setCategory,
  snippetFromBody,
  toEngineEvent,
  upsertMessagesIn,
  type WsEvent,
  ws,
} from '@plimail/imap';
import {
  getStoredBody,
  isStoredBody,
  type StoredAttachment,
  sanitizeEmail,
  storeBody,
  withInlineImages,
  withoutCidMarker,
} from '@plimail/mime';
import { type JmapAuth, JmapClient, type JmapClientOptions } from '../client.ts';
import { JmapAuthError, JmapMethodError, JmapProtocolError, JmapTransportError } from '../errors.ts';
import { type JmapSession, MAIL, primaryAccountId } from '../session.ts';
import type { JmapTransport } from '../transport.ts';
import { bodyOfRaw, partsOfRaw } from './body.ts';
import {
  EMAIL_PROPERTIES,
  type JmapEmail,
  type JmapMailbox,
  keywordsToFlags,
  LIGHT_PROPERTIES,
  type LightEmail,
  mailboxFolders,
  rowFromEmail,
} from './mapping.ts';
import * as store from './store.ts';

/** Why a write is refused: JMAP accounts are read-only until the actions exist (lot 8). */
export const JMAP_READ_ONLY_TEXT = 'JMAP accounts are read-only for now: this action is not supported yet';

export class JmapReadOnlyError extends Error {
  override name = 'JmapReadOnlyError';
  constructor() {
    super(JMAP_READ_ONLY_TEXT);
  }
}

export const DEFAULT_POLL_MS = 60_000;
/** INV-07: how often the membership of every mailbox is checked against the rows. */
export const FULL_CHECK_MS = 15 * 60_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const CHANGES_PAGE = 500;
const QUERY_PAGE = 500;
const APPLY_BATCH = 200;
/** One cycle. A first sync that needs longer goes on in the next one: what is written is not fetched again. */
export const CYCLE_MAX_MS = 6 * 60 * 60_000;
/** Pages of Email/changes in one cycle; the state of the last one is stored, the next cycle goes on from it. */
export const MAX_CHANGE_PAGES = 200;
/** An answer that holds ids only: the page asked for, or a whole mailbox of 200,000 from a server that ignores `limit`. */
const MAX_IDS_BYTES = 8 * 1024 * 1024;
/** RFC 8620 §1.2: an Id is 1 to 255 characters. */
const MAX_ID_CHARS = 255;
/** What an id listed costs beside its characters: the string and its places in two sets. */
const ID_OVERHEAD_BYTES = 120;

export type JmapEngineDeps = {
  db: Database;
  log: Logger;
  encryptionKey: string;
  /** The guarded transport (host policy of the instance), or the lab's / a fake server's. */
  transport: JmapTransport;
  bus?: EventBus;
  pollMs?: number;
  fullCheckMs?: number;
  now?: () => number;
  createClient?: (opts: JmapClientOptions) => JmapClient;
  /** The memory shared by every account of the process (default `mailServerMemory`). */
  memory?: SharedBudget;
};

type Run = {
  client: JmapClient;
  ownerId: string;
  timer: ReturnType<typeof setTimeout> | null;
  tail: Promise<void>;
  stopped: boolean;
  state: AccountState;
  connected: boolean;
  lastSyncAt: number | null;
  lastError: string | null;
  lastErrorKey: string | null;
  lastErrorCode: string | null;
  lastErrorAt: number | null;
  problem: string | null;
  failures: number;
  startedAt: number;
  everSynced: boolean;
  cooldownUntil: number | null;
  reindexing: boolean;
  /** A resync listed more than the user's share holds: no other one before this time, it would end the same way. */
  resyncAfter: number;
};

type Classify = ((row: MessageRow) => MessageRow['category']) | null;
type Prepared = { full: JmapEmail[]; light: LightEmail[]; gone: string[]; classify: Classify };
type Applied = {
  inserted: number;
  deleted: number;
  flagsChanged: number;
  fresh: Array<{ id: string; folder: string; row: MessageRow }>;
};

const emptyApplied = (): Applied => ({ inserted: 0, deleted: 0, flagsChanged: 0, fresh: [] });

function add(a: Applied, b: Applied): Applied {
  return {
    inserted: a.inserted + b.inserted,
    deleted: a.deleted + b.deleted,
    flagsChanged: a.flagsChanged + b.flagsChanged,
    fresh: [...a.fresh, ...b.fresh],
  };
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const sameMessageId = (a: string | null, b: string | null): boolean | null => {
  if (!a || !b) return null;
  const norm = (s: string) => s.trim().replace(/^<|>$/g, '').toLowerCase();
  return norm(a) === norm(b);
};

/** The credentials of a row: Basic with a user name, Bearer (an API token) without. */
export function jmapAuthOf(
  row: { authUser: string | null; authPass: string | null },
  encryptionKey: string,
): JmapAuth {
  const secret = row.authPass ? decrypt(row.authPass, encryptionKey) : null;
  if (!secret) throw new Error('JMAP account has no password or token');
  return row.authUser
    ? { type: 'basic', username: row.authUser, password: secret }
    : { type: 'bearer', token: secret };
}

type Ctx = {
  accountId: string;
  run: Run;
  jmapAccountId: string;
  session: JmapSession;
  epoch: number;
  /** When the cycle has to end. */
  deadline: number;
};

type Listing = {
  ids: Set<string>;
  /** As many ids as the server counted, none twice. */
  complete: boolean;
  total: number;
  /** Cut short because it does not fit in the user's share of the memory. */
  tooLarge?: boolean;
};

/** The ids of an answer, checked: what the server sends here is kept and sent back. */
function idsOf(value: unknown, method: string): string[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new JmapProtocolError(`JMAP: ${method} did not answer a list of ids`);
  for (const id of value) {
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_CHARS)
      throw new JmapProtocolError(`JMAP: ${method} answered an id that is not one`);
  }
  return value;
}

export class JmapMailEngine implements MailEngine {
  private readonly deps: JmapEngineDeps;
  private readonly db: Database;
  private readonly log: Logger;
  private readonly runs = new Map<string, Run>();
  private readonly emitter: EngineEmitter;
  private readonly categories: CategorySettingsCache;
  private readonly pollMs: number;
  private readonly fullCheckMs: number;
  private readonly now: () => number;
  private readonly memory: SharedBudget;
  /** Decoded parts read lately, for the attachment stream's windows (each window would download the blob). */
  private readonly partCache = new Map<string, { at: number; data: Uint8Array; type: string }>();

  constructor(deps: JmapEngineDeps) {
    this.deps = deps;
    this.db = deps.db;
    this.log = deps.log;
    this.pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
    this.fullCheckMs = deps.fullCheckMs ?? FULL_CHECK_MS;
    this.now = deps.now ?? Date.now;
    this.memory = deps.memory ?? mailServerMemory;
    this.categories = new CategorySettingsCache(deps.db);
    this.emitter = new EngineEmitter((err, event) =>
      this.log.error({ err, type: event.type }, 'JMAP engine event listener failed'),
    );
  }

  // ---- lifecycle

  async start(accountId: string): Promise<void> {
    const run = this.runs.get(accountId);
    if (run && !run.stopped) {
      if (run.state === 'failed') this.schedule(accountId, 0);
      return;
    }
    const creds = await store.accountCredentials(this.db, accountId);
    if (!creds?.sessionUrl) {
      const message = 'JMAP account settings are missing: add the account again';
      await store.recordSyncError(this.db, accountId, message, 'connection').catch(() => {});
      this.runs.set(accountId, this.failedRun(accountId, creds?.ownerId ?? '', message));
      return;
    }
    let auth: JmapAuth;
    try {
      auth = jmapAuthOf(creds, this.deps.encryptionKey);
    } catch (err) {
      const message = (err as Error).message;
      await store.recordSyncError(this.db, accountId, message, 'auth_failed').catch(() => {});
      this.runs.set(accountId, this.failedRun(accountId, creds.ownerId, message));
      return;
    }
    const make = this.deps.createClient ?? ((o: JmapClientOptions) => new JmapClient(o));
    this.runs.set(accountId, {
      client: make({
        sessionUrl: creds.sessionUrl,
        auth,
        transport: this.deps.transport,
        memory: { budget: this.memory, owner: creds.ownerId },
      }),
      ownerId: creds.ownerId,
      timer: null,
      tail: Promise.resolve(),
      stopped: false,
      state: 'syncing',
      connected: false,
      lastSyncAt: null,
      lastError: null,
      lastErrorKey: null,
      lastErrorCode: null,
      lastErrorAt: null,
      problem: null,
      failures: 0,
      startedAt: this.now(),
      everSynced: false,
      cooldownUntil: null,
      reindexing: false,
      resyncAfter: 0,
    });
    this.schedule(accountId, 0);
  }

  private failedRun(accountId: string, ownerId: string, message: string): Run {
    this.log.warn({ accountId, problem: message }, 'JMAP account not started');
    return {
      client: null as unknown as JmapClient,
      ownerId,
      timer: null,
      tail: Promise.resolve(),
      stopped: true,
      state: 'failed',
      connected: false,
      lastSyncAt: null,
      lastError: message,
      lastErrorKey: null,
      lastErrorCode: null,
      lastErrorAt: this.now(),
      problem: message,
      failures: 1,
      startedAt: this.now(),
      everSynced: false,
      cooldownUntil: null,
      reindexing: false,
      resyncAfter: 0,
    };
  }

  async stop(accountId: string): Promise<void> {
    const run = this.runs.get(accountId);
    if (!run) return;
    run.stopped = true;
    if (run.timer) clearTimeout(run.timer);
    this.runs.delete(accountId);
    // Ends the exchange under way: the cycle then stops at its next step, whatever the server does.
    run.client?.close();
    await run.tail.catch(() => {});
  }

  /** Stops every account; resolves once no cycle runs. */
  async shutdown(): Promise<void> {
    await Promise.all([...this.runs.keys()].map((id) => this.stop(id)));
  }

  async reconnect(accountId: string): Promise<void> {
    await this.stop(accountId);
    await this.start(accountId);
    const run = this.runs.get(accountId);
    if (run && !run.stopped) await this.cycle(accountId, {});
    const after = this.runs.get(accountId);
    if (after?.state === 'failed') throw new Error(after.lastError ?? 'JMAP sync failed');
  }

  private schedule(accountId: string, delayMs: number): void {
    const run = this.runs.get(accountId);
    if (!run || run.stopped) return;
    if (run.timer) clearTimeout(run.timer);
    run.timer = setTimeout(() => {
      run.timer = null;
      void this.cycle(accountId, {}).finally(() => {
        const r = this.runs.get(accountId);
        if (r === run && !run.stopped) {
          const backoff = Math.min(MAX_BACKOFF_MS, this.pollMs * 2 ** Math.max(0, run.failures - 1));
          const wait = run.failures > 0 ? Math.max(this.pollMs, backoff) : this.pollMs;
          run.cooldownUntil = run.failures > 0 ? this.now() + wait : null;
          this.schedule(accountId, wait);
        }
      });
    }, delayMs);
    run.timer.unref?.();
  }

  /** One sync cycle, after the one running (cycles of an account never overlap). Never throws. */
  private cycle(accountId: string, opts: { full?: boolean; onDemand?: boolean }): Promise<void> {
    const run = this.runs.get(accountId);
    if (!run || run.stopped) return Promise.resolve();
    const next = run.tail.then(() => this.runCycle(accountId, run, opts));
    run.tail = next.catch(() => {});
    return run.tail;
  }

  private async runCycle(accountId: string, run: Run, opts: { full?: boolean; onDemand?: boolean }) {
    if (run.stopped) return;
    // A failing account stays failed while it retries: only a cycle that succeeds clears it.
    if (run.state !== 'failed') run.state = 'syncing';
    try {
      const changed = await this.sync(accountId, run, opts.full === true);
      if (run.stopped) return;
      run.failures = 0;
      run.cooldownUntil = null;
      run.state = 'idle';
      run.connected = true;
      run.lastSyncAt = this.now();
      const hadError = run.lastError !== null;
      run.lastError = null;
      run.lastErrorKey = null;
      run.lastErrorCode = null;
      run.lastErrorAt = null;
      await store.stampSync(this.db, accountId);
      if (hadError || !run.everSynced) {
        await store.recordSyncError(this.db, accountId, null, null);
        this.emit(accountId, ws.accountConnected(accountId));
      }
      run.everSynced = true;
      if (changed || opts.onDemand) this.emit(accountId, ws.syncComplete(accountId));
    } catch (err) {
      if (run.stopped) return;
      run.failures++;
      run.state = 'failed';
      run.connected = false;
      const code = err instanceof JmapAuthError ? 'auth_failed' : 'connection';
      const message = `JMAP: ${(err as Error).message ?? String(err)}`;
      run.lastError = message;
      run.lastErrorCode = code;
      run.lastErrorAt = this.now();
      run.problem = `JMAP sync failed: ${message}`;
      this.log.warn({ err, accountId, failures: run.failures }, 'JMAP sync failed');
      await store.recordSyncError(this.db, accountId, message, code).catch(() => {});
      const key = `${code}\u0000${message}`;
      if (run.lastErrorKey !== key) {
        run.lastErrorKey = key;
        this.emit(accountId, ws.accountError(accountId, message, code));
      }
    }
  }

  // ---- sync

  /** One cycle; true when rows changed. Sets `run.problem` (null when the cycle had nothing to report). */
  private async sync(accountId: string, run: Run, forceFull: boolean): Promise<boolean> {
    const session = await run.client.session();
    const jmapAccountId = primaryAccountId(session, MAIL);
    let st = await store.loadState(this.db, accountId);
    if (!st) throw new Error('JMAP account settings are missing');
    if (st.jmapAccountId === null) await store.setJmapAccountId(this.db, accountId, jmapAccountId);
    else if (st.jmapAccountId !== jmapAccountId) {
      // Another JMAP account behind the same session: nothing cached names its mail.
      this.log.warn({ accountId }, 'JMAP account id changed: new epoch, full resync');
      await store.newEpoch(this.db, accountId, jmapAccountId);
      st = await store.loadState(this.db, accountId);
      if (!st) throw new Error('JMAP account settings are missing');
    }
    const deadline = this.now() + CYCLE_MAX_MS;
    const ctx: Ctx = { accountId, run, jmapAccountId, session, epoch: st.epoch, deadline };
    let changed = await this.syncMailboxes(ctx);
    let problem: string | null = null;
    if (!forceFull && this.now() < run.resyncAfter) {
      problem = run.problem;
    } else if (forceFull || st.emailState === null) {
      const r = await this.fullSync(ctx, true);
      changed = r.changed || changed;
      problem = r.problem;
    } else {
      const r = await this.syncChanges(ctx, st.emailState);
      changed = r.changed || changed;
      problem = r.problem;
      const due = !st.lastFullCheckAt || this.now() - st.lastFullCheckAt.getTime() >= this.fullCheckMs;
      if (!problem && due && r.caughtUp) {
        const check = await this.fullSync(ctx, false);
        if (check.changed) {
          this.log.warn({ accountId, repaired: check.applied }, 'JMAP membership check repaired rows');
        }
        changed = check.changed || changed;
        problem = check.problem;
      }
    }
    if (changed) await store.refreshCounts(this.db, accountId);
    run.problem = problem;
    return changed;
  }

  /** Called at every step whose number the server decides. */
  private assertGoing(ctx: Ctx): void {
    if (ctx.run.stopped) throw new Error('the account was stopped');
    if (this.now() > ctx.deadline) throw new Error('the server is too slow: the sync goes on later');
  }

  /** Fetches and writes these Emails; what was fetched counts in the user's memory until it is written. */
  private async batch<T>(
    ctx: Ctx,
    ids: readonly string[],
    destroyed: readonly string[],
    write: (p: Prepared) => Promise<T>,
  ): Promise<T> {
    const held = this.memory.lease(ctx.run.ownerId);
    try {
      return await write(await this.prepare(ctx, ids, destroyed, held));
    } finally {
      held.release();
    }
  }

  private async syncMailboxes(ctx: Ctx): Promise<boolean> {
    const got = await ctx.run.client.call<{ state: string; list: JmapMailbox[] }>('Mailbox/get', {
      accountId: ctx.jmapAccountId,
      ids: null,
      properties: ['id', 'name', 'parentId', 'role', 'totalEmails', 'unreadEmails'],
    });
    if (got.list.length === 0) throw new Error('the server listed no mailbox');
    const result = await store.storeMailboxes(
      this.db,
      ctx.accountId,
      ctx.epoch,
      mailboxFolders(got.list),
      got.state,
    );
    if (result.removed.length > 0) {
      this.log.warn(
        { accountId: ctx.accountId, removed: result.removed },
        'JMAP mailboxes gone, rows dropped',
      );
    }
    if (result.changed && !result.first) this.emit(ctx.accountId, ws.foldersSynced(ctx.accountId));
    if (result.countsChanged) this.emit(ctx.accountId, ws.folderCounts(ctx.accountId));
    return result.removed.length > 0;
  }

  /** `caughtUp` false: the server had more changes than one cycle takes, the next one goes on. */
  private async syncChanges(
    ctx: Ctx,
    since: string,
  ): Promise<{ changed: boolean; problem: string | null; caughtUp: boolean }> {
    let state = since;
    let rowsChanged = false;
    const resync = async (why: string) => {
      this.log.warn({ accountId: ctx.accountId }, `JMAP ${why}: full resync`);
      const r = await this.fullSync(ctx, true);
      return { changed: r.changed || rowsChanged, problem: r.problem, caughtUp: true };
    };
    for (let n = 0; n < MAX_CHANGE_PAGES; n++) {
      this.assertGoing(ctx);
      let page: {
        newState: string;
        hasMoreChanges: boolean;
        created?: unknown;
        updated?: unknown;
        destroyed?: unknown;
      };
      try {
        page = await ctx.run.client.call(
          'Email/changes',
          { accountId: ctx.jmapAccountId, sinceState: state, maxChanges: CHANGES_PAGE },
          undefined,
          { maxBytes: MAX_IDS_BYTES },
        );
      } catch (err) {
        if (err instanceof JmapMethodError && err.type === 'cannotCalculateChanges')
          return resync('cannot calculate changes');
        if (err instanceof JmapTransportError && err.reason === 'too_large')
          return resync('answered too many changes');
        throw err;
      }
      if (page.hasMoreChanges && page.newState === state) throw new Error('Email/changes does not advance');
      const touched = [...idsOf(page.created, 'Email/changes'), ...idsOf(page.updated, 'Email/changes')];
      const destroyed = idsOf(page.destroyed, 'Email/changes');
      // A page is written in one transaction with its state: one far over `maxChanges` is not taken, the resync
      // writes the same mail in batches.
      if (touched.length + destroyed.length > 4 * CHANGES_PAGE) return resync('answered too many changes');
      const applied = await this.batch(ctx, touched, destroyed, (prepared) =>
        this.db.transaction().execute(async (tx) => {
          const a = await this.apply(tx, ctx, prepared, true);
          await store.setEmailState(tx, ctx.accountId, page.newState, null);
          return a;
        }),
      );
      // Page by page: the rows announced are not kept until the last one.
      this.announce(ctx.accountId, applied);
      if (applied.inserted + applied.deleted > 0) rowsChanged = true;
      state = page.newState;
      if (!page.hasMoreChanges) return { changed: rowsChanged, problem: null, caughtUp: true };
    }
    return { changed: rowsChanged, problem: null, caughtUp: false };
  }

  /** Email/get in chunks the session allows; notFound ids returned apart. */
  private async getEmails(
    ctx: Ctx,
    ids: readonly string[],
    properties: readonly string[],
    held: BudgetLease,
  ): Promise<{ list: JmapEmail[]; notFound: string[] }> {
    const size = Math.max(1, Math.min(ctx.session.core.maxObjectsInGet, APPLY_BATCH));
    const list: JmapEmail[] = [];
    const notFound: string[] = [];
    for (const part of chunks(ids, size)) {
      this.assertGoing(ctx);
      const got = await ctx.run.client.call<{ list: JmapEmail[]; notFound?: unknown }>(
        'Email/get',
        { accountId: ctx.jmapAccountId, ids: part, properties },
        undefined,
        { onSize: (bytes) => held.add(bytes) },
      );
      const missing = idsOf(got.notFound, 'Email/get');
      if (got.list.length + missing.length > part.length)
        throw new JmapProtocolError('JMAP: Email/get answered more than it was asked');
      list.push(...got.list);
      notFound.push(...missing);
    }
    return { list, notFound };
  }

  /**
   * What to write for these Email ids: the whole Email when it has no row yet in one of its folders, only
   * its mailboxes and keywords otherwise; `gone` the ids the server no longer has.
   */
  private async prepare(
    ctx: Ctx,
    ids: readonly string[],
    destroyed: readonly string[],
    held: BudgetLease,
  ): Promise<Prepared> {
    const unique = [...new Set(ids)].filter((id) => !destroyed.includes(id));
    const uids = await store.knownUids(this.db, ctx.accountId, unique);
    const folders = await store.rowFolders(this.db, ctx.accountId, [...uids.values()]);
    let paths = await store.folderPaths(this.db, ctx.accountId);
    const lightIds = unique.filter((id) => folders.has(uids.get(id) as number));
    const fullIds = new Set(unique.filter((id) => !lightIds.includes(id)));
    const light = await this.getEmails(ctx, lightIds, LIGHT_PROPERTIES, held);
    const keptLight: LightEmail[] = [];
    let unknownMailbox = false;
    for (const e of light.list) {
      const have = folders.get(uids.get(e.id) as number) ?? new Set<string>();
      const want = Object.keys(e.mailboxIds ?? {}).filter((k) => e.mailboxIds[k]);
      if (want.some((m) => !paths.has(m))) unknownMailbox = true;
      if (want.some((m) => paths.has(m) && !have.has(paths.get(m) as string))) fullIds.add(e.id);
      else keptLight.push(e);
    }
    const full = await this.getEmails(ctx, [...fullIds], EMAIL_PROPERTIES, held);
    for (const e of full.list) {
      if (Object.keys(e.mailboxIds ?? {}).some((m) => !paths.has(m))) unknownMailbox = true;
    }
    if (unknownMailbox) {
      // A mailbox created since this cycle read the list: read it again, or the Email would miss a row.
      await this.syncMailboxes(ctx);
      paths = await store.folderPaths(this.db, ctx.accountId);
      const missing = [...full.list, ...keptLight].some((e) =>
        Object.keys(e.mailboxIds ?? {}).some((m) => e.mailboxIds[m] && !paths.has(m)),
      );
      if (missing) throw new Error('an Email is in a mailbox the server does not list');
    }
    // Read before the transaction: inside it, a query on another connection would wait for this one.
    const classify =
      full.list.length === 0
        ? null
        : await this.categories.classifier(ctx.accountId).catch((err) => {
            this.log.warn(
              { accountId: ctx.accountId, err },
              'JMAP sync: categories not assigned to this batch',
            );
            return null;
          });
    return {
      full: full.list,
      light: keptLight,
      gone: [...new Set([...destroyed, ...light.notFound, ...full.notFound])],
      classify,
    };
  }

  /** Writes what `prepare` read, inside the caller's transaction. */
  private async apply(tx: Database, ctx: Ctx, p: Prepared, incremental: boolean): Promise<Applied> {
    const { accountId } = ctx;
    const out = emptyApplied();
    const paths = await store.folderPaths(tx, accountId);
    const wanted = (e: LightEmail) =>
      Object.keys(e.mailboxIds ?? {})
        .filter((m) => e.mailboxIds[m])
        .map((m) => paths.get(m))
        .filter((p): p is string => typeof p === 'string');

    const goneUids = [...(await store.knownUids(tx, accountId, p.gone)).values()];
    out.deleted += await store.deleteUids(tx, accountId, goneUids);

    // Oldest first, as IMAP numbers them: a first sync's UIDs follow the dates.
    const ordered = [...p.full].sort((a, b) => (a.receivedAt ?? '').localeCompare(b.receivedAt ?? ''));
    const uids = await store.assignUids(tx, accountId, ordered);
    const existing = await store.rowFolders(tx, accountId, [
      ...uids.values(),
      ...(
        await store.knownUids(
          tx,
          accountId,
          p.light.map((e) => e.id),
        )
      ).values(),
    ]);
    const { classify } = p;
    const byFolder = new Map<string, Array<{ row: MessageRow; preview: string }>>();
    for (const e of p.full) {
      const uid = uids.get(e.id) as number;
      const want = wanted(e);
      for (const folder of want) {
        const row = rowFromEmail(e, uid);
        if (classify) row.category = classify(row);
        const list = byFolder.get(folder) ?? [];
        list.push({ row, preview: e.preview ?? '' });
        byFolder.set(folder, list);
      }
      const extra = [...(existing.get(uid) ?? [])].filter((f) => !want.includes(f));
      out.deleted += await store.deleteRows(tx, accountId, uid, extra);
    }
    for (const [folder, list] of byFolder) {
      const written = await upsertMessagesIn(
        tx,
        accountId,
        folder,
        list.map((l) => l.row),
      );
      const fresh = written.filter((w) => w.isNew);
      out.inserted += fresh.length;
      const byUid = new Map(list.map((l) => [l.row.uid, l]));
      await store.fillSnippets(
        tx,
        fresh.map((w) => ({ id: w.id, preview: byUid.get(w.uid)?.preview ?? '' })),
      );
      if (incremental) {
        for (const w of fresh) {
          const l = byUid.get(w.uid);
          if (l) out.fresh.push({ id: w.id, folder, row: l.row });
        }
      }
    }
    const lightUids = await store.knownUids(
      tx,
      accountId,
      p.light.map((e) => e.id),
    );
    for (const e of p.light) {
      const uid = lightUids.get(e.id);
      if (uid === undefined) continue;
      const want = wanted(e);
      const extra = [...(existing.get(uid) ?? [])].filter((f) => !want.includes(f));
      out.deleted += await store.deleteRows(tx, accountId, uid, extra);
      out.flagsChanged += await store.setRowFlags(tx, accountId, uid, keywordsToFlags(e.keywords));
    }
    return out;
  }

  /** new_messages for unread mail new in INBOX, flags_synced for flag changes others made. */
  private announce(accountId: string, a: Applied): void {
    const inbox = a.fresh.filter((m) => m.folder === 'INBOX' && !m.row.isRead);
    if (inbox.length > 0) {
      const messages = inbox.map((m) => ({
        id: m.id,
        accountId,
        folder: m.folder,
        uid: m.row.uid,
        messageId: m.row.messageId,
        subject: m.row.subject,
        fromName: m.row.fromName,
        fromEmail: m.row.fromEmail,
        date: m.row.date.toISOString(),
        isRead: m.row.isRead,
        isStarred: m.row.isStarred,
      }));
      this.emit(
        accountId,
        ws.newMessages({
          accountId,
          folder: 'INBOX',
          messages,
          count: messages.length,
          alertMessages: messages,
          alertCount: messages.length,
        }),
      );
      void collectAutoContacts(
        this.db,
        accountId,
        inbox.map((m) => m.row),
      ).catch((err) => this.log.warn({ accountId, err }, 'JMAP sync: auto-contacts not collected'));
    }
    if (a.flagsChanged > 0) this.emit(accountId, ws.flagsSynced(accountId));
  }

  /**
   * Lists every mailbox and makes the rows agree. `writeState`: a resync, whose state (read before the
   * listing) is stored once every listing was complete; otherwise the membership check, which leaves the
   * state alone.
   */
  private async fullSync(
    ctx: Ctx,
    writeState: boolean,
  ): Promise<{ changed: boolean; problem: string | null; applied: number }> {
    const { accountId } = ctx;
    if (writeState && (await store.hasRowsWithoutMap(this.db, accountId))) {
      // Rows no Email id names (a lost or rebuilt map): their UIDs could be given to other Emails.
      this.log.warn({ accountId }, 'JMAP rows without an Email id: new epoch');
      ctx.epoch = await store.newEpoch(this.db, accountId, ctx.jmapAccountId);
      await this.syncMailboxes(ctx);
    }
    const before = writeState
      ? (await ctx.run.client.call<{ state: string }>('Email/get', { accountId: ctx.jmapAccountId, ids: [] }))
          .state
      : null;
    const paths = await store.folderPaths(this.db, accountId);
    const listed = new Map<string, Listing>();
    const held = this.memory.lease(ctx.run.ownerId);
    try {
      return await this.fullSyncOf(ctx, before, paths, listed, held);
    } finally {
      held.release();
    }
  }

  private async fullSyncOf(
    ctx: Ctx,
    before: string | null,
    paths: Map<string, string>,
    listed: Map<string, Listing>,
    held: BudgetLease,
  ): Promise<{ changed: boolean; problem: string | null; applied: number }> {
    const { accountId } = ctx;
    for (const mailboxId of paths.keys()) {
      listed.set(mailboxId, await this.listMailbox(ctx, mailboxId, held));
    }
    const all = new Set<string>();
    for (const l of listed.values()) for (const id of l.ids) all.add(id);
    let total = emptyApplied();
    const write = async (part: readonly string[]) => {
      const applied = await this.batch(ctx, part, [], (prepared) =>
        this.db.transaction().execute((tx) => this.apply(tx, ctx, prepared, false)),
      );
      total = add(total, applied);
    };
    for (const part of chunks([...all], APPLY_BATCH)) await write(part);
    // Rows the listings did not name, in mailboxes listed completely: removed only on the server's word.
    const byPath = new Map([...paths].map(([m, p]) => [p, m]));
    const orphans: Array<{ uid: number; folder: string }> = [];
    const suspects = new Set<string>();
    for (const r of await store.accountRows(this.db, accountId)) {
      const mailboxId = byPath.get(r.folder);
      const l = mailboxId ? listed.get(mailboxId) : undefined;
      if (!l?.complete) continue;
      if (r.emailId === null) orphans.push(r);
      else if (!l.ids.has(r.emailId)) suspects.add(r.emailId);
    }
    for (const part of chunks([...suspects], APPLY_BATCH)) await write(part);
    if (before !== null)
      ctx.run.resyncAfter = [...listed.values()].some((l) => l.tooLarge) ? this.now() + this.fullCheckMs : 0;
    const incomplete = [...listed].filter(([, l]) => !l.complete).map(([m]) => paths.get(m));
    total = add(
      total,
      await this.db.transaction().execute(async (tx) => {
        const a = emptyApplied();
        for (const o of orphans) a.deleted += await store.deleteRows(tx, accountId, o.uid, [o.folder]);
        const at = new Date(this.now());
        if (before !== null && incomplete.length === 0) await store.setEmailState(tx, accountId, before, at);
        else await store.stampFullCheck(tx, accountId, at);
        return a;
      }),
    );
    if (total.flagsChanged > 0) this.emit(accountId, ws.flagsSynced(accountId));
    const problem =
      incomplete.length > 0
        ? `JMAP: the server listed only part of ${incomplete.join(', ')}; nothing was removed there`
        : null;
    if (problem) this.log.error({ accountId, incomplete }, 'JMAP mailbox listing incomplete');
    return {
      changed: total.inserted + total.deleted > 0,
      problem,
      applied: total.inserted + total.deleted + total.flagsChanged,
    };
  }

  /**
   * Every Email id of a mailbox; `complete` when as many came as the server counted, none twice. The listing ends,
   * incomplete, on a page that brings nothing new and when the user's share of the memory is full.
   */
  private async listMailbox(ctx: Ctx, mailboxId: string, held: BudgetLease): Promise<Listing> {
    const ids = new Set<string>();
    let received = 0;
    let total = -1;
    for (;;) {
      this.assertGoing(ctx);
      const page = await ctx.run.client.call<{ ids: unknown; total?: number }>(
        'Email/query',
        {
          accountId: ctx.jmapAccountId,
          filter: { inMailbox: mailboxId },
          sort: [{ property: 'receivedAt', isAscending: false }],
          position: received,
          limit: QUERY_PAGE,
          calculateTotal: true,
        },
        undefined,
        { maxBytes: MAX_IDS_BYTES },
      );
      if (typeof page.total === 'number') total = page.total;
      const fresh = idsOf(page.ids, 'Email/query');
      const known = ids.size;
      try {
        for (const id of fresh) {
          if (ids.has(id)) continue;
          // Half of the share (about 900,000 mails): the other half stays for the mails themselves.
          if (held.held > this.memory.perOwner / 2)
            throw new BudgetExceededError('ids of one account', 'owner');
          held.add(ID_OVERHEAD_BYTES + id.length);
          ids.add(id);
        }
      } catch (err) {
        if (!(err instanceof BudgetExceededError)) throw err;
        this.log.warn({ err, accountId: ctx.accountId, listed: ids.size }, 'JMAP listing cut short');
        return { ids, complete: false, total, tooLarge: err.scope === 'owner' };
      }
      received += fresh.length;
      if (ids.size === known || (total >= 0 && received >= total)) break;
    }
    return { ids, complete: total >= 0 && received === total && ids.size === total, total };
  }

  // ---- events

  private emit(accountId: string, e: WsEvent): void {
    const event = toEngineEvent(e);
    if (!event) return;
    this.emitter.emit(event);
    const owner = this.runs.get(accountId)?.ownerId;
    if (this.deps.bus && owner) this.deps.bus.publish(owner, event);
  }

  on<T extends EngineEventType>(type: T, fn: (event: EngineEventOf<T>) => void): () => void {
    return this.emitter.on(type, fn);
  }

  // ---- MailEngine: sync on demand

  async reindex(accountId: string): Promise<void> {
    const run = this.runs.get(accountId);
    if (!run || run.stopped) throw new Error('JMAP account not started');
    run.reindexing = true;
    try {
      await this.cycle(accountId, { full: true });
    } finally {
      run.reindexing = false;
    }
  }

  reindexRunning(accountId: string): boolean {
    return this.runs.get(accountId)?.reindexing === true;
  }

  async syncFolders(accountId: string): Promise<void> {
    await this.cycle(accountId, {});
  }

  async syncFolder(accountId: string, _folder: string): Promise<void> {
    await this.cycle(accountId, { onDemand: true });
  }

  /** The "sync now" button. */
  async syncNow(accountId: string): Promise<void> {
    await this.cycle(accountId, {});
  }

  async reloadSyncSelection(_accountId: string): Promise<void> {}

  /** `lastErrorCode`, `lastErrorAt`: beyond AccountHealth, for the accounts contract's `sync_status`. */
  health(accountId: string): AccountHealth & { lastErrorCode: string | null; lastErrorAt: string | null } {
    const run = this.runs.get(accountId);
    const now = this.now();
    if (!run) {
      return {
        connected: false,
        idling: false,
        mode: null,
        lastSyncAt: null,
        lastError: null,
        lastErrorCode: null,
        lastErrorAt: null,
        cooldownUntil: null,
        state: 'stopped',
        problem: null,
        lastSyncAgeMs: 0,
      };
    }
    const age = now - (run.lastSyncAt ?? run.startedAt);
    let problem = run.state === 'failed' ? (run.problem ?? run.lastError ?? 'JMAP sync failed') : run.problem;
    // A sync that has not succeeded for long is a problem even while no cycle reports one.
    const staleAfter = Math.max(10 * 60_000, 5 * this.pollMs);
    if (!problem && age > staleAfter)
      problem = `JMAP: no successful sync for ${Math.round(age / 60_000)} min`;
    return {
      connected: run.connected,
      idling: false,
      mode: run.connected ? 'poll' : null,
      lastSyncAt: run.lastSyncAt === null ? null : new Date(run.lastSyncAt).toISOString(),
      lastError: run.lastError,
      lastErrorCode: run.lastErrorCode,
      lastErrorAt: run.lastErrorAt === null ? null : new Date(run.lastErrorAt).toISOString(),
      cooldownUntil: run.cooldownUntil === null ? null : new Date(run.cooldownUntil).toISOString(),
      state: run.state,
      problem,
      lastSyncAgeMs: age,
    };
  }

  statusCadence(_accountId: string): null {
    return null;
  }

  // ---- MailEngine: reading

  /** The Email at the ref, checked: same epoch (UIDVALIDITY), same Message-ID. */
  private async resolve(ref: MessageRef): Promise<{ at: store.MessageAt; run: Run; jmapAccountId: string }> {
    const run = this.runs.get(ref.accountId);
    if (!run || run.stopped || !run.client) throw new Error('JMAP account not started');
    const st = await store.loadState(this.db, ref.accountId);
    if (!st?.jmapAccountId) throw new Error('JMAP account not synced yet');
    if (ref.uidValidity !== undefined && ref.uidValidity !== st.epoch)
      throw new MessageMismatchError('uidvalidity_changed', `${ref.folder} was renumbered`);
    const at = await store.messageAt(this.db, ref.accountId, ref.folder, ref.uid);
    if (!at?.emailId) throw new NotFoundError(`no message at UID ${ref.uid} in ${ref.folder}`);
    if (sameMessageId(ref.messageId, at.messageId) === false)
      throw new MessageMismatchError('mismatch', `UID ${ref.uid} in ${ref.folder} holds another message`);
    return { at, run, jmapAccountId: st.jmapAccountId };
  }

  private async blobOf(r: { at: store.MessageAt; run: Run; jmapAccountId: string }): Promise<Uint8Array> {
    let blobId = r.at.blobId;
    if (!blobId) {
      const got = await r.run.client.call<{ list: Array<{ blobId: string }> }>('Email/get', {
        accountId: r.jmapAccountId,
        ids: [r.at.emailId],
        properties: ['blobId'],
      });
      blobId = got.list[0]?.blobId ?? null;
      if (!blobId) throw new NotFoundError('the message is gone from the server');
    }
    return r.run.client.download(r.jmapAccountId, blobId, { type: 'message/rfc822', name: 'message.eml' });
  }

  async fetchRaw(ref: MessageRef): Promise<Uint8Array> {
    return this.blobOf(await this.resolve(ref));
  }

  async fetchBody(ref: MessageRef, _opts: FetchBodyOptions = {}): Promise<StoredBody> {
    const r = await this.resolve(ref);
    const stored = await getStoredBody(this.db, r.at.id);
    let body: { html: string | null; text: string | null; attachments: StoredAttachment[] };
    const whole = stored && isStoredBody(stored) ? await withInlineImages(this.db, stored.html) : null;
    if (whole?.missing.length)
      this.log.warn(
        { id: r.at.id, missing: whole.missing.length },
        'stored JMAP body without its images, fetching it again',
      );
    if (stored && whole?.missing.length === 0) {
      body = {
        html: withoutCidMarker(whole.html),
        text: stored.text || null,
        attachments: stored.attachments,
      };
    } else {
      const raw = await this.blobOf(r);
      const read = await bodyOfRaw(raw);
      // The same sanitizer and the same store as IMAP bodies.
      const html = read.html ? sanitizeEmail(read.html) : null;
      const attachments: StoredAttachment[] = read.attachments.map((a) => ({ ...a }));
      const written = await storeBody(
        this.db,
        r.at.id,
        {
          html,
          text: read.text,
          attachments,
          snippet: snippetFromBody(read.text, read.html),
          cidsComplete: read.cidsComplete,
        },
        stored ? { over: { html: stored.html, text: stored.text, uid: ref.uid, folder: ref.folder } } : {},
      );
      if (!written) this.log.warn({ id: r.at.id }, 'JMAP body not stored: the row changed during the fetch');
      body = { html, text: read.text, attachments };
    }
    return {
      html: body.html,
      text: body.text,
      attachments: body.attachments.map((a) => ({
        partId: String(a.part ?? ''),
        filename: typeof a.filename === 'string' && a.filename !== '' ? a.filename : null,
        contentType: typeof a.type === 'string' && a.type !== '' ? a.type : 'application/octet-stream',
        size: typeof a.size === 'number' ? a.size : 0,
        contentId:
          typeof a.contentId === 'string' && a.contentId !== '' ? a.contentId.replace(/^<|>$/g, '') : null,
      })),
    };
  }

  async fetchParts(ref: MessageRef, partIds: string[]): Promise<FetchedPart[]> {
    const raw = await this.fetchRaw(ref);
    return partsOfRaw(raw, partIds);
  }

  /** One window of a decoded part, for the attachment stream; the part is kept two minutes for the next windows. */
  async readPartWindow(
    ref: MessageRef,
    partId: string,
    window: { start: number; length: number; binary?: boolean; meta?: boolean },
  ): Promise<{
    bytes: Uint8Array;
    binary: boolean;
    meta?: { type: string; encoding: string | null; size: number | null };
  } | null> {
    const key = `${ref.accountId}\u0000${ref.folder}\u0000${ref.uid}\u0000${ref.uidValidity ?? ''}\u0000${partId}`;
    const now = this.now();
    for (const [k, v] of this.partCache) if (now - v.at > 120_000) this.partCache.delete(k);
    let hit = this.partCache.get(key);
    if (!hit) {
      const [part] = await this.fetchParts(ref, [partId]);
      if (!part) return null;
      hit = { at: now, data: part.data, type: part.contentType };
      if (this.partCache.size >= 4) this.partCache.delete(this.partCache.keys().next().value as string);
      this.partCache.set(key, hit);
    }
    const out: {
      bytes: Uint8Array;
      binary: boolean;
      meta?: { type: string; encoding: string | null; size: number | null };
    } = {
      bytes: hit.data.subarray(Math.min(window.start, hit.data.byteLength), window.start + window.length),
      binary: true,
    };
    if (window.meta) out.meta = { type: hit.type, encoding: null, size: hit.data.byteLength };
    return out;
  }

  fetchHeaders(ref: MessageRef): Promise<Uint8Array>;
  fetchHeaders(ref: MessageRef, opts: { withFlags: true }): Promise<HeadersWithFlags>;
  async fetchHeaders(ref: MessageRef, opts?: { withFlags: true }): Promise<Uint8Array | HeadersWithFlags> {
    const r = await this.resolve(ref);
    const raw = await this.blobOf(r);
    const text = Buffer.from(raw).toString('latin1');
    const end = text.search(/\r?\n\r?\n/);
    const headers = end < 0 ? raw : raw.subarray(0, end + (text[end] === '\r' ? 4 : 2));
    if (!opts?.withFlags) return headers;
    const got = await r.run.client.call<{ list: LightEmail[] }>('Email/get', {
      accountId: r.jmapAccountId,
      ids: [r.at.emailId],
      properties: ['keywords'],
    });
    const email = got.list[0];
    if (!email) throw new NotFoundError('the message is gone from the server');
    return { headers, flags: keywordsToFlags(email.keywords) };
  }

  /** From the synced rows: the server is not searched (lot 10). */
  async findUidByMessageId(accountId: string, folder: string, messageId: string): Promise<number | null> {
    const row = await this.db
      .selectFrom('messages')
      .select('uid')
      .where('account_id', '=', accountId)
      .where('folder', '=', folder)
      .where('message_id', '=', messageId)
      .executeTakeFirst();
    return row ? Number(row.uid) : null;
  }

  async findDrafts(_accountId: string, _folder: string, _query: DraftQuery): Promise<MessageRef[]> {
    return [];
  }

  // ---- MailEngine: database only (no server write)

  setCategory(userId: string, messageRowIds: string[], category: MessageCategory): Promise<string[]> {
    return setCategory(this.db, userId, messageRowIds, category);
  }

  recategorize(accountId: string): Promise<number | null> {
    return recategorize(this.db, accountId);
  }

  invalidateCategories(userId: string): void {
    this.categories.invalidate(userId);
  }

  // ---- MailEngine: writes, refused before anything reaches the server

  async setFlags(_refs: MessageRef[], _flags: Flag[], _mode: 'add' | 'remove'): Promise<void> {
    throw new JmapReadOnlyError();
  }

  async move(_refs: MessageRef[], _target: string): Promise<MoveResult> {
    throw new JmapReadOnlyError();
  }

  guardMove(_refs: MessageRef[]): MoveGuard {
    return { release() {} };
  }

  async remove(_refs: MessageRef[]): Promise<RemoveResult> {
    throw new JmapReadOnlyError();
  }

  async removeDraft(_accountId: string, _folder: string, _uid: number): Promise<RemoveDraftOutcome> {
    throw new JmapReadOnlyError();
  }

  async emptyFolder(_accountId: string, _folder: string): Promise<number> {
    throw new JmapReadOnlyError();
  }

  async append(
    _accountId: string,
    _folder: string,
    _raw: Uint8Array,
    _flags: Flag[],
    _internalDate?: Date,
  ): Promise<number | null> {
    throw new JmapReadOnlyError();
  }

  async markAllRead(
    _accountId: string,
    _folder: string,
    _o?: MarkAllReadOptions,
  ): Promise<MarkAllReadResult> {
    throw new JmapReadOnlyError();
  }

  /** Inbox rules move and mark mail: not run on a read-only account. */
  async applyInboxRules(
    _accountId: string,
    _rowIds: string[],
    _o?: InboxRulesOptions,
  ): Promise<InboxRulesOutcome> {
    throw new JmapReadOnlyError();
  }

  async copy(_refs: MessageRef[], _target: string): Promise<never> {
    throw new JmapReadOnlyError();
  }

  async setKeywords(_refs: MessageRef[], _keywords: string[], _mode: 'add' | 'remove'): Promise<never> {
    throw new JmapReadOnlyError();
  }

  async createFolder(_accountId: string, _path: string): Promise<string> {
    throw new JmapReadOnlyError();
  }

  async renameFolder(_accountId: string, _oldPath: string, _newPath: string): Promise<void> {
    throw new JmapReadOnlyError();
  }

  async deleteFolder(_accountId: string, _path: string): Promise<void> {
    throw new JmapReadOnlyError();
  }

  async supportsUidExpunge(_accountId: string): Promise<boolean> {
    return false;
  }
}
