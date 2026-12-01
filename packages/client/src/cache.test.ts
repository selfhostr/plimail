import { WsServerEvent } from '@plimail/contract';
import { QueryClient } from '@tanstack/query-core';
import { describe, expect, it, vi } from 'vitest';
import {
  applyEvent,
  type Invalidation,
  invalidateAll,
  invalidationsFor,
  patchMessageFlags,
  queryKeyFor,
  queryOptionsFor,
} from './cache.ts';
import type { ApiClient } from './call.ts';
import { routeById, routes } from './routes.ts';

const A = 'acc-1';
const LISTS = ['mail.listMessages', 'mail.getThread', 'mail.getThreadByPath', 'search.messages'];
const COUNTS = ['mail.unreadCounts', 'mail.categoryCounts'];
const ids = (inv: Invalidation[]) =>
  inv.map((k) => (k.length === 1 ? k[0] : `${k[0]} ${JSON.stringify(k[1])}`));
const folders = `mail.listFolders {"params":{"id":"${A}"}}`;

describe('queryKeyFor', () => {
  it('keys a call by route id, params and query, never the body, without undefined parts', () => {
    expect(queryKeyFor(routes.auth.me)).toEqual(['auth.me']);
    expect(queryKeyFor(routes.mail.listFolders, { params: { id: A } })).toEqual([
      'mail.listFolders',
      { params: { id: A } },
    ]);
    expect(
      queryKeyFor(routes.mail.listMessages, { query: { accountId: A, folder: 'INBOX', limit: undefined } }),
    ).toEqual(['mail.listMessages', { query: { accountId: A, folder: 'INBOX' } }]);
    expect(queryKeyFor(routes.mail.listMessages, { query: {} })).toEqual(['mail.listMessages']);
  });

  it('builds query options that call the route with the query signal', async () => {
    const call = vi.fn(async () => ({ user: {} }));
    const opts = queryOptionsFor({ call } as unknown as ApiClient, routes.auth.me);
    const signal = new AbortController().signal;
    await opts.queryFn({ signal });
    expect(opts.queryKey).toEqual(['auth.me']);
    expect(call).toHaveBeenCalledWith(routes.auth.me, {}, { signal });
  });
});

// One row per event of specs/ws.md: what each makes stale.
const cases: Array<[WsServerEvent, string[]]> = [
  [{ type: 'connected' }, []],
  [{ type: 'pong' }, []],
  [{ type: 'exists_hint', accountId: A, delta: 1 }, []],
  [
    {
      type: 'new_messages',
      accountId: A,
      folder: 'INBOX',
      messages: [],
      count: 1,
      alertMessages: [],
      alertCount: 0,
    },
    [...LISTS, ...COUNTS, folders],
  ],
  [{ type: 'folder_counts', accountId: A }, [...COUNTS, folders]],
  [{ type: 'account_connected', accountId: A }, ['accounts.list']],
  [{ type: 'account_error', accountId: A, error: 'x', code: 'auth_failed' }, ['accounts.list']],
  [{ type: 'folders_synced', accountId: A }, [folders]],
  [{ type: 'sync_complete', accountId: A }, [...LISTS, ...COUNTS, folders]],
  [{ type: 'sync_complete', accountId: null }, [...LISTS, ...COUNTS, 'mail.listFolders']],
  [{ type: 'flags_synced', accountId: A }, [...LISTS, ...COUNTS]],
  [{ type: 'message_flags', changes: [{ id: 'm', is_read: true }] }, COUNTS],
  [{ type: 'folder_updated', accountId: A, folder: 'Archive' }, [...LISTS, ...COUNTS, folders]],
  [{ type: 'folder_emptied', accountId: A, folder: 'Trash', ok: true }, [...LISTS, ...COUNTS, folders]],
  [{ type: 'drafts_changed', accountId: A }, ['mailSend.replyDraftIndicators']],
  [{ type: 'snooze_wakeup', accountId: A }, [...LISTS, ...COUNTS]],
  [
    { type: 'scheduled_changed', id: 's1', status: 'sent' },
    ['mailSend.listScheduled', 'mailSend.countScheduled', 'mailSend.getScheduled {"params":{"id":"s1"}}'],
  ],
  [{ type: 'backfill_all_start', accountId: A }, []],
  [{ type: 'backfill_progress', accountId: A, synced: 1, total: 2 }, ['mail.listMessages']],
  [{ type: 'backfill_complete', accountId: A }, [...LISTS, ...COUNTS, folders]],
  [{ type: 'backfill_all_complete', accountId: A }, [...LISTS, ...COUNTS, folders]],
  [{ type: 'rules_run_complete', ok: true, processed: 1, matched: 0 }, [...LISTS, ...COUNTS]],
  [{ type: 'secure_message_reply', id: 'x' }, ['secureMessages.list']],
];

const importEvent = (done: boolean): WsServerEvent => ({
  type: 'mail_import_progress',
  importId: null,
  accountId: A,
  folder: 'INBOX',
  imported: 1,
  duplicates: 0,
  failed: 0,
  processed: 1,
  bytesRead: 1,
  totalBytes: null,
  done,
});

describe('invalidationsFor', () => {
  it.each(cases)('%j', (event, expected) => {
    expect(ids(invalidationsFor(event))).toEqual(expected);
  });

  it('refreshes lists once an import is done, not while it runs', () => {
    expect(invalidationsFor(importEvent(false))).toEqual([]);
    expect(ids(invalidationsFor(importEvent(true)))).toEqual([...LISTS, ...COUNTS, folders]);
  });

  it('covers every event type, and only names routes that exist', () => {
    const tested = new Set([...cases.map(([e]) => e.type), 'mail_import_progress']);
    const contract = WsServerEvent.options.map((o) => o.shape.type.value);
    expect([...tested].sort()).toEqual([...contract].sort());
    const known = routeById as Record<string, unknown>;
    for (const [event] of cases) for (const [id] of invalidationsFor(event)) expect(known[id]).toBeDefined();
  });
});

describe('patchMessageFlags', () => {
  const row = (id: string, is_read = false, is_starred = false) => ({ id, is_read, is_starred, subject: id });

  it('patches the rows named by the changes and keeps the rest by reference', () => {
    const list = { messages: [row('a'), row('b')], total: 2 };
    const out = patchMessageFlags(list, [{ id: 'a', is_read: true }]) as typeof list;
    expect(out.messages[0]).toEqual(row('a', true));
    expect(out.messages[1]).toBe(list.messages[1]);
    expect(out.total).toBe(2);
  });

  it('returns the same reference when nothing changes', () => {
    const list = { messages: [row('a', true)], total: 1 };
    expect(patchMessageFlags(list, [{ id: 'a', is_read: true }])).toBe(list);
    expect(patchMessageFlags(list, [{ id: 'z', is_starred: true }])).toBe(list);
  });

  it('patches one message, infinite pages, and never adds a field a row does not have', () => {
    expect(patchMessageFlags(row('a'), [{ id: 'a', is_starred: true }])).toEqual(row('a', false, true));
    const pages = { pages: [{ messages: [row('a')] }, { messages: [row('b')] }], pageParams: [0, 1] };
    const out = patchMessageFlags(pages, [{ id: 'b', is_read: true }]) as typeof pages;
    expect(out.pages[0]).toBe(pages.pages[0]);
    expect(out.pages[1]?.messages[0]).toEqual(row('b', true));
    expect(patchMessageFlags({ id: 'a' }, [{ id: 'a', is_read: true }])).toEqual({ id: 'a' });
  });
});

describe('applyEvent on a real QueryClient', () => {
  function seeded() {
    const qc = new QueryClient();
    const set = (key: readonly unknown[], data: unknown) => qc.setQueryData([...key], data);
    set(queryKeyFor(routes.mail.listFolders, { params: { id: A } }), []);
    set(queryKeyFor(routes.mail.listFolders, { params: { id: 'acc-2' } }), []);
    set(queryKeyFor(routes.mail.listMessages, { query: { accountId: A, folder: 'INBOX' } }), {
      messages: [{ id: 'm1', is_read: false, is_starred: false }],
      total: 1,
    });
    set(queryKeyFor(routes.mail.listMessages, { query: { folder: 'INBOX' } }), { messages: [], total: 0 });
    set(queryKeyFor(routes.mail.unreadCounts), {});
    set(queryKeyFor(routes.accounts.list), []);
    return qc;
  }
  const stale = (qc: QueryClient) =>
    qc
      .getQueryCache()
      .getAll()
      .filter((q) => q.state.isInvalidated)
      .map((q) => q.queryHash)
      .sort();

  it('invalidates the account folders it names, and every list', async () => {
    const qc = seeded();
    await applyEvent(qc, { type: 'sync_complete', accountId: A });
    expect(stale(qc)).toEqual(
      [
        `["mail.listFolders",{"params":{"id":"${A}"}}]`,
        `["mail.listMessages",{"query":{"accountId":"${A}","folder":"INBOX"}}]`,
        '["mail.listMessages",{"query":{"folder":"INBOX"}}]',
        '["mail.unreadCounts"]',
      ].sort(),
    );
  });

  it('patches flags in cached lists without refetching them', async () => {
    const qc = seeded();
    await applyEvent(qc, { type: 'message_flags', accountId: A, changes: [{ id: 'm1', is_read: true }] });
    const list = qc.getQueryData(['mail.listMessages', { query: { accountId: A, folder: 'INBOX' } }]) as {
      messages: Array<{ is_read: boolean }>;
    };
    expect(list.messages[0]?.is_read).toBe(true);
    expect(stale(qc)).toEqual(['["mail.unreadCounts"]']);
  });

  it('invalidateAll marks every query stale', async () => {
    const qc = seeded();
    await invalidateAll(qc);
    expect(stale(qc)).toHaveLength(6);
  });
});
