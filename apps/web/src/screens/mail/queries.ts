// Queries and actions of the mail screen, on contract routes only. Actions are optimistic: the cache
// changes at once, an error puts it back and says so, and the server's answer replaces it either way.

import { ApiError, NetworkError, route } from '@plimail/client';
import {
  type Query,
  type QueryClient,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type Account, api, type Folder, preferencesQuery, retryReads } from '../../app/api.ts';
import { INLINE_IMAGES } from '../../app/bodyRequest.ts';
import { isPushUp, pushedStale } from '../../app/push.ts';
import { flagQueue, isOffline } from '../../offline/offline.ts';
import { ot } from '../../offline/strings.ts';
import { folderRole } from '../../shell/folders.ts';
import { t } from '../../strings.ts';
import { showToast, TOAST_MS, updateToast } from '../../toast/store.ts';
import { inPromotions, PROMOTIONS, PROMOTIONS_KEY, type PromotionsState } from '../promotions/state.ts';
import { type Flags, keys, type ListPage, patchFlags, removeMessage } from './cache.ts';
import { type MoveTarget, sendInChunks, summary } from './crossMove/crossMove.ts';
import { cm } from './crossMove/strings.ts';
import type { Entry } from './items.ts';
import { defaultOrder, type ListOrder, orderOf, orderQuery } from './listSort.ts';
import { notify } from './Notices.tsx';
import { noteOwnFlags } from './ownFlags.ts';
import { getBodyRoute } from './safety/routes.ts';
import { holdAction, offerUndo } from './undo.ts';

const listMessagesRoute = route('mail.listMessages');
const getThreadRoute = route('mail.getThread');
const getMessageRoute = route('mail.getMessage');

/** How long a mail stays in memory once left: a quick way back is instant, reading many does not pile up. */
const KEEP_READ_MAIL_MS = 2 * 60_000;

export const PAGE_SIZE = 50;
/** The server's cap on a page (`pageOf` in apps/api). */
export const MAX_PAGE_SIZE = 500;

/**
 * The size of the page that starts at `offset`: 50 first, so the first rows show at once, then as many as
 * are loaded, up to 500. Scrolling through 10 000 rows takes 24 requests instead of 200, and so does the
 * refetch of the whole list after a change, which asks again for every page loaded.
 */
export function pageSize(offset: number): number {
  return Math.min(MAX_PAGE_SIZE, Math.max(PAGE_SIZE, offset));
}

/**
 * One account's folder, the unified INBOX when `accountId` is absent, or the Snoozed view of every account
 * (`snoozed`), which the server always answers flat.
 */
export type Scope = {
  accountId?: string;
  folder: string;
  snoozed?: boolean;
  category?: string;
  /** A label id: that label's mail in every folder but Trash and Junk (the server's `label` with no folder). */
  label?: string;
};

/** The folder of the unified view: the inboxes, or the Promotions folders of every account. */
export function unifiedFolder(scope: { folder: string }): string {
  return scope.folder === PROMOTIONS ? PROMOTIONS : 'INBOX';
}

/** The folder name the server gives the Snoozed view. */
export const SNOOZED = 'Snoozed';

/**
 * The list's query: one row per thread when `threaded`, else per message; with `conversations`, whole conversations
 * as consecutive rows (a folder's list: the Snoozed and label lists stay flat).
 */
export function listQuery(
  scope: Scope,
  threaded = false,
  order: ListOrder = defaultOrder,
  conversations = false,
) {
  if (scope.snoozed) return { folder: SNOOZED };
  if (conversations && !scope.label) {
    return {
      ...orderQuery(order),
      ...(scope.accountId
        ? { accountId: scope.accountId, folder: scope.folder }
        : { folder: unifiedFolder(scope) }),
      ...(scope.category ? { category: scope.category } : {}),
      conversations: 'true',
    };
  }
  if (scope.label)
    return { ...orderQuery(order), label: scope.label, ...(threaded ? { threaded: 'true' } : {}) };
  return {
    ...orderQuery(order),
    ...(scope.accountId
      ? { accountId: scope.accountId, folder: scope.folder }
      : { folder: unifiedFolder(scope) }),
    ...(scope.category ? { category: scope.category } : {}),
    ...(threaded ? { threaded: 'true' } : {}),
  };
}

const LIST_CHOICE = 'plimail-list-choice';
type ListChoice = { sort: Parameters<typeof orderOf>[0]; together: boolean };

/** How this browser last showed a folder's list, for the early start (`app/earlyStart.ts`). */
export function lastListChoice(): ListChoice | null {
  try {
    const v = JSON.parse(localStorage.getItem(LIST_CHOICE) ?? 'null') as ListChoice | null;
    return v && typeof v.together === 'boolean' ? { sort: v.sort, together: v.together } : null;
  } catch {
    return null;
  }
}

export function rememberListChoice(choice: ListChoice): void {
  try {
    localStorage.setItem(LIST_CHOICE, JSON.stringify(choice));
  } catch {}
}

/**
 * `together`: the conversations of the list stay together (« Garder les conversations ensemble »), which a folder's list
 * does and the Snoozed and label lists do not. Pages then count conversations, not rows.
 */
export function listOptions(scope: Scope, listSort: Parameters<typeof orderOf>[0], together: boolean) {
  // Off is always the flat list, one row per mail, whatever the apps' « Regrouper par conversation » says.
  const query = listQuery(scope, false, orderOf(listSort, scope), together);
  return {
    queryKey: [...keys.lists, query],
    queryFn: ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
      api.call(
        listMessagesRoute,
        { query: { ...query, limit: String(pageSize(pageParam)), offset: String(pageParam) } },
        { signal },
      ),
    initialPageParam: 0,
    staleTime: pushedStale,
    getNextPageParam: (last: ListPage, pages: ListPage[]) => {
      // A conversation list pages by conversation (`groups`), its rows being the mails of those.
      const loaded = pages.reduce(
        (n, p) => n + ('groups' in p && p.groups !== undefined ? p.groups : p.messages.length),
        0,
      );
      return last.messages.length > 0 && loaded < last.total ? loaded : undefined;
    },
  };
}

export function useMessageList(scope: Scope, enabled = true, together = false) {
  // The list waits for the preferences, so that it is not asked one way and then again the other.
  const prefs = usePreferences();
  return useInfiniteQuery({
    ...listOptions(scope, prefs.data?.listSort, together),
    enabled: enabled && !prefs.isPending,
  });
}

/** The key of the list `useMessageList` shows. */
export function useListKey(scope: Scope, together: boolean) {
  const { data } = usePreferences();
  return listOptions(scope, data?.listSort, together).queryKey;
}

export function threadQuery(threadId: string, unified: boolean) {
  const query = { id: threadId, ...(unified ? { unified: 'true' } : {}) };
  return {
    queryKey: [...keys.threads, query],
    queryFn: ({ signal }: { signal: AbortSignal }) => api.call(getThreadRoute, { query }, { signal }),
    staleTime: pushedStale,
  };
}

/** A 404 is an answer: the message is gone. */
const retryUnlessGone = retryReads((err) => err instanceof ApiError && err.status < 500);

export function messageQuery(id: string) {
  return {
    queryKey: keys.message(id),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.call(getMessageRoute, { params: { id } }, { signal }),
    staleTime: pushedStale,
    // A message read again soon (back to it, the list's next row) comes from the cache.
    gcTime: KEEP_READ_MAIL_MS,
    retry: retryUnlessGone,
  };
}

export function bodyQuery(id: string) {
  return {
    queryKey: keys.body(id),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      // The contract's route with the safety fields asked on #49 (`safety/routes.ts`), which zod would drop.
      // Images as URLs (app/bodyRequest.ts): the cached body stays small.
      api.call(getBodyRoute, { params: { id }, query: INLINE_IMAGES }, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: KEEP_READ_MAIL_MS,
    retry: retryUnlessGone,
  };
}

export function useMessage(id: string | undefined) {
  return useQuery({ ...messageQuery(id ?? ''), enabled: !!id });
}

export function useBody(id: string | undefined, enabled = true) {
  return useQuery({ ...bodyQuery(id ?? ''), enabled: !!id && enabled });
}

/** How long a message stays open before the next one is fetched: not while the reader runs down the list. */
export const PREFETCH_DELAY_MS = 300;

/** Fetches the message and body of `id` ahead of its opening, unless they are cached already. */
export function prefetchMessage(qc: QueryClient, id: string) {
  void qc.prefetchQuery(messageQuery(id));
  void qc.prefetchQuery(bodyQuery(id));
}

export function useThread(threadId: string | null, unified: boolean) {
  return useQuery({ ...threadQuery(threadId ?? '', unified), enabled: !!threadId });
}

/**
 * Remote images: `ask` shows the "Pour votre sécurité, nous avons bloqué certains contenus" bar, `always` lets the server load them,
 * `never` blocks them with no way to show them. `remoteImages` is the new preference key (asked on #49);
 * until the contract has it, `blockRemoteImages` says the same, without `never`.
 */
export type RemoteImagesMode = 'ask' | 'always' | 'never';

export function usePreferences() {
  return useQuery(preferencesQuery());
}

export function remoteImagesMode(prefs: Record<string, unknown> | undefined): RemoteImagesMode {
  const mode = prefs?.remoteImages;
  if (mode === 'ask' || mode === 'always' || mode === 'never') return mode;
  return prefs?.blockRemoteImages === false ? 'always' : 'ask';
}

export function foldersQuery(accountId: string) {
  return {
    queryKey: ['mail.listFolders', { id: accountId }],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.call(route('mail.listFolders'), { params: { id: accountId } }, { signal }),
    staleTime: pushedStale,
  };
}

export type ActionKind =
  | 'read'
  | 'unread'
  | 'star'
  | 'unstar'
  | 'archive'
  | 'delete'
  | 'move'
  | 'snooze'
  | 'unsnooze';

class NoArchiveFolderError extends Error {
  override name = 'NoArchiveFolderError';
}

/** Some of the messages were not acted on; `reason` is the bulk delete's, when it gave one. */
class PartialError extends Error {
  override name = 'PartialError';
  readonly failed: string[];
  readonly reason: string | undefined;
  constructor(failed: string[], reason?: string) {
    super('partial');
    this.failed = failed;
    this.reason = reason;
  }
}

/** The text shown when an action fails, for `count` messages. */
export function actionError(kind: ActionKind, err: unknown, count = 1): string {
  const e = t.messages.errors;
  if (err instanceof NoArchiveFolderError) return e.noArchiveFolder;
  if (err instanceof NetworkError) return e.network;
  const reason = err instanceof PartialError ? err.reason : undefined;
  if (reason === 'no_trash') return e.noTrash;
  if (reason === 'changed') return e.changed;
  if (reason === 'not_found') return e.notFound;
  if (err instanceof ApiError) {
    if (kind === 'snooze' && err.status === 400 && /Message-ID/i.test(err.message)) return e.noMessageId;
    if (kind === 'delete' && err.status === 422) return e.noTrash;
    if (kind === 'delete' && err.status === 409) return /already/i.test(err.message) ? e.busy : e.changed;
    if (err.status === 404) return e.notFound;
  }
  const many = count > 1 || (err instanceof PartialError && err.failed.length > 1);
  return many ? e.many[kind] : e[kind];
}

let inFlight = 0;

/**
 * Refetches what actions changed, once none is still in flight. Resolves when the lists are fresh.
 * `accounts`: the folder trees to read again, those of the messages acted on (all when absent).
 * `pushed`: the server answers the action with an event the page applies (`message_flags`), so with the
 * push up the cache is left to it: the optimistic write already shows the change, and the event reads the
 * counts. Without the push nothing would say when to read again, so the refetch stays.
 */
async function track<T>(
  qc: QueryClient,
  ids: string[],
  work: Promise<T>,
  opts: { accounts?: string[]; pushed?: boolean } = {},
): Promise<T> {
  inFlight++;
  let failed = true;
  try {
    const result = await work;
    failed = false;
    return result;
  } finally {
    inFlight--;
    if (inFlight === 0 && !failed && opts.pushed && isPushUp()) {
      // The event reads what the write changed. Only the fetches `cancelFor` cut short start again: their
      // answer never came, and a list or a thread cut short would stay empty.
      const cut = new Set(cancelled);
      cancelled.clear();
      await qc.invalidateQueries({ predicate: (q) => cut.has(q) }).catch(() => {});
    } else if (inFlight === 0) {
      // A failed write reads the server's state again whatever the push says.
      cancelled.clear();
      const trees = opts.accounts ? [...new Set(opts.accounts)] : undefined;
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.lists }),
        qc.invalidateQueries({ queryKey: keys.threads }),
        ...ids.map((id) => qc.invalidateQueries({ queryKey: keys.message(id) })),
        qc.invalidateQueries({ queryKey: ['mail.unreadCounts'] }),
        ...(trees
          ? trees.map((id) => qc.invalidateQueries({ queryKey: ['mail.listFolders', { id }] }))
          : [qc.invalidateQueries({ queryKey: ['mail.listFolders'] })]),
      ]).catch(() => {});
    }
  }
}

const accountsOf = (targets: Entry[]) => targets.map((e) => e.accountId);

/** Numbers the progress notices, so two moves across accounts at once each keep their own. */
let crossMoves = 0;

/** The queries whose fetch `cancelFor` cut short, until the last action in flight has read them again. */
const cancelled = new Set<Query>();

async function cancelFor(qc: QueryClient, ids: string[]) {
  const filters = [
    { queryKey: keys.lists },
    { queryKey: keys.threads },
    ...ids.map((id) => ({ queryKey: keys.message(id) })),
  ];
  for (const f of filters) {
    for (const q of qc.getQueryCache().findAll(f)) if (q.state.fetchStatus === 'fetching') cancelled.add(q);
  }
  await Promise.all([
    qc.cancelQueries({ queryKey: keys.lists }),
    qc.cancelQueries({ queryKey: keys.threads }),
    ...ids.map((id) => qc.cancelQueries({ queryKey: keys.message(id) })),
  ]);
}

/** The last flag write of each message: the next one for it waits, so two quick toggles land in order. */
const flagWrites = new Map<string, Promise<unknown>>();

/** Runs `work` once every earlier flag write of these messages has settled. */
function afterFlagWrites(ids: string[], work: () => Promise<void>): Promise<void> {
  const before = ids.map((id) => flagWrites.get(id)).filter((p) => p !== undefined);
  const next = Promise.allSettled(before).then(work);
  const settled = next.catch(() => {});
  for (const id of ids) flagWrites.set(id, settled);
  void settled.then(() => {
    for (const id of ids) if (flagWrites.get(id) === settled) flagWrites.delete(id);
  });
  return next;
}

async function sendFlags(ids: string[], flags: Flags): Promise<void> {
  const [one] = ids;
  if (flags.is_read !== undefined) {
    if (ids.length === 1 && one)
      await api.call(route('mail.setRead'), { params: { id: one }, body: { read: flags.is_read } });
    else await api.call(route('mail.bulkRead'), { body: { ids, read: flags.is_read } });
  }
  if (flags.is_starred !== undefined) {
    if (ids.length === 1 && one)
      await api.call(route('mail.setStar'), { params: { id: one }, body: { starred: flags.is_starred } });
    else await api.call(route('mail.bulkStar'), { body: { ids, starred: flags.is_starred } });
  }
}

type Removal = { kind: 'archive' } | { kind: 'delete' } | { kind: 'move'; folder: string; label: string };

/**
 * A conversation row of a folder's list, as the server finds it again: its thread key, the folder, and the list's
 * account (none in the unified inbox). Archive and delete of that row take every mail of it in that folder.
 */
export type ThreadTarget = { threadId: string; folder: string; accountId?: string };
/** Conversation rows by row id. */
export type ThreadTargets = ReadonlyMap<string, ThreadTarget>;

/** The server's cap on conversations per request (`mail.archiveThreads`). */
const THREADS_PER_REQUEST = 100;

/**
 * Archive, trash or move of conversation rows: the server moves every mail of each in its folder, never expunges. A row
 * fails when one of its mails did not move.
 */
async function sendThreads(rows: string[], removal: Removal, threads: ThreadTargets): Promise<void> {
  const failed: string[] = [];
  let noArchive = false;
  for (let i = 0; i < rows.length; i += THREADS_PER_REQUEST) {
    const chunk = rows.slice(i, i + THREADS_PER_REQUEST);
    const body = { threads: chunk.map((id) => threads.get(id) as ThreadTarget) };
    let res: { threads: { ids: string[]; moved: string[] }[] };
    if (removal.kind === 'archive') {
      const archived = await api.call(route('mail.archiveThreads'), { body });
      if (archived.noArchiveFolder.length > 0) noArchive = true;
      res = archived;
    } else if (removal.kind === 'move')
      res = await api.call(route('mail.moveThreads'), { body: { ...body, folder: removal.folder } });
    else res = await api.call(route('mail.trashThreads'), { body });
    chunk.forEach((id, n) => {
      const done = res.threads[n];
      if (!done || done.moved.length < done.ids.length) failed.push(id);
    });
  }
  if (failed.length === 0) return;
  if (noArchive) throw new NoArchiveFolderError();
  throw new PartialError(failed);
}

/**
 * Sends a removal; throws a `PartialError` naming what the server did not do. Conversation rows (`threads`) go by
 * their thread and folder, the other rows by their id.
 */
async function sendRemoval(ids: string[], removal: Removal, threads?: ThreadTargets): Promise<void> {
  if (!threads) return sendMessages(ids, removal);
  const rows = ids.filter((id) => threads.has(id));
  if (rows.length === 0) return sendMessages(ids, removal);
  const plain = ids.filter((id) => !threads.has(id));
  const parts = [
    { ids: plain, sent: plain.length > 0 ? sendMessages(plain, removal) : Promise.resolve() },
    { ids: rows, sent: sendThreads(rows, removal, threads) },
  ];
  const settled = await Promise.allSettled(parts.map((p) => p.sent));
  const failed: string[] = [];
  let first: unknown;
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') return;
    first ??= r.reason;
    failed.push(...(r.reason instanceof PartialError ? r.reason.failed : (parts[i]?.ids ?? [])));
  });
  if (failed.length === 0) return;
  if (failed.length === ids.length && !(first instanceof PartialError)) throw first;
  throw new PartialError(failed, first instanceof PartialError ? first.reason : undefined);
}

async function sendMessages(ids: string[], removal: Removal): Promise<void> {
  const [one] = ids;
  switch (removal.kind) {
    case 'archive': {
      const res = await api.call(route('mail.bulkArchive'), { body: { ids } });
      const failed = ids.filter((id) => !res.archived.includes(id));
      if (res.noArchiveFolder.length > 0 && failed.length > 0) throw new NoArchiveFolderError();
      if (failed.length > 0) throw new PartialError(failed);
      return;
    }
    case 'delete': {
      if (ids.length === 1 && one) {
        await api.call(route('mail.deleteMessage'), { params: { id: one } });
        return;
      }
      const res = await api.call(route('mail.bulkDelete'), { body: { ids } });
      if (res.failed.length > 0)
        throw new PartialError(
          res.failed.map((f) => f.id),
          res.failed[0]?.reason,
        );
      return;
    }
    case 'move': {
      const res = await api.call(route('mail.bulkMove'), { body: { ids, folder: removal.folder } });
      const failed = ids.filter((id) => !res.moved.includes(id));
      if (failed.length > 0) throw new PartialError(failed);
      return;
    }
  }
}

/** The folder an archived or moved mail lands in, when the cache knows it: what the open conversation then says of it. */
function refileOf(qc: QueryClient, e: Entry, removal: Removal): string | undefined {
  if (removal.kind === 'move') return removal.folder;
  if (removal.kind !== 'archive') return undefined;
  const folders = qc.getQueryData<Folder[]>(foldersQuery(e.accountId).queryKey);
  return folders?.find((f) => folderRole(f) === 'archive')?.path;
}

function removalLabel(removal: Removal, n: number): string {
  const l = t.messages.done;
  if (removal.kind === 'move') return l.moved(n, removal.label);
  return removal.kind === 'archive' ? l.archived(n) : l.trashed(n);
}

function teaches(qc: QueryClient, targets: Entry[], removal: Removal): boolean {
  if (removal.kind !== 'move') return false;
  const state = qc.getQueryData<PromotionsState>(PROMOTIONS_KEY);
  return targets.every(
    (e) => e.folder !== removal.folder && inPromotions(state, e.accountId, removal.folder),
  );
}

/**
 * The mail screen's actions on one or more messages. All are optimistic: the cache changes at once, and an
 * error puts back what did not happen and says so. Archive, move and delete to the trash are held for the
 * undo bar before they reach the server (`undo.ts`); a permanent delete is sent at once, after the caller
 * asked for confirmation.
 */
/**
 * Archive, move, delete, snooze and folder changes never wait for the network (a stale intent must not reach
 * the server later): offline they are refused, and the user is told. True when the action may go on.
 */
export function requireNetwork(text: string = ot.needsNetwork): boolean {
  if (!isOffline()) return true;
  notify(text);
  return false;
}

/** Offline or unreachable: the flag change waits in the queue, the cache keeps showing it. */
function queueFlags(ids: string[], flags: Flags) {
  const q = flagQueue();
  for (const id of ids) {
    if (flags.is_read !== undefined) void q.add({ messageId: id, flag: 'read', value: flags.is_read });
    if (flags.is_starred !== undefined)
      void q.add({ messageId: id, flag: 'starred', value: flags.is_starred });
  }
}

export function useMailActions() {
  const qc = useQueryClient();

  const setFlags = (targets: Entry[], flags: Flags, opts: { undo?: boolean } = {}) => {
    if (targets.length === 0) return;
    const ids = targets.map((e) => e.id);
    const kind: ActionKind =
      flags.is_read !== undefined
        ? flags.is_read
          ? 'read'
          : 'unread'
        : flags.is_starred
          ? 'star'
          : 'unstar';
    void (async () => {
      await cancelFor(qc, ids);
      const undos = ids.map((id) => patchFlags(qc, id, flags));
      if (isOffline()) {
        queueFlags(ids, flags);
        return;
      }
      noteOwnFlags(ids, flags);
      const write = afterFlagWrites(ids, () => sendFlags(ids, flags));
      await track(qc, ids, write, { accounts: accountsOf(targets), pushed: true }).catch((err) => {
        // The network went away under the request: the change waits instead of being lost.
        if (err instanceof NetworkError) {
          queueFlags(ids, flags);
          return;
        }
        for (const undo of undos) undo();
        notify(actionError(kind, err, ids.length));
      });
    })();
    if (!opts.undo) return;
    offerUndo(t.messages.done[kind](ids.length), () => {
      // Each message gets back its own previous state.
      const groups = new Map<boolean, Entry[]>();
      for (const e of targets) {
        const before = flags.is_read !== undefined ? e.isRead : e.isStarred;
        groups.set(before, [...(groups.get(before) ?? []), e]);
      }
      const applied = flags.is_read ?? flags.is_starred;
      for (const [before, group] of groups) {
        // Those that already were as the action left them need nothing.
        if (before === applied) continue;
        setFlags(group, flags.is_read !== undefined ? { is_read: before } : { is_starred: before });
      }
    });
  };

  const remove = (targets: Entry[], removal: Removal, threads?: ThreadTargets) => {
    if (targets.length === 0) return;
    if (!requireNetwork()) return;
    const ids = targets.map((e) => e.id);
    const undos = new Map<string, () => void>();
    const putBack = (which: string[]) => {
      // Last out, first in: each undo puts its row back at the place it had when it was taken out.
      for (const id of which.toReversed()) undos.get(id)?.();
    };
    const landing = new Map<string, string>();
    holdAction({
      // A mail the person puts in Promotions teaches its sender: said, not done silently.
      label: teaches(qc, targets, removal)
        ? t.promotions.learnt(ids.length)
        : removalLabel(removal, ids.length),
      ids,
      landing,
      apply: () => {
        for (const t of targets) {
          // Archived or moved, a mail stays in its conversation (open in the pane) under its new folder.
          const refileTo = refileOf(qc, t, removal);
          if (refileTo !== undefined) landing.set(t.id, refileTo);
          undos.set(t.id, removeMessage(qc, t.id, refileTo === undefined ? {} : { refileTo }));
        }
      },
      revert: () => putBack(ids),
      commit: () =>
        track(qc, ids, sendRemoval(ids, removal, threads), { accounts: accountsOf(targets) }).catch((err) => {
          putBack(err instanceof PartialError ? err.failed : ids);
          notify(actionError(removal.kind, err, ids.length));
        }),
    });
  };

  /**
   * To a folder of another account: sent at once, not held for the undo bar (the copy is already in the other
   * account when it would be undone). The messages leave the list now; a notice counts them as the server moves
   * them, then says what moved and what did not, and those come back.
   */
  const moveAcross = (targets: Entry[], to: MoveTarget) => {
    if (targets.length === 0 || !requireNetwork()) return;
    const ids = targets.map((e) => e.id);
    const name = qc.getQueryData<Account[]>(['accounts.list'])?.find((a) => a.id === to.accountId)?.name;
    const where = name ? cm.where(name, to.label) : to.label;
    const undos = new Map(ids.map((id) => [id, removeMessage(qc, id)]));
    const notice = showToast({
      slot: `cross-move:${++crossMoves}`,
      text: cm.progress(0, ids.length, where),
      ms: null,
      close: { label: t.messages.dismiss },
    });
    const work = sendInChunks(
      ids,
      (chunk) =>
        api.call(route('mail.bulkMoveToAccount'), {
          body: { ids: chunk, accountId: to.accountId, folder: to.path },
        }),
      (done, total) => updateToast(notice, { text: cm.progress(done, total, where) }),
    );
    void track(qc, ids, work, { accounts: [...accountsOf(targets), to.accountId] }).then((result) => {
      const moved = new Set(result.moved);
      for (const id of ids) if (!moved.has(id)) undos.get(id)?.();
      const end = summary(result, where);
      const ms = end.tone === 'error' ? null : TOAST_MS;
      if (!updateToast(notice, { text: end.text, tone: end.tone, ms }))
        showToast({ text: end.text, tone: end.tone, ms, close: { label: t.messages.dismiss } });
    });
  };

  /** Deletes for good (Trash, Drafts): no hold, no undo. The caller has confirmed. */
  const removeForGood = (targets: Entry[]) => {
    if (targets.length === 0) return;
    if (!requireNetwork()) return;
    const ids = targets.map((e) => e.id);
    const undos = new Map(ids.map((id) => [id, removeMessage(qc, id)]));
    void track(qc, ids, sendRemoval(ids, { kind: 'delete' }), { accounts: accountsOf(targets) }).catch(
      (err) => {
        for (const id of err instanceof PartialError ? err.failed : ids) undos.get(id)?.();
        notify(actionError('delete', err, ids.length));
      },
    );
  };

  /** Sets a message aside until `until`; it leaves the list now and comes back then. */
  const snooze = (target: Entry, until: Date, whenLabel: string) => {
    if (!requireNetwork()) return;
    const undo = removeMessage(qc, target.id);
    void track(
      qc,
      [target.id],
      api.call(route('mail.snooze'), { params: { id: target.id }, body: { until: until.toISOString() } }),
    ).then(
      () => notify(t.messages.done.snoozed(whenLabel), 'info'),
      (err) => {
        undo();
        notify(actionError('snooze', err));
      },
    );
  };

  const unsnooze = (target: Entry) => {
    if (!requireNetwork()) return;
    const undo = removeMessage(qc, target.id);
    void track(qc, [target.id], api.call(route('mail.unsnooze'), { params: { id: target.id } })).then(
      () => notify(t.messages.done.unsnoozed, 'info'),
      (err) => {
        undo();
        notify(actionError('unsnooze', err));
      },
    );
  };

  return {
    setRead: (targets: Entry[], read: boolean, opts?: { undo?: boolean }) =>
      setFlags(targets, { is_read: read }, opts),
    setStar: (targets: Entry[], starred: boolean, opts?: { undo?: boolean }) =>
      setFlags(targets, { is_starred: starred }, opts),
    /** `threads`: the conversation rows among `targets`, whose every mail in their folder goes. */
    archive: (targets: Entry[], threads?: ThreadTargets) => remove(targets, { kind: 'archive' }, threads),
    trash: (targets: Entry[], threads?: ThreadTargets) => remove(targets, { kind: 'delete' }, threads),
    /** Inside one account an IMAP MOVE, held for the undo bar; the messages of other accounts go across. */
    move: (targets: Entry[], to: MoveTarget, threads?: ThreadTargets) => {
      const same = targets.filter((e) => e.accountId === to.accountId);
      if (same.length > 0) remove(same, { kind: 'move', folder: to.path, label: to.label }, threads);
      moveAcross(
        targets.filter((e) => e.accountId !== to.accountId),
        to,
      );
    },
    removeForGood,
    snooze,
    unsnooze,
  };
}

export type MailActions = ReturnType<typeof useMailActions>;
