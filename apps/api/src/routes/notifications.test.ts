// notifications.* and the rule problem notifier (specs/api/notifications.md).
import { randomUUID } from 'node:crypto';
import type { WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NotificationStore, ruleProblemNotifier } from '../notifications/store.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { notificationsOf } from './notifications.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];
const silent = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } as never;

async function user(): Promise<string> {
  const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
    `n-${++n}-${randomUUID().slice(0, 8)}`,
  ]);
  return r?.id as string;
}

async function world() {
  const deps: TestDeps = createTestDeps();
  deps.db = t.db;
  const { app } = createTestApp(deps);
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    sent.push([userId, event]);
  };
  const ann = await user();
  const bob = await user();
  deps.users.add(ann);
  deps.users.add(bob);
  const cookie = await loginCookie(deps, { userId: ann });
  const call = (method: string, path: string, body?: unknown, as = cookie) =>
    app.request(path, {
      method,
      headers: {
        cookie: as,
        'X-Requested-With': 'Plimail',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { deps, ann, bob, cookie, call, sent, store: notificationsOf(deps) };
}

describe('notifications routes', () => {
  it('lists the user’s own notifications, most recent first, with the unread count', async () => {
    const w = await world();
    const first = await w.store.add(w.ann, { kind: 'rule_failed', title: 'A', detail: 'one', ref: 'r1' });
    const second = await w.store.add(w.ann, { kind: 'ai_quota', title: 'B' });
    await w.store.add(w.bob, { kind: 'rule_failed', title: 'not mine' });
    expect(w.sent.filter(([u]) => u === w.ann).map(([, e]) => e)).toEqual([
      { type: 'notification', id: first, kind: 'rule_failed' },
      { type: 'notification', id: second, kind: 'ai_quota' },
    ]);
    const res = await w.call('GET', '/api/notifications');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { notifications: Row[]; unread: number };
    expect(body.unread).toBe(2);
    expect(body.notifications.map((x) => x.title)).toEqual(['B', 'A']);
    expect(body.notifications[1]).toMatchObject({
      id: first,
      kind: 'rule_failed',
      detail: 'one',
      ref: 'r1',
      read: false,
    });
    const one = (await (await w.call('GET', '/api/notifications?limit=1')).json()) as {
      notifications: Row[];
    };
    expect(one.notifications).toHaveLength(1);
    expect((await w.call('GET', '/api/notifications?limit=0')).status).toBe(400);
    expect((await w.call('GET', '/api/notifications?limit=x')).status).toBe(400);
    expect((await w.call('GET', '/api/notifications', undefined, '')).status).toBe(401);
  });

  it('marks read by id or all, never another user’s, and clears', async () => {
    const w = await world();
    const a = (await w.store.add(w.ann, { kind: 'rule_failed', title: 'A' })) as string;
    await w.store.add(w.ann, { kind: 'rule_failed', title: 'B', ref: 'x' });
    const theirs = (await w.store.add(w.bob, { kind: 'rule_failed', title: 'C' })) as string;
    expect((await w.call('POST', '/api/notifications/read', { ids: [a, theirs] })).status).toBe(200);
    expect((await w.store.list(w.ann, 50)).unread).toBe(1);
    expect((await w.store.list(w.bob, 50)).unread).toBe(1);
    expect((await w.call('POST', '/api/notifications/read', { ids: ['nope'] })).status).toBe(400);
    expect((await w.call('POST', '/api/notifications/read', { ids: [] })).status).toBe(400);
    expect((await w.call('POST', '/api/notifications/read', { all: false })).status).toBe(400);
    expect((await w.call('POST', '/api/notifications/read', { all: true })).status).toBe(200);
    expect((await w.store.list(w.ann, 50)).unread).toBe(0);
    expect((await w.call('DELETE', '/api/notifications')).status).toBe(200);
    expect((await w.store.list(w.ann, 50)).notifications).toEqual([]);
    expect((await w.store.list(w.bob, 50)).notifications).toHaveLength(1);
  });
});

describe('NotificationStore', () => {
  it('folds an unread repeat into the earlier line, without an event', async () => {
    const sent: unknown[] = [];
    const store = new NotificationStore(t.db, (_u, e) => sent.push(e), silent);
    const u = await user();
    const n1 = { kind: 'rule_failed' as const, title: 'R', detail: 'same', ref: 'rule' };
    expect(await store.add(u, n1)).not.toBeNull();
    expect(await store.add(u, n1)).toBeNull();
    expect(sent).toHaveLength(1);
    expect(await store.add(u, { ...n1, detail: 'other' })).not.toBeNull();
    await store.markRead(u, 'all');
    expect(await store.add(u, n1)).not.toBeNull();
    expect((await store.list(u, 50)).notifications).toHaveLength(3);
  });

  it('makes one line and one event out of concurrent identical adds', async () => {
    const sent: unknown[] = [];
    const store = new NotificationStore(t.db, (_u, e) => sent.push(e), silent);
    const u = await user();
    const n1 = { kind: 'rule_failed' as const, title: 'R', detail: 'storm', ref: 'rule' };
    const ids = await Promise.all(Array.from({ length: 10 }, () => store.add(u, n1)));
    expect(ids.filter((id) => id !== null)).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect((await store.list(u, 50)).notifications).toHaveLength(1);
  });

  it('keeps 200 per user and nothing older than 30 days', async () => {
    const store = new NotificationStore(t.db, () => {}, silent);
    const u = await user();
    await q(
      "INSERT INTO user_notifications (user_id, kind, title, detail, at) SELECT $1, 'rule_failed', 't' || g, 'd' || g, NOW() - make_interval(secs => g) FROM generate_series(1, 205) g",
      [u],
    );
    await q(
      "INSERT INTO user_notifications (user_id, kind, title, at) VALUES ($1, 'ai_quota', 'old', NOW() - interval '31 days')",
      [u],
    );
    await store.add(u, { kind: 'ai_quota', title: 'new' });
    const [count] = await q('SELECT COUNT(*)::int AS n FROM user_notifications WHERE user_id = $1', [u]);
    expect(count?.n).toBe(200);
    const list = await store.list(u, 200);
    expect(list.notifications[0]?.title).toBe('new');
    expect(list.notifications.some((x) => x.title === 'old')).toBe(false);
  });
});

describe('ruleProblemNotifier', () => {
  it('tells the rule’s owner, titled with the rule’s name', async () => {
    const w = await world();
    const [rule] = await q(
      "INSERT INTO inbox_rules (user_id, name, conditions, actions) VALUES ($1, 'Receipts', '[]', '[]') RETURNING id",
      [w.ann],
    );
    const accountId = randomUUID();
    const notify = ruleProblemNotifier(t.db, w.store, silent);
    notify({ accountId, ruleId: rule?.id as string, kind: 'move_failed', detail: 'Receipts' });
    notify({ accountId, ruleId: randomUUID(), kind: 'move_failed', detail: 'x' });
    await vi.waitFor(async () => expect((await w.store.list(w.ann, 50)).notifications).toHaveLength(1));
    expect((await w.store.list(w.ann, 50)).notifications[0]).toMatchObject({
      kind: 'rule_failed',
      title: 'Receipts',
      detail: 'The message could not be moved to "Receipts": it stayed in the inbox.',
      accountId,
      ref: rule?.id,
    });
  });

  it('has a line for each forward perhaps sent, even of two mails that look the same, and one for a repeat', async () => {
    const w = await world();
    const [rule] = await q(
      "INSERT INTO inbox_rules (user_id, name, conditions, actions) VALUES ($1, 'To Ann', '[]', '[]') RETURNING id",
      [w.ann],
    );
    const ruleId = rule?.id as string;
    const notify = ruleProblemNotifier(t.db, w.store, silent);
    const mail = (id: string) =>
      notify({
        accountId: randomUUID(),
        ruleId,
        kind: 'forward_maybe_sent',
        detail: null,
        message: { id, subject: 'Invoice', from: 'shop@example.org' },
      });
    const [one, two] = [randomUUID(), randomUUID()];
    for (const id of [one, two, one]) mail(id);
    await vi.waitFor(async () => expect((await w.store.list(w.ann, 50)).notifications).toHaveLength(2));
    const { notifications, unread } = await w.store.list(w.ann, 50);
    expect(unread).toBe(2);
    expect(notifications.map((n) => n.ref).sort()).toEqual([`${ruleId}:${one}`, `${ruleId}:${two}`].sort());
    for (const n of notifications) {
      expect(n.title).toBe('To Ann');
      expect(n.detail).toContain('the forward of "Invoice" from shop@example.org: it may have gone out');
    }
  });
});
