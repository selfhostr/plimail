// What each `/ws` event does to the TanStack Query cache (specs/ws.md, frontend plan §3). Query keys start
// with the contract route id, then the route's input when it has one: `['mail.listFolders', { id }]`
// (params), `['mail.listMessages', { accountId, folder, ... }]` (query, no `accountId` for the unified list).
//
// Most events are "something changed, refetch": they invalidate, which refetches the queries on screen and
// marks the others stale. Invalidating too much costs a request; invalidating too little leaves a list
// stale with no sign, which is the failure we refuse. Only data the event carries is written in place:
// flags (`message_flags`), account errors, and the time of the last sync.
import type { WsServerEvent, WsServerEventType } from '@plimail/contract';
import type { InvalidateOptions, InvalidateQueryFilters, Query, QueryClient } from '@tanstack/query-core';

export type CacheClient = Pick<
  QueryClient,
  'invalidateQueries' | 'resetQueries' | 'setQueriesData' | 'setQueryData'
>;

type Event<T extends WsServerEventType> = Extract<WsServerEvent, { type: T }>;
type FlagChange = Event<'message_flags'>['changes'][number];

/** A query whose data holds message rows (lists, threads, one message, search). */
const MESSAGE_ROUTES = new Set([
  'mail.getThread',
  'mail.getThreadByPath',
  'mail.getMessage',
  'search.messages',
]);

function inputOf(query: Query): Record<string, unknown> {
  const input = query.queryKey[1];
  return input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
}

/** Message lists of that account, and the unified ones (no `accountId`), which include it. All when null. */
function listsOf(accountId: string | null | undefined): InvalidateQueryFilters {
  return {
    predicate: (q) => {
      if (q.queryKey[0] !== 'mail.listMessages') return false;
      const listed = inputOf(q).accountId;
      return accountId == null || listed === undefined || listed === accountId;
    },
  };
}

const messages: InvalidateQueryFilters = { predicate: (q) => MESSAGE_ROUTES.has(String(q.queryKey[0])) };
const counts: InvalidateQueryFilters = { queryKey: ['mail.unreadCounts'] };

/** The folder tree (with its counts) of that account, or of every account. */
const foldersOf = (accountId: string | null | undefined): InvalidateQueryFilters =>
  accountId == null
    ? { queryKey: ['mail.listFolders'] }
    : { queryKey: ['mail.listFolders', { id: accountId }] };

/** Everything mail content touches for an account: lists, threads and messages, counts, folder tree. */
const mailOf = (accountId: string | null | undefined) => [
  listsOf(accountId),
  messages,
  counts,
  foldersOf(accountId),
];

/** The queries `message_flags` patches in place: flat lists, threads, messages, search. */
const patchedByFlags = (q: Query) =>
  (q.queryKey[0] === 'mail.listMessages' && inputOf(q).threaded !== 'true') ||
  MESSAGE_ROUTES.has(String(q.queryKey[0]));

type Effect = {
  invalidate?: InvalidateQueryFilters[];
  /**
   * `false` keeps a refetch already running instead of restarting it. Only for events that come in bursts
   * and are followed by one that refetches for real (`backfill_progress`, then `backfill_complete`).
   */
  cancelRefetch?: boolean;
  /** The account had a successful sync now. */
  synced?: string | null;
  write?: (cache: CacheClient, now: number) => void;
};

type Account = {
  id: string;
  last_sync: string | null;
  sync_error: string | null;
  sync_error_code: string | null;
};

function patchAccount(cache: CacheClient, id: string, patch: (a: Account) => Partial<Account> | null) {
  cache.setQueryData<Account[]>(['accounts.list'], (old) => {
    if (!Array.isArray(old)) return old;
    let changed = false;
    const next = old.map((a) => {
      const p = a.id === id ? patch(a) : null;
      if (!p || Object.entries(p).every(([k, v]) => a[k as keyof Account] === v)) return a;
      changed = true;
      return { ...a, ...p };
    });
    return changed ? next : old;
  });
}

const ACCOUNT_GROUPS = { mail: 'accounts.', calendar: 'calendar.', contacts: 'addressBooks.' } as const;

/** Every query of a group of routes, by the prefix of their ids. */
const groupOf = (prefix: string): InvalidateQueryFilters => ({
  predicate: (q) => String(q.queryKey[0]).startsWith(prefix),
});

/** One row per event of the contract: a new event fails the typecheck until it is mapped here. */
const effects: { [T in WsServerEventType]: (event: Event<T>, own: boolean) => Effect } = {
  connected: () => ({}),
  pong: () => ({}),
  // EXISTS counts messages, not unread ones: the sync that follows sends what matters.
  exists_hint: () => ({}),
  // The previews are not list rows (no uid, date, addresses...): the lists are refetched, not prepended to.
  new_messages: (e) => ({ invalidate: mailOf(e.accountId), synced: e.accountId }),
  // A STATUS cycle: no folder and no numbers in the event.
  folder_counts: (e) => ({ invalidate: [counts, foldersOf(e.accountId)] }),
  // Both carry what they change. Nothing is read again: an answer older than the error would take it off the screen.
  account_connected: (e) => ({
    write: (cache) => patchAccount(cache, e.accountId, () => ({ sync_error: null, sync_error_code: null })),
  }),
  account_error: (e) => ({
    write: (cache) =>
      patchAccount(cache, e.accountId, () => ({ sync_error: e.error, sync_error_code: e.code })),
  }),
  // An administrator changed an account, the verification of an address moved on, or a calendar or CardDAV account ended its first sync.
  // A kind this version does not know: every query.
  accounts_changed: (e) => ({ invalidate: [groupOf(ACCOUNT_GROUPS[e.kind] ?? '')] }),
  folders_synced: (e) => ({ invalidate: [foldersOf(e.accountId)], synced: e.accountId }),
  sync_complete: (e) => ({ invalidate: mailOf(e.accountId), synced: e.accountId }),
  flags_synced: (e) => ({ invalidate: mailOf(e.accountId), synced: e.accountId }),
  message_flags: (e, own) => ({
    // Flat rows are patched in place; a threaded row also carries the thread's unread count, which only
    // the server can recompute. A patched query whose fetch is already running is restarted: that fetch may
    // have read the rows before the change, and its answer would put the old flags back with no sign.
    //
    // The echo of this client's own change (`own`) already is in the threaded rows: the optimistic write
    // patched them, so only the counts are read again (and a fetch that may predate the change restarted).
    invalidate: [
      counts,
      foldersOf(e.accountId),
      ...(own
        ? []
        : [
            {
              predicate: (q: Query) =>
                q.queryKey[0] === 'mail.listMessages' && inputOf(q).threaded === 'true',
            },
          ]),
      { predicate: (q) => patchedByFlags(q) && q.state.fetchStatus === 'fetching' },
    ],
    write: (cache) => {
      const byId = new Map(e.changes.map((c) => [c.id, c]));
      if (!byId.size) return;
      cache.setQueriesData({ predicate: patchedByFlags }, (old: unknown) => patchFlags(old, byId));
    },
  }),
  folder_updated: (e) => ({ invalidate: mailOf(e.accountId) }),
  folder_emptied: (e) => ({ invalidate: mailOf(e.accountId) }),
  drafts_changed: () => ({ invalidate: [{ queryKey: ['mailSend.replyDraftIndicators'] }] }),
  snooze_wakeup: (e) => ({ invalidate: mailOf(e.accountId) }),
  scheduled_changed: (e) => ({
    invalidate: [
      { queryKey: ['mailSend.listScheduled'] },
      { queryKey: ['mailSend.countScheduled'] },
      { queryKey: ['mailSend.getScheduled', { id: e.id }] },
      // `unreadCounts` carries the scheduled counts of the sidebar.
      counts,
    ],
  }),
  // Progress lives in the sync state (syncState.ts), not in a query.
  backfill_all_start: () => ({}),
  backfill_progress: (e) => ({ invalidate: [listsOf(e.accountId)], cancelRefetch: false }),
  // On a first INBOX sync of more than 20 messages it follows `new_messages` at once (INV-23): it must
  // restart the list fetch that `new_messages` began, or the rows it filled would stay unseen.
  backfill_complete: (e) => ({ invalidate: mailOf(e.accountId), synced: e.accountId }),
  backfill_all_complete: (e) => ({ invalidate: mailOf(e.accountId), synced: e.accountId }),
  mail_import_progress: (e) => (e.done ? { invalidate: mailOf(e.accountId) } : {}),
  rules_run_complete: (e) => (e.ok ? { invalidate: mailOf(null) } : {}),
  secure_message_reply: () => ({ invalidate: [{ queryKey: ['secureMessages.list'] }] }),
  notification: () => ({ invalidate: [{ queryKey: ['notifications.list'] }] }),
  // The team chat (specs/api/chat.md#websocket). A message is added to the open history in place (no refetch of
  // its pages) and the counters (the list, and `unreadTotal` of chat.me) are read again; a read mark moved on
  // another tab, the counters only. What the event carries is written in place, in every cached history of the
  // conversation (the latest one and a view opened on a search result): a new message, the reactions of a message
  // (`reaction`), an edited or deleted message (`edit`, `delete`), and what a member shows (`presence`, written
  // in the member lists and the peers of the conversations). A deleted message also changes the counters and
  // the last message of the list; an edit only that last message. A `profile` change reads the photos and the
  // names again; anything else about the user's conversations or organisation, every chat query.
  chat: (e) => {
    const counters = [{ queryKey: ['chat.conversations'] }, { queryKey: ['chat.me'] }];
    const histories = (conversationId: string) => ({ queryKey: ['chat.messages', { id: conversationId }] });
    // A posts channel's list and its open post: read again (a message of a post changes its count and activity).
    const posts = (conversationId: string) => [
      { queryKey: ['chat.posts', { id: conversationId }] },
      { queryKey: ['chat.post', { id: conversationId }] },
    ];
    if (e.kind === 'message' && e.conversationId && e.message) {
      const { conversationId, message } = { conversationId: e.conversationId, message: e.message };
      return {
        invalidate: [...counters, ...posts(conversationId)],
        write: (cache) =>
          cache.setQueriesData(histories(conversationId), (old: unknown) => appendChatMessage(old, message)),
      };
    }
    if (e.kind === 'read') return { invalidate: counters };
    if ((e.kind === 'edit' || e.kind === 'delete') && e.conversationId && e.message) {
      const { conversationId, message } = { conversationId: e.conversationId, message: e.message };
      const { quote } = e;
      return {
        invalidate: [
          ...(e.kind === 'delete' ? counters : [{ queryKey: ['chat.conversations'] }]),
          ...posts(conversationId),
        ],
        write: (cache) =>
          cache.setQueriesData(histories(conversationId), (old: unknown) =>
            setChatQuote(replaceChatMessage(old, message), quote),
          ),
      };
    }
    if (e.kind === 'reaction' && e.conversationId && e.messageId && e.reactions) {
      const { conversationId, messageId, reactions } = e;
      return {
        invalidate: [{ queryKey: ['chat.post', { id: conversationId }] }],
        write: (cache) =>
          cache.setQueriesData(histories(conversationId), (old: unknown) =>
            setChatReactions(old, messageId, reactions),
          ),
      };
    }
    // A voice note's transcription (or summary) changed: written in the histories and the cached searches, no refetch.
    if (e.kind === 'voice' && e.conversationId && e.messageId && e.attachmentId && e.transcript) {
      const { conversationId, messageId, attachmentId, transcript } = e;
      return {
        write: (cache) => {
          cache.setQueriesData(histories(conversationId), (old: unknown) =>
            setVoiceTranscript(old, messageId, attachmentId, transcript),
          );
          cache.setQueriesData({ queryKey: ['chat.search'] }, (old: unknown) =>
            setVoiceTranscript(old, messageId, attachmentId, transcript),
          );
        },
      };
    }
    if (e.kind === 'presence' && e.presence) {
      const presence = e.presence;
      return {
        // The caller's own `effective` status of the settings, and `calendarDnd` of chat.me, may have moved too
        // (an event began).
        invalidate: [{ queryKey: ['chat.presenceSettings'] }, ownMe(presence.userId)],
        write: (cache) => {
          for (const key of [['chat.members'], ['chat.conversationMembers'], ['chat.conversations']]) {
            cache.setQueriesData({ queryKey: key }, (old: unknown) =>
              setChatMemberStatus(old, presence.userId, presence.status),
            );
          }
        },
      };
    }
    // Voice rooms: who is in a room, or a room itself, changed. Nothing else of the chat moves.
    if (e.kind === 'rooms') return { invalidate: [{ queryKey: ['chat.rooms'] }] };
    // The bots or their commands changed: the list is read again, and the conversations (the bot channel may have
    // appeared or gone). A bot's messages are ordinary `message` and `edit` events.
    if (e.kind === 'bots') {
      return { invalidate: [{ queryKey: ['chat.bots'] }, { queryKey: ['chat.conversations'] }] };
    }
    if (e.kind === 'profile') {
      return {
        invalidate: [
          { queryKey: ['chat.members'] },
          { queryKey: ['chat.conversationMembers'] },
          { queryKey: ['chat.conversations'] },
          // Who wears what, and which address is whom (chat-decorations.md): one small table, read again here.
          { queryKey: ['chat.decorationDirectory'] },
        ],
      };
    }
    const all = { predicate: (q: Query) => String(q.queryKey[0]).startsWith('chat.') };
    // The user lost what they saw: emptied at once, then read again where it is on screen. A refetch alone would
    // keep what a 404 answers, and what is on no screen now.
    if (e.reset) return { write: (cache) => void cache.resetQueries(all) };
    return { invalidate: [all] };
  },
  // A notification to show, not a change: what it is about has its own event.
  push: () => ({}),
  // Who is typing is no query: the web keeps it in memory (screens/chat/typists.ts).
  chat_typing: () => ({}),
  // A reminder came due: the toasts read the due list again (the notification itself is the web's business).
  calendar_reminder: () => ({ invalidate: [{ queryKey: ['calendar.dueReminders'] }] }),
  // A QR pairing changed: its status, and the device list once a phone is connected.
  qr_pairing: (e) => ({
    invalidate: [
      { queryKey: ['auth.qrPairStatus', { id: e.id }] },
      ...(e.status === 'completed' ? [{ queryKey: ['auth.listDevices'] }] : []),
    ],
  }),
};

function patchRow(row: unknown, byId: Map<string, FlagChange>): unknown {
  if (row === null || typeof row !== 'object') return row;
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
  // A reply, a reply to all or a forward that left marks its original. The rows carry these fields as optional
  // (absent reads as false), so a row without them still takes a mark that is set.
  for (const key of ['is_answered', 'is_replied_all', 'is_forwarded'] as const) {
    const value = change[key];
    if (typeof value === 'boolean' && (r[key] ?? false) !== value) {
      next ??= { ...r };
      next[key] = value;
    }
  }
  // A labelling (`labels.apply`) sends the message's whole label list; a row from a server without labels has
  // no `labels` key and is left as it is.
  if (Array.isArray(change.labels) && 'labels' in r && !sameList(r.labels, change.labels)) {
    next ??= { ...r };
    next.labels = change.labels;
  }
  return next ?? row;
}

function sameList(a: unknown, b: readonly string[]): boolean {
  return Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function mapSame<T>(items: readonly T[], fn: (item: T) => T): readonly T[] {
  const out = items.map(fn);
  return out.every((item, i) => item === items[i]) ? items : out;
}

/**
 * The cached data with the flag changes applied to its rows: a list, thread or search answer
 * (`{ messages }`), one message, or infinite pages. The same reference when nothing changed.
 */
export function patchFlags(data: unknown, byId: Map<string, FlagChange>): unknown {
  if (data === null || typeof data !== 'object') return data;
  if (Array.isArray(data)) {
    const next = mapSame(data, (row) => patchFlags(row, byId));
    return next === data ? data : next;
  }
  const d = data as Record<string, unknown>;
  for (const field of ['pages', 'messages'] as const) {
    const items = d[field];
    if (!Array.isArray(items)) continue;
    const next = mapSame(items, (item) =>
      field === 'pages' ? patchFlags(item, byId) : patchRow(item, byId),
    );
    return next === items ? data : { ...d, [field]: next };
  }
  return patchRow(data, byId);
}

export type ApplyOptions = {
  /** The time of the event, `Date.now()` by default. */
  now?: number;
  /** The event only repeats a change this client made and already wrote to its cache (`message_flags`). */
  own?: boolean;
};

/**
 * Applies one server event to the cache: writes what the event carries, then invalidates what it made
 * stale. The event must come from the connection manager, which drops invalid and unknown frames.
 * Resolves once the refetches it started are done.
 */
export async function applyEvent(cache: CacheClient, event: WsServerEvent, options: ApplyOptions = {}) {
  const now = options.now ?? Date.now();
  const effect = (effects[event.type] as (e: WsServerEvent, own: boolean) => Effect)(
    event,
    options.own ?? false,
  );
  effect.write?.(cache, now);
  if (effect.synced) {
    const at = new Date(now).toISOString();
    patchAccount(cache, effect.synced, (a) =>
      a.last_sync !== null && a.last_sync >= at ? null : { last_sync: at },
    );
  }
  const opts: InvalidateOptions = { cancelRefetch: effect.cancelRefetch ?? true };
  await Promise.all((effect.invalidate ?? []).map((f) => cache.invalidateQueries(f, opts)));
}

type HistoryPage = { messages?: { id: string }[]; hasAfter?: boolean };

/**
 * The cached history of a conversation (infinite pages, newest page first) with `message` at the end of its
 * newest page, unless it is there already (the sender's own tab adds it from the answer too). Nothing cached
 * yet: left alone, the history is read when it opens. A view opened on a search result whose newest page has
 * newer messages after it (`hasAfter`) is left alone too: the message is not next to what it shows.
 */
export function appendChatMessage(data: unknown, message: { id: string }): unknown {
  if (data === null || typeof data !== 'object') return data;
  const d = data as { pages?: unknown };
  if (!Array.isArray(d.pages) || d.pages.length === 0) return data;
  const pages = d.pages as HistoryPage[];
  if (pages.some((p) => p.messages?.some((m) => m.id === message.id))) return data;
  const [first, ...rest] = pages;
  if (first?.hasAfter === true) return data;
  return { ...d, pages: [{ ...first, messages: [...(first?.messages ?? []), message] }, ...rest] };
}

/** The cached history with the message of the same id replaced (an edit, a deletion); not cached or not there: left alone. */
export function replaceChatMessage(data: unknown, message: { id: string }): unknown {
  if (data === null || typeof data !== 'object') return data;
  const d = data as { pages?: unknown };
  if (!Array.isArray(d.pages)) return data;
  const pages = (d.pages as HistoryPage[]).map((p) => ({
    ...p,
    messages: p.messages?.map((m) => (m.id === message.id ? message : m)),
  }));
  return { ...d, pages };
}

/** The cached history with what its replies show of one message (`quote`, of an `edit` or a `delete`) brought up to date. */
export function setChatQuote(data: unknown, quote: { id: string } | undefined): unknown {
  if (!quote || data === null || typeof data !== 'object') return data;
  const d = data as { pages?: unknown };
  if (!Array.isArray(d.pages)) return data;
  const pages = (d.pages as { messages?: { replyTo?: { id: string } | null }[] }[]).map((p) => ({
    ...p,
    messages: p.messages?.map((m) => (m.replyTo?.id === quote.id ? { ...m, replyTo: quote } : m)),
  }));
  return { ...d, pages };
}

type VoiceMessage = { id: string; attachments?: { id: string; voice?: { transcript?: unknown } | null }[] };

function withTranscript(m: VoiceMessage, messageId: string, attachmentId: string, transcript: unknown) {
  if (m.id !== messageId) return m;
  return {
    ...m,
    attachments: m.attachments?.map((a) =>
      a.id === attachmentId && a.voice ? { ...a, voice: { ...a.voice, transcript } } : a,
    ),
  };
}

/**
 * The cached messages (a history's pages, or a search's `messages`) with the transcription of one voice note
 * replaced (a `voice` event). Not cached, or the note not there: left alone.
 */
export function setVoiceTranscript(
  data: unknown,
  messageId: string,
  attachmentId: string,
  transcript: unknown,
): unknown {
  if (data === null || typeof data !== 'object') return data;
  const d = data as { pages?: unknown; messages?: unknown };
  const patch = (list: unknown) =>
    (list as VoiceMessage[]).map((m) => withTranscript(m, messageId, attachmentId, transcript));
  if (Array.isArray(d.pages)) {
    return {
      ...d,
      pages: (d.pages as { messages?: unknown }[]).map((p) => ({
        ...p,
        messages: Array.isArray(p.messages) ? patch(p.messages) : p.messages,
      })),
    };
  }
  if (Array.isArray(d.messages)) return { ...d, messages: patch(d.messages) };
  return data;
}

/** The cached history of a conversation with the reactions of one message replaced (not cached: left alone). */
export function setChatReactions(data: unknown, messageId: string, reactions: unknown): unknown {
  if (data === null || typeof data !== 'object') return data;
  const d = data as { pages?: unknown };
  if (!Array.isArray(d.pages)) return data;
  const pages = (d.pages as { messages?: { id: string }[] }[]).map((p) => ({
    ...p,
    messages: p.messages?.map((m) => (m.id === messageId ? { ...m, reactions } : m)),
  }));
  return { ...d, pages };
}

type Shown = { id: string; status?: string; online?: boolean };

/**
 * A cached member list (`chat.members`, `chat.conversationMembers`: `members`) or conversation list
 * (`chat.conversations`: the `peer` of each) with what one member shows put in; other data is left alone.
 */
export function setChatMemberStatus(data: unknown, userId: string, status: string): unknown {
  if (data === null || typeof data !== 'object') return data;
  const d = data as { members?: Shown[]; conversations?: { peer?: Shown | null }[] };
  const set = (m: Shown): Shown => (m.id === userId ? { ...m, status, online: status !== 'offline' } : m);
  if (Array.isArray(d.members)) return { ...d, members: d.members.map(set) };
  if (Array.isArray(d.conversations))
    return {
      ...d,
      conversations: d.conversations.map((c) => (c.peer ? { ...c, peer: set(c.peer) } : c)),
    };
  return data;
}

/** `chat.me`, read again when the member who changed what they show is the one it is about. */
const ownMe = (userId: string): InvalidateQueryFilters => ({
  queryKey: ['chat.me'],
  predicate: (q) => (q.state.data as { userId?: string } | undefined)?.userId === userId,
});
