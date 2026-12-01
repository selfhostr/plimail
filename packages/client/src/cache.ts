// Cache rules for TanStack Query 5, as plain functions: query keys per route, the queries each WebSocket
// event makes stale, and the flag patch of `message_flags`. The app wires them to its QueryClient.
//
// Rule of thumb: invalidate broadly. Invalidation refetches active queries only, so an extra key costs a
// request; a missing key leaves a list stale with no sign, which is the failure we refuse.
import type { RouteContract, WsServerEvent, WsServerEventType } from '@plimail/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { ApiClient, CallInput, CallOptions, CallOutput } from './call.ts';
import type { RouteId } from './routes.ts';

/** `[routeId]` or `[routeId, { params?, query? }]`. The body is never part of a key. */
export type RouteQueryKey = readonly [RouteId] | readonly [RouteId, { params?: unknown; query?: unknown }];

function defined(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = v;
  return Object.keys(out).length ? out : undefined;
}

/**
 * The key of one route call. TanStack matches keys by prefix and object subset, so
 * `queryKeyFor(routes.mail.listFolders, { params: { id } })` also targets every variant of that call.
 */
export function queryKeyFor<R extends RouteContract>(route: R, input?: CallInput<R>): RouteQueryKey {
  const i = (input ?? {}) as { params?: unknown; query?: unknown };
  const parts: { params?: unknown; query?: unknown } = {};
  const params = defined(i.params);
  const query = defined(i.query);
  if (params !== undefined) parts.params = params;
  if (query !== undefined) parts.query = query;
  const id = route.id as RouteId;
  return Object.keys(parts).length ? [id, parts] : [id];
}

/** `{ queryKey, queryFn }` for `useQuery` / `queryClient.fetchQuery`. */
export function queryOptionsFor<R extends RouteContract>(
  api: ApiClient,
  route: R,
  input?: CallInput<R>,
  options: Omit<CallOptions, 'signal'> = {},
): { queryKey: RouteQueryKey; queryFn: (ctx: { signal: AbortSignal }) => Promise<CallOutput<R>> } {
  return {
    queryKey: queryKeyFor(route, input),
    queryFn: ({ signal }) =>
      (api.call as (r: R, i: unknown, o: CallOptions) => Promise<CallOutput<R>>)(route, input ?? {}, {
        ...options,
        signal,
      }),
  };
}

// ── WebSocket event → stale queries ─────────────────────────────────────────

/** A query-key prefix to invalidate: a route id, optionally narrowed by params or query. */
export type Invalidation = readonly [RouteId] | readonly [RouteId, { params?: object; query?: object }];

const lists: Invalidation[] = [
  ['mail.listMessages'],
  ['mail.getThread'],
  ['mail.getThreadByPath'],
  ['search.messages'],
];
const counts: Invalidation[] = [['mail.unreadCounts'], ['mail.categoryCounts']];
const foldersOf = (accountId: string | null): Invalidation[] =>
  accountId === null ? [['mail.listFolders']] : [['mail.listFolders', { params: { id: accountId } }]];

type Table = { [T in WsServerEventType]: (event: Extract<WsServerEvent, { type: T }>) => Invalidation[] };

/** One row per event of the contract (specs/ws.md); a new event fails the typecheck until it is mapped. */
const table: Table = {
  connected: () => [],
  pong: () => [],
  exists_hint: () => [],
  new_messages: (e) => [...lists, ...counts, ...foldersOf(e.accountId)],
  folder_counts: (e) => [...counts, ...foldersOf(e.accountId)],
  account_connected: () => [['accounts.list']],
  account_error: () => [['accounts.list']],
  folders_synced: (e) => foldersOf(e.accountId),
  sync_complete: (e) => [...lists, ...counts, ...foldersOf(e.accountId)],
  flags_synced: () => [...lists, ...counts],
  // The rows are patched in place (`patchMessageFlags`); only the counts are refetched.
  message_flags: () => [...counts],
  folder_updated: (e) => [...lists, ...counts, ...foldersOf(e.accountId)],
  folder_emptied: (e) => [...lists, ...counts, ...foldersOf(e.accountId)],
  drafts_changed: () => [['mailSend.replyDraftIndicators']],
  snooze_wakeup: () => [...lists, ...counts],
  scheduled_changed: (e) => [
    ['mailSend.listScheduled'],
    ['mailSend.countScheduled'],
    ['mailSend.getScheduled', { params: { id: e.id } }],
  ],
  backfill_all_start: () => [],
  // Frequent during a backfill: the app should throttle the refetch (the old frontend waited 2 s).
  backfill_progress: () => [['mail.listMessages']],
  backfill_complete: (e) => [...lists, ...counts, ...foldersOf(e.accountId)],
  backfill_all_complete: (e) => [...lists, ...counts, ...foldersOf(e.accountId)],
  mail_import_progress: (e) => (e.done ? [...lists, ...counts, ...foldersOf(e.accountId)] : []),
  rules_run_complete: () => [...lists, ...counts],
  secure_message_reply: () => [['secureMessages.list']],
};

/** The query-key prefixes an event makes stale. */
export function invalidationsFor(event: WsServerEvent): Invalidation[] {
  return (table[event.type] as (e: WsServerEvent) => Invalidation[])(event);
}

// ── message_flags → patched rows ────────────────────────────────────────────

type FlagChange = Extract<WsServerEvent, { type: 'message_flags' }>['changes'][number];

function patchRow(row: unknown, byId: Map<string, FlagChange>): unknown {
  if (typeof row !== 'object' || row === null) return row;
  const r = row as Record<string, unknown>;
  const change = typeof r.id === 'string' ? byId.get(r.id) : undefined;
  if (!change) return row;
  let next: Record<string, unknown> | null = null;
  for (const key of ['is_read', 'is_starred'] as const) {
    const value = change[key];
    if (typeof value === 'boolean' && key in r && r[key] !== value) {
      next ??= { ...r };
      next[key] = value;
    }
  }
  return next ?? row;
}

function patchMessages(data: unknown, byId: Map<string, FlagChange>): unknown {
  if (typeof data !== 'object' || data === null) return data;
  const d = data as Record<string, unknown>;
  // Infinite queries: `{ pages: [...] }`.
  if (Array.isArray(d.pages)) {
    const pages = d.pages.map((p) => patchMessages(p, byId));
    return pages.every((p, i) => p === (d.pages as unknown[])[i]) ? data : { ...d, pages };
  }
  if (Array.isArray(d.messages)) {
    const messages = d.messages.map((m) => patchRow(m, byId));
    return messages.every((m, i) => m === (d.messages as unknown[])[i]) ? data : { ...d, messages };
  }
  return patchRow(data, byId);
}

/**
 * Applies `message_flags` changes to cached data of any message shape (a list, a thread, a search
 * answer, one message, infinite pages). Returns the same reference when nothing changed.
 */
export function patchMessageFlags(data: unknown, changes: readonly FlagChange[]): unknown {
  const byId = new Map(changes.filter((c) => c.id).map((c) => [c.id, c]));
  return byId.size ? patchMessages(data, byId) : data;
}

/** Routes whose cached data holds message rows that `message_flags` patches. */
export const FLAG_PATCHED_ROUTES: readonly RouteId[] = [
  'mail.listMessages',
  'mail.getThread',
  'mail.getThreadByPath',
  'mail.getMessage',
  'search.messages',
];

export type CacheClient = Pick<QueryClient, 'invalidateQueries' | 'setQueriesData'>;

/** Applies one WebSocket event to the cache: patches flags, invalidates what it made stale. */
export async function applyEvent(queryClient: CacheClient, event: WsServerEvent): Promise<void> {
  if (event.type === 'message_flags') {
    for (const id of FLAG_PATCHED_ROUTES) {
      queryClient.setQueriesData({ queryKey: [id] }, (old: unknown) =>
        old === undefined ? old : patchMessageFlags(old, event.changes),
      );
    }
  }
  await Promise.all(
    invalidationsFor(event).map((queryKey) => queryClient.invalidateQueries({ queryKey: [...queryKey] })),
  );
}

/** After a WebSocket reconnect: every query is stale, since missed events are not replayed. */
export function invalidateAll(queryClient: Pick<QueryClient, 'invalidateQueries'>): Promise<void> {
  return queryClient.invalidateQueries();
}
