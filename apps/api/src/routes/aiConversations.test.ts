// The chat history (specs/api/ai.md#conversations): saved per user, never visible to another user, gone with
// the user. A second user is the control of every isolation case.
import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppEnv } from '../env.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

type User = { app: Hono<AppEnv>; deps: TestDeps; cookie: string; userId: string };

async function user(): Promise<User> {
  const deps = createTestDeps();
  deps.db = t.db;
  const { rows } = await t.pool.query(
    "INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id",
    [`conv-${randomUUID()}`],
  );
  const userId = rows[0].id as string;
  deps.users.add(userId);
  const cookie = await loginCookie(deps, { userId });
  const { app } = createTestApp(deps);
  return { app: app as never, deps, cookie, userId };
}

const call = (u: User, method: string, path: string, body?: unknown) =>
  u.app.request(path, {
    method,
    headers: {
      cookie: u.cookie,
      'X-Requested-With': 'Plimail',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const msgs = (first: string) => [
  { role: 'user', content: first },
  { role: 'assistant', content: 'An answer' },
];
const save = async (u: User, first = 'Hello there') => {
  const res = await call(u, 'POST', '/api/ai/conversations', { messages: msgs(first) });
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; title: string; messages: unknown[] };
};

describe('conversations', () => {
  it('saves, lists and reopens a conversation with a title from the first message', async () => {
    const u = await user();
    const long = `${'word '.repeat(30)}`;
    const a = await save(u, `  Plan\nthe   week ${long}`);
    expect(a.title.startsWith('Plan the week word')).toBe(true);
    expect([...a.title].length).toBeLessThanOrEqual(60);
    expect(a.title.endsWith('…')).toBe(true);
    const list = (await (await call(u, 'GET', '/api/ai/conversations')).json()) as {
      conversations: { id: string; title: string }[];
    };
    expect(list.conversations.map((c) => c.id)).toEqual([a.id]);
    const got = (await (await call(u, 'GET', `/api/ai/conversations/${a.id}`)).json()) as {
      messages: unknown[];
    };
    expect(got.messages).toEqual(msgs(`  Plan\nthe   week ${long}`));
  });

  it('keeps the event of a question, and the events and reads of its answer', async () => {
    const u = await user();
    const event = {
      eventId: randomUUID(),
      recurrenceId: '2027-01-14T11:00:00Z',
      summary: 'Lunch',
      start: '2027-01-14T11:00:00.000Z',
      end: '2027-01-14T12:30:00.000Z',
      allDay: false,
    };
    const messages = [
      { role: 'user', content: 'Prepare it', event },
      {
        role: 'assistant',
        content: 'See [e1]',
        events: [{ ...event, ref: 'e1' }],
        reads: [{ calendar: { from: '2027-01-11', to: '2027-01-17' } }],
      },
    ];
    const res = await call(u, 'POST', '/api/ai/conversations', { messages });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const got = (await (await call(u, 'GET', `/api/ai/conversations/${id}`)).json()) as {
      messages: unknown[];
    };
    expect(got.messages).toEqual(messages);
  });

  it('keeps the search results of a message', async () => {
    const u = await user();
    const messages = [
      { role: 'user', content: 'mails from Zoe' },
      {
        role: 'assistant',
        content: 'Found',
        searches: ['from:zoe'],
        found: [
          {
            id: randomUUID(),
            accountId: randomUUID(),
            folder: 'INBOX',
            subject: 'Plan',
            fromName: 'Zoe',
            fromEmail: 'z@example.org',
            date: null,
            snippet: null,
            isRead: true,
            hasAttachments: false,
          },
        ],
      },
    ];
    const res = await call(u, 'POST', '/api/ai/conversations', { messages });
    expect(res.status).toBe(200);
    const { messages: back } = (await res.json()) as { messages: Array<{ searches?: string[] }> };
    expect(back[1]?.searches).toEqual(['from:zoe']);
  });

  it('replaces the messages on update and keeps the title', async () => {
    const u = await user();
    const a = await save(u, 'First question');
    const more = [...msgs('First question'), { role: 'user', content: 'And then?' }];
    const res = await call(u, 'PUT', `/api/ai/conversations/${a.id}`, { messages: more });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { title: string; messages: unknown[] };
    expect(body.title).toBe('First question');
    expect(body.messages).toHaveLength(3);
  });

  it('answers 400 to an empty list, 404 to an unknown id', async () => {
    const u = await user();
    expect((await call(u, 'POST', '/api/ai/conversations', { messages: [] })).status).toBe(400);
    for (const id of [randomUUID(), 'not-a-uuid']) {
      expect((await call(u, 'GET', `/api/ai/conversations/${id}`)).status).toBe(404);
      expect((await call(u, 'PUT', `/api/ai/conversations/${id}`, { messages: msgs('x') })).status).toBe(404);
      expect((await call(u, 'DELETE', `/api/ai/conversations/${id}`)).status).toBe(404);
    }
  });

  it('refuses to save when an administrator turned the assistant off, but still lists and deletes', async () => {
    const u = await user();
    const a = await save(u);
    await t.pool.query('UPDATE users SET ai_enabled = false WHERE id = $1', [u.userId]);
    const res = await call(u, 'POST', '/api/ai/conversations', { messages: msgs('x') });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe('ai_disabled');
    expect((await call(u, 'PUT', `/api/ai/conversations/${a.id}`, { messages: msgs('x') })).status).toBe(403);
    expect((await call(u, 'GET', '/api/ai/conversations')).status).toBe(200);
    expect((await call(u, 'DELETE', `/api/ai/conversations/${a.id}`)).status).toBe(200);
  });

  it('keeps 100 conversations at most, dropping the least recently updated', async () => {
    const u = await user();
    const first = await save(u, 'oldest');
    for (let i = 0; i < 100; i++) await save(u, `c${i}`);
    const list = (await (await call(u, 'GET', '/api/ai/conversations')).json()) as {
      conversations: { id: string }[];
    };
    expect(list.conversations).toHaveLength(100);
    expect(list.conversations.some((c) => c.id === first.id)).toBe(false);
  }, 60_000);
});

describe('one user never sees the conversations of another', () => {
  it('lists, reads, saves over and deletes only its own', async () => {
    const ann = await user();
    const bob = await user();
    const secret = await save(ann, 'Ann secret plan');
    const mine = await save(bob, 'Bob lunch');

    const bobList = (await (await call(bob, 'GET', '/api/ai/conversations')).json()) as {
      conversations: { id: string }[];
    };
    expect(bobList.conversations.map((c) => c.id)).toEqual([mine.id]);
    expect(JSON.stringify(bobList)).not.toContain('secret');

    const read = await call(bob, 'GET', `/api/ai/conversations/${secret.id}`);
    expect(read.status).toBe(404);
    expect(await read.text()).not.toContain('secret');
    expect(
      (await call(bob, 'PUT', `/api/ai/conversations/${secret.id}`, { messages: msgs('mine now') })).status,
    ).toBe(404);
    expect((await call(bob, 'DELETE', `/api/ai/conversations/${secret.id}`)).status).toBe(404);

    // Bob's "delete all" leaves Ann's conversation alone, and her copy is unchanged.
    expect(
      ((await (await call(bob, 'DELETE', '/api/ai/conversations')).json()) as { deleted: number }).deleted,
    ).toBe(1);
    const still = (await (await call(ann, 'GET', `/api/ai/conversations/${secret.id}`)).json()) as {
      messages: unknown[];
    };
    expect(still.messages).toEqual(msgs('Ann secret plan'));
  });

  it('needs a session', async () => {
    const u = await user();
    const res = await u.app.request('/api/ai/conversations', { headers: { 'X-Requested-With': 'Plimail' } });
    expect(res.status).toBe(401);
  });
});

describe('deleting a user', () => {
  it('deletes their conversations and messages with them, and only theirs', async () => {
    const ann = await user();
    const bob = await user();
    const a = await save(ann);
    await save(bob);
    await t.pool.query('DELETE FROM users WHERE id = $1', [ann.userId]);
    const rows = async (sql: string, id: string) => (await t.pool.query(sql, [id])).rows;
    expect(await rows('SELECT 1 FROM ai_conversations WHERE id = $1', a.id)).toHaveLength(0);
    expect(
      await rows('SELECT 1 FROM ai_conversation_messages WHERE conversation_id = $1', a.id),
    ).toHaveLength(0);
    expect(await rows('SELECT 1 FROM ai_conversations WHERE user_id = $1', bob.userId)).toHaveLength(1);
  });
});
