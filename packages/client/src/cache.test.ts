import { WsServerEvent, type WsServerEventType } from '@plimail/contract';
import { QueryClient, QueryObserver } from '@tanstack/query-core';
import { describe, expect, it, vi } from 'vitest';
import {
  appendChatMessage,
  applyEvent,
  patchFlags,
  replaceChatMessage,
  setChatMemberStatus,
  setVoiceTranscript,
} from './cache.ts';
import { createWsManager, type WebSocketLike } from './ws.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const NOW = Date.parse('2026-12-02T10:00:00.000Z');

const account = (id: string) => ({
  id,
  last_sync: '2026-12-02T09:00:00.000Z',
  sync_error: null as string | null,
  sync_error_code: null as string | null,
});
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  is_read: false,
  is_starred: false,
  ...extra,
});

/** Every kind of query the reducer may touch, plus two it must never touch. */
const keys = {
  accounts: ['accounts.list'],
  counts: ['mail.unreadCounts'],
  foldersA: ['mail.listFolders', { id: A }],
  foldersB: ['mail.listFolders', { id: B }],
  listA: ['mail.listMessages', { accountId: A, folder: 'INBOX' }],
  listB: ['mail.listMessages', { accountId: B, folder: 'INBOX' }],
  unified: ['mail.listMessages', { folder: 'INBOX' }],
  threadedA: ['mail.listMessages', { accountId: A, folder: 'INBOX', threaded: 'true' }],
  thread: ['mail.getThread', { id: 't1' }],
  message: ['mail.getMessage', { id: 'm1' }],
  search: ['search.messages', { q: 'facture' }],
  scheduled: ['mailSend.listScheduled'],
  scheduledCount: ['mailSend.countScheduled', { accountId: A }],
  scheduledOne: ['mailSend.getScheduled', { id: 's1' }],
  scheduledOther: ['mailSend.getScheduled', { id: 's2' }],
  drafts: ['mailSend.replyDraftIndicators'],
  secure: ['secureMessages.list'],
  notifications: ['notifications.list'],
  qrPairing: ['auth.qrPairStatus', { id: 'p1' }],
  qrOther: ['auth.qrPairStatus', { id: 'p2' }],
  devices: ['auth.listDevices'],
  me: ['auth.me'],
  calendars: ['calendar.listCalendars'],
  chatMe: ['chat.me'],
  chatConversations: ['chat.conversations'],
  chatRooms: ['chat.rooms'],
  chatBots: ['chat.bots'],
  chatMessages: ['chat.messages', { id: 'c1' }],
  dueReminders: ['calendar.dueReminders', { from: 'a', to: 'b' }],
  carddav: ['addressBooks.listAccounts'],
} as const;
type Name = keyof typeof keys;

function seeded() {
  const qc = new QueryClient();
  for (const [name, key] of Object.entries(keys)) {
    const data =
      name === 'accounts'
        ? [account(A), account(B)]
        : name === 'message'
          ? row('m1')
          : name.startsWith('list') ||
              name === 'unified' ||
              name === 'threadedA' ||
              name === 'thread' ||
              name === 'search'
            ? { messages: [row('m1'), row('m2')], total: 2 }
            : { seeded: name };
    qc.setQueryData(key, data);
  }
  const invalidated = () =>
    (Object.keys(keys) as Name[]).filter((n) => qc.getQueryState(keys[n])?.isInvalidated).sort();
  return { qc, invalidated };
}

const mailOfA: Name[] = [
  'counts',
  'foldersA',
  'listA',
  'message',
  'search',
  'thread',
  'threadedA',
  'unified',
];
const mailOfAll: Name[] = [...mailOfA, 'foldersB', 'listB'];
const preview = {
  id: 'm9',
  accountId: A,
  folder: 'INBOX',
  subject: 'Salut',
  fromName: 'Alice',
  fromEmail: 'a@x',
};

type Row = {
  name: string;
  event: Record<string, unknown> & { type: WsServerEventType };
  invalidates: Name[];
  /** What `accounts.list` holds for account A afterwards, when the event changes it. */
  accountA?: Partial<ReturnType<typeof account>>;
};

const stamped = { last_sync: new Date(NOW).toISOString() };

/** One row per event of specs/ws.md (and per variant that behaves differently). */
const table: Row[] = [
  { name: 'connected', event: { type: 'connected' }, invalidates: [] },
  { name: 'pong', event: { type: 'pong' }, invalidates: [] },
  {
    name: 'chat_typing',
    event: { type: 'chat_typing', conversationId: 'c1', parentId: null, userId: 'u1', name: 'Claire' },
    invalidates: [],
  },
  { name: 'push', event: { type: 'push', id: 'p1', payload: { title: 'Ann' } }, invalidates: [] },
  { name: 'exists_hint', event: { type: 'exists_hint', accountId: A, delta: 1 }, invalidates: [] },
  {
    name: 'new_messages',
    event: {
      type: 'new_messages',
      accountId: A,
      folder: 'INBOX',
      messages: [preview],
      count: 1,
      alertMessages: [preview],
      alertCount: 1,
    },
    invalidates: mailOfA,
    accountA: stamped,
  },
  {
    name: 'folder_counts',
    event: { type: 'folder_counts', accountId: A },
    invalidates: ['counts', 'foldersA'],
  },
  {
    name: 'account_connected',
    event: { type: 'account_connected', accountId: A },
    invalidates: [],
    accountA: { sync_error: null, sync_error_code: null },
  },
  {
    name: 'account_error',
    event: { type: 'account_error', accountId: A, error: 'Authentication failed', code: 'auth_failed' },
    invalidates: [],
    accountA: { sync_error: 'Authentication failed', sync_error_code: 'auth_failed' },
  },
  {
    name: 'accounts_changed, a mail account',
    event: { type: 'accounts_changed', kind: 'mail' },
    invalidates: ['accounts'],
  },
  {
    name: 'accounts_changed, a CalDAV account',
    event: { type: 'accounts_changed', kind: 'calendar' },
    invalidates: ['calendars', 'dueReminders'],
  },
  {
    name: 'accounts_changed, a CardDAV account',
    event: { type: 'accounts_changed', kind: 'contacts' },
    invalidates: ['carddav'],
  },
  {
    name: 'folders_synced',
    event: { type: 'folders_synced', accountId: A },
    invalidates: ['foldersA'],
    accountA: stamped,
  },
  {
    name: 'sync_complete',
    event: { type: 'sync_complete', accountId: A },
    invalidates: mailOfA,
    accountA: stamped,
  },
  {
    name: 'sync_complete of every account',
    event: { type: 'sync_complete', accountId: null },
    invalidates: mailOfAll,
  },
  {
    name: 'flags_synced',
    event: { type: 'flags_synced', accountId: A },
    invalidates: mailOfA,
    accountA: stamped,
  },
  {
    name: 'message_flags',
    event: { type: 'message_flags', accountId: A, changes: [{ id: 'm1', is_read: true }] },
    invalidates: ['counts', 'foldersA', 'threadedA'],
  },
  {
    name: 'message_flags of the bulk routes',
    event: { type: 'message_flags', changes: [{ id: 'm1', is_starred: true }] },
    invalidates: ['counts', 'foldersA', 'foldersB', 'threadedA'],
  },
  {
    name: 'folder_updated',
    event: { type: 'folder_updated', accountId: A, folder: 'Archive' },
    invalidates: mailOfA,
  },
  {
    name: 'folder_emptied',
    event: { type: 'folder_emptied', accountId: A, folder: 'Trash', ok: true },
    invalidates: mailOfA,
  },
  { name: 'drafts_changed', event: { type: 'drafts_changed', accountId: A }, invalidates: ['drafts'] },
  { name: 'snooze_wakeup', event: { type: 'snooze_wakeup', accountId: A }, invalidates: mailOfA },
  {
    name: 'scheduled_changed',
    event: { type: 'scheduled_changed', id: 's1', status: 'sent' },
    invalidates: ['counts', 'scheduled', 'scheduledCount', 'scheduledOne'],
  },
  { name: 'backfill_all_start', event: { type: 'backfill_all_start', accountId: A }, invalidates: [] },
  {
    name: 'backfill_progress',
    event: { type: 'backfill_progress', accountId: A, synced: 200, total: 5000 },
    invalidates: ['listA', 'threadedA', 'unified'],
  },
  {
    name: 'backfill_complete',
    event: { type: 'backfill_complete', accountId: A },
    invalidates: mailOfA,
    accountA: stamped,
  },
  {
    name: 'backfill_all_complete',
    event: { type: 'backfill_all_complete', accountId: A },
    invalidates: mailOfA,
    accountA: stamped,
  },
  {
    name: 'mail_import_progress running',
    event: {
      type: 'mail_import_progress',
      importId: 'imp-1',
      accountId: A,
      folder: 'INBOX',
      imported: 10,
      duplicates: 0,
      failed: 0,
      processed: 10,
      bytesRead: 100,
      totalBytes: 1000,
      done: false,
    },
    invalidates: [],
  },
  {
    name: 'mail_import_progress done',
    event: {
      type: 'mail_import_progress',
      importId: null,
      accountId: A,
      folder: 'INBOX',
      imported: 10,
      duplicates: 0,
      failed: 0,
      processed: 10,
      bytesRead: 1000,
      totalBytes: null,
      done: true,
    },
    invalidates: mailOfA,
  },
  {
    name: 'rules_run_complete',
    event: { type: 'rules_run_complete', ok: true, processed: 3, matched: 1 },
    invalidates: mailOfAll,
  },
  { name: 'rules_run_complete failed', event: { type: 'rules_run_complete', ok: false }, invalidates: [] },
  { name: 'secure_message_reply', event: { type: 'secure_message_reply', id: 'x' }, invalidates: ['secure'] },
  {
    name: 'notification',
    event: { type: 'notification', id: '5b0d3c3e-2f43-4f6b-9a8e-0c1d2e3f4a5b', kind: 'rule_failed' },
    invalidates: ['notifications'],
  },
  {
    name: 'qr_pairing claimed',
    event: { type: 'qr_pairing', id: 'p1', status: 'claimed' },
    invalidates: ['qrPairing'],
  },
  {
    name: 'qr_pairing completed',
    event: { type: 'qr_pairing', id: 'p1', status: 'completed' },
    invalidates: ['devices', 'qrPairing'],
  },
  {
    name: 'chat read',
    event: { type: 'chat', kind: 'read', conversationId: 'c1', seq: '7' },
    invalidates: ['chatConversations', 'chatMe'],
  },
  {
    name: 'chat conversations',
    event: { type: 'chat', kind: 'conversations' },
    invalidates: ['chatConversations', 'chatMe', 'chatRooms', 'chatBots', 'chatMessages'],
  },
  {
    name: 'chat rooms',
    event: { type: 'chat', kind: 'rooms' },
    invalidates: ['chatRooms'],
  },
  {
    name: 'chat bots',
    event: { type: 'chat', kind: 'bots' },
    invalidates: ['chatBots', 'chatConversations'],
  },
  {
    name: 'calendar_reminder',
    event: {
      type: 'calendar_reminder',
      key: 'e||1',
      eventId: 'e',
      recurrenceId: null,
      summary: 'Standup',
      location: null,
      allDay: false,
      start: '2026-12-17T09:00:00.000Z',
      end: '2026-12-17T09:30:00.000Z',
      at: '2026-12-17T08:00:00.000Z',
      url: '/calendar?view=day&week=2026-12-17&open=e',
    },
    invalidates: ['dueReminders'],
  },
];

describe('applyEvent', () => {
  it('has a row for every event of the contract', () => {
    const types = new Set(WsServerEvent.options.map((o) => o.shape.type.value));
    expect(new Set(table.map((r) => r.event.type))).toEqual(types);
  });

  it.each(table)('$name', async ({ event, invalidates, accountA }) => {
    const parsed = WsServerEvent.parse(event); // a frame the server really sends
    const { qc, invalidated } = seeded();
    await applyEvent(qc, parsed, { now: NOW });
    expect(invalidated()).toEqual([...invalidates].sort());
    const accounts = qc.getQueryData<ReturnType<typeof account>[]>(keys.accounts);
    expect(accounts?.[0]).toEqual({ ...account(A), ...accountA });
    expect(accounts?.[1]).toEqual(account(B));
  });

  // Such an event comes only through a socket told to apply it (ws.ts, `unknownValues`).
  it.each([
    [{ type: 'notification', id: 'n1', kind: 'later_kind' }, ['notifications']],
    [
      { type: 'chat', kind: 'later_kind' },
      ['chatBots', 'chatConversations', 'chatMe', 'chatMessages', 'chatRooms'],
    ],
    [{ type: 'accounts_changed', kind: 'later_kind' }, Object.keys(keys)],
  ])('reads again what an event of an unknown kind is about: %j', async (event, invalidates) => {
    const { qc, invalidated } = seeded();
    await applyEvent(qc, event as unknown as WsServerEvent, { now: NOW });
    expect(invalidated()).toEqual([...invalidates].sort());
  });

  it('message_flags patches the rows in place, wherever they are cached', async () => {
    const { qc } = seeded();
    await applyEvent(qc, { type: 'message_flags', accountId: A, changes: [{ id: 'm1', is_read: true }] });
    for (const key of [keys.listA, keys.unified, keys.thread, keys.search]) {
      expect(qc.getQueryData<{ messages: unknown[] }>(key)?.messages).toEqual([
        row('m1', { is_read: true }),
        row('m2'),
      ]);
    }
    expect(qc.getQueryData(keys.message)).toEqual(row('m1', { is_read: true }));
    // The threaded row is refetched instead: its unread count is the server's to recompute.
    expect(qc.getQueryData<{ messages: unknown[] }>(keys.threadedA)?.messages).toEqual([
      row('m1'),
      row('m2'),
    ]);
  });

  it('the echo of the own flag change leaves the threaded lists alone, the counts are read again', async () => {
    const { qc, invalidated } = seeded();
    const event = WsServerEvent.parse({
      type: 'message_flags',
      accountId: A,
      changes: [{ id: 'm1', is_read: true }],
    });
    await applyEvent(qc, event, { own: true });
    expect(invalidated()).toEqual(expect.arrayContaining(['counts', 'foldersA']));
    expect(invalidated()).not.toContain('threadedA');
    // Another client's change is not an echo: the threaded rows' unread counts are the server's to recompute.
    const other = seeded();
    await applyEvent(other.qc, event);
    expect(other.invalidated()).toContain('threadedA');
  });

  it('keeps the time of a later sync already known', async () => {
    const { qc } = seeded();
    const later = '2026-12-02T11:00:00.000Z';
    qc.setQueryData(keys.accounts, [{ ...account(A), last_sync: later }, account(B)]);
    await applyEvent(qc, { type: 'sync_complete', accountId: A }, { now: NOW });
    expect(qc.getQueryData<{ last_sync: string }[]>(keys.accounts)?.[0]?.last_sync).toBe(later);
  });
});

describe('patchFlags', () => {
  const byId = new Map([['m1', { id: 'm1', is_starred: true }]]);

  it('patches infinite pages and returns the same reference when nothing changes', () => {
    const data = { pages: [{ messages: [row('m2')] }, { messages: [row('m1')] }], pageParams: [0, 50] };
    const next = patchFlags(data, byId) as typeof data;
    expect(next.pages[1]?.messages).toEqual([row('m1', { is_starred: true })]);
    expect(next.pages[0]).toBe(data.pages[0]);
    expect(patchFlags(next, byId)).toBe(next);
    expect(patchFlags({ messages: [row('m3')] }, byId)).toEqual({ messages: [row('m3')] });
  });

  it('does not add a field a row does not have', () => {
    expect(patchFlags({ id: 'm1', is_read: true }, byId)).toEqual({ id: 'm1', is_read: true });
  });

  it('replaces the labels of a row that has them, and leaves a row without labels alone', () => {
    const labelled = new Map([['m1', { id: 'm1', labels: ['a', 'b'] }]]);
    const rows = { messages: [{ id: 'm1', labels: ['a'] }] };
    const next = patchFlags(rows, labelled) as typeof rows;
    expect(next.messages[0]?.labels).toEqual(['a', 'b']);
    expect(patchFlags(next, labelled)).toBe(next);
    expect(patchFlags({ id: 'm1', is_read: true }, labelled)).toEqual({ id: 'm1', is_read: true });
  });

  it('sets the reply, reply-to-all and forward marks, also on a row that did not carry them', () => {
    const handled = new Map([
      ['m1', { id: 'm1', is_answered: true, is_replied_all: true, is_forwarded: false }],
    ]);
    const rows = { messages: [{ id: 'm1', is_answered: false }, { id: 'm2' }] };
    const next = patchFlags(rows, handled) as { messages: Record<string, unknown>[] };
    expect(next.messages[0]).toEqual({ id: 'm1', is_answered: true, is_replied_all: true });
    expect(next.messages[1]).toBe(rows.messages[1]);
    expect(patchFlags(next, handled)).toBe(next);
    const forwarded = new Map([['m1', { id: 'm1', is_forwarded: true }]]);
    expect(patchFlags({ id: 'm1', is_read: true }, forwarded)).toEqual({
      id: 'm1',
      is_read: true,
      is_forwarded: true,
    });
  });
});

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** The INBOX list of account A, on screen (observed), with a fetch the test answers by hand. */
function inboxOnScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const fetches: Array<ReturnType<typeof deferred<string[]>>> = [];
  const observer = new QueryObserver(qc, {
    queryKey: keys.listA,
    queryFn: () => {
      const d = deferred<string[]>();
      fetches.push(d);
      return d.promise;
    },
    staleTime: Number.POSITIVE_INFINITY,
  });
  const off = observer.subscribe(() => {});
  return { qc, fetches, off, data: () => qc.getQueryData<string[]>(keys.listA) };
}

const ev = (e: Record<string, unknown>) => WsServerEvent.parse(e);

describe('applyEvent in the order the backend sends (specs/ws.md, INV-23)', () => {
  const news = ev({
    type: 'new_messages',
    accountId: A,
    folder: 'INBOX',
    messages: [preview],
    count: 1,
    alertMessages: [preview],
    alertCount: 1,
  });

  it('first INBOX sync within the newest 20: new_messages alone refreshes the list', async () => {
    const { qc, fetches, off, data } = inboxOnScreen();
    fetches[0]?.resolve([]);
    await vi.waitFor(() => expect(data()).toEqual([]));

    const applied = applyEvent(qc, news);
    expect(fetches).toHaveLength(2);
    fetches[1]?.resolve(['m9']);
    await applied;
    expect(data()).toEqual(['m9']);
    off();
  });

  it('first INBOX sync beyond 20: backfill_complete restarts the fetch new_messages began', async () => {
    const { qc, fetches, off, data } = inboxOnScreen();
    fetches[0]?.resolve([]);
    await vi.waitFor(() => expect(data()).toEqual([]));

    const first = applyEvent(qc, news);
    const second = applyEvent(qc, ev({ type: 'backfill_complete', accountId: A }));
    expect(fetches).toHaveLength(3);
    // The fetch of new_messages answers late, with the 20 newest only; the one after the fill has them all.
    fetches[2]?.resolve(['m9', 'm8', 'old']);
    fetches[1]?.resolve(['m9']);
    await Promise.all([first, second]);
    expect(data()).toEqual(['m9', 'm8', 'old']);
    off();
  });

  it('backfill_progress bursts do not restart a running fetch; backfill_complete does', async () => {
    const { qc, fetches, off, data } = inboxOnScreen();
    fetches[0]?.resolve([]);
    await vi.waitFor(() => expect(data()).toEqual([]));

    void applyEvent(qc, ev({ type: 'backfill_all_start', accountId: A }));
    for (const synced of [200, 400, 600]) {
      void applyEvent(qc, ev({ type: 'backfill_progress', accountId: A, synced, total: 1000 }));
    }
    expect(fetches).toHaveLength(2);
    const done = applyEvent(qc, ev({ type: 'backfill_complete', accountId: A }));
    expect(fetches).toHaveLength(3);
    fetches[1]?.resolve(['partial']);
    fetches[2]?.resolve(['all']);
    await done;
    expect(data()).toEqual(['all']);
    off();
  });
});

describe('message_flags while a fetch of the list is running', () => {
  type Rows = { messages: ReturnType<typeof row>[] };

  function listOnScreen() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fetches: Array<ReturnType<typeof deferred<Rows>>> = [];
    const observer = new QueryObserver(qc, {
      queryKey: keys.listA,
      queryFn: () => {
        const d = deferred<Rows>();
        fetches.push(d);
        return d.promise;
      },
      staleTime: Number.POSITIVE_INFINITY,
    });
    const off = observer.subscribe(() => {});
    return { qc, fetches, off, data: () => qc.getQueryData<Rows>(keys.listA)?.messages };
  }

  it('does not let a fetch that read the rows before the change put the old flags back', async () => {
    const { qc, fetches, off, data } = listOnScreen();
    fetches[0]?.resolve({ messages: [row('m1')] });
    await vi.waitFor(() => expect(data()).toEqual([row('m1')]));

    // A sync refetches the list; the server reads m1 as unread, then another device marks it read.
    void qc.invalidateQueries({ queryKey: keys.listA });
    expect(fetches).toHaveLength(2);
    const applied = applyEvent(
      qc,
      ev({ type: 'message_flags', accountId: A, changes: [{ id: 'm1', is_read: true }] }),
    );
    expect(data()).toEqual([row('m1', { is_read: true })]);

    fetches[1]?.resolve({ messages: [row('m1')] });
    fetches[2]?.resolve({ messages: [row('m1', { is_read: true })] });
    await applied;
    await vi.waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(data()).toEqual([row('m1', { is_read: true })]);
    off();
  });

  it('does not refetch a list that is not loading', async () => {
    const { qc, fetches, off, data } = listOnScreen();
    fetches[0]?.resolve({ messages: [row('m1')] });
    await vi.waitFor(() => expect(data()).toEqual([row('m1')]));
    await applyEvent(qc, ev({ type: 'message_flags', accountId: A, changes: [{ id: 'm1', is_read: true }] }));
    expect(fetches).toHaveLength(1);
    expect(data()).toEqual([row('m1', { is_read: true })]);
    off();
  });
});

class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: WebSocketLike['onopen'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onerror: WebSocketLike['onerror'] = null;
  send() {}
  close() {}
}

describe('frames that are not events', () => {
  it('are logged and never reach the cache', async () => {
    const { qc, invalidated } = seeded();
    const socket = new FakeSocket();
    const log = vi.fn();
    const applied: Promise<void>[] = [];
    const manager = createWsManager({
      url: 'ws://app/ws',
      createSocket: () => socket,
      onEvent: (e) => applied.push(applyEvent(qc, e)),
      invalidateAll: () => void qc.invalidateQueries(),
      onInvalidFrame: (raw, reason) => log(reason, raw),
      setInterval: () => 0,
      clearInterval: () => {},
    });
    manager.start();
    socket.readyState = 1;
    socket.onopen?.({});
    const frames = [
      'not json',
      { type: 'mail_deleted', accountId: A },
      { type: 'account_error', accountId: A, error: 'x', code: 'not_a_code' },
      { type: 'sync_complete' },
      { type: 'message_flags', changes: [{ id: 42, is_read: true }] },
      { accountId: A },
    ];
    for (const f of frames) socket.onmessage?.({ data: typeof f === 'string' ? f : JSON.stringify(f) });
    await Promise.all(applied);

    expect(applied).toHaveLength(0);
    expect(log.mock.calls.map((c) => c[0])).toEqual([
      'not JSON',
      'not a known event',
      'not a known event',
      'not a known event',
      'not a known event',
      'not a known event',
    ]);
    expect(invalidated()).toEqual([]);
    expect(qc.getQueryData(keys.accounts)).toEqual([account(A), account(B)]);
    manager.stop();
  });
});

describe('chat message', () => {
  const message = {
    id: 'm9',
    seq: '9',
    conversationId: 'c1',
    authorId: 'u2',
    authorName: 'Théo',
    webhookId: null,
    webhook: false,
    text: 'Salut',
    card: null,
    mentions: [],
    createdAt: '2026-12-17T10:00:00.000Z',
    attachments: [],
    reactions: [],
    gifs: [],
  };

  it('goes at the end of the newest page of the open history, once, and the counters are read again', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['chat.conversations'], { conversations: [] });
    qc.setQueryData(['chat.messages', { id: 'c1' }], {
      pages: [
        { messages: [{ id: 'm8' }], hasMore: true },
        { messages: [{ id: 'm1' }], hasMore: false },
      ],
      pageParams: ['', '8'],
    });
    const event = WsServerEvent.parse({ type: 'chat', kind: 'message', conversationId: 'c1', message });
    await applyEvent(qc, event);
    await applyEvent(qc, event);
    const data = qc.getQueryData<{ pages: { messages: { id: string }[] }[] }>([
      'chat.messages',
      { id: 'c1' },
    ]);
    expect(data?.pages.map((p) => p.messages.map((m) => m.id))).toEqual([['m8', 'm9'], ['m1']]);
    expect(qc.getQueryState(['chat.conversations'])?.isInvalidated).toBe(true);
  });

  it('leaves a history that is not cached alone', () => {
    expect(appendChatMessage(undefined, message)).toBeUndefined();
  });

  it('reads the unread total of chat.me again', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['chat.me'], { unreadTotal: 0 });
    await applyEvent(
      qc,
      WsServerEvent.parse({ type: 'chat', kind: 'message', conversationId: 'c1', message }),
    );
    expect(qc.getQueryState(['chat.me'])?.isInvalidated).toBe(true);
  });
});

describe('chat reaction, presence and profile', () => {
  const history = () => ({
    pages: [
      {
        messages: [
          { id: 'm1', reactions: [] },
          { id: 'm2', reactions: [] },
        ],
        hasMore: false,
      },
    ],
    pageParams: [''],
  });

  it('writes the reactions of one message in place, without reading the history again', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['chat.messages', { id: 'c1' }], history());
    await applyEvent(
      qc,
      WsServerEvent.parse({
        type: 'chat',
        kind: 'reaction',
        conversationId: 'c1',
        messageId: 'm2',
        reactions: [{ emoji: '👍', count: 2, me: true }],
      }),
    );
    const data = qc.getQueryData<ReturnType<typeof history>>(['chat.messages', { id: 'c1' }]);
    expect(data?.pages[0]?.messages.map((m) => m.reactions.length)).toEqual([0, 1]);
    expect(qc.getQueryState(['chat.messages', { id: 'c1' }])?.isInvalidated).toBe(false);
  });

  it('writes what a member shows in the member lists and the peers, without reading anything again', async () => {
    const qc = new QueryClient();
    const member = (id: string, status: string) => ({ id, status, online: status !== 'offline' });
    qc.setQueryData(['chat.members'], { members: [member('u1', 'online'), member('u2', 'online')] });
    qc.setQueryData(['chat.conversationMembers', { id: 'c1' }], { members: [member('u2', 'online')] });
    qc.setQueryData(['chat.conversations'], {
      conversations: [
        { id: 'c1', peer: member('u2', 'online') },
        { id: 'c2', peer: null },
      ],
    });
    await applyEvent(
      qc,
      WsServerEvent.parse({
        type: 'chat',
        kind: 'presence',
        presence: { userId: 'u2', status: 'offline', source: 'manual' },
      }),
    );
    const members = qc.getQueryData<{ members: { id: string; status: string; online: boolean }[] }>([
      'chat.members',
    ]);
    expect(members?.members.map((m) => [m.id, m.status, m.online])).toEqual([
      ['u1', 'online', true],
      ['u2', 'offline', false],
    ]);
    const inConversation = qc.getQueryData<typeof members>(['chat.conversationMembers', { id: 'c1' }]);
    expect(inConversation?.members[0]?.status).toBe('offline');
    const list = qc.getQueryData<{ conversations: { peer: { status: string } | null }[] }>([
      'chat.conversations',
    ]);
    expect(list?.conversations.map((x) => x.peer?.status ?? null)).toEqual(['offline', null]);
    expect(qc.getQueryState(['chat.members'])?.isInvalidated).toBe(false);
  });

  it('reads chat.me again for the member it is about only', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['chat.me'], { userId: 'u1', calendarDnd: true });
    const presence = (userId: string) =>
      WsServerEvent.parse({
        type: 'chat',
        kind: 'presence',
        presence: { userId, status: 'dnd', source: 'calendar' },
      });
    await applyEvent(qc, presence('u2'));
    expect(qc.getQueryState(['chat.me'])?.isInvalidated).toBe(false);
    await applyEvent(qc, presence('u1'));
    expect(qc.getQueryState(['chat.me'])?.isInvalidated).toBe(true);
  });

  it('leaves other data alone when a status is written', () => {
    expect(setChatMemberStatus(undefined, 'u1', 'away')).toBeUndefined();
    expect(setChatMemberStatus({ other: 1 }, 'u1', 'away')).toEqual({ other: 1 });
  });

  it('reads the photos and the names again on a profile change, and nothing else', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['chat.conversationMembers', { id: 'c1' }], { members: [] });
    qc.setQueryData(['chat.members'], { members: [] });
    qc.setQueryData(['chat.messages', { id: 'c1' }], { pages: [] });
    await applyEvent(qc, WsServerEvent.parse({ type: 'chat', kind: 'profile', userId: 'u2' }));
    expect(qc.getQueryState(['chat.conversationMembers', { id: 'c1' }])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(['chat.members'])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(['chat.messages', { id: 'c1' }])?.isInvalidated).toBe(false);
  });
});

describe('chat edit and delete', () => {
  const stored = (text: string, extra = {}) => ({
    id: 'm1',
    seq: '1',
    conversationId: 'c1',
    authorId: 'u2',
    authorName: 'Théo',
    webhookId: null,
    webhook: false,
    text,
    card: null,
    mentions: [],
    createdAt: '2026-12-17T10:00:00.000Z',
    attachments: [],
    reactions: [],
    gifs: [],
    ...extra,
  });
  const history = () => ({
    pages: [{ messages: [stored('avant'), { ...stored('autre'), id: 'm2', seq: '2' }], hasMore: false }],
    pageParams: [''],
  });
  const texts = (qc: QueryClient, key: unknown[]) =>
    qc.getQueryData<ReturnType<typeof history>>(key)?.pages.flatMap((p) => p.messages.map((m) => m.text));

  it('replaces the edited message in every cached history of the conversation, and reads the list again', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['chat.conversations'], { conversations: [] });
    qc.setQueryData(['chat.messages', { id: 'c1' }], history());
    qc.setQueryData(['chat.messages', { id: 'c1', around: '1' }], history());
    qc.setQueryData(['chat.messages', { id: 'c2' }], history());
    await applyEvent(
      qc,
      WsServerEvent.parse({
        type: 'chat',
        kind: 'edit',
        conversationId: 'c1',
        message: stored('après', { editedAt: '2026-12-17T10:05:00.000Z' }),
      }),
    );
    expect(texts(qc, ['chat.messages', { id: 'c1' }])).toEqual(['après', 'autre']);
    expect(texts(qc, ['chat.messages', { id: 'c1', around: '1' }])).toEqual(['après', 'autre']);
    expect(texts(qc, ['chat.messages', { id: 'c2' }])).toEqual(['avant', 'autre']);
    expect(qc.getQueryState(['chat.conversations'])?.isInvalidated).toBe(true);
  });

  it('brings what the replies show of an edited or deleted message up to date, and of that one only', async () => {
    const quote = (id: string, excerpt: string, deleted = false) => ({
      id,
      seq: '1',
      authorId: 'u1',
      authorName: 'Ann',
      botId: null,
      excerpt,
      attachment: null,
      deleted,
    });
    const qc = new QueryClient();
    const page = [
      stored('avant'),
      { ...stored('oui'), id: 'm2', seq: '2', replyTo: quote('m1', 'avant') },
      { ...stored('non'), id: 'm3', seq: '3', replyTo: quote('m2', 'oui') },
    ];
    qc.setQueryData(['chat.messages', { id: 'c1' }], {
      pages: [{ messages: page, hasMore: false }],
      pageParams: [''],
    });
    const shown = () =>
      qc
        .getQueryData<{ pages: { messages: { replyTo?: object | null }[] }[] }>([
          'chat.messages',
          { id: 'c1' },
        ])
        ?.pages[0]?.messages.map((m) => m.replyTo ?? null);
    const change = (kind: string, message: object, q: object) =>
      applyEvent(qc, WsServerEvent.parse({ type: 'chat', kind, conversationId: 'c1', message, quote: q }));
    await change('edit', stored('après', { editedAt: '2026-12-17T10:05:00.000Z' }), quote('m1', 'après'));
    expect(shown()).toEqual([null, quote('m1', 'après'), quote('m2', 'oui')]);
    await change('delete', stored('', { deletedAt: '2026-12-17T10:06:00.000Z' }), quote('m1', '', true));
    expect(shown()).toEqual([null, quote('m1', '', true), quote('m2', 'oui')]);
  });

  it('puts the deleted message in its place and reads the counters again', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['chat.conversations'], { conversations: [] });
    qc.setQueryData(['chat.me'], { unreadTotal: 1 });
    qc.setQueryData(['chat.messages', { id: 'c1' }], history());
    await applyEvent(
      qc,
      WsServerEvent.parse({
        type: 'chat',
        kind: 'delete',
        conversationId: 'c1',
        messageId: 'm1',
        seq: '1',
        message: stored('', { deletedAt: '2026-12-17T10:06:00.000Z' }),
      }),
    );
    const data = qc.getQueryData<ReturnType<typeof history>>(['chat.messages', { id: 'c1' }]);
    expect(
      data?.pages[0]?.messages.map((m) => [m.id, m.text, (m as { deletedAt?: string }).deletedAt ?? null]),
    ).toEqual([
      ['m1', '', '2026-12-17T10:06:00.000Z'],
      ['m2', 'autre', null],
    ]);
    expect(qc.getQueryState(['chat.conversations'])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(['chat.me'])?.isInvalidated).toBe(true);
  });

  it('leaves a history that is not cached, or a message that is not in it, alone', () => {
    expect(replaceChatMessage(undefined, { id: 'm1' })).toBeUndefined();
    const h = history();
    expect(texts(new QueryClient(), [])).toBeUndefined();
    expect((replaceChatMessage(h, { id: 'zz' }) as typeof h).pages[0]?.messages.map((m) => m.text)).toEqual([
      'avant',
      'autre',
    ]);
  });

  it('does not add a new message to a view of older messages (newer ones follow the last it shows)', async () => {
    const view = { pages: [{ messages: [{ id: 'm1' }], hasMore: false, hasAfter: true }], pageParams: [{}] };
    expect(appendChatMessage(view, { id: 'm9' })).toBe(view);
    const qc = new QueryClient();
    qc.setQueryData(['chat.messages', { id: 'c1', around: '1' }], view);
    qc.setQueryData(['chat.messages', { id: 'c1' }], {
      pages: [{ messages: [{ id: 'm8' }], hasMore: false }],
      pageParams: [''],
    });
    await applyEvent(
      qc,
      WsServerEvent.parse({
        type: 'chat',
        kind: 'message',
        conversationId: 'c1',
        message: stored('neuf', { id: 'm9', seq: '9' }),
      }),
    );
    expect(
      qc.getQueryData<typeof view>(['chat.messages', { id: 'c1', around: '1' }])?.pages[0]?.messages,
    ).toHaveLength(1);
    expect(
      qc.getQueryData<typeof view>(['chat.messages', { id: 'c1' }])?.pages[0]?.messages.map((m) => m.id),
    ).toEqual(['m8', 'm9']);
  });
});

describe('chat voice notes', () => {
  const note = (status: string, text: string | null) => ({
    status,
    text,
    language: null,
    words: text ? text.split(' ').length : 0,
    summary: null,
  });
  const message = (id: string) => ({
    id,
    attachments: [
      { id: 'a1', voice: { durationMs: 1000, waveform: [1], transcript: note('pending', null) } },
      { id: 'a2', voice: null },
    ],
  });
  const event = (transcript = note('done', 'bonjour à tous')) =>
    WsServerEvent.parse({
      type: 'chat',
      kind: 'voice',
      conversationId: 'c1',
      messageId: 'm1',
      attachmentId: 'a1',
      transcript,
    });
  const status = (data: unknown, i = 0) =>
    (data as { pages: { messages: ReturnType<typeof message>[] }[] }).pages[0]?.messages[i]?.attachments[0]
      ?.voice?.transcript;

  it('writes the transcription into the cached histories and searches of the note, and refetches nothing', async () => {
    const qc = new QueryClient();
    const history = {
      pages: [{ messages: [message('m1'), message('m2')], hasMore: false }],
      pageParams: [''],
    };
    qc.setQueryData(['chat.messages', { id: 'c1' }], history);
    qc.setQueryData(['chat.messages', { id: 'c1', around: '1' }], history);
    qc.setQueryData(['chat.messages', { id: 'c2' }], history);
    qc.setQueryData(['chat.search', { q: 'bonjour' }], { messages: [message('m1')], hasMore: false });
    qc.setQueryData(['chat.conversations'], { conversations: [] });
    qc.setQueryData(['chat.me'], { unreadTotal: 0 });
    await applyEvent(qc, event());
    expect(status(qc.getQueryData(['chat.messages', { id: 'c1' }]))).toMatchObject({
      status: 'done',
      text: 'bonjour à tous',
    });
    expect(status(qc.getQueryData(['chat.messages', { id: 'c1', around: '1' }]))).toMatchObject({
      status: 'done',
    });
    // Another message, and another conversation: untouched.
    expect(status(qc.getQueryData(['chat.messages', { id: 'c1' }]), 1)).toMatchObject({ status: 'pending' });
    expect(status(qc.getQueryData(['chat.messages', { id: 'c2' }]))).toMatchObject({ status: 'pending' });
    const found = qc.getQueryData<{ messages: ReturnType<typeof message>[] }>([
      'chat.search',
      { q: 'bonjour' },
    ]);
    expect(found?.messages[0]?.attachments[0]?.voice?.transcript).toMatchObject({ status: 'done' });
    expect(qc.getQueryState(['chat.conversations'])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(['chat.me'])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(['chat.messages', { id: 'c1' }])?.isInvalidated).toBe(false);
  });

  it('leaves an uncached history, an unknown note and an ordinary file alone', () => {
    expect(setVoiceTranscript(undefined, 'm1', 'a1', note('done', 'x'))).toBeUndefined();
    const h = { pages: [{ messages: [message('m1')] }] };
    expect(setVoiceTranscript(h, 'zz', 'a1', note('done', 'x'))).toEqual(h);
    expect(status(setVoiceTranscript(h, 'm1', 'zz', note('done', 'x')))).toMatchObject({ status: 'pending' });
    const out = setVoiceTranscript(h, 'm1', 'a2', note('done', 'x')) as typeof h;
    expect(out.pages[0]?.messages[0]?.attachments[1]?.voice).toBeNull();
  });
});
