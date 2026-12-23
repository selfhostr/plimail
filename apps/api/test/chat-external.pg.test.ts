// Someone becoming external while the chat writes about them, on a real PostgreSQL (several sessions: PGlite has
// one). Each case stops one side in the middle of its transaction, with a row lock, starts the other, and lets both
// end: nothing may put the person back, nothing of theirs may stay, and neither may wait for the other for ever.
// Skipped unless PLIMAIL_TEST_DATABASE_URL is set; the Lab workflow sets it. See test/README.md.
import type { WsServerEvent } from '@plimail/contract';
import type pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createBot } from '../src/chat/bots.ts';
import { createRoomRow, roomRecord, updateRoomRow } from '../src/chat/rooms.ts';
import {
  adminCreateOrg,
  adminSetMember,
  createTeam,
  createWebhook,
  ExternalRefusedError,
  insertMessage,
  SenderGoneError,
  updateTeam,
} from '../src/chat/store.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from '../src/testing.ts';

const url = testDatabaseUrl();
const t: TestDb = url ? await createTestDb() : ({} as TestDb);
let n = 0;

const rows = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
const user = async (name: string): Promise<string> =>
  (await rows('INSERT INTO users (username) VALUES ($1) RETURNING id', [`${name}-${++n}`]))[0].id;

/** An org: `boss` its admin, `x` who becomes external, `peer`. `own` and `ownRoom` were made by `x`. */
async function world() {
  const org = (await adminCreateOrg(t.db, `Org ${++n}`)).id;
  const [boss, x, peer] = [await user('boss'), await user('x'), await user('peer')];
  await adminSetMember(t.db, org, boss, 'admin');
  await adminSetMember(t.db, org, x, 'member');
  await adminSetMember(t.db, org, peer, 'member');
  const team = (await createTeam(t.db, org, boss, 'Team', [boss, x, peer])).id;
  const own = (await createTeam(t.db, org, x, 'Own', [x])).id;
  const room = (name: string, by: string, memberIds: string[]) =>
    createRoomRow(t.db, org, by, { name, access: 'members', memberIds, limit: null }, true);
  const roomId = await room('Room', boss, [x, peer]);
  const ownRoom = await room('Own room', x, [peer]);
  return { org, boss, x, peer, team, own, roomId, ownRoom };
}
type World = Awaited<ReturnType<typeof world>>;

const waiting = async (count: number) => {
  for (let i = 0; i < 400; i++) {
    const [r] = await rows(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if (r.n >= count) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error(`nobody waits: ${count} expected`);
};

/** Holds what `lock` locks while `first` runs into it, then starts `second`, then lets go of it. */
async function interleave<A, B>(
  lock: [string, unknown[]],
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[PromiseSettledResult<A>, PromiseSettledResult<B>]> {
  const holder = await (t.pool as unknown as pg.Pool).connect();
  try {
    await holder.query('BEGIN');
    await holder.query(...lock);
    const a = first();
    a.catch(() => {});
    await waiting(1);
    const b = second();
    b.catch(() => {});
    await waiting(2);
    await holder.query('COMMIT');
    return await Promise.allSettled([a, b]);
  } finally {
    holder.release();
  }
}

/** `x` becoming external, stopped near its end: what it took away is gone for itself only, until it goes on. */
const leaving = <B>(w: World, second: () => Promise<B>) =>
  interleave(
    ['SELECT 1 FROM chat_conversations WHERE id = $1 FOR UPDATE', [w.own]],
    () => adminSetMember(t.db, w.org, w.x, 'external'),
    second,
  );
const teams = (w: World) => rows('SELECT 1 FROM chat_conversation_members WHERE user_id = $1', [w.x]);
const inRooms = (w: World) => rows('SELECT 1 FROM chat_room_members WHERE user_id = $1', [w.x]);
const hooks = (w: World) => rows('SELECT 1 FROM chat_webhooks WHERE created_by = $1', [w.x]);
const why = (r: PromiseSettledResult<unknown>) => (r.status === 'rejected' ? r.reason : null);

describe.runIf(url)('someone becoming external at the same moment', () => {
  afterAll(() => t.close());

  it('is not kept in a team or a room by a member who still lists them', async () => {
    for (const change of [
      (w: World) => updateTeam(t.db, w.org, w.team, { memberIds: [w.boss, w.x, w.peer] }, false),
      async (w: World) => {
        const room = await roomRecord(t.db, w.peer, w.roomId);
        if (!room) throw new Error('no room');
        await updateRoomRow(t.db, room, { memberIds: [w.boss, w.x, w.peer] }, false);
      },
    ]) {
      const w = await world();
      const [became, changed] = await leaving(w, () => change(w));
      expect(why(became)).toBeNull();
      expect(why(changed)).toBeInstanceOf(ExternalRefusedError);
      expect(await teams(w)).toEqual([]);
      expect(await inRooms(w)).toEqual([]);
    }
  });

  it('is not put back as the creator of a room an admin changes, and neither waits for the other', async () => {
    const w = await world();
    const room = await roomRecord(t.db, w.boss, w.ownRoom);
    if (!room) throw new Error('no room');
    expect(room.createdBy).toBe(w.x);
    const [became, changed] = await leaving(w, () =>
      updateRoomRow(t.db, room, { memberIds: [w.peer, w.boss] }, true),
    );
    expect([why(became), why(changed)]).toEqual([null, null]);
    expect(await inRooms(w)).toEqual([]);
  });

  it('leaves no webhook, whichever comes first', async () => {
    let w = await world();
    const [, late] = await leaving(w, () => createWebhook(t.db, w.org, w.team, w.x, 'late'));
    expect(late).toEqual({ status: 'fulfilled', value: null });
    expect(await hooks(w)).toEqual([]);

    // The webhook first, stopped once their membership was read.
    for (const leave of [
      () => adminSetMember(t.db, w.org, w.x, 'external'),
      () => updateTeam(t.db, w.org, w.team, { memberIds: [w.boss, w.peer] }, true),
    ] as Array<() => Promise<unknown>>) {
      w = await world();
      const [made, left] = await interleave(
        ['SELECT 1 FROM chat_conversations WHERE id = $1 FOR NO KEY UPDATE', [w.team]],
        () => createWebhook(t.db, w.org, w.team, w.x, 'early'),
        leave,
      );
      expect([why(made), why(left)]).toEqual([null, null]);
      expect(await hooks(w)).toEqual([]);
    }
  });

  it('writes no message and makes no team, room or bot any more', async () => {
    const said = { authorId: null, authorName: 'x', webhookId: null, text: 'late', card: null, mentions: [] };
    for (const [late, refused] of [
      [(w: World) => insertMessage(t.db, w.org, w.team, { ...said, authorId: w.x }), SenderGoneError],
      [(w: World) => createTeam(t.db, w.org, w.x, 'Late', [w.peer], false, true), ExternalRefusedError],
      [
        (w: World) =>
          createRoomRow(t.db, w.org, w.x, { name: 'Late', access: 'org', memberIds: [], limit: null }, true),
        ExternalRefusedError,
      ],
      [(w: World) => createBot(t.db, w.org, w.x, { name: 'Late', prefix: '!' }), ExternalRefusedError],
    ] as Array<[(w: World) => Promise<unknown>, new () => Error]>) {
      const w = await world();
      const [became, wrote] = await leaving(w, () => late(w));
      expect(why(became)).toBeNull();
      expect(why(wrote)).toBeInstanceOf(refused);
      expect(await rows('SELECT 1 FROM chat_messages WHERE author_id = $1', [w.x])).toEqual([]);
      expect(await rows('SELECT 1 FROM chat_bots WHERE org_id = $1', [w.org])).toEqual([]);
      expect(await rows('SELECT 1 FROM chat_conversations WHERE created_by = $1', [w.x])).toEqual([]);
    }
  });

  it('gets no event and no push of a message written while they were taken out', async () => {
    const w = await world();
    const deps = createTestDeps({});
    deps.db = t.db;
    const told: string[] = [];
    deps.hub.send = (id: string, e: WsServerEvent) => {
      if (e.type === 'chat' && e.kind === 'message') told.push(id);
    };
    const pushed: string[] = [];
    deps.chatPush = {
      read: async () => 0,
      notify: async (_, ids) => {
        pushed.push(...ids);
        return new Map();
      },
    };
    const { app } = createTestApp(deps);
    deps.users.add(w.peer);
    const cookie = await loginCookie(deps, { userId: w.peer });
    const holder = await (t.pool as unknown as pg.Pool).connect();
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM chat_orgs WHERE id = $1 FOR UPDATE', [w.org]);
    // The request read the members before it waits here.
    const sent = app.request(`/api/chat/conversations/${w.team}/messages`, {
      method: 'POST',
      headers: { cookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'not for them' }),
    });
    await waiting(1);
    await holder.query('DELETE FROM chat_conversation_members WHERE user_id = $1', [w.x]);
    await holder.query('COMMIT');
    holder.release();
    expect((await sent).status).toBe(201);
    expect(told.sort()).toEqual([w.boss, w.peer].sort());
    expect(pushed).not.toContain(w.x);
  });

  it('never deadlocks with the writes of the others', async () => {
    const w = await world();
    const errors: unknown[] = [];
    const refused = [ExternalRefusedError, SenderGoneError];
    const loop = async (step: (i: number) => Promise<unknown>) => {
      for (let i = 0; i < 40; i++) {
        await step(i).catch((err) => {
          if (!refused.some((r) => err instanceof r)) errors.push(err);
        });
      }
    };
    const room = await roomRecord(t.db, w.boss, w.ownRoom);
    if (!room) throw new Error('no room');
    const said = { authorName: 'x', webhookId: null, text: 'hi', card: null, mentions: [] };
    await Promise.all([
      loop((i) => adminSetMember(t.db, w.org, w.x, i % 2 ? 'member' : 'external')),
      loop((i) =>
        updateTeam(
          t.db,
          w.org,
          w.team,
          { name: `Team ${i}`, memberIds: i % 2 ? [w.boss, w.x, w.peer] : [w.boss, w.peer] },
          true,
        ),
      ),
      loop((i) =>
        updateRoomRow(t.db, room, { memberIds: i % 2 ? [w.boss, w.x, w.peer] : [w.boss, w.peer] }, i % 3 > 0),
      ),
      loop(() => insertMessage(t.db, w.org, w.team, { ...said, authorId: w.x })),
      loop(async (i) => {
        await createWebhook(t.db, w.org, w.team, w.x, `hook ${i}`);
        await rows('DELETE FROM chat_webhooks WHERE org_id = $1', [w.org]);
      }),
    ]);
    expect(errors).toEqual([]);
    await adminSetMember(t.db, w.org, w.x, 'member');
    await adminSetMember(t.db, w.org, w.x, 'external');
    expect([await teams(w), await inRooms(w), await hooks(w)]).toEqual([[], [], []]);
  });
});
