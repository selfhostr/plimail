// Runs one folder sync against a real server and the database: SELECT, the queries the planner
// asks for, the plan applied batch by batch, and the checkpoint last (SPEC sections 5 and 6).
//
// The checkpoint is what lets the next sync skip work, so it is written only once every part of
// the plan is in the database. Anything short of that (a UID the server refused, a batch that
// kept failing, an abort, the epoch changing underneath) leaves the rows written so far, which
// the next sync picks up, and no checkpoint.

import type { FetchMessageObject, ImapFlow } from 'imapflow';
import { sql } from 'kysely';
import type { StructNode } from '../../body/structure.ts';
import { applyCarried } from '../../categories/store.ts';
import { type NewMessagePayload, ws } from '../../events/index.ts';
import { collectAutoContacts } from '../../readmodel/contacts.ts';
import { readSnippet, storeSnippets } from '../../readmodel/snippets.ts';
import { isBlocked } from '../../rules/evaluate.ts';
import {
  type CachedFolder,
  DEFAULT_SYNC_OPTIONS,
  type FlagResyncState,
  type FlagUpdate,
  NO_FLAG_RESYNC,
  type PlanResult,
  planFolderSync,
  planSyncQueries,
  type ServerCapabilities,
  type ServerFolder,
  type ServerMessage,
  type SyncAnswers,
  type SyncOptions,
  type SyncPlan,
  type SyncQueries,
} from '../plan.ts';
import { formatUidSet, type Uid } from '../uidSet.ts';
import { calendarPartsOf, type NewCalendarPart, type NewMessagesEvent } from './calendarParts.ts';
import { FetchLadder, imapErrorText } from './fetchLadder.ts';
import { loadFolderRoles } from './folderList.ts';
import { GONE_TTL_MS } from './gone.ts';
import { fetchQueries, flagsOf, type MessageRow, rowFromEnvelope, rowFromHeaders } from './rows.ts';
import {
  applyServerFlags,
  dbNow,
  loadFolder,
  prepareFolder,
  recordCheckpoint,
  recordUnfetchable,
  refreshCachedCounts,
  repairReadState,
  stampFirstSync,
  upsertMessages,
  writtenOffUids,
} from './store.ts';
import {
  type FolderSyncOptions,
  type FolderSyncResult,
  GENERIC_BACKFILL,
  type NewMailScreen,
  type SyncDeps,
} from './types.ts';

/** A full UID set read while the mailbox moved is retried this many times before giving up. */
const MEMBERSHIP_ATTEMPTS = 2;
/** `backfill_progress` every this many batches (rule 52). */
const PROGRESS_EVERY = 10;
/** A first INBOX sync treats the unread among this many newest messages as new, as a connect did before. */
const FIRST_SYNC_ANNOUNCED = 20;
/** A sync reads the preview of this many of its newest new messages, so lists show text at once. */
const NEW_ROW_PREVIEWS = 20;
/** The start of a text part read for such a preview. */
const PREVIEW_BYTES = 64 * 1024;

class Incomplete extends Error {}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** SELECT the selected mailbox again, in the same mode, so EXISTS and UIDNEXT are read together. */
function reselect(client: ImapFlow, path: string): Promise<unknown> {
  return client.mailboxOpen(path, { readOnly: client.mailbox !== false && client.mailbox.readOnly });
}

/** Select `path` for the duration of `fn`, under imapflow's mailbox lock. */
async function inFolder<T>(client: ImapFlow, path: string, fn: () => Promise<T>): Promise<T> {
  const wasSelected = client.mailbox !== false && client.mailbox.path === path;
  const lock = await client.getMailboxLock(path);
  try {
    // imapflow does not SELECT an already-selected mailbox again, and NOOP updates EXISTS but never
    // UIDNEXT: a pooled session would plan against a stale UIDNEXT and refuse every new UID. SELECT again.
    if (wasSelected) await reselect(client, path);
    return await fn();
  } finally {
    lock.release();
  }
}

/** The SELECT answer. One that does not describe a mailbox is refused rather than read as empty. */
export function serverFolder(client: ImapFlow, path: string): ServerFolder {
  const mb = client.mailbox;
  if (mb === false || mb.path !== path) throw new Error(`${path} is not the selected mailbox`);
  const uidValidity = Number(mb.uidValidity);
  if (!Number.isSafeInteger(uidValidity) || uidValidity < 1) throw new Error(`${path}: invalid UIDVALIDITY`);
  if (!Number.isSafeInteger(mb.uidNext) || mb.uidNext < 1) throw new Error(`${path}: invalid UIDNEXT`);
  if (!Number.isSafeInteger(mb.exists) || mb.exists < 0) throw new Error(`${path}: invalid EXISTS`);
  return {
    uidValidity,
    uidNext: mb.uidNext,
    exists: mb.exists,
    highestModSeq: mb.noModseq || mb.highestModseq === undefined ? null : BigInt(mb.highestModseq),
  };
}

export function serverCapabilities(client: ImapFlow, trustChangedSince: boolean): ServerCapabilities {
  // Without a usable modseq the planner falls back to a flag window plus the UNSEEN repair. QRESYNC
  // is not claimed: imapflow does not hand out VANISHED for a FETCH, and the planner does not need it.
  return { condstore: trustChangedSince && client.enabled.has('CONDSTORE'), qresync: false };
}

async function searchUids(
  client: ImapFlow,
  query: Parameters<ImapFlow['search']>[0],
  what: string,
): Promise<Uid[]> {
  const found = await client.search(query, { uid: true, strict: true });
  // A NO or BAD answer resolves false. "Nothing" and "could not ask" must never be confused.
  if (!Array.isArray(found)) throw new Error(`UID SEARCH ${what} was refused`);
  return found;
}

/**
 * How the full UID set is read. `fetch` is the fallback once UID SEARCH ALL kept disagreeing with EXISTS:
 * some servers answer a SEARCH from an index that lags the mailbox, while UID FETCH 1:* (UID) walks it.
 */
type MembershipVia = 'search' | 'fetch';

async function readAllUids(client: ImapFlow, via: MembershipVia): Promise<Uid[]> {
  if (via === 'search') return searchUids(client, { all: true }, 'ALL');
  const list = await client.fetchAll('1:*', { uid: true }, { uid: true });
  return list.map((m) => m.uid);
}

function toServerMessages(list: readonly FetchMessageObject[]): ServerMessage[] {
  return list.map((m) => ({ uid: m.uid, flags: flagsOf(m), modseq: m.modseq ?? null }));
}

async function answerQueries(
  client: ImapFlow,
  queries: SyncQueries,
  via: MembershipVia,
): Promise<SyncAnswers> {
  const answers: SyncAnswers = {};
  if (queries.changedSince !== null) {
    const changed = await client.fetchAll(
      '1:*',
      { uid: true, flags: true },
      { uid: true, changedSince: queries.changedSince },
    );
    answers.changed = toServerMessages(changed);
  }
  if (queries.searchNew) {
    const [lo, hi] = queries.searchNew;
    answers.newUids = await searchUids(client, { uid: `${lo}:${hi}` }, 'new');
  }
  if (queries.flagScan !== null) {
    answers.flags = toServerMessages(
      await client.fetchAll(queries.flagScan, { uid: true, flags: true }, { uid: true }),
    );
  }
  if (queries.searchAll) answers.allUids = await readAllUids(client, via);
  return answers;
}

function flagKey(accountId: string, path: string): string {
  return `${accountId}\u0000${path}`;
}

/** The flag resync state of the folder, for its current epoch; undefined when the caller keeps none. */
function flagStateOf(
  deps: SyncDeps,
  accountId: string,
  path: string,
  uidValidity: number,
): FlagResyncState | undefined {
  if (!deps.flagResync) return undefined;
  const kept = deps.flagResync.get(flagKey(accountId, path));
  return kept && kept.uidValidity === uidValidity ? kept.state : NO_FLAG_RESYNC;
}

type Planned = {
  plan: SyncPlan;
  queries: SyncQueries;
  server: ServerFolder;
  cached: CachedFolder;
  cachedUnreadBefore: number;
};

async function makePlan(
  deps: SyncDeps,
  client: ImapFlow,
  accountId: string,
  path: string,
  caps: ServerCapabilities,
  options: SyncOptions,
): Promise<Planned | { retry: string }> {
  let last: PlanResult | null = null;
  // Bounded: SEARCH twice, then one UID FETCH walk, and the sync ends incomplete (the engine surfaces a
  // folder that keeps ending so).
  const attempts: MembershipVia[] = [...Array(MEMBERSHIP_ATTEMPTS).fill('search'), 'fetch'];
  for (const [attempt, via] of attempts.entries()) {
    // The FETCH walk is only for a UID set that disagreed with EXISTS.
    if (via === 'fetch' && last?.kind !== 'retry') break;
    // NOOP would refresh EXISTS but keep the stale UIDNEXT that made the set look inconsistent.
    if (attempt > 0) await reselect(client, path);
    if (via === 'fetch') {
      deps.log.info(
        { accountId, folder: path },
        'sync: UID SEARCH ALL disagrees with EXISTS, reading the UIDs by FETCH',
      );
    }
    const server = serverFolder(client, path);
    const loaded = await loadFolder(deps.db, accountId, path);
    // The database clock: rows carry `synced_at` from it, and the planner compares the two.
    const now = await dbNow(deps.db);
    const queries = planSyncQueries(
      loaded.cached,
      server,
      caps,
      now,
      options,
      flagStateOf(deps, accountId, path, server.uidValidity),
    );
    let result: PlanResult;
    try {
      let answers = await answerQueries(client, queries, via);
      result = planFolderSync({ cached: loaded.cached, server, queries, answers, now, options });
      if (result.kind === 'need-membership') {
        deps.log.info({ accountId, folder: path, reason: result.reason }, 'sync: reading the full UID set');
        answers = { ...answers, allUids: await readAllUids(client, via) };
        result = planFolderSync({ cached: loaded.cached, server, queries, answers, now, options });
      }
    } catch (err) {
      // The fallback is a last resort: a server that refuses it leaves the sync incomplete, as before.
      if (via === 'search' || !client.usable) throw err;
      deps.log.warn(
        { accountId, folder: path, err: imapErrorText(err) },
        'sync: UID FETCH of the full set failed',
      );
      break;
    }
    if (result.kind === 'plan') {
      return {
        plan: result,
        queries,
        server,
        cached: loaded.cached,
        cachedUnreadBefore: loaded.cachedUnread,
      };
    }
    last = result;
    deps.log.warn({ accountId, folder: path, result }, 'sync: server answers disagree with each other');
  }
  return { retry: last?.kind === 'retry' ? last.reason : 'membership could not be settled' };
}

type FetchState = {
  queue: Uid[];
  ladder: FetchLadder;
  batchesDone: number;
  totalBatches: number;
  /** For `backfill_progress`: rows cached before this sync, and the server's count. */
  progressBase: number;
  progressTotal: number;
  /** `backfill_progress` was sent at the start: `backfill_complete` closes it. */
  reportsProgress: boolean;
  /** The sync threw: the rows it wrote are settled, but it filled nothing. */
  failed: boolean;
  inserted: Array<{ id: string; row: MessageRow }>;
  /** INBOX only: invitations held back until the inbox rules ran, so their refs name where the mail ended up. */
  invites: NewMessagesEvent['messages'];
  omitted: number;
  /** Set when a UID was skipped: the plan is then not fully applied. */
  skipped: number;
  /** A new account's first INBOX sync: the unread among its newest rows are news (see firstInboxNews). */
  firstNews: boolean;
  /** Their senders are still to be remembered: as soon as those rows are in, not after the whole fill. */
  contactsDue: boolean;
  /** Previews still to read from the next written batch (the sync's newest new messages). */
  previews: number;
  /** UIDs a move held (I6): not written, so the plan is not fully applied either. */
  held: number;
  /** Rows a move dropped that this sync filed again: written, not new mail. */
  refiled: number;
};

/** Splits `uids` into those a move holds and the others, and tells the guard which ones were left. */
function spareHeld(deps: SyncDeps, accountId: string, path: string, uids: readonly Uid[]) {
  const guard = deps.moveGuard;
  if (!guard || uids.length === 0) return { free: [...uids], held: [] as Uid[] };
  const held = uids.filter((uid) => guard.isHeld(accountId, path, uid));
  if (held.length === 0) return { free: [...uids], held };
  guard.spared(accountId, path, held);
  const h = new Set(held);
  return { free: uids.filter((uid) => !h.has(uid)), held };
}

async function fetchRows(client: ImapFlow, uids: readonly Uid[], labelStore: boolean) {
  const wanted = new Set(uids);
  const rows = new Map<Uid, MessageRow>();
  const calendar = new Map<Uid, NewCalendarPart[]>();
  const structures = new Map<Uid, StructNode>();
  const queries = fetchQueries(labelStore);
  const full = await client.fetchAll(formatUidSet(uids), queries.headers, { uid: true });
  for (const m of full) {
    if (!wanted.has(m.uid)) continue;
    rows.set(m.uid, m.headers ? rowFromHeaders(m, labelStore) : rowFromEnvelope(m, labelStore));
    const parts = calendarPartsOf(m.bodyStructure);
    if (parts.length > 0) calendar.set(m.uid, parts);
    if (m.bodyStructure) structures.set(m.uid, m.bodyStructure as unknown as StructNode);
  }
  const left = uids.filter((u) => !rows.has(u));
  if (left.length > 0) {
    const thin = await client.fetchAll(formatUidSet(left), queries.envelope, { uid: true });
    for (const m of thin)
      if (wanted.has(m.uid) && !rows.has(m.uid)) rows.set(m.uid, rowFromEnvelope(m, labelStore));
  }
  return { rows: [...rows.values()], structures, calendar, missing: uids.filter((u) => !rows.has(u)) };
}

/**
 * The previews of a sync's newest new rows, read on the client that fetched them. A preview is a
 * convenience: a failure leaves the rows to the snippet indexer and never fails the sync.
 */
async function readNewPreviews(
  deps: SyncDeps,
  client: ImapFlow,
  accountId: string,
  path: string,
  uids: readonly Uid[],
  structures: ReadonlyMap<Uid, StructNode>,
): Promise<void> {
  const snippets = new Map<number, string>();
  const tried: number[] = [];
  try {
    for (const uid of uids) {
      const structure = structures.get(uid);
      if (!structure) continue;
      const snippet = await readSnippet(client, uid, structure, PREVIEW_BYTES);
      tried.push(uid);
      if (snippet) snippets.set(uid, snippet.replaceAll('\u0000', ''));
    }
  } catch (err) {
    deps.log.warn(
      { accountId, folder: path, err: imapErrorText(err) },
      'sync: previews of new rows not read',
    );
  }
  try {
    if (tried.length > 0) await storeSnippets(deps.db, accountId, path, snippets, tried);
  } catch (err) {
    deps.log.warn({ accountId, folder: path, err }, 'sync: previews of new rows not stored');
  }
}

/** Runs up to `batchesPerConn` header batches on one lent client. */
async function fetchRound(
  deps: SyncDeps,
  client: ImapFlow,
  accountId: string,
  path: string,
  uidValidity: number,
  state: FetchState,
  options: Required<Pick<FolderSyncOptions, 'backfill' | 'labelStore'>> & Pick<FolderSyncOptions, 'signal'>,
): Promise<void> {
  const sleep = deps.sleep ?? defaultSleep;
  const tuning = options.backfill;
  // Each lent client re-checks the epoch: rows of another UIDVALIDITY must never be written.
  if (serverFolder(client, path).uidValidity !== uidValidity)
    throw new Incomplete('UIDVALIDITY changed during sync');
  for (let n = 0; n < tuning.batchesPerConn && state.queue.length > 0; n++) {
    if (state.batchesDone > 0) await sleep(tuning.batchDelayMs);
    if (options.signal?.aborted) throw new Incomplete('aborted');
    const batch = state.queue.slice(0, state.ladder.batchSize);
    try {
      const fetched = await fetchRows(client, batch, options.labelStore);
      const { structures, missing, calendar } = fetched;
      // A UID a move just filed here: the moved row is about to take it, a second row would be a duplicate.
      const spared = spareHeld(
        deps,
        accountId,
        path,
        fetched.rows.map((r) => r.uid),
      );
      const free = new Set(spared.free);
      const rows = fetched.rows.filter((r) => free.has(r.uid));
      state.held += spared.held.length;
      await categorize(deps, accountId, path, rows);
      const written = await upsertMessages(deps.db, accountId, path, rows);
      const byUid = new Map(rows.map((r) => [r.uid, r]));
      const invites: NewMessagesEvent['messages'] = [];
      const fresh: Uid[] = [];
      for (const w of written) {
        const row = byUid.get(w.uid);
        if (!w.isNew || !row) continue;
        if (await refile(deps, accountId, path, w.id, row)) {
          state.refiled++;
          continue;
        }
        state.inserted.push({ id: w.id, row });
        fresh.push(row.uid);
        const calendarParts = calendar.get(w.uid);
        if (calendarParts) {
          const ref = { accountId, folder: path, uid: w.uid, uidValidity, messageId: row.messageId };
          invites.push({ rowId: w.id, ref, calendarParts });
        }
      }
      if (state.previews > 0 && fresh.length > 0) {
        const newest = fresh.sort((a, b) => b - a).slice(0, state.previews);
        state.previews = 0;
        await readNewPreviews(deps, client, accountId, path, newest, structures);
      }
      if (path === 'INBOX') state.invites.push(...invites);
      else if (invites.length > 0) notifyNewMessages(deps, { accountId, folder: path, messages: invites });
      // Usually expunged since the plan; a message the server cannot serve also lands here and
      // gets a strike, so it stops being asked for after three (rule 54).
      if (missing.length > 0) {
        state.omitted += missing.length;
        await recordUnfetchable(deps.db, accountId, path, missing, uidValidity);
      }
      state.ladder.succeeded();
      state.queue.splice(0, batch.length);
      state.batchesDone++;
      if (state.batchesDone === 1) await stampFirstSync(deps.db, accountId);
      if (written.length > 0) await countsAfter(deps, accountId, path);
      // batches go newest first: once this many rows are in, the newest are among them
      if (state.contactsDue && (state.inserted.length >= FIRST_SYNC_ANNOUNCED || state.queue.length === 0)) {
        state.contactsDue = false;
        await rememberWriters(deps, accountId, newestUnread(state));
      }
      if (state.totalBatches > 1 && state.batchesDone % PROGRESS_EVERY === 0) {
        const synced = state.progressBase + state.inserted.length;
        deps.emit(accountId, ws.backfillProgress(accountId, synced, state.progressTotal));
      }
    } catch (err) {
      if (!client.usable) throw err;
      const verdict = state.ladder.failed(err, batch[0] as Uid);
      deps.log.warn(
        { accountId, folder: path, err: imapErrorText(err), verdict },
        'sync: header batch failed',
      );
      if (verdict.kind === 'abort') {
        if (verdict.uid !== undefined)
          await recordUnfetchable(deps.db, accountId, path, [verdict.uid], uidValidity);
        throw new Incomplete(verdict.reason);
      }
      if (verdict.kind === 'skip') {
        await recordUnfetchable(deps.db, accountId, path, [verdict.uid], uidValidity);
        state.queue.shift();
        state.skipped++;
      }
      await sleep(verdict.delayMs);
    }
  }
}

/** The cached counts are a convenience: failing to refresh them never fails the sync. */
async function countsAfter(deps: SyncDeps, accountId: string, path: string): Promise<void> {
  try {
    await refreshCachedCounts(deps.db, accountId, path);
  } catch (err) {
    deps.log.warn({ accountId, folder: path, err }, 'sync: cached folder counts not refreshed');
  }
}

/**
 * INBOX invitations, after the rules: a rule may have filed a message away, so each ref is read again from its
 * row (folder, UID and UIDVALIDITY now). A row the rules moved without a known UID is gone: the destination's
 * own sync inserts it and reports it then.
 */
async function releaseInvites(
  deps: SyncDeps,
  accountId: string,
  invites: NewMessagesEvent['messages'],
): Promise<void> {
  if (!deps.onNewMessages) return;
  try {
    const rows = await deps.db
      .selectFrom('messages as m')
      .leftJoin('folders as f', (j) =>
        j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
      )
      .select(['m.id', 'm.folder', 'm.uid', 'm.message_id', 'f.uid_validity'])
      .where('m.account_id', '=', accountId)
      .where('m.id', '=', sql<string>`ANY(${invites.map((i) => i.rowId)}::uuid[])`)
      .execute();
    const now = new Map(rows.map((r) => [r.id, r]));
    const byFolder = new Map<string, NewMessagesEvent['messages']>();
    for (const inv of invites) {
      const r = now.get(inv.rowId);
      if (!r) continue;
      const ref = { ...inv.ref, folder: r.folder, uid: Number(r.uid) };
      if (r.uid_validity !== null) ref.uidValidity = Number(r.uid_validity);
      const list = byFolder.get(r.folder) ?? [];
      list.push({ ...inv, ref });
      byFolder.set(r.folder, list);
    }
    for (const [folder, messages] of byFolder) notifyNewMessages(deps, { accountId, folder, messages });
  } catch (err) {
    deps.log.warn({ err, accountId }, 'sync: invitations not handed to the hook');
  }
}

/** The category of each row about to be written, where categorization is on. It never fails the sync. */
async function categorize(deps: SyncDeps, accountId: string, path: string, rows: MessageRow[]) {
  if (!deps.categories || rows.length === 0) return;
  try {
    const classify = await deps.categories.classifier(accountId);
    if (!classify) return;
    for (const row of rows) row.category = classify(row);
  } catch (err) {
    deps.log.warn({ accountId, folder: path, err }, 'sync: categories not assigned to this batch');
  }
}

/** Notes the Message-IDs of rows about to be dropped: if the same mail shows up in another folder, it was moved. */
async function rememberGone(deps: SyncDeps, accountId: string, path: string, uids: readonly number[]) {
  if (!deps.gone || uids.length === 0) return;
  try {
    const rows = await deps.db
      .selectFrom('messages')
      .select('message_id')
      .where('account_id', '=', accountId)
      .where('folder', '=', path)
      .where('uid', '=', sql<string>`ANY(${uids.map(String)}::bigint[])`)
      .where('message_id', 'is not', null)
      .execute();
    deps.gone.remember(
      accountId,
      path,
      rows.flatMap((r) => (r.message_id ? [r.message_id] : [])),
    );
  } catch (err) {
    deps.log.warn({ accountId, folder: path, err }, 'sync: dropped message ids not remembered');
  }
}

/**
 * New unread rows of a folder other than INBOX, minus the mail another client moved there (INV-23: a message
 * re-filed by a move is not new). A row is a move when its Message-ID left another folder of the account within
 * the window, or is cached in another folder by a row written before the window. A copy written within the
 * window is not proof: the server may have filed the same new mail in two folders (a Gmail label, a Sieve
 * `fileinto :copy`), and dropping it would lose a real alert. Mail moved within minutes of its arrival alerts
 * once: visible noise rather than a silent loss. Without a Message-ID there is nothing to tell, so it stays.
 */
async function notMoved(
  deps: SyncDeps,
  accountId: string,
  path: string,
  unread: FetchState['inserted'],
): Promise<FetchState['inserted']> {
  const ids = unread.flatMap((m) => (m.row.messageId ? [m.row.messageId] : []));
  if (ids.length === 0) return unread;
  try {
    const elsewhere = await deps.db
      .selectFrom('messages')
      .select('message_id')
      .distinct()
      .where('account_id', '=', accountId)
      .where('folder', '<>', path)
      .where('message_id', '=', sql<string>`ANY(${ids}::text[])`)
      .where(sql<boolean>`coalesce(synced_at < now() - make_interval(secs => ${GONE_TTL_MS / 1000}), true)`)
      .execute();
    const cached = new Set(elsewhere.map((r) => r.message_id));
    return unread.filter((m) => {
      const id = m.row.messageId;
      if (!id) return true;
      return !cached.has(id) && !deps.gone?.leftElsewhere(accountId, path, id);
    });
  } catch (err) {
    deps.log.warn({ accountId, folder: path, err }, 'sync: moved mail not told from new mail');
    return unread;
  }
}

/** A message a move dropped the row of: it gets back what only Plimail knew, and is not new mail. */
async function refile(deps: SyncDeps, accountId: string, path: string, id: string, row: MessageRow) {
  const carried = deps.categories?.take(accountId, path, row.messageId, row.date);
  if (!carried) return false;
  try {
    await applyCarried(deps.db, id, carried);
  } catch (err) {
    deps.log.warn({ accountId, folder: path, err }, 'sync: state of a moved message not restored');
  }
  return true;
}

/** Hands new invitations to the hook without waiting for it: the sync never depends on it. */
function notifyNewMessages(deps: SyncDeps, event: NewMessagesEvent): void {
  const hook = deps.onNewMessages;
  if (!hook) return;
  void Promise.resolve()
    .then(() => hook(event))
    .catch((err) =>
      deps.log.warn(
        { err, accountId: event.accountId, folder: event.folder },
        'sync: new messages hook failed',
      ),
    );
}

function summary(accountId: string, path: string, id: string, row: MessageRow): NewMessagePayload {
  return {
    id,
    accountId,
    folder: path,
    uid: row.uid,
    messageId: row.messageId,
    subject: row.subject,
    fromName: row.fromName,
    fromEmail: row.fromEmail,
    date: row.date.toISOString(),
    isRead: row.isRead,
    isStarred: row.isStarred,
  };
}

/** Same folder, one sync at a time: the planner assumes it (see `resetReason` in plan.ts). */
const running = new Map<string, Promise<unknown>>();

function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = running.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  running.set(key, next);
  const clear = () => {
    if (running.get(key) === next) running.delete(key);
  };
  next.then(clear, clear);
  return next;
}

/**
 * Syncs one folder: new mail, flags, expunges, membership. A first sync of a large folder fetches
 * every header here, in profile-sized batches, newest first; each batch is its own transaction so
 * an interrupted run resumes where it stopped.
 */
export function syncFolder(
  deps: SyncDeps,
  accountId: string,
  path: string,
  options: FolderSyncOptions = {},
): Promise<FolderSyncResult> {
  return serialized(`${accountId}\u0000${path}`, () => runFolderSync(deps, accountId, path, options));
}

/** One flag change the server pushed on a session idling in `path` (an unsolicited FETCH). */
export type PushedFlagChange = { seq: number; uid?: number; flags: readonly string[] };

export type PushedFlags = {
  path: string;
  /** UIDVALIDITY of the session that heard them; null when it was not known. */
  uidValidity: number | null;
  changes: readonly PushedFlagChange[];
};

/** A push naming more sequence numbers than this is left to a sync rather than read back one by one. */
const PUSHED_SEQ_MAX = 500;

/**
 * Applies flag changes an IDLE session heard, without a folder sync. A change that names its UID is
 * applied as pushed; one that names only its sequence number (the usual case: RFC 7162 requires the UID
 * only with QRESYNC) is read back with FETCH <seq> (UID FLAGS) on a lent session. Whatever message a
 * sequence number names there, the UID and flags the server answers are true, so nothing wrong is
 * written. Serialized with the folder's syncs, so an older sync answer never lands after a push.
 * Returns null when the push could not be applied (epoch unknown or changed, too many sequence
 * numbers): the caller then syncs the folder instead.
 */
export function applyPushedFlags(
  deps: SyncDeps,
  accountId: string,
  push: PushedFlags,
): Promise<{ updates: number; flagsChanged: number } | null> {
  const { path } = push;
  return serialized(`${accountId}\u0000${path}`, async () => {
    const byUid = new Map<Uid, FlagUpdate>();
    const seqs = new Set<number>();
    for (const c of push.changes) {
      if (c.uid !== undefined && Number.isInteger(c.uid) && c.uid > 0) {
        byUid.set(c.uid, {
          uid: c.uid,
          flags: c.flags.filter((f) => f.toLowerCase() !== '\\recent'),
          modseq: null,
        });
      } else if (Number.isInteger(c.seq) && c.seq > 0) seqs.add(c.seq);
    }
    if (seqs.size > PUSHED_SEQ_MAX) return null;
    let uidValidity = push.uidValidity;
    if (seqs.size > 0) {
      const read = await deps.withClient(accountId, (client) =>
        inFolder(client, path, async () => {
          const server = serverFolder(client, path);
          // a number past EXISTS here (an expunge this session saw first) is a BAD for the whole FETCH
          const inRange = [...seqs].filter((n) => n <= server.exists);
          const answer =
            inRange.length === 0
              ? []
              : await client.fetchAll(formatUidSet(inRange), { uid: true, flags: true });
          return { uidValidity: server.uidValidity, messages: toServerMessages(answer) };
        }),
      );
      // the session that heard the push and the one that read it back must be of one epoch
      if (uidValidity !== null && uidValidity !== read.uidValidity) return null;
      uidValidity = read.uidValidity;
      for (const m of read.messages) byUid.set(m.uid, { uid: m.uid, flags: m.flags, modseq: null });
    }
    if (uidValidity === null) return null;
    if (byUid.size === 0) return { updates: 0, flagsChanged: 0 };
    const flagsChanged = await applyServerFlags(deps.db, accountId, path, uidValidity, [...byUid.values()]);
    if (flagsChanged === null) return null;
    if (flagsChanged > 0) deps.emit(accountId, ws.flagsSynced(accountId));
    return { updates: byUid.size, flagsChanged };
  });
}

async function runFolderSync(
  deps: SyncDeps,
  accountId: string,
  path: string,
  options: FolderSyncOptions,
): Promise<FolderSyncResult> {
  const backfill = options.backfill ?? GENERIC_BACKFILL;
  const labelStore = options.labelStore ?? false;
  const planOptions: SyncOptions = { ...DEFAULT_SYNC_OPTIONS, batchSize: backfill.batchSize };
  const log = deps.log;

  let planned: Planned | null = null;
  let retryReason: string | null = null;
  let deleted = 0;
  let flagsChanged = 0;
  let state: FetchState | null = null;
  let incompleteReason: string | null = null;

  try {
    await deps.withClient(accountId, (client) =>
      inFolder(client, path, async () => {
        const caps = serverCapabilities(client, options.trustChangedSince ?? true);
        const made = await makePlan(deps, client, accountId, path, caps, planOptions);
        if ('retry' in made) {
          retryReason = made.retry;
          return;
        }
        planned = made;
        const { plan, server } = made;
        if (plan.resetCache) {
          log.warn(
            { accountId, folder: path, reason: plan.resetReason, dropped: made.cached.messages.size },
            'sync: cached rows of this folder are void, resyncing it from scratch',
          );
        }
        // A row whose UID a move has in flight is about to be repointed, not gone (I6). A new epoch
        // voids every UID, held or not.
        const kept = plan.resetCache
          ? { free: plan.deleteUids, held: [] }
          : spareHeld(deps, accountId, path, plan.deleteUids);
        if (!plan.resetCache) await rememberGone(deps, accountId, path, kept.free);
        const applied = await prepareFolder(deps.db, {
          accountId,
          path,
          delimiter: client.mailbox === false ? null : client.mailbox.delimiter || null,
          uidValidity: server.uidValidity,
          reset: plan.resetCache,
          deleteUids: kept.free,
          flagUpdates: plan.flagUpdates,
        });
        deleted = applied.deleted;
        flagsChanged = applied.flagsChanged;

        const writtenOff = new Set(await writtenOffUids(deps.db, accountId, path, server.uidValidity));
        const queue = plan.fetchBatches.flatMap((b) => b.uids).filter((u) => !writtenOff.has(u));
        // a resumed or reset first sync adds nothing: its newest rows were cached before
        const firstNews =
          path === 'INBOX' && plan.mode === 'initial' && !plan.resetCache && made.cached.messages.size === 0;
        const previews =
          options.previews === true && (plan.mode !== 'initial' || (await opensFirst(deps, accountId, path)));
        state = {
          queue,
          ladder: new FetchLadder(backfill.batchSize, backfill.errorDelayMs),
          batchesDone: 0,
          totalBatches: Math.ceil(queue.length / backfill.batchSize),
          progressBase: plan.resetCache ? 0 : made.cached.messages.size - plan.deleteUids.length,
          progressTotal: server.exists,
          reportsProgress: false,
          failed: false,
          inserted: [],
          invites: [],
          omitted: 0,
          skipped: 0,
          firstNews,
          contactsDue: firstNews,
          previews: previews ? NEW_ROW_PREVIEWS : 0,
          held: kept.held.length,
          refiled: 0,
        };
        state.reportsProgress =
          state.totalBatches > 1 || (options.reportBackfill === true && queue.length > 0);
        if (state.reportsProgress) {
          deps.emit(accountId, ws.backfillProgress(accountId, state.progressBase, state.progressTotal));
        }
        await fetchRound(deps, client, accountId, path, server.uidValidity, state, {
          backfill,
          labelStore,
          signal: options.signal,
        });
      }),
    );

    const p = planned as Planned | null;
    const st = state as FetchState | null;
    if (p && st) {
      while (st.queue.length > 0) {
        await deps.withClient(accountId, (client) =>
          inFolder(client, path, () =>
            fetchRound(deps, client, accountId, path, p.server.uidValidity, st, {
              backfill,
              labelStore,
              signal: options.signal,
            }),
          ),
        );
      }
      if (st.skipped > 0) throw new Incomplete(`${st.skipped} UID(s) could not be fetched`);
      // No checkpoint: the next sync asks again about the UIDs the move held.
      if (st.held > 0) throw new Incomplete(`${st.held} UID(s) held by a move in flight`);
      if (!p.queries.condstore && !p.plan.resetCache && p.cached.messages.size > 0) {
        flagsChanged += await repairReadStateIfNeeded(deps, accountId, path, p, options.serverUnseen);
      }
    }
  } catch (err) {
    if (!(err instanceof Incomplete)) {
      // The rows this sync wrote are not new to the next one: the rules, the announcement and the
      // invitations they are owed happen now or never. The original error is what the caller sees.
      const p = planned as Planned | null;
      const st = state as FetchState | null;
      if (p && st && st.inserted.length > 0) {
        // It did not fill the folder: no backfill_complete, which would read as the end of the backfill.
        st.reportsProgress = false;
        st.failed = true;
        try {
          await settleWritten(deps, accountId, path, p, st, deleted, flagsChanged, {
            ...options,
            onDemand: false,
          });
        } catch (settleErr) {
          log.error({ err: settleErr, accountId, folder: path }, 'sync: rows of a failed sync not announced');
        }
      }
      throw err;
    }
    incompleteReason = err.message;
  }

  const p = planned as Planned | null;
  const st = state as FetchState | null;
  if (!p || !st) {
    log.warn({ accountId, folder: path, reason: retryReason }, 'sync: no plan, will retry');
    return {
      folder: path,
      complete: false,
      incompleteReason: retryReason,
      mode: 'incremental',
      resetReason: null,
      inserted: 0,
      insertedIds: [],
      deleted: 0,
      flagsChanged: 0,
      omitted: 0,
      membershipVerified: false,
      uidValidity: 0,
      uidNext: 0,
      highestModSeq: null,
    };
  }

  if (incompleteReason === null) {
    const ok = await recordCheckpoint(deps.db, accountId, path, p.plan.next, p.server.highestModSeq);
    if (!ok) incompleteReason = 'folder epoch changed before the checkpoint';
    // a flag slice counts as read only once its updates are in: an incomplete run reads it again
    else if (p.queries.flagResync && deps.flagResync)
      deps.flagResync.set(flagKey(accountId, path), {
        uidValidity: p.server.uidValidity,
        state: p.queries.flagResync,
      });
  }
  if (incompleteReason !== null) {
    log.warn(
      { accountId, folder: path, reason: incompleteReason },
      'sync: incomplete, no checkpoint recorded',
    );
    // what this run deleted, flagged or wrote shows in the counts all the same
    await countsAfter(deps, accountId, path);
  }

  const insertedIds = await settleWritten(deps, accountId, path, p, st, deleted, flagsChanged, options);

  return {
    folder: path,
    complete: incompleteReason === null,
    incompleteReason,
    mode: p.plan.mode,
    resetReason: p.plan.resetReason,
    inserted: st.inserted.length,
    insertedIds,
    deleted,
    flagsChanged,
    omitted: st.omitted,
    membershipVerified: p.plan.membershipVerified,
    uidValidity: p.server.uidValidity,
    uidNext: p.server.uidNext,
    highestModSeq: p.server.highestModSeq,
  };
}

/** Runs the rules on the rows the sync wrote, announces them and hands over their invitations. */
async function settleWritten(
  deps: SyncDeps,
  accountId: string,
  path: string,
  p: Planned,
  st: FetchState,
  deleted: number,
  flagsChanged: number,
  options: FolderSyncOptions,
): Promise<string[]> {
  // A first sync fills the cache: none of it is news to the user, and no rule files it.
  const insertedIds =
    p.plan.mode === 'incremental'
      ? [...st.inserted].sort((a, b) => a.row.uid - b.row.uid).map((m) => m.id)
      : [];
  await announce(deps, accountId, path, p, st, insertedIds, deleted, flagsChanged, options);
  if (st.invites.length > 0) await releaseInvites(deps, accountId, st.invites);
  return insertedIds;
}

/**
 * Without CONDSTORE only the newest flags are re-read each sync, so a message read elsewhere long
 * ago stays unread here. UID SEARCH UNSEEN answers that in one command; it is asked only when the
 * server's unread count (when the caller knows it) disagrees with the cached one.
 */
async function repairReadStateIfNeeded(
  deps: SyncDeps,
  accountId: string,
  path: string,
  p: Planned,
  serverUnseen: number | undefined,
): Promise<number> {
  if (serverUnseen !== undefined) {
    const row = await deps.db
      .selectFrom('messages')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('account_id', '=', accountId)
      .where('folder', '=', path)
      .where('is_read', '=', false)
      .executeTakeFirst();
    if (Number(row?.n ?? 0) === serverUnseen) return 0;
  }
  return deps.withClient(accountId, (client) =>
    inFolder(client, path, async () => {
      if (serverFolder(client, path).uidValidity !== p.server.uidValidity) {
        throw new Incomplete('UIDVALIDITY changed during sync');
      }
      const unseen = await searchUids(client, { seen: false }, 'UNSEEN');
      const fixed = await repairReadState(deps.db, accountId, path, unseen, p.server.uidNext);
      if (fixed > 0)
        deps.log.info({ accountId, folder: path, fixed }, 'sync: read state repaired from UNSEEN');
      return fixed;
    }),
  );
}

/**
 * INBOX and Sent are the lists opened first after an account is added: a first sync reads the previews of
 * their newest rows. Other folders wait for the snippet indexer, which spares the walk 20 body reads each.
 */
async function opensFirst(deps: SyncDeps, accountId: string, path: string): Promise<boolean> {
  return path === 'INBOX' || (await loadFolderRoles(deps.db, accountId)).sent === path;
}

/**
 * INV-23: the block list, without the rules, on a first sync's news. A blocked sender's mail is not
 * announced and stays where it is: none of it is new mail. When the list cannot be read, all are announced.
 */
async function unblocked(
  deps: SyncDeps,
  accountId: string,
  news: FetchState['inserted'],
): Promise<FetchState['inserted']> {
  if (news.length === 0) return news;
  try {
    const rows = await deps.db
      .selectFrom('block_list')
      .innerJoin('email_accounts', 'email_accounts.user_id', 'block_list.user_id')
      .select('block_list.email_address')
      .where('email_accounts.id', '=', accountId)
      .execute();
    if (rows.length === 0) return news;
    const blocked = new Set(rows.map((r) => r.email_address.trim().toLowerCase()));
    return news.filter((m) => !isBlocked(m.row.fromEmail, blocked));
  } catch (err) {
    deps.log.warn({ accountId, err }, 'sync: block list not read, first-sync news announced unfiltered');
    return news;
  }
}

/**
 * A first sync fills the cache, so most of it is not news; but the unread among the newest messages
 * of a new account's INBOX are, as they were when the old engine's connect synced the newest 20.
 * A resumed or reset first sync adds nothing: its newest rows were cached before.
 */
function firstInboxNews(st: FetchState): FetchState['inserted'] {
  return st.firstNews ? newestUnread(st) : [];
}

function newestUnread(st: FetchState): FetchState['inserted'] {
  return [...st.inserted]
    .sort((a, b) => b.row.uid - a.row.uid)
    .slice(0, FIRST_SYNC_ANNOUNCED)
    .filter((m) => !m.row.isRead)
    .reverse();
}

async function announce(
  deps: SyncDeps,
  accountId: string,
  path: string,
  p: Planned,
  st: FetchState,
  insertedIds: readonly string[],
  deleted: number,
  flagsChanged: number,
  { screenNewMail, onDemand }: FolderSyncOptions,
): Promise<void> {
  const emit = (e: Parameters<SyncDeps['emit']>[1]) => deps.emit(accountId, e);
  const inserted = st.inserted.length;
  // A first sync is the folder's backfill: its backfill_complete comes after its new_messages, as the old
  // engine's connect sent them, and stands for the sync_complete, as in the old walk of the folders; a
  // sync_complete as well would reload the lists and the counts once more.
  const filled = p.plan.mode === 'initial' && inserted > 0 && !st.failed;
  if (st.reportsProgress && !filled) emit(ws.backfillComplete(accountId));

  const byId = new Map(st.inserted.map((m) => [m.id, m]));
  const unread = insertedIds.flatMap((id) => {
    const m = byId.get(id);
    return m && !m.row.isRead ? [m] : [];
  });
  const screen =
    path === 'INBOX' && insertedIds.length > 0
      ? await screened(deps, accountId, insertedIds, screenNewMail)
      : null;
  // Mail a rule filed away or a blocked sender wrote is not announced; mail a rule silenced is listed, not alerted.
  const fresh = screen
    ? unread.filter((m) => screen.remaining.has(m.id))
    : path === 'INBOX'
      ? unread
      : await notMoved(deps, accountId, path, unread);
  // A muted row was marked read by its rule.
  const messages = [
    ...fresh.map((m) =>
      summary(accountId, path, m.id, screen?.muted.has(m.id) ? { ...m.row, isRead: true } : m.row),
    ),
    // A first sync's rows are not new mail: no rule files them, only the block list keeps them quiet.
    ...(await unblocked(deps, accountId, firstInboxNews(st))).map((m) =>
      summary(accountId, path, m.id, m.row),
    ),
  ];
  const alerts =
    path === 'INBOX'
      ? [
          ...messages.filter((m) => !screen?.muted.has(m.id)),
          ...(screen ? await filedAlerts(deps, accountId, unread, screen.notify) : []),
        ]
      : [];
  const news = messages.length > 0 || alerts.length > 0;
  if (news) {
    emit(
      ws.newMessages({
        accountId,
        folder: path,
        messages,
        count: messages.length,
        alertMessages: alerts,
        alertCount: alerts.length,
      }),
    );
  }
  // The old connect synced the newest 20 of a new account's INBOX and announced them; its backfill then
  // found no UID missing and sent nothing. A first INBOX sync within those 20 is that connect: its
  // new_messages already reloaded the list and the counts, a backfill_complete would reload the list again.
  const connectOnly = st.firstNews && inserted <= FIRST_SYNC_ANNOUNCED;
  const closesFill = filled && (st.reportsProgress || (news && !connectOnly));
  if (closesFill) emit(ws.backfillComplete(accountId));
  const filed = screen !== null && insertedIds.some((id) => !screen.remaining.has(id));
  const written = inserted + st.refiled;
  if (onDemand === true || filed || (!news && !closesFill && (written > 0 || deleted > 0))) {
    emit(ws.syncComplete(accountId));
  }
  if (flagsChanged > 0) emit(ws.flagsSynced(accountId));
  // a first sync remembered its writers during the fetch, unless it stopped before its newest rows were in
  if (path === 'INBOX') await rememberWriters(deps, accountId, st.contactsDue ? firstInboxNews(st) : fresh);
  if (inserted > 0 && path !== 'INBOX') {
    const roles = await loadFolderRoles(deps.db, accountId);
    if (roles.drafts === path) emit(ws.draftsChanged(accountId));
  }
}

/** Remembering who wrote is a convenience: it must never fail the sync. */
async function rememberWriters(
  deps: SyncDeps,
  accountId: string,
  writers: ReadonlyArray<{ row: MessageRow }>,
): Promise<void> {
  if (writers.length === 0) return;
  try {
    await collectAutoContacts(
      deps.db,
      accountId,
      writers.map((m) => m.row),
    );
  } catch (err) {
    deps.log.warn({ accountId, err }, 'sync: auto-contacts not collected');
  }
}

type Screened = { remaining: Set<string>; muted: Set<string>; notify: NewMailScreen['notify'] };

/** The inbox rules' verdict on new INBOX rows. When they fail, every row is announced as if there were none. */
async function screened(
  deps: SyncDeps,
  accountId: string,
  insertedIds: readonly string[],
  screenNewMail: FolderSyncOptions['screenNewMail'],
): Promise<Screened | null> {
  if (!screenNewMail) return null;
  try {
    const s = await screenNewMail([...insertedIds]);
    return { remaining: new Set(s.remaining), muted: new Set(s.muted), notify: s.notify };
  } catch (err) {
    deps.log.error({ err, accountId }, 'sync: inbox rules failed, new mail announced unfiltered');
    return null;
  }
}

/** Unread mail a notify rule filed elsewhere alerts like inbox mail, named in the folder it now sits in. */
async function filedAlerts(
  deps: SyncDeps,
  accountId: string,
  unread: ReadonlyArray<{ id: string; row: MessageRow }>,
  notify: NewMailScreen['notify'],
): Promise<NewMessagePayload[]> {
  const wanted = new Set(notify.map((n) => n.id));
  const filed = unread.filter((m) => wanted.has(m.id));
  if (filed.length === 0) return [];
  try {
    return await filedWhere(deps, accountId, filed);
  } catch (err) {
    deps.log.error({ err, accountId }, 'sync: mail a notify rule filed is not alerted');
    return [];
  }
}

async function filedWhere(
  deps: SyncDeps,
  accountId: string,
  filed: ReadonlyArray<{ id: string; row: MessageRow }>,
): Promise<NewMessagePayload[]> {
  const now = await deps.db
    .selectFrom('messages')
    .select(['id', 'folder', 'uid'])
    .where('account_id', '=', accountId)
    .where(
      'id',
      'in',
      filed.map((m) => m.id),
    )
    .execute();
  const where = new Map(now.map((r) => [r.id, r]));
  return filed.flatMap((m) => {
    const at = where.get(m.id);
    return at ? [summary(accountId, at.folder, m.id, { ...m.row, uid: Number(at.uid) })] : [];
  });
}
